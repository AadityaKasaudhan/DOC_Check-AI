import mongoose from 'mongoose';
import { ChatMessage } from '../models/chat-message.model.js';
import { ChatSession } from '../models/chat-session.model.js';
import { Document } from '../models/document.model.js';
import { DocumentChunk } from '../models/document-chunk.model.js';
import { DocumentPage } from '../models/document-page.model.js';
import { DocumentVersion } from '../models/document-version.model.js';
import { ApiError } from '../utils/api-error.js';
import { deleteStoredPdf } from './file-storage.service.js';

export const DELETED_SOURCE_PLACEHOLDER = 'This answer is no longer available because a source document was deleted.';
export const REPLACED_SOURCE_PLACEHOLDER = 'This answer is no longer current because its source document has been updated. Ask your question again to retrieve the latest information.';

// Narrow test seam for simulating storage cleanup failures without altering production behavior.
export const lifecycleDependencies = { deleteStoredPdf };

async function purgeDocumentStorage(
  userId: mongoose.Types.ObjectId,
  documentId: mongoose.Types.ObjectId,
  knownFileIds: mongoose.Types.ObjectId[] = [],
): Promise<void> {
  const versions = await DocumentVersion.find({ documentId, userId }, { gridFsFileId: 1 });
  const fileIds = new Map<string, mongoose.Types.ObjectId>();
  for (const id of knownFileIds) fileIds.set(id.toString(), id);
  for (const version of versions) {
    if (version.gridFsFileId) fileIds.set(version.gridFsFileId.toString(), version.gridFsFileId);
  }
  for (const fileId of fileIds.values()) {
    await lifecycleDependencies.deleteStoredPdf(fileId);
  }
  await DocumentChunk.deleteMany({ documentId, userId });
  await DocumentPage.deleteMany({ documentId, userId });
  await DocumentVersion.deleteMany({ documentId, userId });
  await Document.deleteOne({ _id: documentId, userId, status: 'deleting' });
}

export async function deleteDocument(userIdText: string, documentIdText: string): Promise<{ documentId: string; deleted: true }> {
  const userId = new mongoose.Types.ObjectId(userIdText);
  const documentId = new mongoose.Types.ObjectId(documentIdText);
  let knownFileIds: mongoose.Types.ObjectId[] = [];

  await mongoose.connection.transaction(async (transaction) => {
    const document = await Document.findOne({ _id: documentId, userId }).session(transaction);
    if (!document) throw new ApiError(404, 'NOT_FOUND', 'Document not found');

    const versions = await DocumentVersion.find({ documentId, userId }).session(transaction);
    knownFileIds = versions.map((version) => version.gridFsFileId).filter((id): id is mongoose.Types.ObjectId => !!id);

    if (document.status !== 'deleting') {
      await Document.collection.updateOne(
        { _id: documentId, userId },
        {
          $set: { status: 'deleting', activeVersionId: null, deletionStartedAt: new Date() },
          $inc: { chatReadFence: 1 },
        },
        { session: transaction },
      );
      await DocumentVersion.collection.updateMany(
        { documentId, userId },
        {
          $set: { status: 'deleting', indexingLease: null },
          $inc: { chatReadFence: 1 },
        },
        { session: transaction },
      );
      await ChatSession.updateMany(
        { userId, selectedDocumentIds: documentId },
        {
          $pull: { selectedDocumentIds: documentId },
          $inc: { scopeRevision: 1 },
          $set: { pendingRequestId: null, generationId: null, leaseUntil: null },
        },
        { session: transaction },
      );
      await ChatMessage.updateMany(
        { userId, role: 'assistant', 'sourceDependencies.documentId': documentIdText },
        {
          $set: {
            content: DELETED_SOURCE_PLACEHOLDER,
            answerStatus: 'invalidated',
            citations: [],
            sourceDependencies: [],
          },
        },
        { session: transaction },
      );
      await ChatMessage.updateMany(
        { userId, role: 'user', 'sourceDependencies.documentId': documentIdText },
        { $set: { answerStatus: 'invalidated' } },
        { session: transaction },
      );
    }
  });

  try {
    await purgeDocumentStorage(userId, documentId, knownFileIds);
  } catch {
    throw new ApiError(500, 'DELETION_INCOMPLETE', 'Document deletion did not complete; retry deletion.');
  }

  return { documentId: documentIdText, deleted: true };
}

export async function cleanupSupersededVersion(
  userId: mongoose.Types.ObjectId,
  documentId: mongoose.Types.ObjectId,
  versionId: mongoose.Types.ObjectId,
): Promise<void> {
  const document = await Document.findOne({ _id: documentId, userId, status: { $ne: 'deleting' } });
  if (!document || document.activeVersionId?.equals(versionId)) return;
  const version = await DocumentVersion.findOne({ _id: versionId, documentId, userId, status: 'superseded' });
  if (!version) return;
  if (version.gridFsFileId) {
    await lifecycleDependencies.deleteStoredPdf(version.gridFsFileId);
    await DocumentVersion.updateOne({ _id: versionId, userId, status: 'superseded' }, { $set: { gridFsFileId: null } });
  }
  await DocumentChunk.deleteMany({ versionId, userId });
  await DocumentPage.deleteMany({ versionId, userId });
}

export async function recoverInterruptedDeletions(): Promise<void> {
  const cutoff = new Date(Date.now() - 60_000);
  const stale = await Document.find({ status: 'deleting', deletionStartedAt: { $lt: cutoff } });
  for (const document of stale) {
    await purgeDocumentStorage(document.userId, document._id).catch(() => {});
  }
  const superseded = await DocumentVersion.find({ status: 'superseded', gridFsFileId: { $ne: null } });
  for (const version of superseded) {
    await cleanupSupersededVersion(version.userId, version.documentId, version._id).catch(() => {});
  }
}
