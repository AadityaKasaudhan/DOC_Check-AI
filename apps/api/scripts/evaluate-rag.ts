import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { Server } from 'node:http';
import mongoose from 'mongoose';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { env, getServerSecrets } from '../src/config/env.js';
import { User } from '../src/models/user.model.js';
import { Document } from '../src/models/document.model.js';
import { DocumentVersion } from '../src/models/document-version.model.js';
import { DocumentPage } from '../src/models/document-page.model.js';
import { DocumentChunk } from '../src/models/document-chunk.model.js';
import { ChatSession } from '../src/models/chat-session.model.js';
import { ChatMessage } from '../src/models/chat-message.model.js';
import { normalizeQuote } from '../src/services/evidence.service.js';
import { prepareEvidence } from '../src/services/evidence.service.js';
import { ragDependencies } from '../src/services/rag.service.js';
import { generateJson } from '../src/services/groq.service.js';
import { retrieve } from '../src/services/retrieval.service.js';
import { stopEmbeddingWorker } from '../src/services/embedding.service.js';
import { app } from '../src/app.js';
import { ApiError } from '../src/utils/api-error.js';

// Explicit opt-in. This creates only synthetic users/documents, calls the real provider, and cleans its exact IDs.
if (!process.argv.includes('--live')) throw new Error('Pass --live to authorize synthetic Atlas/Groq evaluation');
let base = `http://127.0.0.1:${env.port}`;
let server: Server | undefined;
let retrievalTrace: { query: string; results: Awaited<ReturnType<typeof retrieve>>['results'] } | null = null;
let generationTrace: { stage: string; output: unknown }[] = [];
// Instrument the real retrieval call in this evaluation process; no provider/vector mocks.
ragDependencies.retrieve = async (userId, input) => {
  const result = await retrieve(userId, input); retrievalTrace = result; return result;
};
ragDependencies.generateJson = async (system, data, name, schema) => {
  const response = await generateJson(system, data, name, schema);
  const value = response.value as Record<string, unknown> | null;
  const allowed = name === 'evidence_check' ? ['supported'] : ['status', 'answer', 'citations', 'calculations'];
  generationTrace.push({ stage: name, output: value && typeof value === 'object' ?
    Object.fromEntries(allowed.filter((key) => key in value).map((key) => [key, value[key]])) : null });
  return response;
};
const runId = randomUUID().replaceAll('-', '').slice(0, 12);
const emails = [`phase05-${runId}-a@example.invalid`, `phase05-${runId}-b@example.invalid`];
const password = randomBytes(24).toString('hex');
const output = new URL('../../../docs/rag-evaluation-results.json', import.meta.url);
const dataset = JSON.parse(await readFile(new URL('../../../docs/rag-evaluation.json', import.meta.url), 'utf8'));
const prior = JSON.parse(await readFile(new URL('../../../docs/retrieval-evaluation.json', import.meta.url), 'utf8'));
type EvalDocument = { key: string; title: string; pages: string[]; owner?: string };
type EvalQuery = { id: string; category: string; question: string; scope: string[]; expectedStatus: string; expectedPatterns: string[];
  forbiddenPatterns?: string[]; continue?: string; evidence: { document: string; page: number; text: string }[] };
type Source = { chunkId: string; documentId: string; versionId: string; pageNumber: number; text: string; score: number };
const fixtures: EvalDocument[] = [...prior.documents.filter((item: EvalDocument) => item.key !== 'old-policy'), ...dataset.additionalDocuments];
fixtures.find((item) => item.key === 'policy')!.pages[1] += ' Public holidays are additional to annual leave.';
const documents = new Map<string, { documentId: string; versionId: string }>();
const sessions = new Map<string, string>();
const users: { id: string; cookie: string }[] = [];
const report: Record<string, unknown> = { runId, createdAt: new Date().toISOString(), model: env.groqModel,
  tests: [], cleanup: null, limitations: 'Synthetic corpus only. Pattern checks are supplemented by manual review; they are not general semantic correctness proofs.' };
const results: Record<string, unknown>[] = [];
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function api(path: string, cookie?: string, method = 'GET', body?: unknown) {
  const response = await fetch(base + '/api' + path, { method, headers: { origin: env.frontendUrl,
    ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
  body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(390_000) });
  const data = await response.json();
  return { status: response.status, data: data.data, errorCode: data.error?.code };
}
async function pdf(fixture: EvalDocument) {
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const source of fixture.pages) {
    const page = doc.addPage();
    source.replaceAll('₹', 'INR ').split('\n').forEach((line, row) => {
      if (line.includes('|')) line.split('|').forEach((cell, column) => page.drawText(cell.trim(), { x: 40 + column * 160, y: 720 - row * 22, font, size: 11 }));
      else page.drawText(line, { x: 40, y: 720 - row * 40, font, size: 10, maxWidth: 520, lineHeight: 14 });
    });
  }
  return doc.save();
}
try {
  await mongoose.connect(getServerSecrets().mongodbUri, { serverSelectionTimeoutMS: 5000 });
  await writeFile(output, JSON.stringify({ ...report, status: 'running', syntheticEmails: emails }, null, 2) + '\n');
  assert.equal((await fetch(base + '/api/ready')).status, 200, 'Start the normal API/document worker first');
  server = app.listen(0); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  for (let i = 0; i < 2; i++) {
    const res = await fetch(base + '/api/auth/register', { method: 'POST', headers: { origin: env.frontendUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ name: `Phase05 synthetic ${i}`, email: emails[i], password }) });
    assert.equal(res.status, 201, 'Synthetic registration failed');
    const data = await res.json(); const cookie = res.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
    assert.ok(await User.exists({ _id: data.data.user.id, email: emails[i] }), 'API/cleanup database mismatch');
    users.push({ id: data.data.user.id, cookie });
  }
  report.provider = await api('/chat/availability', users[0].cookie);
  assert.equal((report.provider as { data: { available: boolean } }).data.available, true, 'Groq unavailable');
  for (const fixture of fixtures) {
    const account = users[fixture.owner === 'B' ? 1 : 0];
    const form = new FormData(); form.append('file', new Blob([Uint8Array.from(await pdf(fixture))], { type: 'application/pdf' }), `${fixture.key}-${runId}.pdf`);
    form.append('title', `${fixture.title} (${runId})`);
    const upload = await api('/documents', account.cookie, 'POST', form); assert.equal(upload.status, 202);
    documents.set(fixture.key, upload.data);
    let status = '';
    for (let n = 0; n < 180; n++) {
      const state = await api(`/documents/${upload.data.documentId}/status`, account.cookie); status = state.data.status;
      if (['ready', 'failed'].includes(status)) break;
      await delay(1000);
    }
    assert.equal(status, 'ready', `Synthetic ${fixture.key} did not become ready`);
    console.log(JSON.stringify({ uploaded: fixture.key, status }));
    report.uploads = [...documents.entries()].map(([key, ids]) => ({ key, ...ids }));
    await writeFile(output, JSON.stringify({ ...report, tests: results, status: 'running', syntheticEmails: emails }, null, 2) + '\n');
  }
  for (const example of dataset.queries as EvalQuery[]) {
    const scope = example.scope.map((key) => documents.get(key)!.documentId);
    let id = example.continue ? sessions.get(example.continue) : undefined;
    if (!id) { const created = await api('/chat/sessions', users[0].cookie, 'POST', { scopeMode: 'selected', selectedDocumentIds: scope }); assert.equal(created.status, 201); id = created.data.session.id; }
    sessions.set(example.id, id!);
    retrievalTrace = null; generationTrace = [];
    const start = Date.now();
    const answer = await api(`/chat/sessions/${id}/messages`, users[0].cookie, 'POST', { question: example.question, requestId: randomUUID() });
    const latencyMs = Date.now() - start;
    const trace = retrievalTrace as { query: string; results: Awaited<ReturnType<typeof retrieve>>['results'] } | null;
    const retrieved = trace?.results ?? [];
    const message = answer.data?.message;
    const citations = message?.citations ?? [];
    let validCitations = 0;
    let validQuotes = 0;
    for (const citation of citations) {
      const chunk = await DocumentChunk.findOne({ _id: citation.chunkId, userId: users[0].id,
        documentId: citation.documentId, versionId: citation.versionId, pageNumber: citation.pageNumber });
      if (chunk) validCitations++;
      if (chunk && normalizeQuote(chunk.text).includes(normalizeQuote(citation.excerpt))) validQuotes++;
      const source = await api(`/chat/sessions/${id}/messages/${message.id}/citations/${citation.citationId}`, users[0].cookie);
      assert.equal(source.status, 200);
      const pdfResponse = await fetch(base + source.data.fileUrl.split('#')[0], { headers: { cookie: users[0].cookie } });
      assert.equal(pdfResponse.status, 200); await pdfResponse.arrayBuffer();
    }
    const expectedEvidence = example.evidence.map((expected) => ({ ...expected, retrieved: retrieved.some((source) =>
      source.documentId === documents.get(expected.document)?.documentId && source.pageNumber === expected.page && source.text.includes(expected.text)) }));
    const passed = answer.status === 200 && message.answerStatus === example.expectedStatus &&
      example.expectedPatterns.every((pattern) => new RegExp(pattern, 'i').test(message.content)) &&
      !(example.forbiddenPatterns ?? []).some((pattern) => new RegExp(pattern, 'i').test(message.content)) &&
      validCitations === citations.length && validQuotes === citations.length;
    results.push({ id: example.id, category: example.category, question: example.question, expectedStatus: example.expectedStatus,
      expectedPatterns: example.expectedPatterns, expectedEvidence, retrieved,
      retrievalQuery: trace?.query ?? null, selectedEvidence: trace ? prepareEvidence(trace.query, trace.results) : [], httpStatus: answer.status,
      answerStatus: message?.answerStatus ?? null, answer: message?.content ?? null, citations, generationTrace,
      citationCount: citations.length, validCitations, validQuotes, latencyMs, usage: message?.usage ?? null,
      passed, failureReason: passed ? null : answer.errorCode ?? 'Expected status/answer pattern/provenance did not match' });
    console.log(JSON.stringify({ example: example.id, status: message?.answerStatus, passed, latencyMs }));
    await writeFile(output, JSON.stringify({ ...report, tests: results, status: 'running', syntheticEmails: emails }, null, 2) + '\n');
    await delay(6500); // Stay below the default 10 questions/user/minute.
  }
  const aSession = sessions.get('leave')!;
  const bDoc = documents.get('private')!;
  const forbiddenScope = await api('/chat/sessions', users[0].cookie, 'POST', { scopeMode: 'selected', selectedDocumentIds: [bDoc.documentId] });
  const foreignSession = await api(`/chat/sessions/${aSession}`, users[1].cookie);
  const foreignMessages = await api(`/chat/sessions/${aSession}/messages`, users[1].cookie);
  const foreignDelete = await api(`/chat/sessions/${aSession}`, users[1].cookie, 'DELETE');
  const globalSearch = await api('/retrieval/search', users[0].cookie, 'POST', { query: 'COBALT ORCHID private project code', limit: 8 });
  report.isolation = { forbiddenScope: forbiddenScope.status, foreignSession: foreignSession.status,
    foreignMessages: foreignMessages.status, foreignDelete: foreignDelete.status,
    leakedPassages: globalSearch.data.results.filter((item: Source) => item.documentId === bDoc.documentId).length };
  assert.deepEqual([forbiddenScope.status, foreignSession.status, foreignMessages.status, foreignDelete.status], [404, 404, 404, 404]);
  const invalidated = documents.get('policy')!;
  await Document.updateOne({ _id: invalidated.documentId, userId: users[0].id }, { activeVersionId: null });
  const staleHistory = await api(`/chat/sessions/${aSession}/messages`, users[0].cookie);
  report.inactiveHistoryHidden = staleHistory.data.messages.every((item: { answerStatus: string }) => item.answerStatus === 'invalidated');
  assert.equal(report.inactiveHistoryHidden, true);
} catch (error) {
  report.failure = error instanceof ApiError ? { code: error.code, message: error.message } : { name: (error as Error).name, message: 'Live evaluation stopped; see preceding synthetic checkpoint.' };
  process.exitCode = 1;
} finally {
  report.tests = results;
  if (results.length !== dataset.queries.length || results.some((item) => !item.passed)) process.exitCode = 1;
  const answerable = results.filter((item) => item.expectedStatus !== 'insufficient_evidence');
  const unanswerable = results.filter((item) => item.expectedStatus === 'insufficient_evidence');
  const totalCitations = results.reduce((sum, item) => sum + Number(item.citationCount), 0);
  report.metrics = { examples: results.length, patternAndProvenancePasses: results.filter((item) => item.passed).length,
    retrievalRecallAtK: answerable.length ? answerable.filter((item) => (item.expectedEvidence as { retrieved: boolean }[]).every((expected) => expected.retrieved)).length / answerable.length : null,
    k: env.ragTopK, answerCorrectnessRate: results.length ? results.filter((item) => item.passed).length / results.length : null,
    citationValidityRate: totalCitations ? results.reduce((sum, item) => sum + Number(item.validCitations), 0) / totalCitations : null,
    quotationAccuracy: totalCitations ? results.reduce((sum, item) => sum + Number(item.validQuotes), 0) / totalCitations : null,
    unsupportedAbstentionRate: unanswerable.length ? unanswerable.filter((item) => item.answerStatus === 'insufficient_evidence').length / unanswerable.length : null,
    falseAbstentionRate: answerable.length ? answerable.filter((item) => item.answerStatus === 'insufficient_evidence').length / answerable.length : null };
  if (mongoose.connection.readyState === 1) {
    const owned = await User.find({ email: { $in: emails } }); const ids = owned.map((user) => user._id);
    const versions = await DocumentVersion.find({ userId: { $in: ids } });
    if (versions.some((version) => !['ready', 'failed', 'extracted'].includes(version.status))) {
      report.cleanup = { complete: false, reason: 'An exact synthetic version is still processing; cleanup deferred', syntheticEmails: emails };
      process.exitCode = 1;
    } else {
      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: env.gridFsBucketName });
      for (const version of versions) if (version.gridFsFileId) await bucket.delete(version.gridFsFileId);
      for (const model of [ChatMessage, ChatSession, DocumentChunk, DocumentPage, DocumentVersion, Document] as mongoose.Model<unknown>[]) {
        await model.deleteMany({ userId: { $in: ids } });
      }
      await User.deleteMany({ _id: { $in: ids }, email: { $in: emails } });
      const remaining = await User.countDocuments({ email: { $in: emails } }) + await Document.countDocuments({ userId: { $in: ids } }) +
        await ChatMessage.countDocuments({ userId: { $in: ids } }) + await ChatSession.countDocuments({ userId: { $in: ids } }) +
        await DocumentVersion.countDocuments({ userId: { $in: ids } }) + await DocumentPage.countDocuments({ userId: { $in: ids } }) + await DocumentChunk.countDocuments({ userId: { $in: ids } });
      report.cleanup = { complete: remaining === 0, remaining };
    }
  }
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  if (server) { server.close(); await once(server, 'close'); }
  stopEmbeddingWorker();
  await mongoose.disconnect();
  console.log(JSON.stringify({ metrics: report.metrics, cleanup: report.cleanup, failure: report.failure ?? null }));
}
