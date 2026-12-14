import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';
import { requireAuth, authenticatedUserId } from '../middleware/auth.js';
import { ApiError } from '../utils/api-error.js';
import { ChatSession } from '../models/chat-session.model.js';
import { ChatMessage } from '../models/chat-message.model.js';
import { createSessionSchema, updateSessionSchema, questionSchema, paginationSchema, idSchema } from '../schemas/chat.schema.js';
import { ownedSession, sessionView, messageView, validateScope, sendQuestion, changeSession, deleteSession } from '../services/chat.service.js';
import { checkGroqAvailability, providerError } from '../services/groq.service.js';
import { DocumentChunk } from '../models/document-chunk.model.js';
import { normalizeQuote } from '../services/evidence.service.js';

export const chatRouter = Router();
chatRouter.use(requireAuth);
chatRouter.use((_request, response, next) => { response.set('Cache-Control', 'private, no-store'); next(); });
const limiter = rateLimit({ windowMs: 60_000, limit: env.chatRateLimitPerMinute, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: (request) => authenticatedUserId(request),
  handler: (_request, response) => response.status(429).json({ success: false, error: { code: 'CHAT_RATE_LIMITED', message: 'Too many questions. Please wait a minute.' } }),
});
chatRouter.get('/availability', async (_request, response) => {
  try { response.json({ success: true, data: await checkGroqAvailability() }); }
  catch (error) { const safe = providerError(error); response.json({ success: true, data: { available: false, code: safe.code, message: safe.message } }); }
});
chatRouter.post('/sessions', async (request, response) => {
  const parsed = createSessionSchema.safeParse(request.body);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid conversation scope or title');
  const userId = authenticatedUserId(request);
  await validateScope(userId, parsed.data.scopeMode, parsed.data.selectedDocumentIds);
  if (await ChatSession.countDocuments({ userId }) >= 200) throw new ApiError(409, 'CHAT_LIMIT', 'Conversation limit reached. Delete an old conversation first.');
  const session = await ChatSession.create({ userId, ...parsed.data });
  response.status(201).json({ success: true, data: { session: sessionView(session) } });
});
chatRouter.get('/sessions', async (request, response) => {
  const parsed = paginationSchema.safeParse(request.query);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid pagination');
  const { page, limit } = parsed.data;
  const userId = authenticatedUserId(request);
  const [sessions, total] = await Promise.all([
    ChatSession.find({ userId }).sort({ lastMessageAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
    ChatSession.countDocuments({ userId }),
  ]);
  response.json({ success: true, data: { sessions: sessions.map(sessionView), pagination: { page, limit, total } } });
});
chatRouter.get('/sessions/:sessionId', async (request, response) => {
  response.json({ success: true, data: { session: sessionView(await ownedSession(authenticatedUserId(request), request.params.sessionId as string)) } });
});
chatRouter.get('/sessions/:sessionId/messages', async (request, response) => {
  const userId = authenticatedUserId(request);
  const session = await ownedSession(userId, request.params.sessionId as string);
  const parsed = paginationSchema.safeParse(request.query);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid pagination');
  const { page, limit } = parsed.data;
  const filter = { userId, sessionId: session._id };
  const [messages, total] = await Promise.all([ChatMessage.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit), ChatMessage.countDocuments(filter)]);
  response.json({ success: true, data: { messages: await Promise.all(messages.reverse().map((message) => messageView(userId, session, message))), pagination: { page, limit, total } } });
});
chatRouter.post('/sessions/:sessionId/messages', limiter, async (request, response) => {
  const parsed = questionSchema.safeParse(request.body);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid question or request ID');
  const message = await sendQuestion(authenticatedUserId(request), request.params.sessionId as string, parsed.data.question, parsed.data.requestId);
  response.json({ success: true, data: { message } });
});
chatRouter.patch('/sessions/:sessionId', async (request, response) => {
  const parsed = updateSessionSchema.safeParse(request.body);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid conversation update');
  response.json({ success: true, data: { session: await changeSession(authenticatedUserId(request), request.params.sessionId as string, parsed.data) } });
});
chatRouter.delete('/sessions/:sessionId', async (request, response) => {
  await deleteSession(authenticatedUserId(request), request.params.sessionId as string);
  response.json({ success: true, data: { message: 'Conversation deleted' } });
});
chatRouter.get('/sessions/:sessionId/messages/:messageId/citations/:citationId', async (request, response) => {
  const userId = authenticatedUserId(request);
  const session = await ownedSession(userId, request.params.sessionId as string);
  if (!idSchema.safeParse(request.params.messageId).success) throw new ApiError(404, 'NOT_FOUND', 'Source unavailable');
  const message = await ChatMessage.findOne({ _id: request.params.messageId, userId, sessionId: session._id, role: 'assistant' });
  if (!message) throw new ApiError(404, 'NOT_FOUND', 'Source unavailable');
  const view = await messageView(userId, session, message);
  const citation = view.citations.find((item) => item.citationId === request.params.citationId);
  if (!citation) throw new ApiError(404, 'NOT_FOUND', 'Source is no longer available');
  const chunk = await DocumentChunk.findOne({ _id: citation.chunkId, userId, documentId: citation.documentId, versionId: citation.versionId, pageNumber: citation.pageNumber });
  if (!chunk || !normalizeQuote(chunk.text).includes(normalizeQuote(citation.excerpt))) throw new ApiError(404, 'NOT_FOUND', 'Source is no longer available');
  response.json({ success: true, data: { citation,
    fileUrl: `/api/documents/${citation.documentId}/file?versionId=${citation.versionId}#page=${citation.pageNumber}` } });
});
