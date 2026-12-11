import 'dotenv/config';
import { z } from 'zod';

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  FRONTEND_URL: z.url().default('http://localhost:3000'),
});

const secretSchema = z.object({
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//, 'must be a MongoDB URI'),
  JWT_SECRET: z.string().min(32, 'must contain at least 32 characters'),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'must be a duration such as 1d').refine((value) => {
    const amount = Number(value.slice(0, -1));
    const unit = value.slice(-1);
    const seconds: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
    return Number.isSafeInteger(amount) && amount * seconds[unit] >= 1 && amount * seconds[unit] <= 30 * 86400;
  }, 'must be between 1 second and 30 days').default('1d'),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid server configuration: ${fields}`);
  }
  return result.data;
}

const base = parseOrThrow(baseSchema, process.env);

export const env = {
  nodeEnv: base.NODE_ENV,
  port: base.PORT,
  frontendUrl: base.FRONTEND_URL,
};

export function getServerSecrets() {
  const parsed = parseOrThrow(secretSchema, process.env);
  return {
    mongodbUri: parsed.MONGODB_URI,
    jwtSecret: parsed.JWT_SECRET,
    jwtExpiresIn: parsed.JWT_EXPIRES_IN,
  };
}
