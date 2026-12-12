import { parentPort } from 'node:worker_threads';
import { pipeline } from '@huggingface/transformers';
import { env } from '../config/env.js';

type Extractor = Awaited<ReturnType<typeof pipeline<'feature-extraction'>>>;
let modelPromise: Promise<Extractor> | undefined;

async function model(): Promise<Extractor> {
  modelPromise ??= pipeline('feature-extraction', env.embeddingModel, {
    revision: env.embeddingModelRevision,
    cache_dir: env.embeddingCacheDir,
    device: 'cpu',
    dtype: 'q8',
  }).catch((error: unknown) => { modelPromise = undefined; throw error; });
  return modelPromise;
}

let queue = Promise.resolve();
parentPort?.on('message', (message: { id: number; texts: string[] }) => {
  queue = queue.then(async () => {
    try {
      const extractor = await model();
      const output = await extractor(message.texts, { pooling: 'mean', normalize: true });
      const dims = output.dims;
      if (dims.length !== 2 || dims[0] !== message.texts.length || dims[1] !== env.embeddingDimensions) {
        throw new Error('Invalid model output shape');
      }
      const data = output.data as Float32Array;
      const vectors = message.texts.map((_, index) =>
        Array.from(data.slice(index * env.embeddingDimensions, (index + 1) * env.embeddingDimensions)));
      if (vectors.some((vector) => vector.some((value) => !Number.isFinite(value)) || Math.hypot(...vector) < 0.5)) {
        throw new Error('Invalid model output values');
      }
      parentPort?.postMessage({ id: message.id, vectors });
    } catch {
      parentPort?.postMessage({ id: message.id, error: 'Embedding model unavailable or inference failed' });
    }
  });
});
