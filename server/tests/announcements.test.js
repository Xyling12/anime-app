'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-ann-'));
const fixtureKey = 'a'.repeat(24);
let gateway;
let baseUrl;
let tokenFree;
let tokenKeeperNoTg;
let tokenKeeperWithTg;
let tokenAdmin;

function hash(value) {
  const salt = 'ann-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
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
  return { status: res.status, headers: res.headers, body: await res.json() };
}

before(async () => {
  const future = Date.now() + 30 * 24 * 3600_000;
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 4,
    users: [
      { id: 1, nick: 'FreeViewer', email: 'free@test.local', pass: hash('Pass-1'), emailVerified: true, avatar: 0 },
      { id: 2, nick: 'KeeperNoTg', email: 'k1@test.local', pass: hash('Pass-2'), emailVerified: true, avatar: 1, plusUntil: future, paidKeeper: true },
      { id: 3, nick: 'KeeperWithTg', email: 'k2@test.local', pass: hash('Pass-3'), emailVerified: true, avatar: 2, plusUntil: future, paidKeeper: true, telegramId: 123456789 },
      { id: 4, nick: 'AdminUser', email: 'adm@test.local', pass: hash('Pass-4'), emailVerified: true, avatar: 0, admin: true },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'a'.repeat(64));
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

  tokenFree = (await api('/alapi/auth/login', 'POST', { login: 'FreeViewer', password: 'Pass-1' })).body.token;
  tokenKeeperNoTg = (await api('/alapi/auth/login', 'POST', { login: 'KeeperNoTg', password: 'Pass-2' })).body.token;
  tokenKeeperWithTg = (await api('/alapi/auth/login', 'POST', { login: 'KeeperWithTg', password: 'Pass-3' })).body.token;
  tokenAdmin = (await api('/alapi/auth/login', 'POST', { login: 'AdminUser', password: 'Pass-4' })).body.token;
});

after(() => {
  if (gateway) gateway.kill();
  fs.rmSync(data, { recursive: true, force: true });
});

test('announcements: empty state, auth guards, allowlist, audience filtering, clear', async () => {
  const empty = await api('/alapi/announcements');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.announcement, null);
  assert.equal(empty.headers.get('cache-control'), 'no-store');

  const unauthAdmin = await api('/alapi/admin/announcement', 'POST', { title: 'Hi', body: 'World' }, tokenFree);
  assert.equal(unauthAdmin.status, 403);

  const badUrl = await api('/alapi/admin/announcement', 'POST', {
    title: 'Bad',
    body: 'URL test',
    audience: 'all',
    action: 'url',
    actionUrl: 'https://evil.example/phish',
  }, tokenAdmin);
  assert.equal(badUrl.status, 400);

  const jsUrl = await api('/alapi/admin/announcement', 'POST', {
    title: 'Bad',
    body: 'JS URL',
    audience: 'all',
    action: 'url',
    actionUrl: 'javascript:alert(1)',
  }, tokenAdmin);
  assert.equal(jsUrl.status, 400);

  const pubAll = await api('/alapi/admin/announcement', 'POST', {
    title: 'Обновление AniPulse',
    body: 'Привяжите Telegram, чтобы получать пуши серий и тег Хранителя.',
    audience: 'all',
    action: 'keeper_telegram',
    actionLabel: 'Привязать TG',
    sendPush: true,
    ttlDays: 7,
  }, tokenAdmin);
  assert.equal(pubAll.status, 200);
  assert.equal(pubAll.body.ok, true);
  assert.equal(pubAll.body.active.sendPush, true);
  assert.equal((await api('/alapi/announcements')).body.announcement.title, 'Обновление AniPulse');
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenFree)).body.announcement.action, 'keeper_telegram');

  await api('/alapi/admin/announcement', 'POST', {
    title: 'Для Хранителей без TG',
    body: 'Подключите бота',
    audience: 'keepers_no_tg',
    action: 'keeper_telegram',
  }, tokenAdmin);
  assert.equal((await api('/alapi/announcements')).body.announcement, null);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenFree)).body.announcement, null);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenKeeperWithTg)).body.announcement, null);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenKeeperNoTg)).body.announcement.title, 'Для Хранителей без TG');

  await api('/alapi/admin/announcement', 'POST', {
    title: 'Только Хранителям',
    body: 'Привет, Хранители!',
    audience: 'keepers',
    action: 'url',
    actionUrl: 'https://t.me/anipulsetv',
  }, tokenAdmin);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenFree)).body.announcement, null);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenKeeperWithTg)).body.announcement.title, 'Только Хранителям');

  await api('/alapi/admin/announcement', 'POST', {
    title: 'Попробуйте Хранитель',
    body: '6 палитр, OLED и пуши серий',
    audience: 'non_keepers',
    action: 'support',
  }, tokenAdmin);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenFree)).body.announcement.title, 'Попробуйте Хранитель');
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenKeeperNoTg)).body.announcement, null);

  const admGet = await api('/alapi/admin/announcement', 'GET', undefined, tokenAdmin);
  assert.equal(admGet.status, 200);
  assert.ok(admGet.body.history.length >= 4);

  const cleared = await api('/alapi/admin/announcement', 'POST', { clear: true }, tokenAdmin);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.active, null);
  assert.equal((await api('/alapi/announcements', 'GET', undefined, tokenFree)).body.announcement, null);
});
