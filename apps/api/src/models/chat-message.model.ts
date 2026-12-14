import mongoose, { Schema } from 'mongoose';

const dependency = new Schema({
  documentId: { type: String, required: true }, versionId: { type: String, required: true },
}, { _id: false });
const citation = new Schema({
  citationId: { type: String, required: true, maxlength: 8 },
  chunkId: { type: String, required: true }, documentId: { type: String, required: true },
  versionId: { type: String, required: true }, documentName: { type: String, required: true, maxlength: 200 },
  versionNumber: { type: Number, required: true }, pageNumber: { type: Number, required: true },
  excerpt: { type: String, required: true, maxlength: 1500 },
}, { _id: false });
const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  sessionId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  requestId: { type: String, required: true, maxlength: 80, immutable: true },
  role: { type: String, enum: ['user', 'assistant'], required: true, immutable: true },
  content: { type: String, required: true, maxlength: 12000 },
  status: { type: String, enum: ['pending', 'complete', 'failed'], required: true },
  answerStatus: { type: String, enum: ['answered', 'insufficient_evidence', 'conflicting_evidence', 'failed', 'invalidated'], default: null },
  citations: { type: [citation], default: [], validate: (value: unknown[]) => value.length <= 20 },
  sourceDependencies: { type: [dependency], default: [], validate: (value: unknown[]) => value.length <= 140 },
  scopeRevision: { type: Number, required: true },
  model: { type: String, default: null, maxlength: 100 },
  usage: { type: new Schema({ promptTokens: Number, completionTokens: Number, totalTokens: Number }, { _id: false }), default: null },
}, { timestamps: true, collection: 'chat_messages' });
schema.index({ userId: 1, sessionId: 1, createdAt: -1, _id: -1 });
schema.index({ userId: 1, sessionId: 1, requestId: 1, role: 1 }, { unique: true });
schema.index({ userId: 1, 'sourceDependencies.documentId': 1, 'sourceDependencies.versionId': 1 });
export const ChatMessage = mongoose.model('ChatMessage', schema);
