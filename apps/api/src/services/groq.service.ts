import Groq from 'groq-sdk';
import type { ChatCompletionCreateParamsNonStreaming } from 'groq-sdk/resources/chat/completions';
import { env } from '../config/env.js';
import { getGroqClient, modelProfiles } from '../config/groq.js';
import { ApiError } from '../utils/api-error.js';
import type { Usage } from '../types/chat.js';

let active = 0;
let validatedUntil = 0;
export const groqTransport = {
  models: () => getGroqClient().models.list(),
  complete: (input: ChatCompletionCreateParamsNonStreaming) =>
    getGroqClient().chat.completions.create(input),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

export function providerError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const status = (error as { status?: number })?.status;
  const payload = (error as { error?: { code?: string; error?: { code?: string } } })?.error;
  if (status === 400 && (payload?.code ?? payload?.error?.code) === 'json_validate_failed') {
    return new ApiError(502, 'INVALID_MODEL_OUTPUT', 'The provider could not produce a valid structured answer');
  }
  if (status === 401 || status === 403) return new ApiError(503, 'GROQ_AUTH_FAILED', 'Chat provider authentication failed. Contact the administrator.');
  if (status === 404) return new ApiError(503, 'GROQ_MODEL_UNAVAILABLE', 'The configured model is unavailable');
  if (status === 429) return new ApiError(429, 'GROQ_RATE_LIMITED', 'Chat provider is rate limited. Please retry shortly.');
  if (status === 400 || status === 422) return new ApiError(502, 'GROQ_REQUEST_REJECTED', 'Chat provider rejected the request or context size');
  if (error instanceof Groq.APIConnectionTimeoutError || (error as Error)?.name === 'AbortError') {
    return new ApiError(504, 'GROQ_TIMEOUT', 'Chat provider timed out. Please retry.');
  }
  return new ApiError(503, 'GROQ_UNAVAILABLE', 'Chat provider is temporarily unavailable');
}

export async function withProviderRetries<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); } catch (error) {
      const status = (error as { status?: number })?.status;
      const transient = status === 429 || status === 408 || (status !== undefined && status >= 500) ||
        error instanceof Groq.APIConnectionError;
      if (!transient || attempt >= env.groqMaxRetries) throw providerError(error);
      const headers = (error as { headers?: Headers })?.headers;
      const retry = headers?.get?.('retry-after');
      const seconds = retry ? Number(retry) : NaN;
      const wait = retry ? (Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry) - Date.now()) : 250 * 2 ** attempt;
      // Do not hold a request for a long provider quota reset; return the actionable 429.
      if (wait > 2000) throw providerError(error);
      await groqTransport.sleep(Math.max(0, Number.isFinite(wait) ? wait : 250));
    }
  }
}

export async function checkGroqAvailability(force = false) {
  getGroqClient();
  if (!force && validatedUntil > Date.now()) return { available: true, model: env.groqModel };
  try {
    const models = await withProviderRetries(() => groqTransport.models());
    const model = models.data.find((item) => item.id === env.groqModel && (item as { active?: boolean }).active !== false);
    if (!model) throw new ApiError(503, 'GROQ_MODEL_UNAVAILABLE', 'The configured model is unavailable to this account');
    validatedUntil = Date.now() + 60_000;
    return { available: true, model: env.groqModel };
  } catch (error) { throw providerError(error); }
}

// One byte per token is a deliberately conservative upper bound for byte-level tokenizers.
export const tokenUpperBound = (text: string) => Buffer.byteLength(text, 'utf8');

export async function generateJson(system: string, data: unknown, name: string, schema: Record<string, unknown>): Promise<{ value: unknown; usage: Usage | null }> {
  if (active >= env.groqMaxConcurrentRequests) throw new ApiError(429, 'CHAT_BUSY', 'Chat is busy. Please retry shortly.');
  active++;
  try {
    await checkGroqAvailability();
    const content = JSON.stringify(data);
    if (tokenUpperBound(system + content + JSON.stringify(schema)) + env.groqMaxOutputTokens + 512 > modelProfiles[env.groqModel].context) {
      throw new ApiError(400, 'CONTEXT_TOO_LARGE', 'Question and evidence exceed the model context budget');
    }
    const completion = await withProviderRetries(() => groqTransport.complete({
      model: env.groqModel, temperature: env.groqTemperature, max_completion_tokens: env.groqMaxOutputTokens,
      reasoning_effort: 'none', reasoning_format: 'hidden', stream: false,
      messages: [{ role: 'system', content: `${system}\nRequired JSON response schema: ${JSON.stringify(schema)}` }, { role: 'user', content }],
      response_format: modelProfiles[env.groqModel].jsonMode === 'json_object' ? { type: 'json_object' } :
        { type: 'json_schema', json_schema: { name, strict: true, schema } },
    }));
    const usage = completion.usage ? { promptTokens: completion.usage.prompt_tokens,
      completionTokens: completion.usage.completion_tokens, totalTokens: completion.usage.total_tokens } : null;
    const text = completion.choices[0]?.message.content;
    if (completion.choices[0]?.finish_reason !== 'stop' || !text || text.length > 40_000) {
      throw new ApiError(502, 'INVALID_MODEL_OUTPUT', 'The model did not produce a complete validated answer');
    }
    try { return { value: JSON.parse(text), usage }; }
    catch { throw new ApiError(502, 'INVALID_MODEL_OUTPUT', 'The model returned an invalid answer'); }
  } finally { active--; }
}
