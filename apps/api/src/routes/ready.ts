import { Router } from 'express';
import { isDatabaseReady } from '../config/database.js';

export const readyRouter = Router();

readyRouter.get('/', (_request, response) => {
  const ready = isDatabaseReady();
  response.status(ready ? 200 : 503).json({
    success: ready,
    ...(ready
      ? { data: { status: 'ready' } }
      : { error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable' } }),
  });
});
