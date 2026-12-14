import { z } from 'zod';

const source = z.string().regex(/^S[1-9][0-9]?$/);
export const ragResponseSchema = z.strictObject({
  status: z.enum(['answered', 'insufficient_evidence', 'conflicting_evidence']),
  answer: z.string().trim().min(1).max(8000),
  citations: z.array(z.strictObject({ sourceId: source, quote: z.string().trim().min(5).max(1500) })).max(20),
  calculations: z.array(z.strictObject({
    operation: z.enum(['sum', 'difference', 'percentage_change']),
    operands: z.array(z.strictObject({ sourceId: source, quote: z.string().min(5).max(1500), value: z.number().finite() })).min(2).max(20),
    unit: z.string().max(40),
  })).max(3),
});
export type RagOutput = z.infer<typeof ragResponseSchema>;
// Provider schema omits regex/length restrictions unsupported by some constrained decoders;
// the stricter Zod contract above is always applied on the backend.
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const ragJsonSchema = object({
  status: { type: 'string', enum: ['answered', 'insufficient_evidence', 'conflicting_evidence'] },
  answer: { type: 'string' },
  citations: { type: 'array', items: object({ sourceId: { type: 'string' }, quote: { type: 'string' } }) },
  calculations: { type: 'array', items: object({
    operation: { type: 'string', enum: ['sum', 'difference', 'percentage_change'] },
    operands: { type: 'array', items: object({ sourceId: { type: 'string' }, quote: { type: 'string' }, value: { type: 'number' } }) },
    unit: { type: 'string' },
  }) },
});
export const verificationSchema = z.strictObject({ supported: z.boolean() });
export const verificationJsonSchema = object({ supported: { type: 'boolean' } });
