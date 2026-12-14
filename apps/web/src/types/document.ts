export type DocumentStatus = 'uploading' | 'pending' | 'processing' | 'extracted' | 'indexing' | 'ready' | 'failed' | 'deleting' | 'superseded';

export interface DocumentSummary {
  id: string;
  title: string;
  originalFileName: string;
  status: DocumentStatus;
  fileSize: number | null;
  pageCount: number | null;
  activeVersionId?: string | null;
  activeVersionNumber?: number | null;
  latestVersionNumber: number | null;
  latestVersionStatus?: DocumentStatus | null;
  warningCount: number;
  chunkCount: number;
  embeddedChunkCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetail {
  document: DocumentSummary;
  version: {
    id: string;
    versionNumber: number;
    status: DocumentStatus;
    pageCount: number | null;
    pagesProcessed: number;
    extractionMetadata: { warningCount: number; totalCharacters: number };
    errorCode: string | null;
    errorMessage: string | null;
    processingStartedAt: string | null;
    processingCompletedAt: string | null;
    chunkCount: number;
    embeddedChunkCount: number;
    indexingAttempts: number;
    indexingErrorCode: string | null;
    indexingErrorMessage: string | null;
  };
}

export interface ExtractedPage {
  pageNumber: number;
  text: string;
  characterCount: number;
  hasTables: boolean;
  tables: { tableIndex: number; headers: string[]; rows: string[][]; markdown: string }[];
  extractionWarnings: string[];
}
