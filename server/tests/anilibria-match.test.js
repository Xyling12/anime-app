'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  buildAnilibriaSearchQueries,
  strictSeasonNamesMatch,
  pickAnilibriaRelease,
  summarizeAnilibriaRelease,
  mergeRecentUpdates,
} = require('../anilibria-match');

test('buildAnilibriaSearchQueries keeps originals and adds base titles without subtitle/year', () => {
  const queries = buildAnilibriaSearchQueries([
    'Магия и мускулы: Экзамен на звание Вестника Бога',
    'Hunter x Hunter (2011)',
    'Hunter x Hunter (2011)',
  ]);
  assert.deepEqual(queries, [
    'Магия и мускулы: Экзамен на звание Вестника Бога',
    'Hunter x Hunter (2011)',
    'Магия и мускулы',
    'Hunter x Hunter',
  ]);
});

test('pickAnilibriaRelease matches exact shikimori.id or mal.id over conflicting titles', () => {
  const candidates = [
    { id: 100, name: { main: 'Фрирен 2', english: 'Frieren 2' }, shikimori: { id: 59978 } },
    { id: 101, name: { main: 'Провожающая в последний путь Фрирен', english: 'Sousou no Frieren' }, shikimori: { id: 52991 } },
  ];
  const matched = pickAnilibriaRelease(candidates, 52991, ['Фрирен 2', 'Frieren']);
  assert.equal(matched?.id, 101);
});

test('pickAnilibriaRelease rejects candidate with different shikimori.id even if title matches', () => {
  const candidates = [
    { id: 200, name: { main: 'Магическая битва', english: 'Jujutsu Kaisen' }, shikimori: { id: 40748 } },
  ];
  const matched = pickAnilibriaRelease(candidates, 51009, ['Магическая битва', 'Jujutsu Kaisen']);
  assert.equal(matched, null);
});

test('pickAnilibriaRelease falls back to strict season-digit title match when candidate lacks IDs', () => {
  assert.equal(strictSeasonNamesMatch('Фрирен 2', 'Фрирен'), false);
  assert.equal(strictSeasonNamesMatch('Провожающая в последний путь Фрирен', 'Провожающая в последний путь Фрирен'), true);

  const candidates = [
    { id: 301, name: { main: 'Поднятие уровня в одиночку 2', english: 'Solo Leveling 2' } },
    { id: 302, name: { main: 'Поднятие уровня в одиночку', english: 'Solo Leveling' } },
  ];
  const matched = pickAnilibriaRelease(candidates, 52299, ['Поднятие уровня в одиночку', 'Solo Leveling']);
  assert.equal(matched?.id, 302);
});

test('summarizeAnilibriaRelease extracts sorted https streams, has1080 flag and valid skip intervals', () => {
  const summary = summarizeAnilibriaRelease({
    id: 9542,
    alias: 'sousou-no-frieren',
    episodes_total: 28,
    episodes: [
      {
        ordinal: 2,
        hls_720: 'https://cdn.example/ep2_720.m3u8',
        hls_1080: 'https://cdn.example/ep2_1080.m3u8',
        opening: { start: 90, stop: 180 },
        ending: { start: 0, stop: 0 }, // 0..0 игнорируется
      },
      {
        ordinal: 1,
        hls_480: 'http://insecure.example/ep1_480.m3u8', // не-https отбрасывается
        hls_720: 'https://cdn.example/ep1_720.m3u8',
        ending: { start: 1300, stop: 1390 },
      },
    ],
  });
  assert.equal(summary.found, true);
  assert.equal(summary.has1080, true);
  assert.equal(summary.episodesCount, 28);
  assert.equal(summary.episodes.length, 2);
  assert.equal(summary.episodes[0].ordinal, 1);
  assert.equal(summary.episodes[0].hls_480, undefined);
  assert.deepEqual(summary.episodes[0].ending, { start: 1300, stop: 1390 });
  assert.equal(summary.episodes[1].ordinal, 2);
  assert.equal(summary.episodes[1].hls_1080, 'https://cdn.example/ep2_1080.m3u8');
  assert.deepEqual(summary.episodes[1].opening, { start: 90, stop: 180 });
  assert.equal(summary.episodes[1].ending, undefined);
});

test('summarizeAnilibriaRelease rejects null/negative/short skips and fractional recap ordinals', () => {
  const summary = summarizeAnilibriaRelease({
    id: 9999,
    alias: 'edge-case-test',
    episodes_total: 2,
    episodes: [
      {
        ordinal: 1,
        hls_720: 'https://cdn.example/ep1.m3u8',
        opening: { start: null, stop: 90 }, // Number(null) не должен превращаться в 0
        ending: { start: 0, stop: 90 },
      },
      {
        ordinal: 1.5, // дробный рекап отбрасывается
        hls_720: 'https://cdn.example/ep1_5.m3u8',
      },
      {
        ordinal: 2,
        hls_720: 'https://cdn.example/ep2.m3u8',
        opening: { start: 0, stop: 11 }, // < 25с логотип отбрасывается
        ending: { start: -5, stop: 80 }, // отрицательный start отбрасывается
      },
    ],
  });
  assert.equal(summary.episodes.length, 2);
  assert.equal(summary.episodesCount, 2);
  assert.equal(summary.episodes[0].opening, undefined);
  assert.equal(summary.episodes[0].ending, undefined);
  assert.equal(summary.episodes[1].ordinal, 2);
  assert.equal(summary.episodes[1].opening, undefined);
  assert.equal(summary.episodes[1].ending, undefined);
});

test('mergeRecentUpdates combines AniLibria and Shikimori calendar, deduplicates, enriches shikimoriId, and blocks denylist', () => {
  const nowMs = Date.parse('2026-12-19T16:35:00Z');
  const anilibria = [
    {
      id: 9001,
      name: { main: 'Ледяная стена 2', english: 'Ice Wall 2' },
      latest_episode: { ordinal: 12 },
      episodes_total: 12,
      fresh_at: '2026-12-19T14:00:00Z',
      poster: { src: '/storage/ice.jpg' },
    },
    {
      id: 9002,
      shikimori: { id: 22319 },
      name: { main: 'Токийский гуль' },
      latest_episode: { ordinal: 12 },
      fresh_at: '2026-12-19T15:00:00Z',
    },
  ];
  const calendar = [
    {
      next_episode: 13,
      next_episode_at: '2026-12-26T12:00:00Z',
      anime: { id: 60001, russian: 'Ледяная стена 2', name: 'Ice Wall 2', episodes: 12, episodes_aired: 12 },
    },
    {
      next_episode: 13,
      next_episode_at: '2026-12-26T14:00:00Z',
      anime: { id: 61967, russian: 'Чёрный клевер 2', name: 'Black Clover 2', episodes: 24, episodes_aired: 12 },
    },
    {
      next_episode: 12,
      next_episode_at: '2026-12-19T16:00:00Z',
      anime: { id: 63801, russian: 'Ранма 1/2 (2024) 3', name: 'Ranma 1/2 3', episodes: 12, episodes_aired: 11 },
    },
    {
      next_episode: 5,
      next_episode_at: '2026-12-19T16:10:00Z',
      anime: { id: 22319, russian: 'Токийский гуль', name: 'Tokyo Ghoul', episodes: 12, episodes_aired: 5 },
    },
    {
      next_episode: 1,
      next_episode_at: '2026-12-14T09:00:00Z',
      anime: { id: 70001, russian: 'Старый спешл', name: 'Old Special', episodes: 1, episodes_aired: 1 },
    },
  ];
  const merged = mergeRecentUpdates(anilibria, calendar, {
    nowMs,
    windowHours: 72,
    limit: 20,
    blockedIds: new Set([22319]),
  });

  assert.equal(merged.length, 3);
  assert.equal(merged[0].shikimoriId, 63801);
  assert.equal(merged[0].episode, 12);
  assert.equal(merged[0].poster, '/alapi/poster/63801');
  const ice = merged.find((x) => x.shikimoriId === 60001);
  assert.ok(ice);
  assert.equal(ice.source, 'anilibria');
  assert.equal(ice.poster, '/alapi/anilibria/storage/ice.jpg');
  const clover = merged.find((x) => x.shikimoriId === 61967);
  assert.ok(clover);
  assert.equal(clover.episode, 12);
  assert.equal(clover.source, 'shikimori');
  assert.equal(merged.find((x) => x.shikimoriId === 22319), undefined);
});
