import jwt, { type SignOptions } from 'jsonwebtoken';
import { getServerSecrets } from '../config/env.js';

export const AUTH_COOKIE = 'doclens_session';

export function tokenLifetimeMs(): number {
  const duration = getServerSecrets().jwtExpiresIn;
  const amount = Number(duration.slice(0, -1));
  const unit = duration.slice(-1);
  const multiplier: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return amount * multiplier[unit];
}

export function signAuthToken(userId: string): string {
  const { jwtSecret, jwtExpiresIn } = getServerSecrets();
  return jwt.sign({}, jwtSecret, {
    algorithm: 'HS256',
    subject: userId,
    expiresIn: jwtExpiresIn as SignOptions['expiresIn'],
  });
}

export function verifyAuthToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, getServerSecrets().jwtSecret, { algorithms: ['HS256'] });
    return typeof payload !== 'string' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}
