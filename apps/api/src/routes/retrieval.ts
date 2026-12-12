import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authenticatedUserId, requireAuth } from '../middleware/auth.js';
import { retrieve } from '../services/retrieval.service.js';
import { ApiError } from '../utils/api-error.js';

export const retrievalRouter = Router();
retrievalRouter.use(requireAuth);

const searchLimit = rateLimit({
  windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({
    success: false, error: { code: 'RATE_LIMITED', message: 'Too many searches' },
  }),
});
const searchSchema = z.strictObject({
  query: z.string().trim().min(1).max(env.maxSearchQueryLength),
  documentIds: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(20).optional(),
  limit: z.number().int().min(1).max(env.maxRetrievalChunks).default(env.vectorSearchTopK),
});

retrievalRouter.post('/search', searchLimit, async (request, response) => {
  const parsed = searchSchema.safeParse(request.body);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid search input');
  const result = await retrieve(authenticatedUserId(request), parsed.data);
  response.json({ success: true, data: result });
});
