# DocLens AI

DocLens AI is a secure, citation-driven document intelligence platform being developed incrementally for the ViralLens take-home assignment. Phase 02 implements MongoDB-backed accounts and cookie authentication. Document upload and RAG are not implemented yet.

## Technology stack

| Area | Technology | Status |
| --- | --- | --- |
| Frontend | Next.js App Router, React, TypeScript, Tailwind CSS | Implemented |
| API | Express, TypeScript, CORS, dotenv, Zod, Helmet | Auth, health, readiness implemented |
| Database | MongoDB Atlas or local MongoDB, Mongoose | User model and connection implemented |
| Retrieval | MongoDB Atlas Vector Search, Transformers.js MiniLM embeddings | Planned |
| Generation | Qwen through Groq API | Planned |
| Authentication | JWT in HTTP-only cookie, bcryptjs | Implemented |
| Deployment | Vercel | Planned |

## Architecture

This npm-workspace monorepo has a Next.js frontend in `apps/web` and an independent Express API in `apps/api`. Browser requests use a same-origin `/api` rewrite. The API exports its app separately from the local server entry point and connects to MongoDB before listening. See [Architecture](docs/ARCHITECTURE.md) for implemented and planned components.

## Prerequisites

- Node.js 22 or later (Node 20.9+ is supported by the selected framework)
- npm 10 or later
- MongoDB Atlas or local MongoDB for normal development. For Atlas, create a dedicated database user, allow your IP in Network Access, and obtain a connection URI.

## Installation

```bash
git clone <repository-url> doclens-ai
cd doclens-ai
npm install
cp apps/api/.env.example apps/api/.env
```

On Windows PowerShell, use `Copy-Item apps/api/.env.example apps/api/.env` for the last step. Fill `MONGODB_URI` and a random `JWT_SECRET` of at least 32 characters in the ignored backend `.env`. For example, generate a secret locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`. Never commit or paste secrets into source files. `JWT_EXPIRES_IN` defaults to `1d` and accepts `s`, `m`, `h`, or `d` durations up to 30 days. `FRONTEND_URL` defaults to `http://localhost:3000`; `PORT` defaults to `5000`; `NODE_ENV` defaults to `development`.

If the API is not on its default local origin, set `API_ORIGIN` in `apps/web/.env.local` to its server origin. The Next.js rewrite uses this server-side value; no `NEXT_PUBLIC_` secret is needed. Normal backend startup requires MongoDB and JWT configuration. Tests use isolated MongoDB and need no Atlas credentials.

## Local development

```bash
npm run dev        # frontend: http://localhost:3000; API: http://localhost:5000
npm run build      # build both workspaces
npm run lint       # lint both workspaces
npm run typecheck  # typecheck both workspaces
npm run test -w @doclens/api  # isolated authentication integration and smoke tests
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

## Manual verification

1. Configure the ignored backend `.env` and start `npm run dev`.
2. Visit `http://localhost:3000/register`, create an account, and confirm the dashboard shows its name and email.
3. Refresh `/dashboard`; the session should survive. Confirm the `doclens_session` cookie is HTTP-only and SameSite=Lax in browser developer tools.
4. Log out, then visit `/dashboard` directly; it should redirect to `/login` after checking the session.
5. Log in again. An unauthenticated direct GET to `http://localhost:5000/api/auth/me` should return 401.

## Current development status

**Phase 02 — Authentication foundation.** Account registration, login, session restoration, logout, and the protected dashboard are implemented. Isolated integration tests run without Atlas credentials. A live Atlas connection and the browser flow still require user-supplied local configuration and manual verification. Logout clears the cookie but cannot revoke a stolen stateless JWT before expiry. Rate limits are in-memory, per instance; production multi-instance deployments need shared or edge limits. Vercel API deployment is not configured yet.

## Planned functionalities

1. Private PDF upload, parsing, and document management.
2. Chunking and MiniLM embeddings stored in MongoDB Atlas.
3. Vector retrieval and Qwen-generated answers with page-level citations.
4. Production deployment and operational hardening.

Each functionality is implemented and validated separately. Phase 02 changes are not automatically committed or pushed.
