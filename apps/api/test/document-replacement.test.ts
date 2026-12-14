import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, afterEach, before, mock, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { ChatMessage } from '../src/models/chat-message.model.js';
import { ChatSession } from '../src/models/chat-session.model.js';
import { DocumentChunk } from '../src/models/document-chunk.model.js';
import { DocumentPage } from '../src/models/document-page.model.js';
import { DocumentVersion } from '../src/models/document-version.model.js';
import { Document } from '../src/models/document.model.js';
import { User } from '../src/models/user.model.js';
import { chatDependencies, compatibleHistory, sendQuestion } from '../src/services/chat.service.js';
import { processNextIndexing, retryIndexing } from '../src/services/document-indexing.service.js';
import { processNextDocument } from '../src/services/document-ingestion.service.js';
import {
  cleanupSupersededVersion,
  deleteDocument,
  lifecycleDependencies,
  recoverInterruptedDeletions,
  REPLACED_SOURCE_PLACEHOLDER,
} from '../src/services/document-lifecycle.service.js';
import { stopEmbeddingWorker } from '../src/services/embedding.service.js';
import { retrieve } from '../src/services/retrieval.service.js';

let mongo: MongoMemoryReplSet;
let server: Server;
let baseUrl: string;
let ownerId: string;
let otherId: string;
let ownerCookie: string;
let otherCookie: string;

async function createPdf(text: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText(text, { x: 50, y: 700, font, size: 12 });
  return pdf.save();
}

async function uploadPdf(bytes: Uint8Array, title: string, cookie = ownerCookie) {
  const form = new FormData();
  form.append('file', new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }), `${title.toLowerCase().replace(/\s+/g, '-')}.pdf`);
  form.append('title', title);
  return fetch(`${baseUrl}/api/documents`, {
    method: 'POST',
    headers: { origin: env.frontendUrl, cookie },
    body: form,
  });
}

function replaceReq(documentId: string, bytes: Uint8Array, cookie: string | null = ownerCookie, origin: string | null = env.frontendUrl) {
  const form = new FormData();
  form.append('file', new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }), 'replacement.pdf');
  return fetch(`${baseUrl}/api/documents/${documentId}/versions`, {
    method: 'POST',
    headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
    body: form,
  });
}

function mockAtlasForCollection(visible = true) {
  const db = mongoose.connection.db!;
  const originalCollection = db.collection.bind(db);
  const col = originalCollection(DocumentChunk.collection.name);
  mock.method(db, 'collection', (name: string) => (name === DocumentChunk.collection.name ? col : originalCollection(name)));
  mock.method(col, 'listSearchIndexes', () => ({ toArray: async () => [{ name: env.vectorIndexName, type: 'vectorSearch', queryable: true }] }));
  mock.method(DocumentChunk, 'aggregate', async (pipeline: Array<{ $vectorSearch?: { filter?: Record<string, unknown> } }>) => {
    if (!visible) return [];
    const filter = pipeline[0]?.$vectorSearch?.filter;
    if (!filter) return [];
    const chunks = await DocumentChunk.find(filter).limit(8);
    return chunks.map((c, i) => ({
      _id: c._id, userId: c.userId, documentId: c.documentId, versionId: c.versionId,
      pageNumber: c.pageNumber, chunkIndex: c.chunkIndex, chunkType: c.chunkType,
      text: c.text, contentHash: c.contentHash, embeddingModelRevision: c.embeddingModelRevision,
      score: 0.95 - i * 0.05,
    }));
  });
}

async function uploadAndActivate(title: string, textOrBytes: string | Uint8Array) {
  mockAtlasForCollection(true);
  const bytes = typeof textOrBytes === 'string' ? await createPdf(textOrBytes) : textOrBytes;
  const res = await uploadPdf(bytes, title);
  assert.equal(res.status, 202);
  const { documentId, versionId } = (await res.json() as { data: { documentId: string; versionId: string } }).data;
  assert.equal(await processNextDocument(), true);
  assert.equal(await processNextIndexing(), true);
  mock.restoreAll();
  return { documentId, versionId };
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'isolated-replacement-test-secret-at-least-32-chars';
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), Document.init(), DocumentVersion.init(), DocumentPage.init(), DocumentChunk.init(), ChatSession.init(), ChatMessage.init()]);
  ownerId = String((await User.create({ name: 'Replace Owner', email: 'rep-owner@example.invalid', passwordHash: 'test-only' }))._id);
  otherId = String((await User.create({ name: 'Replace Other', email: 'rep-other@example.invalid', passwordHash: 'test-only' }))._id);
  ownerCookie = `doclens_session=${jwt.sign({}, process.env.JWT_SECRET, { algorithm: 'HS256', subject: ownerId, expiresIn: '1h' })}`;
  otherCookie = `doclens_session=${jwt.sign({}, process.env.JWT_SECRET, { algorithm: 'HS256', subject: otherId, expiresIn: '1h' })}`;
  server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(() => mock.restoreAll());

after(async () => {
  stopEmbeddingWorker();
  if (server) { server.close(); await once(server, 'close'); }
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

test('replacement security gates: unauthenticated, origin, foreign user, invalid/missing ID, deleting document', async () => {
  const { documentId } = await uploadAndActivate('Gate Policy', 'Initial content');
  const v2Bytes = await createPdf('Updated content');

  assert.equal((await replaceReq(documentId, v2Bytes, null)).status, 401);
  assert.equal((await replaceReq(documentId, v2Bytes, ownerCookie, null)).status, 403);
  assert.equal((await replaceReq(documentId, v2Bytes, ownerCookie, 'https://evil.example')).status, 403);
  assert.equal((await replaceReq(documentId, v2Bytes, otherCookie)).status, 404);
  assert.equal((await replaceReq('bad-id', v2Bytes, ownerCookie)).status, 404);
  assert.equal((await replaceReq(new mongoose.Types.ObjectId().toString(), v2Bytes, ownerCookie)).status, 404);

  await Document.updateOne({ _id: documentId }, { status: 'deleting' });
  assert.equal((await replaceReq(documentId, v2Bytes, ownerCookie)).status, 404);
  await Document.updateOne({ _id: documentId }, { status: 'ready' });
  await deleteDocument(ownerId, documentId);
});

test('end-to-end version lifecycle, leave-policy scenario (18 -> 24 days), chat invalidation, and unrelated doc isolation', async () => {
  const v1Bytes = await createPdf('Employees receive 18 annual leave days.');
  const { documentId, versionId: v1Id } = await uploadAndActivate('Leave Policy', v1Bytes);
  const { documentId: unrelatedId } = await uploadAndActivate('Unrelated Manual', 'Reset button takes 10 seconds.');

  const session = await ChatSession.create({ userId: ownerId, scopeMode: 'selected', selectedDocumentIds: [documentId] });
  const v1Chunk = await DocumentChunk.findOne({ versionId: v1Id });
  assert.ok(v1Chunk);

  // 1. Before replacement: retrieves V1 (18 days)
  mockAtlasForCollection(true);
  const beforeRes = await retrieve(ownerId, { query: 'annual leave days', documentIds: [documentId], limit: 8 });
  assert.equal(beforeRes.results.length, 1);
  assert.equal(beforeRes.results[0].versionNumber, 1);
  assert.match(beforeRes.results[0].text, /18 annual leave days/);
  mock.restoreAll();

  await ChatMessage.create({
    userId: ownerId, sessionId: session._id, requestId: 'req-v1-leave', role: 'user',
    content: 'How many annual leave days do employees receive?', status: 'complete', scopeRevision: 0,
    sourceDependencies: [{ documentId, versionId: v1Id }],
  });
  const v1Msg = await ChatMessage.create({
    userId: ownerId, sessionId: session._id, requestId: 'req-v1-leave', role: 'assistant',
    content: 'Employees receive 18 annual leave days [S1].', status: 'complete', answerStatus: 'answered', scopeRevision: 0,
    citations: [{
      citationId: 'S1', chunkId: String(v1Chunk._id), documentId, versionId: v1Id,
      documentName: 'Leave Policy', versionNumber: 1, pageNumber: 1, excerpt: 'Employees receive 18 annual leave days.',
    }],
    sourceDependencies: [{ documentId, versionId: v1Id }],
  });

  // 2. Duplicate upload (identical bytes to V1) is rejected with 409
  assert.equal((await replaceReq(documentId, v1Bytes)).status, 409);

  // 3. Upload V2 (24 days) -> preserves documentId, increments versionNumber, V1 remains active while V2 is pending/extracting
  const v2Bytes = await createPdf('Employees receive 24 annual leave days.');
  const repRes = await replaceReq(documentId, v2Bytes);
  assert.equal(repRes.status, 202);
  const repBody = (await repRes.json() as { data: { documentId: string; versionId: string; versionNumber: number } }).data;
  assert.equal(repBody.documentId, documentId);
  assert.equal(repBody.versionNumber, 2);
  const v2Id = repBody.versionId;

  // Concurrent second replacement while V2 is processing is rejected with 409
  const concurrentRes = await replaceReq(documentId, await createPdf('Employees receive 30 annual leave days.'));
  assert.equal(concurrentRes.status, 409);

  // While V2 is pending/processing, V1 (18 days) is still active and retrievable
  const midDoc = await Document.findById(documentId);
  assert.equal(String(midDoc?.activeVersionId), v1Id);
  assert.equal(midDoc?.status, 'ready');
  mockAtlasForCollection(true);
  const midRes = await retrieve(ownerId, { query: 'annual leave days', documentIds: [documentId], limit: 8 });
  assert.equal(midRes.results[0].versionNumber, 1);
  assert.match(midRes.results[0].text, /18 annual leave days/);
  mock.restoreAll();

  // Extract V2 -> V1 still active until V2 finishes indexing
  assert.equal(await processNextDocument(), true);
  assert.equal(String((await Document.findById(documentId))?.activeVersionId), v1Id);

  // Index and activate V2
  mockAtlasForCollection(true);
  assert.equal(await processNextIndexing(), true);

  // 4. After V2 activation: activeVersionId = V2, V1 is superseded & cleaned, V2 (24 days) is retrieved
  const finalDoc = await Document.findById(documentId);
  assert.equal(String(finalDoc?.activeVersionId), v2Id);
  assert.equal(finalDoc?.status, 'ready');
  const v1After = await DocumentVersion.findById(v1Id);
  assert.equal(v1After?.status, 'superseded');
  assert.equal(v1After?.gridFsFileId, null);
  assert.equal(await DocumentChunk.countDocuments({ versionId: v1Id }), 0);
  assert.equal(await DocumentPage.countDocuments({ versionId: v1Id }), 0);

  const afterRes = await retrieve(ownerId, { query: 'annual leave days', documentIds: [documentId], limit: 8 });
  assert.equal(afterRes.results.length, 1);
  assert.equal(afterRes.results[0].versionId, v2Id);
  assert.equal(afterRes.results[0].versionNumber, 2);
  assert.match(afterRes.results[0].text, /24 annual leave days/);

  // Stale Atlas candidate for V1 is rejected even if returned by Atlas
  mock.restoreAll();
  const db = mongoose.connection.db!;
  const origCol = db.collection.bind(db);
  const vecCol = origCol(DocumentChunk.collection.name);
  mock.method(db, 'collection', (name: string) => (name === DocumentChunk.collection.name ? vecCol : origCol(name)));
  mock.method(vecCol, 'listSearchIndexes', () => ({ toArray: async () => [{ name: env.vectorIndexName, type: 'vectorSearch', queryable: true }] }));
  mock.method(DocumentChunk, 'aggregate', async () => [{
    _id: v1Chunk._id, userId: new mongoose.Types.ObjectId(ownerId),
    documentId: new mongoose.Types.ObjectId(documentId), versionId: new mongoose.Types.ObjectId(v1Id),
    pageNumber: 1, chunkIndex: 0, chunkType: 'text',
    text: 'Employees receive 18 annual leave days.', contentHash: v1Chunk.contentHash,
    embeddingModelRevision: env.embeddingModelRevision, score: 0.99,
  }]);
  const staleHitRes = await retrieve(ownerId, { query: 'annual leave days', documentIds: [documentId], limit: 8 });
  assert.equal(staleHitRes.results.length, 0);
  mock.restoreAll();

  // 5. Historical V1 answer is redacted, citation endpoint returns 404, follow-up history excludes V1, logical selection preserved
  const updatedMsg = await ChatMessage.findById(v1Msg._id);
  assert.equal(updatedMsg?.content, REPLACED_SOURCE_PLACEHOLDER);
  assert.equal(updatedMsg?.answerStatus, 'invalidated');
  assert.equal(updatedMsg?.citations.length, 0);
  const citRes = await fetch(`${baseUrl}/api/chat/sessions/${session._id}/messages/${v1Msg._id}/citations/S1`, { headers: { cookie: ownerCookie } });
  assert.equal(citRes.status, 404);

  const refreshedSession = await ChatSession.findById(session._id);
  assert.ok(refreshedSession);
  assert.deepEqual(refreshedSession.selectedDocumentIds.map(String), [documentId]);
  assert.equal((await compatibleHistory(ownerId, refreshedSession)).length, 0);

  // 6. Unrelated document remains completely intact
  const unrelatedDoc = await Document.findById(unrelatedId);
  assert.equal(unrelatedDoc?.status, 'ready');
  assert.equal(await DocumentChunk.countDocuments({ documentId: unrelatedId }), 1);

  // 7. Deleting logical document removes all versions (V1 metadata + V2) and chunks
  await deleteDocument(ownerId, documentId);
  assert.equal(await Document.countDocuments({ _id: documentId }), 0);
  assert.equal(await DocumentVersion.countDocuments({ documentId }), 0);
  assert.equal(await DocumentChunk.countDocuments({ documentId }), 0);
  await deleteDocument(ownerId, unrelatedId);
});

test('failed replacement (index lag / corruption) preserves active V1 and supports retry', async () => {
  const { documentId, versionId: v1Id } = await uploadAndActivate('Retry Policy', 'Original active V1 text.');

  // Upload V2 and simulate vector index unavailability during V2 indexing
  const repRes = await replaceReq(documentId, await createPdf('Replacement V2 text.'));
  assert.equal(repRes.status, 202);
  const { versionId: v2Id } = (await repRes.json() as { data: { versionId: string } }).data;
  assert.equal(await processNextDocument(), true);

  mockAtlasForCollection(false); // index not visible -> waitForVersionVisibility fails
  assert.equal(await processNextIndexing(), true);
  mock.restoreAll();

  // V2 failed, but V1 remains active and searchable
  const docAfterFail = await Document.findById(documentId);
  assert.equal(String(docAfterFail?.activeVersionId), v1Id);
  assert.equal(docAfterFail?.status, 'ready');
  const v2Failed = await DocumentVersion.findById(v2Id);
  assert.equal(v2Failed?.status, 'failed');

  mockAtlasForCollection(true);
  const v1StillWorks = await retrieve(ownerId, { query: 'Original active V1', documentIds: [documentId], limit: 8 });
  assert.equal(v1StillWorks.results.length, 1);
  assert.equal(v1StillWorks.results[0].versionId, v1Id);

  // Retry V2 indexing -> now succeeds and activates V2
  const retried = await retryIndexing(new mongoose.Types.ObjectId(ownerId), new mongoose.Types.ObjectId(documentId));
  assert.ok(retried);
  assert.equal(await processNextIndexing(), true);
  assert.equal(String((await Document.findById(documentId))?.activeVersionId), v2Id);
  mock.restoreAll();

  await deleteDocument(ownerId, documentId);
});

test('concurrent replacement uploads, in-flight V1 chat vs V2 activation, and deletion during replacement', async () => {
  const { documentId, versionId: v1Id } = await uploadAndActivate('Race Policy', 'Race V1 policy 100.');

  // 1. Two simultaneous replacement uploads -> one 202, one 409
  const [r1, r2] = await Promise.all([
    replaceReq(documentId, await createPdf('Concurrent V2 A')),
    replaceReq(documentId, await createPdf('Concurrent V2 B')),
  ]);
  assert.ok((r1.status === 202 && r2.status === 409) || (r1.status === 409 && r2.status === 202));
  assert.equal(await processNextDocument(), true);
  mockAtlasForCollection(true);
  assert.equal(await processNextIndexing(), true);
  mock.restoreAll();

  // 2. In-flight chat generated against active V2 cannot persist after V3 activates
  const v2Id = String((await Document.findById(documentId))?.activeVersionId);
  const v2Chunk = await DocumentChunk.findOne({ versionId: v2Id });
  assert.ok(v2Chunk);
  const session = await ChatSession.create({ userId: ownerId, scopeMode: 'all' });

  const v3Res = await replaceReq(documentId, await createPdf('Updated V3 policy 200.'));
  assert.equal(v3Res.status, 202);
  assert.equal(await processNextDocument(), true);

  mock.method(chatDependencies, 'answerQuestion', async () => {
    mockAtlasForCollection(true);
    await processNextIndexing(); // activates V3 while chat is in-flight!
    return {
      content: 'Policy is 100 [S1].', answerStatus: 'answered' as const,
      citations: [{
        citationId: 'S1', chunkId: String(v2Chunk._id), documentId, versionId: v2Id,
        documentName: 'Race Policy', versionNumber: 2, pageNumber: 1, excerpt: v2Chunk.text,
      }],
      sourceDependencies: [{ documentId, versionId: v2Id }],
      model: 'mock', usage: null,
    };
  });
  await assert.rejects(() => sendQuestion(ownerId, String(session._id), 'What is policy?', 'req-race-v2-v3'), { status: 409 });
  assert.equal(await ChatMessage.countDocuments({ sessionId: session._id, role: 'assistant', answerStatus: 'answered' }), 0);
  mock.restoreAll();

  // 3. Superseded-version cleanup cannot delete active version, and failed cleanup is recoverable
  const currentDoc = await Document.findById(documentId);
  const activeId = currentDoc!.activeVersionId!;
  await cleanupSupersededVersion(new mongoose.Types.ObjectId(ownerId), new mongoose.Types.ObjectId(documentId), activeId);
  assert.equal(await DocumentChunk.countDocuments({ versionId: activeId }), 1);

  // 4. Deletion during replacement extraction leaves zero orphaned pages/versions
  const v4Res = await replaceReq(documentId, await createPdf('V4 deleted mid-extraction'));
  assert.equal(v4Res.status, 202);
  await deleteDocument(ownerId, documentId);
  await processNextDocument();
  assert.equal(await DocumentPage.countDocuments({ documentId }), 0);
  assert.equal(await DocumentVersion.countDocuments({ documentId }), 0);
  assert.equal(await Document.countDocuments({ _id: documentId }), 0);
  assert.ok(v1Id);
});

test('failed superseded cleanup keeps V2 active, V1 excluded, and recovers via recoverInterruptedDeletions', async () => {
  const { documentId, versionId: v1Id } = await uploadAndActivate('Cleanup Fail', 'V1 old text');
  const repRes = await replaceReq(documentId, await createPdf('V2 new text'));
  assert.equal(repRes.status, 202);
  const { versionId: v2Id } = (await repRes.json() as { data: { versionId: string } }).data;
  assert.equal(await processNextDocument(), true);

  mockAtlasForCollection(true);
  mock.method(lifecycleDependencies, 'deleteStoredPdf', async () => {
    throw new Error('Simulated GridFS hiccup during superseded cleanup');
  });
  assert.equal(await processNextIndexing(), true);

  // V2 is active despite GridFS cleanup failure; V1 is superseded and excluded from retrieval
  assert.equal(String((await Document.findById(documentId))?.activeVersionId), v2Id);
  assert.equal((await DocumentVersion.findById(v1Id))?.status, 'superseded');
  assert.ok((await DocumentVersion.findById(v1Id))?.gridFsFileId);
  const res = await retrieve(ownerId, { query: 'text', documentIds: [documentId], limit: 8 });
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].versionId, v2Id);

  // Restore storage and run recovery -> V1 GridFS/chunks/pages cleaned while V2 remains untouched
  mock.restoreAll();
  await recoverInterruptedDeletions();
  assert.equal((await DocumentVersion.findById(v1Id))?.gridFsFileId, null);
  assert.equal(await DocumentChunk.countDocuments({ versionId: v1Id }), 0);
  assert.equal(await DocumentChunk.countDocuments({ versionId: v2Id }), 1);

  await deleteDocument(ownerId, documentId);
});
