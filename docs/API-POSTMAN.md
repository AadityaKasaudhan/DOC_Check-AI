# DocLens AI API — Postman guide

Import the [DocLens AI Postman collection](postman/DocLens-AI.postman_collection.json) into Postman. It contains health, readiness, authentication, owner-scoped PDF management, indexing retry, semantic search, and Phase 05 grounded chat. Configure the private Groq key/model for generated answers; no credentials belong in the collection.

## Before sending requests

1. Configure the ignored `apps/api/.env` with `MONGODB_URI` and a random `JWT_SECRET` of at least 32 characters. See the [README](../README.md) for setup.
2. Start the applications with `npm run dev`. For direct API testing, only `npm run dev -w @doclens/api` is required.
3. In Postman, import the collection JSON file and set its collection variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `baseUrl` | `http://localhost:5000` | Direct Express API. Use `http://localhost:3000` to test the Next.js rewrite while both apps run. |
| `frontendOrigin` | `http://localhost:3000` | Must exactly match the backend `FRONTEND_URL` for POST requests. |
| `name` | `Demo User` | Test registration name. |
| `email` | `demo@example.com` | Test account. Change it before repeating registration. |
| `password` | Empty | Set a test-only password of at least 8 characters and at most 72 UTF-8 bytes. Do not export/share a collection with a real password saved. |
| `documentId` | Empty | Copy from the `POST /api/documents` 202 response. |
| `pageNumber` | `1` | Extracted original PDF page number to inspect. |
| `page`, `limit` | `1`, `20` | Document-list pagination. |
| `sessionId`, `messageId` | Empty | Saved automatically from chat creation/answer responses. |
| `citationId` | `S1` | Saved from the first verified citation when present. |
| `question` | Example leave question | Change for each new question. |
| `requestId` | Empty | Generated once before asking; keep it for retries, clear it before a different question. |

Postman does not automatically supply a browser `Origin`, so the collection explicitly adds `Origin: {{frontendOrigin}}` to POST requests. Auth POSTs use JSON; PDF upload uses multipart form-data, and Postman generates the multipart `Content-Type` boundary. The API rejects state-changing requests with missing or mismatched Origin (403).

## Suggested request sequence

1. **Health** — expect 200 with `status`, `message`, and `timestamp`.
2. **Database readiness** — expect 200 with `data.status: "ready"`. If the database is disconnected, expect 503.
3. **Register** — expect 201, a public user object, and a `Set-Cookie` header for `doclens_session`.
4. **Current profile** — expect 200 for the registered user. Postman's cookie jar should send the session cookie automatically.
5. **Logout** — expect 200 and an expired session cookie.
6. **Current profile** again — expect 401 if the cookie was cleared.
7. **Login**, then **Current profile** — expect 200 for both.
8. **Upload PDF** — select a local, text-based PDF in the `file` form-data field. Do not type a file path into the collection JSON. Expect 202; copy `data.documentId` to the collection variable.
9. **Processing status** — poll through `extracted` and `indexing` until `ready` or `failed`. `ready` requires a queryable Atlas Vector Search index. On an indexing failure, configure the index and use **Retry indexing** (up to three attempts).
10. **List my documents**, **Document details**, **Preview/Download original PDF**, and **Extracted page** — inspect only your own document. Set `pageNumber` from 1 to the reported page count.
11. **Semantic search** — send a source query after at least one document is ready. Omitted or empty `documentIds` means all eligible owned active versions; a selected foreign/unavailable ID returns 404. The result contains source text, original page, document and diagnostic similarity score, never raw vectors or generated answers. A missing/unqueryable Atlas index returns 503.

The session token is an HTTP-only cookie, **not** a bearer token. Do not add an Authorization header or copy the cookie manually. If Postman returns 401 after successful registration/login, inspect Postman's cookie jar for the `baseUrl` host and use the same host (for example, do not switch between `localhost` and `127.0.0.1`). In production, the cookie has the `Secure` attribute and requires HTTPS.

## Endpoints

### Grounded chat workflow

After login and a ready PDF: **Chat availability → Create conversation → Ask grounded question → Conversation messages → Open verified citation**. The source response's `fileUrl` is relative to `baseUrl`; it includes an active version ID and original PDF page fragment. The cookie is required to retrieve it. Do not replace a returned version ID with a stale one.

Use **Update document scope** to select one or multiple owned ready documents; the sample uses `documentId`. For all documents, set `scopeMode` to `all` and `selectedDocumentIds` to `[]`. Scope changes make old context unavailable. **Rename conversation** and **Delete conversation** are owner-only; deleting a chat never deletes PDFs.

Unsupported questions are HTTP 200 with `answerStatus: insufficient_evidence`. Failed validation never exposes raw model output. Provider errors use sanitized 429/502/503/504 errors; rate limits are 10 questions/user/minute by default, in addition to the general API limit. Questions, bounded history and selected excerpts are sent to Groq. Do not use real private documents for shared evaluation without authorization.

| Method | Chat path | Result |
| --- | --- | --- |
| GET | `/api/chat/availability` | Independent provider availability |
| POST / GET | `/api/chat/sessions` | Create (201) / list (200), owner-scoped |
| GET / PATCH / DELETE | `/api/chat/sessions/:sessionId` | Read, rename/scope update, or delete |
| GET / POST | `/api/chat/sessions/:sessionId/messages` | Paginated, source-validated history / question and validated answer |
| GET | `/api/chat/sessions/:sessionId/messages/:messageId/citations/:citationId` | Revalidated citation with private PDF link |

All chat endpoints require authentication. POST/PATCH/DELETE require `Origin`; the collection adds it. A foreign session, message, citation or selected document returns 404. A reused request ID with a different question/scope returns 409; another in-flight turn also returns 409. Pagination accepts `page` and `limit` up to 50 items.

### Existing core endpoints

| Method | Path | Auth | Success | Common errors |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | No | 200, Phase 01 liveness JSON | 429 general rate limit |
| GET | `/api/ready` | No | 200, ready | 503 database unavailable |
| POST | `/api/auth/register` | No | 201, public user + cookie | 400 validation, 403 origin, 409 duplicate email, 429 rate limit |
| POST | `/api/auth/login` | No | 200, public user + cookie | 400 validation, 401 invalid credentials, 403 origin, 429 rate limit |
| GET | `/api/auth/me` | Cookie | 200, public user | 401 missing/invalid/expired session |
| POST | `/api/auth/logout` | No | 200, cookie cleared | 403 origin |
| POST | `/api/documents` | Cookie | 202, accepted upload | 400 invalid upload, 403 origin, 409 duplicate, 413 oversized, 415 unsupported PDF, 429 limit/quota |
| GET | `/api/documents` | Cookie | 200, paginated owner list | 400 invalid pagination, 401 unauthenticated |
| GET | `/api/documents/:documentId` | Cookie | 200, metadata/latest version | 404 foreign or missing document |
| GET | `/api/documents/:documentId/status` | Cookie | 200, persisted processing status | 404 foreign or missing document |
| GET | `/api/documents/:documentId/file` | Cookie | 200, private inline PDF; `?download=1` attachment | 404 foreign, failed, or missing file |
| GET | `/api/documents/:documentId/pages/:pageNumber` | Cookie | 200, extracted text/tables/warnings | 404 foreign, invalid, or missing page |
| POST | `/api/documents/:documentId/retry-indexing` | Cookie | 202, retry accepted | 403 origin; 404 foreign/ineligible/exhausted |
| POST | `/api/documents/:documentId/versions` | Cookie | 202, replacement accepted | 403 origin; 404 foreign/missing; 409 in-flight/duplicate; 413/415/429 |
| DELETE | `/api/documents/:documentId` | Cookie | 200, document deleted | 403 origin; 404 foreign/missing; 500 incomplete cleanup |
| POST | `/api/retrieval/search` | Cookie | 200, ranked source passages | 400 invalid input; 401 auth; 404 scope; 429 rate; 503 model/index |

Except `/api/health`, successful responses use `{ "success": true, "data": ... }`. Errors use `{ "success": false, "error": { "code": "...", "message": "..." } }`. Malformed JSON returns 400 (`INVALID_JSON`); an oversized JSON body returns 413 (`PAYLOAD_TOO_LARGE`); unknown routes return 404 (`NOT_FOUND`). Unexpected failures return a sanitized 500 (`INTERNAL_ERROR`). The auth rate limit is 20 attempts per 15 minutes; document upload uses 40 attempts per 15 minutes; the general `/api` limit is 300 requests per 15 minutes. These limits are in-memory per API instance.

The example IDs and timestamps in the collection are illustrative. Real values will differ. Never put MongoDB URIs, JWT secrets, or production user passwords in the collection. A local MongoDB instance or `mongodb-memory-server` cannot perform Atlas Vector Search; see the [index setup guide](mongodb/README.md).
