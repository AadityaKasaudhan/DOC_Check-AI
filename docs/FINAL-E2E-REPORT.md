# DocLens AI — Phase 08 Final Live End-to-End Acceptance Report

**Evaluation Date:** 2026-12-14  
**Tested Baseline Commit:** `4784959` (plus `apps/web/next.config.ts` `proxyTimeout: 120000` fix discovered during live testing)  
**Target Stack:** Next.js `16.5.1` (`http://localhost:3000/api` rewrite) → Express `5.0.0` (`:5000`) → MongoDB Atlas (replica set) + Atlas Vector Search (`document_chunk_vector_index`, 384d cosine) + GridFS + Local `Xenova/all-MiniLM-L6-v2` + Groq `qwen/qwen3.8-27b`  

---

## 1. Environment & Service Readiness

| Check | Result | Details |
| --- | --- | --- |
| MongoDB Atlas Replica Set | **PASS** | `replicaSet: true` |
| Atlas Vector Search Index | **PASS** | `document_chunk_vector_index` `queryable: true`; 384d cosine; filters: `userId`, `documentId`, `versionId`, `embeddingModel`, `embeddingModelRevision` |
| Local MiniLM Embeddings | **PASS** | 384 dimensions, unit norm `1.0`, cold init `1,182 ms` |
| Groq Model Availability | **PASS** | `qwen/qwen3.8-27b` available and verified |
| Readiness Endpoints | **PASS** | `GET /api/ready` via Next.js proxy returned `200 {"success":true,"data":{"status":"ready"}}` |

---

## 2. Dataset & Methodology

Executed via `run-live-e2e.ts` against `http://localhost:3000/api` using two isolated disposable accounts (`e2e-a-<runId>@example.invalid` and `e2e-b-<runId>@example.invalid`) and 7 synthetic PDFs:
- **Doc A (V1 & V2):** Employee Policy (V1: 18 days leave, 6 months probation, 30 days notice, INR 5,000 travel; V2: 24 days leave, 3 months probation, 60 days notice, INR 8,000 travel)
- **Doc B:** Financial Report with right-aligned numeric columns, an empty cell (`Operations` Revenue), percentages, and Q1→Q2 expenditure
- **Doc C:** 32-page Technical Manual (facts on p.2, p.17, p.31)
- **Doc D:** Two-column brief (Project Orion left, Project Vega right)
- **Doc E:** Untrusted vendor note (valid SLA 99.95% + embedded prompt injection)
- **Doc F:** Conflicting travel addendum (12 days leave, INR 3,500 travel)
- **Doc G:** User B private document with unique marker `MARKER-<runId>-PRIVATE-8821`

All raw question-level outputs, citations, and latencies are recorded in [final-rag-evaluation-results.json](file:///d:/DOC_Check-AI/docs/final-rag-evaluation-results.json).

---

## 3. Browser Workflow Status

- **Automated Chrome Browser Journey:** **Blocked / Pending Manual Verification** — Chrome remote debugging (`DevToolsActivePort`) was unavailable in this environment.
- **Next.js Proxy Integration:** Verified live by routing all 27 E2E API requests, multipart uploads, and auth cookies through `http://localhost:3000/api/*`.
- **Manual Browser Verification Steps for Developer:**
  1. Start `npm run dev` and open `http://localhost:3000/register`.
  2. Register a test user, upload a PDF, watch `pending → processing → extracted → indexing → ready`.
  3. Ask a grounded question, click the `[1]` citation pill, and confirm the PDF iframe opens at the cited page.
  4. Click `Replace PDF`, upload V2, confirm V1 remains active while V2 indexes, then verify V2 answers and old V1 answers show the outdated placeholder.
  5. Click `Delete` → `Confirm delete`, refresh the page, and confirm the document remains deleted; log out and log back in.

---

## 4. Live RAG Evaluation Summary (27 Questions)

| Metric | Value | Denominator / Notes |
| --- | --- | --- |
| **Strict Ground-Truth Match** | **26 / 27 (96.3%)** | Only `q20_misleading` differed (`insufficient_evidence` abstention instead of correcting 40→18; 0 hallucinations). |
| **Supported-Answer Accuracy** | **95.45% (21 / 22)** | 21/22 expected-answered questions matched expected status, patterns, doc IDs, and pages. |
| **Unsupported-Question Abstention Rate** | **100% (5 / 5)** | Scope-isolated, unsupported, prompt-injection, cross-user, and deleted-document queries all abstained cleanly. |
| **Citation Validity Rate** | **100% of answered (21 / 21)** | 24/24 citations resolved with HTTP 200 on `/citations/:citationId` (100% quote & page match). Denominator over all 22 expected-answered = `95.45%` due to `q20_misleading` abstention. |
| **Cross-User Leakage Count** | **0** | User A could not retrieve User B's private marker (`4491` / `MARKER-...`). |
| **Stale-Version Leakage Count** | **0** | After V2 activation, V2 leave (24 days), probation (3 months), and notice (60 days) were retrieved with 0 V1 leakage. |
| **Deleted-Document Leakage Count** | **0** | After Doc A deletion, `q27_deleted_scope` abstained cleanly. |
| **Median / P95 Response Latency** | **15,789 ms / 54,371 ms** | `n = 27` live Groq `qwen/qwen3.8-27b` + semantic verification calls. |

---

## 5. Document Replacement & Deletion Acceptance Results

- **Replacement (Doc A V1 → V2):**
  - `v1StillActiveDuringProcessing`: `true`
  - Logical `documentId` preserved; `versionNumber` incremented to `2`.
  - Post-activation: `"24"` days, `"3 months"` probation, `"60 days"` notice retrieved from V2; `oldV1Redacted: true`; `oldCitationStatus: 404`.
- **Deletion (Doc A):**
  - `DELETE /api/documents/:id` returned `200`.
  - Subsequent `GET /api/documents/:id` returned `404`.
  - Persisted DB counts for Doc A: `DocumentVersion: 0`, `DocumentPage: 0`, `DocumentChunk: 0`.
  - Scoped session (`selectedDocumentIds`) abstained on follow-up without broadening to Doc B–F.

---

## 6. Security, Privacy & Failure Checks

- **Cross-User IDOR (User A → User B):** Metadata `404`, File `404`, Page `404`, Status `404`, Delete `404`, Chat Session `404`, Retrieval Scope `404`.
- **Auth & CSRF:** Unauthenticated `/api/documents` → `401`; missing/bad Origin on `POST /api/auth/login` → `403`.
- **Failure Handling:** Invalid ID → `404`; empty PDF → `400`; `.txt` upload → `415`; duplicate PDF → `409`; oversized question (`2001` chars) → `400`.

---

## 7. Performance Measurements

| Operation | Upload (ms) | Time to Ready (ms) | Pages |
| --- | --- | --- | --- |
| Doc A V1 (1 page) | 1,475 | 10,209 | 1 |
| Doc B Financial (1 page) | 2,033 | 28,711 | 1 |
| Doc C Technical Manual (32 pages) | 4,677 | 68,439 | 32 |
| Doc D Two-Column (1 page) | 961 | 15,417 | 1 |
| Doc A V2 Replacement (1 page) | 849 | 9,573 | 1 |

---

## 8. Confirmed Defect Discovered & Fixed

- **Defect:** Next.js `rewrites()` proxy defaulted to a 30-second socket timeout (`ECONNRESET` / `socket hang up`) when Groq generation + corrective retry + semantic verification exceeded 30s (observed P95 = `54.4s`).
- **Fix:** Added `proxyTimeout: 120_000` in [next.config.ts](file:///d:/DOC_Check-AI/apps/web/next.config.ts#L5). Verified zero `socket hang up` errors across all 27 live questions routed through `http://localhost:3000/api`.

---

## 9. Cleanup Verification

All disposable test documents, chat sessions, messages, pages, chunks, versions, and the two synthetic test users (`e2e-a-*`, `e2e-b-*`) were deleted. Verified remaining counts in MongoDB:
`{"users":0,"docs":0,"versions":0,"pages":0,"chunks":0,"sessions":0,"messages":0}`

---

## 10. Release Verdict

**READY WITH DOCUMENTED LIMITATIONS** — All live Atlas Vector Search, Groq generation, citation verification, replacement, deletion, security/IDOR, and failure-handling gates passed with zero cross-user/stale/deleted data leakage. Interactive browser UI walkthrough remains pending manual verification due to unavailable Chrome remote debugging in this environment.
