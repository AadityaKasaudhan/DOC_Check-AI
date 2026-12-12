import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/user.model.js';

let mongo: MongoMemoryServer;
let server: Server;
let baseUrl: string;
let cookie: string;

before(async () => {
  process.env.JWT_SECRET = 'isolated-auth-test-secret-with-at-least-32-characters';
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  await connectDatabase(mongo.getUri());
  await User.init();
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

function post(path: string, body: unknown) {
  return fetch(`${baseUrl}/api/auth${path}`, {
    method: 'POST', headers: { origin: env.frontendUrl, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

test('register, persistent profile, logout, and login remain functional', async () => {
  const registered = await post('/register', { name: 'Demo User', email: 'DEMO@example.com', password: 'StrongPassword123!' });
  assert.equal(registered.status, 201);
  const profile = (await registered.json()).data.user;
  assert.equal(profile.email, 'demo@example.com');
  assert.equal(profile.passwordHash, undefined);
  cookie = (registered.headers.get('set-cookie') ?? '').split(';')[0];
  assert.match(registered.headers.get('set-cookie') ?? '', /HttpOnly/i);
  const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).data.user.id, profile.id);
  const stored = await User.findById(profile.id).select('+passwordHash');
  assert.ok(stored && stored.passwordHash !== 'StrongPassword123!');
  const logout = await post('/logout', {});
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') ?? '', /Expires=Thu, 01 Jan 1970/i);
  const login = await post('/login', { email: 'demo@example.com', password: 'StrongPassword123!' });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie') ?? '', /doclens_session=/);
});

test('duplicate registration and bad credentials remain rejected', async () => {
  assert.equal((await post('/register', { name: 'Other', email: 'demo@example.com', password: 'StrongPassword123!' })).status, 409);
  assert.equal((await post('/login', { email: 'demo@example.com', password: 'wrong' })).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/auth/me`)).status, 401);
});
