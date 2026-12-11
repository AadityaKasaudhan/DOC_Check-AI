import type { Request, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { User } from '../models/user.model.js';
import { ApiError } from '../utils/api-error.js';
import { AUTH_COOKIE, verifyAuthToken } from '../utils/jwt.js';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: { userId: string };
  }
}

export const requireAuth: RequestHandler = async (request, _response, next) => {
  const token = request.cookies?.[AUTH_COOKIE];
  const userId = typeof token === 'string' ? verifyAuthToken(token) : null;
  if (!userId || !mongoose.isValidObjectId(userId)) {
    next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required'));
    return;
  }
  try {
    const user = await User.exists({ _id: userId });
    if (!user) {
      next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    request.auth = { userId };
    next();
  } catch (error) {
    next(error);
  }
};

export function authenticatedUserId(request: Request): string {
  if (!request.auth) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  return request.auth.userId;
}
