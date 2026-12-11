# DocLens AI architecture

## Phase 01: implemented

```text
Browser → Next.js App Router landing page (apps/web)
Browser → Express API (apps/api) → GET /api/health
```

The frontend is a standalone TypeScript Next.js application styled with Tailwind CSS. It currently renders static product messaging. The backend is a separate TypeScript Express application. `app.ts` configures CORS, JSON parsing, health routing, and 404/error middleware; `server.ts` is only the local listener. `FRONTEND_URL` controls the allowed CORS origin. There is no frontend-to-API request in Phase 01.

## Proposed architecture: not implemented

```text
Browser / Next.js UI
    ↓ authenticated HTTPS requests
Express API (JWT auth, document and question endpoints)
    ├─ MongoDB Atlas + Mongoose (users, document metadata, chunks)
    ├─ PDF ingestion → text + page numbers → chunks
    ├─ Transformers.js MiniLM → chunk/query embeddings
    └─ MongoDB Atlas Vector Search → relevant chunks
                                  ↓
                            Qwen via Groq API
                                  ↓
                      answer + page-level citations
```

Planned document access will be scoped to the authenticated owner. Ingestion should retain page provenance with each chunk so retrieval results can support verifiable citations. The API will retrieve relevant owner-scoped chunks before sending context to Qwen; generated answers should cite the supporting pages. MongoDB Atlas, Mongoose, Vector Search, JWT, bcrypt, PDF processing, embeddings, and Groq are architectural intentions, **not installed or connected in Phase 01**.

For future Vercel deployment, the Express app is exported independently of its local listener. A deployment adapter and environment configuration will be added when deployment is implemented; this phase does not claim a working Vercel deployment.
