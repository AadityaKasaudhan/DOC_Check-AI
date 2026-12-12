import mongoose, { Schema } from 'mongoose';
import { env } from '../config/env.js';

export interface DocumentChunkRecord {
  userId: mongoose.Types.ObjectId;
  documentId: mongoose.Types.ObjectId;
  versionId: mongoose.Types.ObjectId;
  pageNumber: number;
  chunkIndex: number;
  chunkType: 'text' | 'table';
  text: string;
  embeddingText: string;
  embedding: number[];
  embeddingModel: string;
  embeddingModelRevision: string;
  embeddingDimensions: number;
  tokenCount: number;
  contentHash: string;
  sourceMetadata: { tableIndex?: number; rowStart?: number; rowEnd?: number; warnings?: string[] };
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<DocumentChunkRecord>({
  userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  documentId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  versionId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  pageNumber: { type: Number, required: true, min: 1, immutable: true },
  chunkIndex: { type: Number, required: true, min: 0, immutable: true },
  chunkType: { type: String, enum: ['text', 'table'], required: true, immutable: true },
  text: { type: String, required: true, maxlength: 20_000, immutable: true },
  embeddingText: { type: String, required: true, maxlength: 20_000, immutable: true },
  embedding: { type: [Number], required: true, select: false, validate: {
    validator: (values: number[]) => values.length === env.embeddingDimensions &&
      values.every(Number.isFinite) && Math.hypot(...values) > 0,
    message: 'Invalid embedding',
  } },
  embeddingModel: { type: String, required: true, immutable: true },
  embeddingModelRevision: { type: String, required: true, immutable: true },
  embeddingDimensions: { type: Number, required: true, enum: [384], immutable: true },
  tokenCount: { type: Number, required: true, min: 1, max: 254 },
  contentHash: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  sourceMetadata: { tableIndex: Number, rowStart: Number, rowEnd: Number, warnings: [String] },
}, { timestamps: true, collection: 'document_chunks' });

schema.index({ versionId: 1, chunkIndex: 1 }, { unique: true });
schema.index({ userId: 1, documentId: 1, versionId: 1 });
schema.index({ versionId: 1, contentHash: 1 });
export const DocumentChunk = mongoose.model<DocumentChunkRecord>('DocumentChunk', schema);
