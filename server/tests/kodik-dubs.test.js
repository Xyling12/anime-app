'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  kodikSelectedEpisode,
  kodikMaxEpisode,
  parseKodikPlayerDubs,
  parseKodikSearchDubs,
  mergeKodikDubs,
  appendKodikEpisodeOffset,
  extractKodikEpisodeOffset,
  applyKodikEpisodeOffsetToDubs,
} = require('../kodik-dubs');

test('kodikSelectedEpisode and kodikMaxEpisode detect silent fallback to last episode', () => {
  const html = `
    <style>.serial-series-box { display: block; }</style>
    <div class="serial-series-box">
      <select>
        <option value="1">1 серия</option>
        <option value="11">11 серия</option>
        <option value="12" selected="selected">12 серия</option>
      </select>
    </div>
  `;
  assert.equal(kodikSelectedEpisode(html), 12);
  assert.equal(kodikMaxEpisode(html), 12);
  assert.equal(kodikSelectedEpisode('<html>no select</html>'), null);
  assert.equal(kodikMaxEpisode('<html>no select</html>'), 0);
});

test('parseKodikPlayerDubs decodes HTML entities and assigns active dub episodesCount', () => {
  const html = `
    <div class="serial-translations-box">
      <option value="10" data-id="10" data-translation-type="voice" data-media-id="1001" data-media-hash="abc123" data-media-type="serial" data-title="AniLibria &amp; Co" selected>AniLibria</option>
      <option value="20" data-id="20" data-translation-type="subtitles" data-media-id="1002" data-media-hash="def456" data-media-type="serial" data-title="Crunchyroll.Subtitles">Subs</option>
    </div>
    <div class="serial-series-box">
      <select>
        <option value="1">1</option>
        <option value="24" selected>24</option>
      </select>
    </div>
  `;
  const dubs = parseKodikPlayerDubs(html);
  assert.equal(dubs.length, 2);
  assert.deepEqual(dubs[0], {
    title: 'AniLibria & Co',
    type: 'voice',
    link: '//kodikplayer.com/serial/1001/abc123/720p',
    episodesCount: 24,
  });
  assert.deepEqual(dubs[1], {
    title: 'Crunchyroll.Subtitles',
    type: 'subtitles',
    link: '//kodikplayer.com/serial/1002/def456/720p',
    episodesCount: 0,
  });
});

test('parseKodikSearchDubs and mergeKodikDubs enrich every dub with exact episodesCount', () => {
  const playerDubs = [
    { title: 'AniLibria', type: 'voice', link: '//kodikplayer.com/serial/1001/abc123/720p', episodesCount: 0 },
    { title: 'AniDUB', type: 'voice', link: '//kodikplayer.com/serial/1003/777aaa/720p', episodesCount: 0 },
    { title: 'Subs Studio', type: 'subtitles', link: '//kodikplayer.com/serial/1004/999bbb/720p', episodesCount: 0 },
  ];
  const searchPayload = {
    results: [
      {
        link: '//kodik.info/serial/1001/abc123/720p',
        translation: { title: 'AniLibria', type: 'voice' },
        episodes_count: 12,
        last_episode: 12,
      },
      {
        link: 'https://kodik.info/serial/1003/777aaa/720p',
        translation: { title: 'AniDUB', type: 'voice' },
        episodes_count: 10,
      },
      {
        link: '//kodik.info/serial/9999/other/720p',
        translation: { title: 'Subs Studio', type: 'subtitles' },
        last_episode: 13,
      },
    ],
  };

  const searchDubs = parseKodikSearchDubs(searchPayload);
  const merged = mergeKodikDubs(playerDubs, searchDubs);
  assert.deepEqual(
    merged.map((d) => [d.title, d.episodesCount]),
    [
      ['AniLibria', 12],
      ['AniDUB', 10],
      ['Subs Studio', 13],
    ],
  );
});

test('mergeKodikDubs falls back cleanly to searchDubs if playerDubs is empty', () => {
  const searchDubs = parseKodikSearchDubs({
    results: [
      {
        link: '//kodikplayer.com/serial/555/ab12/720p',
        translation: { title: 'Studio Band', type: 'voice' },
        last_episode: 8,
      },
    ],
  });
  const merged = mergeKodikDubs([], searchDubs);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, 'Studio Band');
  assert.equal(merged[0].episodesCount, 8);
});

test('appendKodikEpisodeOffset and extractKodikEpisodeOffset strip internal offset cleanly', () => {
  const base = '//kodikplayer.com/serial/39807/95d4ed63a5b536521286c59d3c2d21e6/720p';
  const withOff = appendKodikEpisodeOffset(base, 59);
  assert.equal(withOff, `${base}?ap_ep_offset=59`);
  assert.deepEqual(extractKodikEpisodeOffset(withOff), {
    cleanLink: base,
    episodeOffset: 59,
  });
  // Некорректные или нулевые смещения игнорируются
  assert.deepEqual(extractKodikEpisodeOffset(`${base}?ap_ep_offset=-5&foo=1`), {
    cleanLink: `${base}?foo=1`,
    episodeOffset: 0,
  });
  assert.deepEqual(extractKodikEpisodeOffset(`${base}?ap_ep_offset=99999`), {
    cleanLink: base,
    episodeOffset: 0,
  });
});

test('applyKodikEpisodeOffsetToDubs maps merged multi-season donghua accurately without false positives', () => {
  const season2MergedDubs = [
    { title: 'AniStar', type: 'voice', link: '//kodikplayer.com/serial/39807/aaa/720p', episodesCount: 228 },
    { title: 'FAN', type: 'voice', link: '//kodikplayer.com/serial/39808/bbb/720p', episodesCount: 182 },
    { title: 'ShortDub', type: 'voice', link: '//kodikplayer.com/serial/39809/ccc/720p', episodesCount: 26 },
    { title: 'UnknownDub', type: 'voice', link: '//kodikplayer.com/serial/39810/ddd/720p', episodesCount: 0 },
  ];

  // Пожиратель звёзд 4 (сдвиг 26 + 33 = 59, всего запланировано 175)
  const s4 = applyKodikEpisodeOffsetToDubs(season2MergedDubs, 59, 175);
  assert.deepEqual(
    s4.map((d) => [d.title, d.episodesCount, extractKodikEpisodeOffset(d.link).episodeOffset]),
    [
      ['AniStar', 169, 59],
      ['FAN', 123, 59],
    ],
  );

  // Пожиратель звёзд 3 (сдвиг 26, ровно 33 серии в 3-м сезоне)
  const s3 = applyKodikEpisodeOffsetToDubs(season2MergedDubs, 26, 33);
  assert.deepEqual(
    s3.map((d) => [d.title, d.episodesCount, extractKodikEpisodeOffset(d.link).episodeOffset]),
    [
      ['AniStar', 33, 26],
      ['FAN', 33, 26],
    ],
  );

  // Обычный сиквел, который ещё не озвучен (приквел 12 серий == offset 12) -> пустой список
  const normalS1 = [{ title: 'AniLibria', type: 'voice', link: '//kodikplayer.com/serial/1/a/720p', episodesCount: 12 }];
  assert.deepEqual(applyKodikEpisodeOffsetToDubs(normalS1, 12, 12), []);
});
