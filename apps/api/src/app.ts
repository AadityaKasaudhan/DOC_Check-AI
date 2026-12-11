import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middleware/error.js';
import { healthRouter } from './routes/health.js';

export const app = express();

app.use(cors({ origin: env.frontendUrl }));
app.use(express.json());
app.use('/api/health', healthRouter);
app.use(notFound);
app.use(errorHandler);
