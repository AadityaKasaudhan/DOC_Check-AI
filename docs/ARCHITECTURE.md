# DocLens AI architecture

## Implemented in Phase 02

```text
Browser → Next.js App Router (landing, register, login, dashboard)
        → same-origin /api rewrite → Express API
                                  ├─ JWT cookie authentication
                                  ├─ /api/health and /api/ready
                                  └─ Mongoose connection → MongoDB users collection
```

The Express app is configured independently of its local listener. Normal startup validates required configuration and connects once to MongoDB before accepting HTTP traffic. SIGINT/SIGTERM close the listener and disconnect Mongoose. `/api/health` remains independent of database state; `/api/ready` returns 503 when Mongoose is disconnected. Tests use an ephemeral MongoDB instance and never the development URI.

### User model and ownership

The `User` model stores trimmed `name`, lowercase normalized `email`, bcrypt `passwordHash`, and automatic `createdAt`/`updatedAt`. A unique database index on `email` prevents duplicates. The hash is excluded from ordinary queries and JSON serialization, and an explicit public-user mapping controls API output. Verified JWT `sub` values must be valid ObjectIds for existing users; middleware sets `request.auth.userId`. Future owner-scoped operations must derive ownership exclusively from that server-verified identity.

### Authentication and security

Registration and login set an HS256 JWT in the `doclens_session` HTTP-only, SameSite=Lax cookie. Production cookies are Secure. The frontend never stores tokens in localStorage. Browser calls use a same-origin Next rewrite; the backend allows only `FRONTEND_URL` in credentialed CORS and rejects state-changing auth requests unless `Origin` matches it. This Origin requirement plus SameSite is the Phase 02 CSRF defense; future cross-site cookie deployment would require a revised CSRF design. Zod validates auth input, JSON requests are limited to 32 KB, Helmet sets security headers, and auth endpoints have a 20-attempt/15-minute in-memory limiter. A general 300-request/15-minute limiter covers `/api`.

Logout clears the cookie but cannot revoke a copied JWT before its expiry. In-memory rate limits are per instance and need a shared or edge replacement for multi-instance production. The dashboard renders no private profile until `/api/auth/me` succeeds; the backend independently enforces authentication.

## Implemented in Phase 03

```text
Authenticated browser → multipart upload → temporary generated file
    → signature + SHA-256 + owner quota/duplicate checks
    → documents + document_versions reservation → GridFS original
    → pending job → atomic MongoDB claim → bounded PDF.js worker
    → page-by-page document_pages → extracted (AI indexing still pending)
```

### Collections and indexes

- `documents`: logical owner (`userId`), title, sanitized filename, nullable `activeVersionId`/`latestVersionId`, status, timestamps. Index: `{userId, createdAt}`. `activeVersionId` remains null in Phase 03.
- `document_versions`: immutable upload metadata, owner, logical document ID, version number, MIME type, file size, SHA-256 hash, GridFS file ID, page/progress counts, status, warnings summary, sanitized error code/message, and processing timestamps. Indexes: `{userId, documentId}`, unique `{documentId, versionNumber}`, partial unique `{userId, fileHash}` for nonfailed versions, and `{status, processingStartedAt}` for recovery. The partial unique index atomically prevents concurrent same-owner duplicates while permitting re-upload after failure.
- `document_pages`: one record per original page number, text, character count, structured tables, extraction warnings, and owner/document/version IDs. Indexes: unique `{versionId, pageNumber}` and `{userId, documentId, versionId}`. Text is capped at 200,000 characters/page; table data is bounded and stored separately per page.
- `documents.files` and `documents.chunks`: original PDF bytes in GridFS. GridFS metadata records the owner, logical document, and version. Download streams open only after owner checks against all three records and the GridFS metadata.

### Processing state and recovery

`uploading → pending → processing → extracted` is the successful Phase 03 path. `uploading`, `pending`, or `processing` can fail. `indexing → ready` is reserved for Phase 04 after verified embedding/index creation. Pending jobs are persisted and atomically claimed with `findOneAndUpdate`, so a restart can resume unclaimed work. Workers have a configurable concurrency cap, memory limit, and timeout. A periodic recovery pass marks stale processing/uploading jobs failed, removes partial pages and GridFS files/chunks, and leaves sanitized failure metadata. Generated temporary upload files older than 15 minutes are removed at startup. Failed extraction deletes the original file; it is not downloadable after failure.

PDF.js parses from bounded local bytes in a worker thread. It processes pages individually, preserves page numbers, groups text by visual coordinates, and uses repeated horizontal alignments to reconstruct simple text-based tables. It retains raw page text and adds warnings when table structure is uncertain. An image-only PDF fails with the explicit OCR limitation; a mixed text/image PDF retains extractable pages and warns on sparse pages. Password-protected, corrupted, over-limit, and overly complex PDFs fail without becoming retrieval-eligible. No embedded actions or external content are executed or fetched; standard font data is loaded locally.

### API and frontend

`POST /api/documents` accepts one PDF `file` and optional `title`. The authenticated GET routes list owned documents, return details and processing status, stream the original for preview/download, and return one extracted page. Invalid or foreign IDs return 404. All ownership filters derive from the verified cookie identity, never request fields. Browser content is rendered as text/table cells, not raw HTML. The dashboard shows real upload progress, allows upload cancellation, polls only while work is pending, and labels extracted documents as **not yet indexed**.

Defaults: 20 MB/file, 500 pages, 50 documents/user, 1,000 MB/user, two extraction workers, and a 120-second processing timeout. Limits are configurable via the backend environment. General and upload rate limits are in-memory and per instance. Counting per-user quotas is not an atomic cross-instance reservation, so production scale-out requires stronger distributed quota accounting. Complex tables, merged cells, scanned documents, and reliable multi-column reading order are not universally supported. There is no public delete or replacement API yet.

## Implemented in Phase 04

The existing document processor also claims extracted versions atomically for indexing (one concurrent indexing job by default). It verifies the owner/latest-version relationship, loads persisted pages in order, and creates deterministic page-scoped text and table chunks. The actual MiniLM tokenizer counts special tokens; text chunks cap at 200 tokens with a target 40-token overlap. Structured tables repeat column names with values and retain original extracted rows for inspection. Uncertain table structure is not invented.

`document_chunks` stores one chunk per record with owner/document/version IDs, original page number, order, type, source text, embedding input, content hash, token count, model/revision metadata, and a validated 384-number vector. Unique `{versionId, chunkIndex}` and lookup indexes support idempotent version-scoped work. Atlas needs a separate **Vector Search** index on `embedding` (cosine) with owner, document, version, model, and revision prefilters. See the [index definition](mongodb/vector-search-index.json) and [setup guide](mongodb/README.md). Normal API startup never creates or rebuilds the index.

The pinned model revision is `751bff37182d3f1213fa05d7196b954e230abad9`. A shared CPU embedding worker initializes one pipeline and serializes bounded batches; query embeddings use the same settings. The ignored model cache defaults to `apps/api/.cache/models`. The processor checks chunk count, model metadata, index queryability, and version-filtered vector visibility before marking a version `ready` and activating it. Atlas indexing is asynchronous, so this bounded visibility check is not strict immediate consistency. Indexing failures clean partial chunks but preserve the PDF/pages for up to three attempts. A lease guards publication and batch writes; stale claims are recovered.

### Retrieval trust boundary

```mermaid
sequenceDiagram
  participant Browser
  participant API
  participant Mongo as MongoDB
  participant MiniLM as Local MiniLM worker
  participant Atlas as Atlas Vector Search
  Browser->>API: POST /api/retrieval/search (cookie, query, optional IDs)
  API->>Mongo: Resolve owned documents and ready active versions
  API->>MiniLM: Embed query with pinned model/revision
  API->>Atlas: $vectorSearch with owner, version and model prefilters
  Atlas-->>API: Candidate chunks and scores
  API->>Mongo: Revalidate ownership, active IDs and ready status
  API-->>Browser: Source text, document, original page, ranking score
```

Omitted or empty `documentIds` means all eligible owned active versions. A foreign/unavailable selected document returns 404; no eligible versions returns an empty result without a global vector query. MongoDB is re-read after the vector query to reject stale hits. Raw vectors never leave the API, and retrieved text is rendered as text rather than HTML. Scores are ranking diagnostics, not factual confidence.

### Operational limits

The 2026-12-12 live verification used the configured Atlas deployment: the Vector Search index was queryable, four synthetic two-page PDFs completed extraction/indexing, six answerable retrieval queries achieved Recall@8 of 6/6 and MRR of 0.9167, and the dashboard search flow returned a page-2 source. The small synthetic dataset is not a general retrieval-quality guarantee; unsupported questions still return ranked passages without a calibrated abstention threshold. In-memory MongoDB cannot execute `$vectorSearch`; automated checks cover real local embeddings, token-aware chunking, security gates, failure/retry, and vector-stage construction. The persistent processor still needs a non-serverless deployment adapter. Extraction remains best-effort; no OCR or Groq integration exists.

## Planned after Phase 04

```text
Retrieved owner-scoped passages → Qwen via Groq → answer with page-level citations
```

Conversation models, answer generation, document replacement/deletion, OCR, and Vercel production deployment are future work.
