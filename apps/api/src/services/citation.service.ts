import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Document } from '../models/document.model.js';
import { DocumentVersion } from '../models/document-version.model.js';
import { DocumentChunk } from '../models/document-chunk.model.js';
import type { Citation, Evidence, SourceDependency } from '../types/chat.js';
import type { RagOutput } from '../schemas/rag-response.schema.js';
import { ApiError } from '../utils/api-error.js';
import { normalizeQuote } from './evidence.service.js';

const stale = () => new ApiError(409, 'SOURCE_CHANGED', 'A source changed or became unavailable. Ask again using current documents.');
export async function validateDependencies(userId: string, deps: SourceDependency[], session?: mongoose.ClientSession, fence = false) {
  for (const dep of deps) {
    if (![dep.documentId, dep.versionId].every((id) => /^[a-f0-9]{24}$/i.test(id))) throw stale();
    const document = await Document.findOne({ _id: dep.documentId, userId, activeVersionId: dep.versionId, status: 'ready' }).session(session ?? null);
    const version = await DocumentVersion.findOne({ _id: dep.versionId, documentId: dep.documentId, userId,
      status: 'ready', embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision,
      embeddingDimensions: 384 }).session(session ?? null);
    if (!document || !version || version.chunkCount < 1 || version.chunkCount !== version.embeddedChunkCount) throw stale();
    if (fence && session) {
      // Real writes create conflicts with concurrent lifecycle updates/deletes in this transaction.
      await Document.collection.updateOne({ _id: document._id }, { $inc: { chatReadFence: 1 } }, { session });
      await DocumentVersion.collection.updateOne({ _id: version._id }, { $inc: { chatReadFence: 1 } }, { session });
    }
  }
}

export async function revalidateEvidence(userId: string, evidence: Evidence[]) {
  await validateDependencies(userId, evidence);
  for (const item of evidence) {
    const chunk = await DocumentChunk.findOne({ _id: item.chunkId, userId, documentId: item.documentId, versionId: item.versionId });
    const document = await Document.findOne({ _id: item.documentId, userId });
    const version = await DocumentVersion.findOne({ _id: item.versionId, userId });
    if (!chunk || !document || !version || chunk.text !== item.text || chunk.pageNumber !== item.pageNumber ||
        document.title !== item.documentName || version.versionNumber !== item.versionNumber) throw stale();
  }
}

export function validateOutput(output: RagOutput, evidence: Evidence[]): { content: string; citations: Citation[] } {
  const invalid = (reason = 'Use only valid source identifiers and verbatim source quotations.') => new ApiError(502, 'INVALID_MODEL_OUTPUT', `The generated answer could not be verified. ${reason}`);
  if (output.status === 'insufficient_evidence') {
    if (output.citations.length || output.calculations.length) throw invalid();
    return { content: "I couldn't find sufficient information in your uploaded documents to answer this question. Try clarifying the question or selecting other ready documents.", citations: [] };
  }
  if (!output.citations.length) throw invalid('A substantive answer requires citations and inline [S1]-style markers.');
  const mapped = new Map(evidence.map((item) => [item.sourceId, item]));
  const citations: Citation[] = [];
  for (const citation of output.citations) {
    const source = mapped.get(citation.sourceId);
    if (!source || !normalizeQuote(source.text).includes(normalizeQuote(citation.quote))) throw invalid();
    const existing = citations.find((item) => item.citationId === citation.sourceId);
    if (existing) {
      // Multiple exact quotes from one chunk share one source ID; use their contiguous source span.
      const normalized = normalizeQuote(source.text);
      const first = normalized.indexOf(normalizeQuote(existing.excerpt));
      const next = normalized.indexOf(normalizeQuote(citation.quote));
      const excerpt = normalized.slice(Math.min(first, next), Math.max(first + normalizeQuote(existing.excerpt).length, next + normalizeQuote(citation.quote).length));
      if (excerpt.length > 1500) throw invalid('Keep quotes for each source within a 1500-character span.');
      existing.excerpt = excerpt;
      continue;
    }
    citations.push({ citationId: source.sourceId, chunkId: source.chunkId, documentId: source.documentId,
      versionId: source.versionId, documentName: source.documentName, versionNumber: source.versionNumber,
      pageNumber: source.pageNumber, excerpt: citation.quote });
  }
  const markers = [...output.answer.matchAll(/\[(S[^\]]*)\]/g)].map((match) => match[1]);
  if (!markers.length || markers.some((id) => !citations.some((citation) => citation.citationId === id)) ||
      citations.some((citation) => !markers.includes(citation.citationId))) throw invalid('Every answer claim needs an inline [S1]-style citation marker, matching the citations array. Put the markers inside the answer string.');
  // Each paragraph containing factual content must have a source; the semantic verifier checks individual claims.
  if (output.answer.split(/\n\s*\n/).some((paragraph) => paragraph.trim() && !/\[S\d+\]/.test(paragraph) &&
      !/^(?:i couldn't|insufficient|not enough|the documents do not|missing information)/i.test(paragraph.trim()))) throw invalid();
  if (output.status === 'conflicting_evidence' && new Set(citations.map((item) => item.documentId)).size < 2) throw invalid();
  let content = output.answer;
  for (const calc of output.calculations) {
    for (const operand of calc.operands) {
      const source = mapped.get(operand.sourceId);
      const numbers = normalizeQuote(operand.quote).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      if (!source || !citations.some((item) => item.citationId === operand.sourceId) ||
          !normalizeQuote(source.text).includes(normalizeQuote(operand.quote)) || !numbers.includes(operand.value) ||
          (calc.unit && !normalizeQuote(calc.unit).toLowerCase().split(' ').every((unit) => normalizeQuote(source.text).toLowerCase().includes(unit)))) throw invalid('Calculation operands and units must appear in the exact source quotes.');
    }
    const values = calc.operands.map((operand) => operand.value);
    if (calc.operation !== 'sum' && values.length !== 2) throw invalid();
    if (calc.operation === 'percentage_change' && values[0] === 0) throw invalid();
    const value = calc.operation === 'sum' ? values.reduce((sum, n) => sum + n, 0) :
      calc.operation === 'difference' ? values[0] - values[1] : (values[1] - values[0]) / values[0] * 100;
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw invalid();
    const expression = calc.operation === 'sum' ? values.join(' + ') : calc.operation === 'difference' ? values.join(' − ') : `(${values[1]} − ${values[0]}) / ${values[0]} × 100`;
    content += `\n\nCalculation: ${expression} = ${Number(value.toFixed(6))}${calc.operation === 'percentage_change' ? '%' : ` ${calc.unit}`} ${[...new Set(calc.operands.map((item) => `[${item.sourceId}]`))].join(' ')}.`;
  }
  if (content.length > 12000) throw invalid();
  return { content, citations };
}
