import { z } from 'zod';
import { env } from '../config/env.js';

export const idSchema = z.string().regex(/^[a-f0-9]{24}$/i);
const fields = {
  title: z.string().trim().min(1).max(120).optional(),
  scopeMode: z.enum(['all', 'selected']).default('all'),
  selectedDocumentIds: z.array(idSchema).max(env.ragMaxSelectedDocuments).default([]),
};
export const createSessionSchema = z.strictObject(fields).refine((v) =>
  new Set(v.selectedDocumentIds).size === v.selectedDocumentIds.length &&
  (v.scopeMode === 'all' ? v.selectedDocumentIds.length === 0 : v.selectedDocumentIds.length > 0));
export const updateSessionSchema = z.strictObject({
  title: fields.title, scopeMode: z.enum(['all', 'selected']).optional(),
  selectedDocumentIds: z.array(idSchema).max(env.ragMaxSelectedDocuments).optional(),
}).refine((v) => Object.keys(v).length > 0);
export const questionSchema = z.strictObject({
  question: z.string().trim().min(1).max(env.ragMaxQuestionLength),
  requestId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/),
});
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
