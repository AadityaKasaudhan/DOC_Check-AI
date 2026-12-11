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

## Planned, not implemented

```text
Authenticated user → private PDF ingestion → page-aware chunks
                                        → MiniLM embeddings → Atlas Vector Search
                                        → relevant owner-scoped context → Qwen via Groq
                                        → answer with page-level citations
```

Document/chunk/conversation models, upload and parsing, embedding generation, retrieval, and Groq integration are future work. The authenticated user ID established here will be their ownership boundary.

For future Vercel deployment, the Express app is exported independently of its local listener. A deployment adapter and environment configuration will be added later; this phase does not claim a working Vercel deployment.
