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
