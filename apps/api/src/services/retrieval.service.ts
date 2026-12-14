import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Document } from '../models/document.model.js';
import { DocumentVersion } from '../models/document-version.model.js';
import { DocumentChunk } from '../models/document-chunk.model.js';
import { countTokens, embedText } from './embedding.service.js';
import { isVectorIndexReady, searchVectors } from './vector-search.service.js';
import { ApiError } from '../utils/api-error.js';

export interface SearchInput { query: string; documentIds?: string[]; limit: number }

export async function retrieve(userIdText: string, input: SearchInput) {
  const userId = new mongoose.Types.ObjectId(userIdText);
  if (input.documentIds && input.documentIds.length === 0) return { query: input.query, results: [] };
  const selected = input.documentIds ? input.documentIds.map((id) => new mongoose.Types.ObjectId(id)) : undefined;
  const documents = await Document.find({ userId, status: 'ready', ...(selected ? { _id: { $in: selected } } : {}),
    activeVersionId: { $ne: null } });
  if (selected && (documents.length !== selected.length || new Set(input.documentIds).size !== selected.length)) {
    throw new ApiError(404, 'NOT_FOUND', 'Document scope unavailable');
  }
  if (!documents.length) return { query: input.query, results: [] };
  const activeIds = documents.map((document) => document.activeVersionId).filter((id): id is mongoose.Types.ObjectId => !!id);
  const versions = await DocumentVersion.find({ userId, _id: { $in: activeIds }, status: 'ready',
    embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision,
    embeddingDimensions: env.embeddingDimensions });
  const versionById = new Map(versions.map((version) => [version.id as string, version]));
  const eligible = documents.filter((document) => document.activeVersionId && versionById.has(document.activeVersionId.toString()));
  if (selected && eligible.length !== selected.length) throw new ApiError(404, 'NOT_FOUND', 'Document scope unavailable');
  if (!eligible.length) return { query: input.query, results: [] };
  if (!await isVectorIndexReady()) throw new ApiError(503, 'VECTOR_UNAVAILABLE', 'Vector search index is unavailable');
  try {
    if (await countTokens(input.query) > 254) throw new ApiError(400, 'VALIDATION_ERROR', 'Search query is too long for the embedding model');
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, 'EMBEDDING_UNAVAILABLE', 'Embedding tokenizer is unavailable');
  }
  let vector: number[];
  try { vector = await embedText(input.query); }
  catch { throw new ApiError(503, 'EMBEDDING_UNAVAILABLE', 'Embedding model is unavailable'); }
  let candidates: Awaited<ReturnType<typeof searchVectors>>;
  try {
    candidates = await searchVectors(vector, userId,
      eligible.map((document) => document.activeVersionId!),
      Math.min(env.vectorSearchNumCandidates, Math.max(input.limit * 3, env.vectorSearchTopK)),
      selected);
  } catch {
    throw new ApiError(503, 'VECTOR_UNAVAILABLE', 'Vector search is unavailable');
  }
  // Re-read authoritative records after the asynchronous vector query; the index may lag changes.
  const currentDocs = await Document.find({ userId, _id: { $in: eligible.map((document) => document._id) } });
  const currentVersions = await DocumentVersion.find({ userId, _id: { $in: currentDocs.map((document) => document.activeVersionId) },
    status: 'ready', embeddingModel: env.embeddingModel,
    embeddingModelRevision: env.embeddingModelRevision, embeddingDimensions: env.embeddingDimensions });
  const currentById = new Map(currentVersions.map((version) => [version.id as string, version]));
  const persistedChunks = await DocumentChunk.find({
    _id: { $in: candidates.map((candidate) => candidate._id) }, userId,
  });
  const chunkById = new Map(persistedChunks.map((chunk) => [chunk.id as string, chunk]));
  const authorized = new Map(currentDocs.filter((document) =>
    document.activeVersionId && currentById.has(document.activeVersionId.toString()))
    .map((document) => [document.id as string, document]));
  const seen = new Set<string>();
  const results = [];
  for (const candidate of candidates) {
    const document = authorized.get(candidate.documentId.toString());
    if (!document || !document.activeVersionId?.equals(candidate.versionId) ||
        !candidate.userId.equals(userId) || candidate.embeddingModelRevision !== env.embeddingModelRevision) continue;
    const version = currentById.get(candidate.versionId.toString());
    const chunk = chunkById.get(candidate._id.toString());
    if (!version || !chunk || !Number.isFinite(candidate.score) ||
        !chunk.userId.equals(userId) || !chunk.documentId.equals(document._id) ||
        !chunk.versionId.equals(version._id) ||
        chunk.embeddingModel !== env.embeddingModel ||
        chunk.embeddingModelRevision !== env.embeddingModelRevision ||
        chunk.contentHash !== candidate.contentHash) continue;
    const duplicate = `${chunk.documentId}:${chunk.pageNumber}:${chunk.contentHash}`;
    if (seen.has(duplicate)) continue;
    seen.add(duplicate);
    results.push({
      chunkId: chunk.id as string, documentId: document.id as string,
      documentName: document.title, versionId: version.id as string,
      versionNumber: version.versionNumber, pageNumber: chunk.pageNumber,
      chunkType: chunk.chunkType, text: chunk.text, score: candidate.score,
    });
    if (results.length >= input.limit) break;
  }
  return { query: input.query, results };
}
