import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { ChatMessage } from '../models/chat-message.model.js';
import { Document } from '../models/document.model.js';
import { DocumentChunk } from '../models/document-chunk.model.js';
import { DocumentPage } from '../models/document-page.model.js';
import { DocumentVersion } from '../models/document-version.model.js';
import { chunkPages } from './chunking.service.js';
import { cleanupSupersededVersion, REPLACED_SOURCE_PLACEHOLDER } from './document-lifecycle.service.js';
import { embedBatch } from './embedding.service.js';
import { waitForVersionVisibility } from './vector-search.service.js';

const maxAttempts = 3;

async function withOptionalTransaction<T>(operation: (session?: mongoose.ClientSession) => Promise<T>): Promise<T> {
  try {
    return await mongoose.connection.transaction(async (session) => operation(session));
  } catch (error) {
    const code = (error as { code?: number })?.code;
    const message = error instanceof Error ? error.message : '';
    if (env.nodeEnv !== 'production' &&
        (code === 20 || /Transaction numbers are only allowed on a replica set/i.test(message))) {
      return operation(undefined);
    }
    throw error;
  }
}

async function ownedLatest(version: { _id: mongoose.Types.ObjectId; documentId: mongoose.Types.ObjectId; userId: mongoose.Types.ObjectId }) {
  return Document.findOne({
    _id: version.documentId, userId: version.userId, latestVersionId: version._id,
  });
}

async function leaseValid(versionId: mongoose.Types.ObjectId, lease: string): Promise<boolean> {
  return !!await DocumentVersion.exists({ _id: versionId, status: 'indexing', indexingLease: lease });
}

export async function processNextIndexing(): Promise<boolean> {
  const lease = randomUUID();
  const version = await DocumentVersion.findOneAndUpdate(
    {
      status: 'extracted', $or: [
        { indexingAttempts: { $lt: maxAttempts } },
        { indexingAttempts: { $exists: false } },
      ]
    },
    {
      $set: {
        status: 'indexing', indexingLease: lease, indexingStartedAt: new Date(),
        indexingCompletedAt: null, indexingErrorCode: null, indexingErrorMessage: null,
        chunkCount: 0, embeddedChunkCount: 0
      },
      $inc: { indexingAttempts: 1 }
    },
    { sort: { createdAt: 1 }, returnDocument: 'after' },
  );
  if (!version) return false;
  const document = await ownedLatest(version);
  if (!document) {
    await DocumentVersion.updateOne({ _id: version._id, indexingLease: lease }, {
      status: 'failed', indexingErrorCode: 'INVALID_VERSION', indexingErrorMessage: 'Document version is no longer current.',
    });
    return true;
  }
  await Document.updateOne({ _id: document._id, userId: version.userId, latestVersionId: version._id, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'indexing' });
  try {
    const pages = await DocumentPage.find({ versionId: version._id, userId: version.userId }).sort({ pageNumber: 1 });
    if (!pages.length || pages.length !== version.pageCount) throw new Error('MISSING_PAGES');
    const chunks = await chunkPages(pages);
    if (!chunks.length) throw new Error('NO_CHUNKS');
    await DocumentChunk.deleteMany({ versionId: version._id, userId: version.userId });
    await DocumentVersion.updateOne({ _id: version._id, indexingLease: lease }, { chunkCount: chunks.length });
    for (let offset = 0; offset < chunks.length; offset += env.embeddingBatchSize) {
      if (!await leaseValid(version._id, lease)) throw new Error('LEASE_LOST');
      const batch = chunks.slice(offset, offset + env.embeddingBatchSize);
      const vectors = await embedBatch(batch.map((chunk) => chunk.embeddingText));
      if (!await leaseValid(version._id, lease)) throw new Error('LEASE_LOST');
      await DocumentChunk.insertMany(batch.map((chunk, index) => ({
        ...chunk, userId: version.userId, documentId: version.documentId, versionId: version._id,
        embedding: vectors[index], embeddingModel: env.embeddingModel,
        embeddingModelRevision: env.embeddingModelRevision, embeddingDimensions: env.embeddingDimensions,
      })));
      if (!await leaseValid(version._id, lease)) {
        await DocumentChunk.deleteMany({ versionId: version._id, userId: version.userId });
        throw new Error('LEASE_LOST');
      }
      await DocumentVersion.updateOne({ _id: version._id, indexingLease: lease },
        { embeddedChunkCount: offset + batch.length });
    }
    const count = await DocumentChunk.countDocuments({
      versionId: version._id, userId: version.userId,
      embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision
    });
    if (count !== chunks.length) throw new Error('CHUNK_COUNT_MISMATCH');
    const first = await DocumentChunk.findOne({ versionId: version._id }).select('+embedding');
    if (!first || !await waitForVersionVisibility(version._id, version.userId, first.embedding, count)) {
      throw new Error('VECTOR_INDEX_UNAVAILABLE');
    }
    const previousActiveVersionId = await withOptionalTransaction<mongoose.Types.ObjectId | null>(async (session) => {
      const currentDoc = await Document.findOne({
        _id: document._id, userId: version.userId, latestVersionId: version._id, status: { $ne: 'deleting' },
      }).session(session ?? null);
      if (!currentDoc) throw new Error('LEASE_LOST');
      const currentVer = await DocumentVersion.findOne({ _id: version._id, status: 'indexing', indexingLease: lease }).session(session ?? null);
      if (!currentVer) throw new Error('LEASE_LOST');
      const verifiedChunks = await DocumentChunk.countDocuments({
        versionId: version._id, userId: version.userId,
        embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision,
      }).session(session ?? null);
      if (verifiedChunks !== chunks.length) throw new Error('CHUNK_COUNT_MISMATCH');

      const prevId = currentDoc.activeVersionId;

      await DocumentVersion.collection.updateOne(
        { _id: version._id, status: 'indexing', indexingLease: lease },
        {
          $set: {
            status: 'ready', indexingCompletedAt: new Date(), indexingLease: null,
            embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision,
            embeddingDimensions: env.embeddingDimensions, indexingErrorCode: null, indexingErrorMessage: null,
          },
          $inc: { chatReadFence: 1 },
        },
        { session },
      );
      await Document.collection.updateOne(
        { _id: document._id, userId: version.userId, latestVersionId: version._id, status: { $ne: 'deleting' } },
        { $set: { status: 'ready', activeVersionId: version._id }, $inc: { chatReadFence: 1 } },
        { session },
      );

      if (prevId && !prevId.equals(version._id)) {
        await DocumentVersion.collection.updateOne(
          { _id: prevId, documentId: document._id, userId: version.userId },
          { $set: { status: 'superseded' }, $inc: { chatReadFence: 1 } },
          { session },
        );
        const prevVerStr = prevId.toString();
        await ChatMessage.updateMany(
          { userId: version.userId, role: 'assistant', 'sourceDependencies.versionId': prevVerStr },
          {
            $set: {
              content: REPLACED_SOURCE_PLACEHOLDER,
              answerStatus: 'invalidated',
              citations: [],
              sourceDependencies: [],
            },
          },
          { session },
        );
        await ChatMessage.updateMany(
          { userId: version.userId, role: 'user', 'sourceDependencies.versionId': prevVerStr },
          { $set: { answerStatus: 'invalidated' } },
          { session },
        );
      }
      return prevId;
    });
    if (previousActiveVersionId && !previousActiveVersionId.equals(version._id)) {
      await cleanupSupersededVersion(version.userId, document._id, previousActiveVersionId).catch(() => { });
    }
  } catch (error) {
    const code = error instanceof Error && ['MISSING_PAGES', 'NO_CHUNKS', 'CHUNK_COUNT_MISMATCH', 'VECTOR_INDEX_UNAVAILABLE', 'LEASE_LOST'].includes(error.message)
      ? error.message : 'INDEXING_FAILED';
    if (code === 'LEASE_LOST') {
      const stillActive = await DocumentVersion.exists({ _id: version._id, status: { $ne: 'deleting' } });
      if (!stillActive) await DocumentChunk.deleteMany({ versionId: version._id, userId: version.userId });
    } else {
      await DocumentChunk.deleteMany({ versionId: version._id, userId: version.userId });
      await DocumentVersion.updateOne({ _id: version._id, status: 'indexing', indexingLease: lease }, {
        status: 'failed', indexingCompletedAt: new Date(), indexingErrorCode: code,
        indexingErrorMessage: code === 'VECTOR_INDEX_UNAVAILABLE'
          ? 'Vector search index is unavailable or still synchronizing. Retry after configuring Atlas.'
          : 'Document indexing failed. The original PDF and extracted pages were preserved.',
      });
      await Document.updateOne({ _id: document._id, userId: version.userId, latestVersionId: version._id, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'failed' });
    }
  }
  return true;
}

export async function recoverInterruptedIndexing(): Promise<void> {
  const cutoff = new Date(Date.now() - 10 * 60_000);
  const stale = await DocumentVersion.find({ status: 'indexing', indexingStartedAt: { $lt: cutoff } });
  for (const version of stale) {
    const newStatus = version.indexingAttempts >= maxAttempts ? 'failed' : 'extracted';
    const changed = await DocumentVersion.updateOne({
      _id: version._id, status: 'indexing',
      indexingLease: version.indexingLease
    }, {
      status: newStatus, indexingLease: null, indexingErrorCode: 'INTERRUPTED',
      indexingErrorMessage: 'Indexing was interrupted; retry is available.',
      chunkCount: 0, embeddedChunkCount: 0,
    });
    if (changed.modifiedCount) {
      await DocumentChunk.deleteMany({ versionId: version._id, userId: version.userId });
      await Document.updateOne({ _id: version.documentId, userId: version.userId, latestVersionId: version._id }, { status: newStatus });
    }
  }
}

export async function retryIndexing(userId: mongoose.Types.ObjectId, documentId: mongoose.Types.ObjectId) {
  const document = await Document.findOne({ _id: documentId, userId });
  if (!document?.latestVersionId) return null;
  const version = await DocumentVersion.findOne({ _id: document.latestVersionId, documentId, userId });
  if (!version || version.indexingAttempts >= maxAttempts ||
    !((version.status === 'failed' && version.indexingAttempts > 0) ||
      (version.status === 'extracted' && version.indexingErrorCode))) return null;
  if (await DocumentPage.countDocuments({ versionId: version._id, userId }) !== version.pageCount) return null;
  const updated = await DocumentVersion.updateOne({ _id: version._id, userId, status: version.status },
    { status: 'extracted', indexingErrorCode: null, indexingErrorMessage: null });
  if (!updated.matchedCount) return null;
  await Document.updateOne({ _id: documentId, userId, latestVersionId: version._id, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'extracted' });
  return { documentId: document.id as string, versionId: version.id as string, status: 'extracted' };
}
