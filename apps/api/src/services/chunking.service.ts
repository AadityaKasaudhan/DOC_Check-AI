import { createHash } from 'node:crypto';
import type { DocumentPageRecord, ExtractedTable } from '../models/document-page.model.js';
import { env } from '../config/env.js';
import { countTokens } from './embedding.service.js';

export interface ChunkDraft {
  pageNumber: number;
  chunkIndex: number;
  chunkType: 'text' | 'table';
  text: string;
  embeddingText: string;
  tokenCount: number;
  contentHash: string;
  sourceMetadata: { tableIndex?: number; rowStart?: number; rowEnd?: number; warnings?: string[] };
}

type Page = Pick<DocumentPageRecord, 'pageNumber' | 'text' | 'tables' | 'extractionWarnings'>;

async function fits(value: string): Promise<boolean> {
  return (await countTokens(value)) <= env.chunkSizeTokens;
}

async function splitOversized(value: string): Promise<string[]> {
  if (await fits(value)) return [value];
  const words = value.match(/\S+\s*/gu) ?? [];
  const parts: string[] = [];
  let current = '';
  for (const word of words) {
    if (await fits(current + word)) { current += word; continue; }
    if (current.trim()) { parts.push(current.trim()); current = ''; }
    if (await fits(word)) { current = word; continue; }
    // A single unbroken token-like string can exceed the model budget.
    let remaining = word.trim();
    while (remaining) {
      let low = 1; let high = remaining.length; let length = 1;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        if (await fits(remaining.slice(0, middle))) { length = middle; low = middle + 1; }
        else high = middle - 1;
      }
      parts.push(remaining.slice(0, length));
      remaining = remaining.slice(length);
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

async function overlapTail(value: string): Promise<string> {
  const words = value.match(/\S+/gu) ?? [];
  let tail = '';
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const candidate = words[i] + (tail ? ' ' + tail : '');
    if (await countTokens(candidate) > env.chunkOverlapTokens + 2) break;
    tail = candidate;
  }
  return tail;
}

function tableLines(table: ExtractedTable): string[] {
  return [table.headers, ...table.rows].map((cells) => cells.join(' ').replace(/\s+/gu, ' ').trim());
}

function removeStructuredTableLines(page: Page): string {
  const tableContent = new Set(page.tables.flatMap(tableLines).filter(Boolean));
  return page.text.split('\n').filter((line) =>
    !tableContent.has(line.replace(/\s+/gu, ' ').trim())).join('\n').trim();
}

function rowEmbedding(headers: string[], row: string[]): string {
  return row.map((cell, index) => `${headers[index] || `Column ${index + 1}`}: ${cell}`).join('; ');
}

async function textChunks(page: Page): Promise<Omit<ChunkDraft, 'chunkIndex' | 'contentHash'>[]> {
  const text = removeStructuredTableLines(page);
  if (!text) return [];
  const fragments = text.split(/(?<=[.!?])\s+|\n+/u).map((part) => part.trim()).filter(Boolean);
  const units: string[] = [];
  for (const fragment of fragments) units.push(...await splitOversized(fragment));
  const results: Omit<ChunkDraft, 'chunkIndex' | 'contentHash'>[] = [];
  let current = '';
  const emit = async () => {
    if (!current.trim()) return;
    const value = current.trim();
    results.push({
      pageNumber: page.pageNumber, chunkType: 'text', text: value, embeddingText: value,
      tokenCount: await countTokens(value), sourceMetadata: { warnings: page.extractionWarnings },
    });
  };
  for (const unit of units) {
    const candidate = current ? current + ' ' + unit : unit;
    if (await fits(candidate)) { current = candidate; continue; }
    const previous = current;
    await emit();
    const overlap = previous && env.chunkOverlapTokens ? await overlapTail(previous) : '';
    current = overlap && await fits(overlap + ' ' + unit) ? overlap + ' ' + unit : unit;
  }
  await emit();
  return results;
}

async function structuredTableChunks(page: Page, table: ExtractedTable) {
  const results: Omit<ChunkDraft, 'chunkIndex' | 'contentHash'>[] = [];
  const header = table.headers.join(' | ');
  const markdownLines = table.markdown.split('\n');
  const hasStoredMarkdown = markdownLines.length === table.rows.length + 2;
  let rows: string[][] = [];
  let start = 0;
  const emit = async () => {
    if (!rows.length) return;
    const text = hasStoredMarkdown
      ? [markdownLines[0], markdownLines[1], ...markdownLines.slice(start + 2, start + 2 + rows.length)].join('\n')
      : [header, ...rows.map((row) => row.join(' | '))].join('\n');
    const embeddingText = rows.map((row) => rowEmbedding(table.headers, row)).join('\n');
    results.push({
      pageNumber: page.pageNumber, chunkType: 'table' as const, text, embeddingText,
      tokenCount: await countTokens(embeddingText),
      sourceMetadata: { tableIndex: table.tableIndex, rowStart: start + 1, rowEnd: start + rows.length, warnings: page.extractionWarnings },
    });
    start += rows.length; rows = [];
  };
  for (const row of table.rows) {
    const candidate = [...rows, row];
    const embedded = candidate.map((item) => rowEmbedding(table.headers, item)).join('\n');
    if (await fits(embedded)) { rows.push(row); continue; }
    await emit();
    const single = rowEmbedding(table.headers, row);
    if (await fits(single)) { rows.push(row); continue; }
    // Preserve complete column labels even when an individual row is oversized.
    const pieces = await splitOversized(single);
    for (const piece of pieces) {
      const prefix = table.headers.join(' | ');
      const value = await fits(prefix + '\n' + piece) ? prefix + '\n' + piece : piece;
      results.push({
        pageNumber: page.pageNumber, chunkType: 'table' as const,
        text: hasStoredMarkdown
          ? [markdownLines[0], markdownLines[1], markdownLines[start + 2]].join('\n')
          : header + '\n' + row.join(' | '), embeddingText: value,
        tokenCount: await countTokens(value),
        sourceMetadata: { tableIndex: table.tableIndex, rowStart: start + 1, rowEnd: start + 1, warnings: page.extractionWarnings },
      });
    }
    start += 1;
  }
  await emit();
  return results;
}

export async function chunkPages(pages: Page[]): Promise<ChunkDraft[]> {
  const drafts: ChunkDraft[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const parts = [...await textChunks(page)];
    for (const table of page.tables) {
      if (table.headers.length && table.rows.length) parts.push(...await structuredTableChunks(page, table));
    }
    for (const part of parts) {
      if (!part.embeddingText.trim() || part.tokenCount > env.chunkSizeTokens) throw new Error('Invalid chunk');
      drafts.push({
        ...part, chunkIndex: drafts.length,
        contentHash: createHash('sha256').update(part.embeddingText).digest('hex'),
      });
    }
  }
  return drafts;
}
