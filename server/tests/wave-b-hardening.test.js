'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const { ByteLruCache, SWR_REFRESH_BACKOFF_MS, triggerStaleRefresh } = require('../proxy-security');
const {
  DIRECT_BLOCK_BACKOFF_MS,
  DIRECT_PROBE_TIMEOUT_MS,
  ANILIST_COVER_DEADLINE_MS,
  IMG_TTL_MS,
  TITLE_TTL_MS,
  STALE_TTL_MS,
  TITLE_STALE_TTL_MS,
  PROXY_FALLBACK_HOSTS,
  ALLOWED_PROXY_CONNECT_HOSTS,
  jsonTtl,
  jsonStaleTtl,
  isDeterministicUpstreamError,
  createUpstreamHttp,
} = require('../upstream-http');
const {
  PREQUEL_KODIK_HIT_TTL_MS,
  PREQUEL_KODIK_EMPTY_TTL_MS,
  PREQUEL_KODIK_MAX_HOPS,
  prequelKodikCacheTtlMs,
  kodikFindCacheTtlMs,
  createPrequelKodikResolver,
} = require('../kodik-dubs');
const {
  DAY_MS,
  episodeRanking,
  mergeEpisodeRanking,
  compactAllSyncUsers,
} = require('../stats-and-ranking');
const { LEGAL_UPDATED } = require('../legal-pages');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-wave-b-'));
let gateway, baseUrl, tokenUser, tokenAdmin;

const USER_PWD = `WbU-${crypto.randomBytes(8).toString('hex')}`;
const ADMIN_PWD = `WbA-${crypto.randomBytes(8).toString('hex')}`;

function hash(value) {
  const salt = 'wave-b-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function req(route, { method = 'GET', body, headers = {}, token } = {}) {
  const res = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, headers: res.headers, text, json };
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 2,
    users: [
      { id: 1, nick: 'WaveBUser', email: 'wbuser@anipulse-fixture.org', pass: hash(USER_PWD), emailVerified: true, avatar: 1 },
      { id: 2, nick: 'WaveBAdmin', email: 'wbadmin@anipulse-fixture.org', pass: hash(ADMIN_PWD), emailVerified: true, admin: true },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'b'.repeat(64));

  const p = await freePort();
  baseUrl = `http://127.0.0.1:${p}`;
  gateway = spawn(process.execPath, [path.join(root, 'server', 'gateway.js')], {
    cwd: root,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: data,
      ANIPULSE_PORT: String(p),
      KODIK_TOKEN: 'test',
      ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
      ANIPULSE_SKIP_MX_CHECK: '1',
    },
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('start timeout')), 10_000);
    gateway.stdout.on('data', (d) => {
      if (String(d).includes('AniPulse gateway')) { clearTimeout(t); resolve(); }
    });
    gateway.once('error', reject);
  });

  tokenUser = (await req('/alapi/auth/login', { method: 'POST', body: { login: 'WaveBUser', password: USER_PWD } })).json.token;
  tokenAdmin = (await req('/alapi/auth/login', { method: 'POST', body: { login: 'WaveBAdmin', password: ADMIN_PWD } })).json.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('WB-1: upstream-http proxy backoff (45m), 2s direct probe, AniList proxy + 4s deadline, and 6h/24h image SWR', async () => {
  assert.equal(DIRECT_BLOCK_BACKOFF_MS, 45 * 60 * 1000);
  assert.equal(DIRECT_PROBE_TIMEOUT_MS, 2000);
  assert.equal(ANILIST_COVER_DEADLINE_MS, 4000);
  assert.equal(IMG_TTL_MS, 6 * 3600 * 1000);
  assert.equal(STALE_TTL_MS, 24 * 3600 * 1000);
  assert.equal(PROXY_FALLBACK_HOSTS.has('graphql.anilist.co'), true);
  assert.equal(ALLOWED_PROXY_CONNECT_HOSTS.has('graphql.anilist.co'), true);

  // Проверка поведения: прямой probe имеет дедлайн ~2000ms, при сбое запоминает 45 мин backoff и следующий запрос идёт сразу через прокси
  const directCalls = [];
  const proxyCalls = [];
  const client = createUpstreamHttp({
    kodikProxy: 'http://proxy.example:8080',
    fetchDirectImpl: async (urlStr, opts) => {
      directCalls.push({ urlStr, remainingMs: (opts.deadlineAt || 0) - Date.now() });
      throw new Error('direct blocked');
    },
    fetchProxyImpl: async (urlStr, _proxyUrl, timeoutMs) => {
      proxyCalls.push({ urlStr, timeoutMs });
      if (urlStr.startsWith('https://graphql.anilist.co')) {
        return {
          status: 200,
          body: Buffer.from(JSON.stringify({ data: { Media: { coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/1.jpg' } } } })),
          ctype: 'application/json',
        };
      }
      return { status: 200, body: Buffer.from('ok'), ctype: 'image/webp' };
    },
  });

  const r1 = await client.fetchFollow('https://shikimori.io/uploads/poster/animes/1/main.webp');
  assert.equal(r1.status, 200);
  assert.equal(directCalls.length, 1);
  assert.ok(directCalls[0].remainingMs <= DIRECT_PROBE_TIMEOUT_MS + 100, 'direct probe must be tightened to ~2000ms');
  assert.equal(proxyCalls.length, 1);
  const backoffUntil = client.proxyPreferredHosts.get('shikimori.io');
  assert.ok(backoffUntil >= Date.now() + 44 * 60 * 1000, 'direct block backoff must be 45 minutes');

  // Повторный запрос в пределах 45 минут сразу идёт через прокси без повторного прямого probe
  const r2 = await client.fetchFollow('https://shikimori.io/uploads/poster/animes/2/main.webp');
  assert.equal(r2.status, 200);
  assert.equal(directCalls.length, 1);
  assert.equal(proxyCalls.length, 2);

  // anilistCover укладывается в жёсткий дедлайн 4000ms и умеет уходить через прокси для graphql.anilist.co
  const coverUrl = await client.anilistCover(52991);
  assert.equal(coverUrl, 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/1.jpg');
  const alProxyCall = proxyCalls.find((c) => c.urlStr.startsWith('https://graphql.anilist.co'));
  assert.ok(alProxyCall, 'graphql.anilist.co must fall back to proxy');
  assert.ok(alProxyCall.timeoutMs <= ANILIST_COVER_DEADLINE_MS, 'anilistCover proxy call must respect 4000ms deadline');

  // Изображения в ByteLruCache получают 6h fresh + 24h SWR
  const imgCache = new ByteLruCache({ maxBytes: 32 * 1024 * 1024, maxEntries: 600 });
  const t0 = 1_700_000_000_000;
  imgCache.set('https://shikimori.io/uploads/poster/animes/1/main.webp', {
    status: 200,
    body: Buffer.from('img-bytes'),
    ctype: 'image/webp',
    exp: t0 + IMG_TTL_MS,
    staleUntil: t0 + STALE_TTL_MS,
  });
  assert.ok(imgCache.get('https://shikimori.io/uploads/poster/animes/1/main.webp', t0 + 5 * 3600 * 1000));
  assert.equal(imgCache.get('https://shikimori.io/uploads/poster/animes/1/main.webp', t0 + 7 * 3600 * 1000), null);
  assert.ok(imgCache.getStale('https://shikimori.io/uploads/poster/animes/1/main.webp', t0 + 7 * 3600 * 1000));
  imgCache.prune(t0 + 23 * 3600 * 1000);
  assert.ok(imgCache.getStale('https://shikimori.io/uploads/poster/animes/1/main.webp', t0 + 23 * 3600 * 1000));
  imgCache.prune(t0 + 25 * 3600 * 1000);
  assert.equal(imgCache.getStale('https://shikimori.io/uploads/poster/animes/1/main.webp', t0 + 25 * 3600 * 1000), null);

  // Сверка конфигурации шлюза: maxEntries=600, отдельный семафор MAX_IMAGE_INFLIGHT=16, image/JSON SWR, расширенный jsonCache, handlePoster Cache-Control
  const gwSrc = fs.readFileSync(path.join(root, 'server', 'gateway.js'), 'utf8');
  assert.equal(TITLE_TTL_MS, 6 * 3600 * 1000);
  assert.equal(TITLE_STALE_TTL_MS, 72 * 3600 * 1000);
  assert.equal(jsonTtl('shikimori', 'https://shikimori.io/api/animes/52991'), TITLE_TTL_MS);
  assert.equal(jsonTtl('shikimori', 'https://shikimori.io/api/animes/52991/related'), TITLE_TTL_MS);
  assert.equal(jsonStaleTtl('shikimori', 'https://shikimori.io/api/animes/52991/franchise'), TITLE_STALE_TTL_MS);
  assert.equal(jsonStaleTtl('shikimori', 'https://shikimori.io/api/animes?page=1'), STALE_TTL_MS);
  assert.match(gwSrc, /new ByteLruCache\(\{\s*maxBytes:\s*32 \* 1024 \* 1024,\s*maxEntries:\s*600\s*\}\)/);
  assert.match(gwSrc, /new ByteLruCache\(\{\s*maxBytes:\s*24 \* 1024 \* 1024,\s*maxEntries:\s*5000\s*\}\)/);
  assert.match(gwSrc, /const MAX_IMAGE_INFLIGHT = 16;/);
  assert.match(gwSrc, /activeImageUpstream/);
  assert.match(gwSrc, /policy\.kind === 'image' \? STALE_TTL_MS : jsonStaleTtl\(alias, target\)/);
  assert.match(gwSrc, /staleUntil:\s*now \+ staleTtl/);
  assert.match(gwSrc, /res\.writeHead\(302,\s*\{\s*Location:\s*posterPath,\s*'Cache-Control':\s*'public, max-age=86400'\s*\}\)/);
});

test('WB-2: prequel Kodik fallback caches empty [] for 60s, hits for 30m, traverses 8 hops, and stops on cycles', async () => {
  assert.equal(PREQUEL_KODIK_HIT_TTL_MS, 30 * 60 * 1000);
  assert.equal(PREQUEL_KODIK_EMPTY_TTL_MS, 60 * 1000);
  assert.equal(PREQUEL_KODIK_MAX_HOPS, 8);
  assert.equal(prequelKodikCacheTtlMs(Buffer.from('[]')), 60 * 1000);
  assert.equal(prequelKodikCacheTtlMs(Buffer.from('[{"title":"AniStar"}]')), 30 * 60 * 1000);

  let fakeNow = 1_700_000_000_000;
  const cacheMap = new Map();
  const recordedTtls = [];
  const runCached = async (key, ttlMs, loader) => {
    const hit = cacheMap.get(key);
    if (hit && hit.exp > fakeNow) return { body: hit.body, cacheHit: true };
    const body = await loader();
    const ttl = typeof ttlMs === 'function' ? ttlMs(body) : ttlMs;
    recordedTtls.push({ key, ttl });
    cacheMap.set(key, { body, exp: fakeNow + ttl });
    return { body, cacheHit: false };
  };

  // 1) Временный провал (пустой []) кэшируется только на 60 сек, после чего подхватываются озвучки на 30 мин
  let failRelated = true;
  const resolveTemp = createPrequelKodikResolver({
    runCached,
    shikiTurn: async () => true,
    fetchAnimeMeta: async () => ({ kind: 'ona', episodes: 20 }),
    fetchRelated: async (id) => {
      if (failRelated) return null;
      if (id === 200) return [{ relation: 'Prequel', anime: { id: 199, kind: 'ona', episodes: 12 } }];
      return [];
    },
    fetchDirectDubs: async (id) => (
      id === 199
        ? [{ title: 'AniStar', type: 'voice', link: '//kodikplayer.com/serial/1/a/720p', episodesCount: 30 }]
        : []
    ),
  });

  assert.deepEqual(await resolveTemp(200), []);
  assert.equal(recordedTtls.at(-1).ttl, 60 * 1000);
  failRelated = false;
  // Через 30 сек всё ещё в коротком негативном кэше
  fakeNow += 30 * 1000;
  assert.deepEqual(await resolveTemp(200), []);
  // Через 65 сек негативный кэш истёк — находится приквел и кэшируется на 30 мин
  fakeNow += 35 * 1000;
  const found = await resolveTemp(200);
  assert.equal(found.length, 1);
  assert.equal(found[0].episodesCount, 18);
  assert.equal(recordedTtls.at(-1).ttl, 30 * 60 * 1000);

  // 2) Цепочка из 8 приквелов (сезон 9 -> 8 -> ... -> 1) для длинного донхуа
  const resolveEight = createPrequelKodikResolver({
    runCached,
    shikiTurn: async () => true,
    fetchAnimeMeta: async () => ({ kind: 'ona', episodes: 20 }),
    fetchRelated: async (id) => (
      id > 1001 ? [{ relation: 'Prequel', anime: { id: id - 1, kind: 'ona', episodes: 10 } }] : []
    ),
    fetchDirectDubs: async (id) => (
      id === 1001
        ? [{ title: 'AniStar', type: 'voice', link: '//kodikplayer.com/serial/99/b/720p', episodesCount: 100 }]
        : []
    ),
  });
  const s9 = await resolveEight(1009); // 8 хопов до 1001, суммарный offset = 8 * 10 = 80
  assert.equal(s9.length, 1);
  assert.equal(s9[0].episodesCount, 20);
  assert.match(s9[0].link, /ap_ep_offset=80/);

  // 3) Защита от цикла (500 -> 501 -> 500)
  let cycleRelatedCalls = 0;
  const resolveCycle = createPrequelKodikResolver({
    runCached,
    shikiTurn: async () => true,
    fetchAnimeMeta: async () => ({ kind: 'tv', episodes: 12 }),
    fetchRelated: async (id) => {
      cycleRelatedCalls += 1;
      const next = id === 500 ? 501 : 500;
      return [{ relation: 'Prequel', anime: { id: next, kind: 'tv', episodes: 12 } }];
    },
    fetchDirectDubs: async () => [],
  });
  assert.deepEqual(await resolveCycle(500), []);
  assert.equal(cycleRelatedCalls, 2);
  assert.equal(recordedTtls.at(-1).ttl, 60 * 1000);
});

test('WB-3: web OAuth consent error redirects to /auth/callback?error=consent_required while non-web stays 400', () => {
  const gwSrc = fs.readFileSync(path.join(root, 'server', 'gateway.js'), 'utf8');
  const matches = gwSrc.match(/Location:\s*'https:\/\/anipulsetv\.ru\/auth\/callback\?error=consent_required'/g) || [];
  assert.equal(matches.length, 2, 'both consent guards in socialLogin must redirect web clients cleanly');
  assert.match(gwSrc, /if \(!consentAccepted\)[\s\S]{0,400}if \(web\)[\s\S]{0,200}consent_required[\s\S]{0,250}res\.writeHead\(400/);
});

test('WB-4: handleSync omits empty watchSamples and batches u.stats without rewriting users.json per sync', async () => {
  // Unit-уровень: пустые watchSamples не сериализуются
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);
  const oldEp = { animeId: 77, episode: 1, durationMs: 1_200_000, positionMs: 1_200_000, watched: true, updatedAt: now - 45 * DAY_MS };
  const merged = mergeEpisodeRanking(null, oldEp, now);
  assert.equal(Object.hasOwn(merged, 'watchSamples'), false);
  const zeroRanking = episodeRanking({ animeId: 78, episode: 1, durationMs: 0, positionMs: 0, updatedAt: now }, now);
  assert.equal(Object.hasOwn(zeroRanking, 'watchSamples'), false);

  const legacySync = {
    users: {
      '1': {
        progress: {
          '77:1': { ...oldEp, ranking: { completedAt: now - 45 * DAY_MS, watchMs: 1_200_000, watchSamples: [] } },
        },
        favorites: {},
      },
    },
  };
  const compactRes = compactAllSyncUsers(legacySync, now);
  assert.equal(compactRes.changed, true);
  assert.equal(Object.hasOwn(legacySync.users['1'].progress['77:1'].ranking, 'watchSamples'), false);

  // Интеграционная проверка через живой gateway.js: users.json НЕ переписывается на каждый /alapi/sync,
  // но /alapi/stats/me, /alapi/user, /alapi/leaderboard и /alapi/comments сразу видят актуальные счётчики
  const usersFile = path.join(data, 'users.json');
  const usersBefore = fs.readFileSync(usersFile, 'utf8');
  const mtimeBefore = fs.statSync(usersFile).mtimeMs;

  const episodes = [];
  for (let i = 1; i <= 12; i++) {
    episodes.push({
      animeId: 500 + i,
      episode: 1,
      durationMs: 1_440_000,
      positionMs: 1_440_000,
      watched: true,
      updatedAt: Date.now() - 45 * DAY_MS, // старше 30 дней -> watchSamples пустой и должен быть опущен в sync.json
    });
  }
  const syncRes = await req('/alapi/sync', {
    method: 'POST',
    token: tokenUser,
    body: {
      progress: episodes,
      favorites: [{ animeId: 501, title: 'Frieren', status: 'completed', updatedAt: Date.now() }],
    },
  });
  assert.equal(syncRes.status, 200);

  // Проверяем отсутствие пустых watchSamples в сохранённом sync.json
  const syncDisk = JSON.parse(fs.readFileSync(path.join(data, 'sync.json'), 'utf8'));
  assert.equal(Object.hasOwn(syncDisk.users['1'].progress['501:1'].ranking, 'watchSamples'), false);

  // users.json не переписывался синхронно на /alapi/sync
  assert.equal(fs.readFileSync(usersFile, 'utf8'), usersBefore);
  assert.equal(fs.statSync(usersFile).mtimeMs, mtimeBefore);

  // При этом все read-эндпоинты отражают актуальные данные
  const statsMe = await req('/alapi/stats/me', { token: tokenUser });
  assert.equal(statsMe.status, 200);
  assert.equal(statsMe.json.episodesWatched, 12);
  assert.equal(statsMe.json.levelTitle, 'Любитель');

  const userCard = await req('/alapi/user?nick=WaveBUser');
  assert.equal(userCard.status, 200);
  assert.equal(userCard.json.stats.watchedEpisodes, 12);
  assert.equal(userCard.json.stats.favoritesCount, 1);

  const lb = await req('/alapi/leaderboard', { token: tokenUser });
  assert.equal(lb.status, 200);
  assert.equal(lb.json.leaderboard[0].nick, 'WaveBUser');
  assert.equal(lb.json.leaderboard[0].episodesWatched, 12);

  const comment = await req('/alapi/comments', {
    method: 'POST',
    token: tokenUser,
    body: { animeId: '52991', text: 'Проверка уровня в комментарии' },
  });
  assert.equal(comment.status, 200);
  assert.equal(comment.json.levelTitle, 'Любитель');
});

test('WB-5 & WB-6: GET /alapi/admin/announcement ok:true, assetlinks query string, server/package.json version sync, and NL robots.txt LF', async () => {
  const adm = await req('/alapi/admin/announcement', { token: tokenAdmin });
  assert.equal(adm.status, 200);
  assert.equal(adm.json.ok, true);
  assert.ok(Array.isArray(adm.json.history));

  const alWithQuery = await req('/.well-known/assetlinks.json?v=1');
  assert.equal(alWithQuery.status, 200);
  assert.equal(alWithQuery.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(alWithQuery.json[0].target.package_name, 'com.anipulse.app');

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'server', 'package.json'), 'utf8'));
  const appVer = JSON.parse(fs.readFileSync(path.join(root, 'server', 'app-version.json'), 'utf8'));
  assert.equal(pkg.version, appVer.versionName);

  const nlCaddyRaw = fs.readFileSync(path.join(root, 'server', 'deploy', 'nl-edge.Caddyfile'), 'utf8');
  assert.equal(nlCaddyRaw.includes('\r'), false, 'nl-edge.Caddyfile must preserve LF line endings');
  assert.match(nlCaddyRaw, /https_port 8443/);
  assert.match(nlCaddyRaw, /X-Robots-Tag "noindex, nofollow"/);
  assert.match(nlCaddyRaw, /handle \/robots\.txt \{\n\s+header Content-Type "text\/plain; charset=utf-8"\n\s+respond "User-agent: \*\nDisallow: \/\n" 200\n\s+\}/);
});

test('WB-7 & WB-8: legal pages & Yandex TV docs reflect v1.2.7 + 152-FZ disclosures and QA sandbox drops avatar-img upstream proxy', async () => {
  assert.equal(LEGAL_UPDATED, '25 декабря 2026');

  const legalInfo = await req('/alapi/legal');
  assert.equal(legalInfo.status, 200);
  assert.equal(legalInfo.json.updated, '25 декабря 2026');

  const privacy = await req('/privacy');
  const terms = await req('/terms');
  const rightholders = await req('/rightholders');
  const ytvEula = fs.readFileSync(path.join(root, 'store-assets', 'yandex-tv', 'eula.html'), 'utf8');
  const ytvPrivacy = fs.readFileSync(path.join(root, 'store-assets', 'yandex-tv', 'privacy.html'), 'utf8');

  assert.equal(privacy.status, 200);
  assert.equal(terms.status, 200);
  assert.equal(rightholders.status, 200);

  for (const doc of [privacy.text, terms.text, rightholders.text, ytvEula, ytvPrivacy]) {
    assert.equal(/AniPulse Plus|PULSE\+/i.test(doc), false, 'deprecated Plus branding must not appear in legal docs');
  }

  for (const termsDoc of [terms.text, ytvEula]) {
    assert.match(termsDoc, /Хранитель/);
    assert.match(termsDoc, /Яндекс ТВ/);
    assert.match(termsDoc, /149-ФЗ/);
    assert.match(termsDoc, /24 час/);
    assert.match(termsDoc, /Выйти везде/);
    assert.match(termsDoc, /Смотреть вместе/);
  }
  assert.match(rightholders.text, /149-ФЗ/);
  assert.match(rightholders.text, /24 час/);

  for (const privDoc of [privacy.text, ytvPrivacy]) {
    assert.match(privDoc, /@anipulsetv_bot/);
    assert.match(privDoc, /anipulsetv\.duckdns\.org:8443/);
    assert.match(privDoc, /152-ФЗ/);
    assert.match(privDoc, /Смотреть вместе/);
    assert.match(privDoc, /hideName/);
    assert.match(privDoc, /installId/);
    assert.match(privDoc, /webvisor:\s*false,\s*clickmap:\s*false/);
    assert.match(privDoc, /HttpOnly/i);
    assert.match(privDoc, /localStorage/);
    assert.match(privDoc, /Хранители AniPulse/);
    assert.match(privDoc, /username и настройки уведомлений \(фильтр озвучки\)/);
    assert.match(privDoc, /Отчёты об ошибках храним до 90 дней с момента получения/);
    assert.match(privDoc, /Через 30 дней удаляем контакт для ответа и связь отчёта с аккаунтом/);
    assert.match(privDoc, /Журнал действий администраторов храним до 30 дней с момента события/);
    assert.match(privDoc, /Жалобы храним до 1 095 дней с момента создания жалобы/);
    assert.match(privDoc, /Сводную статистику обращений без идентификаторов храним не более 12 месяцев/);
    assert.match(privDoc, /Служебную историю ботов храним до 90 дней.*новых анонсах.*до 180 дней/);
    assert.doesNotMatch(privDoc, /ротация при превышении 2 000 записей|3 лет после (?:удаления|разрыва) связи/);
  }

  const sandboxSrc = fs.readFileSync(path.join(root, 'scripts', 'qa-sandbox-gateway.mjs'), 'utf8');
  const prefixBlock = sandboxSrc.match(/const READONLY_UPSTREAM_PREFIXES = \[[\s\S]*?\];/)?.[0] || '';
  assert.equal(prefixBlock.includes('/alapi/avatar-img'), false);
  assert.equal(prefixBlock.includes('/alapi/anilibria-stream'), false);
});

test('P2-2: handleKodikDubs and handleKodikFind use dynamic TTL callbacks (60s empty, 5m hit)', () => {
  assert.equal(prequelKodikCacheTtlMs(Buffer.from('[]'), 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS), 60_000);
  assert.equal(prequelKodikCacheTtlMs(Buffer.from('[{"title":"AniDUB"}]'), 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS), 5 * 60 * 1000);
  assert.equal(kodikFindCacheTtlMs(Buffer.from('{"found":false}'), 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS), 60_000);
  assert.equal(kodikFindCacheTtlMs(Buffer.from('{"found":true,"link":"//kodikplayer.com/serial/1/a/720p"}'), 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS), 5 * 60 * 1000);
  assert.equal(kodikFindCacheTtlMs(Buffer.from('not-json'), 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS), 60_000);

  const gwSrc = fs.readFileSync(path.join(root, 'server', 'gateway.js'), 'utf8');
  assert.match(
    gwSrc,
    /async function handleKodikFind[\s\S]{0,400}runKodikCached\(\s*`find:\$\{id\}`\s*,\s*\(buf\)\s*=>\s*kodikFindCacheTtlMs\(buf,\s*5 \* 60 \* 1000,\s*PREQUEL_KODIK_EMPTY_TTL_MS\)/,
  );
  assert.match(
    gwSrc,
    /async function handleKodikDubs[\s\S]{0,400}runKodikCached\(\s*`dubs:\$\{id\}`\s*,\s*\(buf\)\s*=>\s*prequelKodikCacheTtlMs\(buf,\s*5 \* 60 \* 1000,\s*PREQUEL_KODIK_EMPTY_TTL_MS\)/,
  );
});

test('P2-3: SWR stale refresh throttles retries for 60s via stale.nextRefreshAt on reject and {ok:false}', async () => {
  assert.equal(SWR_REFRESH_BACKOFF_MS, 60_000);
  const store = new ByteLruCache({ maxBytes: 1024 * 1024, maxEntries: 10 });
  let fakeNow = 1_700_000_000_000;
  const key = 'https://shikimori.io/api/animes/52991';
  store.set(key, {
    status: 200,
    body: Buffer.from('{"id":52991}'),
    ctype: 'application/json; charset=utf-8',
    exp: fakeNow + 1000,
    staleUntil: fakeNow + STALE_TTL_MS,
  });

  // Запись устарела, но доступна через getStale()
  fakeNow += 5000;
  const stale = store.getStale(key, fakeNow);
  assert.ok(stale);

  // 1) При reject фонового load() выставляется stale.nextRefreshAt = now + 60_000
  let loadCalls = 0;
  const loggedErrors = [];
  const p1 = triggerStaleRefresh(
    stale,
    async () => {
      loadCalls += 1;
      throw new Error('upstream down');
    },
    { now: () => fakeNow, onError: (err) => loggedErrors.push(err.message) },
  );
  assert.ok(p1);
  await p1;
  assert.equal(loadCalls, 1);
  assert.deepEqual(loggedErrors, ['upstream down']);
  assert.equal(stale.nextRefreshAt, fakeNow + 60_000);

  // В пределах 60 сек повторные вызовы пропускают load()
  fakeNow += 30_000;
  assert.equal(
    triggerStaleRefresh(stale, async () => { loadCalls += 1; return { ok: true }; }, { now: () => fakeNow }),
    null,
  );
  assert.equal(loadCalls, 1);

  // 2) После 60 сек разрешается новая попытка; при { ok: false } снова backoff 60 сек
  fakeNow += 30_000;
  const p2 = triggerStaleRefresh(
    stale,
    async () => {
      loadCalls += 1;
      return { ok: false, status: 503, error: 'proxy is busy' };
    },
    { now: () => fakeNow },
  );
  assert.ok(p2);
  await p2;
  assert.equal(loadCalls, 2);
  assert.equal(stale.nextRefreshAt, fakeNow + 60_000);

  fakeNow += 59_999;
  assert.equal(
    triggerStaleRefresh(stale, async () => { loadCalls += 1; return { ok: true }; }, { now: () => fakeNow }),
    null,
  );
  assert.equal(loadCalls, 2);

  // 3) Спустя 60 сек успешное обновление заменяет запись в store без nextRefreshAt
  fakeNow += 1;
  const p3 = triggerStaleRefresh(
    stale,
    async () => {
      loadCalls += 1;
      store.set(key, {
        status: 200,
        body: Buffer.from('{"id":52991,"fresh":true}'),
        ctype: 'application/json; charset=utf-8',
        exp: fakeNow + 60_000,
        staleUntil: fakeNow + STALE_TTL_MS,
      });
      return { ok: true };
    },
    { now: () => fakeNow },
  );
  assert.ok(p3);
  await p3;
  assert.equal(loadCalls, 3);
  assert.equal(store.get(key, fakeNow).nextRefreshAt, undefined);

  // Сверяем подключение в gateway.js
  const gwSrc = fs.readFileSync(path.join(root, 'server', 'gateway.js'), 'utf8');
  assert.match(gwSrc, /stale\.nextRefreshAt/);
  assert.match(gwSrc, /triggerStaleRefresh\(stale,\s*load/);
});

test('P2-4: upstream-http clears proxyPreferredHosts on direct recovery and skips proxy for policy/size errors', async () => {
  // 1) Восстановление прямого маршрута удаляет хост из proxyPreferredHosts
  let directCalls = 0;
  let proxyCalls = 0;
  let failProxy = false;
  let failDirect = true;

  const client = createUpstreamHttp({
    kodikProxy: 'http://proxy.example:8080',
    fetchDirectImpl: async () => {
      directCalls += 1;
      if (failDirect) throw new Error('ETIMEDOUT');
      return { status: 200, body: Buffer.from('direct-ok'), ctype: 'application/json' };
    },
    fetchProxyImpl: async () => {
      proxyCalls += 1;
      if (failProxy) throw new Error('proxy timeout');
      return { status: 200, body: Buffer.from('proxy-ok'), ctype: 'application/json' };
    },
  });

  const target = 'https://shikimori.io/api/animes/52991';
  // Сначала прямой падает -> хост попадает в proxyPreferredHosts
  assert.equal((await client.fetchFollow(target)).body.toString(), 'proxy-ok');
  assert.equal(client.proxyPreferredHosts.has('shikimori.io'), true);
  assert.equal(directCalls, 1);
  assert.equal(proxyCalls, 1);

  // Затем прокси падает, прямой успешен -> proxyPreferredHosts очищается
  failProxy = true;
  failDirect = false;
  assert.equal((await client.fetchFollow(target)).body.toString(), 'direct-ok');
  assert.equal(client.proxyPreferredHosts.has('shikimori.io'), false);
  assert.equal(directCalls, 2);
  assert.equal(proxyCalls, 2);

  // Следующий запрос идёт сразу напрямую, минуя прокси
  assert.equal((await client.fetchFollow(target)).body.toString(), 'direct-ok');
  assert.equal(directCalls, 3);
  assert.equal(proxyCalls, 2);

  // 2) Детерминированные ошибки политики/размера НЕ заносят хост в proxyPreferredHosts и НЕ ретраятся через прокси
  const deterministicErrors = [
    'upstream response too large',
    'too many redirects',
    'upstream redirect host is not allowed',
    'private or reserved upstream address is not allowed',
    'upstream resolved to a private or reserved address',
  ];
  for (const msg of deterministicErrors) {
    assert.equal(isDeterministicUpstreamError(new Error(msg)), true);
    let pCalls = 0;
    let dCalls = 0;
    const c = createUpstreamHttp({
      kodikProxy: 'http://proxy.example:8080',
      fetchDirectImpl: async () => {
        dCalls += 1;
        throw new Error(msg);
      },
      fetchProxyImpl: async () => {
        pCalls += 1;
        return { status: 200, body: Buffer.from('should-not-happen'), ctype: 'application/json' };
      },
    });
    await assert.rejects(() => c.fetchFollow(target), new RegExp(msg));
    assert.equal(dCalls, 1);
    assert.equal(pCalls, 0, `proxy must not be called for deterministic error: ${msg}`);
    assert.equal(c.proxyPreferredHosts.has('shikimori.io'), false);

    // fetchJsonUpstream тоже не ретраит детерминированную ошибку
    await assert.rejects(() => c.fetchJsonUpstream(target, {}, 2), new RegExp(msg));
    assert.equal(dCalls, 2);
    assert.equal(pCalls, 0);
  }
});

test('P2-1 & P2-6: syncStatsForUser runs inside withUsersLock and audit-baseline flags stale 1.1.2 & public/fonts/*.ttf', () => {
  const gwSrc = fs.readFileSync(path.join(root, 'server', 'gateway.js'), 'utf8');
  const profileFn = gwSrc.match(/async function handleProfileUpdate[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(profileFn.includes('withUsersLock'));
  assert.ok(
    profileFn.indexOf('syncStatsForUser(user.id, null)') > profileFn.indexOf('withUsersLock'),
    'handleProfileUpdate must compute syncStatsForUser inside withUsersLock',
  );

  const importFn = gwSrc.match(/async function handleImportShikimori[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(importFn.includes('withUsersLock'));
  assert.ok(
    importFn.indexOf('syncStatsForUser(liveUser.id, null)') > importFn.indexOf('withUsersLock'),
    'handleImportShikimori must compute syncStatsForUser inside withUsersLock',
  );

  const auditSrc = fs.readFileSync(path.join(root, 'scripts', 'audit-baseline.ps1'), 'utf8');
  assert.match(auditSrc, /public\\screenshots\\tv\\1\.1\.2/);
  assert.match(auditSrc, /public\/screenshots\/tv\/\*\.webp/);
  assert.match(auditSrc, /src\\assets\\fonts\\onest-400\.ttf/);
});
