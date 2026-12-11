import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { ApiError } from '../utils/api-error.js';

export const requireAllowedOrigin: RequestHandler = (request, _response, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && request.get('origin') !== env.frontendUrl) {
    next(new ApiError(403, 'FORBIDDEN_ORIGIN', 'Forbidden request origin'));
    return;
  }
  next();
};
