export interface ChatSession {
  id: string; title: string; scopeMode: 'all' | 'selected'; selectedDocumentIds: string[];
  lastMessageAt: string; createdAt: string; updatedAt: string;
}
export interface Citation {
  citationId: string; chunkId: string; documentId: string; versionId: string;
  documentName: string; versionNumber: number; pageNumber: number; excerpt: string;
}
export interface ChatMessage {
  id: string; requestId: string; role: 'user' | 'assistant'; content: string;
  status: 'pending' | 'complete' | 'failed';
  answerStatus: 'answered' | 'insufficient_evidence' | 'conflicting_evidence' | 'failed' | 'invalidated' | null;
  citations: Citation[]; model: string | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  createdAt: string;
}
