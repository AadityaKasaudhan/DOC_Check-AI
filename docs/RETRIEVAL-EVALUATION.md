# Retrieval evaluation

The [synthetic dataset](retrieval-evaluation.json) defines three current documents, an outdated-version fixture, six answerable queries, and one unsupported question. It contains no private data.

## Reproducible Atlas procedure

1. Use an authorized Atlas test/development database and its queryable Vector Search index. Generate text PDFs from the listed pages, upload them through the normal owner account, and wait for every document to reach `ready`. Upload a separate document using another account for the cross-user leakage check.
2. For each answerable query, call `POST /api/retrieval/search` with `limit: 8`. Record the returned `documentId`, `pageNumber`, `chunkId`, `score`, and source text, plus the rank of the expected document/page/supporting phrase. A hit must match all three; semantic similarity alone is insufficient.
3. Recall@8 = (answerable queries whose expected evidence appears in the top 8) / 6. MRR = average reciprocal rank of the first matching source over the six queries (zero for misses).
4. Query from the second account and verify no first-account chunk appears. Create controlled non-active/failed/partial version fixtures and verify their chunks are absent from API results even if visible in the vector index.
5. Record the unsupported CEO-address query as having no source evidence. The current endpoint returns ranked passages rather than an answer and has no calibrated abstention threshold.

## Recorded live result — 2026-12-12

The six answerable queries ran through the authenticated API against the configured, queryable Atlas Vector Search index using four newly uploaded synthetic two-page PDFs across two test users. Every expected supporting passage appeared in the top eight: **Recall@8 = 6/6 = 1.00**. Expected-passage ranks in dataset order were **1, 1, 1, 1, 2, 1**, yielding **MRR = 0.9167**. The rank-2 case was the highest-revenue financial-table question; its correct table passage was on **page 2**. Marketing revenue and sales-growth questions returned the page-2 table at rank 1, retaining the INR 50 crore / INR 20 crore and 15% / 8% values. The policy and manual questions returned their expected page-1 or page-2 passages.

The unsupported CEO-address query returned unrelated ranked passages. It has **no supporting evidence** in the dataset, and the current retrieval-only endpoint has no abstention threshold; clients must not treat those passages as an answer. Cross-user searches and selected-document access did not expose the other user's synthetic PDF or chunks. Failed, partially indexed, and inactive-version fixture chunks were each confirmed visible in Atlas Vector Search but absent from API results. All synthetic Atlas data created for the run was removed afterward. These metrics apply only to this small synthetic dataset, not to general retrieval quality.
