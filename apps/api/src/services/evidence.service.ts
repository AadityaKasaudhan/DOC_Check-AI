import { env } from '../config/env.js';
import { countTokens } from './embedding.service.js';
import { tokenUpperBound } from './groq.service.js';
import type { retrieve } from './retrieval.service.js';
import type { Evidence, HistoryItem, SourceDependency } from '../types/chat.js';

export const normalizeQuote = (text: string) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const stop = new Set('a an the is are was were what which how who where when do does did can could would should i me my you your in on to of for and or it that this those these'.split(' '));
const terms = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((word) => !stop.has(word)));

export function prepareEvidence(query: string, results: Awaited<ReturnType<typeof retrieve>>['results']): Evidence[] {
  const words = terms(query);
  const ranked = results.map((item) => {
    const tokens = terms(item.text);
    const overlap = [...words].filter((word) => tokens.has(word)).length / Math.max(words.size, 1);
    return { item, rank: item.score + overlap * 0.1 };
  }).sort((a, b) => b.rank - a.rank);
  const chosen: Evidence[] = [];
  let budget = 0;
  for (const { item } of ranked) {
    const normalized = normalizeQuote(item.text);
    if (chosen.some((other) => other.documentId === item.documentId && other.pageNumber === item.pageNumber &&
      (normalizeQuote(other.text).includes(normalized) || normalized.includes(normalizeQuote(other.text))))) continue;
    const evidence = { ...item, sourceId: `S${chosen.length + 1}` };
    const size = tokenUpperBound(JSON.stringify(evidence));
    if (budget + size > env.ragMaxContextTokens) continue; // Whole passages only; never cut table cells.
    chosen.push(evidence); budget += size;
    if (chosen.length >= env.ragTopK) break;
  }
  return chosen;
}

export function dependencies(items: SourceDependency[]): SourceDependency[] {
  return [...new Map(items.map((item) => [`${item.documentId}:${item.versionId}`,
    { documentId: item.documentId, versionId: item.versionId }])).values()];
}

const followUpReference = /\b(it|its|that|this|these|those|they|them|their|there|such|same|former|latter|first|second|third|above|include|also|further|more|exceptions?)\b/i;
const followUpPrefix = /^(and|or|but|also|what about|how about|can you explain|explain|elaborate|tell me more)\b/i;

export async function retrievalQuestion(question: string, history: HistoryItem[]): Promise<string> {
  if (await countTokens(question) > 254) return question; // Existing retrieval returns its explicit validation error.
  const words = question.trim().split(/\s+/u).filter(Boolean);
  const needsContext = followUpReference.test(question) || followUpPrefix.test(question) || words.length <= 4;
  if (!needsContext) return question;
  const previous = history.filter((item) => item.role === 'user').at(-1)?.content;
  if (!previous) return question;
  let prefix = previous;
  while (prefix.length > 0 && await countTokens(`${prefix}\nFollow-up: ${question}`) > 254) prefix = prefix.slice(0, Math.floor(prefix.length * 0.8));
  return prefix ? `${prefix}\nFollow-up: ${question}` : question;
}
