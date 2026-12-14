'use client';

import { useRef, useState } from 'react';
import { ApiClientError, documentsApi, replaceDocument } from '@/lib/api';
import type { DocumentDetail } from '@/types/document';
import { ExtractedPageViewer } from './extracted-page-viewer';

export function DocumentPreview({ detail, onRetry, onDelete, deleting, deleteError, onReplaced, onUnauthorized }: {
  detail: DocumentDetail;
  onRetry: () => void;
  onDelete: () => Promise<void>;
  deleting: boolean;
  deleteError: string;
  onReplaced: () => void;
  onUnauthorized: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [replacingOpen, setReplacingOpen] = useState(false);
  const [replacementFile, setReplacementFile] = useState<File | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [replaceProgress, setReplaceProgress] = useState<number | null>(null);
  const [replaceError, setReplaceError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const { document, version } = detail;
  const inFlight = ['uploading', 'pending', 'processing', 'extracted', 'indexing'].includes(version.status);
  const hasActiveFallback = !!document.activeVersionNumber && document.activeVersionNumber !== version.versionNumber;
  const canViewFile = (version.status !== 'uploading' && (version.status !== 'failed' || version.indexingAttempts > 0)) || hasActiveFallback;
  const previewUrl = documentsApi.fileUrl(document.id, false, document.activeVersionId);

  function selectReplacement(selected: File | undefined) {
    setReplaceError('');
    if (!selected) return;
    if (!selected.name.toLowerCase().endsWith('.pdf') || selected.type !== 'application/pdf') {
      setReplaceError('Choose a PDF file.');
      return;
    }
    setReplacementFile(selected);
  }

  async function submitReplacement() {
    if (!replacementFile || replacing || inFlight) return;
    setReplaceError('');
    setReplacing(true);
    setReplaceProgress(null);
    const task = replaceDocument(document.id, replacementFile, setReplaceProgress);
    try {
      await task.promise;
      setReplacementFile(null);
      setReplacingOpen(false);
      setReplaceProgress(null);
      if (fileInput.current) fileInput.current.value = '';
      onReplaced();
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) onUnauthorized();
      else setReplaceError(caught instanceof Error ? caught.message : 'Replacement upload failed.');
    } finally {
      setReplacing(false);
    }
  }

  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <p className="text-sm text-slate-400">Document</p>
        <h2 className="mt-1 text-2xl font-semibold">{document.title}</h2>
        <p className="mt-2 text-sm text-slate-400">
          {document.originalFileName} · {hasActiveFallback ? `v${document.activeVersionNumber} active · v${version.versionNumber} latest` : `v${version.versionNumber}`} · {new Date(document.createdAt).toLocaleString()}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {canViewFile && <a href={documentsApi.fileUrl(document.id, true, document.activeVersionId)} className="rounded-lg border border-slate-600 px-4 py-2 text-sm hover:border-cyan-300">Download PDF</a>}
        {!replacingOpen && <button type="button" disabled={deleting || replacing || inFlight} onClick={() => { setReplacingOpen(true); setConfirming(false); setReplaceError(''); }} className="rounded-lg border border-cyan-700 px-4 py-2 text-sm text-cyan-200 hover:border-cyan-400 disabled:opacity-50">Replace PDF</button>}
        {!confirming && <button type="button" disabled={deleting || replacing} onClick={() => { setConfirming(true); setReplacingOpen(false); }} className="rounded-lg border border-red-800 px-4 py-2 text-sm text-red-300 hover:border-red-500 hover:bg-red-950/40 disabled:opacity-50">Delete</button>}
      </div>
    </div>
    {replacingOpen && <div role="region" aria-label="Replace document PDF" className="rounded-xl border border-cyan-900 bg-slate-900 p-4 text-sm text-slate-200">
      <p className="font-semibold text-cyan-200">Replace &ldquo;{document.title}&rdquo; with a new PDF</p>
      <p className="mt-1 text-slate-400">The new PDF will become the active source once extraction and indexing succeed. {document.activeVersionNumber ? `Version ${document.activeVersionNumber} remains searchable until then.` : ''} Previous chat answers may become outdated.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input ref={fileInput} type="file" accept=".pdf,application/pdf" disabled={replacing} onChange={(e) => selectReplacement(e.target.files?.[0])} className="text-xs text-slate-300" />
      </div>
      {replacementFile && <p className="mt-2 text-xs text-slate-300">{replacementFile.name} · {(replacementFile.size / 1024 / 1024).toFixed(2)} MB</p>}
      {replacing && <p role="status" className="mt-2 text-cyan-300">Uploading replacement{replaceProgress === null ? '…' : ` ${replaceProgress}%`}</p>}
      {replaceError && <p role="alert" className="mt-2 text-red-300">{replaceError}</p>}
      <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" disabled={!replacementFile || replacing || inFlight} onClick={() => void submitReplacement()} className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-50">{replacing ? 'Replacing…' : 'Confirm replace'}</button>
        <button type="button" disabled={replacing} onClick={() => { setReplacingOpen(false); setReplacementFile(null); setReplaceError(''); }} className="rounded-lg border border-slate-600 px-4 py-2 text-slate-200 hover:border-slate-400 disabled:opacity-50">Cancel</button>
      </div>
    </div>}
    {confirming && <div role="alertdialog" aria-label="Confirm document deletion" className="rounded-xl border border-red-900 bg-red-950/40 p-4 text-sm text-red-100">
      <p className="font-semibold">Permanently delete &ldquo;{document.title}&rdquo;?</p>
      <p className="mt-1 text-red-200/90">This permanently removes the PDF, extracted pages, and search vectors. Associated chat answers and citations will no longer be available.</p>
      {deleteError && <p role="alert" className="mt-2 text-red-300">{deleteError}</p>}
      <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" disabled={deleting} onClick={() => void onDelete()} className="rounded-lg bg-red-500 px-4 py-2 font-semibold text-slate-950 hover:bg-red-400 disabled:opacity-50">{deleting ? 'Deleting…' : 'Confirm delete'}</button>
        <button type="button" disabled={deleting} onClick={() => setConfirming(false)} className="rounded-lg border border-slate-600 px-4 py-2 text-slate-200 hover:border-slate-400 disabled:opacity-50">Cancel</button>
      </div>
    </div>}
    <div role="status" className={`rounded-xl border p-4 text-sm ${version.status === 'failed' ? 'border-red-900 bg-red-950/40 text-red-200' : version.status === 'extracted' ? 'border-emerald-900 bg-emerald-950/30 text-emerald-200' : 'border-slate-700 bg-slate-900 text-slate-300'}`}>
      {version.status === 'ready' ? `Ready to search (v${version.versionNumber}): ${version.embeddedChunkCount} chunks indexed.`
        : version.status === 'indexing' ? `Generating embeddings and indexing v${version.versionNumber}: ${version.embeddedChunkCount} of ${version.chunkCount || '?'} chunks processed.${hasActiveFallback ? ` v${document.activeVersionNumber} remains active.` : ''}`
        : version.status === 'extracted' ? `Text extracted for v${version.versionNumber}; indexing will begin shortly.${hasActiveFallback ? ` v${document.activeVersionNumber} remains active.` : ''}`
        : version.status === 'failed' ? `${version.indexingErrorMessage ?? version.errorMessage ?? 'Processing failed.'}${hasActiveFallback ? ` Version ${document.activeVersionNumber} remains active.` : ''}`
        : `v${version.versionNumber} status: ${version.status}. ${version.pagesProcessed} page(s) processed${version.pageCount ? ` of ${version.pageCount}` : ''}.${hasActiveFallback ? ` v${document.activeVersionNumber} remains active.` : ''}`}
      {version.extractionMetadata.warningCount > 0 && <p className="mt-1">{version.extractionMetadata.warningCount} extraction warning(s); inspect pages below.</p>}
      {version.status === 'failed' && version.indexingAttempts > 0 && version.indexingAttempts < 3 &&
        <button type="button" onClick={onRetry} className="mt-3 rounded border border-current px-3 py-1">Retry indexing</button>}
    </div>
    {canViewFile && <section className="rounded-xl border border-slate-800 bg-slate-900 p-4"><h3 className="mb-3 font-semibold">Original PDF</h3><iframe key={previewUrl} title={`Preview of ${document.title}`} src={previewUrl} className="h-[500px] w-full rounded-lg bg-white" /></section>}
    {(['extracted', 'indexing', 'ready'].includes(version.status) ||
      (version.status === 'failed' && version.indexingAttempts > 0)) &&
      version.pageCount && <ExtractedPageViewer key={`${document.id}:${version.id}`} documentId={document.id} pageCount={version.pageCount} />}
  </div>;
}
