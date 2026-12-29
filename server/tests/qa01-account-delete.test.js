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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-qa01-del-'));
const testPassword = 'ValidPass123'; // gitleaks:allow — фикстура теста
const wrongPassword = 'WrongPassword'; // gitleaks:allow — фикстура теста
let gateway, baseUrl;

function hash(value) {
  const salt = 'qa01-del-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

async function port() {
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
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json() };
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 3,
    users: [
      { id: 1, nick: 'EmailDelUser', email: 'email-del@test.local', pass: hash(testPassword), emailVerified: true, avatar: 1 },
      { id: 2, nick: 'RateLimitUser', email: 'rl-del@test.local', pass: hash(testPassword), emailVerified: true, avatar: 2 },
      { id: 3, nick: 'SocialDelUser', email: 'yandex_999@social.anipulse', pass: hash('random-unused'), linked: { yandex: '999' }, emailVerified: true, avatar: 3 },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'c'.repeat(64));

  const p = await port();
  baseUrl = `http://127.0.0.1:${p}`;
  gateway = spawn(process.execPath, [path.join(root, 'server', 'gateway.js')], {
    cwd: root,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: data,
      ANIPULSE_PORT: String(p),
      KODIK_TOKEN: 'test',
      ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
    },
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('start timeout')), 10000);
    gateway.stdout.on('data', value => {
      if (String(value).includes('AniPulse gateway')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    gateway.once('error', reject);
  });
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('QA-01 delete-account: validates empty fields without burning quota, deletes email account with password, rate-limits brute force, and allows passwordless social deletion', async () => {
  // 1. Аккаунт с почтой и паролем
  const login1 = await api('/alapi/auth/login', 'POST', { login: 'EmailDelUser', password: testPassword });
  assert.equal(login1.status, 200);
  const tok1 = login1.json.token;

  // Пустой пароль -> 403, пустой confirm -> 400 (не тратят лимит 5 попыток пароля)
  for (let i = 0; i < 6; i += 1) {
    const emptyPw = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: '' }, tok1);
    assert.equal(emptyPw.status, 403);
  }
  const badConfirm = await api('/alapi/auth/delete-account', 'POST', { confirm: 'NO', password: testPassword }, tok1);
  assert.equal(badConfirm.status, 400);

  // Неверный пароль -> 403
  const wrongPw = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: wrongPassword }, tok1);
  assert.equal(wrongPw.status, 403);

  // Верный пароль -> 200 и полная очистка аккаунта
  const okDel = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: testPassword }, tok1);
  assert.equal(okDel.status, 200);
  assert.equal(okDel.json.ok, true);

  const meAfter = await api('/alapi/auth/me', 'GET', null, tok1);
  assert.equal(meAfter.status, 401);

  // 2. Брутфорс 5 неверных паролей -> 6-я попытка даёт 429 «подождите 15 минут»
  const login2 = await api('/alapi/auth/login', 'POST', { login: 'RateLimitUser', password: testPassword });
  const tok2 = login2.json.token;
  for (let i = 0; i < 5; i += 1) {
    const r = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: `Wrong-${i}` }, tok2);
    assert.equal(r.status, 403);
  }
  const locked = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: testPassword }, tok2);
  assert.equal(locked.status, 429);
  assert.match(locked.json.error, /15 минут/);

  // 3. OAuth-аккаунт (@social.anipulse) удаляется без пароля
  const secret = fs.readFileSync(path.join(data, 'auth-secret'), 'utf8').trim();
  const payload = `3.${Date.now() + 3600_000}`;
  const sig = crypto.createHmac('sha256', secret).update(`${payload}.0`).digest('hex');
  const socialTok = `${payload}.${sig}`; // gitleaks:allow
  const socialDel = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE' }, socialTok);
  assert.equal(socialDel.status, 200);
  assert.equal(socialDel.json.ok, true);
});
