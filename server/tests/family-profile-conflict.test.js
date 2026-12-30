'use strict';

require('../../scripts/q1-local.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes, scryptSync } = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { sandbox, loopback } = require('./_gateway-sandbox');

async function fixture(t) {
  const calls = [];
  const source = http.createServer((req, res) => {
    calls.push(req.url);
    if (req.url === '/api/users/101/anime_rates') {
      const finish = () => res.end(JSON.stringify([{ status: 'planned', anime: { id: 52991, name: 'Тест' } }]));
      if (source.listenerCount('rates')) source.emit('rates', finish);
      else finish();
      return;
    }
    res.end(JSON.stringify({ id: 101, nickname: 'Sample' }));
  });
  source.listen(0, loopback);
  await once(source, 'listening');
  t.after(() => { source.close(); source.closeAllConnections(); });
  const salt = randomBytes(12).toString('hex');
  const password = randomBytes(18).toString('hex');
  const login = 'ProfileSample';
  const { send, api } = await sandbox(t, {
    source: 'http://' + loopback + ':' + source.address().port,
    users: [{
      id: 1, nick: login, email: 'sample@test.local', emailVerified: true,
      pass: salt + ':' + scryptSync(password, salt, 32).toString('hex'),
      plusUntil: Date.now() + 86400000, paidKeeper: true,
    }],
  });
  const { token } = await api('auth/login', null, { login, password });
  const request = (route, body, method) => send(route, token, body, method);
  const ok = (route, body) => api(route, token, body);
  const profile = (await ok('profiles', { action: 'create', name: 'Зал' })).profile.id;
  const remove = () => ok('profiles', { action: 'delete', id: profile });
  return { request, ok, profile, remove, source, calls };
}

async function conflict(response) {
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'profile_not_found' });
}

const moment = { animeId: 42, episode: 2, timeSec: 8, note: 'Тест' };

test('Удалённый профиль не открывает аналитику, экспорт или моменты основного профиля', async t => {
  const { request, ok, profile, remove } = await fixture(t);
  const q = '?profileId=' + profile;
  await ok('moments', moment);
  for (const route of ['sync', 'moments', 'profile/export', 'profile/analytics']) {
    assert.equal((await ok(route)).profileId, 'main');
    assert.equal((await ok(route + q)).profileId, profile);
  }
  await remove();
  for (const route of ['sync', 'moments', 'profile/export', 'profile/analytics']) {
    await conflict(await request(route + q));
    await conflict(await request(route + '?profileId=main&profileId=' + profile));
    assert.equal((await ok(route + '?profileId=main')).profileId, 'main');
  }
  await conflict(await request('sync' + q, { profileId: 'main' }));
  await conflict(await request('sync?profileId=main', { profileId: profile }));
});

test('Устаревший ID в URL или теле не создаёт и не удаляет момент в основном профиле', async t => {
  const { request, ok, profile, remove } = await fixture(t);
  const main = (await ok('moments', moment)).moment;
  const q = '?profileId=' + profile;
  assert.equal((await ok('moments' + q, moment)).profileId, profile);
  await remove();
  await conflict(await request('moments', { ...moment, profileId: profile }));
  await conflict(await request('moments' + q, moment));
  await conflict(await request('moments' + q, { ...moment, profileId: 'main' }));
  await conflict(await request('moments' + q + '&id=' + main.id, undefined, 'DELETE'));
  await conflict(await request('moments', { id: main.id, profileId: profile }, 'DELETE'));
  await conflict(await request('moments?id=' + main.id, { profileId: profile }, 'DELETE'));
  const tooLarge = await request('moments?id=' + main.id, { note: 'x'.repeat(4096), profileId: profile }, 'DELETE');
  assert.equal(tooLarge.status, 413);
  assert.deepEqual((await ok('moments')).moments, [main]);
  assert.equal((await request('moments?id=' + main.id, undefined, 'DELETE')).status, 200);
  assert.deepEqual((await ok('moments')).moments, []);
});

test('Действующий ID в URL и теле направляет импорт только в выбранный семейный профиль', async t => {
  const { ok, profile } = await fixture(t);
  const q = '?profileId=' + profile;
  const body = { nickname: 'Sample' };
  const result = await ok('import/shikimori' + q, body);
  assert.equal(result.profileId, profile);
  assert.equal(result.imported, 1);
  const repeated = await ok('import/shikimori', { ...body, profileId: profile });
  assert.equal(repeated.profileId, profile);
  assert.equal(repeated.skipped, 1);
  assert.equal((await ok('profile/export' + q)).favorites.length, 1);
  assert.deepEqual((await ok('profile/export')).favorites, []);
});

test('Импорт в удалённый профиль останавливается до обращения к источнику, без ID работает основной', async t => {
  const { request, ok, profile, remove, calls } = await fixture(t);
  await remove();
  const body = { nickname: 'Sample' };
  await conflict(await request('import/shikimori', { ...body, profileId: profile }));
  await conflict(await request('import/shikimori?profileId=' + profile, body));
  assert.equal(calls.length, 0);
  assert.deepEqual((await ok('profile/export')).favorites, []);
  const result = await ok('import/shikimori', body);
  assert.equal(result.profileId, 'main');
  assert.equal(result.imported, 1);
});

test('Удаление семейного профиля во время импорта не переносит результат в основной', async t => {
  const { request, ok, profile, remove, source } = await fixture(t);
  const rates = once(source, 'rates', { signal: AbortSignal.timeout(6000) });
  const response = request('import/shikimori', { nickname: 'Sample', profileId: profile });
  const [finish] = await rates;
  try { await remove(); } finally { finish(); }
  await conflict(await response);
  assert.deepEqual((await ok('profile/export')).favorites, []);
});
