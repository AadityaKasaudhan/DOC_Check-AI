import { parentPort, workerData } from 'node:worker_threads';
import { extractPdf } from '../services/pdf-extraction.service.js';

interface Input { data: Uint8Array; maxPages: number }
const input = workerData as Input;

try {
  const summary = await extractPdf(input.data, input.maxPages, (page) => {
    parentPort?.postMessage({ type: 'page', page });
  }, (pageCount) => parentPort?.postMessage({ type: 'metadata', pageCount }));
  parentPort?.postMessage({ type: 'done', summary });
} catch (error) {
  const code = error instanceof Error ? error.message : 'INVALID_PDF';
  parentPort?.postMessage({ type: 'error', code });
}
