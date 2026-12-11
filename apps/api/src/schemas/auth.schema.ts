import { z } from 'zod';

const email = z.email().transform((value) => value.trim().toLowerCase());
const password = z.string().min(8).refine((value) => Buffer.byteLength(value, 'utf8') <= 72, {
  message: 'Password must be at most 72 UTF-8 bytes',
});

export const registerSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().pipe(email),
  password,
});

export const loginSchema = z.strictObject({
  email: z.string().trim().pipe(email),
  password: z.string().min(1),
});
