import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  title: { type: String, required: true, maxlength: 120, default: 'New chat' },
  scopeMode: { type: String, enum: ['all', 'selected'], required: true, default: 'all' },
  selectedDocumentIds: { type: [Schema.Types.ObjectId], default: [] },
  scopeRevision: { type: Number, default: 0, required: true },
  lastMessageAt: { type: Date, default: Date.now, required: true },
  pendingRequestId: { type: String, default: null },
  generationId: { type: String, default: null },
  leaseUntil: { type: Date, default: null },
}, { timestamps: true, collection: 'chat_sessions' });
schema.index({ userId: 1, lastMessageAt: -1, _id: -1 });
export const ChatSession = mongoose.model('ChatSession', schema);
