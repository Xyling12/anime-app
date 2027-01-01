'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  kodikEpisodeSelection,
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

test('Серия Kodik определяется по атрибутам option независимо от оформления HTML', () => {
  const html = `<DIV CLASS='other serial-series-box visible'>
    <select name="episode">
      <option data-selected="false" value="2">2</option>
      <OPTION title='x > y selected' DATA-VALUE="99" SELECTED VALUE = '3'>3</OPTION>
      <option value=11>11</option>
    </select>
  </DIV>`;
  assert.equal(kodikSelectedEpisode(html), 3);
  assert.equal(kodikMaxEpisode(html), 11);
  assert.deepEqual(kodikEpisodeSelection(html), { present: true, selected: 3, max: 11 });
  assert.deepEqual(kodikEpisodeSelection('<select class=serial-series-box><option selected value=7></select>'),
    { present: true, selected: 7, max: 7 });
  assert.equal(kodikSelectedEpisode('<select class="serial-series-box" id="season-episodes"><option selected value="2">2</option></select>'), 2);
});

test('Выбор сезона и фрагменты разметки вне плеера не определяют серию', () => {
  const fake = '<select class="serial-series-box"><option selected value="43"></select>';
  const unrelated = `<!-- ${fake} --><script>const text = '${fake}';</script>
    <style>/* ${fake} */</style><span title='${fake}'></span>
    <div class="serial-series-box"></div>
    <select class="serial-seasons-box"><option selected value="2"></select>
    <div class="serial-series-box"><select name="season"><option selected value=4></select></div>
    <select data-class="serial-series-box"><option selected value=5></select>`;
  assert.deepEqual(kodikEpisodeSelection(unrelated), { present: false, selected: null, max: 0 });
  assert.deepEqual(kodikEpisodeSelection(unrelated + fake), { present: true, selected: 43, max: 43 });
});

test('Отсутствие выбора, неоднозначность и повреждённая серия отличаются от отсутствия списка', () => {
  const list = body => '<select class="serial-series-box">' + body + '</select>';
  const a = '<option value="1" selected>';
  const b = '<option value="2" selected>';
  for (const html of [
    list('<option value=1 title="selected">'), list('<option selected data-value="8">'),
    list('<option selected value="-1">'), list('<option selected value="0">'),
    list('<option selected value="9007199254740992">'), list('<option selected value="1" value="2">'),
    list(a + b), list(a) + list(b), list(a).replace('</select>', ''),
  ]) {
    const result = kodikEpisodeSelection(html);
    assert.equal(result.present, true);
    assert.equal(result.selected, null);
  }
  assert.deepEqual(kodikEpisodeSelection(list(a) + list(a)), { present: true, selected: 1, max: 1 });
});

test('Незакрытые комментарии и длинные повреждённые атрибуты не создают ложную серию', () => {
  const fake = '<select class="serial-series-box"><option value="8" selected></select>';
  assert.equal(kodikSelectedEpisode('<!--'.repeat(100000) + fake), null);
  assert.equal(kodikSelectedEpisode('<span title="' + ' '.repeat(400000) + fake), null);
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

function directLookup(player, search, fallback, pageStatus = 200) {
  const vm = require('node:vm');
  const src = require('node:fs').readFileSync(require.resolve('../gateway'), 'utf8');
  const start = src.indexOf('async function fetchKodikDirectDubs(');
  const end = src.indexOf('\n}', start);
  assert.ok(start > 0 && end > start);
  const lookup = vm.runInNewContext(src.slice(start, end + 2) + '\nfetchKodikDirectDubs', {
    KODIK_API: '', KODIK_TOKEN: '', parseKodikSearchDubs, parseKodikPlayerDubs, mergeKodikDubs,
    assertSafeHttpsUrl: url => new URL(url),
    isAllowedKodikHost: host => host === 'kodikplayer.com',
    fetchFollow: async () => ({ status: pageStatus, body: Buffer.from('') }),
    fetchKodikApi: async url => {
      const result = url.startsWith('/get-player?') ? player : search;
      if (result === null) throw new Error('offline');
      return { status: result.status || 200, body: Buffer.from(JSON.stringify(result)) };
    },
  });
  return lookup(42, fallback);
}

test('Сбой одного из двух запросов Kodik не подтверждает пустую карточку', async () => {
  for (const bad of [null, { error: 'failed' }, { status: 503, results: [] }]) {
    await assert.rejects(directLookup({ found: false }, bad));
    await assert.rejects(directLookup(bad, { results: [] }));
  }
  assert.equal((await directLookup({ found: false }, { results: [] })).length, 0);
  const mapped = [{ title: 'Другой сезон' }];
  assert.equal(await directLookup({ found: false }, null, async () => mapped), mapped);
  assert.equal(await directLookup(null, { results: [] }, async () => mapped), mapped);
  await assert.rejects(directLookup({ found: false }, null, async () => []));
});

test('Исправная выдача поиска Kodik сохраняется при сбое плеера', async () => {
  const search = { results: [{ link: '//kodikplayer.com/serial/123/ab12/720p', translation: { title: 'Студия' } }] };
  for (const bad of [null, { found: true }, { status: 503 }]) {
    const dubs = await directLookup(bad, search);
    assert.equal(dubs.length, 1);
    assert.equal(dubs[0].title, 'Студия');
  }
});

test('Ответ 403/503 страницы плеера не превращается в рабочую ссылку', async () => {
  const player = { found: true, link: '//kodikplayer.com/serial/123/ab12/720p' };
  const search = { results: [] };
  for (const status of [403, 503]) {
    await assert.rejects(directLookup(player, search, undefined, status));
  }
  assert.equal((await directLookup(player, search))[0].link, player.link);
});
