import 'dotenv/config';
import { z } from 'zod';

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  FRONTEND_URL: z.url().default('http://localhost:3000'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(100).default(20),
  MAX_PDF_PAGES: z.coerce.number().int().min(1).max(1000).default(500),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().min(1).max(1000).default(50),
  MAX_STORAGE_MB_PER_USER: z.coerce.number().int().min(1).max(10_000).default(1000),
  MAX_CONCURRENT_DOCUMENT_JOBS: z.coerce.number().int().min(1).max(8).default(2),
  DOCUMENT_PROCESSING_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(120_000),
  GRIDFS_BUCKET_NAME: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).default('documents'),
  EMBEDDING_MODEL: z.literal('Xenova/all-MiniLM-L6-v2').default('Xenova/all-MiniLM-L6-v2'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(384).max(384).default(384),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(32).default(16),
  EMBEDDING_CACHE_DIR: z.string().min(1).default('.cache/models'),
  CHUNK_SIZE_TOKENS: z.coerce.number().int().min(32).max(254).default(200),
  CHUNK_OVERLAP_TOKENS: z.coerce.number().int().min(0).max(100).default(40),
  VECTOR_INDEX_NAME: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/).default('document_chunk_vector_index'),
  VECTOR_SEARCH_TOP_K: z.coerce.number().int().min(1).max(20).default(8),
  VECTOR_SEARCH_NUM_CANDIDATES: z.coerce.number().int().min(20).max(2000).default(160),
  MAX_CONCURRENT_INDEXING_JOBS: z.coerce.number().int().min(1).max(2).default(1),
  MAX_SEARCH_QUERY_LENGTH: z.coerce.number().int().min(100).max(5000).default(2000),
  MAX_RETRIEVAL_CHUNKS: z.coerce.number().int().min(1).max(20).default(20),
  GROQ_MODEL: z.string().trim().max(100).default(''),
  GROQ_TEMPERATURE: z.coerce.number().min(0).max(1).default(0.1),
  GROQ_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(8192).default(2048),
  GROQ_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(30000),
  GROQ_MAX_RETRIES: z.coerce.number().int().min(0).max(2).default(2),
  GROQ_MAX_CONCURRENT_REQUESTS: z.coerce.number().int().min(1).max(10).default(2),
  RAG_TOP_K: z.coerce.number().int().min(1).max(20).default(8),
  RAG_MAX_CONTEXT_TOKENS: z.coerce.number().int().min(1000).max(12000).default(6000),
  RAG_MAX_QUESTION_LENGTH: z.coerce.number().int().min(100).max(2000).default(2000),
  RAG_MAX_HISTORY_MESSAGES: z.coerce.number().int().min(0).max(10).default(6),
  RAG_MAX_SELECTED_DOCUMENTS: z.coerce.number().int().min(1).max(20).default(20),
  CHAT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(10),
});

const secretSchema = z.object({
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//, 'must be a MongoDB URI'),
  JWT_SECRET: z.string().min(32, 'must contain at least 32 characters'),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'must be a duration such as 1d').refine((value) => {
    const amount = Number(value.slice(0, -1));
    const unit = value.slice(-1);
    const seconds: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
    return Number.isSafeInteger(amount) && amount * seconds[unit] >= 1 && amount * seconds[unit] <= 30 * 86400;
  }, 'must be between 1 second and 30 days').default('1d'),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid server configuration: ${fields}`);
  }
  return result.data;
}

const base = parseOrThrow(baseSchema, process.env);
if (base.CHUNK_OVERLAP_TOKENS >= base.CHUNK_SIZE_TOKENS ||
    base.VECTOR_SEARCH_NUM_CANDIDATES < base.MAX_RETRIEVAL_CHUNKS ||
    base.VECTOR_SEARCH_NUM_CANDIDATES < base.VECTOR_SEARCH_TOP_K) {
  throw new Error('Invalid server configuration: chunk overlap or vector candidate count');
}

export const env = {
  nodeEnv: base.NODE_ENV,
  port: base.PORT,
  frontendUrl: base.FRONTEND_URL,
  trustProxyHops: base.TRUST_PROXY_HOPS,
  maxUploadBytes: base.MAX_UPLOAD_SIZE_MB * 1024 * 1024,
  maxPdfPages: base.MAX_PDF_PAGES,
  maxDocumentsPerUser: base.MAX_DOCUMENTS_PER_USER,
  maxStorageBytesPerUser: base.MAX_STORAGE_MB_PER_USER * 1024 * 1024,
  maxConcurrentDocumentJobs: base.MAX_CONCURRENT_DOCUMENT_JOBS,
  documentProcessingTimeoutMs: base.DOCUMENT_PROCESSING_TIMEOUT_MS,
  gridFsBucketName: base.GRIDFS_BUCKET_NAME,
  embeddingModel: base.EMBEDDING_MODEL,
  embeddingModelRevision: '751bff37182d3f1213fa05d7196b954e230abad9',
  embeddingDimensions: base.EMBEDDING_DIMENSIONS,
  embeddingBatchSize: base.EMBEDDING_BATCH_SIZE,
  embeddingCacheDir: base.EMBEDDING_CACHE_DIR,
  chunkSizeTokens: base.CHUNK_SIZE_TOKENS,
  chunkOverlapTokens: base.CHUNK_OVERLAP_TOKENS,
  vectorIndexName: base.VECTOR_INDEX_NAME,
  vectorSearchTopK: base.VECTOR_SEARCH_TOP_K,
  vectorSearchNumCandidates: base.VECTOR_SEARCH_NUM_CANDIDATES,
  maxConcurrentIndexingJobs: base.MAX_CONCURRENT_INDEXING_JOBS,
  maxSearchQueryLength: base.MAX_SEARCH_QUERY_LENGTH,
  maxRetrievalChunks: base.MAX_RETRIEVAL_CHUNKS,
  groqModel: base.GROQ_MODEL,
  groqTemperature: base.GROQ_TEMPERATURE,
  groqMaxOutputTokens: base.GROQ_MAX_OUTPUT_TOKENS,
  groqTimeoutMs: base.GROQ_TIMEOUT_MS,
  groqMaxRetries: base.GROQ_MAX_RETRIES,
  groqMaxConcurrentRequests: base.GROQ_MAX_CONCURRENT_REQUESTS,
  ragTopK: base.RAG_TOP_K,
  ragMaxContextTokens: base.RAG_MAX_CONTEXT_TOKENS,
  ragMaxQuestionLength: base.RAG_MAX_QUESTION_LENGTH,
  ragMaxHistoryMessages: base.RAG_MAX_HISTORY_MESSAGES,
  ragMaxSelectedDocuments: base.RAG_MAX_SELECTED_DOCUMENTS,
  chatRateLimitPerMinute: base.CHAT_RATE_LIMIT_PER_MINUTE,
};

export function getGroqKey(): string | null {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) return null;
  if (key.length < 20 || key.length > 256 || /\s/.test(key)) throw new Error('Invalid server configuration: GROQ_API_KEY');
  return key;
}

export function getServerSecrets() {
  const parsed = parseOrThrow(secretSchema, process.env);
  return {
    mongodbUri: parsed.MONGODB_URI,
    jwtSecret: parsed.JWT_SECRET,
    jwtExpiresIn: parsed.JWT_EXPIRES_IN,
  };
}
