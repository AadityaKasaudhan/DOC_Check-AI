import type { ApiFailure, ApiSuccess, PublicUser } from '@/types/auth';
import type { DocumentDetail, DocumentSummary, ExtractedPage } from '@/types/document';
import type { SearchResponse } from '@/types/retrieval';

export class ApiClientError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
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
    request<{ user: PublicUser }>('/auth/register', { method: 'POST', body: JSON.stringify(input) }),
  login: (input: { email: string; password: string }) =>
    request<{ user: PublicUser }>('/auth/login', { method: 'POST', body: JSON.stringify(input) }),
  me: () => request<{ user: PublicUser }>('/auth/me'),
  logout: () => request<{ message: string }>('/auth/logout', { method: 'POST' }),
};

export const documentsApi = {
  list: (page = 1) => request<{ documents: DocumentSummary[]; pagination: { page: number; limit: number; total: number; totalPages: number } }>(`/documents?page=${page}`),
  detail: (id: string) => request<DocumentDetail>(`/documents/${encodeURIComponent(id)}`),
  status: (id: string) => request<{ documentId: string; versionId: string; status: string; pagesProcessed: number;
    totalPages: number | null; errorMessage: string | null; chunkCount: number; embeddedChunkCount: number }>(`/documents/${encodeURIComponent(id)}/status`),
  page: (id: string, pageNumber: number) => request<ExtractedPage>(`/documents/${encodeURIComponent(id)}/pages/${pageNumber}`),
  fileUrl: (id: string, download = false) => `/api/documents/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`,
  retryIndexing: (id: string) => request<{ documentId: string; versionId: string; status: string }>(
    `/documents/${encodeURIComponent(id)}/retry-indexing`, { method: 'POST' }),
};

export const retrievalApi = {
  search: (query: string, documentIds?: string[], limit = 8) =>
    request<SearchResponse>('/retrieval/search', {
      method: 'POST', body: JSON.stringify({ query, documentIds, limit }),
    }),
};

export function uploadDocument(
  file: File,
  title: string,
  onProgress: (percent: number | null) => void,
): { promise: Promise<{ documentId: string; versionId: string; status: string }>; cancel: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<{ documentId: string; versionId: string; status: string }>((resolve, reject) => {
    xhr.open('POST', '/api/documents');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => onProgress(event.lengthComputable ? Math.round(event.loaded / event.total * 100) : null);
    xhr.onload = () => {
      let body: ApiSuccess<{ documentId: string; versionId: string; status: string }> | ApiFailure | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* non-JSON proxy response */ }
      if (xhr.status === 202 && body?.success) resolve(body.data);
      else reject(new ApiClientError(body && !body.success ? body.error.message : 'Upload failed. Please try again.', xhr.status));
    };
    xhr.onerror = () => reject(new ApiClientError('Unable to reach the server.', 0));
    xhr.onabort = () => reject(new ApiClientError('Upload cancelled.', 0));
    const form = new FormData();
    form.append('file', file);
    if (title.trim()) form.append('title', title.trim());
    xhr.send(form);
  });
  return { promise, cancel: () => xhr.abort() };
}
