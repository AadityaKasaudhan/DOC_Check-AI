import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../config/env.js';
import { Document } from '../models/document.model.js';
import { DocumentVersion } from '../models/document-version.model.js';
import { removeTemporaryUpload } from '../middleware/upload.js';
import { ApiError } from '../utils/api-error.js';
import { deleteStoredPdf, storePdf } from './file-storage.service.js';

const titleSchema = z.string().trim().min(1).max(200);

export function safeFileName(original: string): string {
  const base = original.replace(/\\/g, '/').split('/').pop() ?? 'document.pdf';
  return [...base].map((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ||
    '<>:"|?*'.includes(character) ? '_' : character).join('').slice(0, 255) || 'document.pdf';
}

async function hashAndCheckPdf(file: Express.Multer.File): Promise<string> {
  if (file.size < 5) throw new ApiError(400, 'EMPTY_FILE', 'PDF file is empty');
  const handle = await open(file.path, 'r');
  try {
    const signature = Buffer.alloc(5);
    await handle.read(signature, 0, 5, 0);
    if (signature.toString('ascii') !== '%PDF-') {
      throw new ApiError(415, 'UNSUPPORTED_FILE', 'File content is not a PDF');
    }
  } finally {
    await handle.close();
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file.path)) hash.update(chunk);
  return hash.digest('hex');
}

async function checkDuplicateAndQuota(owner: mongoose.Types.ObjectId, fileHash: string, fileSize: number, checkCount: boolean) {
  if (await DocumentVersion.exists({ userId: owner, fileHash, status: { $in: ['uploading', 'pending', 'processing', 'extracted', 'indexing', 'ready'] } })) {
    throw new ApiError(409, 'DUPLICATE_DOCUMENT', 'This document is already in your library');
  }
  const [count, storage] = await Promise.all([
    checkCount ? Document.countDocuments({ userId: owner, status: { $nin: ['failed', 'deleting', 'superseded'] } }) : Promise.resolve(0),
    DocumentVersion.aggregate<{ total: number }>([
      { $match: { userId: owner, status: { $nin: ['failed', 'deleting', 'superseded'] } } },
      { $group: { _id: null, total: { $sum: '$fileSize' } } },
    ]),
  ]);
  if ((checkCount && count >= env.maxDocumentsPerUser) || (storage[0]?.total ?? 0) + fileSize > env.maxStorageBytesPerUser) {
    throw new ApiError(429, 'DOCUMENT_QUOTA', 'Document or storage limit reached');
  }
}

export async function acceptDocument(userId: string, file: Express.Multer.File | undefined, title: unknown) {
  if (!file) throw new ApiError(400, 'INVALID_UPLOAD', 'A PDF file is required');
  try {
    const fileHash = await hashAndCheckPdf(file);
    const fileName = safeFileName(file.originalname);
    const parsedTitle = title === undefined ? fileName.replace(/\.pdf$/i, '') : titleSchema.safeParse(title);
    if (typeof parsedTitle !== 'string' && !parsedTitle.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid document title');
    const safeTitle = typeof parsedTitle === 'string' ? parsedTitle.slice(0, 200) : parsedTitle.data;
    const owner = new mongoose.Types.ObjectId(userId);
    await checkDuplicateAndQuota(owner, fileHash, file.size, true);
    const document = await Document.create({
      userId: owner, title: safeTitle, originalFileName: fileName, status: 'uploading',
    });
    const gridFsFileId = new mongoose.Types.ObjectId();
    let version;
    try {
      version = await DocumentVersion.create({
        userId: owner, documentId: document._id, versionNumber: 1,
        originalFileName: fileName, mimeType: 'application/pdf', fileSize: file.size,
        fileHash, gridFsFileId, status: 'uploading',
      });
      await Document.updateOne({ _id: document._id, userId: owner }, { latestVersionId: version._id });
      await storePdf(file.path, gridFsFileId, fileName, {
        userId, documentId: document.id as string, versionId: version.id as string,
      });
      await DocumentVersion.updateOne({ _id: version._id, status: 'uploading' }, { status: 'pending' });
      await Document.updateOne({ _id: document._id, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'pending' });
      return { documentId: document.id as string, versionId: version.id as string, versionNumber: 1, status: 'pending' as const };
    } catch (error) {
      if (!version) {
        await Document.deleteOne({ _id: document._id });
        if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
          throw new ApiError(409, 'DUPLICATE_DOCUMENT', 'This document is already in your library');
        }
      } else {
        await deleteStoredPdf(gridFsFileId).catch(() => {});
        await DocumentVersion.updateOne({ _id: version._id, status: { $ne: 'deleting' } }, {
          status: 'failed', gridFsFileId: null, errorCode: 'STORAGE_FAILED', errorMessage: 'PDF storage failed', processingCompletedAt: new Date(),
        });
        await Document.updateOne({ _id: document._id, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'failed' });
      }
      throw error;
    }
  } finally {
    await removeTemporaryUpload(file.path);
  }
}

const inFlightStatuses = new Set(['uploading', 'pending', 'processing', 'extracted', 'indexing']);

export async function replaceDocument(userId: string, documentIdText: string, file: Express.Multer.File | undefined, title: unknown) {
  if (!file) throw new ApiError(400, 'INVALID_UPLOAD', 'A PDF file is required');
  try {
    const fileHash = await hashAndCheckPdf(file);
    const fileName = safeFileName(file.originalname);
    let nextTitle: string | undefined;
    if (title !== undefined) {
      const parsedTitle = titleSchema.safeParse(title);
      if (!parsedTitle.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid document title');
      nextTitle = parsedTitle.data;
    }
    const owner = new mongoose.Types.ObjectId(userId);
    const documentId = new mongoose.Types.ObjectId(documentIdText);
    await checkDuplicateAndQuota(owner, fileHash, file.size, false);

    const existing = await Document.findOne({ _id: documentId, userId: owner, status: { $ne: 'deleting' } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Document not found');
    const latest = existing.latestVersionId
      ? await DocumentVersion.findOne({ _id: existing.latestVersionId, documentId, userId: owner })
      : null;
    if ((latest && inFlightStatuses.has(latest.status)) || (!existing.activeVersionId && inFlightStatuses.has(existing.status))) {
      throw new ApiError(409, 'REPLACEMENT_IN_PROGRESS', 'Another version of this document is currently being processed.');
    }

    const nextVersionNumber = (latest?.versionNumber ?? 0) + 1;
    const gridFsFileId = new mongoose.Types.ObjectId();
    let version;
    try {
      version = await DocumentVersion.create({
        userId: owner, documentId, versionNumber: nextVersionNumber,
        originalFileName: fileName, mimeType: 'application/pdf', fileSize: file.size,
        fileHash, gridFsFileId, status: 'uploading',
      });
      const reserved = await Document.updateOne(
        { _id: documentId, userId: owner, latestVersionId: existing.latestVersionId, status: { $ne: 'deleting' } },
        { $set: { latestVersionId: version._id, ...(nextTitle ? { title: nextTitle } : {}) } },
      );
      if (!reserved.modifiedCount) {
        await DocumentVersion.deleteOne({ _id: version._id });
        throw new ApiError(409, 'REPLACEMENT_IN_PROGRESS', 'Another version of this document is currently being processed.');
      }
      await storePdf(file.path, gridFsFileId, fileName, {
        userId, documentId: documentIdText, versionId: version.id as string,
      });
      await DocumentVersion.updateOne({ _id: version._id, status: 'uploading' }, { status: 'pending' });
      await Document.updateOne({ _id: documentId, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'pending' });
      return { documentId: documentIdText, versionId: version.id as string, versionNumber: nextVersionNumber, status: 'pending' as const };
    } catch (error) {
      if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
        if (version) await DocumentVersion.deleteOne({ _id: version._id }).catch(() => {});
        throw new ApiError(409, 'REPLACEMENT_IN_PROGRESS', 'Another version of this document is currently being processed.');
      }
      if (version && !(error instanceof ApiError && error.code === 'REPLACEMENT_IN_PROGRESS')) {
        await deleteStoredPdf(gridFsFileId).catch(() => {});
        await DocumentVersion.updateOne({ _id: version._id, status: { $ne: 'deleting' } }, {
          status: 'failed', gridFsFileId: null, errorCode: 'STORAGE_FAILED', errorMessage: 'PDF storage failed', processingCompletedAt: new Date(),
        });
        await Document.updateOne({ _id: documentId, status: { $ne: 'deleting' }, activeVersionId: null }, { status: 'failed' });
      }
      throw error;
    }
  } finally {
    await removeTemporaryUpload(file.path);
  }
}
