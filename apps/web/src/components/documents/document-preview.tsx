'use client';

import { documentsApi } from '@/lib/api';
import type { DocumentDetail } from '@/types/document';
import { ExtractedPageViewer } from './extracted-page-viewer';

export function DocumentPreview({ detail, onRetry }: { detail: DocumentDetail; onRetry: () => void }) {
  const { document, version } = detail;
  const canViewFile = version.status !== 'uploading' &&
    (version.status !== 'failed' || version.indexingAttempts > 0);
  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-sm text-slate-400">Document</p><h2 className="mt-1 text-2xl font-semibold">{document.title}</h2><p className="mt-2 text-sm text-slate-400">{document.originalFileName} · v{version.versionNumber} · {new Date(document.createdAt).toLocaleString()}</p></div>
      {canViewFile && <a href={documentsApi.fileUrl(document.id, true)} className="rounded-lg border border-slate-600 px-4 py-2 text-sm hover:border-cyan-300">Download PDF</a>}
    </div>
    <div role="status" className={`rounded-xl border p-4 text-sm ${version.status === 'failed' ? 'border-red-900 bg-red-950/40 text-red-200' : version.status === 'extracted' ? 'border-emerald-900 bg-emerald-950/30 text-emerald-200' : 'border-slate-700 bg-slate-900 text-slate-300'}`}>
      {version.status === 'ready' ? `Ready to search: ${version.embeddedChunkCount} chunks indexed.`
        : version.status === 'indexing' ? `Generating embeddings and indexing: ${version.embeddedChunkCount} of ${version.chunkCount || '?'} chunks processed.`
        : version.status === 'extracted' ? 'Text extracted; indexing will begin shortly.'
        : version.status === 'failed' ? version.indexingErrorMessage ?? version.errorMessage ?? 'Processing failed.'
        : `Status: ${version.status}. ${version.pagesProcessed} page(s) processed${version.pageCount ? ` of ${version.pageCount}` : ''}.`}
      {version.extractionMetadata.warningCount > 0 && <p className="mt-1">{version.extractionMetadata.warningCount} extraction warning(s); inspect pages below.</p>}
      {version.status === 'failed' && version.indexingAttempts > 0 && version.indexingAttempts < 3 &&
        <button type="button" onClick={onRetry} className="mt-3 rounded border border-current px-3 py-1">Retry indexing</button>}
    </div>
    {canViewFile && <section className="rounded-xl border border-slate-800 bg-slate-900 p-4"><h3 className="mb-3 font-semibold">Original PDF</h3><iframe title={`Preview of ${document.title}`} src={documentsApi.fileUrl(document.id)} className="h-[500px] w-full rounded-lg bg-white" /></section>}
    {(['extracted', 'indexing', 'ready'].includes(version.status) ||
      (version.status === 'failed' && version.indexingAttempts > 0)) &&
      version.pageCount && <ExtractedPageViewer key={document.id} documentId={document.id} pageCount={version.pageCount} />}
  </div>;
}
