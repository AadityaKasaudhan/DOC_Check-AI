'use client';

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { ChatMessage as Message } from '@/types/chat';

interface MarkdownNode { type: string; value?: string; url?: string; children?: MarkdownNode[] }
function citationLinks() {
  return (tree: MarkdownNode) => {
    function walk(node: MarkdownNode) {
      if (!node.children || node.type === 'link' || node.type === 'code') return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value) { walk(child); return [child]; }
        return child.value.split(/(\[S\d+\])/).filter(Boolean).map((part): MarkdownNode =>
          /^\[S\d+\]$/.test(part) ? { type: 'link', url: `#source-${part.slice(1, -1)}`,
            children: [{ type: 'text', value: part.slice(2, -1) }] } : { type: 'text', value: part });
      });
    }
    walk(tree);
  };
}

export function ChatMessage({ message, onCitation }: { message: Message; onCitation: (id: string) => void }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(message.content); setCopied(true); } catch { setCopied(false); }
  }
  return <article className={`rounded-xl border p-4 ${message.role === 'user' ? 'ml-6 border-slate-700 bg-slate-800' : 'mr-2 border-slate-800 bg-slate-900'}`}>
    <div className="mb-2 flex items-center justify-between text-xs text-slate-400"><span>{message.role === 'user' ? 'You' : 'DocLens AI'}</span><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
    {message.answerStatus === 'conflicting_evidence' && <p className="mb-2 text-sm font-semibold text-amber-300">Conflicting sources</p>}
    {message.answerStatus === 'insufficient_evidence' && <p className="mb-2 text-sm font-semibold text-amber-300">Insufficient evidence</p>}
    <div className="space-y-3 break-words text-sm leading-7 text-slate-100">
      {message.role === 'user' ? <p className="whitespace-pre-wrap">{message.content}</p> : <ReactMarkdown skipHtml remarkPlugins={[citationLinks]} components={{
        a: ({ href, children }) => {
          const id = href?.match(/^#source-(S\d+)$/)?.[1];
          return id && message.citations.some((citation) => citation.citationId === id) ?
            <button type="button" onClick={() => onCitation(id)} aria-label={`Open citation ${id.slice(1)}`} className="mx-1 inline-flex min-h-7 min-w-7 items-center justify-center rounded bg-cyan-950 px-1.5 font-semibold text-cyan-200 hover:bg-cyan-800">{children}</button> : <span>{children}</span>;
        },
        img: () => null,
        ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
        ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
        code: ({ children }) => <code className="rounded bg-slate-800 px-1">{children}</code>,
      }}>{message.content}</ReactMarkdown>}
    </div>
    {message.role === 'assistant' && message.answerStatus !== 'invalidated' && <button onClick={() => void copy()} className="mt-3 text-xs text-slate-400 hover:text-cyan-200">{copied ? 'Copied' : 'Copy answer'}</button>}
    {message.status === 'failed' && <p className="mt-2 text-xs text-amber-300">This request did not complete. You can retry the question.</p>}
  </article>;
}
