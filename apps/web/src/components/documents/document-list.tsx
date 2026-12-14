'use client';

import type { DocumentSummary } from '@/types/document';

const labels: Record<DocumentSummary['status'], string> = {
  uploading: 'Uploading', pending: 'Pending', processing: 'Processing',
  extracted: 'Text extracted', indexing: 'Generating embeddings / indexing', ready: 'Ready to search', failed: 'Failed',
  deleting: 'Deleting', superseded: 'Superseded',
};

export function DocumentList({ documents, selectedId, onSelect, page, totalPages, onPageChange }: {
  documents: DocumentSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  return <section className="mt-6">
    <h2 className="mb-3 text-sm font-semibold uppercase tracking-widest text-slate-400">Your documents</h2>
    {documents.length === 0 && <p className="rounded-xl border border-slate-800 p-5 text-sm text-slate-400">Your library is empty. Upload a PDF to begin.</p>}
    <div className="space-y-2">
      {documents.map((document) => <button key={document.id} onClick={() => onSelect(document.id)} className={`w-full rounded-xl border p-4 text-left transition ${selectedId === document.id ? 'border-cyan-500 bg-slate-800' : 'border-slate-800 bg-slate-900 hover:border-slate-600'}`}>
        <span className="block truncate font-medium">{document.title}</span>
        <span className="mt-1 block truncate text-xs text-slate-400">{document.originalFileName}</span>
        <span className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-400">
          <span className={document.status === 'failed' ? 'text-red-300' : document.status === 'extracted' ? 'text-emerald-300' : 'text-cyan-300'}>{labels[document.status]}</span>
          <span>{new Date(document.createdAt).toLocaleDateString()}</span>
        </span>
        <span className="mt-2 block text-xs text-slate-500">
          {document.fileSize === null ? '—' : `${(document.fileSize / 1024 / 1024).toFixed(2)} MB`} · {document.pageCount === null ? 'Pages pending' : `${document.pageCount} pages`} · {document.activeVersionNumber && document.latestVersionNumber && document.activeVersionNumber !== document.latestVersionNumber ? `v${document.activeVersionNumber} active · v${document.latestVersionNumber} ${labels[document.latestVersionStatus ?? document.status].toLowerCase()}` : `v${document.latestVersionNumber ?? 1}`}
        </span>
        {(document.status === 'indexing' || document.latestVersionStatus === 'indexing') && <span className="mt-1 block text-xs text-cyan-300">{document.embeddedChunkCount} / {document.chunkCount || '?'} chunks embedded</span>}
      </button>)}
    </div>
    {totalPages > 1 && <div className="mt-4 flex items-center justify-between text-sm text-slate-300">
      <button disabled={page <= 1} onClick={() => onPageChange(page - 1)} className="disabled:opacity-40">Previous</button>
      <span>{page} / {totalPages}</span>
      <button disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} className="disabled:opacity-40">Next</button>
    </div>}
  </section>;
}
