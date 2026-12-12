import mongoose, { Schema } from 'mongoose';

export interface ExtractedTable {
  tableIndex: number;
  headers: string[];
  rows: string[][];
  markdown: string;
}

export interface DocumentPageRecord {
  userId: mongoose.Types.ObjectId;
  documentId: mongoose.Types.ObjectId;
  versionId: mongoose.Types.ObjectId;
  pageNumber: number;
  text: string;
  characterCount: number;
  hasTables: boolean;
  tables: ExtractedTable[];
  extractionWarnings: string[];
  createdAt: Date;
  updatedAt: Date;
}

const tableSchema = new Schema<ExtractedTable>({
  tableIndex: { type: Number, required: true },
  headers: { type: [String], default: [] },
  rows: { type: [[String]], default: [] },
  markdown: { type: String, required: true, maxlength: 100_000 },
}, { _id: false });

const schema = new Schema<DocumentPageRecord>({
  userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', immutable: true },
  documentId: { type: Schema.Types.ObjectId, required: true, ref: 'Document', immutable: true },
  versionId: { type: Schema.Types.ObjectId, required: true, ref: 'DocumentVersion', immutable: true },
  pageNumber: { type: Number, required: true, min: 1, immutable: true },
  text: { type: String, default: '', maxlength: 200_000 },
  characterCount: { type: Number, required: true, min: 0 },
  hasTables: { type: Boolean, required: true, default: false },
  tables: { type: [tableSchema], default: [] },
  extractionWarnings: { type: [String], default: [] },
}, { timestamps: true, collection: 'document_pages' });

schema.index({ versionId: 1, pageNumber: 1 }, { unique: true });
schema.index({ userId: 1, documentId: 1, versionId: 1 });
export const DocumentPage = mongoose.model<DocumentPageRecord>('DocumentPage', schema);
