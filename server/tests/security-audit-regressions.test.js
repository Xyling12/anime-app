'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');
const { createBackup, EXCLUDED_FILES } = require('../backup');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-sec-audit-'));
let gateway, baseUrl, portNum, ipSeq = 0;

const PASS = 'Audit-Sec-Pass-2026'; // gitleaks:allow — фикстура теста, не настоящий пароль

function legacyHash(value) {
  const salt = 'sec-audit-salt';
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

function freshIp() {
  ipSeq += 1;
  return `198.51.100.${(ipSeq % 250) + 1}:${ipSeq}`;
}

async function reqJson(route, { method = 'GET', body, headers = {}, ip } = {}) {
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      'x-forwarded-for': ip || freshIp(),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    redirect: 'manual',
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: response.status, headers: response.headers, text, json };
}

function readUsers() {
  return JSON.parse(fs.readFileSync(path.join(data, 'users.json'), 'utf8'));
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 5,
    users: [
      {
        id: 1,
        nick: 'Unverified',
        email: 'unverified@example.test',
        pass: legacyHash(PASS),
        linked: { vk: 'pre-ato-vk-id' },
        emailVerified: false,
        resetCode: '123456',
        resetExp: Date.now() + 600_000,
      },
      {
        id: 2,
        nick: 'Verified',
        email: 'verified@example.test',
        pass: legacyHash(PASS),
        linked: { vk: 'verified-vk-id' },
        termsAcceptedAt: 1710000000000, termsVersion: 'previous',
        privacyConsentAt: 1710000000001, privacyConsentVersion: 'previous',
        emailVerified: true,
      },
      {
        id: 3,
        nick: 'SocialOnly',
        email: 'vk_social3@social.anipulse',
        pass: legacyHash(PASS),
        linked: { vk: 'social3' },
        emailVerified: true,
      },
      {
        id: 4,
        nick: 'SocialTwo',
        email: 'vk_social4@social.anipulse',
        pass: legacyHash(PASS),
        linked: { vk: 'social4', yandex: 'ya4' },
        emailVerified: true,
      },
      {
        id: 5, nick: 'LocalLink', email: 'link@example.test',
        pass: legacyHash(PASS), linked: {}, emailVerified: true,
      },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'f'.repeat(64));
  fs.writeFileSync(path.join(data, 'oauth.json'), JSON.stringify({
    yandex: { client_id: 'ya-client', client_secret: 'ya-secret' },
    vk: { client_id: 'vk-client' },
  }));
  fs.writeFileSync(path.join(data, 'app-version.json'), JSON.stringify({
    versionCode: 35,
    versionName: '1.1.2',
    url: 'https://anipulsetv.ru/alapi/apk',
  }));
  fs.writeFileSync(path.join(data, 'AniPulse-v1.1.2.apk'), Buffer.from('PK\x03\x04dummy-apk-payload'));
  fs.writeFileSync(path.join(data, 'legal.json'), JSON.stringify({
    operatorName: '<script>alert(1)</script>',
    operatorAddress: '<b>addr</b>',
    operatorInn: '123',
    serverCountry: 'RF<img src=x>',
    contact: 'test@example.test',
  }));

  portNum = await freePort();
  baseUrl = `http://127.0.0.1:${portNum}`;
  gateway = spawn(process.execPath, ['--require', path.join(__dirname, '_local-vk.cjs'), path.join(root, 'server', 'gateway.js')], {
    cwd: root,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: data,
      ANIPULSE_PORT: String(portNum),
      KODIK_TOKEN: 'test',
      ANIPULSE_SKIP_MX_CHECK: '1',
      ANIPULSE_ANALYTICS_WRITE_DELAY_MS: '0',
    },
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('start timeout')), 10000);
    gateway.stdout.on('data', (value) => {
      if (String(value).includes('AniPulse gateway')) { clearTimeout(timeout); resolve(); }
    });
    gateway.once('error', reject);
  });
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

function consentRecord(user) {
  return [user.termsAcceptedAt, user.termsVersion, user.privacyConsentAt, user.privacyConsentVersion];
}

function assertRegistrationConsent(user) {
  assert.ok(Number.isSafeInteger(user.createdAt) && user.createdAt > 0);
  assert.deepEqual(consentRecord(user), [user.createdAt, '2026-07-22', user.createdAt, '2026-07-22']);
}

async function localVkFlow(state, device = 'local-device') {
  const init = await reqJson('/alapi/auth/vk?state=' + state, { headers: { 'x-forwarded-proto': 'https' } });
  assert.equal(init.status, 302);
  const redirect = new URL(init.headers.get('location'));
  assert.equal(redirect.origin + redirect.pathname, 'https://id.vk.ru/authorize');
  const params = redirect.searchParams;
  assert.equal(params.get('redirect_uri'), 'https://anipulsetv.ru/alapi/auth/vk/callback');
  assert.equal(params.get('code_challenge_method').toLowerCase(), 's256');
  const cookie = init.headers.getSetCookie().find(s => s.startsWith('__Host-oauth_bind=')).split(';')[0];
  const query = new URLSearchParams({
    code: params.get('code_challenge'), state: params.get('state'), device_id: device,
  });
  const callback = await reqJson('/alapi/auth/vk/callback?' + query, { headers: { cookie, 'x-forwarded-proto': 'https' } });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('referrer-policy'), 'no-referrer');
  const result = new URL(callback.headers.get('location'));
  if (state === 'consent.2026-07-22') {
    assert.equal(result.origin + result.pathname, 'https://anipulsetv.ru/auth/android-callback');
    assert.ok(result.searchParams.get('code'));
    return;
  }
  if (state.startsWith('web.link.')) {
    assert.equal(result.origin + result.pathname, 'https://anipulsetv.ru/profile');
    return result.searchParams.get('linked') || result.searchParams.get('error');
  }
  assert.equal(result.origin + result.pathname, 'https://anipulsetv.ru/auth/callback');
  if (result.searchParams.has('error')) return result.searchParams.get('error');
  const exchange = () => reqJson('/alapi/auth/exchange', {
    method: 'POST', headers: { cookie, 'x-forwarded-proto': 'https', 'x-anipulse-client': 'web', origin: 'https://anipulsetv.ru' },
    body: { code: result.searchParams.get('code') },
  });
  const response = await exchange();
  assert.equal(response.status, 200);
  const session = response.headers.getSetCookie().find(s => s.includes('anipulse_session='));
  assert.ok(session?.includes('HttpOnly'));
  const me = await reqJson('/alapi/auth/me', { headers: { cookie: session.split(';')[0], 'x-forwarded-proto': 'https' } });
  assert.equal(me.status, 200);
  assert.equal((await exchange()).status, 400);
  return me.json.userId;
}

test('VK ID: отказ провайдера возвращает на сайт, текст ответа не попадает в адрес и журнал', async () => {
  const init = await reqJson('/alapi/auth/vk?state=web');
  assert.equal(init.headers.get('cache-control'), 'no-store');
  const state = new URL(init.headers.get('location')).searchParams.get('state');
  const cookie = init.headers.getSetCookie().find(s => s.startsWith('oauth_bind=')).split(';')[0];
  const marker = 'local-refusal-marker';
  const query = new URLSearchParams({ error: 'access_denied', error_description: marker, state });
  let detected = false;
  const inspect = chunk => { if (String(chunk).includes(marker)) detected = true; };
  gateway.stderr.on('data', inspect);
  try {
    const response = await reqJson('/alapi/auth/vk/callback?' + query, { headers: { cookie } });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), 'https://anipulsetv.ru/auth/callback?error=access_denied');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(!response.text.includes(marker));
    const again = await reqJson('/alapi/auth/vk/callback?' + query, { headers: { cookie } });
    assert.equal(again.status, 400);
    assert.ok(!again.text.includes(marker));
    assert.equal(detected, false);
  } finally {
    gateway.stderr.off('data', inspect);
  }
});

test('VK ID: согласие при создании, обмен кода, сессия сайта и повторный вход в тот же аккаунт', async () => {
  const signIn = localVkFlow;
  const linked = () => readUsers().users.filter(u => u.linked?.vk === '820145');
  for (const prefix of ['', 'web.']) {
    const old = await reqJson('/alapi/auth/vk?state=' + prefix + 'consent.2025-01-01');
    assert.equal(old.status, 400);
  }
  assert.equal(await signIn('web'), 'consent_required');
  assert.equal(linked().length, 0);
  const created = await signIn('web.consent.2026-07-22');
  assert.equal(linked().length, 1);
  assert.equal(created, linked()[0].id);
  assertRegistrationConsent(linked()[0]);
  assert.equal(await signIn('web'), created);
  assert.equal(linked().length, 1);

  // Повторный вход без согласия не заполняет пропуски. Явное согласие сохраняет старую пару.
  for (const [keep, missing] of [['terms', 'privacy'], ['privacy', 'terms']]) {
    const db = readUsers();
    const user = db.users.find(u => u.id === created);
    const dateField = key => key === 'terms' ? 'termsAcceptedAt' : 'privacyConsentAt';
    const versionField = key => key === 'terms' ? 'termsVersion' : 'privacyConsentVersion';
    user[dateField(keep)] = 1710000000000;
    user[versionField(keep)] = 'earlier';
    delete user[dateField(missing)];
    delete user[versionField(missing)];
    fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify(db));
    assert.equal(await signIn('web'), created);
    assert.equal(linked()[0][dateField(missing)], undefined);
    assert.equal(await signIn('web.consent.2026-07-22'), created);
    const after = linked()[0];
    assert.equal(after[dateField(keep)], 1710000000000);
    assert.equal(after[versionField(keep)], 'earlier');
    assert.ok(after[dateField(missing)] > 0);
    assert.equal(after[versionField(missing)], '2026-07-22');
  }

  // Дата без версии не доказывает, какую редакцию видел владелец.
  const legacy = readUsers();
  const user = legacy.users.find(u => u.id === created);
  delete user.termsVersion;
  delete user.privacyConsentVersion;
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify(legacy));
  await signIn('consent.2026-07-22');
  assert.equal(linked().length, 1);
  assert.deepEqual(consentRecord(linked()[0]), consentRecord(user));
});

test('VK ID: привязка к профилю, повторное использование ссылки и вход без дубликата', async () => {
  const headers = { 'x-anipulse-client': 'web', 'x-forwarded-proto': 'https', origin: 'https://anipulsetv.ru' };
  const login = await reqJson('/alapi/auth/login', {
    method: 'POST', body: { login: 'LocalLink', password: PASS }, headers,
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find(s => s.startsWith('__Host-anipulse_session=')).split(';')[0];
  const link = await reqJson('/alapi/auth/link-code', {
    method: 'POST', body: {}, headers: { ...headers, cookie },
  });
  assert.equal(link.status, 200);
  const record = () => consentRecord(readUsers().users.find(u => u.id === 5));
  const original = record();
  const state = 'web.link.' + link.json.code;
  const before = readUsers().users.length;
  assert.equal(await localVkFlow(state, 'link-device'), 'vk');
  assert.deepEqual(record(), original);
  assert.equal(readUsers().users.find(u => u.id === 5).linked.vk, '820146');
  assert.equal(await localVkFlow(state, 'link-device'), 'link_expired');
  assert.equal(await localVkFlow('web', 'link-device'), 5);
  assert.deepEqual(record(), original);
  assert.equal(readUsers().users.length, before);
});

test('pre-ATO: unverified user cannot create OAuth link code and reset clears pre-linked socials', async () => {
  const loginRes = await reqJson('/alapi/auth/login', {
    method: 'POST',
    body: { login: 'Unverified', password: PASS },
  });
  assert.equal(loginRes.status, 200);
  // Успешный вход прозрачно обновляет legacy-хеш до scrypt2$
  assert.match(readUsers().users.find(u => u.id === 1).pass, /^scrypt2\$32768\$8\$1\$/);

  const linkRes = await reqJson('/alapi/auth/link-code', {
    method: 'POST',
    headers: { authorization: `Bearer ${loginRes.json.token}` },
  });
  assert.equal(linkRes.status, 403);

  const resetRes = await reqJson('/alapi/auth/reset', {
    method: 'POST',
    body: { email: 'unverified@example.test', code: '123456', password: 'New-Audit-Pass-2026' }, // gitleaks:allow — тестовая фикстура
  });
  assert.equal(resetRes.status, 200);
  const updated = readUsers().users.find(u => u.id === 1);
  assert.equal(updated.emailVerified, true);
  assert.deepEqual(updated.linked, {});
});

test('Q2: обычный вход старого клиента не создаёт и не обновляет согласия', async () => {
  const consents = login => {
    const u = readUsers().users.find(user => user.nick === login);
    return consentRecord(u);
  };
  for (const login of ['Verified', 'SocialTwo']) {
    const before = consents(login);
    const result = await reqJson('/alapi/auth/login', {
      method: 'POST', body: { login, password: PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(consents(login), before);
  }
});

test('Q2: отказ Яндекса не переносит значения провайдера в ответ, Referer и журнал', async () => {
  let log = '';
  const capture = chunk => { log += String(chunk); };
  gateway.stderr.on('data', capture);
  try {
    const denied = await reqJson('/alapi/auth/yandex/callback?error=Z_PRIVATE_REASON&error_description=Z_PRIVATE_TEXT');
    const init = await reqJson('/alapi/auth/yandex?state=web');
    assert.equal(init.status, 302);
    const state = new URL(init.headers.get('location')).searchParams.get('state');
    const cookie = init.headers.getSetCookie().find(s => s.startsWith('oauth_bind=')).split(';')[0];
    const failed = await reqJson('/alapi/auth/yandex/callback?code=local&state=' + encodeURIComponent(state),
      { headers: { cookie } });
    assert.equal(denied.status, 400);
    assert.equal(failed.status, 502);
    for (let i = 0; i < 50 && !log.includes('oauth error:'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(!log.includes('Z_PRIVATE') && !denied.text.includes('Z_PRIVATE') && !failed.text.includes('Z_PRIVATE'));
    assert.ok(log.includes('no_code_or_state') && log.includes('invalid_json'));
    for (const response of [init, denied, failed]) {
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    }
  } finally {
    gateway.stderr.off('data', capture);
  }
});

test('Q2: журнал шлюза исключает путь с кодом и содержимое повреждённого хранилища', async () => {
  const file = path.join(data, 'feature-votes.json');
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  let log = '';
  const capture = chunk => { log += String(chunk); };
  gateway.stderr.on('data', capture);
  try {
    fs.writeFileSync(file, 'Z_PRIVATE_DATA');
    const response = await reqJson('/alapi/votes/Z_PRIVATE_PATH');
    assert.equal(response.status, 500);
    for (let i = 0; i < 50 && !log.includes('handler error:'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(log.includes('handler error: invalid_json'));
    assert.ok(!log.includes('Z_PRIVATE') && !response.text.includes('Z_PRIVATE'));
    assert.equal(response.headers.get('cache-control'), 'no-store');
  } finally {
    gateway.stderr.off('data', capture);
    if (before) fs.writeFileSync(file, before);
    else fs.unlinkSync(file);
  }
});

test('OAuth state validation and web Login CSRF binding cookie', async () => {
  const badState = await reqJson('/alapi/auth/yandex?state=https://evil.example');
  assert.equal(badState.status, 400);

  const initYa = await reqJson('/alapi/auth/yandex?state=web');
  assert.equal(initYa.status, 302);
  const yaLocation = new URL(initYa.headers.get('location'));
  const nonce = yaLocation.searchParams.get('state');
  const setCookieYa = initYa.headers.getSetCookie ? initYa.headers.getSetCookie().join('; ') : (initYa.headers.get('set-cookie') || '');
  assert.match(setCookieYa, /oauth_bind=/);
  assert.match(setCookieYa, /HttpOnly/);

  // Колбэк без binding-куки должен быть отклонён и сбросить cookie
  const cbNoCookie = await reqJson(`/alapi/auth/yandex/callback?code=fake&state=${encodeURIComponent(nonce)}`);
  assert.equal(cbNoCookie.status, 400);
  const clearYa = cbNoCookie.headers.getSetCookie ? cbNoCookie.headers.getSetCookie().join('; ') : (cbNoCookie.headers.get('set-cookie') || '');
  assert.match(clearYa, /Max-Age=0/);

  const initVk = await reqJson('/alapi/auth/vk?state=web.consent.2026-07-22');
  assert.equal(initVk.status, 302);
  const vkLocation = new URL(initVk.headers.get('location'));
  const vkState = vkLocation.searchParams.get('state');
  const cbVkNoCookie = await reqJson(`/alapi/auth/vk/callback?code=fake&state=${encodeURIComponent(vkState)}`);
  assert.equal(cbVkNoCookie.status, 400);
});

test('dual-mode HttpOnly cookie auth, CSRF Origin check, and single-session logout revocation', async () => {
  const webLogin = await reqJson('/alapi/auth/login', {
    method: 'POST',
    headers: { 'x-anipulse-client': 'web' },
    body: { login: 'Verified', password: PASS },
  });
  assert.equal(webLogin.status, 200);
  assert.equal(webLogin.headers.get('x-session-cookie'), '1');
  const setCookie = webLogin.headers.getSetCookie ? webLogin.headers.getSetCookie().join('; ') : (webLogin.headers.get('set-cookie') || '');
  const m = setCookie.match(/anipulse_session=([^;]+)/);
  assert.ok(m, 'session cookie must be set');
  const sessionCookie = `anipulse_session=${m[1]}`;

  const meViaCookie = await reqJson('/alapi/auth/me', {
    headers: { cookie: sessionCookie },
  });
  assert.equal(meViaCookie.status, 200);
  assert.equal(meViaCookie.json.nick, 'Verified');

  const csrfNoOrigin = await reqJson('/alapi/profile', {
    method: 'POST',
    headers: { cookie: sessionCookie },
    body: { favoriteGenre: 'Action' },
  });
  assert.equal(csrfNoOrigin.status, 403);
  assert.equal(csrfNoOrigin.json.error, 'csrf');

  const csrfBadOrigin = await reqJson('/alapi/profile', {
    method: 'POST',
    headers: { cookie: sessionCookie, origin: 'https://evil.example' },
    body: { favoriteGenre: 'Action' },
  });
  assert.equal(csrfBadOrigin.status, 403);

  const csrfOk = await reqJson('/alapi/profile', {
    method: 'POST',
    headers: { cookie: sessionCookie, origin: 'https://anipulsetv.ru' },
    body: { favoriteGenre: 'Action' },
  });
  assert.equal(csrfOk.status, 200);

  // Вторая независимая сессия по Bearer-токену не должна ломаться при logout первой
  const secondLogin = await reqJson('/alapi/auth/login', {
    method: 'POST',
    body: { login: 'Verified', password: PASS },
  });
  assert.equal(secondLogin.status, 200);
  const bearerToken2 = secondLogin.json.token;

  const logoutRes = await reqJson('/alapi/auth/logout', {
    method: 'POST',
    headers: { cookie: sessionCookie, origin: 'https://anipulsetv.ru' },
  });
  assert.equal(logoutRes.status, 200);

  const meAfterLogout = await reqJson('/alapi/auth/me', {
    headers: { cookie: sessionCookie },
  });
  assert.equal(meAfterLogout.status, 401);

  const meSecondSession = await reqJson('/alapi/auth/me', {
    headers: { authorization: `Bearer ${bearerToken2}` },
  });
  assert.equal(meSecondSession.status, 200);
});

test('POST /alapi/auth/unlink enforces password and prevents unlinking sole social method', async () => {
  const loginVerified = await reqJson('/alapi/auth/login', {
    method: 'POST',
    body: { login: 'Verified', password: PASS },
  });
  const tokenVerified = loginVerified.json.token;

  const wrongPw = await reqJson('/alapi/auth/unlink', {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenVerified}` },
    body: { provider: 'vk', password: 'wrong' },
  });
  assert.equal(wrongPw.status, 403);

  const unlinkOk = await reqJson('/alapi/auth/unlink', {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenVerified}` },
    body: { provider: 'vk', password: PASS },
  });
  assert.equal(unlinkOk.status, 200);
  assert.deepEqual(unlinkOk.json.linked, []);

  // Создаём валидный токен напрямую для social-only аккаунтов через HMAC (тестируем API unlink)
  const makeTestToken = (uid) => {
    const exp = Date.now() + 3600_000;
    const payload = `${uid}.${exp}`;
    const sig = crypto.createHmac('sha256', 'f'.repeat(64)).update(`${payload}.0`).digest('hex');
    return `${payload}.${sig}`;
  };
  const soleToken = makeTestToken(3);
  const soleUnlink = await reqJson('/alapi/auth/unlink', {
    method: 'POST',
    headers: { authorization: `Bearer ${soleToken}` },
    body: { provider: 'vk' },
  });
  assert.equal(soleUnlink.status, 400);

  const twoToken = makeTestToken(4);
  const twoUnlink = await reqJson('/alapi/auth/unlink', {
    method: 'POST',
    headers: { authorization: `Bearer ${twoToken}` },
    body: { provider: 'vk' },
  });
  assert.equal(twoUnlink.status, 200);
  assert.deepEqual(twoUnlink.json.linked, ['yandex']);
});

test('readBody handles aborted client connection cleanly without crashing server', async () => {
  await new Promise((resolve, reject) => {
    const sock = net.connect(portNum, '127.0.0.1', () => {
      sock.write('POST /alapi/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"login":');
      setTimeout(() => {
        sock.destroy();
        resolve();
      }, 40);
    });
    sock.on('error', reject);
  });
  const health = await reqJson('/alapi/app-version');
  assert.equal(health.status, 200);
  assert.equal(health.json.versionCode, 35);
});

test('rate-limit Map isolation: proxy/analytics flood does not evict authIpHits block', async () => {
  const attackerIp = '203.0.113.200';
  for (let i = 0; i < 5; i++) {
    const r = await reqJson('/alapi/auth/login', {
      method: 'POST',
      ip: attackerIp,
      body: { login: 'Verified', password: 'bad-' + i },
    });
    assert.equal(r.status, 401);
  }
  const blocked = await reqJson('/alapi/auth/login', {
    method: 'POST',
    ip: attackerIp,
    body: { login: 'Verified', password: 'bad-5' },
  });
  assert.equal(blocked.status, 429);

  // Заливаем proxyIpHits через /alapi/user (>5000 уникальных IP)
  for (let start = 0; start < 5400; start += 200) {
    await Promise.all(
      Array.from({ length: 200 }, (_, k) => reqJson('/alapi/user?nick=Verified', {
        ip: `192.0.2.${(start + k) % 250}:${start + k}`,
      })),
    );
  }

  const stillBlocked = await reqJson('/alapi/auth/login', {
    method: 'POST',
    ip: attackerIp,
    body: { login: 'Verified', password: PASS },
  });
  assert.equal(stillBlocked.status, 429);
});

test('Kodik: сбой источника даёт 502, в журнале только категория без текста ответа', async () => {
  let log = '';
  const capture = chunk => { log += String(chunk); };
  gateway.stderr.on('data', capture);
  try {
    const routes = ['/alapi/kodik-find?shikimoriId=101',
      ...['error', 'malformed', 'empty'].map(name =>
        '/alapi/kodik?link=' + encodeURIComponent('https://kodikplayer.com/local-' + name))];
    for (const route of routes) {
      const response = await reqJson(route);
      assert.equal(response.status, 502);
      assert.doesNotMatch(response.text, /Z_PRIVATE|extra-log-line/);
    }
    // stderr читается независимо от HTTP. Дожидаемся последнего сообщения.
    for (let i = 0; i < 100 && !log.includes('missing_player_data'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.doesNotMatch(log, /Z_PRIVATE|extra-log-line/);
    assert.match(log, /kodik-find error: invalid_json/);
    assert.match(log, /kodik error: upstream_failure/);
    assert.match(log, /kodik error: invalid_json/);
    assert.match(log, /kodik error: missing_player_data/);
  } finally {
    gateway.stderr.off('data', capture);
  }
});

function kodikRequest(suffix, ep = '') {
  const link = encodeURIComponent('https://kodikplayer.com/qa-' + suffix);
  return reqJson('/alapi/kodik?link=' + link + (ep ? '&episode=' + ep : ''));
}

test('Kodik: две загрузки одной серии делят одну попытку восстановления после 503', async () => {
  const pair = await Promise.all([kodikRequest('retry', 1), kodikRequest('retry', 1)]);
  for (const response of pair) {
    assert.equal(response.status, 200);
    assert.equal(response.json['720'], 'https://media.example/first.m3u8');
  }
  assert.equal((await kodikRequest('retry', 1)).headers.get('x-cache'), 'HIT');
});

test('Kodik: неполная страница восстанавливается один раз, недопустимый номер не меняет серию', async () => {
  const recovered = await kodikRequest('partial', 1);
  assert.equal(recovered.status, 200);
  for (const ep of ['0', '1.5', 'none', '2&episode=1']) {
    assert.equal((await kodikRequest('format', ep)).status, 400);
  }
});

test('Kodik: не повторяем ограничение запросов и не принимаем страницу сбоя за плеер', async () => {
  assert.equal((await kodikRequest('limit')).status, 502);
  assert.equal((await kodikRequest('limit')).status, 200);
  assert.equal((await kodikRequest('deferred')).status, 502);
  assert.equal((await kodikRequest('deferred')).status, 200);
  assert.equal((await kodikRequest('busy')).status, 502);
  assert.equal((await kodikRequest('html')).status, 502);
  assert.equal((await kodikRequest('html')).status, 200);
});

test('Kodik: одна запись на совместный отказ, без фрагментов ответа', async () => {
  let log = '';
  const capture = chunk => { log += String(chunk); };
  gateway.stderr.on('data', capture);
  try {
    const pair = await Promise.all([kodikRequest('burst', 1), kodikRequest('burst', 1)]);
    assert.deepEqual(pair.map(r => r.status), [502, 502]);
    // Завершаем сбор после сообщения от заведомо более позднего запроса.
    await kodikRequest('busy');
    for (let i = 0; i < 100 && !log.includes('http_503 links'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.match(log, /http_503 links/);
    assert.equal(log.match(/http_504 page retried/g)?.length, 1);
    assert.doesNotMatch(log, /Z_PRIVATE/);
  } finally {
    gateway.stderr.off('data', capture);
  }
});

test('Kodik: пустое качество не кешируется как успех, плохой вариант не портит рабочий', async () => {
  assert.equal((await kodikRequest('links')).status, 502);
  assert.equal((await kodikRequest('links')).status, 200);
  const response = await kodikRequest('mixed');
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { 720: 'https://media.example/second.m3u8' });
});

test('Kodik: литералы другого формата и фильм без списка серий', async () => {
  assert.equal((await kodikRequest('format', 1)).status, 200);
});

test('Kodik: серия в ссылке и смещение не позволяют вернуть другой эпизод', async () => {
  assert.equal((await kodikRequest('series?season=1&episode=16')).status, 404);
  const mismatch = await kodikRequest('series?ap_ep_offset=12', 4);
  assert.equal(mismatch.status, 404);
  assert.equal(mismatch.json.lastEpisode, 3);
  assert.equal((await kodikRequest('series?ap_ep_offset=12', 3)).status, 200);
  assert.equal((await kodikRequest('ambiguous', 1)).status, 502);
});

test('BLOCKED_ANIME_IDS normalizes dot-segments and blocks kodik-find and poster', async () => {
  const dotBypass = await reqJson('/alapi/shikimori/api/animes/../animes/1535');
  assert.equal(dotBypass.status, 404);

  const kodikFind = await reqJson('/alapi/kodik-find?shikimoriId=1535');
  assert.equal(kodikFind.status, 404);

  const poster = await reqJson('/alapi/poster/1535');
  assert.equal(poster.status, 404);
});

test('HEAD /alapi/apk returns headers without incrementing downloads', async () => {
  const headRes = await reqJson('/alapi/apk', { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.text, '');
  assert.match(headRes.headers.get('content-disposition') || '', /AniPulse-v1\.1\.2\.apk/);
  assert.equal(fs.existsSync(path.join(data, 'analytics.json')), false);

  const getRes = await reqJson('/alapi/apk', { method: 'GET' });
  assert.equal(getRes.status, 200);
  assert.ok(getRes.text.includes('dummy-apk-payload'));
  const analytics = JSON.parse(fs.readFileSync(path.join(data, 'analytics.json'), 'utf8'));
  assert.equal(analytics.totalDownloads, 1);
});

test('Q2: повреждённый legal.json не прерывает доступ к документам и остаётся нетронутым', async () => {
  const file = path.join(data, 'legal.json');
  const original = fs.readFileSync(file);
  const broken = '{"contact":"incomplete';
  try {
    fs.writeFileSync(file, broken);
    const info = await reqJson('/alapi/legal');
    assert.equal(info.status, 200);
    assert.equal(info.headers.get('cache-control'), 'no-store');
    assert.ok(info.json?.contact && !info.text.includes('incomplete'));
    for (const route of ['/privacy', '/personal-data-consent', '/terms']) {
      const page = await reqJson(route);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.ok(page.text.includes('mailto:' + info.json.contact + '"'));
      assert.ok(!page.text.includes('incomplete'));
    }
    assert.ok(fs.readFileSync(file, 'utf8') === broken);
  } finally {
    fs.writeFileSync(file, original);
  }
  const recovered = await reqJson('/alapi/legal');
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get('cache-control'), 'public, max-age=300');
  assert.ok(recovered.json.operatorName === JSON.parse(original).operatorName);
});

test('legal HTML escaping, /for-right-holders 308 redirect, and assetlinks cache header', async () => {
  const privacy = await reqJson('/privacy');
  assert.equal(privacy.status, 200);
  assert.equal(privacy.text.includes('<script>alert(1)</script>'), false);
  assert.equal(privacy.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);

  const terms = await reqJson('/terms');
  assert.equal(terms.status, 200);
  assert.match(terms.text, /Android TV/);
  assert.match(terms.text, /ЮMoney/);

  const redir = await reqJson('/for-right-holders');
  assert.equal(redir.status, 308);
  assert.equal(redir.headers.get('location'), '/rightholders');

  const assetlinks = await reqJson('/.well-known/assetlinks.json');
  assert.equal(assetlinks.status, 200);
  assert.equal(assetlinks.headers.get('cache-control'), 'public, max-age=3600');
});

test('backup.js excludes secrets and symlinks and supports AES-256-GCM encryption', async () => {
  const bData = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-backup-data-'));
  const bOut = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-backup-out-'));
  try {
    fs.writeFileSync(path.join(bData, 'users.json'), '{"seq":1,"users":[{"id":1}]}');
    fs.writeFileSync(path.join(bData, 'sync.json'), '{"users":{}}');
    const { appendDeletionJournalEntry } = require('../account-deletion');
    for (const secretFile of EXCLUDED_FILES) {
      if (secretFile === 'registration-paused.flag') {
        fs.writeFileSync(path.join(bData, secretFile), JSON.stringify({ seqFloor: 1 }));
        continue;
      }
      if (secretFile === 'account-deletions.jsonl') {
        appendDeletionJournalEntry(path.join(bData, secretFile), { userId: 99, deletedAt: 1700000000000, seqFloor: 99, source: 'self_delete' });
      } else {
        fs.writeFileSync(path.join(bData, secretFile), `secret-${secretFile}`);
      }
    }
    try {
      fs.symlinkSync(path.join(bData, 'auth-secret'), path.join(bData, 'symlink-leak.json'));
    } catch (_) {
      // На Windows без прав разработчика создание symlink может быть запрещено
    }

    const plainArchive = await createBackup({ dataDir: bData, backupDir: bOut, keyFile: null, allowUnencrypted: true });
    assert.ok(plainArchive.endsWith('.json.gz'));
    const bundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(plainArchive)).toString('utf8'));
    assert.equal(bundle['users.json'], '{"seq":1,"users":[{"id":1}]}');
    assert.equal(bundle['sync.json'], '{"users":{}}');
    for (const secretFile of EXCLUDED_FILES) {
      assert.equal(Object.hasOwn(bundle, secretFile), false, secretFile);
    }
    assert.equal(Object.hasOwn(bundle, 'symlink-leak.json'), false);

    const key = crypto.randomBytes(32);
    const keyFile = path.join(bOut, 'backup.key');
    fs.writeFileSync(keyFile, key);
    const encArchive = await createBackup({ dataDir: bData, backupDir: bOut, keyFile });
    assert.ok(encArchive.endsWith('.json.gz.enc'));
    const raw = fs.readFileSync(encArchive);
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decryptedGz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const decryptedBundle = JSON.parse(zlib.gunzipSync(decryptedGz).toString('utf8'));
    assert.equal(decryptedBundle['users.json'], '{"seq":1,"users":[{"id":1}]}');
    for (const secretFile of EXCLUDED_FILES) {
      assert.equal(Object.hasOwn(decryptedBundle, secretFile), false, secretFile);
    }
  } finally {
    fs.rmSync(bData, { recursive: true, force: true });
    fs.rmSync(bOut, { recursive: true, force: true });
  }
});

test('H-01: concurrent registrations never collide on user.id or drop records', async () => {
  const [r1, r2] = await Promise.all([
    reqJson('/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'RaceUserOne', email: 'race1@anipulse-fixture.org', password: PASS, acceptTerms: true, privacyConsent: true },
    }),
    reqJson('/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'RaceUserTwo', email: 'race2@anipulse-fixture.org', password: PASS, acceptTerms: true, privacyConsent: true },
    }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const users = readUsers().users;
  const u1 = users.find(u => u.nick === 'RaceUserOne');
  const u2 = users.find(u => u.nick === 'RaceUserTwo');
  assert.ok(u1 && u2, 'both concurrently registered users must be persisted');
  assertRegistrationConsent(u1);
  assertRegistrationConsent(u2);
  assert.notEqual(u1.id, u2.id, 'user IDs must be strictly unique');
});

test('M-01: reserved and malformed nicks are rejected on registration', async () => {
  for (const badNick of ['AniPulse', 'admin', 'Bad<script>', 'Two  Spaces', 'Zero\u200BWidth', '__proto__']) {
    const r = await reqJson('/alapi/auth/register', {
      method: 'POST',
      body: { nick: badNick, email: `bad-${Math.random().toString(36).slice(2)}@anipulse-fixture.org`, password: PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(r.status, 400, `nick ${JSON.stringify(badNick)} must be rejected`);
  }
});

test('H-02: OAuth bind cookie is required for Android init and for Web /auth/exchange', async () => {
  const initAndroid = await reqJson('/alapi/auth/yandex?state=consent.2026-07-22');
  assert.equal(initAndroid.status, 302);
  const setCookie = initAndroid.headers.getSetCookie ? initAndroid.headers.getSetCookie().join('; ') : (initAndroid.headers.get('set-cookie') || '');
  assert.match(setCookie, /oauth_bind=/);
  const nonce = new URL(initAndroid.headers.get('location')).searchParams.get('state');
  const cbNoCookie = await reqJson(`/alapi/auth/yandex/callback?code=fake&state=${encodeURIComponent(nonce)}`);
  assert.equal(cbNoCookie.status, 400);

  // Проверяем привязку oauth_bind на POST /alapi/auth/exchange для веб-кода
  const rawCode = crypto.randomBytes(32).toString('base64url');
  const bindSecret = crypto.randomBytes(24).toString('base64url');
  const bindHash = crypto.createHash('sha256').update(bindSecret).digest('hex');
  const codeHash = crypto.createHash('sha256').update(rawCode).digest('hex');
  const statePath = path.join(data, 'oauth-state.json');
  const stateObj = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { pkce: {}, yandex: {}, codes: {} };
  stateObj.codes[codeHash] = { type: 'login', userId: 2, bindHash, exp: Date.now() + 60_000 };
  fs.writeFileSync(statePath, JSON.stringify(stateObj));

  const badEx = await reqJson('/alapi/auth/exchange', { method: 'POST', body: { code: rawCode } });
  assert.equal(badEx.status, 400);

  const rawCode2 = crypto.randomBytes(32).toString('base64url');
  const codeHash2 = crypto.createHash('sha256').update(rawCode2).digest('hex');
  const stateObj2 = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  stateObj2.codes[codeHash2] = { type: 'login', userId: 2, bindHash, exp: Date.now() + 60_000 };
  fs.writeFileSync(statePath, JSON.stringify(stateObj2));

  const okEx = await reqJson('/alapi/auth/exchange', {
    method: 'POST',
    headers: { cookie: `oauth_bind=${bindSecret}` },
    body: { code: rawCode2 },
  });
  assert.equal(okEx.status, 200);
  assert.equal(okEx.json.nick, 'Verified');
});

test('OAuth SW Navigation Preload & prefetch are ignored (204) without mutating cookies/state; repeat init reuses valid bind cookie', async () => {
  const statePath = path.join(data, 'oauth-state.json');

  // 1. SW Navigation Preload и Sec-Purpose: prefetch на init возвращают 204 без Set-Cookie
  for (const provider of ['yandex', 'vk']) {
    const preloadInit = await reqJson(`/alapi/auth/${provider}?state=web`, {
      headers: { 'service-worker-navigation-preload': 'true' },
    });
    assert.equal(preloadInit.status, 204);
    assert.equal(preloadInit.headers.get('set-cookie'), null);

    const prefetchInit = await reqJson(`/alapi/auth/${provider}?state=web`, {
      headers: { 'sec-purpose': 'prefetch' },
    });
    assert.equal(prefetchInit.status, 204);
    assert.equal(prefetchInit.headers.get('set-cookie'), null);
  }

  // 2. Реальный init выдаёт oauth_bind и state; повторный init с тем же cookie не перезаписывает секрет
  const initYa1 = await reqJson('/alapi/auth/yandex?state=web');
  assert.equal(initYa1.status, 302);
  const setCookie1 = initYa1.headers.getSetCookie ? initYa1.headers.getSetCookie().join('; ') : (initYa1.headers.get('set-cookie') || '');
  const bindMatch1 = setCookie1.match(/oauth_bind=([^;]+)/);
  assert.ok(bindMatch1, 'first init must issue oauth_bind');
  const bindSecret1 = bindMatch1[1];
  const nonce1 = new URL(initYa1.headers.get('location')).searchParams.get('state');

  const initYa2 = await reqJson('/alapi/auth/yandex?state=web', {
    headers: { cookie: `oauth_bind=${bindSecret1}` },
  });
  assert.equal(initYa2.status, 302);
  const setCookie2 = initYa2.headers.getSetCookie ? initYa2.headers.getSetCookie().join('; ') : (initYa2.headers.get('set-cookie') || '');
  const bindMatch2 = setCookie2.match(/oauth_bind=([^;]+)/);
  assert.ok(bindMatch2, 'second init must refresh oauth_bind');
  assert.equal(bindMatch2[1], bindSecret1, 'second init in same browser must preserve existing valid bind secret');

  // 3. SW Navigation Preload на callback (Яндекс и VK) возвращает 204 и НЕ удаляет nonce/state
  const preloadCbYa = await reqJson(`/alapi/auth/yandex/callback?code=fake&state=${encodeURIComponent(nonce1)}`, {
    headers: {
      'service-worker-navigation-preload': 'true',
      cookie: `oauth_bind=${bindSecret1}`,
    },
  });
  assert.equal(preloadCbYa.status, 204);
  assert.equal(preloadCbYa.headers.get('set-cookie'), null);
  const afterPreloadYa = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.ok(afterPreloadYa.yandex && afterPreloadYa.yandex[nonce1], 'yandex nonce must survive SW navigation preload');

  // Проверка VK callback против SW Navigation Preload
  const initVk = await reqJson('/alapi/auth/vk?state=web', {
    headers: { cookie: `oauth_bind=${bindSecret1}` },
  });
  assert.equal(initVk.status, 302);
  const vkState = new URL(initVk.headers.get('location')).searchParams.get('state');
  const preloadCbVk = await reqJson(`/alapi/auth/vk/callback?code=fake&state=${encodeURIComponent(vkState)}`, {
    headers: {
      'service-worker-navigation-preload': 'true',
      cookie: `oauth_bind=${bindSecret1}`,
    },
  });
  assert.equal(preloadCbVk.status, 204);
  assert.equal(preloadCbVk.headers.get('set-cookie'), null);
  const afterPreloadVk = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.ok(afterPreloadVk.pkce && afterPreloadVk.pkce[vkState], 'vk pkce state must survive SW navigation preload');

  // 4. Неверный cookie на реальном callback всё равно жёстко отклоняется (400)
  const badBindCb = await reqJson(`/alapi/auth/yandex/callback?code=fake&state=${encodeURIComponent(nonce1)}`, {
    headers: { cookie: 'oauth_bind=wrong_secret_value_0123456789abcdef' },
  });
  assert.equal(badBindCb.status, 400);
});

test('M-02: IPv6 addresses within same /64 share auth rate-limit bucket', async () => {
  for (let i = 1; i <= 5; i++) {
    const r = await reqJson('/alapi/auth/login', {
      method: 'POST',
      ip: `2001:db8:abcd:1234::${i}`,
      body: { login: 'nobody-ipv6@example.test', password: 'wrong-' + i },
    });
    assert.equal(r.status, 401);
  }
  const blocked = await reqJson('/alapi/auth/login', {
    method: 'POST',
    ip: '2001:db8:abcd:1234::9999',
    body: { login: 'nobody-ipv6@example.test', password: 'wrong-6' },
  });
  assert.equal(blocked.status, 429);
});

test('M-10 & L-06: /alapi/donate/pay prefers authenticated userId over forged uid and blocks direct Shikimori blocked poster paths', async () => {
  const login = await reqJson('/alapi/auth/login', {
    method: 'POST',
    body: { login: 'Verified', password: PASS },
  });
  assert.equal(login.status, 200);
  const payRes = await reqJson('/alapi/donate/pay?sum=250&uid=99999', {
    headers: { authorization: `Bearer ${login.json.token}` },
  });
  assert.equal(payRes.status, 200);
  assert.match(payRes.text, /value="ap_2"/);
  assert.equal(payRes.text.includes('value="ap_99999"'), false);

  const blockedPoster = await reqJson('/alapi/shikimori/uploads/poster/animes/1535/main.webp');
  assert.equal(blockedPoster.status, 404);
});

test('L-05: analytics-store and bug-report-store ignore Object.prototype keys like toString and constructor', async () => {
  const analyticsStore = require('../analytics-store');
  const bugReportStore = require('../bug-report-store');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-proto-'));
  try {
    const aFile = path.join(tmpDir, 'analytics.json');
    analyticsStore.recordHeartbeat(aFile, { installId: 'deadbeef-1111-2222-3333-444455556666', platform: 'web', version: 'toString', source: 'constructor', event: 'heartbeat' });
    const sum = analyticsStore.summary(aFile);
    assert.equal(sum.versions.toString, 1);
    assert.equal(Object.hasOwn(sum.sources, 'constructor'), false);

    const bFile = path.join(tmpDir, 'bugs.jsonl');
    bugReportStore.recordBugReport(bFile, bugReportStore.buildBugReportRecord({ text: 'test bug', appVersion: 'toString' }));
    bugReportStore.recordBugReport(bFile, bugReportStore.buildBugReportRecord({ text: 'test bug 2', appVersion: 'constructor' }));
    const bSum = bugReportStore.summarizeBugReports(bFile);
    // Сводка допускает только номера версий. Оба произвольных ключа учитываются без вывода текста.
    assert.equal(bSum.byVersion.unknown, 2);
    assert.deepEqual(Object.keys(bSum.byVersion), ['unknown']);
    assert.equal(Object.hasOwn(bSum.byVersion, 'toString'), false);
    assert.equal(Object.hasOwn(bSum.byVersion, 'constructor'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
