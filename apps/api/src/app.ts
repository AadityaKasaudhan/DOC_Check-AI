import cors from 'cors';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middleware/error.js';
import { requireAllowedOrigin } from './middleware/origin.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { readyRouter } from './routes/ready.js';
import { documentsRouter } from './routes/documents.js';
import { retrievalRouter } from './routes/retrieval.js';

export const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: env.frontendUrl, credentials: true }));
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());
app.use('/api', rateLimit({ windowMs: 15 * 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use('/api/health', healthRouter);
app.use('/api/ready', readyRouter);
app.use('/api/auth', requireAllowedOrigin, authRouter);
app.use('/api/documents', requireAllowedOrigin, documentsRouter);
app.use('/api/retrieval', requireAllowedOrigin, retrievalRouter);
app.use(notFound);
app.use(errorHandler);
