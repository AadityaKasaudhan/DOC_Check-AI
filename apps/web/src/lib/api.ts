import type { ApiFailure, ApiSuccess, PublicUser } from '@/types/auth';
import type { DocumentDetail, DocumentSummary, ExtractedPage } from '@/types/document';
import type { SearchResponse } from '@/types/retrieval';
import type { ChatSession, ChatMessage, Citation } from '@/types/chat';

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
  fileUrl: (id: string, download = false, versionId?: string | null) => {
    const params = new URLSearchParams();
    if (download) params.set('download', '1');
    if (versionId) params.set('versionId', versionId);
    const query = params.toString();
    return `/api/documents/${encodeURIComponent(id)}/file${query ? `?${query}` : ''}`;
  },
  retryIndexing: (id: string) => request<{ documentId: string; versionId: string; status: string }>(
    `/documents/${encodeURIComponent(id)}/retry-indexing`, { method: 'POST' }),
  delete: (id: string) => request<{ documentId: string; deleted: boolean }>(
    `/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export const retrievalApi = {
  search: (query: string, documentIds?: string[], limit = 8) =>
    request<SearchResponse>('/retrieval/search', {
      method: 'POST', body: JSON.stringify({ query, documentIds, limit }),
    }),
};

export const chatApi = {
  availability: () => request<{ available: boolean; model?: string; message?: string }>('/chat/availability'),
  list: (page = 1) => request<{ sessions: ChatSession[]; pagination: { page: number; limit: number; total: number } }>(`/chat/sessions?page=${page}`),
  create: (scopeMode: 'all' | 'selected', selectedDocumentIds: string[]) => request<{ session: ChatSession }>('/chat/sessions', {
    method: 'POST', body: JSON.stringify({ scopeMode, selectedDocumentIds }),
  }),
  get: (id: string) => request<{ session: ChatSession }>(`/chat/sessions/${id}`),
  messages: (id: string, page = 1) => request<{ messages: ChatMessage[]; pagination: { page: number; limit: number; total: number } }>(`/chat/sessions/${id}/messages?page=${page}`),
  send: (id: string, question: string, requestId: string) => request<{ message: ChatMessage }>(`/chat/sessions/${id}/messages`, {
    method: 'POST', body: JSON.stringify({ question, requestId }),
  }),
  update: (id: string, input: { title?: string; scopeMode?: 'all' | 'selected'; selectedDocumentIds?: string[] }) => request<{ session: ChatSession }>(`/chat/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  delete: (id: string) => request<{ message: string }>(`/chat/sessions/${id}`, { method: 'DELETE' }),
  source: (sessionId: string, messageId: string, citationId: string) => request<{ citation: Citation; fileUrl: string }>(`/chat/sessions/${sessionId}/messages/${messageId}/citations/${citationId}`),
};

function sendPdfMultipart<T>(
  url: string,
  file: File,
  title: string | undefined,
  onProgress: (percent: number | null) => void,
): { promise: Promise<T>; cancel: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => onProgress(event.lengthComputable ? Math.round(event.loaded / event.total * 100) : null);
    xhr.onload = () => {
      let body: ApiSuccess<T> | ApiFailure | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* non-JSON proxy response */ }
      if (xhr.status === 202 && body?.success) resolve(body.data);
      else reject(new ApiClientError(body && !body.success ? body.error.message : 'Upload failed. Please try again.', xhr.status));
    };
    xhr.onerror = () => reject(new ApiClientError('Unable to reach the server.', 0));
    xhr.onabort = () => reject(new ApiClientError('Upload cancelled.', 0));
    const form = new FormData();
    form.append('file', file);
    if (title?.trim()) form.append('title', title.trim());
    xhr.send(form);
  });
  return { promise, cancel: () => xhr.abort() };
}

export function uploadDocument(
  file: File,
  title: string,
  onProgress: (percent: number | null) => void,
) {
  return sendPdfMultipart<{ documentId: string; versionId: string; status: string }>('/api/documents', file, title, onProgress);
}

export function replaceDocument(
  documentId: string,
  file: File,
  onProgress: (percent: number | null) => void,
) {
  return sendPdfMultipart<{ documentId: string; versionId: string; versionNumber: number; status: string }>(
    `/api/documents/${encodeURIComponent(documentId)}/versions`,
    file,
    undefined,
    onProgress,
  );
}
