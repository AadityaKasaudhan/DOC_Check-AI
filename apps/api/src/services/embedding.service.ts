import { Worker } from 'node:worker_threads';
import { AutoTokenizer } from '@huggingface/transformers';
import { env } from '../config/env.js';

let tokenizerPromise: ReturnType<typeof AutoTokenizer.from_pretrained> | undefined;
export function getTokenizer() {
  tokenizerPromise ??= AutoTokenizer.from_pretrained(env.embeddingModel, {
    revision: env.embeddingModelRevision, cache_dir: env.embeddingCacheDir,
  }).catch((error: unknown) => { tokenizerPromise = undefined; throw error; });
  return tokenizerPromise;
}

export async function countTokens(text: string): Promise<number> {
  const tokenizer = await getTokenizer();
  return tokenizer.encode(text, { add_special_tokens: true }).length;
}

let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, { resolve: (vectors: number[][]) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

function terminateWith(error: Error) {
  const old = worker;
  worker = undefined;
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
  pending.clear();
  if (old) void old.terminate();
}

function getWorker(): Worker {
  if (worker) return worker;
  const isSource = import.meta.url.endsWith('.ts');
  const url = new URL(isSource ? '../../dist/workers/embedding.worker.js' : '../workers/embedding.worker.js', import.meta.url);
  const created = new Worker(url, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 768 } });
  worker = created;
  created.on('message', (message: { id: number; vectors?: number[][]; error?: string }) => {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error || !message.vectors) entry.reject(new Error(message.error ?? 'Embedding failed'));
    else entry.resolve(message.vectors);
  });
  created.on('error', () => terminateWith(new Error('Embedding worker failed')));
  created.on('exit', () => {
    if (worker === created) terminateWith(new Error('Embedding worker stopped'));
  });
  return created;
}

export async function embedBatch(texts: string[]): Promise<number[][]> {
  if (!texts.length || texts.length > env.embeddingBatchSize || texts.some((text) => !text.trim())) {
    throw new Error('Invalid embedding batch');
  }
  if (pending.size >= 64) throw new Error('Embedding worker is busy');
  const id = ++nextId;
  const result = await new Promise<number[][]>((resolve, reject) => {
    const timer = setTimeout(() => terminateWith(new Error('Embedding timed out')), 300_000);
    pending.set(id, { resolve, reject, timer });
    getWorker().postMessage({ id, texts });
  });
  if (result.length !== texts.length || result.some((vector) =>
    vector.length !== env.embeddingDimensions || vector.some((value) => !Number.isFinite(value)) ||
    Math.hypot(...vector) < 0.5)) throw new Error('Invalid embedding result');
  return result;
}

export async function embedText(text: string): Promise<number[]> {
  return (await embedBatch([text]))[0];
}

export function stopEmbeddingWorker(): void {
  terminateWith(new Error('Server stopping'));
}
