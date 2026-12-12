import mongoose, { Schema } from 'mongoose';
import { documentStatuses, type DocumentStatus } from './document.model.js';

export interface DocumentVersionRecord {
  userId: mongoose.Types.ObjectId;
  documentId: mongoose.Types.ObjectId;
  versionNumber: number;
  originalFileName: string;
  mimeType: string;
  fileSize: number;
  fileHash: string;
  gridFsFileId: mongoose.Types.ObjectId | null;
  pageCount: number | null;
  pagesProcessed: number;
  status: DocumentStatus;
  extractionMetadata: { warningCount: number; totalCharacters: number };
  errorCode: string | null;
  errorMessage: string | null;
  processingStartedAt: Date | null;
  processingCompletedAt: Date | null;
  chunkCount: number;
  embeddedChunkCount: number;
  embeddingModel: string | null;
  embeddingModelRevision: string | null;
  embeddingDimensions: number | null;
  indexingStartedAt: Date | null;
  indexingCompletedAt: Date | null;
  indexingAttempts: number;
  indexingLease: string | null;
  indexingErrorCode: string | null;
  indexingErrorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<DocumentVersionRecord>({
  userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', immutable: true },
  documentId: { type: Schema.Types.ObjectId, required: true, ref: 'Document', immutable: true },
  versionNumber: { type: Number, required: true, min: 1, immutable: true },
  originalFileName: { type: String, required: true, maxlength: 255, immutable: true },
  mimeType: { type: String, required: true, enum: ['application/pdf'], immutable: true },
  fileSize: { type: Number, required: true, min: 1, immutable: true },
  fileHash: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  gridFsFileId: { type: Schema.Types.ObjectId, default: null },
  pageCount: { type: Number, default: null },
  pagesProcessed: { type: Number, default: 0 },
  status: { type: String, enum: documentStatuses, required: true, default: 'uploading' },
  extractionMetadata: { warningCount: { type: Number, default: 0 }, totalCharacters: { type: Number, default: 0 } },
  errorCode: { type: String, default: null },
  errorMessage: { type: String, default: null },
  processingStartedAt: { type: Date, default: null },
  processingCompletedAt: { type: Date, default: null },
  chunkCount: { type: Number, default: 0, min: 0 },
  embeddedChunkCount: { type: Number, default: 0, min: 0 },
  embeddingModel: { type: String, default: null },
  embeddingModelRevision: { type: String, default: null },
  embeddingDimensions: { type: Number, default: null },
  indexingStartedAt: { type: Date, default: null },
  indexingCompletedAt: { type: Date, default: null },
  indexingAttempts: { type: Number, default: 0, min: 0 },
  indexingLease: { type: String, default: null },
  indexingErrorCode: { type: String, default: null },
  indexingErrorMessage: { type: String, default: null },
}, { timestamps: true, collection: 'document_versions' });

schema.index({ userId: 1, documentId: 1 });
schema.index({ documentId: 1, versionNumber: 1 }, { unique: true });
schema.index({ userId: 1, fileHash: 1 }, {
  unique: true,
  partialFilterExpression: { status: { $in: ['uploading', 'pending', 'processing', 'extracted', 'indexing', 'ready'] } },
});
schema.index({ status: 1, processingStartedAt: 1 });
schema.index({ status: 1, indexingStartedAt: 1 });
export const DocumentVersion = mongoose.model<DocumentVersionRecord>('DocumentVersion', schema);
