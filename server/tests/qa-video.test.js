'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const helpers = import('../../scripts/qa-video.mjs');
const origin = 'http://localhost';

test('запрос Kodik передаёт шлюзу разные номера первой и последней серий', async () => {
  const { kodikUrl } = await helpers;
  for (const ep of [1, 171]) {
    const url = new URL(kodikUrl(origin, 'show?season=4&lang=ru', ep));
    assert.equal(url.searchParams.get('link'), 'show?season=4&lang=ru');
    assert.equal(url.searchParams.get('episode'), String(ep));
  }
  assert.throws(() => kodikUrl(origin, 'show', 0));
});

test('свежая серия выбирается по shikimoriId и ordinal из смешанной ленты', async () => {
  const { freshEpisode, checkAnilibria } = await helpers;
  const item = { source: 'anilibria', shikimoriId: 63292, episode: 12, title: 'Тест' };
  assert.equal(freshEpisode([]), undefined);
  assert.equal(freshEpisode([{ source: 'shikimori', episode: 4 }, item]), item);
  const request = async url => {
    if (url === 'playlist12') return { status: 206, text: '#EXTM3U\n#EXTINF:5,\npart.ts\n' };
    const params = new URL(url).searchParams;
    assert.equal(params.get('names'), item.title);
    assert.equal(params.get('shikimoriId'), '63292');
    return { status: 200, json: { found: true, episodes: [
      { ordinal: 12, hls_720: 'playlist12' }, { ordinal: 1, hls_1080: 'playlist1' },
    ] } };
  };
  assert.match(await checkAnilibria(request, origin, item), /серия 12, 720p/);
  await assert.rejects(checkAnilibria(request, origin, item, true), /1080p/);
  await assert.rejects(checkAnilibria(request, origin, { ...item, episode: 13 }), /серия 13/);
});

test('HTTP 200 с HTML вместо HLS не проходит проверку', async () => {
  const { checkPlaylist } = await helpers;
  await assert.rejects(checkPlaylist(async () => ({ status: 200, text: '<html>#EXTM3U</html>' }), 'url'), /HLS/);
});
