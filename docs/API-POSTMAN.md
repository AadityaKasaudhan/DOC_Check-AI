# DocLens AI API — Postman guide

Import the [DocLens AI Postman collection](postman/DocLens-AI.postman_collection.json) into Postman. It contains every implemented Phase 02 endpoint: health, readiness, register, login, current profile, and logout. PDF, document, chat, embedding, and RAG endpoints do not exist yet.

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

Postman does not automatically supply a browser `Origin`, so the collection explicitly adds `Origin: {{frontendOrigin}}` to POST requests. It also adds `Content-Type: application/json`. The API rejects state-changing authentication requests with missing or mismatched Origin (403).

## Suggested request sequence

1. **Health** — expect 200 with `status`, `message`, and `timestamp`.
2. **Database readiness** — expect 200 with `data.status: "ready"`. If the database is disconnected, expect 503.
3. **Register** — expect 201, a public user object, and a `Set-Cookie` header for `doclens_session`.
4. **Current profile** — expect 200 for the registered user. Postman's cookie jar should send the session cookie automatically.
5. **Logout** — expect 200 and an expired session cookie.
6. **Current profile** again — expect 401 if the cookie was cleared.
7. **Login**, then **Current profile** — expect 200 for both.

The session token is an HTTP-only cookie, **not** a bearer token. Do not add an Authorization header or copy the cookie manually. If Postman returns 401 after successful registration/login, inspect Postman's cookie jar for the `baseUrl` host and use the same host (for example, do not switch between `localhost` and `127.0.0.1`). In production, the cookie has the `Secure` attribute and requires HTTPS.

## Endpoints

| Method | Path | Auth | Success | Common errors |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | No | 200, Phase 01 liveness JSON | 429 general rate limit |
| GET | `/api/ready` | No | 200, ready | 503 database unavailable |
| POST | `/api/auth/register` | No | 201, public user + cookie | 400 validation, 403 origin, 409 duplicate email, 429 rate limit |
| POST | `/api/auth/login` | No | 200, public user + cookie | 400 validation, 401 invalid credentials, 403 origin, 429 rate limit |
| GET | `/api/auth/me` | Cookie | 200, public user | 401 missing/invalid/expired session |
| POST | `/api/auth/logout` | No | 200, cookie cleared | 403 origin |

Except `/api/health`, successful responses use `{ "success": true, "data": ... }`. Errors use `{ "success": false, "error": { "code": "...", "message": "..." } }`. Malformed JSON returns 400 (`INVALID_JSON`); a body over 32 KB returns 413 (`PAYLOAD_TOO_LARGE`); unknown routes return 404 (`NOT_FOUND`). Unexpected failures return a sanitized 500 (`INTERNAL_ERROR`). The auth rate limit is 20 attempts per 15 minutes per API instance; the general `/api` limit is 300 requests per 15 minutes. Limits are in-memory and reset when the API restarts.

The example IDs and timestamps in the collection are illustrative. Real values will differ. Never put MongoDB URIs, JWT secrets, or production user passwords in the collection.
