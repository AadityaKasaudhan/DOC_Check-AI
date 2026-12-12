export interface SearchResult {
  chunkId: string;
  documentId: string;
  documentName: string;
  versionId: string;
  versionNumber: number;
  pageNumber: number;
  chunkType: 'text' | 'table';
  text: string;
  score: number;
}

export interface SearchResponse { query: string; results: SearchResult[] }
