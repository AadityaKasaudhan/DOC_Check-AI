import mongoose, { Schema } from 'mongoose';

export const documentStatuses = ['uploading', 'pending', 'processing', 'extracted', 'indexing', 'ready', 'failed', 'deleting', 'superseded'] as const;
export type DocumentStatus = typeof documentStatuses[number];

export interface DocumentRecord {
  userId: mongoose.Types.ObjectId;
  title: string;
  originalFileName: string;
  activeVersionId: mongoose.Types.ObjectId | null;
  latestVersionId: mongoose.Types.ObjectId | null;
  status: DocumentStatus;
  deletionStartedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<DocumentRecord>({
  userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', immutable: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  originalFileName: { type: String, required: true, maxlength: 255 },
  activeVersionId: { type: Schema.Types.ObjectId, default: null, ref: 'DocumentVersion' },
  latestVersionId: { type: Schema.Types.ObjectId, default: null, ref: 'DocumentVersion' },
  status: { type: String, enum: documentStatuses, required: true, default: 'uploading' },
  deletionStartedAt: { type: Date, default: null },
}, { timestamps: true });

schema.index({ userId: 1, createdAt: -1 });
schema.index({ status: 1, deletionStartedAt: 1 });
export const Document = mongoose.model<DocumentRecord>('Document', schema);
