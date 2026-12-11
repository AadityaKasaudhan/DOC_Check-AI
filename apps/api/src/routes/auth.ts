import bcrypt from 'bcryptjs';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { requireAuth, authenticatedUserId } from '../middleware/auth.js';
import { User, toPublicUser } from '../models/user.model.js';
import { loginSchema, registerSchema } from '../schemas/auth.schema.js';
import { ApiError } from '../utils/api-error.js';
import { AUTH_COOKIE, signAuthToken, tokenLifetimeMs } from '../utils/jwt.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts' },
  }),
});

function cookieOptions() {
  return {
    httpOnly: true as const,
    secure: env.nodeEnv === 'production',
    sameSite: 'lax' as const,
    path: '/',
  };
}

function issueCookie(response: Response, userId: string): void {
  response.cookie(AUTH_COOKIE, signAuthToken(userId), { ...cookieOptions(), maxAge: tokenLifetimeMs() });
}

function invalidInput(): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', 'Invalid request data');
}

authRouter.post('/register', authLimiter, async (request: Request, response: Response) => {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) throw invalidInput();
  const { name, email, password } = parsed.data;
  if (await User.exists({ email })) {
    throw new ApiError(409, 'EMAIL_EXISTS', 'Account already exists');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const user = await User.create({ name, email, passwordHash });
    issueCookie(response, user.id as string);
    response.status(201).json({ success: true, data: { user: toPublicUser(user) } });
  } catch (error) {
    if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
      throw new ApiError(409, 'EMAIL_EXISTS', 'Account already exists');
    }
    throw error;
  }
});

authRouter.post('/login', authLimiter, async (request: Request, response: Response) => {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) throw invalidInput();
  const user = await User.findOne({ email: parsed.data.email }).select('+passwordHash');
  const matches = user ? await bcrypt.compare(parsed.data.password, user.passwordHash) : false;
  if (!user || !matches) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  issueCookie(response, user.id as string);
  response.json({ success: true, data: { user: toPublicUser(user) } });
});

authRouter.get('/me', requireAuth, async (request, response) => {
  const user = await User.findById(authenticatedUserId(request));
  if (!user) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  response.json({ success: true, data: { user: toPublicUser(user) } });
});

authRouter.post('/logout', (request, response) => {
  response.clearCookie(AUTH_COOKIE, cookieOptions());
  response.json({ success: true, data: { message: 'Logged out' } });
});
