'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-bind-email-'));
const AUTH_SECRET = 'b'.repeat(64);
let gateway;
let baseUrl;

function hash(value) {
  const salt = 'bind-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

function makeTestToken(userId, tv = 0) {
  const exp = Date.now() + 3600_000;
  const payload = `${userId}.${exp}`;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(`${payload}.${tv}`).digest('hex');
  return `${payload}.${sig}`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const selected = server.address().port;
      server.close(() => resolve(selected));
    });
  });
}

async function api(route, method = 'GET', body, token) {
  const res = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

function readUsers() {
  return JSON.parse(fs.readFileSync(path.join(data, 'users.json'), 'utf8'));
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 4,
    users: [
      { id: 1, nick: 'RegularUser', email: 'regular@test.local', pass: hash('Pass-Regular-1'), emailVerified: true, linked: {} },
      { id: 2, nick: 'OAuthHappy', email: 'yandex_202@social.anipulse', pass: hash('Random-OAuth-2'), linked: { yandex: '202' }, tv: 0 },
      { id: 3, nick: 'OAuthLock', email: 'vk_303@social.anipulse', pass: hash('Random-OAuth-3'), linked: { vk: '303' }, tv: 0 },
      { id: 4, nick: 'OAuthTaken', email: 'yandex_404@social.anipulse', pass: hash('Random-OAuth-4'), linked: { yandex: '404' }, tv: 0 },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), AUTH_SECRET);
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  gateway = spawn(process.execPath, ['server/gateway.js'], {
    cwd: root,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: data,
      ANIPULSE_PORT: String(port),
      KODIK_TOKEN: 'test',
      ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('gateway startup timeout')), 10_000);
    gateway.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('AniPulse gateway')) {
        clearTimeout(t);
        resolve();
      }
    });
    gateway.once('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`gateway exited early: ${code}`));
    });
  });
});

after(() => {
  if (gateway) gateway.kill();
  fs.rmSync(data, { recursive: true, force: true });
});

test('bind-email: guards reject unauthenticated, non-social, invalid, and occupied email', async () => {
  assert.equal((await api('/alapi/auth/bind-email-request', 'POST', { email: 'a@b.ru' })).status, 401);

  const regularTok = makeTestToken(1);
  assert.equal((await api('/alapi/auth/bind-email-request', 'POST', { email: 'other@test.local' }, regularTok)).status, 400);

  const takenTok = makeTestToken(4);
  assert.equal((await api('/alapi/auth/bind-email-request', 'POST', { email: 'bad@social.anipulse' }, takenTok)).status, 400);
  assert.equal((await api('/alapi/auth/bind-email-request', 'POST', { email: 'not-an-email' }, takenTok)).status, 400);
  assert.equal((await api('/alapi/auth/bind-email-request', 'POST', { email: 'regular@test.local' }, takenTok)).status, 409);
});

test('bind-email: happy path verifies email, sets password, rotates token, preserves OAuth link', async () => {
  const oldTok = makeTestToken(2, 0);
  const reqRes = await api('/alapi/auth/bind-email-request', 'POST', { email: 'neon-bind@test.local' }, oldTok);
  assert.equal(reqRes.status, 200);

  // До подтверждения почта не меняется.
  const beforeUser = readUsers().users.find(u => u.id === 2);
  assert.equal(beforeUser.email, 'yandex_202@social.anipulse');
  assert.equal(beforeUser.bindEmailPending, 'neon-bind@test.local');
  assert.match(beforeUser.bindEmailCode, /^\d{6}$/);

  // Слабый пароль отклоняется.
  const weak = await api('/alapi/auth/bind-email-confirm', 'POST', {
    email: 'neon-bind@test.local',
    code: beforeUser.bindEmailCode,
    password: 'short', // gitleaks:allow
  }, oldTok);
  assert.equal(weak.status, 400);

  // Успешное подтверждение.
  const ok = await api('/alapi/auth/bind-email-confirm', 'POST', {
    email: 'neon-bind@test.local',
    code: beforeUser.bindEmailCode,
    password: 'NewStrongPassword123', // gitleaks:allow
  }, oldTok);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.email, 'neon-bind@test.local');
  assert.equal(ok.body.emailVerified, true);
  assert.ok(ok.body.token);

  // Старый токен отозван (tv увеличен).
  assert.equal((await api('/alapi/auth/me', 'GET', undefined, oldTok)).status, 401);
  // Новый токен валиден и привязка yandex сохранена.
  const meRes = await api('/alapi/auth/me', 'GET', undefined, ok.body.token);
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.email, 'neon-bind@test.local');
  assert.deepEqual(meRes.body.linked, ['yandex']);

  // Вход по новой почте и паролю работает.
  const loginRes = await api('/alapi/auth/login', 'POST', {
    login: 'neon-bind@test.local',
    password: 'NewStrongPassword123', // gitleaks:allow
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body.nick, 'OAuthHappy');
});

test('bind-email: 5 wrong codes invalidate pending code and return 429', async () => {
  const tok = makeTestToken(3, 0);
  assert.equal((await api('/alapi/auth/bind-email-request', 'POST', { email: 'lock-bind@test.local' }, tok)).status, 200);
  for (let i = 0; i < 4; i++) {
    const res = await api('/alapi/auth/bind-email-confirm', 'POST', {
      email: 'lock-bind@test.local',
      code: '000000',
      password: 'ValidPassword123', // gitleaks:allow
    }, tok);
    assert.equal(res.status, 400);
  }
  const fifth = await api('/alapi/auth/bind-email-confirm', 'POST', {
    email: 'lock-bind@test.local',
    code: '000000',
    password: 'ValidPassword123', // gitleaks:allow
  }, tok);
  assert.equal(fifth.status, 429);

  const afterUser = readUsers().users.find(u => u.id === 3);
  assert.equal(afterUser.bindEmailCode, undefined);
  assert.equal(afterUser.email, 'vk_303@social.anipulse');
});

test('shikimori sanitizer normalizes 9-decimal score strings and strips null aliases', () => {
  const src = fs.readFileSync(path.join(root, 'server/gateway.js'), 'utf8');
  const start = src.indexOf('function normalizeShikimoriScore(');
  const end = src.indexOf('const UPSTREAMS =');
  assert.ok(start > 0 && end > start);
  const ctx = {};
  vm.runInNewContext(src.slice(start, end), ctx);

  const sample = {
    id: 21,
    score: '8.720000000',
    english: ['One Piece', null, ''],
    japanese: [null, 'ワンピース'],
    anime: { score: '0.000000000', synonyms: [null, 'OP'] },
  };
  ctx.sanitizeShikimoriPayload(sample);
  assert.equal(sample.score, '8.72');
  assert.deepEqual(sample.english, ['One Piece']);
  assert.deepEqual(sample.japanese, ['ワンピース']);
  assert.equal(sample.anime.score, '0.0');
  assert.deepEqual(sample.anime.synonyms, ['OP']);
  assert.equal(ctx.normalizeShikimoriScore('8.72'), '8.72');
  assert.equal(ctx.normalizeShikimoriScore(null), null);
});
