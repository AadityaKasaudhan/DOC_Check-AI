# DocLens AI

DocLens AI is a planned secure, citation-driven document intelligence platform for private PDFs. The project is being built incrementally for the ViralLens take-home assignment. Phase 01 provides the application foundation and a health endpoint; document upload, authentication, and AI features are not implemented yet.

## Technology stack

| Area | Technology | Phase 01 status |
| --- | --- | --- |
| Frontend | Next.js App Router, React, TypeScript, Tailwind CSS | Implemented |
| API | Express, TypeScript, CORS, dotenv | Implemented |
| Database | MongoDB Atlas, Mongoose | Planned |
| Retrieval | MongoDB Atlas Vector Search, Transformers.js MiniLM embeddings | Planned |
| Generation | Qwen through Groq API | Planned |
| Authentication | JWT, bcrypt | Planned |
| Deployment | Vercel | Planned |

## Initial architecture

This npm-workspace monorepo has a Next.js frontend in `apps/web` and an independent Express API in `apps/api`. The API exports its Express app separately from the local server entry point to support future testing and deployment. See [Architecture](docs/ARCHITECTURE.md) for implemented and planned components.

## Prerequisites

- Node.js 22 or later (Node 20.9+ is supported by the selected framework)
- npm 10 or later

## Installation

```bash
git clone <repository-url> doclens-ai
cd doclens-ai
npm install
cp apps/api/.env.example apps/api/.env
```

On Windows PowerShell, use `Copy-Item apps/api/.env.example apps/api/.env` for the last step. The example values are sufficient for local Phase 01 development. No keys or credentials are required yet. The frontend example file documents that it currently needs no environment variables.

## Local development

```bash
npm run dev        # frontend: http://localhost:3000; API: http://localhost:5000
npm run build      # build both workspaces
npm run lint       # lint both workspaces
npm run typecheck  # typecheck both workspaces
npm run test -w @doclens/api  # API smoke tests
```

`GET http://localhost:5000/api/health` returns JSON with `status`, `message`, and `timestamp`. Set `FRONTEND_URL` in the API environment to the allowed browser origin when it differs from `http://localhost:3000`.

## Current development status

**Phase 01 — Project initialization.** Only the landing page and API health endpoint are implemented. There is no user data, document storage, or AI integration.

## Planned functionalities

1. User registration and JWT-based authentication.
2. Private PDF upload, parsing, and document management.
3. Chunking and MiniLM embeddings stored in MongoDB Atlas.
4. Vector retrieval and Qwen-generated answers with page-level citations.
5. Production deployment and operational hardening.

Each functionality will be implemented and validated separately before a Git commit.
