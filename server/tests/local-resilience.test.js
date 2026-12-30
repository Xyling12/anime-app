'use strict';

// Контракты SyncGatewayApi.kt, SyncRepository.kt и AuthGatewayApi.kt.
// Тесты работают на настоящем локальном шлюзе. APK и внешние провайдеры не нужны.
require('../../scripts/q1-local.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { stopChildAndCleanup } = require('./_cleanup');

const root = path.resolve(__dirname, '../..');
const gatewayPath = path.join(root, 'server/gateway.js');
const guard = path.join(root, 'scripts/q1-local.cjs');
const drillUrl = pathToFileURL(path.join(root, 'scripts/ops-backup-drill.mjs')).href;
const loopback = '127.0.0.1';

async function sandbox(t, { source } = {}) {
  const { buildIsolatedGatewayEnv } = await import(drillUrl);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-resilience-'));
  let child;
  let base;
  t.after(() => stopChildAndCleanup(child, dir));
  fs.writeFileSync(path.join(dir, 'account-deletions.jsonl'), '', { mode: 0o600 });

  async function start(delay) {
    const env = buildIsolatedGatewayEnv(dir, 1);
    // Просим ОС сразу зарезервировать свободный порт, без гонки между тестами.
    env.ANIPULSE_PORT = '0';
    if (delay === 'default') delete env.ANIPULSE_SYNC_WRITE_DELAY_MS;
    const args = ['--require', guard];
    if (source) {
      env.ANIPULSE_TEST_SOURCE = source;
      args.push('--require', path.join(__dirname, '_local-source.cjs'));
    }
    child = spawn(process.execPath, [...args, gatewayPath], {
      cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Шлюз не готов за 15 секунд')), 15000);
      let output = '';
      child.once('error', () => { clearTimeout(timer); reject(new Error('Не удалось запустить шлюз')); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Шлюз остановился до готовности')); });
      child.stdout.on('data', chunk => {
        output = (output + chunk).slice(-200);
        const found = output.match(/AniPulse gateway on [^:]+:(\d+)\s/);
        if (found) {
          clearTimeout(timer);
          resolve('http://' + loopback + ':' + found[1] + '/alapi/');
        }
      });
    });
  }
  await start();

  async function restart(delay) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    await start(delay);
  }

  function send(route, auth, payload) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth) headers.Authorization = 'Bearer ' + auth;
    return fetch(base + route, {
      method: payload === undefined ? 'GET' : 'POST',
      headers, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
  }
  async function api(route, auth, payload, expected = 200) {
    const res = await send(route, auth, payload);
    assert.equal(res.status, expected, route + ' вернул HTTP ' + res.status);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    return res.json();
  }
  async function register(nick) {
    const registered = await api('auth/register', null, {
      nick, email: nick.toLowerCase() + '@anipulse-fixture.org',
      password: randomBytes(22).toString('hex') + 'A!', acceptTerms: true, privacyConsent: true,
    });
    assert.equal(typeof registered.token, 'string');
    return registered.token;
  }
  return { api, send, register, restart };
}

function handsetPayload(updatedAt) {
  // Старый клиент опускает значения по умолчанию, в том числе profileId и deleted.
  return {
    progress: [{ animeId: 42, episode: 2, positionMs: 88000, durationMs: 120000, updatedAt }],
    favorites: [{ animeId: 42, status: 'watching', updatedAt }],
    hiddenContinue: { 42: updatedAt },
  };
}

test('Локальный шлюз: обрыв между шлюзом и телефоном, авария до отложенной записи и повтор из локальной базы', async t => {
  const { api, send, register, restart } = await sandbox(t);
  const auth = await register('ReconnectSample');
  await restart('default');
  const pending = handsetPayload(Date.now());
  let upstreamStatus;
  const bridge = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const processed = await send('sync', auth, JSON.parse(Buffer.concat(chunks).toString('utf8')));
      upstreamStatus = processed.status;
      await processed.arrayBuffer();
    } finally {
      // Прокси потерял соединение после обработки запроса, клиент не видел даже заголовков.
      res.destroy();
    }
  });
  bridge.listen(0, loopback);
  await once(bridge, 'listening');
  t.after(() => bridge.close());
  await assert.rejects(fetch('http://' + loopback + ':' + bridge.address().port, {
    method: 'POST', body: JSON.stringify(pending), signal: AbortSignal.timeout(10000),
  }), { name: 'TypeError' });
  assert.equal(upstreamStatus, 200);
  const before = await api('sync', auth);
  assert.equal(before.progress[0].positionMs, 88000);
  await restart();
  // Не требуем потери данных. Повтор должен быть безопасен и при успевшей записи, и без неё.
  await api('sync', auth, pending);
  await api('sync', auth, pending);
  await restart();
  assert.deepEqual(await api('sync', auth), before);
});

test('Локальный шлюз: обрыв ответа, повтор после аварийного перезапуска и параллельные устройства', async t => {
  const { api, send, register, restart } = await sandbox(t);
  const [phone, other] = await Promise.all([register('PhoneSample'), register('OtherSample')]);
  const now = Date.now() - 3000;
  const payload = handsetPayload(now);
  // Клиент знает, что запрос ушёл, но не располагает телом ответа. Шлюз настроен на синхронную запись.
  const first = await send('sync', phone, payload);
  assert.equal(first.status, 200);
  await first.body.cancel();
  await restart();
  const recovered = await api('sync', phone);
  assert.equal(recovered.profileId, 'main');
  assert.equal(recovered.progress.length, 1);
  assert.equal(recovered.progress[0].positionMs, 88000);
  const qr = await api('auth/tv-code', null, {});
  const poll = { code: qr.code, pollSecret: qr.pollSecret };
  assert.equal((await api('auth/tv-poll', null, poll)).status, 'pending');
  assert.equal((await api('auth/tv-approve', phone, { code: qr.code })).ok, true);
  const tv = await api('auth/tv-poll', null, poll);
  assert.equal(tv.status, 'approved');
  assert.equal(typeof tv.token, 'string');
  assert.equal(tv.nick, 'PhoneSample');
  await Promise.all([
    api('sync', tv.token, { profileId: 'main', progress: [{ animeId: 42, episode: 2, updatedAt: now + 2, positionMs: 96000 }] }),
    api('sync', phone, payload),
    api('sync', phone, { progress: [{ animeId: 42, episode: 3, updatedAt: now + 1 }] }),
    api('sync', other, { favorites: [{ animeId: 77, status: 'planned', updatedAt: now }] }),
  ]);
  await restart();
  const state = await api('sync?profileId=main', tv.token);
  assert.deepEqual(state, await api('sync', phone));
  assert.equal(state.progress.length, 2);
  assert.equal(state.progress.find(item => item.episode === 2).positionMs, 96000);
  assert.equal(state.favorites.length, 1);
  assert.equal(state.favorites[0].status, 'watching');
  assert.equal(state.hiddenContinue['42'], now);
  const isolated = await api('sync', other);
  assert.equal(isolated.progress.length, 0);
  assert.deepEqual(isolated.favorites.map(item => item.animeId), [77]);
});

test('Локальный шлюз: устаревший QR после сбоя и удалённый профиль не возвращают основной профиль', async t => {
  const { api, register, restart } = await sandbox(t);
  const phone = await register('ProfileSample');
  const first = await api('auth/tv-code', null, {});
  assert.equal(first.ok, true);
  assert.ok(first.expiresInSec > 0);
  await api('auth/tv-approve', phone, { code: first.code });
  await restart();
  const expired = await api('auth/tv-poll', null, { code: first.code, pollSecret: first.pollSecret }, 410);
  assert.equal(expired.status, 'expired');
  assert.equal(Object.hasOwn(expired, 'token'), false);
  const replacement = await api('auth/tv-code', null, {});
  await api('auth/tv-approve', phone, { code: replacement.code });
  const approved = await api('auth/tv-poll', null, { code: replacement.code, pollSecret: replacement.pollSecret });
  assert.equal(approved.status, 'approved');
  const main = await api('sync', phone, handsetPayload(Date.now()));
  const missing = await api('sync?profileId=p_gone1', approved.token, undefined, 409);
  assert.equal(missing.error, 'profile_not_found');
  assert.equal(Object.hasOwn(missing, 'progress'), false);
  assert.deepEqual(await api('sync', approved.token), main);
});

test('Локальный шлюз: повтор до удаления с тем же updatedAt не воскрешает прогресс и закладку', async t => {
  const { api, register } = await sandbox(t);
  const auth = await register('TombstoneSample');
  const updatedAt = Date.now() - 1000;
  const old = handsetPayload(updatedAt);
  const remove = {
    progress: [{ animeId: 42, episode: 2, deleted: true, updatedAt }],
    favorites: [{ animeId: 42, deleted: true, updatedAt }],
  };
  await api('sync', auth, old);
  await api('sync', auth, remove);
  const replay = await api('sync', auth, old);
  assert.equal(replay.progress[0].deleted, true);
  assert.equal(replay.favorites[0].deleted, true);
  const fresh = await api('sync', auth, handsetPayload(updatedAt + 1));
  assert.equal(fresh.progress[0].deleted, false);
  assert.equal(fresh.favorites[0].deleted, false);
});

test('Локальный шлюз: полный пакет Android без batchVersion сохраняет свежий хвост большой библиотеки', async t => {
  const { api, register } = await sandbox(t);
  const auth = await register('CollectionSample');
  const base = Date.now() - 10000;
  const progress = Array.from({ length: 5001 }, (_, i) => ({ animeId: i + 1, episode: 1, updatedAt: base + i }));
  const favorites = Array.from({ length: 2001 }, (_, i) => ({ animeId: i + 1, status: 'planned', updatedAt: base + i }));
  const hiddenContinue = Object.fromEntries(progress.map(item => [item.animeId, item.updatedAt]));
  await api('sync', auth, { profileId: 'main', progress, favorites, hiddenContinue });
  const state = await api('sync', auth);
  assert.equal(state.progress.length, 5000);
  assert.equal(state.favorites.length, 2000);
  assert.equal(Object.keys(state.hiddenContinue).length, 2000);
  assert.ok(state.progress.some(item => item.animeId === 5001));
  assert.ok(state.favorites.some(item => item.animeId === 2001));
  assert.equal(state.hiddenContinue['5001'], base + 5000);
  assert.equal(Object.hasOwn(state.hiddenContinue, '1'), false);
});

test('Локальный шлюз: при недоступности каталога есть устаревшая карточка, повтор без кеша и рабочий sync', async t => {
  const requests = [];
  let online = true;
  const source = http.createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(online ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(online ? { id: Number(req.url.split('/').pop()), name: 'Sample' } : { error: 'unavailable' }));
  });
  source.listen(0, loopback);
  await once(source, 'listening');
  t.after(async () => {
    const closed = once(source, 'close');
    source.close();
    source.closeAllConnections();
    await closed;
  });
  const { api, send, register } = await sandbox(t, { source: 'http://' + loopback + ':' + source.address().port });
  const auth = await register('CatalogSample');
  const route = 'shikimori/api/animes/';
  const warm = await api(route + '58514');
  assert.equal(warm.id, 58514);
  online = false;
  const [stale, unavailable, sync] = await Promise.all([
    send(route + '58514'), send(route + '52991'), api('sync', auth, handsetPayload(Date.now())),
  ]);
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get('x-anipulse-stale'), '1');
  assert.deepEqual(await stale.json(), warm);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('cache-control'), 'no-store');
  await unavailable.body.cancel();
  assert.equal(sync.progress[0].positionMs, 88000);
  online = true;
  assert.equal((await api(route + '52991')).id, 52991);
  assert.equal(requests.filter(route => route === '/api/animes/58514').length, 2);
  assert.equal(requests.filter(route => route === '/api/animes/52991').length, 2);
});
