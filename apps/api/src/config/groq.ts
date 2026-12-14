import Groq from 'groq-sdk';
import { env, getGroqKey } from './env.js';
import { ApiError } from '../utils/api-error.js';

// Explicit capability profiles, not a silent fallback chain. Availability is checked remotely.
export const modelProfiles: Record<string, { context: number; maxOutput: number; jsonMode: 'json_object' | 'json_schema' }> = {
  // Live complex-schema calls returned json_validate_failed despite advertised schema support.
  // Use supported JSON mode explicitly, with schema instructions and mandatory backend validation.
  'qwen/qwen3.8-27b': { context: 131072, maxOutput: 16384, jsonMode: 'json_object' },
  'openai/gpt-oss-120b': { context: 131072, maxOutput: 65536, jsonMode: 'json_schema' },
  'openai/gpt-oss-20b': { context: 131072, maxOutput: 65536, jsonMode: 'json_schema' },
};
let client: Groq | undefined;
export function getGroqClient(): Groq {
  let key: string | null;
  try { key = getGroqKey(); } catch { throw new ApiError(503, 'GROQ_CONFIGURATION', 'Chat provider configuration is invalid'); }
  if (!key || !env.groqModel) throw new ApiError(503, 'GROQ_NOT_CONFIGURED', 'Chat is not configured. Ask the administrator to configure Groq.');
  const profile = modelProfiles[env.groqModel];
  if (!profile || env.groqMaxOutputTokens > profile.maxOutput) {
    throw new ApiError(503, 'GROQ_MODEL_UNSUPPORTED', 'The configured chat model is not supported');
  }
  // Retry policy is centralized in groq.service; prevent nested SDK retries.
  return client ??= new Groq({ apiKey: key, timeout: env.groqTimeoutMs, maxRetries: 0 });
}
