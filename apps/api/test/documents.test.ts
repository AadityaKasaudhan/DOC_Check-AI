import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { app } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { Document } from '../src/models/document.model.js';
import { DocumentPage } from '../src/models/document-page.model.js';
import { DocumentVersion } from '../src/models/document-version.model.js';
import { User } from '../src/models/user.model.js';
import { processNextDocument, recoverInterruptedDocuments, startDocumentProcessor } from '../src/services/document-ingestion.service.js';

let mongo: MongoMemoryServer;
let server: Server;
let baseUrl: string;
let ownerCookie: string;
let otherCookie: string;
let pdfBytes: Uint8Array;
let documentId: string;
let otherDocumentId: string;

async function processUntil(versionId: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const version = await DocumentVersion.findById(versionId);
    if (version && !['pending', 'processing'].includes(version.status)) return;
    assert.equal(await processNextDocument(), true);
  }
  assert.fail('Document did not finish processing');
}

async function createTextPdf(text: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText(text, { x: 50, y: 700, font, size: 12 });
  return pdf.save();
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'isolated-document-test-secret-at-least-32-chars';
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  await connectDatabase(mongo.getUri());
  await Promise.all([User.init(), Document.init(), DocumentVersion.init(), DocumentPage.init()]);
  const first = await User.create({ name: 'Owner', email: 'owner@example.com', passwordHash: 'test-only' });
  const second = await User.create({ name: 'Other', email: 'other@example.com', passwordHash: 'test-only' });
  const secret = process.env.JWT_SECRET;
  ownerCookie = `doclens_session=${jwt.sign({}, secret, { algorithm: 'HS256', subject: first.id as string, expiresIn: '1h' })}`;
  otherCookie = `doclens_session=${jwt.sign({}, secret, { algorithm: 'HS256', subject: second.id as string, expiresIn: '1h' })}`;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page1 = pdf.addPage();
  page1.drawText('Quarterly report overview', { x: 50, y: 730, font, size: 12 });
  const page2 = pdf.addPage();
  const table = [
    ['Item', 'Revenue', 'Margin'],
    ['Alpha', '$1,200', '12%'],
    ['Beta', '$2,500', '25%'],
  ];
  table.forEach((row, rowIndex) => row.forEach((value, column) => {
    page2.drawText(value, { x: 50 + column * 150, y: 700 - rowIndex * 22, font, size: 12 });
  }));
  pdfBytes = await pdf.save();
  server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) { server.close(); await once(server, 'close'); }
  await disconnectDatabase();
  if (mongo) await mongo.stop();
  delete process.env.MONGODB_URI;
  delete process.env.JWT_SECRET;
});

function upload(bytes: Uint8Array, cookie: string | null = ownerCookie, fileName = 'report.pdf', mime = 'application/pdf') {
  const form = new FormData();
  form.append('file', new Blob([Uint8Array.from(bytes)], { type: mime }), fileName);
  form.append('title', 'Quarterly Report');
  return fetch(`${baseUrl}/api/documents`, {
    method: 'POST', headers: { origin: env.frontendUrl, ...(cookie ? { cookie } : {}) }, body: form,
  });
}

test('unauthenticated upload is rejected before storage', async () => {
  const response = await upload(pdfBytes, null);
  assert.equal(response.status, 401);
  assert.equal(await Document.countDocuments(), 0);
});

test('rejects bad MIME, bad extension, incorrect signature, and empty PDF', async () => {
  assert.equal((await upload(pdfBytes, ownerCookie, 'report.txt', 'text/plain')).status, 415);
  assert.equal((await upload(pdfBytes, ownerCookie, 'report.txt')).status, 415);
  assert.equal((await upload(new TextEncoder().encode('not a PDF'), ownerCookie)).status, 415);
  assert.equal((await upload(new Uint8Array(), ownerCookie)).status, 400);
  assert.equal(await Document.countDocuments(), 0);
});

test('uploads PDF, stores original in GridFS, and reserves pending version', async () => {
  const response = await upload(pdfBytes);
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.data.status, 'pending');
  documentId = body.data.documentId;
  const document = await Document.findById(documentId);
  const version = await DocumentVersion.findById(body.data.versionId);
  assert.ok(document && version?.gridFsFileId);
  assert.equal(document.activeVersionId, null);
  assert.equal(version.versionNumber, 1);
  assert.equal(version.fileSize, pdfBytes.length);
  assert.match(version.fileHash, /^[a-f0-9]{64}$/);
  const file = await mongoose.connection.db!.collection('documents.files').findOne({ _id: version.gridFsFileId });
  assert.equal(file?.metadata?.documentId, documentId);
});

test('duplicate upload is rejected even when simultaneous', async () => {
  const responses = await Promise.all([upload(pdfBytes), upload(pdfBytes)]);
  assert.deepEqual(responses.map((response) => response.status), [409, 409]);
  assert.equal(await Document.countDocuments(), 1);
  assert.equal(await DocumentVersion.countDocuments(), 1);
});

test('two simultaneous uploads of new identical bytes reserve only one version', async () => {
  const bytes = await createTextPdf('Concurrent unique report');
  const responses = await Promise.all([upload(bytes, ownerCookie, 'concurrent.pdf'), upload(bytes, ownerCookie, 'concurrent.pdf')]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [202, 409]);
  const accepted = responses.find((response) => response.status === 202);
  assert.ok(accepted);
  const ids = (await accepted.json()).data;
  assert.equal(await DocumentVersion.countDocuments({ documentId: ids.documentId }), 1);
});

test('same bytes are allowed for another user without leaking owner metadata', async () => {
  const response = await upload(pdfBytes, otherCookie);
  assert.equal(response.status, 202);
  otherDocumentId = (await response.json()).data.documentId;
  const list = await fetch(`${baseUrl}/api/documents`, { headers: { cookie: ownerCookie } });
  const own = (await list.json()).data.documents;
  assert.equal(own.length, 2);
  assert.ok(own.some((document: { id: string }) => document.id === documentId));
  assert.ok(own.every((document: { id: string }) => document.id !== otherDocumentId));
});

test('worker extracts original page numbers and structured numeric table', async () => {
  const versionId = (await Document.findById(documentId))?.latestVersionId;
  assert.ok(versionId);
  await processUntil(versionId.toString());
  const detail = await fetch(`${baseUrl}/api/documents/${documentId}`, { headers: { cookie: ownerCookie } });
  const data = (await detail.json()).data;
  assert.equal(data.version.status, 'extracted', JSON.stringify(data.version));
  assert.equal(data.version.pageCount, 2);
  assert.equal(data.version.pagesProcessed, 2);
  assert.equal(data.document.status, 'extracted');
  const page1 = await DocumentPage.findOne({ documentId, pageNumber: 1 });
  const page2 = await DocumentPage.findOne({ documentId, pageNumber: 2 });
  assert.match(page1?.text ?? '', /Quarterly report overview/);
  assert.equal(page2?.hasTables, true);
  assert.deepEqual(page2?.tables[0].headers, ['Item', 'Revenue', 'Margin']);
  assert.deepEqual(page2?.tables[0].rows, [['Alpha', '$1,200', '12%'], ['Beta', '$2,500', '25%']]);
  assert.equal((await Document.findById(documentId))?.activeVersionId, null);
});

test('owner can stream PDF and view extracted page; other user receives 404', async () => {
  const file = await fetch(`${baseUrl}/api/documents/${documentId}/file`, { headers: { cookie: ownerCookie } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.match(file.headers.get('content-disposition') ?? '', /^inline/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(pdfBytes));
  const download = await fetch(`${baseUrl}/api/documents/${documentId}/file?download=1`, { headers: { cookie: ownerCookie } });
  assert.match(download.headers.get('content-disposition') ?? '', /^attachment/);
  const page = await fetch(`${baseUrl}/api/documents/${documentId}/pages/2`, { headers: { cookie: ownerCookie } });
  assert.equal(page.status, 200);
  assert.equal((await page.json()).data.tables[0].rows[0][1], '$1,200');
  for (const path of ['', '/status', '/file', '/pages/2']) {
    const denied = await fetch(`${baseUrl}/api/documents/${documentId}${path}`, { headers: { cookie: otherCookie } });
    assert.equal(denied.status, 404);
  }
});

test('invalid IDs and unauthorized page access return 404', async () => {
  const invalid = await fetch(`${baseUrl}/api/documents/not-an-id`, { headers: { cookie: ownerCookie } });
  assert.equal(invalid.status, 404);
  const page = await fetch(`${baseUrl}/api/documents/${documentId}/pages/0`, { headers: { cookie: ownerCookie } });
  assert.equal(page.status, 404);
  const otherPage = await fetch(`${baseUrl}/api/documents/${otherDocumentId}/pages/1`, { headers: { cookie: ownerCookie } });
  assert.equal(otherPage.status, 404);
});

test('list pagination, status, and bad origin are enforced', async () => {
  const listed = await fetch(`${baseUrl}/api/documents?page=1&limit=1&sort=oldest`, { headers: { cookie: ownerCookie } });
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).data.documents.length, 1);
  const status = await fetch(`${baseUrl}/api/documents/${documentId}/status`, { headers: { cookie: ownerCookie } });
  assert.equal((await status.json()).data.status, 'extracted');
  const invalidPage = await fetch(`${baseUrl}/api/documents?page=0`, { headers: { cookie: ownerCookie } });
  assert.equal(invalidPage.status, 400);
  const denied = await fetch(`${baseUrl}/api/documents`, { method: 'POST', headers: { cookie: ownerCookie, origin: 'https://attacker.example' } });
  assert.equal(denied.status, 403);
  const unauthenticated = await fetch(`${baseUrl}/api/documents`);
  assert.equal(unauthenticated.status, 401);
});

test('multiple uploaded files and invalid title are rejected without records', async () => {
  const beforeCount = await Document.countDocuments();
  const form = new FormData();
  form.append('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'a.pdf');
  form.append('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'b.pdf');
  const multiple = await fetch(`${baseUrl}/api/documents`, { method: 'POST', headers: { cookie: ownerCookie, origin: env.frontendUrl }, body: form });
  assert.equal(multiple.status, 400);
  const badTitle = new FormData();
  badTitle.append('file', new Blob([Uint8Array.from(await createTextPdf('Title test'))], { type: 'application/pdf' }), 'title.pdf');
  badTitle.append('title', ' ');
  const invalid = await fetch(`${baseUrl}/api/documents`, { method: 'POST', headers: { cookie: ownerCookie, origin: env.frontendUrl }, body: badTitle });
  assert.equal(invalid.status, 400);
  assert.equal(await Document.countDocuments(), beforeCount);
});

test('oversized PDF upload is rejected with 413', async () => {
  const bytes = new Uint8Array(env.maxUploadBytes + 1);
  bytes.set(new TextEncoder().encode('%PDF-'));
  const response = await upload(bytes, ownerCookie, 'large.pdf');
  assert.equal(response.status, 413);
});

test('configured document and storage quotas reject uploads', async () => {
  const bytes = await createTextPdf('Quota test report');
  const owner = (await User.findOne({ email: 'owner@example.com' }))!;
  const oldCount = env.maxDocumentsPerUser;
  const oldStorage = env.maxStorageBytesPerUser;
  try {
    env.maxDocumentsPerUser = await Document.countDocuments({ userId: owner._id, status: { $ne: 'failed' } });
    assert.equal((await upload(bytes, ownerCookie, 'quota.pdf')).status, 429);
    env.maxDocumentsPerUser = oldCount;
    env.maxStorageBytesPerUser = 1;
    assert.equal((await upload(bytes, ownerCookie, 'quota.pdf')).status, 429);
  } finally {
    env.maxDocumentsPerUser = oldCount;
    env.maxStorageBytesPerUser = oldStorage;
  }
});

test('a mixed text and blank-page PDF retains warning and page provenance', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('Extractable first page content', { x: 50, y: 700, font });
  pdf.addPage();
  const response = await upload(await pdf.save(), ownerCookie, 'mixed.pdf');
  assert.equal(response.status, 202);
  const ids = (await response.json()).data;
  await processUntil(ids.versionId);
  const version = await DocumentVersion.findById(ids.versionId);
  const second = await DocumentPage.findOne({ versionId: ids.versionId, pageNumber: 2 });
  assert.equal(version?.status, 'extracted');
  assert.ok(second?.extractionWarnings.some((warning) => warning.includes('scanned')));
});

test('configured PDF page limit fails safely', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage(); pdf.addPage();
  const response = await upload(await pdf.save(), ownerCookie, 'page-limit.pdf');
  assert.equal(response.status, 202);
  const ids = (await response.json()).data;
  const oldLimit = env.maxPdfPages;
  try {
    env.maxPdfPages = 1;
    await processUntil(ids.versionId);
  } finally { env.maxPdfPages = oldLimit; }
  const version = await DocumentVersion.findById(ids.versionId);
  assert.equal(version?.status, 'failed');
  assert.equal(version?.errorCode, 'PAGE_LIMIT');
  assert.equal(await DocumentPage.countDocuments({ versionId: ids.versionId }), 0);
});

test('stale processing is recovered as failed and original storage is cleaned', async () => {
  const response = await upload(await createTextPdf('Interrupted job'), ownerCookie, 'interrupted.pdf');
  assert.equal(response.status, 202);
  const ids = (await response.json()).data;
  const version = await DocumentVersion.findById(ids.versionId);
  assert.ok(version?.gridFsFileId);
  const fileId = version.gridFsFileId;
  await DocumentVersion.updateOne({ _id: version._id }, { status: 'processing', processingStartedAt: new Date(0) });
  await recoverInterruptedDocuments();
  const recovered = await DocumentVersion.findById(ids.versionId);
  assert.equal(recovered?.status, 'failed');
  assert.equal(await mongoose.connection.db!.collection('documents.files').countDocuments({ _id: fileId }), 0);
});

test('corrupt PDF fails processing and cleans GridFS and partial pages', async () => {
  const corrupt = new TextEncoder().encode('%PDF-not-really-a-pdf');
  const response = await upload(corrupt, ownerCookie, 'corrupt.pdf');
  assert.equal(response.status, 202);
  const ids = (await response.json()).data;
  const versionBefore = await DocumentVersion.findById(ids.versionId);
  assert.ok(versionBefore);
  await DocumentPage.create({
    userId: versionBefore.userId, documentId: versionBefore.documentId, versionId: versionBefore._id,
    pageNumber: 1, text: 'partial content', characterCount: 15, hasTables: false,
  });
  await processUntil(ids.versionId);
  const version = await DocumentVersion.findById(ids.versionId);
  assert.equal(version?.status, 'failed');
  assert.equal(version?.gridFsFileId, null);
  assert.equal(await DocumentPage.countDocuments({ versionId: ids.versionId }), 0);
});

test('image-only PDF fails with explicit OCR limitation', async () => {
  const blank = await PDFDocument.create();
  blank.addPage();
  const response = await upload(await blank.save(), ownerCookie, 'scanned.pdf');
  assert.equal(response.status, 202);
  const ids = (await response.json()).data;
  await processUntil(ids.versionId);
  const version = await DocumentVersion.findById(ids.versionId);
  assert.equal(version?.status, 'failed');
  assert.equal(version?.errorCode, 'SCANNED_PDF');
  assert.equal(await DocumentPage.countDocuments({ versionId: ids.versionId }), 0);
});

test('failed file may be re-uploaded without a stale duplicate reservation', async () => {
  const response = await upload(new TextEncoder().encode('%PDF-not-really-a-pdf'), ownerCookie, 'corrupt.pdf');
  assert.equal(response.status, 202);
  const ids = (await response.json()).data;
  await processUntil(ids.versionId);
  assert.equal((await DocumentVersion.findById(ids.versionId))?.status, 'failed');
});

test('background processor respects configured local concurrency', async () => {
  const createManyPages = async (label: string) => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let index = 0; index < 20; index += 1) {
      pdf.addPage().drawText(`${label} page ${index + 1}`, { x: 50, y: 700, font });
    }
    return pdf.save();
  };
  const first = await upload(await createManyPages('Concurrent A'), ownerCookie, 'a.pdf');
  const second = await upload(await createManyPages('Concurrent B'), ownerCookie, 'b.pdf');
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  const ids = [(await first.json()).data.versionId, (await second.json()).data.versionId];
  const oldConcurrency = env.maxConcurrentDocumentJobs;
  env.maxConcurrentDocumentJobs = 1;
  const stop = startDocumentProcessor();
  let maximumActive = 0;
  try {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const versions = await DocumentVersion.find({ _id: { $in: ids } });
      maximumActive = Math.max(maximumActive, versions.filter((version) => version.status === 'processing').length);
      if (versions.every((version) => version.status === 'extracted')) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const finished = await DocumentVersion.find({ _id: { $in: ids } });
    assert.ok(finished.every((version) => version.status === 'extracted'));
    assert.ok(maximumActive <= 1);
  } finally {
    await stop();
    env.maxConcurrentDocumentJobs = oldConcurrency;
  }
});

test('upload-specific rate limit returns 429', async () => {
  let limited = false;
  const bad = new TextEncoder().encode('not a PDF');
  for (let attempt = 0; attempt < 42; attempt += 1) {
    const response = await upload(bad, ownerCookie, `bad-${attempt}.pdf`);
    if (response.status === 429) { limited = true; break; }
  }
  assert.equal(limited, true);
});
