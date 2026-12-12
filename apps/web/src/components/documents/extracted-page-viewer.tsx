'use client';

import { useEffect, useState } from 'react';
import { documentsApi } from '@/lib/api';
import type { ExtractedPage } from '@/types/document';

export function ExtractedPageViewer({ documentId, pageCount }: { documentId: string; pageCount: number }) {
  const [pageNumber, setPageNumber] = useState(1);
  const [result, setResult] = useState<{ key: string; page: ExtractedPage } | null>(null);
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null);
  const key = `${documentId}:${pageNumber}`;
  const page = result?.key === key ? result.page : null;
  const error = loadError?.key === key ? loadError.message : '';

  useEffect(() => {
    let active = true;
    documentsApi.page(documentId, pageNumber).then((loadedPage) => { if (active) setResult({ key, page: loadedPage }); })
      .catch(() => { if (active) setLoadError({ key, message: 'Unable to load this page.' }); });
    return () => { active = false; };
  }, [documentId, pageNumber, key]);

  return <section className="rounded-xl border border-slate-800 bg-slate-900 p-5">
    <div className="flex items-center justify-between gap-3">
      <h3 className="font-semibold">Extracted text</h3>
      <div className="flex items-center gap-3 text-sm">
        <button disabled={pageNumber <= 1} onClick={() => setPageNumber(pageNumber - 1)} className="disabled:opacity-40">←</button>
        <span>Page {pageNumber} / {pageCount}</span>
        <button disabled={pageNumber >= pageCount} onClick={() => setPageNumber(pageNumber + 1)} className="disabled:opacity-40">→</button>
      </div>
    </div>
    {error && <p role="alert" className="mt-4 text-red-300">{error}</p>}
    {!page && !error && <p className="mt-4 text-slate-400">Loading page…</p>}
    {page && <div className="mt-5 space-y-5">
      {page.extractionWarnings.map((warning, index) => <p key={index} className="rounded-lg border border-amber-900 bg-amber-950/40 p-3 text-sm text-amber-200">{warning}</p>)}
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-sans text-sm leading-7 text-slate-200">{page.text || 'No extractable text on this page.'}</pre>
      {page.tables.map((table) => <div key={table.tableIndex} className="overflow-x-auto"><h4 className="mb-2 text-sm font-semibold">Table {table.tableIndex}</h4><table className="min-w-full border-collapse text-left text-sm"><thead><tr>{table.headers.map((header, index) => <th key={index} className="border border-slate-700 px-3 py-2">{header}</th>)}</tr></thead><tbody>{table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex} className="border border-slate-700 px-3 py-2">{cell}</td>)}</tr>)}</tbody></table></div>)}
    </div>}
  </section>;
}
