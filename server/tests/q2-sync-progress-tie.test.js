'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { sandbox } = require('./_gateway-sandbox');

test('Q2: равное время сохраняет дальнюю позицию и отметку о просмотре в обоих порядках', async t => {
  const { api, register } = await sandbox(t);
  const auth = await register('SyncTie');
  const stamp = Date.now() - 1000;
  const base = { animeId: 42, updatedAt: stamp };
  const short = { ...base, positionMs: 8000, durationMs: 15000, watched: true, dubId: 'short' };
  const long = { ...base, positionMs: 120000, durationMs: 600000, watched: false, dubId: 'long' };
  const send = (one, two) => api('sync', auth, {
    progress: [{ ...one, episode: 1 }, { ...two, episode: 2 }],
  });
  const positions = response => response.progress
    .map(p => [p.episode, p.positionMs, p.durationMs, p.watched, p.dubId, p.deleted, p.updatedAt])
    .sort((a, b) => a[0] - b[0]);
  const expected = [1, 2].map(ep => [ep, 120000, 600000, true, 'long', false, stamp]);

  await send(short, long);
  const merged = await send(long, short);
  assert.deepEqual(positions(merged), expected);
  assert.ok(merged.progress.every(p => !Object.hasOwn(p, 'ranking')));
  assert.deepEqual(positions(await send(short, long)), expected);
  assert.deepEqual(positions(await api('sync', auth, { progress: merged.progress })), expected);
  assert.deepEqual(positions(await api('sync', auth)), expected);

  // Отметка с короткого ролика не превращает частичный просмотр длинной версии в зачтённый.
  const { stats } = await api('user?nick=SyncTie', auth);
  assert.equal(stats.watchedEpisodes, 0);
  assert.equal(stats.watchMinutes, 4);

  const rewind = { ...long, positionMs: 3000, updatedAt: stamp + 1 };
  const tombstone = { ...base, deleted: true };
  await send(rewind, tombstone);
  const repeated = await send(tombstone, long);
  assert.deepEqual(positions(repeated), [
    [1, 3000, 600000, false, 'long', false, stamp + 1],
    [2, 0, 0, false, null, true, stamp],
  ]);
});
