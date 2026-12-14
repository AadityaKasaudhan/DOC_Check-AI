'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiClientError, chatApi, documentsApi } from '@/lib/api';
import type { DocumentSummary } from '@/types/document';
import type { ChatSession, ChatMessage as Message, Citation } from '@/types/chat';
import { ChatMessage } from './chat-message';

export function ChatWorkspace({ userId, documents, library, preview, deletedEvent, replacedEvent, onUnauthorized }: {
  userId: string; documents: DocumentSummary[]; library: ReactNode; preview: ReactNode;
  deletedEvent?: { id: string; seq: number } | null; replacedEvent?: { id: string; seq: number } | null;
  onUnauthorized?: () => void;
}) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [availability, setAvailability] = useState('Checking chat provider…');
  const [mode, setMode] = useState<'all' | 'selected'>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [scopeNames, setScopeNames] = useState<Record<string, string>>({});
  const [source, setSource] = useState<{ citation: Citation; fileUrl: string } | null>(null);
  const [sourceError, setSourceError] = useState('');
  const [rename, setRename] = useState('');
  const [messagePage, setMessagePage] = useState(1);
  const [messageTotal, setMessageTotal] = useState(0);
  const [sessionPage, setSessionPage] = useState(1);
  const [sessionTotal, setSessionTotal] = useState(0);
  const [confirmDeleteChat, setConfirmDeleteChat] = useState(false);
  const pending = useRef<{ sessionId: string; question: string; requestId: string } | null>(null);
  const sequence = useRef(0);
  const storageKey = `doclens:last-chat:${userId}`;
  const checkAuth = useCallback((caught: unknown): boolean => {
    if (caught instanceof ApiClientError && caught.status === 401) {
      onUnauthorized?.();
      return true;
    }
    return false;
  }, [onUnauthorized]);

  const refreshSessions = useCallback(async (page = 1) => {
    const data = await chatApi.list(page);
    setSessions(data.sessions); setSessionPage(page); setSessionTotal(data.pagination.total);
  }, []);

  const open = useCallback(async (id: string, isInitialRestore = false) => {
    const token = ++sequence.current;
    setLoading(true); setError(''); setSource(null); setSourceError(''); setConfirmDeleteChat(false);
    try {
      const [metadata, history] = await Promise.all([chatApi.get(id), chatApi.messages(id)]);
      const names = await Promise.all(metadata.session.selectedDocumentIds.map(async (documentId) => {
        try { return [documentId, (await documentsApi.detail(documentId)).document.title] as const; }
        catch { return [documentId, 'Unavailable selected document'] as const; }
      }));
      if (token !== sequence.current) return;
      setScopeNames(Object.fromEntries(names));
      setSession(metadata.session); setMode(metadata.session.scopeMode); setSelected(metadata.session.selectedDocumentIds);
      setRename(metadata.session.title); setMessages(history.messages); setMessagePage(1); setMessageTotal(history.pagination.total);
      localStorage.setItem(storageKey, id);
    } catch (caught) {
      if (token !== sequence.current) return;
      if (checkAuth(caught)) return;
      if (isInitialRestore && caught instanceof ApiClientError && caught.status === 404) {
        localStorage.removeItem(storageKey);
        setSession(null); setMessages([]); setMode('all'); setSelected([]); setMessageTotal(0);
        return;
      }
      setError(caught instanceof Error ? caught.message : 'Unable to open conversation.');
    }
    finally { if (token === sequence.current) setLoading(false); }
  }, [storageKey, checkAuth]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) return refreshSessions(); }).catch((caught) => {
      if (!active) return;
      if (!checkAuth(caught)) setError('Unable to load conversations.');
    });
    void chatApi.availability().then((state) => { if (active) setAvailability(state.available ? '' : state.message ?? 'Chat provider unavailable'); }).catch(() => { if (active) setAvailability('Chat provider unavailable'); });
    const id = localStorage.getItem(storageKey);
    if (id) void Promise.resolve().then(() => { if (active) return open(id, true); });
    return () => { active = false; };
  }, [open, refreshSessions, storageKey, checkAuth]);

  useEffect(() => {
    if (!deletedEvent) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setSelected((ids) => ids.filter((id) => id !== deletedEvent.id));
      setSource((current) => (current?.citation.documentId === deletedEvent.id ? null : current));
      if (session?.id) void open(session.id);
    });
    return () => { active = false; };
  }, [deletedEvent, session?.id, open]);

  useEffect(() => {
    if (!replacedEvent) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setSource((current) => (current?.citation.documentId === replacedEvent.id ? null : current));
      if (session?.id) void open(session.id);
    });
    return () => { active = false; };
  }, [replacedEvent, session?.id, open]);

  function newChat() {
    sequence.current++; setSession(null); setMessages([]); setSource(null); setSourceError('');
    setError(''); setQuestion(''); setMode('all'); setSelected([]); pending.current = null;
    localStorage.removeItem(storageKey); setMessageTotal(0); setLoading(false);
  }
  async function applyScope() {
    if (mode === 'selected' && !selected.length) { setError('Select at least one ready document.'); return; }
    if (!session) return;
    try { await chatApi.update(session.id, { scopeMode: mode, selectedDocumentIds: mode === 'all' ? [] : selected }); pending.current = null; await open(session.id); }
    catch (caught) { if (!checkAuth(caught)) setError(caught instanceof Error ? caught.message : 'Unable to update scope.'); }
  }
  async function send() {
    const text = question.trim();
    if (!text || text.length > 2000 || sendingRef.current) return;
    if (mode === 'selected' && !selected.length) { setError('Select at least one ready document.'); return; }
    if (session && (session.scopeMode !== mode || session.selectedDocumentIds.join() !== (mode === 'all' ? [] : selected).join())) {
      setError('Apply the changed document scope before sending.'); return;
    }
    sendingRef.current = true; setSending(true); setError('');
    try {
      let current = session;
      if (!current) {
        current = (await chatApi.create(mode, mode === 'all' ? [] : selected)).session;
        setSession(current); localStorage.setItem(storageKey, current.id);
      }
      const request = pending.current?.question === text && pending.current.sessionId === current.id ? pending.current :
        { sessionId: current.id, question: text, requestId: crypto.randomUUID() };
      pending.current = request;
      await chatApi.send(current.id, text, request.requestId);
      pending.current = null; setQuestion(''); await open(current.id); await refreshSessions();
    } catch (caught) { if (!checkAuth(caught)) setError(caught instanceof Error ? caught.message : 'Unable to send. Retry uses the same request ID.'); }
    finally { sendingRef.current = false; setSending(false); }
  }
  async function remove() {
    if (!session) return;
    try { await chatApi.delete(session.id); setConfirmDeleteChat(false); newChat(); await refreshSessions(); }
    catch (caught) { if (!checkAuth(caught)) setError(caught instanceof Error ? caught.message : 'Unable to delete.'); }
  }
  async function cite(messageId: string, citationId: string) {
    if (!session) return;
    setSource(null); setSourceError('Loading source…');
    try { setSource(await chatApi.source(session.id, messageId, citationId)); setSourceError(''); }
    catch (caught) { if (!checkAuth(caught)) setSourceError('This source is no longer available. Refresh the conversation and ask again.'); }
  }
  async function older() {
    if (!session) return;
    try { const result = await chatApi.messages(session.id, messagePage + 1); setMessages((current) => [...result.messages, ...current]); setMessagePage(messagePage + 1); }
    catch (caught) { if (!checkAuth(caught)) setError('Unable to load older messages.'); }
  }
  return <div className="grid items-start gap-5 xl:grid-cols-[260px_minmax(0,1fr)_340px]">
    <aside className="space-y-5">
      <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <button disabled={sending} onClick={newChat} className="w-full rounded-lg bg-cyan-300 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">New chat</button>
        <h2 className="mb-2 mt-5 text-sm font-semibold text-slate-300">Conversations</h2>
        {!sessions.length && <p className="text-sm text-slate-500">Your conversations will appear here.</p>}
        <nav aria-label="Conversations" className="max-h-80 space-y-1 overflow-auto">{sessions.map((item) => <button key={item.id} disabled={sending} onClick={() => void open(item.id)} className={`w-full rounded-lg px-3 py-2 text-left text-sm ${item.id === session?.id ? 'bg-cyan-950 text-cyan-200' : 'hover:bg-slate-800'}`}>{item.title}</button>)}</nav>
        {sessionTotal > 20 && <div className="mt-3 flex justify-between text-xs"><button disabled={sessionPage === 1 || sending} onClick={() => void refreshSessions(sessionPage - 1)}>Previous</button><span>Page {sessionPage}</span><button disabled={sessionPage * 20 >= sessionTotal || sending} onClick={() => void refreshSessions(sessionPage + 1)}>Next</button></div>}
      </section>
      {library}
    </aside>
    <section className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/50">
      <div className="space-y-3 border-b border-slate-800 p-4">
        <h2 className="text-xl font-semibold">{session?.title ?? 'Ask your documents'}</h2>
        {session && <div className="flex flex-wrap gap-2"><input aria-label="Conversation title" value={rename} onChange={(e) => setRename(e.target.value)} maxLength={120} disabled={sending} className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm" /><button disabled={sending || !rename.trim()} onClick={() => void chatApi.update(session.id, { title: rename }).then(() => open(session.id)).then(() => refreshSessions()).catch((caught) => { if (!checkAuth(caught)) setError('Unable to rename conversation.'); })} className="text-sm text-cyan-300">Rename</button>{!confirmDeleteChat && <button disabled={sending} onClick={() => setConfirmDeleteChat(true)} className="text-sm text-red-300">Delete</button>}</div>}
        {session && confirmDeleteChat && <div role="alertdialog" aria-label="Confirm conversation deletion" className="rounded-lg border border-red-900 bg-red-950/40 p-3 text-xs text-red-100"><p>Delete this conversation and its messages? Your documents will not be deleted.</p><div className="mt-2 flex gap-2"><button type="button" disabled={sending} onClick={() => void remove()} className="rounded bg-red-500 px-3 py-1 font-semibold text-slate-950">Confirm delete</button><button type="button" disabled={sending} onClick={() => setConfirmDeleteChat(false)} className="rounded border border-slate-600 px-3 py-1 text-slate-200">Cancel</button></div></div>}
        <label className="block text-sm text-slate-300">Document scope<select value={mode} disabled={sending} onChange={(e) => { setMode(e.target.value as 'all' | 'selected'); if (e.target.value === 'all') setSelected([]); }} className="ml-2 rounded border border-slate-700 bg-slate-950 p-2"><option value="all">All ready documents</option><option value="selected">Selected documents</option></select></label>
        {mode === 'selected' && <div className="max-h-40 space-y-2 overflow-auto">{documents.map((document) => <label key={document.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(document.id)} disabled={sending || (!selected.includes(document.id) && (document.status !== 'ready' || selected.length >= 20))} onChange={(e) => { setSelected((ids) => e.target.checked ? [...ids, document.id] : ids.filter((id) => id !== document.id)); setScopeNames((names) => ({ ...names, [document.id]: document.title })); }} />{document.title}{document.status !== 'ready' && <span className="text-xs text-slate-500">{document.status}</span>}</label>)}{selected.filter((id) => !documents.some((document) => document.id === id)).map((id) => <label key={id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked disabled={sending} onChange={() => setSelected((ids) => ids.filter((value) => value !== id))} />{scopeNames[id] ?? 'Selected document on another library page'}</label>)}{!documents.length && !selected.length && <p className="text-sm text-slate-400">Upload a PDF to select it.</p>}</div>}
        {session && <button disabled={sending} onClick={() => void applyScope()} className="text-xs text-cyan-300">Apply scope (previous context is hidden when scope changes)</button>}
        <p className="text-xs leading-5 text-slate-400">Questions and relevant private document excerpts are sent to Groq to generate answers. Embeddings stay local. Always verify important claims against sources.</p>
      </div>
      <div aria-live="polite" aria-busy={sending || loading} className="max-h-[60vh] min-h-72 space-y-4 overflow-y-auto p-4">
        {messageTotal > messages.length && <button onClick={() => void older()} className="text-sm text-cyan-300">Load older messages</button>}
        {loading ? <p className="text-slate-400">Loading conversation…</p> : messages.length ? messages.map((message) => <ChatMessage key={message.id} message={message} onCitation={(id) => void cite(message.id, id)} />) : <div className="py-14 text-center"><h3 className="text-lg font-medium">Answers you can verify</h3><p className="mt-3 text-sm text-slate-400">Upload a PDF and wait for Ready, then ask a question.<br />Open any citation to check the supporting page.</p></div>}
        {sending && <p role="status" className="text-sm text-cyan-200">Searching your documents, generating answer, and verifying citations…</p>}
      </div>
      <form onSubmit={(event) => { event.preventDefault(); void send(); }} className="space-y-3 border-t border-slate-800 p-4">
        {availability && <p className="text-sm text-amber-200">{availability}</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <label className="block text-sm text-slate-300" htmlFor="chat-question">Your question</label>
        <textarea id="chat-question" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} disabled={sending || loading} rows={3} placeholder="What do my documents say about…?" onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} className="w-full resize-y rounded-xl border border-slate-700 bg-slate-950 p-3 outline-none focus:border-cyan-300 disabled:opacity-60" />
        <div className="flex items-center justify-between"><span className="text-xs text-slate-500">{question.length}/2000 · Shift + Enter for a new line</span><button disabled={sending || loading || !question.trim()} className="rounded-lg bg-cyan-300 px-5 py-2 font-semibold text-slate-950 disabled:opacity-40">{sending ? 'Working…' : error ? 'Retry' : 'Send'}</button></div>
      </form>
    </section>
    <aside className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="mb-4 flex justify-between"><h2 className="font-semibold">Sources & preview</h2>{source && <button className="text-xs text-cyan-300" onClick={() => setSource(null)}>Close source</button>}</div>
      {sourceError && <p role="status" className="text-sm text-amber-200">{sourceError}</p>}
      {source ? <div className="space-y-4"><h3 className="font-medium">{source.citation.documentName}</h3><p className="text-xs text-slate-400">Page {source.citation.pageNumber} · Version {source.citation.versionNumber}</p><blockquote className="border-l-2 border-cyan-500 pl-3 text-sm leading-6">{source.citation.excerpt}</blockquote><a href={source.fileUrl} target="_blank" rel="noreferrer" className="inline-block text-sm text-cyan-300 underline">Open original PDF at page {source.citation.pageNumber}</a><iframe title={`Citation source: ${source.citation.documentName}, page ${source.citation.pageNumber}`} src={source.fileUrl} className="h-[500px] w-full rounded bg-white" /></div> : preview}
    </aside>
  </div>;
}
