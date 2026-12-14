import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { ChatSession } from '../models/chat-session.model.js';
import { ChatMessage } from '../models/chat-message.model.js';
import { Document } from '../models/document.model.js';
import { validateDependencies } from './citation.service.js';
import { answerQuestion } from './rag.service.js';
import type { HistoryItem, SourceDependency } from '../types/chat.js';
import { ApiError } from '../utils/api-error.js';

type Session = NonNullable<Awaited<ReturnType<typeof ChatSession.findOne>>>;
type Message = NonNullable<Awaited<ReturnType<typeof ChatMessage.findOne>>>;
export const chatDependencies = { answerQuestion };
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Conversation not found');
export function sessionView(session: Session) {
  return { id: String(session._id), title: session.title, scopeMode: session.scopeMode,
    selectedDocumentIds: session.selectedDocumentIds.map(String), lastMessageAt: session.lastMessageAt,
    createdAt: session.createdAt, updatedAt: session.updatedAt };
}
export async function ownedSession(userId: string, id: string) {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw notFound();
  const session = await ChatSession.findOne({ _id: id, userId });
  if (!session) throw notFound();
  return session;
}
export async function validateScope(userId: string, mode: string, ids: string[]) {
  if (new Set(ids).size !== ids.length || (mode === 'selected' ? !ids.length : ids.length > 0)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Select at least one document, or choose all documents');
  }
  if (ids.length && await Document.countDocuments({ userId, _id: { $in: ids } }) !== ids.length) {
    throw new ApiError(404, 'NOT_FOUND', 'Document scope unavailable');
  }
}
export async function messageView(userId: string, session: Session, message: Message) {
  let invalid = message.scopeRevision !== session.scopeRevision || message.answerStatus === 'invalidated';
  try { await validateDependencies(userId, message.sourceDependencies); } catch { invalid = true; }
  return { id: String(message._id), requestId: message.requestId, role: message.role,
    content: invalid ? 'This message is unavailable because its document scope or sources changed.' : message.content,
    status: message.status === 'pending' && (!session.leaseUntil || session.leaseUntil.getTime() < Date.now()) ? 'failed' : message.status,
    answerStatus: invalid ? 'invalidated' : message.answerStatus,
    citations: invalid ? [] : message.citations.map((c) => ({ citationId: c.citationId, chunkId: c.chunkId,
      documentId: c.documentId, versionId: c.versionId, documentName: c.documentName,
      versionNumber: c.versionNumber, pageNumber: c.pageNumber, excerpt: c.excerpt })),
    model: message.model, usage: message.usage, createdAt: message.createdAt };
}

export async function compatibleHistory(userId: string, session: Session): Promise<HistoryItem[]> {
  if (!env.ragMaxHistoryMessages) return [];
  const messages = await ChatMessage.find({ userId, sessionId: session._id, scopeRevision: session.scopeRevision,
    status: 'complete', answerStatus: { $nin: ['invalidated', 'failed'] } }).sort({ createdAt: -1, _id: -1 }).limit(env.ragMaxHistoryMessages);
  const valid: HistoryItem[] = [];
  for (const message of messages.reverse()) {
    try { await validateDependencies(userId, message.sourceDependencies); }
    catch { continue; }
    if (session.scopeMode === 'selected' && message.sourceDependencies.some((dep) =>
      !session.selectedDocumentIds.some((id) => String(id) === dep.documentId))) continue;
    valid.push({ role: message.role, content: message.content, sourceDependencies: message.sourceDependencies });
  }
  return valid;
}

export async function sendQuestion(userId: string, sessionId: string, question: string, requestId: string) {
  let session = await ownedSession(userId, sessionId);
  const prior = await ChatMessage.findOne({ userId, sessionId, requestId, role: 'user' });
  if (prior && (prior.content !== question || prior.scopeRevision !== session.scopeRevision)) {
    throw new ApiError(409, 'REQUEST_ID_REUSED', 'Use a new request ID for a different question or scope');
  }
  const cached = await ChatMessage.findOne({ userId, sessionId, requestId, role: 'assistant', status: 'complete' });
  if (cached) return messageView(userId, session, cached);
  const generationId = randomUUID();
  let replayed: Message | null = null;
  await mongoose.connection.transaction(async (transaction) => {
    replayed = null;
    const storedQuestion = await ChatMessage.findOne({ userId, sessionId, requestId, role: 'user' }).session(transaction);
    if (storedQuestion && (storedQuestion.content !== question || storedQuestion.scopeRevision !== session.scopeRevision)) {
      throw new ApiError(409, 'REQUEST_ID_REUSED', 'Use a new request ID for a different question or scope');
    }
    const completed = await ChatMessage.findOne({ userId, sessionId, requestId, role: 'assistant', status: 'complete' }).session(transaction);
    if (completed) { replayed = completed; return; }
    const acquired = await ChatSession.findOneAndUpdate({ _id: sessionId, userId, scopeRevision: session.scopeRevision,
      $or: [{ pendingRequestId: null }, { leaseUntil: { $lt: new Date() } }] },
    { $set: { pendingRequestId: requestId, generationId, leaseUntil: new Date(Date.now() + 10 * 60_000) } }, { returnDocument: 'after', session: transaction });
    if (!acquired) throw new ApiError(409, 'CHAT_IN_PROGRESS', 'Another response is in progress for this conversation');
    await ChatMessage.updateMany({ userId, sessionId, status: 'pending' }, { $set: { status: 'failed' } }, { session: transaction });
    await ChatMessage.updateOne({ userId, sessionId, requestId, role: 'user' }, {
      $set: { content: question, status: 'pending', scopeRevision: session.scopeRevision },
      $setOnInsert: { userId, sessionId, requestId, role: 'user', sourceDependencies: [] },
    }, { upsert: true, session: transaction, runValidators: true });
  });
  if (replayed) return messageView(userId, await ownedSession(userId, sessionId), replayed);
  let deps: SourceDependency[] = [];
  try {
    const history = await compatibleHistory(userId, session);
    deps = history.flatMap((item) => item.sourceDependencies);
    await validateDependencies(userId, deps);
    const result = await chatDependencies.answerQuestion(userId, question,
      session.scopeMode === 'selected' ? session.selectedDocumentIds.map(String) : undefined, history, async () => {
        const current = await ownedSession(userId, sessionId);
        if (current.scopeRevision !== session.scopeRevision || current.pendingRequestId !== requestId || current.generationId !== generationId ||
            !current.leaseUntil || current.leaseUntil.getTime() < Date.now()) {
          throw new ApiError(409, 'SESSION_CHANGED', 'Conversation changed while generating the answer');
        }
      });
    deps = result.sourceDependencies;
    await mongoose.connection.transaction(async (transaction) => {
      const current = await ChatSession.findOneAndUpdate({ _id: sessionId, userId, scopeRevision: session.scopeRevision,
        pendingRequestId: requestId, generationId, leaseUntil: { $gt: new Date() } },
      { $set: { pendingRequestId: null, generationId: null, leaseUntil: null, lastMessageAt: new Date() } }, { returnDocument: 'after', session: transaction });
      if (!current) throw new ApiError(409, 'SESSION_CHANGED', 'Conversation was deleted or changed while generating the answer');
      if (current.title === 'New chat') await ChatSession.updateOne({ _id: current._id }, { $set: { title: question.slice(0, 100) } }, { session: transaction });
      if (current.scopeMode === 'selected' && deps.some((dep) => !current.selectedDocumentIds.some((id) => String(id) === dep.documentId))) {
        throw new ApiError(409, 'SESSION_CHANGED', 'Conversation scope changed');
      }
      await validateDependencies(userId, deps, transaction, true);
      await ChatMessage.updateOne({ userId, sessionId, requestId, role: 'assistant' }, {
        $set: { ...result, status: result.answerStatus === 'failed' ? 'failed' : 'complete', scopeRevision: current.scopeRevision },
        $setOnInsert: { userId, sessionId, requestId, role: 'assistant' },
      }, { upsert: true, runValidators: true, session: transaction });
      await ChatMessage.updateOne({ userId, sessionId, requestId, role: 'user' }, {
        $set: { status: 'complete', sourceDependencies: deps },
      }, { session: transaction });
    });
    session = await ownedSession(userId, sessionId);
    const message = await ChatMessage.findOne({ userId, sessionId, requestId, role: 'assistant' });
    if (!message) throw notFound();
    return messageView(userId, session, message);
  } catch (error) {
    // Session write and failure persistence are atomic with deletion and scope changes.
    try {
      await mongoose.connection.transaction(async (transaction) => {
        const current = await ChatSession.findOneAndUpdate({ _id: sessionId, userId,
          scopeRevision: session.scopeRevision, pendingRequestId: requestId, generationId },
        { $set: { pendingRequestId: null, generationId: null, leaseUntil: null } }, { session: transaction });
        if (!current) return;
        await ChatMessage.updateOne({ userId, sessionId, requestId, role: 'user' },
          { $set: { status: 'failed', sourceDependencies: deps } }, { session: transaction });
        await ChatMessage.updateOne({ userId, sessionId, requestId, role: 'assistant' }, {
          $set: { status: 'failed', answerStatus: 'failed', content: error instanceof ApiError ? error.message : 'The answer could not be generated. Please retry.',
            scopeRevision: session.scopeRevision, citations: [], sourceDependencies: [], model: null, usage: null },
          $setOnInsert: { userId, sessionId, requestId, role: 'assistant' },
        }, { session: transaction, upsert: true });
      });
    } catch {
      console.error('Chat failure cleanup failed');
    }
    throw error;
  }
}

export async function changeSession(userId: string, id: string, input: { title?: string; scopeMode?: 'all' | 'selected'; selectedDocumentIds?: string[] }) {
  const existing = await ownedSession(userId, id);
  const mode = input.scopeMode ?? existing.scopeMode;
  const ids = input.selectedDocumentIds ?? (mode === 'all' ? [] : existing.selectedDocumentIds.map(String));
  await validateScope(userId, mode, ids);
  const changed = mode !== existing.scopeMode || [...ids].sort().join() !== existing.selectedDocumentIds.map(String).sort().join();
  const updated = await ChatSession.findOneAndUpdate({ _id: id, userId, scopeRevision: existing.scopeRevision }, {
    $set: { title: input.title ?? existing.title, scopeMode: mode, selectedDocumentIds: ids,
      ...(changed ? { pendingRequestId: null, generationId: null, leaseUntil: null } : {}) },
    ...(changed ? { $inc: { scopeRevision: 1 } } : {}),
  }, { returnDocument: 'after', runValidators: true });
  if (!updated) throw new ApiError(409, 'SESSION_CHANGED', 'Conversation changed; reload and retry');
  return sessionView(updated);
}

export async function deleteSession(userId: string, id: string) {
  await ownedSession(userId, id);
  await mongoose.connection.transaction(async (session) => {
    const deleted = await ChatSession.findOneAndDelete({ _id: id, userId }, { session });
    if (!deleted) throw notFound();
    await ChatMessage.deleteMany({ userId, sessionId: id }, { session });
  });
}
