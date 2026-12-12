import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { Document } from '../src/models/document.model.js';
import { DocumentChunk } from '../src/models/document-chunk.model.js';
import { DocumentPage } from '../src/models/document-page.model.js';
import { DocumentVersion } from '../src/models/document-version.model.js';
import { User } from '../src/models/user.model.js';
import { chunkPages } from '../src/services/chunking.service.js';
import { countTokens, embedBatch, embedText, getTokenizer, stopEmbeddingWorker } from '../src/services/embedding.service.js';
import { processNextIndexing, retryIndexing } from '../src/services/document-indexing.service.js';
import { searchVectors } from '../src/services/vector-search.service.js';

let mongo: MongoMemoryServer;
let server: Server;
let origin: string;
let ownerId: mongoose.Types.ObjectId;
let ownerCookie: string;
let otherCookie: string;
let ownerDocumentId: mongoose.Types.ObjectId;
let ownerVersionId: mongoose.Types.ObjectId;

before(async () => {
  process.env.JWT_SECRET = 'isolated-rag-test-secret-at-least-32-characters';
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  await connectDatabase(mongo.getUri());
  await Promise.all([User.init(), Document.init(), DocumentVersion.init(), DocumentPage.init(), DocumentChunk.init()]);
  const owner = await User.create({ name: 'RAG owner', email: 'rag-owner@example.com', passwordHash: 'test-only' });
  const other = await User.create({ name: 'Other', email: 'rag-other@example.com', passwordHash: 'test-only' });
  ownerId = owner._id;
  const secret = process.env.JWT_SECRET;
  ownerCookie = `doclens_session=${jwt.sign({}, secret, { subject: owner.id as string, expiresIn: '1h' })}`;
  otherCookie = `doclens_session=${jwt.sign({}, secret, { subject: other.id as string, expiresIn: '1h' })}`;
  server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  stopEmbeddingWorker();
  if (server) { server.close(); await once(server, 'close'); }
  await disconnectDatabase();
  if (mongo) await mongo.stop();
  delete process.env.MONGODB_URI;
  delete process.env.JWT_SECRET;
});

const page = (pageNumber: number, text: string) => ({
  pageNumber, text, tables: [], extractionWarnings: [] as string[],
});

test('real tokenizer enforces chunk budgets, page order and deterministic content', async () => {
  assert.deepEqual(await chunkPages([]), []);
  const text = Array.from({ length: 110 }, (_, index) =>
    `Policy clause ${index}: employees receive annual leave after manager approval.`).join(' ');
  const first = await chunkPages([page(2, 'Second page warranty is two years.'), page(1, text)]);
  const second = await chunkPages([page(2, 'Second page warranty is two years.'), page(1, text)]);
  assert.ok(first.length > 2);
  assert.deepEqual(first, second);
  for (const chunk of first) assert.equal(chunk.tokenCount, await countTokens(chunk.embeddingText));
  assert.ok(first.every((chunk) => chunk.tokenCount <= env.chunkSizeTokens));
  assert.equal(first[0].pageNumber, 1);
  assert.equal(first.at(-1)?.pageNumber, 2);
  assert.deepEqual(first.map((chunk) => chunk.chunkIndex), first.map((_, index) => index));
});

test('table chunks retain headers, rows, currency, Unicode and original page', async () => {
  const chunks = await chunkPages([{
    pageNumber: 7,
    text: 'Department  Revenue  Growth\nSales  ₹50 crore  15%\nMarketing  ₹20 crore  8%',
    tables: [{ tableIndex: 1, headers: ['Department', 'Revenue', 'Growth'],
      rows: [['Sales', '₹50 crore', '15%'], ['Marketing', '₹20 crore', '8%']],
      markdown: '| Department | Revenue | Growth |\n| --- | --- | --- |\n| Sales | ₹50 crore | 15% |\n| Marketing | ₹20 crore | 8% |' }],
    extractionWarnings: [],
  }]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].chunkType, 'table');
  assert.equal(chunks[0].pageNumber, 7);
  assert.match(chunks[0].text, /₹50 crore/);
  assert.match(chunks[0].text, /^\| Department \| Revenue \| Growth \|/);
  assert.match(chunks[0].embeddingText, /Revenue: ₹50 crore; Growth: 15%/);
  assert.equal(chunks[0].sourceMetadata.rowStart, 1);
  assert.equal(chunks[0].sourceMetadata.rowEnd, 2);
});

test('real model is reused and emits finite normalized 384-dimensional vectors', async () => {
  const [tokenizerA, tokenizerB] = await Promise.all([getTokenizer(), getTokenizer()]);
  assert.equal(tokenizerA, tokenizerB);
  const vectors = await embedBatch(['Annual leave is twenty days.', 'Warranty lasts two years.']);
  assert.equal(vectors.length, 2);
  for (const vector of vectors) {
    assert.equal(vector.length, 384);
    assert.ok(vector.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 0.001);
  }
  assert.equal((await embedText('Annual leave is twenty days.')).length, 384);
  await assert.rejects(embedBatch(['']), /Invalid embedding batch/);
});

test('vector query uses first-stage owner, active-version and model prefilters and omits embedding', async () => {
  const original = DocumentChunk.aggregate;
  let pipeline: unknown[] | undefined;
  DocumentChunk.aggregate = ((stages: unknown[]) => {
    pipeline = stages;
    return Promise.resolve([]);
  }) as typeof DocumentChunk.aggregate;
  try {
    const versionId = new mongoose.Types.ObjectId();
    await searchVectors(Array(384).fill(0.01), ownerId, [versionId], 8);
    const first = pipeline?.[0] as { $vectorSearch: { filter: Record<string, unknown> } };
    const project = pipeline?.[1] as { $project: Record<string, unknown> };
    assert.equal(first.$vectorSearch.filter.userId, ownerId);
    assert.deepEqual(first.$vectorSearch.filter.versionId, { $in: [versionId] });
    assert.equal(first.$vectorSearch.filter.embeddingModelRevision, env.embeddingModelRevision);
    assert.equal(project.$project.embedding, undefined);
  } finally { DocumentChunk.aggregate = original; }
});

function search(cookie: string | null, body: unknown) {
  return fetch(`${origin}/api/retrieval/search`, {
    method: 'POST', headers: { origin: env.frontendUrl, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

test('search validates authentication, query, scope and empty library without Atlas', async () => {
  assert.equal((await search(null, { query: 'leave' })).status, 401);
  assert.equal((await search(ownerCookie, { query: '' })).status, 400);
  assert.equal((await search(ownerCookie, { query: 'leave', documentIds: ['bad'] })).status, 400);
  assert.equal((await search(ownerCookie, { query: 'leave', limit: 100 })).status, 400);
  const empty = await search(ownerCookie, { query: 'leave', documentIds: [] });
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).data.results, []);
});

test('cross-user selected scope is rejected before embedding or vector search', async () => {
  const document = await Document.create({ userId: ownerId, title: 'Private policy', originalFileName: 'policy.pdf',
    status: 'ready', activeVersionId: null, latestVersionId: null });
  const version = await DocumentVersion.create({ userId: ownerId, documentId: document._id,
    versionNumber: 1, originalFileName: 'policy.pdf', mimeType: 'application/pdf',
    fileSize: 100, fileHash: 'a'.repeat(64), pageCount: 1, status: 'ready',
    embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision,
    embeddingDimensions: 384 });
  await Document.updateOne({ _id: document._id }, { activeVersionId: version._id, latestVersionId: version._id });
  ownerDocumentId = document._id; ownerVersionId = version._id;
  const response = await search(otherCookie, { query: 'private policy', documentIds: [document.id] });
  assert.equal(response.status, 404);
  assert.equal((await search(otherCookie, { query: 'private policy' })).status, 200);
  const unavailable = await search(ownerCookie, { query: 'private policy' });
  assert.equal(unavailable.status, 503);
});

test('indexing activates a version only after mocked Atlas visibility; stale hits are revalidated', async () => {
  const document = await Document.create({ userId: ownerId, title: 'Warranty manual',
    originalFileName: 'manual.pdf', status: 'extracted' });
  const version = await DocumentVersion.create({ userId: ownerId, documentId: document._id,
    versionNumber: 1, originalFileName: 'manual.pdf', mimeType: 'application/pdf',
    fileSize: 100, fileHash: 'b'.repeat(64), pageCount: 1, status: 'extracted' });
  await Document.updateOne({ _id: document._id }, { latestVersionId: version._id });
  await DocumentPage.create({ userId: ownerId, documentId: document._id, versionId: version._id,
    pageNumber: 1, text: 'The product warranty lasts two years from purchase.',
    characterCount: 51, hasTables: false, tables: [], extractionWarnings: [] });
  const db = mongoose.connection.db!;
  const originalFactory = db.collection;
  const vectorCollection = originalFactory.call(db, DocumentChunk.collection.name);
  const originalList = vectorCollection.listSearchIndexes;
  const originalAggregate = DocumentChunk.aggregate;
  vectorCollection.listSearchIndexes = (() => ({
    toArray: async () => [{ name: env.vectorIndexName, type: 'vectorSearch', queryable: true }],
  })) as typeof vectorCollection.listSearchIndexes;
  db.collection = ((name: string) =>
    name === DocumentChunk.collection.name ? vectorCollection : originalFactory.call(db, name)) as typeof db.collection;
  DocumentChunk.aggregate = (() => Promise.resolve([{}])) as typeof DocumentChunk.aggregate;
  try {
    assert.equal(await processNextIndexing(), true);
    const indexed = await DocumentVersion.findById(version._id);
    const active = await Document.findById(document._id);
    assert.equal(indexed?.status, 'ready');
    assert.equal(indexed?.chunkCount, 1);
    assert.equal(indexed?.embeddedChunkCount, 1);
    assert.ok(active?.activeVersionId?.equals(version._id));
    const chunk = await DocumentChunk.findOne({ versionId: version._id }).select('+embedding');
    assert.equal(chunk?.embedding.length, 384);
    assert.equal(chunk?.pageNumber, 1);
    assert.ok(chunk);
    DocumentChunk.aggregate = (() => Promise.resolve([{
      _id: chunk._id, userId: chunk.userId, documentId: chunk.documentId,
      versionId: chunk.versionId, pageNumber: chunk.pageNumber, chunkIndex: chunk.chunkIndex,
      chunkType: chunk.chunkType, text: chunk.text, contentHash: chunk.contentHash,
      embeddingModelRevision: chunk.embeddingModelRevision, score: 0.8,
    }])) as typeof DocumentChunk.aggregate;
    const found = await search(ownerCookie, { query: 'How long is the warranty?', documentIds: [document.id] });
    assert.equal(found.status, 200);
    const body = await found.json();
    assert.equal(body.data.results[0].pageNumber, 1);
    assert.match(body.data.results[0].text, /two years/);
    assert.equal(body.data.results[0].embedding, undefined);
    assert.equal((await search(otherCookie, { query: 'warranty', documentIds: [document.id] })).status, 404);
    DocumentChunk.aggregate = (async () => {
      await Document.updateOne({ _id: document._id }, { activeVersionId: null });
      return [{
        _id: chunk._id, userId: chunk.userId, documentId: chunk.documentId,
        versionId: chunk.versionId, contentHash: chunk.contentHash,
        embeddingModelRevision: chunk.embeddingModelRevision, score: 0.8,
      }];
    }) as typeof DocumentChunk.aggregate;
    const stale = await search(ownerCookie, { query: 'warranty?', documentIds: [document.id] });
    assert.equal(stale.status, 200);
    assert.deepEqual((await stale.json()).data.results, []);
  } finally {
    DocumentChunk.aggregate = originalAggregate;
    vectorCollection.listSearchIndexes = originalList;
    db.collection = originalFactory;
  }
});

test('indexing failure preserves extracted pages and retry is bounded', async () => {
  await DocumentVersion.updateOne({ _id: ownerVersionId }, {
    status: 'extracted', embeddingModel: null, embeddingModelRevision: null, embeddingDimensions: null,
    indexingAttempts: 0,
  });
  await Document.updateOne({ _id: ownerDocumentId }, { status: 'extracted', activeVersionId: null });
  await DocumentPage.create({ userId: ownerId, documentId: ownerDocumentId, versionId: ownerVersionId,
    pageNumber: 1, text: 'Employees receive twenty annual leave days.', characterCount: 41,
    hasTables: false, tables: [], extractionWarnings: [] });
  assert.equal(await processNextIndexing(), true);
  const failed = await DocumentVersion.findById(ownerVersionId);
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.indexingErrorCode, 'VECTOR_INDEX_UNAVAILABLE');
  assert.equal(await DocumentChunk.countDocuments({ versionId: ownerVersionId }), 0);
  assert.equal(await DocumentPage.countDocuments({ versionId: ownerVersionId }), 1);
  assert.ok(await retryIndexing(ownerId, ownerDocumentId));
  assert.equal((await DocumentVersion.findById(ownerVersionId))?.status, 'extracted');
  assert.equal(await retryIndexing(ownerId, ownerDocumentId), null);
});
