# DocLens AI

DocLens AI is a secure, citation-driven document intelligence platform being developed incrementally for the ViralLens take-home assignment. Phase 04 adds page/table-aware chunking, local MiniLM embeddings, MongoDB Atlas Vector Search, and owner-scoped semantic source retrieval. AI-generated answers are reserved for Phase 05.

## Technology stack

| Area | Technology | Status |
| --- | --- | --- |
| Frontend | Next.js App Router, React, TypeScript, Tailwind CSS | Auth and document workspace implemented |
| API | Express, TypeScript, Multer, PDF.js, Zod, Helmet | Auth and document endpoints implemented |
| Database | MongoDB Atlas or local MongoDB, Mongoose, GridFS | Users, documents, versions, pages, originals implemented |
| Retrieval | MongoDB Atlas Vector Search, Transformers.js MiniLM embeddings | Implemented and verified against a queryable Atlas index with synthetic documents |
| Generation | Qwen through Groq API | Planned |
| Authentication | JWT in HTTP-only cookie, bcryptjs | Implemented |
| Deployment | Vercel | Planned |

## Architecture

This npm-workspace monorepo has a Next.js frontend in `apps/web` and an independent Express API in `apps/api`. Browser requests use a same-origin `/api` rewrite. The API exports its app separately from the local server entry point and connects to MongoDB before listening. See [Architecture](docs/ARCHITECTURE.md) for implemented and planned components.

## Prerequisites

- Node.js 22.13 or later (required by the installed PDF.js version)
- npm 10 or later
- MongoDB Atlas or local MongoDB for normal development. For Atlas, create a dedicated database user, allow your IP in Network Access, and obtain a connection URI.
- An Atlas deployment supporting Vector Search for semantic retrieval. Ordinary local MongoDB and `mongodb-memory-server` cannot execute `$vectorSearch`.
- First run downloads the pinned public MiniLM model into `apps/api/.cache/models` by default. Allow network access and enough disk space; later starts reuse the ignored cache. Model cold start can take noticeably longer.

## Installation

```bash
git clone <repository-url> doclens-ai
cd doclens-ai
npm install
cp apps/api/.env.example apps/api/.env
```

On Windows PowerShell, use `Copy-Item apps/api/.env.example apps/api/.env` for the last step. Fill `MONGODB_URI` and a random `JWT_SECRET` of at least 32 characters in the ignored backend `.env`. For example, generate a secret locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`. Never commit or paste secrets into source files. `JWT_EXPIRES_IN` defaults to `1d` and accepts `s`, `m`, `h`, or `d` durations up to 30 days. `FRONTEND_URL` defaults to `http://localhost:3000`; `PORT` defaults to `5000`; `NODE_ENV` defaults to `development`.

If the API is not on its default local origin, set `API_ORIGIN` in `apps/web/.env.local` to its server origin. The Next.js rewrite uses this server-side value; no `NEXT_PUBLIC_` secret is needed. Normal backend startup requires MongoDB and JWT configuration. Tests use isolated MongoDB and need no Atlas credentials.

Document defaults in `apps/api/.env.example`: 20 MB upload, 500 pages/PDF, 50 documents/user, 1,000 MB/user, two concurrent extraction jobs, 120-second processing timeout, and the `documents` GridFS bucket. These settings are validated at startup. The configured upload and page limits bound processing; extraction additionally caps text items, page text, and table metadata.

Phase 04 defaults: `Xenova/all-MiniLM-L6-v2` at pinned revision `751bff37182d3f1213fa05d7196b954e230abad9`, 384 dimensions, 200 tokenizer-counted tokens/chunk, 40-token target overlap, batch size 16, one concurrent indexing job, and top 8 vector results with 160 candidates. The tokenizer/model support 512 positions; the configured 200-token chunk cap includes special tokens and leaves substantial headroom. Changing the model or revision requires a full reindex. The local model avoids a paid embedding API and keeps document text off external inference services.

Create the Atlas Vector Search index named `document_chunk_vector_index` on the `document_chunks` collection using [the checked-in definition](docs/mongodb/vector-search-index.json). In an authorized test/development Atlas project, `npm run vector:index:ensure -w @doclens/api` creates it only when absent; it never deletes/rebuilds an existing index. The application itself only checks index readiness. See [vector-index setup](docs/mongodb/README.md). Configure the ignored API `.env` with Atlas credentials; do not put credentials in `.env.example`.

## Local development

```bash
npm run dev        # frontend: http://localhost:3000; API: http://localhost:5000
npm run build      # build both workspaces
npm run lint       # lint both workspaces
npm run typecheck  # typecheck both workspaces
npm run test -w @doclens/api  # isolated PDF/document and existing API tests
npm run vector:index:ensure -w @doclens/api  # optional explicit Atlas index creation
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

**Phase 04 — Chunking, local embeddings and semantic retrieval.** Automated tests use real local embeddings plus mocked vector-pipeline assertions and in-memory MongoDB. A 2026-12-12 live check additionally verified the configured Atlas connection and vector index, four synthetic two-page uploads, owner isolation, table retrieval, and the dashboard/search UI. The six-query synthetic evaluation achieved Recall@8 of 6/6 and MRR of 0.9167; see [retrieval evaluation](docs/RETRIEVAL-EVALUATION.md). No OCR or answer generation is included. Unsupported queries can still return unrelated ranked passages because no abstention threshold is calibrated. Table reconstruction remains best-effort; rate limits and worker concurrency are per process. The persistent background worker is not yet adapted to Vercel serverless deployment.

## Planned functionalities

1. Qwen-generated answers through Groq with page-level citations (Phase 05).
2. Document replacement/full deletion workflows, OCR, and production deployment hardening.

Each functionality is implemented and validated separately. Phase 04 changes are not automatically committed or pushed.
