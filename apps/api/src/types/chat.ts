export interface SourceDependency { documentId: string; versionId: string }
export interface Citation extends SourceDependency {
  citationId: string; chunkId: string; documentName: string; versionNumber: number;
  pageNumber: number; excerpt: string;
}
export interface Evidence extends SourceDependency {
  sourceId: string; chunkId: string; documentName: string; versionNumber: number;
  pageNumber: number; text: string; score: number; chunkType: 'text' | 'table';
}
export interface Usage { promptTokens: number; completionTokens: number; totalTokens: number }
export interface RagResult {
  content: string; answerStatus: 'answered' | 'insufficient_evidence' | 'conflicting_evidence' | 'failed';
  citations: Citation[]; sourceDependencies: SourceDependency[]; model: string | null;
  usage: Usage | null;
}
export interface HistoryItem {
  role: 'user' | 'assistant'; content: string; sourceDependencies: SourceDependency[];
}
