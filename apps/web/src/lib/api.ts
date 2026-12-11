import type { ApiFailure, ApiSuccess, PublicUser } from '@/types/auth';

export class ApiClientError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      ...options,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      cache: 'no-store',
    });
  } catch {
    throw new ApiClientError('Unable to reach the server. Please try again.', 0);
  }
  const body = await response.json().catch(() => null) as ApiSuccess<T> | ApiFailure | null;
  if (!response.ok || !body || !body.success) {
    throw new ApiClientError(body && !body.success ? body.error.message : 'Request failed. Please try again.', response.status);
  }
  return body.data;
}

export const authApi = {
  register: (input: { name: string; email: string; password: string }) =>
    request<{ user: PublicUser }>('/register', { method: 'POST', body: JSON.stringify(input) }),
  login: (input: { email: string; password: string }) =>
    request<{ user: PublicUser }>('/login', { method: 'POST', body: JSON.stringify(input) }),
  me: () => request<{ user: PublicUser }>('/me'),
  logout: () => request<{ message: string }>('/logout', { method: 'POST' }),
};
