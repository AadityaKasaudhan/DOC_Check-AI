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
