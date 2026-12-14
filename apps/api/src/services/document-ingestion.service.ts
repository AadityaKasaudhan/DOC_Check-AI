import { Worker } from 'node:worker_threads';
import mongoose, { type HydratedDocument } from 'mongoose';
import { env } from '../config/env.js';
import { Document } from '../models/document.model.js';
import { DocumentPage } from '../models/document-page.model.js';
import { DocumentVersion, type DocumentVersionRecord } from '../models/document-version.model.js';
import type { ExtractedPage } from './pdf-extraction.service.js';
import { deleteStoredPdf, readPdfBuffer } from './file-storage.service.js';
import { processNextIndexing, recoverInterruptedIndexing } from './document-indexing.service.js';
import { recoverInterruptedDeletions } from './document-lifecycle.service.js';
import { stopEmbeddingWorker } from './embedding.service.js';

const failureMessages: Record<string, string> = {
  SCANNED_PDF: 'This PDF appears to contain scanned images without extractable text. OCR is not supported in this version.',
  PASSWORD_PROTECTED: 'Password-protected PDFs are not supported.',
  PAGE_LIMIT: 'PDF exceeds the configured page limit.',
  PAGE_COMPLEXITY: 'A PDF page is too complex to extract safely.',
  EMPTY_PDF: 'PDF contains no pages.',
  TIMEOUT: 'PDF processing timed out.',
  STORAGE_FAILED: 'PDF storage failed.',
  INVALID_PDF: 'PDF could not be extracted.',
};

type Version = HydratedDocument<DocumentVersionRecord>;
type WorkerMessage =
  | { type: 'metadata'; pageCount: number }
  | { type: 'page'; page: ExtractedPage }
  | { type: 'done'; summary: { pageCount: number; totalCharacters: number; warningCount: number } }
  | { type: 'error'; code: string };

async function failVersion(version: Version, code: string): Promise<void> {
  const safeCode = code in failureMessages ? code : 'INVALID_PDF';
  await DocumentPage.deleteMany({ versionId: version._id, userId: version.userId });
  if (version.gridFsFileId) await deleteStoredPdf(version.gridFsFileId).catch(() => {});
  await DocumentVersion.updateOne({ _id: version._id, status: { $ne: 'deleting' } }, {
    status: 'failed', gridFsFileId: null, errorCode: safeCode,
    errorMessage: failureMessages[safeCode], processingCompletedAt: new Date(),
  });
  await Document.updateOne({ _id: version.documentId, userId: version.userId, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'failed' });
}

async function extractInWorker(version: Version): Promise<{ pageCount: number; totalCharacters: number; warningCount: number }> {
  if (!version.gridFsFileId) throw new Error('INVALID_PDF');
  const data = await readPdfBuffer(version.gridFsFileId);
  const typescriptWorker = import.meta.url.endsWith('.ts');
  const workerUrl = new URL(typescriptWorker ? '../../dist/workers/pdf.worker.js' : '../workers/pdf.worker.js', import.meta.url);
  const worker = new Worker(workerUrl, {
    workerData: { data: new Uint8Array(data), maxPages: env.maxPdfPages },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  let writeQueue = Promise.resolve();
  let writeError: unknown;
  let settled = false;
  let receivedDone = false;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void worker.terminate(); }, env.documentProcessingTimeoutMs);
  try {
    return await new Promise((resolve, reject) => {
      worker.on('message', (message: WorkerMessage) => {
        if (settled) return;
        if (message.type === 'metadata') {
          writeQueue = writeQueue.then(async () => {
            if (!writeError) await DocumentVersion.updateOne({ _id: version._id }, { pageCount: message.pageCount });
          }).catch((error: unknown) => { writeError = error; });
        } else if (message.type === 'page') {
          writeQueue = writeQueue.then(async () => {
            if (writeError) return;
            if (!await DocumentVersion.exists({ _id: version._id, status: 'processing' })) {
              writeError = new Error('VERSION_ABORTED');
              void worker.terminate();
              return;
            }
            await DocumentPage.create({
              userId: version.userId, documentId: version.documentId, versionId: version._id, ...message.page,
            });
            await DocumentVersion.updateOne({ _id: version._id, status: 'processing' }, { $inc: { pagesProcessed: 1 } });
          }).catch((error: unknown) => { writeError = error; });
        } else if (message.type === 'done') {
          receivedDone = true;
          clearTimeout(timer);
          void writeQueue.then(() => {
            settled = true;
            if (writeError) reject(writeError);
            else resolve(message.summary);
          });
        } else {
          settled = true;
          reject(new Error(message.code));
        }
      });
      worker.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
      worker.once('exit', () => { if (!settled && !receivedDone) { settled = true; reject(new Error(timedOut ? 'TIMEOUT' : 'WORKER_FAILED')); } });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate().catch(() => {});
  }
}

export async function processNextDocument(): Promise<boolean> {
  const version = await DocumentVersion.findOneAndUpdate(
    { status: 'pending', gridFsFileId: { $ne: null } },
    { status: 'processing', processingStartedAt: new Date() },
    { sort: { createdAt: 1 }, returnDocument: 'after' },
  );
  if (!version) return false;
  await Document.updateOne({ _id: version.documentId, userId: version.userId, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'processing' });
  try {
    const summary = await extractInWorker(version);
    const count = await DocumentPage.countDocuments({ versionId: version._id, userId: version.userId });
    if (count !== summary.pageCount) throw new Error('INVALID_PDF');
    const updated = await DocumentVersion.updateOne({ _id: version._id, status: 'processing' }, {
      status: 'extracted', pageCount: summary.pageCount,
      extractionMetadata: { totalCharacters: summary.totalCharacters, warningCount: summary.warningCount },
      processingCompletedAt: new Date(),
    });
    if (!updated.modifiedCount) {
      await DocumentPage.deleteMany({ versionId: version._id, userId: version.userId });
      return true;
    }
    await Document.updateOne({ _id: version.documentId, userId: version.userId, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'extracted' });
  } catch (error) {
    await failVersion(version, error instanceof Error ? error.message : 'INVALID_PDF');
  }
  return true;
}

export async function recoverInterruptedDocuments(): Promise<void> {
  const cutoff = new Date(Date.now() - env.documentProcessingTimeoutMs);
  const uploadCutoff = new Date(Date.now() - Math.max(env.documentProcessingTimeoutMs, 15 * 60_000));
  const stale = await DocumentVersion.find({
    $or: [
      { status: 'processing', processingStartedAt: { $lt: cutoff } },
      { status: 'uploading', updatedAt: { $lt: uploadCutoff } },
    ],
  });
  for (const version of stale) {
    await failVersion(version, 'TIMEOUT');
    if (version.gridFsFileId && mongoose.connection.db) {
      await mongoose.connection.db.collection(`${env.gridFsBucketName}.chunks`)
        .deleteMany({ files_id: version.gridFsFileId });
    }
  }
}

let wakeProcessor: (() => void) | undefined;

export function notifyDocumentPending(): void {
  wakeProcessor?.();
}

export function startDocumentProcessor(): () => Promise<void> {
  const activeExtraction = new Set<Promise<void>>();
  const activeIndexing = new Set<Promise<void>>();
  let stopped = false;
  let claiming = false;
  const pump = () => {
    if (stopped || claiming) return;
    claiming = true;
    try {
      while (!stopped && activeExtraction.size < env.maxConcurrentDocumentJobs) {
        // Claims are atomic in MongoDB; launch at most the configured concurrency.
        let foundJob = false;
        const tracked = processNextDocument().then((found) => {
          foundJob = found;
        }).catch(() => {
          console.error('Document processing job failed');
        }).finally(() => { activeExtraction.delete(tracked); if (foundJob && !stopped) pump(); });
        activeExtraction.add(tracked);
      }
      while (!stopped && activeIndexing.size < env.maxConcurrentIndexingJobs) {
        let foundJob = false;
        const tracked = processNextIndexing().then((found) => {
          foundJob = found;
        }).catch(() => {
          console.error('Document indexing job failed');
        }).finally(() => { activeIndexing.delete(tracked); if (foundJob && !stopped) pump(); });
        activeIndexing.add(tracked);
      }
    } finally {
      claiming = false;
    }
  };
  const recover = async () => {
    await recoverInterruptedDocuments();
    await recoverInterruptedIndexing();
    await recoverInterruptedDeletions();
    pump();
  };
  const interval = setInterval(() => { void recover().catch(() => {}); }, 5000);
  wakeProcessor = pump;
  void recover().catch(() => console.error('Document recovery failed'));
  return async () => {
    stopped = true;
    clearInterval(interval);
    wakeProcessor = undefined;
    await Promise.allSettled([...activeExtraction, ...activeIndexing]);
    stopEmbeddingWorker();
  };
}
