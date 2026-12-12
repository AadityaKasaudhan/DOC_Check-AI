# MongoDB Atlas Vector Search setup

Phase 04 stores vectors in the Mongoose collection `document_chunks` (database selected by `MONGODB_URI`). MongoDB's ordinary local server and `mongodb-memory-server` do **not** prove Atlas Vector Search behavior. Use a dedicated authorized Atlas test database for end-to-end validation, not production data.

1. Set a private Atlas URI in ignored `apps/api/.env`, with a database user permitted to read/write that test database. Allow the development host's IP in Atlas Network Access.
2. In Atlas, open the cluster's Search/Vector Search indexes and create a **Vector Search** index on `document_chunks` named `document_chunk_vector_index`. Paste the exact [definition](vector-search-index.json). Its six field paths must match stored BSON fields; owner/document/version IDs are ObjectIds, not strings.
3. Alternatively, if the Atlas database user has permission to create search indexes, run `npm run vector:index:ensure -w @doclens/api`. This explicit, idempotent command does not delete or alter an existing index. Do not grant elevated index-management permission to the ordinary application credential merely for convenience.
4. Wait until Atlas reports the index queryable. Upload a new text PDF, then watch `extracted → indexing → ready`. If the index is missing or synchronization exceeds the bounded wait, indexing fails safely with preserved PDF/pages; configure the index and use **Retry indexing**.
5. Search with `POST /api/retrieval/search` using a valid session cookie and the configured `Origin` header. Verify exact owner and original-page provenance. A live Atlas search and Recall@K have **not** yet been run in this repository because no Atlas URI was configured.

The index uses 384 dimensions and cosine similarity for pinned MiniLM revision `751bff37182d3f1213fa05d7196b954e230abad9`. A future model/revision change requires re-embedding all active chunks and rebuilding/transitioning the vector index; do not silently mix vector spaces. Inserting a chunk is not evidence that Atlas has made it searchable. The processor uses a bounded version-scoped visibility probe before activation.

The first local model load downloads public artifacts to `apps/api/.cache/models` by default. This path is Git-ignored. Override `EMBEDDING_CACHE_DIR` with a writable persistent directory when needed. Cold starts can take minutes depending on network and storage.

References: [MongoDB Vector Search stage](https://www.mongodb.com/docs/vector-search/query/aggregation-stages/vector-search-stage/), [Atlas search index management](https://www.mongodb.com/docs/atlas/atlas-search/manage-indexes/), [MiniLM model](https://huggingface.co/Xenova/all-MiniLM-L6-v2).
