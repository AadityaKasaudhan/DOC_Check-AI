import type { Request, Response } from 'express';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireAuth, authenticatedUserId } from '../middleware/auth.js';
import { acceptPdfUpload, removeTemporaryUpload } from '../middleware/upload.js';
import { Document } from '../models/document.model.js';
import { DocumentPage } from '../models/document-page.model.js';
import { DocumentVersion } from '../models/document-version.model.js';
import { acceptDocument, replaceDocument } from '../services/document-upload.service.js';
import { notifyDocumentPending } from '../services/document-ingestion.service.js';
import { getStoredPdf, openPdfStream } from '../services/file-storage.service.js';
import { retryIndexing } from '../services/document-indexing.service.js';
import { deleteDocument } from '../services/document-lifecycle.service.js';
import { ApiError } from '../utils/api-error.js';

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const uploadLimiter = rateLimit({
  windowMs: 15 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({
    success: false, error: { code: 'RATE_LIMITED', message: 'Too many uploads' },
  }),
});

const listSchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  sort: z.enum(['newest', 'oldest']).default('newest'),
});

function objectId(value: string): mongoose.Types.ObjectId {
  if (!/^[a-f0-9]{24}$/i.test(value)) throw new ApiError(404, 'NOT_FOUND', 'Document not found');
  return new mongoose.Types.ObjectId(value);
}

async function ownedDocument(request: Request) {
  const document = await Document.findOne({
    _id: objectId(request.params.documentId as string),
    userId: objectId(authenticatedUserId(request)),
    status: { $ne: 'deleting' },
  });
  if (!document) throw new ApiError(404, 'NOT_FOUND', 'Document not found');
  return document;
}

async function latestOwnedVersion(document: Awaited<ReturnType<typeof ownedDocument>>, userId: string) {
  const version = document.latestVersionId && await DocumentVersion.findOne({
    _id: document.latestVersionId, documentId: document._id, userId: objectId(userId),
  });
  if (!version) throw new ApiError(404, 'NOT_FOUND', 'Document version not found');
  return version;
}

function summary(
  document: Awaited<ReturnType<typeof ownedDocument>>,
  version: Awaited<ReturnType<typeof latestOwnedVersion>> | undefined,
  activeVersion?: Awaited<ReturnType<typeof latestOwnedVersion>>,
) {
  return {
    id: document.id as string,
    title: document.title,
    originalFileName: document.originalFileName,
    status: document.status,
    fileSize: version?.fileSize ?? null,
    pageCount: version?.pageCount ?? null,
    activeVersionId: document.activeVersionId ? document.activeVersionId.toString() : null,
    activeVersionNumber: activeVersion?.versionNumber ?? (document.activeVersionId && version && document.activeVersionId.equals(version._id) ? version.versionNumber : null),
    latestVersionNumber: version?.versionNumber ?? null,
    latestVersionStatus: version?.status ?? null,
    warningCount: version?.extractionMetadata?.warningCount ?? 0,
    chunkCount: version?.chunkCount ?? 0,
    embeddedChunkCount: version?.embeddedChunkCount ?? 0,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

documentsRouter.post('/', uploadLimiter, acceptPdfUpload, async (request, response) => {
  try {
    if (Object.keys(request.body ?? {}).some((field) => field !== 'title')) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid upload fields');
    }
    const result = await acceptDocument(authenticatedUserId(request), request.file, request.body?.title);
    response.status(202).json({ success: true, data: result });
    notifyDocumentPending();
  } finally {
    await removeTemporaryUpload(request.file?.path);
  }
});

documentsRouter.get('/', async (request, response) => {
  const parsed = listSchema.safeParse(request.query);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid pagination');
  const { page, limit, sort } = parsed.data;
  const userId = objectId(authenticatedUserId(request));
  const [documents, total] = await Promise.all([
    Document.find({ userId, status: { $ne: 'deleting' } }).sort({ createdAt: sort === 'newest' ? -1 : 1, _id: sort === 'newest' ? -1 : 1 })
      .skip((page - 1) * limit).limit(limit),
    Document.countDocuments({ userId, status: { $ne: 'deleting' } }),
  ]);
  const versionIds = documents.flatMap((document) => [document.latestVersionId, document.activeVersionId])
    .filter((id): id is mongoose.Types.ObjectId => !!id);
  const versions = await DocumentVersion.find({ userId, _id: { $in: versionIds } });
  const byId = new Map(versions.map((version) => [version.id as string, version]));
  response.json({ success: true, data: {
    documents: documents.map((document) => summary(
      document,
      document.latestVersionId ? byId.get(document.latestVersionId.toString()) : undefined,
      document.activeVersionId ? byId.get(document.activeVersionId.toString()) : undefined,
    )),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  } });
});

documentsRouter.get('/:documentId', async (request, response) => {
  const document = await ownedDocument(request);
  const version = await latestOwnedVersion(document, authenticatedUserId(request));
  const activeVersion = document.activeVersionId && !document.activeVersionId.equals(version._id)
    ? await DocumentVersion.findOne({ _id: document.activeVersionId, documentId: document._id, userId: document.userId }) ?? undefined
    : undefined;
  response.json({ success: true, data: {
    document: summary(document, version, activeVersion),
    version: {
      id: version.id as string, versionNumber: version.versionNumber, status: version.status,
      pageCount: version.pageCount, pagesProcessed: version.pagesProcessed,
      extractionMetadata: version.extractionMetadata,
      errorCode: version.errorCode, errorMessage: version.errorMessage,
      processingStartedAt: version.processingStartedAt?.toISOString() ?? null,
      processingCompletedAt: version.processingCompletedAt?.toISOString() ?? null,
      chunkCount: version.chunkCount ?? 0, embeddedChunkCount: version.embeddedChunkCount ?? 0,
      indexingAttempts: version.indexingAttempts ?? 0,
      indexingErrorCode: version.indexingErrorCode, indexingErrorMessage: version.indexingErrorMessage,
    },
  } });
});

documentsRouter.get('/:documentId/status', async (request, response) => {
  const document = await ownedDocument(request);
  const version = await latestOwnedVersion(document, authenticatedUserId(request));
  response.json({ success: true, data: {
    documentId: document.id as string,
    versionId: version.id as string,
    status: version.status,
    pagesProcessed: version.pagesProcessed,
    totalPages: version.pageCount,
    errorCode: version.errorCode,
    errorMessage: version.errorMessage,
    chunkCount: version.chunkCount ?? 0, embeddedChunkCount: version.embeddedChunkCount ?? 0,
    indexingErrorCode: version.indexingErrorCode, indexingErrorMessage: version.indexingErrorMessage,
  } });
});

documentsRouter.post('/:documentId/retry-indexing', async (request, response) => {
  const result = await retryIndexing(objectId(authenticatedUserId(request)), objectId(request.params.documentId as string));
  if (!result) throw new ApiError(404, 'NOT_FOUND', 'Document is not eligible for indexing retry');
  response.status(202).json({ success: true, data: result });
  notifyDocumentPending();
});

documentsRouter.get('/:documentId/pages/:pageNumber', async (request, response) => {
  const document = await ownedDocument(request);
  const version = await latestOwnedVersion(document, authenticatedUserId(request));
  const pageNumber = Number(request.params.pageNumber);
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 1000) {
    throw new ApiError(404, 'NOT_FOUND', 'Page not found');
  }
  const page = await DocumentPage.findOne({
    userId: document.userId, documentId: document._id, versionId: version._id, pageNumber,
  });
  if (!page) throw new ApiError(404, 'NOT_FOUND', 'Page not found');
  response.json({ success: true, data: {
    pageNumber: page.pageNumber, text: page.text, characterCount: page.characterCount,
    hasTables: page.hasTables, tables: page.tables,
    extractionWarnings: page.extractionWarnings,
  } });
});

documentsRouter.get('/:documentId/file', async (request: Request, response: Response) => {
  const document = await ownedDocument(request);
  const requestedVersion = request.query.versionId;
  if (requestedVersion !== undefined && (typeof requestedVersion !== 'string' ||
      requestedVersion !== document.activeVersionId?.toString())) throw new ApiError(404, 'NOT_FOUND', 'Source version unavailable');
  const version = requestedVersion
    ? await DocumentVersion.findOne({ _id: requestedVersion, documentId: document._id, userId: document.userId, status: 'ready' })
    : (document.activeVersionId
      ? await DocumentVersion.findOne({ _id: document.activeVersionId, documentId: document._id, userId: document.userId, status: 'ready' })
      : null) ?? await latestOwnedVersion(document, authenticatedUserId(request));
  if (!version) throw new ApiError(404, 'NOT_FOUND', 'Source version unavailable');
  if (!version.gridFsFileId) throw new ApiError(404, 'NOT_FOUND', 'File not found');
  const file = await getStoredPdf(version.gridFsFileId);
  const metadata = file?.metadata as { userId?: string; documentId?: string; versionId?: string } | undefined;
  if (!file || metadata?.userId !== authenticatedUserId(request) ||
    metadata.documentId !== document.id || metadata.versionId !== version.id) {
    throw new ApiError(404, 'NOT_FOUND', 'File not found');
  }
  const fallbackName = document.originalFileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const disposition = request.query.download === '1' ? 'attachment' : 'inline';
  response.set({
    'Content-Type': 'application/pdf',
    'Content-Length': String(file.length),
    'Content-Disposition': `${disposition}; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(document.originalFileName)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const stream = openPdfStream(version.gridFsFileId);
  request.on('aborted', () => stream.destroy());
  response.on('close', () => stream.destroy());
  stream.on('error', () => {
    if (!response.headersSent) response.status(500).json({ success: false, error: { code: 'FILE_ERROR', message: 'File unavailable' } });
    else response.destroy();
  });
  stream.pipe(response);
});

documentsRouter.post('/:documentId/versions', uploadLimiter, acceptPdfUpload, async (request, response) => {
  try {
    if (Object.keys(request.body ?? {}).some((field) => field !== 'title')) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid upload fields');
    }
    const documentId = objectId(request.params.documentId as string);
    const result = await replaceDocument(authenticatedUserId(request), documentId.toString(), request.file, request.body?.title);
    response.status(202).json({ success: true, data: result });
    notifyDocumentPending();
  } finally {
    await removeTemporaryUpload(request.file?.path);
  }
});

documentsRouter.delete('/:documentId', async (request, response) => {
  const documentId = objectId(request.params.documentId as string);
  const result = await deleteDocument(authenticatedUserId(request), documentId.toString());
  response.json({ success: true, data: result });
});
