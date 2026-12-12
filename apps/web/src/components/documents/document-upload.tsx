'use client';

import { useRef, useState, type DragEvent } from 'react';
import { uploadDocument } from '@/lib/api';

export function DocumentUpload({ onUploaded }: { onUploaded: (documentId: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  function select(selected: File | undefined) {
    setError('');
    if (!selected) return;
    if (!selected.name.toLowerCase().endsWith('.pdf') || selected.type !== 'application/pdf') {
      setError('Choose a PDF file.'); return;
    }
    setFile(selected);
    setTitle(selected.name.replace(/\.pdf$/i, ''));
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    select(event.dataTransfer.files[0]);
  }

  async function submit() {
    if (!file || uploading) return;
    setError(''); setUploading(true); setProgress(null);
    const task = uploadDocument(file, title, setProgress);
    cancel.current = task.cancel;
    try {
      const result = await task.promise;
      setFile(null); setTitle(''); setProgress(null);
      if (input.current) input.current.value = '';
      onUploaded(result.documentId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Upload failed.');
    } finally {
      cancel.current = null; setUploading(false);
    }
  }

  return <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
    <h2 className="text-lg font-semibold">Upload a PDF</h2>
    <p className="mt-1 text-sm text-slate-400">PDF only · 20 MB default server limit</p>
    <div onDragOver={(event) => event.preventDefault()} onDrop={drop} className="mt-4 rounded-xl border border-dashed border-slate-600 px-5 py-7 text-center text-sm text-slate-300">
      Drag and drop a PDF here, or{' '}
      <button type="button" onClick={() => input.current?.click()} disabled={uploading} className="font-medium text-cyan-300 underline disabled:opacity-50">browse files</button>.
      <input ref={input} type="file" accept=".pdf,application/pdf" onChange={(event) => select(event.target.files?.[0])} className="hidden" />
    </div>
    {file && <div className="mt-4 space-y-3 text-sm">
      <p className="break-all text-slate-200">{file.name} · {(file.size / 1024 / 1024).toFixed(2)} MB</p>
      <label className="block text-slate-300">Title<input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} disabled={uploading} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-cyan-400" /></label>
      {uploading && <p role="status" className="text-cyan-300">Uploading{progress === null ? '…' : ` ${progress}%`}</p>}
      <div className="flex gap-3">
        <button type="button" onClick={submit} disabled={uploading} className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Upload PDF</button>
        {uploading && <button type="button" onClick={() => cancel.current?.()} className="rounded-lg border border-slate-600 px-4 py-2">Cancel</button>}
      </div>
    </div>}
    {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
  </section>;
}
