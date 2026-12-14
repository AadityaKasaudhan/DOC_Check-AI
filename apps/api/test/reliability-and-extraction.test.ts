import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, afterEach, before, mock, test } from 'node:test';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { env } from '../src/config/env.js';
import { ChatSession } from '../src/models/chat-session.model.js';
import { User } from '../src/models/user.model.js';
import { chunkPages } from '../src/services/chunking.service.js';
import { chatDependencies, sendQuestion } from '../src/services/chat.service.js';
import { stopEmbeddingWorker } from '../src/services/embedding.service.js';
import { retrievalQuestion } from '../src/services/evidence.service.js';
import { extractPdf, type ExtractedPage } from '../src/services/pdf-extraction.service.js';
import { extractTables, groupTextRows } from '../src/services/table-extraction.service.js';
import { ApiError } from '../src/utils/api-error.js';

let mongo: MongoMemoryReplSet;
let ownerId: string;

before(async () => {
  process.env.JWT_SECRET = 'isolated-reliability-test-secret-at-least-32-chars';
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), ChatSession.init()]);
  ownerId = String((await User.create({ name: 'Rel Owner', email: 'rel-owner@example.invalid', passwordHash: 'test-only' }))._id);
});

afterEach(() => mock.restoreAll());

after(async () => {
  stopEmbeddingWorker();
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

async function extractAllPages(bytes: Uint8Array): Promise<ExtractedPage[]> {
  const pages: ExtractedPage[] = [];
  await extractPdf(bytes, 50, (p) => pages.push(p));
  return pages;
}

test('PDF table extraction: standard, 2-row, right-aligned numeric, empty cells, text-only, and prose exclusion', async () => {
  // 1. Right-aligned numeric table + 2-row table + empty cells
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);

  // Page 1: Right-aligned financial table with empty cell
  const p1 = pdf.addPage();
  const drawRight = (text: string, rightX: number, y: number) => {
    const w = font.widthOfTextAtSize(text, 12);
    p1.drawText(text, { x: rightX - w, y, font, size: 12 });
  };
  p1.drawText('Department', { x: 50, y: 720, font, size: 12 });
  drawRight('Revenue', 280, 720);
  drawRight('Growth', 400, 720);

  p1.drawText('Sales', { x: 50, y: 698, font, size: 12 });
  drawRight('$1,200,000', 280, 698);
  drawRight('15%', 400, 698);

  p1.drawText('Operations', { x: 50, y: 676, font, size: 12 });
  // Empty Revenue cell!
  drawRight('4%', 400, 676);

  // Page 2: Two-row numeric table (header + 1 data row)
  const p2 = pdf.addPage();
  p2.drawText('Plan', { x: 50, y: 720, font, size: 12 });
  p2.drawText('Allowance', { x: 200, y: 720, font, size: 12 });
  p2.drawText('Full-Time', { x: 50, y: 698, font, size: 12 });
  p2.drawText('20 days', { x: 200, y: 698, font, size: 12 });

  // Page 3: Text-only table (3 rows, no digits) + ordinary prose paragraph
  const p3 = pdf.addPage();
  const textTable = [
    ['Role', 'Approver', 'Region'],
    ['Engineer', 'Director', 'EMEA'],
    ['Analyst', 'Manager', 'APAC'],
  ];
  textTable.forEach((row, r) => row.forEach((cell, c) => {
    p3.drawText(cell, { x: 50 + c * 150, y: 720 - r * 22, font, size: 12 });
  }));
  p3.drawText('Employees must submit requests before Friday.', { x: 50, y: 600, font, size: 12 });
  p3.drawText('Managers review all requests promptly.', { x: 50, y: 580, font, size: 12 });

  const pages = await extractAllPages(await pdf.save());
  assert.equal(pages.length, 3);

  // Page 1 assertions: right-aligned + empty middle cell preserved without shifting '4%' into Revenue
  assert.equal(pages[0].tables.length, 1);
  assert.deepEqual(pages[0].tables[0].headers, ['Department', 'Revenue', 'Growth']);
  assert.deepEqual(pages[0].tables[0].rows[0], ['Sales', '$1,200,000', '15%']);
  assert.deepEqual(pages[0].tables[0].rows[1], ['Operations', '', '4%']);

  // Page 2 assertions: 2-row table extracted
  assert.equal(pages[1].tables.length, 1);
  assert.deepEqual(pages[1].tables[0].rows[0], ['Full-Time', '20 days']);

  // Page 3 assertions: text-only table extracted, ordinary prose NOT classified as table
  assert.equal(pages[2].tables.length, 1);
  assert.deepEqual(pages[2].tables[0].headers, ['Role', 'Approver', 'Region']);
  assert.match(pages[2].text, /Employees must submit requests/);

  const chunks = await chunkPages(pages);
  const p1TableChunk = chunks.find((c) => c.pageNumber === 1 && c.chunkType === 'table');
  assert.ok(p1TableChunk);
  assert.match(p1TableChunk.embeddingText, /Department: Operations; Revenue: ; Growth: 4%/);
});

test('PDF extraction: word-spaced prose fragments are not misclassified as tables, and 2-column + long PDFs preserve order & page provenance', async () => {
  // Synthetic word-spaced fragments (< 10pt gap) must merge into 1 cell and not trigger table extraction
  const proseRows = groupTextRows([
    { text: 'Annual', x: 50, y: 700, width: 35 },
    { text: 'leave', x: 89, y: 700, width: 28 },
    { text: 'is', x: 121, y: 700, width: 10 },
    { text: '20 days.', x: 135, y: 700, width: 42 },
    { text: 'Carry', x: 50, y: 680, width: 28 },
    { text: 'over', x: 82, y: 680, width: 24 },
    { text: 'is', x: 110, y: 680, width: 10 },
    { text: '5 days.', x: 124, y: 680, width: 38 },
  ]);
  assert.equal(proseRows[0].cells.length, 1);
  assert.equal(extractTables(proseRows).tables.length, 0);

  // Two-column PDF + 6-page long PDF
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const twoCol = pdf.addPage();
  const leftLines = [
    'Left column paragraph one.',
    'Left column paragraph two.',
    'Left column paragraph three.',
    'Left column paragraph four.',
  ];
  const rightLines = [
    'Right column paragraph one.',
    'Right column paragraph two.',
    'Right column paragraph three.',
    'Right column paragraph four.',
  ];
  leftLines.forEach((line, i) => twoCol.drawText(line, { x: 40, y: 720 - i * 20, font, size: 11 }));
  rightLines.forEach((line, i) => twoCol.drawText(line, { x: 320, y: 720 - i * 20, font, size: 11 }));

  for (let p = 2; p <= 6; p += 1) {
    const page = pdf.addPage();
    page.drawText(p === 6 ? 'Final page 6 compliance clause: retain records 7 years.' : `Filler page ${p} overview.`, { x: 50, y: 720, font, size: 12 });
  }

  const pages = await extractAllPages(await pdf.save());
  assert.equal(pages.length, 6);
  const leftEnd = pages[0].text.indexOf('Left column paragraph four.');
  const rightStart = pages[0].text.indexOf('Right column paragraph one.');
  assert.ok(leftEnd !== -1 && rightStart !== -1 && leftEnd < rightStart);
  assert.match(pages[5].text, /retain records 7 years/);

  const chunks = await chunkPages(pages);
  assert.ok(chunks.some((c) => c.pageNumber === 6 && c.text.includes('retain records 7 years')));
});

test('conversational follow-up resolver handles natural follow-ups, skips standalone queries, and bounds token length', async () => {
  const history = [{ role: 'user' as const, content: 'What is the annual leave policy for full-time staff?', sourceDependencies: [] }];

  for (const q of [
    'What about this?',
    'Does this apply to contractors?',
    'What are these exceptions?',
    'How many days?',
    'What is the deadline?',
    'And for employees on probation?',
    'Can you explain further?',
    'What about the second policy?',
  ]) {
    const resolved = await retrievalQuestion(q, history);
    assert.ok(resolved.includes('annual leave policy'), `Expected follow-up context for: ${q}`);
    assert.ok(resolved.includes(q));
  }

  // Standalone multi-word question with no pronoun/continuation stays isolated
  const standalone = await retrievalQuestion('What is the device warranty period in months?', history);
  assert.equal(standalone, 'What is the device warranty period in months?');

  // Long prior question is truncated to stay within 254 tokens
  const longHistory = [{ role: 'user' as const, content: 'word '.repeat(300), sourceDependencies: [] }];
  const bounded = await retrievalQuestion('Does this apply?', longHistory);
  assert.ok(bounded.includes('Does this apply?'));
  assert.ok(bounded.length < 1500);
});

test('trust proxy configuration controls X-Forwarded-For IP resolution safely', async () => {
  const mkApp = (hops: number) => {
    const a = express();
    a.set('trust proxy', hops);
    a.get('/ip', (req, res) => res.json({ ip: req.ip }));
    return a;
  };
  const s0: Server = mkApp(0).listen(0);
  const s1: Server = mkApp(1).listen(0);
  await Promise.all([once(s0, 'listening'), once(s1, 'listening')]);
  try {
    const addr0 = s0.address(); const addr1 = s1.address();
    assert.ok(addr0 && typeof addr0 !== 'string' && addr1 && typeof addr1 !== 'string');
    const r0 = await fetch(`http://127.0.0.1:${addr0.port}/ip`, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    const b0 = await r0.json() as { ip: string };
    assert.ok(b0.ip.includes('127.0.0.1'), `Expected direct IP when hops=0, got ${b0.ip}`);

    const r1 = await fetch(`http://127.0.0.1:${addr1.port}/ip`, { headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' } });
    const b1 = await r1.json() as { ip: string };
    assert.equal(b1.ip, '203.0.113.9');
  } finally {
    s0.close(); s1.close();
  }
});

test('sendQuestion preserves original ApiError even when cleanup transaction fails, and recovers expired lease', async () => {
  const session = await ChatSession.create({ userId: ownerId, scopeMode: 'all' });

  // 1. Original ApiError preserved when cleanup succeeds
  mock.method(chatDependencies, 'answerQuestion', async () => {
    throw new ApiError(504, 'GROQ_TIMEOUT', 'Chat provider timed out. Please retry.');
  });
  await assert.rejects(() => sendQuestion(ownerId, String(session._id), 'Q1?', 'req-err-1'), { status: 504, code: 'GROQ_TIMEOUT' });
  mock.restoreAll();

  // 2. Original ApiError preserved even if cleanup transaction fails
  mock.method(chatDependencies, 'answerQuestion', async () => {
    throw new ApiError(502, 'GROQ_REQUEST_REJECTED', 'Provider rejected request');
  });
  const origTx = mongoose.connection.transaction.bind(mongoose.connection);
  let txCount = 0;
  mock.method(mongoose.connection, 'transaction', async (fn: Parameters<typeof mongoose.connection.transaction>[0]) => {
    txCount += 1;
    if (txCount === 2) throw new Error('Simulated DB blip during cleanup');
    return origTx(fn);
  });
  await assert.rejects(() => sendQuestion(ownerId, String(session._id), 'Q2?', 'req-err-2'), { status: 502, code: 'GROQ_REQUEST_REJECTED' });
  mock.restoreAll();

  // 3. Expired lease on ChatSession does not permanently block future questions
  await ChatSession.updateOne({ _id: session._id }, {
    pendingRequestId: 'stale-req', generationId: 'stale-gen', leaseUntil: new Date(Date.now() - 10_000),
  });
  mock.method(chatDependencies, 'answerQuestion', async () => ({
    content: 'No usable document evidence is available.',
    answerStatus: 'insufficient_evidence' as const,
    citations: [], sourceDependencies: [], model: null, usage: null,
  }));
  const recovered = await sendQuestion(ownerId, String(session._id), 'Q3?', 'req-err-3');
  assert.equal(recovered.answerStatus, 'insufficient_evidence');
  assert.equal(env.trustProxyHops, 0);
});
