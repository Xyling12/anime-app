#!/usr/bin/env node
/**
 * Изолированная локальная песочница API-шлюза для глобального QA (Playwright + BlueStacks).
 *
 * Архитектура двух контуров:
 *  - Все мутирующие и пользовательские маршруты (/alapi/auth/*, /alapi/sync, /alapi/profile*,
 *    /alapi/profiles, /alapi/avatar*, /alapi/banner*, /alapi/moments, /alapi/lists*,
 *    /alapi/rooms*, /alapi/comments*, /alapi/rating*, /alapi/donate/*, /alapi/bugreport*,
 *    /alapi/leaderboard*, /alapi/stats/*, /alapi/votes*, /alapi/app-version, /alapi/analytics*,
 *    /alapi/announcements, /alapi/user*, /alapi/notifications*, /alapi/blocks*, /alapi/reports*)
 *    идут в реальный локальный `server/gateway.js` со свежей временной ANIPULSE_DATA_DIR в os.tmpdir() — 0 мусора на проде.
 *  - Read-only каталожные/медиа GET-запросы (/alapi/shikimori/*, /alapi/anilibria/*,
 *    /alapi/anilibria-updates, /alapi/anilibria-find, /alapi/kodik-dubs, /alapi/kodik-find,
 *    /alapi/kodik, /alapi/poster/*, /alapi/malcdn/*, /alapi/anilistcdn/*, /alapi/aniskip/*)
 *    кэшируются в RAM с живого read-only апстрима (https://anipulsetv.ru), чтобы тесты работали
 *    быстро на реальных данных и не упирались в лимиты Shikimori и отсутствие локального kodik-token.
 *  - При передаче --front-port и --web-upstream дополнительно поднимает единый локальный
 *    reverse-proxy (как Caddy на проде): /alapi/* -> песочница, остальное -> next start.
 *
 * Пример запуска:
 *   node scripts/qa-sandbox-gateway.mjs --port 8099
 *   node scripts/qa-sandbox-gateway.mjs --port 8099 --front-port 3005 --web-upstream http://127.0.0.1:3006
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = {
    port: Number(process.env.QA_SANDBOX_PORT || 8099),
    frontPort: Number(process.env.QA_FRONT_PORT || 0),
    webUpstream: process.env.QA_WEB_UPSTREAM || '',
    publicUrl: process.env.QA_PUBLIC_URL || '',
    catalogUpstream: (process.env.QA_CATALOG_UPSTREAM || 'https://anipulsetv.ru').replace(/\/+$/, ''),
    offline: process.env.QA_OFFLINE === '1',
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (a === '--front-port' && argv[i + 1]) out.frontPort = Number(argv[++i]);
    else if (a === '--web-upstream' && argv[i + 1]) out.webUpstream = argv[++i].replace(/\/+$/, '');
    else if (a === '--public-url' && argv[i + 1]) out.publicUrl = argv[++i].replace(/\/+$/, '');
    else if (a === '--catalog-upstream' && argv[i + 1]) out.catalogUpstream = argv[++i].replace(/\/+$/, '');
    else if (a === '--offline') out.offline = true;
    else if (a === '--self-test') out.selfTest = true;
  }
  if (!out.publicUrl) {
    out.publicUrl = out.frontPort ? `http://127.0.0.1:${out.frontPort}` : 'http://127.0.0.1:3005';
  }
  return out;
}

const READONLY_UPSTREAM_PREFIXES = [
  '/alapi/shikimori/',
  '/alapi/anilibria/',
  '/alapi/anilibria-updates',
  '/alapi/anilibria-find',
  '/alapi/kodik-dubs',
  '/alapi/kodik-find',
  '/alapi/kodik?',
  '/alapi/kodik/',
  '/alapi/poster/',
  '/alapi/malcdn/',
  '/alapi/anilistcdn/',
  '/alapi/aniskip',
];

const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// Простой лимитер параллельных read-only запросов к живому апстриму (макс. 6 одновременно + дедупликация),
// чтобы 50 постеров с одной страницы не вызывали 429 rate-limit на боевом шлюзе.
let upstreamActive = 0;
const upstreamQueue = [];
const inflightReadOnly = new Map();

function runUpstreamSlot(task) {
  return new Promise((resolve, reject) => {
    const exec = () => {
      upstreamActive++;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          upstreamActive--;
          const next = upstreamQueue.shift();
          if (next) next();
        });
    };
    if (upstreamActive < 6) exec();
    else upstreamQueue.push(exec);
  });
}

async function fetchReadOnlyCached(urlPath, catalogUpstream, cacheMap) {
  const cached = cacheMap.get(urlPath);
  if (cached) return { ...cached, cacheHit: true };

  if (inflightReadOnly.has(urlPath)) {
    return inflightReadOnly.get(urlPath);
  }

  const job = runUpstreamSlot(async () => {
    const isMedia =
      urlPath.startsWith('/alapi/poster/') ||
      urlPath.includes('/uploads/poster/') ||
      urlPath.includes('/system/');
    const targetUrl = catalogUpstream + urlPath;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(targetUrl, {
          headers: { 'user-agent': 'Mozilla/5.0 (compatible; AniPulse-QA-Sandbox/1.0)' },
          redirect: 'follow',
          signal: AbortSignal.timeout(20000),
        });
        if (r.status === 429 && attempt === 0) {
          await new Promise((res) => setTimeout(res, 650));
          continue;
        }
        const buf = Buffer.from(await r.arrayBuffer());
        const ct = r.headers.get('content-type') || 'application/octet-stream';
        if (r.status === 200) {
          const entry = { status: 200, headers: { 'content-type': ct, 'cache-control': 'public, max-age=300' }, body: buf };
          if (buf.length < 4 * 1024 * 1024) cacheMap.set(urlPath, entry);
          return entry;
        }
        if (isMedia && (r.status === 404 || r.status === 429 || r.status >= 500)) {
          const entry = {
            status: 200,
            headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' },
            body: PLACEHOLDER_PNG,
          };
          cacheMap.set(urlPath, entry);
          return entry;
        }
        return { status: r.status, headers: { 'content-type': ct }, body: buf };
      } catch (err) {
        if (attempt === 1) {
          if (isMedia) {
            return { status: 200, headers: { 'content-type': 'image/png' }, body: PLACEHOLDER_PNG };
          }
          return {
            status: 502,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: Buffer.from(JSON.stringify({ ok: false, error: err.message })),
          };
        }
        await new Promise((res) => setTimeout(res, 400));
      }
    }
    return { status: 502, headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') };
  }).finally(() => {
    inflightReadOnly.delete(urlPath);
  });

  inflightReadOnly.set(urlPath, job);
  return job;
}

function offlineCatalogResponse(urlPath) {
  const isMedia =
    urlPath.startsWith('/alapi/poster/') ||
    urlPath.startsWith('/alapi/avatar-img') ||
    urlPath.includes('/uploads/poster/') ||
    urlPath.includes('/system/') ||
    urlPath.startsWith('/alapi/malcdn/') ||
    urlPath.startsWith('/alapi/anilistcdn/');
  if (isMedia) {
    return {
      status: 200,
      headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=300' },
      // Пиксель 1×1 округляется браузером до naturalWidth=0 при плотном srcset.
      body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480"><rect width="320" height="480" fill="#4a387b"/><circle cx="160" cy="210" r="95" fill="#a69adb"/></svg>'),
    };
  }
  const makeAnime = (id, russian, name) => ({
    id,
    name,
    russian,
    kind: 'tv',
    score: '9.10',
    status: 'released',
    episodes: 28,
    episodes_aired: 28,
    aired_on: '2023-09-29',
    released_on: '2024-03-22',
    image: {
      original: `/system/animes/original/${id}.jpg`,
      preview: `/system/animes/preview/${id}.jpg`,
      x96: `/system/animes/x96/${id}.jpg`,
      x48: `/system/animes/x48/${id}.jpg`,
    },
    genres: [{ id: 10, name: 'Fantasy', russian: 'Фэнтези' }],
    description: 'Синтетическая офлайн-фикстура локальной QA-песочницы.',
  });
  const json = (data) => ({
    status: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
    body: Buffer.from(JSON.stringify(data)),
  });
  const list = [
    makeAnime(52991, 'Провожающая в последний путь Фрирен', 'Sousou no Frieren'),
    makeAnime(32281, 'Твоё имя', 'Kimi no Na wa.'),
    makeAnime(56524, 'Пожиратель звёзд 4', 'Tunshi Xingkong 4'),
    makeAnime(5114, 'Стальной алхимик: Братство', 'Fullmetal Alchemist: Brotherhood'),
    ...Array.from({ length: 10 }, (_, i) => ({
      ...makeAnime(57000 + i, 'Синтетический тайтл #' + i, 'Offline title ' + i),
      status: 'ongoing', episodes_aired: i + 1,
    })),
  ];
  const search = new URLSearchParams(urlPath.split('?')[1]);
  const stream = (process.env.QA_ANDROID_HTTPS === '1' ? 'https://localhost:18443' : '') + '/alapi/qa-fixture/stream.m3u8';
  if (urlPath.startsWith('/alapi/kodik-dubs')) {
    return json(['Студия 1', 'Студия 2'].map((title, index) => ({
      title, type: 'voice', link: 'qa-voice-' + index, episodesCount: 28,
    })));
  }
  if (urlPath.startsWith('/alapi/kodik?')) return json({ 360: stream, 720: stream });
  if (urlPath.startsWith('/alapi/anilibria-find')) {
    return json({
      found: true, id: Number(search.get('shikimoriId')) || 52991, has1080: true, episodesCount: 28,
      episodes: Array.from({ length: 28 }, (_, i) => ({
        ordinal: i + 1, hls_480: stream, hls_720: stream, hls_1080: stream,
      })),
    });
  }
  if (urlPath.startsWith('/alapi/shikimori/api/calendar')) {
    return json(list.slice(4).map((anime, i) => ({
      anime, next_episode: anime.episodes_aired + 1,
      next_episode_at: new Date(Date.now() + i * 86400000 + 60000).toISOString(),
    })));
  }
  if (urlPath.startsWith('/alapi/anilibria-updates')) {
    return json(list.slice(4).map(item => ({
      title: item.russian, titleEn: item.name, shikimoriId: item.id,
      freshAt: new Date().toISOString(), episode: item.episodes_aired, episodesTotal: item.episodes,
    })));
  }
  if (/^\/alapi\/shikimori\/api\/animes\/\d+\//.test(urlPath)) return json([]);
  const mDetail = urlPath.match(/^\/alapi\/shikimori\/api\/animes\/(\d+)/);
  if (mDetail) {
    const id = Number(mDetail[1]);
    return json(list.find(item => item.id === id) || makeAnime(id, 'Синтетический тайтл #' + id, 'Synth Title ' + id));
  }
  if (urlPath.startsWith('/alapi/shikimori/api/animes')) {
    if (Number(search.get('page')) > 1) return json([]);
    const query = (search.get('search') || '').toLowerCase();
    return json(list.filter(item => query
      ? (item.russian + ' ' + item.name).toLowerCase().includes(query)
      : !search.has('status') || item.status === search.get('status')).slice(0, Number(search.get('limit')) || list.length));
  }
  if (urlPath.startsWith('/alapi/aniskip')) {
    return {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: Buffer.from(JSON.stringify({ found: false, results: [] })),
    };
  }
  return {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: Buffer.from('[]'),
  };
}

// Короткий беззвучный тестовый сигнал, без скачивания видео и файлов на диске.
let offlineSegment;
function getOfflineSegment() {
  if (!offlineSegment) {
    const clip = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15',
      '-t', '12', '-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-profile:v', 'baseline',
      '-preset', 'veryfast', '-g', '30', '-f', 'mpegts', 'pipe:1',
    ], { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    if (clip.status !== 0 || !clip.stdout?.length) throw new Error('Для офлайн-проверки плеера требуется ffmpeg с libx264');
    offlineSegment = clip.stdout;
  }
  return offlineSegment;
}

function isReadOnlyCatalogRoute(urlPath, method) {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return READONLY_UPSTREAM_PREFIXES.some((prefix) => urlPath.startsWith(prefix));
}

function hashScrypt(value) {
  const salt = crypto.randomBytes(8).toString('hex');
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// В изолированной песочнице оба перехода VK остаются на том же loopback.
// Отдельный тест шлюза проверяет обмен с имитацией провайдера и одноразовость кода.
function offlineVkLocation(target, location) {
  const url = new URL(location, target.origin);
  if (target.pathname === '/alapi/auth/vk' && url.origin === 'https://id.vk.ru' && url.pathname === '/authorize') {
    const callback = '/alapi/auth/vk/callback';
    const params = url.searchParams;
    if (params.get('redirect_uri') !== 'https://anipulsetv.ru' + callback ||
        params.get('client_id') !== 'vk-client' || !params.get('state') || !params.get('code_challenge')) {
      return '/__qa/invalid-vk-redirect';
    }
    return callback + '?' + new URLSearchParams({
      code: params.get('code_challenge'), state: params.get('state'),
      device_id: target.searchParams.get('state')?.startsWith('web.link.') ? 'link-device' : 'local-device',
    });
  }
  if (target.pathname === '/alapi/auth/vk/callback' && url.origin === 'https://anipulsetv.ru'
      && ['/auth/callback', '/profile'].includes(url.pathname)) {
    return url.pathname + url.search;
  }
  return '/__qa/invalid-vk-redirect';
}

function proxyHttp(req, res, targetBase, opts = {}) {
  const target = new URL(req.url, targetBase);
  const client = target.protocol === 'https:' ? https : http;
  const headers = { ...req.headers };
  headers.host = target.host;
  if (opts.stripOrigin) {
    delete headers.origin;
    delete headers.referer;
    delete headers.cookie;
    delete headers.authorization;
    headers['user-agent'] = 'Mozilla/5.0 (compatible; AniPulse-QA-Sandbox/1.0)';
  }
  delete headers['accept-encoding']; // упрощаем чтение и кэширование буфера

  readRequestBody(req)
    .then((bodyBuf) => {
      const proxyReq = client.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (target.protocol === 'https:' ? 443 : 80),
          path: target.pathname + target.search,
          method: req.method,
          headers: {
            ...headers,
            ...(bodyBuf.length > 0 ? { 'content-length': String(bodyBuf.length) } : {}),
          },
          timeout: opts.timeoutMs || 20000,
        },
        (proxyRes) => {
          const status = proxyRes.statusCode || 502;
          const ct = String(proxyRes.headers['content-type'] || '').toLowerCase();
          // SSE-потоки (например Watch Party /alapi/rooms/:code/stream) прокидываем потоково без буферизации
          if (ct.includes('text/event-stream')) {
            const sseHeaders = { ...proxyRes.headers };
            delete sseHeaders['content-length'];
            if (!res.headersSent) res.writeHead(status, sseHeaders);
            proxyRes.pipe(res);
            req.on('close', () => {
              try { proxyReq.destroy(); } catch {}
            });
            return;
          }
          const respChunks = [];
          proxyRes.on('data', (c) => respChunks.push(c));
          proxyRes.on('end', () => {
            const buf = Buffer.concat(respChunks);
            const respHeaders = { ...proxyRes.headers };
            if (opts.localVk && respHeaders.location) {
              respHeaders.location = offlineVkLocation(target, respHeaders.location);
            }
            delete respHeaders['content-encoding'];
            delete respHeaders['transfer-encoding'];
            respHeaders['content-length'] = String(buf.length);
            if (opts.cacheMap && status === 200 && req.method === 'GET' && buf.length < 4 * 1024 * 1024) {
              opts.cacheMap.set(req.url, {
                status,
                headers: {
                  'content-type': respHeaders['content-type'] || 'application/octet-stream',
                  'cache-control': 'public, max-age=300',
                },
                body: buf,
              });
            }
            if (!res.headersSent) {
              res.writeHead(status, respHeaders);
            }
            res.end(req.method === 'HEAD' ? undefined : buf);
          });
        },
      );

      proxyReq.on('timeout', () => {
        proxyReq.destroy(new Error('Upstream timeout'));
      });
      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: `Sandbox proxy error: ${err.message}` }));
        }
      });
      if (bodyBuf.length > 0) proxyReq.write(bodyBuf);
      proxyReq.end();
    })
    .catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
}

async function seedViaApi(gatewayBase, credentials) {
  async function api(route, method = 'GET', body = null, token = null) {
    const r = await fetch(gatewayBase + route, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: r.status, body: json };
  }

  const regLogin = await api('/alapi/auth/login', 'POST', {
    login: credentials.regular.login,
    password: credentials.regular.password,
  });
  const plusLogin = await api('/alapi/auth/login', 'POST', {
    login: credentials.plus.login,
    password: credentials.plus.password,
  });

  if (regLogin.status !== 200 || !regLogin.body?.token) {
    throw new Error(`Не удалось войти под qa_regular: ${regLogin.status} ${JSON.stringify(regLogin.body)}`);
  }
  if (plusLogin.status !== 200 || !plusLogin.body?.token) {
    throw new Error(`Не удалось войти под qa_plus: ${plusLogin.status} ${JSON.stringify(plusLogin.body)}`);
  }

  const tokenReg = regLogin.body.token;
  const tokenPlus = plusLogin.body.token;
  const now = Date.now();

  // Наполняем реалистичную историю и избранное для qa_regular
  await api(
    '/alapi/sync',
    'POST',
    {
      profileId: 'main',
      progress: [
        {
          animeId: 52991,
          episode: 1,
          positionMs: 420000,
          durationMs: 1440000,
          watched: false,
          dubId: 'anilibria',
          title: 'Провожающая в последний путь Фрирен',
          updatedAt: now - 15 * 60 * 1000,
        },
        {
          animeId: 5114,
          episode: 2,
          positionMs: 1380000,
          durationMs: 1440000,
          watched: true,
          dubId: 'kodik:610:AniDUB',
          title: 'Стальной алхимик: Братство',
          updatedAt: now - 30 * 3600 * 1000,
        },
      ],
      favorites: [
        {
          animeId: 52991,
          title: 'Провожающая в последний путь Фрирен',
          status: 'watching',
          score: 10,
          updatedAt: now - 15 * 60 * 1000,
        },
        {
          animeId: 5114,
          title: 'Стальной алхимик: Братство',
          status: 'planned',
          score: 8,
          updatedAt: now - 30 * 3600 * 1000,
        },
      ],
    },
    tokenReg,
  );

  // Наполняем qa_plus: 2-й семейный профиль, историю, сохранённый момент, подборку и комментарий
  const familyRes = await api(
    '/alapi/profiles',
    'POST',
    { action: 'create', name: 'Гостиная', avatar: 'sakura', color: '#ff4d8d' },
    tokenPlus,
  );
  const secondProfileId = familyRes.body?.profile?.id || null;

  await api(
    '/alapi/sync',
    'POST',
    {
      profileId: 'main',
      progress: [
        {
          animeId: 52991,
          episode: 1,
          positionMs: 1410000,
          durationMs: 1440000,
          watched: true,
          dubId: 'anilibria',
          title: 'Провожающая в последний путь Фрирен',
          updatedAt: now - 20 * 60 * 1000,
        },
        {
          animeId: 52991,
          episode: 2,
          positionMs: 615000,
          durationMs: 1440000,
          watched: false,
          dubId: 'anilibria',
          title: 'Провожающая в последний путь Фрирен',
          updatedAt: now - 5 * 60 * 1000,
        },
        {
          animeId: 56524,
          episode: 1,
          positionMs: 300000,
          durationMs: 1200000,
          watched: false,
          dubId: 'kodik:anistar',
          title: 'Пожиратель звёзд 4',
          updatedAt: now - 48 * 3600 * 1000,
        },
      ],
      favorites: [
        {
          animeId: 52991,
          title: 'Провожающая в последний путь Фрирен',
          status: 'watching',
          score: 10,
          updatedAt: now - 5 * 60 * 1000,
        },
        {
          animeId: 56524,
          title: 'Пожиратель звёзд 4',
          status: 'watching',
          score: 9,
          updatedAt: now - 48 * 3600 * 1000,
        },
      ],
    },
    tokenPlus,
  );

  if (secondProfileId) {
    await api(
      '/alapi/sync',
      'POST',
      {
        profileId: secondProfileId,
        progress: [
          {
            animeId: 32281,
            episode: 1,
            positionMs: 1800000,
            durationMs: 6360000,
            watched: false,
            dubId: 'kodik:609:Студийная Банда',
            title: 'Твоё имя',
            updatedAt: now - 3600 * 1000,
          },
        ],
        favorites: [
          {
            animeId: 32281,
            title: 'Твоё имя',
            status: 'planned',
            score: 10,
            updatedAt: now - 3600 * 1000,
          },
        ],
      },
      tokenPlus,
    );
  }

  await api(
    '/alapi/moments',
    'POST',
    {
      profileId: 'main',
      animeId: 52991,
      animeTitle: 'Провожающая в последний путь Фрирен',
      episode: 1,
      timeSec: 185,
      note: 'Красивая сцена рассвета (QA)',
    },
    tokenPlus,
  );

  await api(
    '/alapi/lists',
    'POST',
    {
      action: 'create',
      title: 'Топ для вечера QA',
      description: 'Проверочная публичная подборка',
      isPublic: true,
      items: [{ animeId: 52991, title: 'Провожающая в последний путь Фрирен' }],
    },
    tokenPlus,
  );

  await api(
    '/alapi/comments',
    'POST',
    {
      animeId: 52991,
      text: 'Отличный старт серии! [spoiler]Скрытый спойлер QA[/spoiler]',
    },
    tokenPlus,
  );

  return { tokenReg, tokenPlus, secondProfileId };
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-qa-sandbox-'));

  // Пароли фикстур песочницы — живут только в temp-каталоге в памяти этого прогона
  const regularPass = process.env.QA_REGULAR_PASS || 'QaReg#2026'; // gitleaks:allow
  const plusPass = process.env.QA_PLUS_PASS || 'QaPlus#2026'; // gitleaks:allow
  const credentials = {
    regular: { login: 'QaRegular', email: 'regular@qa.local', password: regularPass },
    plus: { login: 'QaPlus', email: 'plus@qa.local', password: plusPass },
  };

  const futurePlus = Date.now() + 60 * 24 * 3600 * 1000;
  fs.writeFileSync(
    path.join(dataDir, 'users.json'),
    JSON.stringify(
      {
        seq: 2,
        users: [
          {
            id: 1,
            nick: credentials.regular.login,
            email: credentials.regular.email,
            pass: hashScrypt(regularPass),
            emailVerified: true,
            avatar: 2,
            createdAt: Date.now() - 14 * 24 * 3600 * 1000,
          },
          {
            id: 2,
            nick: credentials.plus.login,
            email: credentials.plus.email,
            pass: hashScrypt(plusPass),
            emailVerified: true,
            avatar: 4,
            plusUntil: futurePlus,
            paidKeeper: true,
            plusMonthsStreak: 3,
            patronTotalRub: 1200,
            supporterTotalRub: 1200,
            supporterFrame: 'kitsune',
            bannerPreset: 'tokyo',
            accentTheme: 'default',
            createdAt: Date.now() - 45 * 24 * 3600 * 1000,
          },
        ],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(dataDir, 'auth-secret'), crypto.randomBytes(32).toString('hex'));
  // Синтетический номер кошелька для проверки генерации POST-формы /alapi/donate/pay в песочнице
  fs.writeFileSync(path.join(dataDir, 'yoomoney-receiver'), '410010000000000');

  const gatewayPort = await getFreePort();
  const gatewayBase = `http://127.0.0.1:${gatewayPort}`;

  const gatewayEnv = {
    ...process.env,
    ANIPULSE_DATA_DIR: dataDir,
    ANIPULSE_PORT: String(gatewayPort),
    ANIPULSE_DEV_CORS: '1',
    ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
    ANIPULSE_SKIP_MX_CHECK: '1',
    ANIPULSE_PUBLIC_URL: cfg.publicUrl,
    KODIK_TOKEN: cfg.offline ? '' : 'test',
  };
  if (cfg.offline) {
    gatewayEnv.ANIPULSE_EDGE_SECRET = '';
    gatewayEnv.ANIPULSE_TG_BRIDGE_SECRET = '';
    gatewayEnv.ANIPULSE_EDGE_RELAY_ORIGIN = 'http://127.0.0.1:0';
    gatewayEnv.ANIPULSE_TG_BOT_USERNAME = '';
    gatewayEnv.YOOMONEY_SECRET = '';
    gatewayEnv.KODIK_PROXY = '';
  }

  const gatewayArgs = cfg.offline ? ['--require', path.join(__dirname, 'q1-local.cjs')] : [];
  if (cfg.offline) {
    fs.writeFileSync(path.join(dataDir, 'oauth.json'), JSON.stringify({ vk: { client_id: 'vk-client' } }));
    gatewayArgs.push('--require', path.join(REPO_ROOT, 'server', 'tests', '_local-vk.cjs'));
  }
  gatewayArgs.push(path.join(REPO_ROOT, 'server', 'gateway.js'));
  const gatewayProc = spawn(process.execPath, gatewayArgs, {
    cwd: REPO_ROOT,
    env: gatewayEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Таймаут запуска локального gateway.js')), 15000);
    let stderrBuf = '';
    gatewayProc.stdout.on('data', (chunk) => {
      if (String(chunk).includes('AniPulse gateway')) {
        clearTimeout(timer);
        resolve();
      }
    });
    gatewayProc.stderr.on('data', (chunk) => {
      stderrBuf += String(chunk);
    });
    gatewayProc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`gateway.js завершился раньше старта (код ${code}): ${stderrBuf}`));
    });
  });

  const seeded = await seedViaApi(gatewayBase, credentials);
  const ramCache = new Map();

  let sandboxClientSeq = 2;
  let currentClientIp = '198.51.100.2';

  // Роутер песочницы на cfg.port: stateful -> локальный gateway.js, read-only каталог/видео -> RAM-кэш
  const sandboxServer = http.createServer((req, res) => {
    const urlPath = req.url || '/';

    if (urlPath === '/__qa/health') {
      const payload = JSON.stringify({
        ok: true,
        sandboxPort: cfg.port,
        gatewayPort,
        frontPort: cfg.frontPort || null,
        offline: cfg.offline,
        cacheEntries: ramCache.size,
        accounts: {
          regular: { login: credentials.regular.login, email: credentials.regular.email },
          plus: { login: credentials.plus.login, email: credentials.plus.email, secondProfileId: seeded.secondProfileId },
        },
      });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(payload);
      return;
    }

    // Каждый Playwright-тест может переключить виртуальный IP песочницы (198.51.100.x),
    // имитируя отдельного реального пользователя, не ослабляя rate-limit в gateway.js.
    if (urlPath === '/__qa/next-client') {
      sandboxClientSeq = (sandboxClientSeq % 240) + 2;
      currentClientIp = `198.51.100.${sandboxClientSeq}`;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, ip: currentClientIp }));
      return;
    }

    if (urlPath.startsWith('/__qa/session')) {
      const parsed = new URL(urlPath, 'http://127.0.0.1');
      const role = parsed.searchParams.get('role') === 'plus' ? 'plus' : 'regular';
      const token = role === 'plus' ? seeded.tokenPlus : seeded.tokenReg;
      const acct = role === 'plus' ? credentials.plus : credentials.regular;
      const uid = role === 'plus' ? 2 : 1;
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': `anipulse_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`,
      });
      res.end(JSON.stringify({ ok: true, nick: acct.login, userId: uid, role }));
      return;
    }

    // Детерминированный локальный HLS-манифест для оффлайн-проверок плеера при необходимости
    if (urlPath === '/alapi/qa-fixture/stream.m3u8') {
      const m3u8 = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:12\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:12,\nsegment.ts\n#EXT-X-ENDLIST\n';
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' });
      res.end(m3u8);
      return;
    }
    if (urlPath === '/alapi/qa-fixture/segment.ts') {
      try {
        const segment = getOfflineSegment();
        res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': segment.length });
        res.end(req.method === 'HEAD' ? undefined : segment);
      } catch {
        res.writeHead(503);
        res.end('Offline video fixture unavailable: check ffmpeg with libx264');
      }
      return;
    }

    if (cfg.offline && (req.method === 'GET' || req.method === 'HEAD') && (isReadOnlyCatalogRoute(urlPath, req.method || 'GET') || urlPath.startsWith('/alapi/avatar-img'))) {
      const entry = offlineCatalogResponse(urlPath);
      res.writeHead(entry.status, {
        ...entry.headers,
        'content-length': String(entry.body.length),
        'x-qa-cache': 'OFFLINE-SYNTH',
      });
      res.end(req.method === 'HEAD' ? undefined : entry.body);
      return;
    }

    if (!cfg.offline && (req.method === 'GET' || req.method === 'HEAD') && urlPath.startsWith('/alapi/avatar-img')) {
      fetchReadOnlyCached(urlPath, gatewayBase, new Map())
        .then(async (localEntry) => {
          const entry = localEntry.status === 404
            ? await fetchReadOnlyCached(urlPath, cfg.catalogUpstream, ramCache)
            : localEntry;
          if (!res.headersSent) {
            res.writeHead(entry.status, {
              ...entry.headers,
              'content-length': String(entry.body.length),
              'x-qa-cache': localEntry.status === 404 ? (entry.cacheHit ? 'PROD-HIT' : 'PROD-MISS') : 'LOCAL',
            });
          }
          res.end(req.method === 'HEAD' ? undefined : entry.body);
        })
        .catch((err) => {
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
      return;
    }

    if (!cfg.offline && isReadOnlyCatalogRoute(urlPath, req.method || 'GET')) {
      fetchReadOnlyCached(urlPath, cfg.catalogUpstream, ramCache)
        .then((entry) => {
          if (!res.headersSent) {
            res.writeHead(entry.status, {
              ...entry.headers,
              'content-length': String(entry.body.length),
              'x-qa-cache': entry.cacheHit ? 'HIT' : 'MISS',
            });
          }
          res.end(req.method === 'HEAD' ? undefined : entry.body);
        })
        .catch((err) => {
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
      return;
    }

    req.headers['x-forwarded-for'] = currentClientIp;
    proxyHttp(req, res, gatewayBase, {
      timeoutMs: 20000,
      localVk: cfg.offline && urlPath.startsWith('/alapi/auth/vk'),
    });
  });

  await new Promise((resolve, reject) => {
    sandboxServer.once('error', reject);
    sandboxServer.listen(cfg.port, '127.0.0.1', resolve);
  });

  let frontServer = null;
  if (cfg.frontPort && cfg.webUpstream) {
    const sandboxBase = `http://127.0.0.1:${cfg.port}`;
    frontServer = http.createServer((req, res) => {
      const u = req.url || '/';
      if (u.startsWith('/alapi/') || u.startsWith('/__qa/')) {
        proxyHttp(req, res, sandboxBase, { timeoutMs: 25000 });
        return;
      }
      // Под локальным TUN VPN (FakeIP 198.18.0.x) встроенный /_next/image отклоняет
      // внешние домены как private IP. В QA-прокси отдаём постеры из RAM-кэша песочницы,
      // не ослабляя production SSRF-защиту в next.config.ts.
      if (u.startsWith('/_next/image?')) {
        try {
          const parsed = new URL(u, 'http://127.0.0.1');
          const rawImg = parsed.searchParams.get('url') || '';
          if (rawImg.startsWith('https://anipulsetv.ru/alapi/')) {
            const rewritten = rawImg.slice('https://anipulsetv.ru'.length);
            req.url = rewritten;
            proxyHttp(req, res, sandboxBase, { timeoutMs: 25000 });
            return;
          }
          if (rawImg.startsWith('https://shikimori.io/uploads/') || rawImg.startsWith('https://shikimori.io/system/')) {
            const rewritten = '/alapi/shikimori' + rawImg.slice('https://shikimori.io'.length);
            req.url = rewritten;
            proxyHttp(req, res, sandboxBase, { timeoutMs: 25000 });
            return;
          }
        } catch {}
      }
      proxyHttp(req, res, cfg.webUpstream, { timeoutMs: 30000 });
    });
    await new Promise((resolve, reject) => {
      frontServer.once('error', reject);
      frontServer.listen(cfg.frontPort, '127.0.0.1', resolve);
    });
  }

  let shuttingDown = false;
  function cleanup(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      frontServer?.close();
    } catch {}
    try {
      sandboxServer.close();
    } catch {}
    try {
      gatewayProc.kill();
    } catch {}
    setTimeout(() => {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {}
      process.exit(exitCode);
    }, 300);
  }

  process.on('SIGINT', () => cleanup(0));
  process.on('SIGTERM', () => cleanup(0));
  // Windows не передаёт SIGTERM из дочернего процесса сборки. Закрываем стенд по IPC.
  if (process.send) process.once('disconnect', () => cleanup(0));

  console.log(
    JSON.stringify({
      ready: true,
      sandboxUrl: `http://127.0.0.1:${cfg.port}`,
      frontUrl: cfg.frontPort ? `http://127.0.0.1:${cfg.frontPort}` : null,
      dataDir,
      secondProfileId: seeded.secondProfileId,
    }),
  );

  if (cfg.selfTest) {
    const h = await fetch(`http://127.0.0.1:${cfg.port}/__qa/health`).then((r) => r.json());
    const d = await fetch(`http://127.0.0.1:${cfg.port}/alapi/donate/config`).then((r) => r.json());
    const tv = await fetch(`http://127.0.0.1:${cfg.port}/alapi/auth/tv-code`, { method: 'POST' }).then((r) => r.json());
    const me = await fetch(`http://127.0.0.1:${cfg.port}/alapi/auth/me`, {
      headers: { authorization: `Bearer ${seeded.tokenPlus}` },
    }).then((r) => r.json());
    const payHtml = await fetch(`http://127.0.0.1:${cfg.port}/alapi/donate/pay?plan=plus1m`, {
      headers: { authorization: `Bearer ${seeded.tokenReg}` },
    }).then((r) => ({ status: r.status, text: r.text() }));
    const payText = await payHtml.text;
    const ok = Boolean(
      h.ok &&
        d.yoomoneyReceiver &&
        Array.isArray(d.plusPlans) &&
        d.plusPlans.length >= 3 &&
        tv.ok &&
        tv.code &&
        me.nick === 'QaPlus' &&
        me.supporter?.plusActive === true &&
        payHtml.status === 200 &&
        payText.includes('yoomoney.ru/quickpay/confirm'),
    );
    console.log(
      `SELF-TEST: ${ok ? 'PASS' : 'FAIL'} (receiver=${Boolean(d.yoomoneyReceiver)}, plans=${d.plusPlans?.length}, tvCode=${tv.code}, plusUser=${me.nick}, plusActive=${me.supporter?.plusActive}, payForm=${payHtml.status})`,
    );
    cleanup(ok ? 0 : 1);
  }
}

main().catch((err) => {
  console.error('Ошибка запуска QA-песочницы:', err);
  process.exit(1);
});
