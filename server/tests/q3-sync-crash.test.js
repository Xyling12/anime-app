'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sandbox } = require('./_gateway-sandbox');

async function fixture(t, options) {
  const s = await sandbox(t, options);
  const auth = await s.register('CrashPrimary');
  const other = await s.register('CrashNeighbor');
  const item = { animeId: 42, episode: 1, updatedAt: Date.now() - 1000 };
  const seed = {
    progress: [{ ...item, positionMs: 20000, durationMs: 120000 }],
    favorites: [{ ...item, title: 'Title', status: 'watching' }],
  };
  const removed = { ...item, updatedAt: item.updatedAt + 1, deleted: true };
  await s.api('sync', auth, seed);
  const neighbor = await s.api('sync', other, seed);
  await s.restart('default');
  return { ...s, auth, other, neighbor, seed, removed };
}

test('Подтверждение удаления не ждёт следующей записи другого аккаунта', async t => {
  const { api, send, auth, other, removed, dataDir, restart } = await fixture(t, { pauseSyncWrites: true });
  const sleep = require('node:timers/promises').setTimeout;
  const marker = i => path.join(dataDir, 'pending-' + i);
  async function waitFor(i) {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(marker(i))) {
      assert.ok(Date.now() < deadline, 'Нет записи ' + i);
      await sleep(20);
    }
  }
  const remove = owner => api('sync', owner, { progress: [removed] });
  const first = remove(auth);
  await waitFor(1);
  const second = remove(other);
  try {
    // У второго запроса уже есть изменение в памяти, но ещё нет подтверждения.
    for (let i = 0; i < 80; i++) {
      const response = await send('sync', other);
      const { status } = response;
      await response.arrayBuffer();
      if (status === 503) break;
      assert.ok(i < 79, 'Второе удаление не принято');
      assert.equal(status, 200);
      await sleep(20);
    }
    fs.unlinkSync(marker(1));
    await waitFor(2);
    const result = await Promise.race([first, sleep(1500, null, { ref: false })]);
    assert.equal(result?.progress[0].deleted, true);
  } finally {
    for (const i of [1, 2]) fs.rmSync(marker(i), { force: true });
    await Promise.allSettled([first, second]);
  }
  assert.equal((await second).progress[0].deleted, true);
  await restart('default');
  for (const owner of [auth, other]) assert.equal((await api('sync', owner)).progress[0].deleted, true);
});

for (const field of ['progress', 'favorites']) {
  test('После аварии подтверждённое удаление не отменяется старым клиентом: ' + field, async t => {
    const { api, restart, auth, other, neighbor, seed, removed } = await fixture(t);
    const result = await api('sync', auth, { [field]: [removed] });
    assert.equal(result[field][0].deleted, true);
    await restart('default');
    assert.equal((await api('sync', auth))[field][0].deleted, true);
    assert.equal((await api('sync', auth, seed))[field][0].deleted, true);
    assert.deepEqual(await api('sync', other), neighbor);
  });
}

test('Отказ диска не подтверждает удаление или его повтор. Другой аккаунт доступен', async t => {
  const { api, auth, other, neighbor, restart, dataDir, removed } = await fixture(t);
  const payload = { progress: [removed] };
  await api('sync', auth);
  // В одноразовой базе делаем невозможной атомарную замену файла.
  const file = path.join(dataDir, 'sync.json');
  fs.renameSync(file, file + '.old');
  fs.mkdirSync(file);
  try {
    for (let i = 0; i < 2; i++) await api('sync', auth, payload, 503);
    await api('sync', auth, undefined, 503);
    assert.deepEqual(await api('sync', other), neighbor);
  } finally {
    fs.rmdirSync(file);
    fs.renameSync(file + '.old', file);
  }
  await api('sync', auth, payload);
  await restart('default');
  assert.equal((await api('sync', auth)).progress[0].deleted, true);
  assert.deepEqual(await api('sync', other), neighbor);
});

test('Повтор уже записанного удаления не требует перезаписи базы на каждом тике плеера', async t => {
  const { api, auth, dataDir, removed, seed } = await fixture(t);
  const favorites = [removed];
  await api('sync', auth, { favorites });
  const file = path.join(dataDir, 'sync.json');
  const before = fs.readFileSync(file, 'utf8');
  const progress = [{ ...seed.progress[0], positionMs: 26000, updatedAt: Date.now() }];
  const result = await api('sync', auth, { progress, favorites });
  assert.equal(result.progress[0].positionMs, 26000);
  assert.equal(result.favorites[0].deleted, true);
  assert.ok(fs.readFileSync(file, 'utf8') === before);
});

test('Удаление ранее сохранённого момента переживает немедленную остановку шлюза', async t => {
  const { api, send, auth, restart, dataDir } = await fixture(t);
  const file = path.join(dataDir, 'sync.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const moment = { id: 'abcdef01', animeId: 42, episode: 1, timeSec: 8 };
  state.users['1'].moments = [moment];
  fs.writeFileSync(file, JSON.stringify(state));
  await restart('default');
  assert.equal((await api('moments', auth)).moments[0].id, moment.id);
  const response = await send('moments?id=' + moment.id, auth, undefined, 'DELETE');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  await restart('default');
  assert.deepEqual((await api('moments', auth)).moments, []);
});
