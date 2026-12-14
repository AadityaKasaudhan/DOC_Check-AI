import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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
import { compatibleHistory, chatDependencies, sendQuestion } from '../src/services/chat.service.js';
import { processNextIndexing } from '../src/services/document-indexing.service.js';
import { processNextDocument } from '../src/services/document-ingestion.service.js';
import {
  DELETED_SOURCE_PLACEHOLDER,
  deleteDocument,
  lifecycleDependencies,
  recoverInterruptedDeletions,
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

async function createReadyFixture(userId: string, title: string, content: string, extraOldVersion = false) {
  const doc = await Document.create({ userId, title, originalFileName: `${title}.pdf`, status: 'ready' });
  const db = mongoose.connection.db!;
  const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: env.gridFsBucketName });

  const uploadGridFs = async (label: string) => {
    const fileId = new mongoose.Types.ObjectId();
    const stream = bucket.openUploadStreamWithId(fileId, `${title}.pdf`, {
      metadata: { userId, documentId: String(doc._id), versionId: label },
    });
    stream.end(Buffer.from(`%PDF-1.4\n% ${label}\n`));
    await once(stream, 'finish');
    return fileId;
  };

  let v1Id: mongoose.Types.ObjectId | undefined;
  let v1FileId: mongoose.Types.ObjectId | undefined;
  if (extraOldVersion) {
    v1Id = new mongoose.Types.ObjectId();
    v1FileId = await uploadGridFs(String(v1Id));
    await DocumentVersion.create({
      _id: v1Id, userId, documentId: doc._id, versionNumber: 1, originalFileName: `${title}.pdf`,
      mimeType: 'application/pdf', fileSize: 120, fileHash: createHash('sha256').update(randomUUID()).digest('hex'),
      gridFsFileId: v1FileId, status: 'failed', pageCount: 1, pagesProcessed: 1,
    });
    await DocumentPage.create({ userId, documentId: doc._id, versionId: v1Id, pageNumber: 1, text: 'old v1', characterCount: 6 });
  }

  const verId = new mongoose.Types.ObjectId();
  const fileId = await uploadGridFs(String(verId));
  const ver = await DocumentVersion.create({
    _id: verId, userId, documentId: doc._id, versionNumber: extraOldVersion ? 2 : 1, originalFileName: `${title}.pdf`,
    mimeType: 'application/pdf', fileSize: 1024, fileHash: createHash('sha256').update(randomUUID()).digest('hex'),
    gridFsFileId: fileId, status: 'ready', pageCount: 1, pagesProcessed: 1, chunkCount: 1, embeddedChunkCount: 1,
    embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision, embeddingDimensions: 384,
  });
  await Document.updateOne({ _id: doc._id }, { activeVersionId: ver._id, latestVersionId: ver._id });
  await DocumentPage.create({ userId, documentId: doc._id, versionId: ver._id, pageNumber: 1, text: content, characterCount: content.length });
  const chunk = await DocumentChunk.create({
    userId, documentId: doc._id, versionId: ver._id, pageNumber: 1, chunkIndex: 0, chunkType: 'text',
    text: content, embeddingText: content, embedding: Array(384).fill(1 / Math.sqrt(384)),
    embeddingModel: env.embeddingModel, embeddingModelRevision: env.embeddingModelRevision, embeddingDimensions: 384,
    tokenCount: 24, contentHash: createHash('sha256').update(content).digest('hex'),
  });
  return { docId: String(doc._id), versionId: String(ver._id), fileId, v1Id, v1FileId, chunkId: String(chunk._id) };
}

async function deleteReq(documentId: string, cookie: string | null = ownerCookie, origin: string | null = env.frontendUrl) {
  return fetch(`${baseUrl}/api/documents/${documentId}`, {
    method: 'DELETE',
    headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
  });
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'isolated-deletion-test-secret-at-least-32-chars';
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), Document.init(), DocumentVersion.init(), DocumentPage.init(), DocumentChunk.init(), ChatSession.init(), ChatMessage.init()]);
  ownerId = String((await User.create({ name: 'Delete Owner', email: 'del-owner@example.invalid', passwordHash: 'test-only' }))._id);
  otherId = String((await User.create({ name: 'Delete Other', email: 'del-other@example.invalid', passwordHash: 'test-only' }))._id);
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

test('security gates: unauthenticated, missing/invalid origin, cross-user, invalid ID, and nonexistent ID', async () => {
  const fixture = await createReadyFixture(ownerId, 'Gate Policy', 'Secret policy text');

  assert.equal((await deleteReq(fixture.docId, null)).status, 401);
  assert.equal((await deleteReq(fixture.docId, ownerCookie, null)).status, 403);
  assert.equal((await deleteReq(fixture.docId, ownerCookie, 'https://evil.example')).status, 403);
  assert.equal((await deleteReq(fixture.docId, otherCookie)).status, 404);
  assert.equal((await deleteReq('not-an-object-id', ownerCookie)).status, 404);
  assert.equal((await deleteReq(new mongoose.Types.ObjectId().toString(), ownerCookie)).status, 404);

  assert.ok(await Document.exists({ _id: fixture.docId }));
  await deleteReq(fixture.docId, ownerCookie);
});

test('complete cleanup: deletes document, all versions, pages, chunks, GridFS files/chunks, and blocks preview/download', async () => {
  const fixture = await createReadyFixture(ownerId, 'Full Cleanup Doc', 'Confidential annual bonus is 15%.', true);
  const res = await deleteReq(fixture.docId);
  assert.equal(res.status, 200);
  const body = await res.json() as { success: boolean; data: { documentId: string; deleted: boolean } };
  assert.equal(body.success, true);
  assert.equal(body.data.deleted, true);

  assert.equal(await Document.countDocuments({ _id: fixture.docId }), 0);
  assert.equal(await DocumentVersion.countDocuments({ documentId: fixture.docId }), 0);
  assert.equal(await DocumentPage.countDocuments({ documentId: fixture.docId }), 0);
  assert.equal(await DocumentChunk.countDocuments({ documentId: fixture.docId }), 0);

  const db = mongoose.connection.db!;
  assert.equal(await db.collection(`${env.gridFsBucketName}.files`).countDocuments({ _id: { $in: [fixture.fileId, fixture.v1FileId!] } }), 0);
  assert.equal(await db.collection(`${env.gridFsBucketName}.chunks`).countDocuments({ files_id: { $in: [fixture.fileId, fixture.v1FileId!] } }), 0);

  for (const path of ['', '/status', '/file', '/pages/1']) {
    const getRes = await fetch(`${baseUrl}/api/documents/${fixture.docId}${path}`, { headers: { cookie: ownerCookie } });
    assert.equal(getRes.status, 404);
  }
});

test('retrieval and stale vector candidates: deleted document is excluded and stale Atlas hits are rejected', async () => {
  const fixture = await createReadyFixture(ownerId, 'Vector Doc', 'Unique retrieval phrase omega-99.');
  const db = mongoose.connection.db!;
  const docCol = db.collection(DocumentChunk.collection.name);
  mock.method(docCol, 'listSearchIndexes', () => ({ toArray: async () => [{ type: 'vectorSearch', queryable: true }] }));

  await deleteReq(fixture.docId);

  const afterDelete = await retrieve(ownerId, { query: 'omega-99', limit: 8 });
  assert.equal(afterDelete.results.length, 0);

  // Even if a stale vector hit were returned by Atlas for a document in deleting state, revalidation rejects it.
  const staleDoc = await createReadyFixture(ownerId, 'Stale Hit Doc', 'Stale phrase');
  await Document.updateOne({ _id: staleDoc.docId }, { status: 'deleting' });
  mock.method(DocumentChunk, 'aggregate', async () => [{
    _id: new mongoose.Types.ObjectId(staleDoc.chunkId),
    userId: new mongoose.Types.ObjectId(ownerId),
    documentId: new mongoose.Types.ObjectId(staleDoc.docId),
    versionId: new mongoose.Types.ObjectId(staleDoc.versionId),
    pageNumber: 1, chunkIndex: 0, chunkType: 'text',
    text: 'Stale phrase', contentHash: 'x'.repeat(64),
    embeddingModelRevision: env.embeddingModelRevision, score: 0.99,
  }]);
  const staleResult = await retrieve(ownerId, { query: 'Stale phrase', limit: 8 });
  assert.equal(staleResult.results.length, 0);
  await deleteDocument(ownerId, staleDoc.docId);
});

test('chat cleanup: redacts affected answers/citations, blocks citation endpoint, prevents history reuse, and keeps selected scope narrow', async () => {
  const docA = await createReadyFixture(ownerId, 'Doc A', 'Alpha entitlement is 25 days.');
  const docB = await createReadyFixture(ownerId, 'Doc B', 'Beta entitlement is 10 days.');

  const scopedSession = await ChatSession.create({ userId: ownerId, scopeMode: 'selected', selectedDocumentIds: [docA.docId] });
  const unrelatedSession = await ChatSession.create({ userId: ownerId, scopeMode: 'selected', selectedDocumentIds: [docB.docId] });

  const reqId = 'req-del-chat-1';
  await ChatMessage.create({
    userId: ownerId, sessionId: scopedSession._id, requestId: reqId, role: 'user',
    content: 'What is Alpha entitlement?', status: 'complete', scopeRevision: 0,
    sourceDependencies: [{ documentId: docA.docId, versionId: docA.versionId }],
  });
  const assistantMsg = await ChatMessage.create({
    userId: ownerId, sessionId: scopedSession._id, requestId: reqId, role: 'assistant',
    content: 'Alpha entitlement is 25 days [S1].', status: 'complete', answerStatus: 'answered', scopeRevision: 0,
    citations: [{
      citationId: 'S1', chunkId: docA.chunkId, documentId: docA.docId, versionId: docA.versionId,
      documentName: 'Doc A', versionNumber: 1, pageNumber: 1, excerpt: 'Alpha entitlement is 25 days.',
    }],
    sourceDependencies: [{ documentId: docA.docId, versionId: docA.versionId }],
  });

  const unrelatedReq = 'req-del-chat-2';
  await ChatMessage.create({
    userId: ownerId, sessionId: unrelatedSession._id, requestId: unrelatedReq, role: 'assistant',
    content: 'Beta entitlement is 10 days [S1].', status: 'complete', answerStatus: 'answered', scopeRevision: 0,
    citations: [{
      citationId: 'S1', chunkId: docB.chunkId, documentId: docB.docId, versionId: docB.versionId,
      documentName: 'Doc B', versionNumber: 1, pageNumber: 1, excerpt: 'Beta entitlement is 10 days.',
    }],
    sourceDependencies: [{ documentId: docB.docId, versionId: docB.versionId }],
  });

  assert.equal((await deleteReq(docA.docId)).status, 200);

  // Stored assistant message is physically redacted in DB.
  const persisted = await ChatMessage.findById(assistantMsg._id);
  assert.ok(persisted);
  assert.equal(persisted.content, DELETED_SOURCE_PLACEHOLDER);
  assert.equal(persisted.answerStatus, 'invalidated');
  assert.equal(persisted.citations.length, 0);
  assert.equal(persisted.sourceDependencies.length, 0);

  // Historical citation endpoint returns 404.
  const citRes = await fetch(`${baseUrl}/api/chat/sessions/${scopedSession._id}/messages/${assistantMsg._id}/citations/S1`, {
    headers: { cookie: ownerCookie },
  });
  assert.equal(citRes.status, 404);

  // Scope remains 'selected' with [] (never broadens to 'all' / docB).
  const updatedSession = await ChatSession.findById(scopedSession._id);
  assert.ok(updatedSession);
  assert.equal(updatedSession.scopeMode, 'selected');
  assert.equal(updatedSession.selectedDocumentIds.length, 0);
  assert.equal(updatedSession.scopeRevision, 1);
  const narrowed = await retrieve(ownerId, { query: 'Beta entitlement', documentIds: [], limit: 8 });
  assert.equal(narrowed.results.length, 0);

  // Deleted evidence is excluded from follow-up history.
  const history = await compatibleHistory(ownerId, updatedSession);
  assert.equal(history.length, 0);

  // Unrelated conversation and docB remain intact.
  const intactSession = await ChatSession.findById(unrelatedSession._id);
  assert.equal(intactSession?.selectedDocumentIds.length, 1);
  const intactMsg = await ChatMessage.findOne({ sessionId: unrelatedSession._id, role: 'assistant' });
  assert.equal(intactMsg?.answerStatus, 'answered');
  assert.equal(intactMsg?.citations.length, 1);

  await deleteReq(docB.docId);
});

test('deletion releases document quota for subsequent uploads', async () => {
  const prevLimit = env.maxDocumentsPerUser;
  env.maxDocumentsPerUser = 1;
  try {
    const pdf1 = await createPdf('Quota PDF One');
    const up1 = await uploadPdf(pdf1, 'Quota 1');
    assert.equal(up1.status, 202);
    const { documentId } = (await up1.json() as { data: { documentId: string } }).data;

    const pdf2 = await createPdf('Quota PDF Two');
    const blocked = await uploadPdf(pdf2, 'Quota 2');
    assert.equal(blocked.status, 429);

    assert.equal((await deleteReq(documentId)).status, 200);

    const allowed = await uploadPdf(pdf2, 'Quota 2');
    assert.equal(allowed.status, 202);
    const { documentId: doc2Id } = (await allowed.json() as { data: { documentId: string } }).data;
    await deleteReq(doc2Id);
  } finally {
    env.maxDocumentsPerUser = prevLimit;
  }
});

test('race safety: deleting during extraction, indexing, chat generation, and concurrent deletes', async () => {
  // 1. Delete while pending/extracting -> processNextDocument does not leave pages or reactivate.
  const pdf = await createPdf('Race extraction content');
  const up = await uploadPdf(pdf, 'Race Extract');
  assert.equal(up.status, 202);
  const { documentId: extractDocId } = (await up.json() as { data: { documentId: string } }).data;
  assert.equal((await deleteReq(extractDocId)).status, 200);
  await processNextDocument();
  assert.equal(await DocumentPage.countDocuments({ documentId: extractDocId }), 0);
  assert.equal(await Document.countDocuments({ _id: extractDocId }), 0);

  // 2. Delete during indexing -> lease loss cleans up chunks and does not reactivate.
  const idxDoc = await createReadyFixture(ownerId, 'Race Index', 'Indexing race content');
  await Document.updateOne({ _id: idxDoc.docId }, { status: 'extracted', activeVersionId: null });
  await DocumentVersion.updateOne({ _id: idxDoc.versionId }, { status: 'extracted', indexingAttempts: 0 });
  await DocumentChunk.deleteMany({ documentId: idxDoc.docId });
  // Simulate concurrent delete while indexing is claimed
  const indexingPromise = processNextIndexing();
  const deletePromise = deleteReq(idxDoc.docId);
  await Promise.all([indexingPromise, deletePromise]);
  assert.equal(await DocumentChunk.countDocuments({ documentId: idxDoc.docId }), 0);
  assert.equal(await Document.countDocuments({ _id: idxDoc.docId }), 0);

  // 3. Delete during chat generation -> stale answer is never persisted.
  const chatDoc = await createReadyFixture(ownerId, 'Race Chat', 'Chat race policy 42.');
  const chatSess = await ChatSession.create({ userId: ownerId, scopeMode: 'all' });
  mock.method(chatDependencies, 'answerQuestion', async () => {
    await deleteDocument(ownerId, chatDoc.docId);
    return {
      content: 'Policy is 42 [S1].', answerStatus: 'answered' as const,
      citations: [{
        citationId: 'S1', chunkId: chatDoc.chunkId, documentId: chatDoc.docId, versionId: chatDoc.versionId,
        documentName: 'Race Chat', versionNumber: 1, pageNumber: 1, excerpt: 'Chat race policy 42.',
      }],
      sourceDependencies: [{ documentId: chatDoc.docId, versionId: chatDoc.versionId }],
      model: 'mock', usage: null,
    };
  });
  await assert.rejects(() => sendQuestion(ownerId, String(chatSess._id), 'What is the policy?', 'req-race-chat-1'), { status: 409 });
  assert.equal(await ChatMessage.countDocuments({ sessionId: chatSess._id, role: 'assistant', answerStatus: 'answered' }), 0);

  // 4. Concurrent DELETE requests on the same document remain safe (200 or 404, never 500).
  const concDoc = await createReadyFixture(ownerId, 'Concurrent Delete', 'Concurrent text');
  const [r1, r2] = await Promise.all([deleteReq(concDoc.docId), deleteReq(concDoc.docId)]);
  assert.ok([200, 404].includes(r1.status) && [200, 404].includes(r2.status));
  assert.ok(r1.status === 200 || r2.status === 200);
  assert.equal(await Document.countDocuments({ _id: concDoc.docId }), 0);
});

test('partial cleanup failure keeps document inaccessible and recovers cleanly', async () => {
  const fixture = await createReadyFixture(ownerId, 'Partial Fail Doc', 'Sensitive partial text');
  mock.method(lifecycleDependencies, 'deleteStoredPdf', async () => {
    throw new Error('Simulated GridFS outage');
  });

  const failedRes = await deleteReq(fixture.docId);
  assert.equal(failedRes.status, 500);

  // Document remains in deleting state and is 404 on all endpoints + excluded from retrieval.
  const stuck = await Document.findById(fixture.docId);
  assert.equal(stuck?.status, 'deleting');
  assert.equal((await fetch(`${baseUrl}/api/documents/${fixture.docId}`, { headers: { cookie: ownerCookie } })).status, 404);
  assert.equal((await retrieve(ownerId, { query: 'Sensitive partial text', limit: 8 })).results.length, 0);

  // Restore storage and verify recovery removes everything cleanly.
  mock.restoreAll();
  await Document.updateOne({ _id: fixture.docId }, { deletionStartedAt: new Date(Date.now() - 120_000) });
  await recoverInterruptedDeletions();
  assert.equal(await Document.countDocuments({ _id: fixture.docId }), 0);
  assert.equal(await DocumentVersion.countDocuments({ documentId: fixture.docId }), 0);
  assert.equal(await DocumentChunk.countDocuments({ documentId: fixture.docId }), 0);
});
