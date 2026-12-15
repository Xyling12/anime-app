'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  buildAnilibriaSearchQueries,
  strictSeasonNamesMatch,
  pickAnilibriaRelease,
  summarizeAnilibriaRelease,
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
