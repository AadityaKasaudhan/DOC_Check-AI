'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiClientError, authApi, documentsApi } from '@/lib/api';
import type { PublicUser } from '@/types/auth';
import type { DocumentDetail, DocumentSummary } from '@/types/document';
import { DocumentUpload } from '@/components/documents/document-upload';
import { DocumentList } from '@/components/documents/document-list';
import { DocumentPreview } from '@/components/documents/document-preview';
import { SemanticSearch } from '@/components/retrieval/semantic-search';
import { ChatWorkspace } from '@/components/chat/chat-workspace';

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [libraryError, setLibraryError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deletedEvent, setDeletedEvent] = useState<{ id: string; seq: number } | null>(null);
  const [replacedEvent, setReplacedEvent] = useState<{ id: string; seq: number } | null>(null);
  const redirectingRef = useRef(false);

  const handleUnauthorized = useCallback(() => {
    if (redirectingRef.current) return;
    redirectingRef.current = true;
    setUser(null);
    setDocuments([]);
    setSelectedId(null);
    setDetail(null);
    router.replace('/login');
  }, [router]);

  const loadDocuments = useCallback(async (pageNumber: number) => {
    try {
      const result = await documentsApi.list(pageNumber);
      setDocuments(result.documents);
      setTotalPages(result.pagination.totalPages);
      setLibraryError('');
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) handleUnauthorized();
      else setLibraryError('Unable to load your documents. Please try again.');
    }
  }, [handleUnauthorized]);

  const selectDocument = useCallback(async (id: string) => {
    setSelectedId(id); setDetail(null); setDeleteError('');
    try {
      setDetail(await documentsApi.detail(id));
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) handleUnauthorized();
      else setLibraryError('Unable to load this document.');
    }
  }, [handleUnauthorized]);

  useEffect(() => {
    let active = true;
    authApi.me().then(({ user: current }) => {
      if (active) { setUser(current); setLoading(false); }
    }).catch((caught) => {
      if (!active) return;
      if (caught instanceof ApiClientError && caught.status === 401) router.replace('/login');
      else { setError('Unable to load your profile. Please refresh and try again.'); setLoading(false); }
    });
    return () => { active = false; };
  }, [router]);

  useEffect(() => {
    if (user) void Promise.resolve().then(() => loadDocuments(page));
  }, [user, page, loadDocuments]);

  useEffect(() => {
    const inFlight = ['uploading', 'pending', 'processing', 'extracted', 'indexing'];
    if (!user || !documents.some((document) => inFlight.includes(document.status) || (document.latestVersionStatus ? inFlight.includes(document.latestVersionStatus) : false))) return;
    const interval = setInterval(() => {
      void loadDocuments(page);
      if (selectedId) {
        void documentsApi.status(selectedId).then((status) => {
          if (status.status !== detail?.version.status ||
              status.pagesProcessed !== detail?.version.pagesProcessed ||
              status.embeddedChunkCount !== detail?.version.embeddedChunkCount ||
              status.chunkCount !== detail?.version.chunkCount) {
            if (status.status === 'ready' && detail?.version.status !== 'ready') {
              setReplacedEvent((prev) => ({ id: selectedId, seq: (prev?.seq ?? 0) + 1 }));
            }
            void documentsApi.detail(selectedId).then(setDetail).catch(() => {});
          }
        }).catch(() => {});
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [user, documents, page, selectedId, detail?.version.status, detail?.version.pagesProcessed,
    detail?.version.embeddedChunkCount, detail?.version.chunkCount, loadDocuments]);

  function uploaded(id: string) {
    setPage(1);
    void loadDocuments(1);
    void selectDocument(id);
  }

  async function retrySelected() {
    if (!selectedId) return;
    try {
      await documentsApi.retryIndexing(selectedId);
      await Promise.all([loadDocuments(page), selectDocument(selectedId)]);
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) handleUnauthorized();
      else setLibraryError(caught instanceof Error ? caught.message : 'Unable to retry indexing.');
    }
  }

  async function deleteSelected() {
    if (!selectedId || deleting) return;
    const targetId = selectedId;
    setDeleting(true); setDeleteError('');
    try {
      await documentsApi.delete(targetId);
      setSelectedId(null); setDetail(null);
      setDeletedEvent((prev) => ({ id: targetId, seq: (prev?.seq ?? 0) + 1 }));
      await loadDocuments(page);
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) handleUnauthorized();
      else setDeleteError(caught instanceof Error ? caught.message : 'Unable to delete document.');
    } finally {
      setDeleting(false);
    }
  }

  async function logout() {
    setError('');
    try {
      await authApi.logout();
      setUser(null);
      router.replace('/login');
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to log out.');
    }
  }

  if (loading) return <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-200">Loading your workspace…</main>;
  if (!user) return <main role="alert" className="flex min-h-screen items-center justify-center bg-slate-950 px-5 text-center text-red-200">{error}</main>;

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-6 text-slate-50 sm:px-8">
      <div className="mx-auto max-w-[1600px]">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-6">
          <span className="text-lg font-bold tracking-wide text-cyan-300">DocLens AI</span>
          <div className="flex items-center gap-4"><span className="text-sm text-slate-300">{user.name}</span><button onClick={logout} className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-cyan-400">Log out</button></div>
        </header>
        <section className="py-8"><h1 className="text-3xl font-semibold">Your document workspace</h1><p className="mt-2 text-slate-400">Upload. Ask. Understand. Verify.</p></section>
        {error && <p role="alert" className="mb-5 text-red-300">{error}</p>}
        <ChatWorkspace userId={user.id} documents={documents} deletedEvent={deletedEvent} replacedEvent={replacedEvent} onUnauthorized={handleUnauthorized}
          library={<><DocumentUpload onUploaded={uploaded} />{libraryError && <p role="alert" className="mt-4 text-sm text-red-300">{libraryError}</p>}<DocumentList documents={documents} selectedId={selectedId} onSelect={(id) => void selectDocument(id)} page={page} totalPages={totalPages} onPageChange={setPage} /></>}
          preview={selectedId && !detail ? <p className="text-slate-400">Loading document…</p> : detail ? <DocumentPreview key={detail.document.id} detail={detail} onRetry={() => void retrySelected()} onDelete={deleteSelected} deleting={deleting} deleteError={deleteError} onReplaced={() => { void loadDocuments(page); if (selectedId) void selectDocument(selectedId); }} onUnauthorized={handleUnauthorized} /> : <p className="py-12 text-center text-sm text-slate-400">Choose a citation or a document to inspect its source.</p>} />
        <details className="mt-6"><summary className="cursor-pointer text-sm text-slate-400">Inspect semantic search results</summary><div className="mt-3"><SemanticSearch documents={documents} /></div></details>
      </div>
    </main>
  );
}
