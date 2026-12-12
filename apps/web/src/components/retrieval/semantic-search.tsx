'use client';

import { useState, type FormEvent } from 'react';
import { ApiClientError, retrievalApi, documentsApi } from '@/lib/api';
import type { DocumentSummary } from '@/types/document';
import type { SearchResult } from '@/types/retrieval';

export function SemanticSearch({ documents }: { documents: DocumentSummary[] }) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const ready = documents.filter((document) => document.status === 'ready');

  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || loading) return;
    setLoading(true); setError(''); setResults(null);
    try {
      const response = await retrievalApi.search(query.trim(), scope ? [scope] : undefined);
      setResults(response.results);
    } catch (caught) {
      setError(caught instanceof ApiClientError ? caught.message : 'Search failed. Please try again.');
    } finally { setLoading(false); }
  }

  return <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
    <h2 className="text-lg font-semibold">Search your documents</h2>
    <p className="mt-1 text-sm text-slate-400">Semantic source search; AI-generated answers are not available yet. Scores are ranking signals, not confidence percentages.</p>
    <form onSubmit={search} className="mt-4 space-y-3">
      <label className="block text-sm">Search query
        <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={2000}
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white" placeholder="What does the policy say about annual leave?" />
      </label>
      <label className="block text-sm">Document
        <select value={scope} onChange={(event) => setScope(event.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white">
          <option value="">All ready documents</option>
          {ready.map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}
        </select>
      </label>
      <button disabled={loading || !query.trim() || !ready.length} className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">
        {loading ? 'Searching…' : 'Search sources'}
      </button>
    </form>
    {!ready.length && <p className="mt-4 text-sm text-slate-400">Upload a document and wait for indexing to finish before searching.</p>}
    {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
    {results?.length === 0 && <p className="mt-4 text-sm text-slate-400">No matching indexed passages were found.</p>}
    {!!results?.length && <div className="mt-5 space-y-4">{results.map((result) =>
      <article key={result.chunkId} className="rounded-xl border border-slate-700 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-semibold">{result.documentName} · page {result.pageNumber} · {result.chunkType}</span>
          <span className="text-slate-400">Score {result.score.toFixed(3)}</span>
        </div>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm text-slate-200">{result.text}</p>
        <a href={documentsApi.fileUrl(result.documentId) + `#page=${result.pageNumber}`} target="_blank" rel="noopener noreferrer"
          className="mt-3 inline-block text-sm text-cyan-300 underline">View source PDF</a>
      </article>)}</div>}
  </section>;
}
