'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  BLOCKED_ANIME_IDS,
  REMOVED_POLICY_ANIME_IDS,
  GONE_ANIME_IDS,
  DISALLOWED_GENRE_IDS,
  isBlockedOrGoneAnimeId,
  isDisallowedAnimeItem,
  classifyUpstreamHttpStatus,
  filterBlockedAnimePayload,
  createUpstreamHttp,
} = require('../upstream-http');

test('BLOCKED_ANIME_IDS stays backward-compatible and GONE_ANIME_IDS includes SEO-01 removals without touching live titles', () => {
  for (const legacyId of [1535, 2994, 226, 376, 34542, 22319, 27899, 36511, 37799, 30458, 31297]) {
    assert.equal(BLOCKED_ANIME_IDS.has(legacyId), true, `missing legacy blocked id ${legacyId}`);
    assert.equal(GONE_ANIME_IDS.has(legacyId), true, `missing legacy id ${legacyId} in GONE_ANIME_IDS`);
  }
  assert.equal(BLOCKED_ANIME_IDS.size, 11);
  assert.equal(REMOVED_POLICY_ANIME_IDS.size, 34);
  assert.equal(GONE_ANIME_IDS.size, 45);
  assert.deepEqual([...DISALLOWED_GENRE_IDS].sort((a, b) => a - b), [12, 49]);

  // Основные целевые ID SEO-01 (Rx, Erotica, ограничения РФ).
  for (const removedId of [59407, 64298, 62315, 64070, 40010, 40750, 63509, 64131, 34382, 39533]) {
    assert.equal(isBlockedOrGoneAnimeId(removedId), true, `expected ${removedId} to be blocked/gone`);
  }

  // Контрольный и восстановившиеся легальные сериалы не должны блокироваться.
  for (const liveId of [58514, 853, 30205, 52991, 21, 235]) {
    assert.equal(isBlockedOrGoneAnimeId(liveId), false, `live title ${liveId} must not be blocked`);
  }
});

test('filterBlockedAnimePayload filters rx rating, Hentai/Erotica genres, and blocked/gone IDs across lists, cards, calendar, and franchise graphs', () => {
  // 1) Массив /api/animes: удаляем rx, жанры 12/49 и GONE ID, сохраняем PG-13 и r_plus + Ecchi (9).
  const listBody = Buffer.from(JSON.stringify([
    { id: 58514, name: 'Kusuriya 2', rating: 'pg_13', genres: [{ id: 8, name: 'Drama' }] },
    { id: 90001, name: 'Future Rx Leak', rating: 'rx', genres: [] },
    { id: 3910, name: 'Hentai Genre R+', rating: 'r_plus', genres: [{ id: 12, name: 'Hentai' }] },
    { id: 90002, name: 'Erotica Leak', rating: 'r_plus', genres: [{ id: 49, name: 'Erotica' }] },
    { id: 64298, name: 'Gone Title', rating: 'pg_13', genres: [] },
    { id: 90003, name: 'Allowed Ecchi', rating: 'r_plus', genres: [{ id: 9, name: 'Ecchi' }] },
  ]));
  const filteredList = filterBlockedAnimePayload('/api/animes', listBody);
  assert.ok(filteredList);
  assert.equal(filteredList.blockedSingle, false);
  const parsedList = JSON.parse(filteredList.body.toString('utf8'));
  assert.deepEqual(parsedList.map((x) => x.id), [58514, 90003]);

  // 2) Календарь /api/calendar с вложенным объектом `anime`.
  const calBody = Buffer.from(JSON.stringify([
    { next_episode: 2, anime: { id: 58514, name: 'Kusuriya 2', rating: 'pg_13' } },
    { next_episode: 1, anime: { id: 90004, name: 'Calendar Rx', rating: 'rx' } },
    { next_episode: 4, anime: { id: 59407, name: 'Gone Calendar', rating: 'pg_13' } },
  ]));
  const filteredCal = filterBlockedAnimePayload('/api/calendar', calBody);
  assert.ok(filteredCal);
  assert.deepEqual(JSON.parse(filteredCal.body.toString('utf8')).map((x) => x.anime.id), [58514]);

  // 3) Одиночная карточка /api/animes/{id}: rx / Hentai / GONE -> blockedSingle: true.
  const singleRx = filterBlockedAnimePayload(
    '/api/animes/90001',
    Buffer.from(JSON.stringify({ id: 90001, name: 'Rx Single', rating: 'rx' })),
  );
  assert.ok(singleRx);
  assert.equal(singleRx.blockedSingle, true);

  const singleHentaiGenre = filterBlockedAnimePayload(
    '/api/animes/3910',
    Buffer.from(JSON.stringify({ id: 3910, name: 'Hentai Genre', rating: 'r_plus', genres: [{ id: 12, name: 'Hentai' }] })),
  );
  assert.ok(singleHentaiGenre);
  assert.equal(singleHentaiGenre.blockedSingle, true);

  const singleSafe = filterBlockedAnimePayload(
    '/api/animes/58514',
    Buffer.from(JSON.stringify({ id: 58514, name: 'Kusuriya 2', rating: 'pg_13', genres: [{ id: 8, name: 'Drama' }] })),
  );
  assert.equal(singleSafe, null);

  // 4) Граф франшизы { nodes, links }: вырезаем узлы и связанные с ними рёбра.
  const graphBody = Buffer.from(JSON.stringify({
    nodes: [
      { id: 58514, name: 'Safe Node', rating: 'pg_13' },
      { id: 90005, name: 'Rx Node', rating: 'rx' },
    ],
    links: [
      { source_id: 58514, target_id: 90005 },
      { source_id: 58514, target_id: 52991 },
    ],
  }));
  const filteredGraph = filterBlockedAnimePayload('/api/animes/58514/franchise', graphBody);
  assert.ok(filteredGraph);
  const parsedGraph = JSON.parse(filteredGraph.body.toString('utf8'));
  assert.deepEqual(parsedGraph.nodes.map((n) => n.id), [58514]);
  assert.equal(parsedGraph.links.length, 1);
  assert.equal(parsedGraph.links[0].target_id, 52991);

  assert.equal(isDisallowedAnimeItem({ id: 1, rating: 'Rx - Hentai' }), true);
  assert.equal(isDisallowedAnimeItem({ id: 1, rating: 'pg_13' }), false);
});

test('resolvePoster blocks BLOCKED_ANIME_IDS and SEO-01 GONE_ANIME_IDS with zero upstream calls', async () => {
  const calledUrls = [];
  const client = createUpstreamHttp({
    fetchDirectImpl: async (urlStr) => {
      calledUrls.push(urlStr);
      return {
        status: 200,
        body: Buffer.from(JSON.stringify({
          data: {
            animes: [{ id: '64298', rating: 'rx', poster: { mainUrl: 'https://shikimori.io/uploads/poster/animes/64298/main.jpg' } }],
          },
        })),
        ctype: 'application/json',
      };
    },
  });

  // 1535 (BLOCKED), 64298 и 64070 (утечка GraphQL постеров из SEO-01), 59407, 40010, 34382.
  for (const blockedId of ['1535', '64298', '64070', '59407', '40010', '34382']) {
    const poster = await client.resolvePoster(blockedId);
    assert.equal(poster, null, `poster for ${blockedId} must be blocked`);
  }
  assert.equal(calledUrls.length, 0, 'blocked/gone posters must not trigger any upstream requests');
});

test('resolvePoster blocks dynamic rx/adult titles from Shikimori GraphQL, Jikan, and AniList while allowing PG-13 titles', async () => {
  const client = createUpstreamHttp({
    fetchDirectImpl: async (urlStr, opts) => {
      if (urlStr === 'https://shikimori.io/api/graphql') {
        const q = String(opts?.body || '');
        if (q.includes('77701')) {
          // Неизвестный новый Rx-тайтл на Shikimori GraphQL.
          return {
            status: 200,
            body: Buffer.from(JSON.stringify({
              data: {
                animes: [{ id: '77701', rating: 'rx', poster: { mainUrl: 'https://shikimori.io/uploads/poster/animes/77701/main.jpg' } }],
              },
            })),
            ctype: 'application/json',
          };
        }
        if (q.includes('58514')) {
          return {
            status: 200,
            body: Buffer.from(JSON.stringify({
              data: {
                animes: [{ id: '58514', rating: 'pg_13', poster: { mainUrl: 'https://shikimori.io/uploads/poster/animes/58514/main.jpg' } }],
              },
            })),
            ctype: 'application/json',
          };
        }
        return {
          status: 200,
          body: Buffer.from(JSON.stringify({ data: { animes: [] } })),
          ctype: 'application/json',
        };
      }
      if (urlStr === 'https://api.jikan.moe/v4/anime/77702') {
        return {
          status: 200,
          body: Buffer.from(JSON.stringify({
            data: {
              rating: 'Rx - Hentai',
              images: { jpg: { large_image_url: 'https://cdn.myanimelist.net/images/anime/1/77702l.jpg' } },
            },
          })),
          ctype: 'application/json',
        };
      }
      if (urlStr === 'https://api.jikan.moe/v4/anime/77703') {
        return { status: 404, body: Buffer.from('{}'), ctype: 'application/json' };
      }
      if (urlStr === 'https://graphql.anilist.co') {
        const parsed = JSON.parse(String(opts?.body || '{}'));
        if (parsed?.variables?.m === 77703) {
          return {
            status: 200,
            body: Buffer.from(JSON.stringify({
              data: { Media: { isAdult: true, coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/77703.jpg' } } },
            })),
            ctype: 'application/json',
          };
        }
      }
      return { status: 404, body: Buffer.from('{}'), ctype: 'application/json' };
    },
  });

  // 77701: заблокирован по `rating: 'rx'` в Shikimori GraphQL и не уходит в Jikan/AniList.
  assert.equal(await client.resolvePoster('77701'), null);
  // 77702: заблокирован по `rating: 'Rx - Hentai'` в Jikan.
  assert.equal(await client.resolvePoster('77702'), null);
  // 77703: заблокирован по `isAdult: true` в AniList.
  assert.equal(await client.resolvePoster('77703'), null);
  // 58514: обычный PG-13 сериал отдаёт штатный проксированный путь постера.
  assert.equal(await client.resolvePoster('58514'), '/alapi/shikimori/uploads/poster/animes/58514/main.jpg');
});

test('classifyUpstreamHttpStatus and fetchJsonUpstream separate 404/410 from transient 429/503 with recovery', async () => {
  assert.equal(classifyUpstreamHttpStatus(200), 'ok');
  assert.equal(classifyUpstreamHttpStatus(404), 'not_found');
  assert.equal(classifyUpstreamHttpStatus(410), 'gone');
  assert.equal(classifyUpstreamHttpStatus(429), 'transient');
  assert.equal(classifyUpstreamHttpStatus(500), 'transient');
  assert.equal(classifyUpstreamHttpStatus(502), 'transient');
  assert.equal(classifyUpstreamHttpStatus(503), 'transient');
  assert.equal(classifyUpstreamHttpStatus(504), 'transient');
  assert.equal(classifyUpstreamHttpStatus(400), 'client_error');

  let attempts404 = 0;
  let attempts429 = 0;
  let attempts503 = 0;
  const client = createUpstreamHttp({
    fetchDirectImpl: async (urlStr) => {
      if (urlStr.endsWith('/404')) {
        attempts404++;
        return { status: 404, body: Buffer.from('{"error":"not found"}'), ctype: 'application/json' };
      }
      if (urlStr.endsWith('/429')) {
        attempts429++;
        return { status: 429, body: Buffer.from('{"error":"rate limit"}'), ctype: 'application/json' };
      }
      if (urlStr.endsWith('/recover')) {
        attempts503++;
        if (attempts503 < 2) {
          return { status: 503, body: Buffer.from('{"error":"unavailable"}'), ctype: 'application/json' };
        }
        return { status: 200, body: Buffer.from('{"id":58514}'), ctype: 'application/json' };
      }
      return { status: 200, body: Buffer.from('{}'), ctype: 'application/json' };
    },
  });

  // 404 не повторяется в fetchJsonUpstream и не путается с 5xx.
  const res404 = await client.fetchJsonUpstream('https://shikimori.io/api/animes/404', {}, 2);
  assert.equal(res404.status, 404);
  assert.equal(attempts404, 1);

  // 429 возвращается без ложного преобразования в 404.
  const res429 = await client.fetchJsonUpstream('https://shikimori.io/api/animes/429', {}, 2);
  assert.equal(res429.status, 429);
  assert.equal(attempts429, 1);

  // 503 повторяется и восстанавливается в 200 при возврате апстрима.
  const resRecover = await client.fetchJsonUpstream('https://shikimori.io/api/animes/recover', {}, 2);
  assert.equal(resRecover.status, 200);
  assert.equal(attempts503, 2);
});

test('gateway SWR transitions on the same anime ID: 200->404, 404->200, 200->410, 200->rx, 200->503->200 and negative-cache recovery', async () => {
  const { ByteLruCache } = require('../proxy-security');
  const {
    evictAnimeDetailCacheEntries,
    isShikimoriAnimeDetailPath,
    resolveProxyWithCache,
  } = require('../gateway');

  assert.equal(isShikimoriAnimeDetailPath('shikimori', '/api/animes/70123'), true);
  assert.equal(isShikimoriAnimeDetailPath('shikimori', '/api/animes/70123/related'), false);
  assert.equal(isShikimoriAnimeDetailPath('shikimori', '/api/animes'), false);

  const store = new ByteLruCache({ maxBytes: 4 * 1024 * 1024, maxEntries: 100 });
  const inflightMap = new Map();
  let fakeNow = 1_700_000_000_000;
  const freshTtl = 1_000;
  const staleTtl = 60_000;
  const backoffMs = 10_000;

  const targetFor = (id, suffix = '') => `https://shikimori.io/api/animes/${id}${suffix}`;
  const seedRelated = (id) => {
    for (const suffix of ['/related', '/similar', '/franchise']) {
      store.set(targetFor(id, suffix), {
        status: 200,
        body: Buffer.from('[]'),
        ctype: 'application/json; charset=utf-8',
        exp: fakeNow + freshTtl,
        staleUntil: fakeNow + staleTtl,
      });
    }
  };

  let upstreamState = { status: 200, body: { id: 70123, name: 'Control 70123', rating: 'pg_13' } };
  let upstreamCalls = 0;

  const makeLoad = (id, pathname = `/api/animes/${id}`) => {
    const target = `https://shikimori.io${pathname}`;
    return () => {
      let pending = inflightMap.get(target);
      if (pending) return pending;
      pending = (async () => {
        upstreamCalls += 1;
        if (upstreamState.throwError) {
          throw new Error(upstreamState.throwError);
        }
        if (upstreamState.status === 404 || upstreamState.status === 410) {
          store.delete(target);
          evictAnimeDetailCacheEntries(store, 'shikimori', pathname);
          return {
            ok: false,
            status: upstreamState.status,
            error: upstreamState.status === 410 ? 'gone' : 'not found',
            definitive: true,
          };
        }
        if (upstreamState.status < 200 || upstreamState.status >= 300) {
          return { ok: false, status: upstreamState.status, error: 'upstream request failed' };
        }
        const bodyBuf = Buffer.from(JSON.stringify(upstreamState.body));
        const filtered = filterBlockedAnimePayload(pathname, bodyBuf);
        if (filtered && filtered.blockedSingle) {
          store.delete(target);
          evictAnimeDetailCacheEntries(store, 'shikimori', pathname);
          return { ok: false, status: 404, error: 'not found', definitive: true };
        }
        const finalBody = filtered ? filtered.body : bodyBuf;
        const ctype = 'application/json; charset=utf-8';
        store.set(target, {
          status: 200,
          body: finalBody,
          ctype,
          exp: fakeNow + freshTtl,
          staleUntil: fakeNow + staleTtl,
        });
        return { ok: true, body: finalBody, ctype };
      })();
      inflightMap.set(target, pending);
      pending.then(() => inflightMap.delete(target), () => inflightMap.delete(target));
      return pending;
    };
  };

  const callDetail = (id) => resolveProxyWithCache({
    alias: 'shikimori',
    target: targetFor(id),
    pathname: `/api/animes/${id}`,
    store,
    inflightMap,
    load: makeLoad(id),
    now: () => fakeNow,
    backoffMs,
  });

  // 1) Холодный 200 -> кэшируется как HIT
  const r1 = await callDetail(70123);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers['X-Cache'], 'MISS');
  seedRelated(70123);

  const r1Hit = await callDetail(70123);
  assert.equal(r1Hit.status, 200);
  assert.equal(r1Hit.headers['X-Cache'], 'HIT');
  assert.equal(upstreamCalls, 1);

  // 2) Переход 200 -> 404 после истечения fresh TTL:
  // подтверждённый 404 не маскируется stale 200 и сбрасывает карточку + связанные записи.
  fakeNow += freshTtl + 100;
  upstreamState = { status: 404 };
  const r2 = await callDetail(70123);
  assert.equal(r2.status, 404);
  assert.equal(r2.headers['Cache-Control'], 'no-store');
  assert.equal(r2.headers['X-Anipulse-Stale'], undefined);
  assert.equal(store.getStale(targetFor(70123), fakeNow), null);
  assert.equal(store.getStale(targetFor(70123, '/related'), fakeNow), null);
  assert.equal(store.getStale(targetFor(70123, '/similar'), fakeNow), null);
  assert.equal(store.getStale(targetFor(70123, '/franchise'), fakeNow), null);

  // 3) Переход 404 -> 200 на том же ID (включая очистку устаревшей отрицательной записи):
  store.set(targetFor(70123), {
    status: 404,
    body: Buffer.from('{"error":"not found"}'),
    ctype: 'application/json; charset=utf-8',
    exp: fakeNow - 1,
    staleUntil: fakeNow + staleTtl,
  });
  upstreamState = { status: 200, body: { id: 70123, name: 'Restored 70123', rating: 'pg_13' } };
  const r3 = await callDetail(70123);
  assert.equal(r3.status, 200);
  assert.equal(r3.headers['X-Cache'], 'MISS');
  assert.equal(JSON.parse(r3.body.toString('utf8')).name, 'Restored 70123');
  const r3Hit = await callDetail(70123);
  assert.equal(r3Hit.status, 200);
  assert.equal(r3Hit.headers['X-Cache'], 'HIT');

  // 4) Переход 200 -> 410 на том же ID: подтверждённый 410 не маскируется stale 200.
  seedRelated(70123);
  fakeNow += freshTtl + 100;
  upstreamState = { status: 410 };
  const r4 = await callDetail(70123);
  assert.equal(r4.status, 410);
  assert.equal(r4.headers['Cache-Control'], 'no-store');
  assert.equal(store.getStale(targetFor(70123), fakeNow), null);
  assert.equal(store.getStale(targetFor(70123, '/related'), fakeNow), null);

  // 5) Переход 200 -> rx (blockedSingle) на том же ID: сбрасывает stale 200 и отдаёт 404.
  upstreamState = { status: 200, body: { id: 70123, name: 'Live Again', rating: 'pg_13' } };
  assert.equal((await callDetail(70123)).status, 200);
  fakeNow += freshTtl + 100;
  upstreamState = { status: 200, body: { id: 70123, name: 'Now Rx', rating: 'rx' } };
  const rRx = await callDetail(70123);
  assert.equal(rRx.status, 404);
  assert.equal(store.getStale(targetFor(70123), fakeNow), null);

  // 6) Переход 200 -> 503 -> 200 на том же ID:
  // при временном 503 отдаётся stale 200 с X-Cache: STALE и X-Anipulse-Stale: 1 + backoff,
  // а после восстановления источника возвращается свежий 200 без пометки stale.
  upstreamState = { status: 200, body: { id: 70124, name: 'V1', rating: 'pg_13' } };
  const r5a = await callDetail(70124);
  assert.equal(r5a.status, 200);
  assert.equal(JSON.parse(r5a.body.toString('utf8')).name, 'V1');

  fakeNow += freshTtl + 100;
  const callsBefore503 = upstreamCalls;
  upstreamState = { status: 503 };
  const r5b = await callDetail(70124);
  assert.equal(r5b.status, 200);
  assert.equal(r5b.headers['X-Cache'], 'STALE');
  assert.equal(r5b.headers['X-Anipulse-Stale'], '1');
  assert.equal(r5b.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(r5b.body.toString('utf8')).name, 'V1');
  assert.equal(upstreamCalls, callsBefore503 + 1);

  // В пределах backoffMs не штормим источник
  fakeNow += backoffMs - 1000;
  const r5c = await callDetail(70124);
  assert.equal(r5c.status, 200);
  assert.equal(r5c.headers['X-Cache'], 'STALE');
  assert.equal(r5c.headers['X-Anipulse-Stale'], '1');
  assert.equal(upstreamCalls, callsBefore503 + 1);

  // После backoff источник восстановился -> свежий 200 без X-Anipulse-Stale
  fakeNow += 1000;
  upstreamState = { status: 200, body: { id: 70124, name: 'V2', rating: 'pg_13' } };
  const r5d = await callDetail(70124);
  assert.equal(r5d.status, 200);
  assert.equal(r5d.headers['X-Cache'], 'MISS');
  assert.equal(r5d.headers['X-Anipulse-Stale'], undefined);
  assert.equal(JSON.parse(r5d.body.toString('utf8')).name, 'V2');

  const r5e = await callDetail(70124);
  assert.equal(r5e.status, 200);
  assert.equal(r5e.headers['X-Cache'], 'HIT');
  assert.equal(JSON.parse(r5e.body.toString('utf8')).name, 'V2');

  // 7) Не-детальный маршрут (например /api/animes/70125/related): при фоновом 404/410
  // stale 200 удаляется из кэша и следующий запрос уже получает подтверждённый 404.
  const relPath = '/api/animes/70125/related';
  const relTarget = targetFor(70125, '/related');
  upstreamState = { status: 200, body: [{ relation: 'Sequel', anime: { id: 70126, name: 'Seq' } }] };
  const relFirst = await resolveProxyWithCache({
    alias: 'shikimori',
    target: relTarget,
    pathname: relPath,
    store,
    inflightMap,
    load: makeLoad(70125, relPath),
    now: () => fakeNow,
    backoffMs,
  });
  assert.equal(relFirst.status, 200);

  fakeNow += freshTtl + 100;
  upstreamState = { status: 404 };
  const relStale = await resolveProxyWithCache({
    alias: 'shikimori',
    target: relTarget,
    pathname: relPath,
    store,
    inflightMap,
    load: makeLoad(70125, relPath),
    now: () => fakeNow,
    backoffMs,
  });
  assert.equal(relStale.status, 200);
  assert.equal(relStale.headers['X-Cache'], 'STALE');
  // Ждём завершения фонового обновления
  await new Promise((r) => setImmediate(r));
  assert.equal(store.getStale(relTarget, fakeNow), null);

  const relAfterEvict = await resolveProxyWithCache({
    alias: 'shikimori',
    target: relTarget,
    pathname: relPath,
    store,
    inflightMap,
    load: makeLoad(70125, relPath),
    now: () => fakeNow,
    backoffMs,
  });
  assert.equal(relAfterEvict.status, 404);
});
