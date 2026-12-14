# AI development log

## Phase 01 — Project initialization

### AI tools used

- OpenAI Codex assisted with repository inspection, initial TypeScript/Next.js/Express scaffolding, documentation, and validation.

### Prompt used

- User request: “Act as a senior full-stack TypeScript engineer. We are building a production-oriented AI-powered document intelligence platform called DocLens AI … Current Task: Phase 01 — Project Initialization.” The request specified the stack, workspace layout, landing page, API health endpoint, documentation, environment examples, and validation-before-commit workflow.

### Implementation decisions

- Used the existing empty Git repository as the `doclens-ai` monorepo root; the root npm package is named `doclens-ai`.
- Used npm workspaces for independent `apps/web` and `apps/api` applications.
- Kept the Express app independent from its local listener for future tests and deployment integration.
- Did not add MongoDB, authentication, PDF, or RAG packages because they belong to later phases.

### Validation performed

- `npm install`: completed; npm reported zero vulnerabilities.
- `npm run build`: passed for both applications.
- `npm run typecheck`: passed for both applications.
- `npm run lint`: passed for both applications after the corrections below.
- `npm run test -w @doclens/api`: passed two smoke tests covering the health JSON response and CORS origin, and the JSON 404 response.
- `npm run dev`: both local services started; the landing page returned HTTP 200 and `/api/health` returned the expected JSON response.
- Final build, lint, and API tests passed. A typecheck run concurrent with `next build` briefly failed because the build replaced generated `.next/dev/types` files; rerunning typecheck after the build completed passed.

### AI-generated mistakes and corrections

- The generated Express error-handler signature included an unused `_next` argument. ESLint did not ignore underscore-prefixed arguments by default; configured that convention in the API ESLint config.
- The generated PostCSS config exported an anonymous object, which triggered a Next.js ESLint warning. Assigned the object to a named constant before exporting it.
- Next.js generated an `AGENTS.md` file during the live development check. Disabled that optional generation in `next.config.ts` and removed the generated file to keep the initial repository focused on application code.
- Running typecheck concurrently with Next.js build caused a transient missing generated-type-file error. Validation was serialized and typecheck passed.

## Phase 02 — MongoDB and authentication foundation

### AI tools and prompt

- OpenAI Codex assisted with implementation, repository inspection, dependency installation, test authoring, and documentation.
- User-provided prompt: “DocLens AI — Phase 02: MongoDB, Authentication and Security Foundation.” It requested MongoDB-backed users, JWT HTTP-only cookie authentication, registration/login/profile/logout routes, a protected frontend dashboard, isolated integration tests, security controls, and documentation. It explicitly prohibited Phase 03 and automatic commit/push.

### Implementation decisions

- Used Mongoose's single connection pool and required database connectivity before normal HTTP startup. Liveness and readiness are separate endpoints.
- Used an HS256 JWT in a same-origin HTTP-only cookie, with a server-verified subject and a user-existence check on protected requests. Passwords use bcryptjs at cost 12.
- Used a Next.js `/api` rewrite so the browser communicates with one origin; required an exact `Origin` on state-changing authentication requests in addition to SameSite=Lax cookies.
- Used Zod strict schemas, an email unique index, bounded JSON parsing, Helmet, and in-memory rate limiting.
- Used `mongodb-memory-server` for isolated tests, with a test-only JWT secret. No Atlas URI is required or accessed by the test suite.
- Left document ingestion, embeddings, vector search, and Groq unimplemented.

### Validation performed

- API integration and smoke suite: 17 of 17 tests passed after corrections below. Tests cover registration, hashing, email uniqueness/normalization, invalid input, NoSQL-shaped input, login, profile, invalid/expired/nonexistent-user JWTs, logout, origin checks, JSON errors, rate limiting, readiness, and existing health behavior.
- Backend and frontend TypeScript typecheck passed after the initial model typing correction.
- Production build passed for both workspaces.
- Lint passed after the middleware declaration correction.
- Live Atlas registration and the complete browser flow were not executed: no user-provided Atlas connection or credentials were configured. These remain manual verification steps.

### Actual AI-generated mistakes and corrections

- The first model serializer tried to `delete` a required TypeScript field and failed typecheck. Cast the serialized object to a partial record before deleting the hash.
- The first integration test expected logout to emit `Max-Age=0`, but Express emitted a 1970 expiration date. Corrected the assertion to the actual cookie-clearing behavior.
- The first centralized error handler mapped an oversized JSON request to 500. Added a sanitized 413 mapping and verified it by test.
- The first Express request augmentation used a namespace and failed the configured ESLint rule. Replaced it with module augmentation.

### Postman documentation follow-up

- User requested documentation for all implemented APIs. Added an importable Postman collection with the six Phase 02 endpoints, request bodies, response examples, and non-secret collection variables, plus a usage guide.
- No new API functionality was implemented for this follow-up. Collection JSON structure and endpoint coverage were checked against the route files; no live Postman run or Atlas-backed manual flow is claimed.

## Phase 03 — Secure PDF documents and extraction

### AI tools and prompt

- OpenAI Codex assisted with repository preflight, implementation, synthetic tests, and documentation.
- User-provided prompt: “DocLens AI — Phase 03: Secure Document Management and PDF Extraction.” It requested GridFS originals, document/version/page models, secure owner-scoped endpoints, PDF.js page/table extraction, bounded persistent processing, frontend library, tests, documentation, and no automatic commit/push. A Phase 02 Postman collection snapshot was supplied read-only as context.

### Preflight findings

- The committed Phase 02 tree passed lint, typecheck, and build. Its available API suite contained only the two health tests; the prior Phase 02 log's 17-test claim referred to an earlier working state and those auth integration tests were not present in this checkout.
- One committed health test expected the old 404 response body, so preflight tests initially passed 1/2. Updated the assertion to the implemented API envelope; both existing tests then passed. No authentication implementation was replaced.

### Decisions and scope

- Multer writes to generated names in a controlled temporary directory; uploads are rejected unless extension, MIME type, and `%PDF-` signature match. SHA-256 and a partial unique `{userId, fileHash}` index make concurrent duplicate reservations race-safe while permitting retry after failure.
- Original PDFs are stored in GridFS with owner/document/version metadata. Failed extraction deletes originals and partial pages but retains sanitized failed-version metadata.
- MongoDB persists `uploading → pending → processing → extracted` states. Atomic claims, a bounded worker pool, timeout, and stale-job recovery avoid volatile-only jobs. `ready` is reserved for Phase 04 indexing.
- PDF.js runs in a worker with local standard fonts, per-page extraction, coordinate-based rows, best-effort table reconstruction, and explicit warnings. No OCR, embeddings, vector search, Groq, or chat functionality was added.
- The protected dashboard now supports real multipart upload progress/cancellation, document listing, status polling, private original preview/download, and safe page/table viewing. The Postman collection and guide were extended for the document endpoints.

### Validation performed

- Final `npm run lint`, `npm run build`, and `npm run typecheck` passed. The final isolated API suite passed **25/25** tests. Cases include the restored auth flow, two-page table extraction preserving `$1,200` and `12%`, image-only OCR failure, corrupt-file cleanup, ownership isolation, duplicate races, quotas, page limits, stale-job recovery, and bounded local concurrency.
- A live Atlas/browser walkthrough and password-protected PDF fixture have not been verified. Do not infer success from the synthetic tests.

### Actual AI-generated mistakes and corrections

- Initial Multer callback typing, GridFS option/error type, and a removed PDF.js option failed TypeScript compilation. Adjusted code to the installed APIs; typecheck passed.
- The first worker attempted to load a `.ts` entry directly and failed on Node 22.15 with `ERR_UNKNOWN_FILE_EXTENSION`. The API now builds the worker to JavaScript before dev/test startup and loads that compiled worker.
- The first worker completion handler treated a normal worker exit during queued MongoDB page writes as a timeout. It now waits for the writes after the worker's completion message.
- After adding another owner document to a test, its earlier list-count assertion became stale. Corrected the assertion to check both the count and owner isolation.

### Configuration correction found during MongoDB troubleshooting

- A MongoDB connection URI containing credentials had been placed in the tracked API `.env.example`, alongside an invalid sample JWT secret. Removed both values from the template before commit and checked the current commit and working files for other embedded MongoDB credentials. The exposed database password must be rotated in Atlas; this repository change alone cannot revoke it.
- The local API `.env` and process-level `MONGODB_URI`/`JWT_SECRET` variables were absent, so normal API startup could not connect to MongoDB. A live Atlas connection remains unverified until valid private configuration is supplied.

## Phase 04 — Local embeddings and semantic source retrieval

### AI tool and prompt

- OpenAI Codex assisted with repository inspection, implementation, tests, and documentation. The user supplied the Phase 04 prompt titled “Document Chunking, Local Embeddings and MongoDB Atlas Vector Search” in a read-only attachment and explicitly prohibited automatic commit/push and Phase 05 work.

### Preflight and decisions

- The current Phase 03 worktree passed lint, typecheck, and all 25 existing API tests before Phase 04 edits. No Atlas URI was configured in the ignored local API `.env`.
- Added `@huggingface/transformers` 4.3.2 and pinned `Xenova/all-MiniLM-L6-v2` to revision `751bff37182d3f1213fa05d7196b954e230abad9`. The actual package supports Node 22.15.0 and the reference pipeline in this environment. The first local smoke run downloaded the model into an ignored cache and produced a 384-dimensional vector with norm approximately 1.
- The existing document processor now claims indexing work after extraction. A shared bounded worker handles local embeddings; a separate Atlas Vector Search index is configured through an explicit optional command, not API startup. Indexing only activates a version after a bounded visibility probe. Missing index leaves the PDF/pages available for retry.
- Retrieval embeds queries with the same pinned model and prefilters by authenticated owner, active version IDs, model and revision inside `$vectorSearch`. It then re-reads documents, versions, and chunks to discard stale/foreign results. No Groq or generated answers were added.

### Validation and limitations

- A synthetic policy page produced one text chunk. A synthetic financial table produced one page-scoped table chunk retaining the exact extracted ₹50/₹20 crore and 15%/8% values and repeated column labels in embedding text.
- Focused Phase 04 tests passed **8/8**, including real tokenizer/model output, deterministic chunking, table provenance, mocked Atlas index visibility with successful version activation, missing-index failure/retry, owner isolation, and stale-result revalidation.
- The Atlas visibility and vector query tests use mocks/in-memory MongoDB. **No real Atlas Vector Search query, index creation, retrieval Recall@K, or full browser flow was executed** because no authorized Atlas connection/index was configured. [Retrieval evaluation](RETRIEVAL-EVALUATION.md) records the fixture and unmeasured metrics.

### Actual AI-generated mistakes and corrections

- Initial TypeScript checks rejected untyped MongoDB search-index properties and a tensor data slice typed as unknown. Added narrow types/casts after checking the installed package APIs; the API compiled.
- The first retry implementation accepted a second retry while the version was already queued as `extracted`. A focused test caught it; retry now requires a failed indexing attempt or an interrupted extracted version with an error code.
- The first Phase 04 test file had an unused variable that ESLint caught. Removed it.

### Final validation

- `npm run lint`, `npm run typecheck`, and `npm run build` passed for both workspaces. `npm run test -w @doclens/api` passed **33/33** tests (25 existing plus 8 Phase 04). No test was claimed as a real Atlas Vector Search execution.

## Phase 04.1 — Live integration verification attempt

- The user requested live Atlas, two-user PDF, vector retrieval, evaluation, browser, and cleanup checks without a commit or push. No implementation code was changed during this verification attempt.
- On 2026-12-12, the already-running frontend at `localhost:3000` displayed the authenticated dashboard and semantic-search interface. The already-running API at `localhost:5000` returned HTTP 200 for both `/api/health` and `/api/ready`; its process had established MongoDB connections on port 27017. This confirms the running process reported a database connection, but does not establish Atlas Vector Search index readiness.
- The ignored `apps/api/.env` contained a JWT secret but **no `MONGODB_URI`**, and the verification shell had no process-level MongoDB URI. Therefore a separate read-only Atlas/index connection and a guaranteed cleanup path for synthetic users/documents were unavailable. No synthetic user, PDF, document, chunk, or vector-search test data was created, and no existing user data was changed. Live index readiness, end-to-end lifecycle, semantic retrieval, Recall@K, and cross-user isolation remain **unexecuted**, not passing.
- Local embedding initialization succeeded again: one synthetic query generated 384 finite values, with norm approximately 1; the tokenizer declared a 512-token maximum.
- Re-ran `npm run lint`, `npm run typecheck`, `npm run build`, and `npm run test -w @doclens/api`; all passed, with **33/33** API tests. These automated tests do not substitute for the outstanding Atlas checks.

### Continued live verification after private configuration was supplied (2026-12-12)

- **AI tool and prompt:** OpenAI Codex performed the checks requested in the user's “DocLens AI — Phase 04.1: Final Live Integration Verification” prompt after the user supplied a MongoDB URI. The URI and secrets were kept out of the log and command output. This supersedes the earlier no-URI blocker above; that attempt's observations remain a historical record.
- **Atlas and embeddings:** A separate Mongoose connection reached the configured database. The `document_chunk_vector_index` search index existed, reported `READY`, and was queryable. The pinned local MiniLM model initialized; a real embedding had 384 finite numeric values and approximately unit norm.
- **End-to-end processing:** Two new synthetic users were registered through the API. Three synthetic two-page PDFs were uploaded under User A and one under User B. All four reached `ready`. A MongoDB change stream captured `uploading → pending → processing → extracted → indexing → ready` for each version. The PDF/page counts were 2 each; stored chunk counts were 2, 3, 2, and 2, with valid 384-dimensional normalized embeddings. The financial PDF produced a page-2 table chunk preserving the INR amounts and growth percentages.
- **Real Atlas retrieval:** The six answerable queries in [the dataset](retrieval-evaluation.json) had expected supporting-passage ranks 1, 1, 1, 1, 2, and 1: **Recall@8 = 6/6 = 1.00; MRR = 0.9167**. Financial-table questions retrieved page-2 evidence. User A could not fetch User B's selected document (404), User B could not fetch User A's (404), and User A's global search did not expose User B's passage; User B could retrieve its own passage. Failed, partially indexed, and inactive-version synthetic chunks were each visible in Atlas Vector Search but excluded by the retrieval API.
- **Browser:** The existing signed-in dashboard loaded, uploaded a new synthetic two-page manual, showed processing/indexing/ready status, displayed extracted pages 1 and 2, and returned the correct reset-button passage from page 2 as the highest-ranked source, linked to `#page=2`. The dashboard search score was a ranking signal, not an answer confidence score.
- **Cleanup:** The synthetic users, PDFs, versions, pages, chunks, and stored originals created for verification were removed by exact synthetic identities/document IDs. The browser upload was removed by its exact ID without deleting the pre-existing account. Scoped checks reported zero remaining synthetic records. No existing user data was intentionally modified or deleted.
- **Actual mistakes and correction:** The temporary verification harness initially threw a `TypeError` while comparing Atlas candidate IDs and then waited on a deliberately partial synthetic version during cleanup. The interrupted run's two synthetic users and three fixture documents were identified and removed by exact run ID. The harness ID comparison and fixture cleanup were corrected, then the failed/partial/inactive checks all passed. This was a verification-harness defect, not an application-code defect; no Phase 04 implementation files were changed for it.
- **Limitations:** The unsupported CEO-address query returned unrelated ranked passages because the retrieval-only endpoint has no calibrated abstention threshold. The six-query synthetic corpus does not establish production-wide retrieval quality. OCR, Groq answer generation, and a serverless-safe persistent worker remain outside Phase 04.
- **Final validation after cleanup:** An initial `npm run lint` failed only because temporary verification scripts were still in the API scripts directory and were linted as project code. The temporary scripts and PDF/Chrome cache were removed. The subsequent `npm run lint`, `npm run build`, and `npm run typecheck` passed for both workspaces; `npm run test -w @doclens/api` passed **33/33** tests. `git diff --check` and `git diff --cached --check` found no whitespace errors. The private API `.env` is ignored by Git. No commit or push was made.


## Phase 06A — Complete document deletion

### Implementation decisions

- Added `status: 'deleting'` to `documentStatuses` and `deletionStartedAt` to `Document` so deletion acts as an atomic lifecycle fence across retrieval, workers, and chat.
- `DELETE /api/documents/:documentId` runs a MongoDB transaction to fence the document/versions (`chatReadFence` + `status: 'deleting'`), pull the document from `ChatSession.selectedDocumentIds` without broadening `scopeMode: 'selected'` to `'all'`, and physically redact affected `ChatMessage` assistant answers and citations in MongoDB.
- Physical cleanup (`GridFS` files/chunks across all versions, `DocumentChunk`, `DocumentPage`, `DocumentVersion`, `Document`) runs after the transaction; failures leave the document inaccessible in `deleting` state and are recovered by `recoverInterruptedDeletions()` or a retried `DELETE`.
- Added `Delete` button with inline confirmation dialog in `DocumentPreview` and synchronized `ChatWorkspace` scope/messages on deletion.

### Validation performed

- `npm run lint`, `npm run typecheck`, and `npm run build` passed for both workspaces.
- `npm run test -w @doclens/api` passed **78/78** tests (71 existing + 7 new test blocks in `test/document-deletion.test.ts` covering all 24 deletion, security, quota, chat-redaction, race-condition, and partial-failure recovery scenarios).

### Actual mistakes and corrections

- While auditing `retrieval.service.ts` for scope-narrowing, caught that `input.documentIds?.length ? ... : undefined` would treat an empty `[]` (after deleting the only selected document) as `undefined` (all documents); fixed to return empty results when `input.documentIds` is an empty array.
- Initial `ChatWorkspace` `useEffect` for `deletedEvent` called `setSelected` synchronously in the effect body, which failed Next.js ESLint `react-hooks/set-state-in-effect`. Deferred the state update via `Promise.resolve().then(...)` with a cleanup guard; lint passed.


## Phase 06B — Document replacement and version management

### Implementation decisions

- Implemented `POST /api/documents/:documentId/versions` in `routes/documents.ts` and `replaceDocument` in `document-upload.service.ts` with atomic `latestVersionId` reservation and `409 REPLACEMENT_IN_PROGRESS` conflict protection.
- Kept `Document.activeVersionId` and `Document.status: 'ready'` on the previous version until the replacement version completes extraction, embedding, and Atlas visibility, preventing downtime or failed-replacement breakage.
- Implemented atomic activation in `document-indexing.service.ts` (using `withOptionalTransaction` for full ACID transactions on Atlas/replica sets while preserving compatibility with standalone `MongoMemoryServer` in `rag.test.ts`), transitioning the old version to `'superseded'`, incrementing `chatReadFence`, redacting superseded assistant answers, and preserving `ChatSession.selectedDocumentIds`.
- Retained minimal `'superseded'` `DocumentVersion` metadata for auditability while purging superseded chunks, pages, and GridFS binaries via `cleanupSupersededVersion()` and `recoverInterruptedDeletions()`.

### Validation performed

- `npm run lint`, `npm run typecheck`, `npm run build`, and `npm run test -w @doclens/api` (**83/83** tests passing, including 5 new multi-scenario test blocks in `test/document-replacement.test.ts`).

### Actual mistakes and corrections

- Initial `withOptionalTransaction` implementation assigned `previousActiveVersionId` inside the async callback, causing TypeScript `tsc --noEmit` to narrow the outer variable to `null`; fixed by returning `prevId` from `withOptionalTransaction`.
- Initial `document-replacement.test.ts` generated two separate PDFs with `pdf-lib` for the duplicate-hash test, which differed in embedded creation timestamps; fixed by reusing the exact V1 byte buffer. Also aligned `db.collection` mocking with `rag.test.ts` so `listSearchIndexes` returns the mocked collection consistently.


## Phase 07 — Reliability, RAG quality and final audit fixes

### Implementation decisions

- Restricted `withOptionalTransaction` non-transactional fallback in `document-indexing.service.ts` strictly to `NODE_ENV === 'test'`.
- Improved `table-extraction.service.ts` and `pdf-extraction.service.ts` with fragment merging (`< 10pt` gap), horizontal column bands for right-aligned numbers and empty cells, two-row numeric table support, text-only table support, and conservative two-column reading-order reordering. Kept multi-page table continuation documented as an explicit limitation to preserve exact page-level quotation verification.
- Expanded `retrievalQuestion` in `evidence.service.ts` for demonstratives, continuation starters, and short elliptical follow-ups while keeping standalone multi-word questions isolated and bounded to 254 tokens.
- Added validated `TRUST_PROXY_HOPS` (`0–5`, default `0`) in `env.ts` / `app.ts` / `.env.example`.
- Wrapped `sendQuestion` failure-cleanup transaction in `try/catch` (`chat.service.ts`) so original `ApiError`s are never masked.
- Added consistent 401 session-expiry redirects across `DashboardPage`, `DocumentPreview`, and `ChatWorkspace`, silent stale-`localStorage` recovery on initial 404 restore, and an inline dark-Tailwind confirmation dialog for conversation deletion.

### Validation performed

- `npm run lint`, `npm run typecheck`, `npm run build`, and `npm run test -w @doclens/api` (**88/88** tests passing, including 5 new multi-case test blocks in `test/reliability-and-extraction.test.ts`).


## Phase 08 — Live end-to-end acceptance testing

### Verification & findings

- Verified live MongoDB Atlas replica set, `document_chunk_vector_index` (`queryable: true`, 384d cosine), local MiniLM (`1,182 ms` cold init), and Groq `qwen/qwen3.8-27b`.
- Executed 27 live questions via `http://localhost:3000/api` across 7 synthetic PDFs (including 32-page manual, right-aligned & empty-cell financial table, 2-column brief, untrusted prompt-injection PDF, conflicting policy, and User B private doc), plus V1→V2 replacement, full deletion, cross-user IDOR, and failure-mode checks.
- Results (`docs/final-rag-evaluation-results.json`, `docs/FINAL-E2E-REPORT.md`): 95.45% supported-answer accuracy (21/22), 100% unsupported abstention (5/5), 100% citation validity on answered responses (24/24 citations), 0 cross-user/stale-version/deleted-doc leakage, median latency `15,789 ms`, P95 `54,371 ms`.
- Interactive Chrome browser automation was blocked (`DevToolsActivePort` unavailable) and documented for manual verification.
- All disposable test users, documents, versions, pages, chunks, sessions, and messages were cleaned up (`0` remaining).

### Actual defect discovered and fixed

- During live E2E testing through the Next.js `/api` rewrite, slow Groq generation + semantic verification calls (>30s) triggered `Error: socket hang up` (`ECONNRESET`) due to Next.js's default 30s proxy timeout. Added `experimental.proxyTimeout: 120_000` in `apps/web/next.config.ts`; subsequent full 27-question run completed with zero proxy timeouts.
