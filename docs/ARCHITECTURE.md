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

## Phase 05: grounded conversations (implemented)

```text
Retrieved owner-scoped passages → Qwen via Groq → answer with page-level citations
```

### Data and consistency

`chat_sessions` stores immutable owner, title, all/selected scope, selected IDs, scope revision, last activity and a bounded generation lease with a unique generation ID. Its owner/activity index supports paginated lists. `chat_messages` stores owner/session/request IDs, user or assistant role, bounded content/status, answer status, citations, all source-version dependencies, model and provider-reported usage. It has an owner/session/time index, a unique owner/session/request/role index for deduplication, and a dependency index for Phase 06 invalidation. No hidden reasoning, credentials, raw embeddings or full constructed prompts are stored.

Session acquisition, final publication and conversation deletion use MongoDB transactions. Each final publication writes the session and fences all contributing document/version records in the same transaction as message persistence. These real writes conflict with concurrent document/version changes, including active-version or ready-state changes. A generation ID prevents a superseded attempt from publishing under a newer lease. Scope revision changes make prior history ineligible. Every history read revalidates all source dependencies, hiding stale content and citations. Deletion cannot recreate messages from an in-flight completion or error handler.

These are not universal lifecycle guarantees: a source can change after the final committed/read check but before response bytes reach the browser. Phase 06 must coordinate document deletion/replacement and durable chat invalidation; already delivered client content cannot be remotely erased. Do not bypass lifecycle writes using external scripts in production. MongoDB standalone servers do not support these chat transactions.

### RAG sequence

```mermaid
sequenceDiagram
  participant UI as Chat workspace
  participant API as Chat API
  participant DB as MongoDB
  participant RAG as Existing retrieval + RAG
  participant Groq
  UI->>API: Question + stable request ID + cookie
  API->>DB: Owner/scope checks; atomic generation lease
  API->>DB: Load bounded, source-valid history
  API->>RAG: Resolve follow-up and retrieve current evidence
  RAG->>DB: Existing owner/active-version Atlas query and revalidation
  RAG->>RAG: Deduplicate, rank, keep whole passages within budget
  alt No usable evidence
    RAG-->>API: Insufficient evidence; no Groq call
  else Evidence available
    RAG->>DB: Revalidate source dependencies and session
    RAG->>Groq: Trusted system prompt + untrusted JSON evidence
    Groq-->>RAG: Structured answer, quotes, source IDs, operands
    RAG->>RAG: Zod, markers, exact normalized quotes, arithmetic
    RAG->>Groq: Separate semantic evidence check
    Groq-->>RAG: Supported boolean only
    RAG->>DB: Revalidate ownership and lifecycle again
    RAG-->>API: Validated response or safe fallback
  end
  API->>DB: Transaction: session/version fences + message persistence
  API-->>UI: Validated answer and authoritative citations
  UI->>API: Open citation
  API->>DB: Revalidate session, source dependencies and chunk
  API-->>UI: Excerpt + version-pinned authenticated PDF link
```

### Prompt, relevance and privacy boundaries

The version-controlled system prompt is separate from serialized user questions, history, document names and evidence records. The LLM has no database, filesystem, internet or execution tools. The server assigns `S1...Sn` IDs and maintains authoritative metadata. Citation text uses NFKC Unicode normalization and collapsed whitespace for substring verification; identifiers and exact quotes are necessary but not sufficient for semantic correctness. Each factual paragraph needs a citation, and an additional bounded model pass checks claim support and conflicts. One corrective generation retry is allowed; raw malformed output is never returned. Arithmetic supports sum, difference and percentage change from quoted numeric operands, computed in the backend; semantic verification checks units and row completeness.

Relevance uses existing vector scores, a small lexical-overlap ranking adjustment, duplicate suppression and whole-passage context selection. There is no invented universal score threshold. The generation model must assess sufficiency rather than answer from irrelevant top-K hits. Unsupported questions produce a canonical abstention. The separate verifier is still an LLM and can share failure modes with the generator; tests and the small synthetic evaluation do not prove perfect hallucination or injection prevention.

Follow-ups use bounded prior user questions to resolve references, subject to the existing MiniLM query token limit, and perform fresh retrieval. Compatible conversation messages are untrusted reference context, never factual evidence. All dependencies from context and supplied sources are tracked, including uncited versions. Scope changes hide earlier messages to prevent scope leakage. Ambiguous or unsupported follow-ups should abstain.

Local MiniLM creates embeddings. **Selected private excerpts, the question and bounded context are sent to Groq for inference.** The API key stays server-side. The selected model is explicit, account-validated and never silently replaced. Context uses a conservative byte-based upper bound plus schema/system/output overhead. Availability is reported separately from database readiness. Provider calls have bounded timeouts, retries and per-process concurrency; 429 retry delays longer than two seconds are returned to the caller rather than held indefinitely. Chat request limits are owner-based and per-process.

## Phase 07: reliability, extraction and UX hardening (implemented)

- **PDF & Table Extraction:** `table-extraction.service.ts` merges word-spaced prose fragments (`< 10pt` gap), aligns cells via horizontal column bands with midpoint boundaries (supporting right-aligned numbers and empty cells without column shifting), supports two-row numeric tables and text-only tables, and reorders two-column prose pages when no tables span the gutter. Multi-page table header carry-forward remains intentionally unimplemented to preserve strict page-level quotation provenance.
- **Conversational Retrieval:** `evidence.service.ts` resolves demonstratives, continuation prefixes, and short elliptical follow-ups against the latest compatible user turn while excluding invalidated turns and bounding query length to 254 tokens.
- **Reverse Proxy & Error Handling:** `TRUST_PROXY_HOPS` (default `0`, configurable `0–5`) prevents arbitrary `X-Forwarded-For` spoofing while supporting reverse proxies. `sendQuestion` wraps failure-cleanup transactions in `try/catch` so original `ApiError` responses are never masked.
- **Frontend Session & Storage Recovery:** `DashboardPage`, `DocumentPreview`, and `ChatWorkspace` redirect consistently to `/login` on HTTP 401, clear stale `localStorage` session IDs on initial 404 restore, and use inline dark-Tailwind confirmation dialogs.

## Phase 06B: atomic document replacement & version management (implemented)

`POST /api/documents/:documentId/versions` uploads a new PDF version under the same logical `documentId` (`versionNumber = latestVersionNumber + 1`), enforcing ownership, Origin checks, duplicate-hash checks, storage quotas, and single-in-flight replacement (`409 REPLACEMENT_IN_PROGRESS` if another version is processing).

- **Active vs. Latest Semantics:** While the replacement version (`latestVersionId`) is `uploading → pending → processing → extracted → indexing`, `Document.activeVersionId` and `Document.status: 'ready'` remain on the previous version so existing retrieval and citations continue working uninterrupted. If the replacement fails before activation, the previous active version is preserved and retry remains available.
- **Atomic Activation & Fencing:** Once indexing and Atlas visibility pass, a MongoDB transaction atomically verifies the document is not `deleting`, verifies the worker's `indexingLease`, swaps `activeVersionId` to the new version, increments `chatReadFence`, transitions the prior active version to `status: 'superseded'`, redacts assistant `ChatMessage`s referencing the superseded `versionId`, and marks dependent user turns `invalidated` while preserving `ChatSession.selectedDocumentIds`.
- **Superseded Retention Policy & Recovery:** Minimal `DocumentVersion` metadata (`status: 'superseded'`) is retained for auditability and excluded from storage quotas, while superseded `DocumentChunk`s, `DocumentPage`s, and GridFS binaries are purged asynchronously via `cleanupSupersededVersion()` and recovered by `recoverInterruptedDeletions()` if interrupted. Atlas Vector Search eventual consistency is mitigated by `retrieval.service.ts` post-read revalidation against `activeVersionId`. Complete document deletion removes every version (including `superseded` metadata).

## Phase 06A: complete document deletion (implemented)

`DELETE /api/documents/:documentId` enforces owner-only access (404 for foreign/missing IDs) and Origin checks, then executes a two-phase recoverable deletion:

1. **Atomic fence & chat invalidation (MongoDB transaction):** Transitions `Document` and all `DocumentVersion`s to `status: 'deleting'`, clears `activeVersionId` and `indexingLease`, increments `chatReadFence`, pulls the document from `ChatSession.selectedDocumentIds` (incrementing `scopeRevision` without broadening `scopeMode: 'selected'` into `'all'`), redacts stored assistant answers/citations/dependencies in `ChatMessage`, and marks dependent user turns `invalidated`.
2. **Physical storage purge & recovery:** Deletes all GridFS files and binary chunks across all versions, `DocumentChunk`, `DocumentPage`, `DocumentVersion`, and finally the `Document` record. If GridFS cleanup fails, the document remains in `status: 'deleting'` (404 on all endpoints, excluded from retrieval and workers), returns 500 `DELETION_INCOMPLETE`, and is automatically resumed by `recoverInterruptedDeletions()` or a retried `DELETE`.

**Limitations:** Atlas Vector Search index updates are eventually consistent; `retrieval.service.ts` post-read revalidation rejects any stale vector candidates. Third-party LLM provider logs/caches (Groq) or database backups outside the application's control cannot be retroactively erased.
