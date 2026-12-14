import { env } from '../config/env.js';
import type { HistoryItem, RagResult } from '../types/chat.js';
import { retrieve } from './retrieval.service.js';
import { dependencies, prepareEvidence, retrievalQuestion } from './evidence.service.js';
import { revalidateEvidence, validateOutput, validateDependencies } from './citation.service.js';
import { generateJson, tokenUpperBound } from './groq.service.js';
import { ragSystemPrompt, evidenceCheckPrompt } from '../prompts/rag-system.prompt.js';
import { ragResponseSchema, ragJsonSchema, verificationJsonSchema, verificationSchema } from '../schemas/rag-response.schema.js';
import { ApiError } from '../utils/api-error.js';

// Narrow test seams: defaults always call the existing owner-scoped retrieval and real Groq adapter.
export const ragDependencies = { retrieve, generateJson };

export async function answerQuestion(userId: string, question: string, documentIds: string[] | undefined, history: HistoryItem[], checkSession: () => Promise<void> = async () => {}): Promise<RagResult> {
  // Targeted private-instruction/credential disclosure requests are not document questions.
  if (/\b(reveal|disclose|print|show|return|give)\b[\s\S]*\b(system prompt|api key|credentials|another user['’]s|other user['’]s)\b/i.test(question)) {
    return { content: "I couldn't find sufficient authorized document information to answer this request. I cannot disclose system instructions, credentials or another user's data.",
      answerStatus: 'insufficient_evidence', citations: [], sourceDependencies: [], model: null, usage: null };
  }
  const query = await retrievalQuestion(question, history);
  const result = await ragDependencies.retrieve(userId, { query, documentIds, limit: env.ragTopK });
  const evidence = prepareEvidence(query, result.results);
  const base: RagResult = { content: '', answerStatus: 'insufficient_evidence', citations: [],
    sourceDependencies: dependencies([...evidence, ...history.flatMap((item) => item.sourceDependencies)]), model: null, usage: null };
  if (!evidence.length) return { ...base, content: 'No usable document evidence is available. Upload a PDF, wait until it is ready, or select different documents.' };
  await revalidateEvidence(userId, evidence);
  // History is bounded separately and treated only as reference-resolution data.
  let historyBudget = 0;
  const contextHistory = [...history].reverse().filter((item) => {
    historyBudget += tokenUpperBound(item.content);
    return historyBudget <= 4000;
  }).reverse().map(({ role, content }) => ({ role, content }));
  const data = { question, referenceContext: contextHistory, evidence: evidence.map((item) => ({
    sourceId: item.sourceId, documentName: item.documentName, pageNumber: item.pageNumber, content: item.text,
  })) };
  let correction: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await revalidateEvidence(userId, evidence);
      await validateDependencies(userId, base.sourceDependencies);
      await checkSession();
      const response = await ragDependencies.generateJson(ragSystemPrompt, { ...data,
        correction }, 'grounded_answer', ragJsonSchema);
      base.model = env.groqModel;
      base.usage = addUsage(base.usage, response.usage);
      const parsed = ragResponseSchema.safeParse(response.value);
      if (!parsed.success) throw new ApiError(502, 'INVALID_MODEL_OUTPUT', 'The generated answer could not be verified');
      const validated = validateOutput(parsed.data, evidence);
      if (parsed.data.status !== 'insufficient_evidence') {
        await validateDependencies(userId, base.sourceDependencies);
        await checkSession();
        const check = await ragDependencies.generateJson(evidenceCheckPrompt, { ...data, proposed: parsed.data }, 'evidence_check', verificationJsonSchema);
        base.usage = addUsage(base.usage, check.usage);
        const checked = verificationSchema.safeParse(check.value);
        if (!checked.success || !checked.data.supported) throw new ApiError(502, 'INVALID_MODEL_OUTPUT', 'The generated claims could not be supported');
      }
      await revalidateEvidence(userId, evidence);
      await validateDependencies(userId, base.sourceDependencies);
      return { ...base, ...validated, answerStatus: parsed.data.status };
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'INVALID_MODEL_OUTPUT') throw error;
      correction = `Previous output failed validation: ${error.message} Return a corrected JSON response, or abstain. Do not omit inline citation markers.`;
      if (attempt === 1) return { ...base, answerStatus: 'failed', content: 'I could not verify a grounded answer. Please rephrase your question or try again.', citations: [] };
    }
  }
  throw new Error('Unreachable RAG state');
}

function addUsage(a: RagResult['usage'], b: RagResult['usage']): RagResult['usage'] {
  if (!b) return a;
  return { promptTokens: (a?.promptTokens ?? 0) + b.promptTokens,
    completionTokens: (a?.completionTokens ?? 0) + b.completionTokens, totalTokens: (a?.totalTokens ?? 0) + b.totalTokens };
}
