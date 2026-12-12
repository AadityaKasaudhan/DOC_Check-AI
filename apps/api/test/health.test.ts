import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';

let server: Server;
let baseUrl: string;

before(async () => {
  server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    server.close();
    await once(server, 'close');
  }
});

test('health endpoint returns status, message, timestamp, and configured CORS origin', async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { origin: env.frontendUrl },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), env.frontendUrl);

  const body: unknown = await response.json();
  assert.ok(body && typeof body === 'object');
  assert.equal('status' in body && body.status, 'ok');
  assert.equal('message' in body && body.message, 'DocLens AI API is running');
  assert.ok('timestamp' in body && typeof body.timestamp === 'string');
  assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
});

test('unknown route returns JSON 404', async () => {
  const response = await fetch(`${baseUrl}/api/missing`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } });
});
