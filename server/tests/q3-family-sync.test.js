'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, scryptSync } = require('node:crypto');
const { sandbox } = require('./_gateway-sandbox');

async function family(t, options = {}) {
  const login = 'LocalFamily';
  const password = randomBytes(22).toString('hex');
  const salt = randomBytes(16).toString('hex');
  const s = await sandbox(t, { ...options, users: [{
    id: 1, nick: login, email: 'family@example.invalid', emailVerified: true,
    pass: salt + ':' + scryptSync(password, salt, 32).toString('hex'),
    plusUntil: Date.now() + 86400000, paidKeeper: true,
  }] });
  const { token } = await s.api('auth/login', null, { login, password });
  const ids = ['main'];
  for (const name of ['Зал', 'Комната']) {
    ids.push((await s.api('profiles', token, { action: 'create', name })).profile.id);
  }
  const other = await s.register('AnotherViewer');
  await s.restart('default');
  const read = (profileId, who = token) => s.api('sync?profileId=' + profileId, who);
  const removeAccount = () => s.api('auth/delete-account', token, { confirm: 'DELETE', password });
  return { ...s, ids, token, other, read, removeAccount, journal: path.join(s.dataDir, 'sync.pending.json') };
}

function item(profileId, n, episode = 1) {
  return { profileId, progress: [{ episode, animeId: 42, positionMs: n * 1000, durationMs: 1200000, updatedAt: Date.now() }] };
}

test('Семья: три одновременных просмотра не расходуют квоту друг друга, у одного профиля остаётся лимит', async t => {
  const { ids, token, api, send, read, other } = await family(t);
  for (let n = 1; n <= 80; n++) {
    await Promise.all(ids.map(async (id, i) => {
      const result = await api('sync', token, item(id, n + i * 100));
      assert.equal(result.profileId, id);
      assert.equal(result.progress[0].positionMs, (n + i * 100) * 1000);
    }));
  }
  for (let n = 81; n <= 180; n++) await api('sync', token, item('main', n));
  const limited = await send('sync', token, { progress: item('main', 181).progress });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0 && Number(limited.headers.get('retry-after')) <= 3600);
  await limited.arrayBuffer();
  for (let n = 81; n <= 180; n++) {
    await api('sync', token, item(ids[1], n + 120));
    await api('sync', token, item(ids[2], n + 220));
  }
  await api('sync', token, item(ids[2], 401), 429);
  await api('sync', other, item('main', 500));
  assert.equal((await read('main')).progress[0].positionMs, 180000);
  assert.equal((await read(ids[1])).progress[0].positionMs, 300000);
  assert.equal((await read(ids[2])).progress[0].positionMs, 400000);
  assert.equal((await read('main', other)).progress[0].positionMs, 500000);
});

test('SIGKILL сразу после ответа: восстановление разных позиций и избранного по профилям без повторного POST', async t => {
  const { ids, api, token, other, restart, read, journal } = await family(t);
  await api('sync', other, item('main', 89));
  for (const [i, id] of ids.entries()) {
    await api('sync', token, { ...item(id, 21 + i), hiddenContinue: { 501: 1000 + i } });
    await api('sync', token, { ...item(id, 31 + i), favorites: [{ animeId: 70 + i, status: 'planned', updatedAt: Date.now() }] });
  }
  await restart('default');
  for (const [i, id] of ids.entries()) {
    const state = await read(id);
    assert.equal(state.progress[0]?.positionMs, (31 + i) * 1000);
    assert.equal(state.favorites[0]?.animeId, 70 + i);
    assert.equal(state.hiddenContinue['501'], 1000 + i);
  }
  assert.equal((await read('main', other)).progress[0]?.positionMs, 89000);
  assert.equal(fs.existsSync(journal), false);
  await restart();
  assert.equal((await read('main')).progress[0]?.positionMs, 31000);
});

test('Просроченная копия журнала после удаления профиля не восстанавливает его данные', async t => {
  const { token, ids, api, restart, read, journal, dataDir } = await family(t);
  await api('sync', token, item('main', 10));
  await api('sync', token, item(ids[1], 20));
  const old = fs.readFileSync(journal);
  await api('profiles', token, { action: 'delete', id: ids[1] });
  assert.equal(fs.existsSync(journal), false);
  fs.writeFileSync(journal, old);
  await restart('default');
  assert.equal((await read('main')).progress[0]?.positionMs, 10000);
  await api('sync?profileId=' + ids[1], token, undefined, 409);
  const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'sync.json')));
  assert.equal(Object.hasOwn(state.users, '1::' + ids[1]), false);
});

test('Журнал: при отказе диска не подтверждаем повтор до надёжного сохранения', async t => {
  const { token, api, restart, read, journal } = await family(t);
  fs.mkdirSync(journal);
  const update = item('main', 78);
  try {
    await api('sync', token, update, 503);
    await api('sync', token, update, 503);
  } finally {
    fs.rmdirSync(journal);
  }
  await api('sync', token, update);
  await restart();
  assert.equal((await read('main')).progress[0].positionMs, 78000);
});

test('Крупная запись одного профиля не вытесняет прежнее подтверждение до замены общей базы', async t => {
  const { token, api, ids, restart, read, dataDir } = await family(t, { pauseSyncWrites: true });
  await api('sync', token, item('main', 22));
  const large = { progress: Array.from({ length: 1700 }, (_, i) =>
    ({ ...item('main', 32, i + 1).progress[0], title: 'А'.repeat(190) })) };
  const upload = api('sync', token, large).catch(() => null);
  const marker = path.join(dataDir, 'pending-1');
  for (let i = 0; i < 250 && !fs.existsSync(marker); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(marker));
  await api('sync', token, item(ids[1], 91));
  await restart('default');
  assert.equal(await upload, null);
  assert.equal((await read('main')).progress[0]?.positionMs, 22000);
  assert.equal((await read(ids[1])).progress[0]?.positionMs, 91000);
});

test('Сохранённый момент и прогресс другого профиля переживают перезапуск', async t => {
  const { token, api, ids, restart, read } = await family(t);
  await api('sync', token, item(ids[1], 99));
  const { moment } = await api('moments', token, { animeId: 42, episode: 1, timeSec: 8 });
  await restart('default');
  assert.equal((await api('moments', token)).moments[0].id, moment.id);
  assert.equal((await read(ids[1])).progress[0]?.positionMs, 99000);
});

test('Удаление аккаунта очищает журнал семьи, другой владелец сохраняет свою позицию', async t => {
  const { ids, api, token, other, restart, read, journal, dataDir, removeAccount } = await family(t);
  await api('sync', other, item('main', 170));
  for (const id of ids) await api('sync', token, item(id, 42));
  const pending = fs.readFileSync(journal);
  await removeAccount();
  assert.equal(fs.existsSync(journal), false);
  // Имитируем остаток предыдущего журнала при откате только файла синхронизации.
  fs.writeFileSync(journal, pending);
  await restart('default');
  await api('sync', token, undefined, 401);
  assert.equal((await read('main', other)).progress[0]?.positionMs, 170000);
  const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'sync.json')));
  assert.deepEqual(Object.keys(state.users), ['2']);
  assert.equal(fs.existsSync(journal), false);
});

test('Одновременная новая позиция во время записи другого профиля остаётся в журнале после сброса', async t => {
  const { token, api, ids, restart, read, dataDir } = await family(t, { pauseSyncWrites: true });
  await api('sync', token, item(ids[1], 12));
  const deletion = api('sync', token, { progress: [{ animeId: 7, episode: 1, updatedAt: Date.now(), deleted: true }] });
  const marker = path.join(dataDir, 'pending-1');
  for (let i = 0; i < 250 && !fs.existsSync(marker); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(marker));
  try {
    await api('sync', token, item(ids[1], 37));
  } finally {
    fs.unlinkSync(marker);
    await deletion;
  }
  await restart('default');
  assert.equal((await read(ids[1])).progress[0].positionMs, 37000);
  assert.equal((await read('main')).progress[0].deleted, true);
});
