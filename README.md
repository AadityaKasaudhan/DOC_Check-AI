# DocLens AI

DocLens AI is a citation-driven document intelligence platform being developed incrementally for the ViralLens take-home assignment. Phase 05 adds Groq-grounded conversations, evidence abstention, verified quotations and page-level citations on top of the existing private PDF, local embedding and Atlas retrieval pipeline.

## Technology stack

| Area | Technology | Status |
| --- | --- | --- |
| Frontend | Next.js App Router, React, TypeScript, Tailwind CSS | Auth, document library, chat workspace and source panel |
| API | Express, TypeScript, Multer, PDF.js, Zod, Helmet | Auth, document, retrieval and chat endpoints |
| Database | MongoDB Atlas, Mongoose, GridFS | Users, documents, versions, pages, originals and conversations |
| Retrieval | MongoDB Atlas Vector Search, Transformers.js MiniLM embeddings | Implemented and verified against a queryable Atlas index with synthetic documents |
| Generation | Qwen through the official Groq SDK | Grounded generation, structured output and evidence verification |
| Authentication | JWT in HTTP-only cookie, bcryptjs | Implemented |
| Deployment | Vercel | Planned |

## Architecture

This npm-workspace monorepo has a Next.js frontend in `apps/web` and an independent Express API in `apps/api`. Browser requests use a same-origin `/api` rewrite. The API exports its app separately from the local server entry point and connects to MongoDB before listening. See [Architecture](docs/ARCHITECTURE.md) for implemented and planned components.

## Prerequisites

- Node.js 22.13 or later (required by the installed PDF.js version)
- npm 10 or later
- MongoDB Atlas or local MongoDB for normal development. For Atlas, create a dedicated database user, allow your IP in Network Access, and obtain a connection URI.
- An Atlas deployment supporting Vector Search for semantic retrieval. Ordinary local MongoDB and `mongodb-memory-server` cannot execute `$vectorSearch`.
- Chat persistence requires MongoDB transactions (Atlas or a replica set); standalone local MongoDB is insufficient for chat. Automated chat tests use an isolated in-memory replica set.
- A Groq API key and an explicitly selected model are required for generated answers, but not for health/auth/document APIs or mocked tests.
- First run downloads the pinned public MiniLM model into `apps/api/.cache/models` by default. Allow network access and enough disk space; later starts reuse the ignored cache. Model cold start can take noticeably longer.

## Installation

```bash
git clone <repository-url> doclens-ai
cd doclens-ai
npm install
cp apps/api/.env.example apps/api/.env
```

On Windows PowerShell, use `Copy-Item apps/api/.env.example apps/api/.env` for the last step. Fill `MONGODB_URI` and a random `JWT_SECRET` of at least 32 characters in the ignored backend `.env`. For example, generate a secret locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`. Never commit or paste secrets into source files. `JWT_EXPIRES_IN` defaults to `1d` and accepts `s`, `m`, `h`, or `d` durations up to 30 days. `FRONTEND_URL` defaults to `http://localhost:3000`; `PORT` defaults to `5000`; `TRUST_PROXY_HOPS` defaults to `0` (set to `1` behind a single reverse proxy such as the Next.js `/api` rewrite or a single cloud load balancer); `NODE_ENV` defaults to `development`.

If the API is not on its default local origin, set `API_ORIGIN` in `apps/web/.env.local` to its server origin. The Next.js rewrite uses this server-side value; no `NEXT_PUBLIC_` secret is needed. Normal backend startup requires MongoDB and JWT configuration. Tests use isolated MongoDB and need no Atlas credentials.

Document defaults in `apps/api/.env.example`: 20 MB upload, 500 pages/PDF, 50 documents/user, 1,000 MB/user, two concurrent extraction jobs, 120-second processing timeout, and the `documents` GridFS bucket. These settings are validated at startup. The configured upload and page limits bound processing; extraction additionally caps text items, page text, and table metadata.

Embedding defaults: `Xenova/all-MiniLM-L6-v2` at pinned revision `751bff37182d3f1213fa05d7196b954e230abad9`, 384 dimensions, 200 tokenizer-counted tokens/chunk, 40-token target overlap, batch size 16, one concurrent indexing job, and top 8 vector results with 160 candidates. The tokenizer/model support 512 positions; the configured 200-token chunk cap includes special tokens and leaves substantial headroom. Changing the model or revision requires a full reindex. Embeddings run locally; **chat questions, bounded conversation context and selected private document excerpts are transmitted to Groq**. Do not claim all processing is local.

## Groq chat setup

Set `GROQ_API_KEY` in the ignored API `.env` and explicitly set `GROQ_MODEL`. The configured account was queried during implementation: `qwen/qwen3.8-27b` was available, while the older Qwen 3 32B was absent. The selected Qwen model supports structured JSON, a 131,072-token context window and up to 16,384 output tokens. It is a preview model; availability may change. See [Groq's model documentation](https://console.groq.com/docs/model/qwen/qwen3.8-27b). The application never silently switches models. Explicit supported alternatives are `openai/gpt-oss-120b` and `openai/gpt-oss-20b`; availability is validated with the account's model list before use.

The example environment documents bounded temperature, output, timeout, retry, concurrency and RAG limits. Defaults are 30 seconds per provider attempt, at most 2 transient retries, 2 concurrent calls per API process, top 8 sources, a conservative 6,000-token evidence budget, 6 history messages, 2,000 question characters and 10 questions/user/minute. One UTF-8 byte per token plus overhead is used as a conservative model-context bound; whole evidence passages are kept or dropped. Generation and semantic evidence checking use structured JSON with backend Zod validation, hidden reasoning output, and no tools. Core readiness remains `/api/ready`; authenticated `/api/chat/availability` reports Groq availability separately.

Create the Atlas Vector Search index named `document_chunk_vector_index` on the `document_chunks` collection using [the checked-in definition](docs/mongodb/vector-search-index.json). In an authorized test/development Atlas project, `npm run vector:index:ensure -w @doclens/api` creates it only when absent; it never deletes/rebuilds an existing index. The application itself only checks index readiness. See [vector-index setup](docs/mongodb/README.md). Configure the ignored API `.env` with Atlas credentials; do not put credentials in `.env.example`.

## Local development

```bash
npm run dev        # frontend: http://localhost:3000; API: http://localhost:5000
npm run build      # build both workspaces
npm run lint       # lint both workspaces
npm run typecheck  # typecheck both workspaces
npm run test -w @doclens/api  # isolated PDF/document and existing API tests
npm run vector:index:ensure -w @doclens/api  # optional explicit Atlas index creation
npm run evaluate:rag -w @doclens/api -- --live # explicit synthetic live evaluation; API/worker must be running
```

Run build and typecheck sequentially because Next.js regenerates `.next` type files during builds. `GET http://localhost:5000/api/health` retains its existing status/message/timestamp response. `GET /api/ready` returns 200 when MongoDB is connected and 503 otherwise.

## Authentication API

Import the [Postman collection](docs/postman/DocLens-AI.postman_collection.json) or follow the [Postman guide](docs/API-POSTMAN.md) to exercise all implemented endpoints.

| Method | Route | Auth required | Result |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | No | 201, public user, session cookie |
| POST | `/api/auth/login` | No | 200, public user, session cookie |
| GET | `/api/auth/me` | Yes | 200, public user; 401 otherwise |
| POST | `/api/auth/logout` | No | 200, clears session cookie |

Auth endpoints use `{ "success": true, "data": ... }` or `{ "success": false, "error": { "code": ..., "message": ... } }`. State-changing auth requests must carry the exact configured `Origin` header. Browser requests should use the same-origin `/api` path.

## Document API

Every document endpoint requires the session cookie; ownership is checked by the API. POST requests also require the configured browser `Origin`.

| Method | Route | Result |
| --- | --- | --- |
| POST | `/api/documents` | Multipart `file` (PDF) and optional `title`; 202 with IDs and `pending` status. |
| GET | `/api/documents` | Owner-only paginated list; `page`, `limit`, `sort=newest|oldest`. |
| GET | `/api/documents/:documentId` | Metadata and latest-version processing details. |
| GET | `/api/documents/:documentId/status` | Status, processed pages, total pages when known, sanitized failure. |
| GET | `/api/documents/:documentId/file` | Authenticated inline PDF; `?download=1` downloads it. |
| GET | `/api/documents/:documentId/pages/:pageNumber` | Extracted text, tables, and warnings for one owned page. |
| POST | `/api/documents/:documentId/retry-indexing` | Retry a failed indexing attempt when extracted pages remain (max three attempts). |
| POST | `/api/documents/:documentId/versions` | Multipart `file` (PDF) and optional `title`; uploads a replacement version (202 `pending`) while keeping the active version searchable until the new version is `ready`. |
| DELETE | `/api/documents/:documentId` | Permanently delete an owned document, its versions, GridFS PDFs, pages, chunks, and redact dependent chat answers. |
| POST | `/api/retrieval/search` | Authenticated semantic passage retrieval across ready active versions; optional `documentIds` and `limit`. |

Valid uploads are stored in GridFS and processed by bounded worker threads. After PDF extraction, the existing processor claims indexing work, chunks pages, creates real local embeddings, and waits for Atlas index visibility before setting **`ready`**. If the vector index is unavailable, the version fails safely and preserves its original PDF and extracted pages for retry; it never becomes searchable. An image-only PDF fails with an explicit OCR limitation. Failed *extraction* removes the original file and partial pages. Uploads use a 40-attempt/15-minute per-instance limit; searches use 30/15 minutes.

## Manual verification

1. Configure the ignored backend `.env` and start `npm run dev`.
2. Visit `http://localhost:3000/register`, create an account, and confirm the dashboard shows its name and email.
3. Refresh `/dashboard`; the session should survive. Confirm the `doclens_session` cookie is HTTP-only and SameSite=Lax in browser developer tools.
4. Log out, then visit `/dashboard` directly; it should redirect to `/login` after checking the session.
5. Log in again. An unauthenticated direct GET to `http://localhost:5000/api/auth/me` should return 401.
6. On the dashboard, upload a text-based PDF. Watch `extracted → indexing → ready`, preview/download the original, and inspect extracted pages and tables. Search for a known passage and confirm the cited document/page.
7. Open a second account and verify it cannot list, preview, or read the first account's document. Upload a scanned PDF to see the OCR limitation.

## Current development status

**Phase 05 — Grounded chat and verifiable citations.** The earlier Phase 04.1 synthetic retrieval benchmark achieved Recall@8 of 6/6 and MRR of 0.9167. The new chat pipeline addresses unrelated top-K results with explicit evidence sufficiency, canonical abstention, quote/provenance checks and a separate semantic verification pass. There is no claim that similarity scores measure correctness or that prompts eliminate injection. See [the Phase 05 report](docs/PHASE05-REPORT.md) and [evaluation results](docs/rag-evaluation-results.json) for actual execution results. Table reconstruction remains best-effort; OCR is absent. Rate limits and concurrency bounds are per process. The persistent background worker is not adapted to Vercel serverless deployment.

## Chat API

All routes require the existing session cookie. POST/PATCH/DELETE also require the configured `Origin`. Responses use the existing `success/data` or `success/error` envelope. Foreign sessions, messages and selected documents return 404.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/chat/availability` | Provider state, independent of core API readiness |
| POST / GET | `/api/chat/sessions` | Create or list owned conversations; bounded page/limit |
| GET / PATCH / DELETE | `/api/chat/sessions/:sessionId` | Read, rename/change scope, or delete the owned conversation |
| GET | `/api/chat/sessions/:sessionId/messages` | Paginated history with current source eligibility checks |
| POST | `/api/chat/sessions/:sessionId/messages` | `{question, requestId}`; fully validated answer, no unverified streaming |
| GET | `/api/chat/sessions/:sessionId/messages/:messageId/citations/:citationId` | Revalidated citation and version-pinned authenticated PDF URL |

Create with `{ "scopeMode": "all" }` or `{ "scopeMode": "selected", "selectedDocumentIds": ["..."] }`. Use a stable client request ID when retrying the same question; a different question or scope needs a new ID. Unsupported questions return HTTP 200 with `answerStatus: "insufficient_evidence"`. Provider failures return sanitized 429/502/503/504 errors; invalid generated answers are never displayed. Scope changes hide incompatible history. Deleting a conversation does not delete documents.

## Planned functionalities

1. Visual refinement, OCR considerations, and production deployment hardening in later phases.

Each functionality is implemented and validated separately. Changes are not automatically committed or pushed.
