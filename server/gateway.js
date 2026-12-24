// AniPulse API-шлюз: обход блокировок РФ + ddos-guard + кэш + постеры + Kodik (маппинг по shikimori_id + извлечение HD).
const http = require('http');
const https = require('https');
const fs = require('fs');
const pathModule = require('path');
const { URL } = require('url');
const analyticsStore = require('./analytics-store');
const bugReportStore = require('./bug-report-store');
const { createRateLimiter } = require('./upstream-throttle');
const {
  buildAnilibriaSearchQueries,
  pickAnilibriaRelease,
  summarizeAnilibriaRelease,
  mergeRecentUpdates,
} = require('./anilibria-match');
const {
  EXPIRY_REMINDER_MS,
  PLUS_PLANS,
  normalizePlusPlan,
  normalizeSupporterFrame,
  normalizeAccentTheme,
  normalizeBannerPreset,
  supporterDaysForAmount,
  verifyYooMoneyNotification,
  applyPlusGrant,
  applyVerifiedPayment,
  applySupporterGrant,
  supporterPublicInfo,
  supporterCompactInfo,
  buildDonateSummary,
  buildYooMoneyQuickpayParams,
  isSafeYooMoneyCheckoutUrl,
} = require('./donate');
const {
  rewriteKodikForEdge,
  rewriteAnilibriaForEdge,
} = require('./hls-sign');
const {
  ByteLruCache,
  assertSafeHttpsUrl,
  createSafeLookup,
  detectRasterContentType,
  isSafeProxyContentType,
  isShikimoriPosterPath,
  publicProxyPolicy,
  safeProxyHeaders,
} = require('./proxy-security');
const { createWatchPartyHub } = require('./watch-party');
const {
  listUserProfiles,
  resolveSyncSlotKey,
  applyProfileMutation,
  buildUserAnalytics,
  publicCustomLists,
  applyCustomListMutation,
  buildVotesView,
  toggleFeatureVote,
} = require('./wave3');
const DATA_DIR = process.env.ANIPULSE_DATA_DIR || '/opt/anipulse';
const dataPath = (name) => pathModule.join(DATA_DIR, name);
const FEATURE_VOTES_FILE = dataPath('feature-votes.json');
const watchPartyHub = createWatchPartyHub();

function normalizeShikimoriScore(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!/^\d+\.\d{3,}$/.test(trimmed)) return raw;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 10) return raw;
  return num === 0 ? '0.0' : num.toFixed(2);
}

function sanitizeShikimoriPayload(value) {
  // Shikimori иногда возвращает `"english":[null]` / `"japanese":[null]` / `"synonyms":[null]`
  // (например, у части спешлов/спин-оффов Киберпанка), что роняет строгий List<String> в Android,
  // а также `"score":"8.720000000"` с 9 знаками после запятой.
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) sanitizeShikimoriPayload(item);
    return value;
  }
  if (typeof value.score === 'string') {
    value.score = normalizeShikimoriScore(value.score);
  }
  for (const key of ['english', 'japanese', 'synonyms']) {
    if (Array.isArray(value[key])) {
      value[key] = value[key].filter((x) => typeof x === 'string' && x.length > 0);
    }
  }
  if (value.anime && typeof value.anime === 'object') {
    sanitizeShikimoriPayload(value.anime);
  }
  return value;
}

const UPSTREAMS = {
  shikimori: 'https://shikimori.io',
  anilibria: 'https://anilibria.top',
  animego:   'https://animego.me',
  jikan:     'https://api.jikan.moe',
  malcdn:    'https://cdn.myanimelist.net',
  anime365:  'https://smotret-anime.online',
  aniskip:   'https://api.aniskip.com',
  anilistcdn:'https://s4.anilist.co',
};

// Контент, который нужно исключить из каталога для публикации APK в РФ.
// Список составлен по замечанию модерации; ID включают сезоны/спецвыпуски.
const BLOCKED_ANIME_IDS = new Set([
  1535, 2994, // Death Note
  226, 376,   // Elfen Lied
  34542,      // Inuyashiki
  22319, 27899, 36511, 37799, 30458, 31297 // Tokyo Ghoul и связанные сезоны/спецвыпуски
]);
function filterBlockedAnimePayload(path, body) {
  if (!String(path).startsWith('/api/')) return null;
  let data;
  try { data = JSON.parse(body.toString()); } catch { return null; }
  const isBlocked = (x) => !!x && (
    BLOCKED_ANIME_IDS.has(Number(x.id)) ||
    BLOCKED_ANIME_IDS.has(Number(x.anime && x.anime.id))
  );
  if (Array.isArray(data)) {
    const filtered = data.filter(x => !isBlocked(x));
    return filtered.length !== data.length
      ? { body: Buffer.from(JSON.stringify(filtered)), blockedSingle: false }
      : null;
  }
  if (isBlocked(data)) {
    return { body: Buffer.from(JSON.stringify({ error: 'not found' })), blockedSingle: true };
  }
  if (data && typeof data === 'object' && Array.isArray(data.nodes)) {
    const removedIds = new Set();
    const filteredNodes = data.nodes.filter((n) => {
      if (isBlocked(n)) {
        if (n && n.id != null) removedIds.add(Number(n.id));
        return false;
      }
      return true;
    });
    if (removedIds.size > 0) {
      const next = { ...data, nodes: filteredNodes };
      if (Array.isArray(data.links)) {
        next.links = data.links.filter(l =>
          !removedIds.has(Number(l && l.source_id)) &&
          !removedIds.has(Number(l && l.target_id)) &&
          !removedIds.has(Number(l && l.source)) &&
          !removedIds.has(Number(l && l.target))
        );
      }
      return { body: Buffer.from(JSON.stringify(next)), blockedSingle: false };
    }
  }
  return null;
}
const KODIK_API = 'https://kodik-api.com';
const KODIK_TOKEN = process.env.KODIK_TOKEN || (() => {
  try { return fs.readFileSync(dataPath('kodik-token'), 'utf8').trim(); } catch (_) { return ''; }
})();
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const cache = new ByteLruCache({ maxBytes: 32 * 1024 * 1024, maxEntries: 200 });
// JSON — в отдельном кэше. В общем на 200 записей его вытесняли картинки, а
// минутный срок означал, что почти каждый просмотр карточки шёл в Shikimori,
// и под нагрузкой тот отвечал 429 — карточки падали. Описание тайтла за
// полчаса не меняется; при отказе источника отдаём копию до суток давности.
const jsonCache = new ByteLruCache({ maxBytes: 16 * 1024 * 1024, maxEntries: 2500 });
const proxyInflight = new Map();
const MAX_PROXY_INFLIGHT = 12;
const MAX_ANISKIP_INFLIGHT = 4;
// Запросы, реально ушедшие наружу. Ждущие очереди к Shikimori сюда не входят:
// иначе очередь занимала бы все места, и шлюз отвечал бы «занят» на всплесках.
let activeUpstream = 0;
let activeAniskipUpstream = 0;
const posterCache = new Map();
const TTL_MS = 10 * 60 * 1000;
const TITLE_TTL_MS = 30 * 60 * 1000;
const ANISKIP_TTL_MS = 60 * 60 * 1000;
const ANISKIP_NEG_TTL_MS = 10 * 60 * 1000;
const STALE_TTL_MS = 24 * 60 * 60 * 1000;
const IMG_TTL_MS = 30 * 60 * 1000; // картинки в серверном кэше держим дольше текста
const POSTER_TTL_MS = 24 * 60 * 60 * 1000;

/** Срок свежести JSON: AniSkip — час, тайтл и связи — полчаса, списки и расписание — 10 минут. */
function jsonTtl(alias, target) {
  if (alias === 'aniskip') return ANISKIP_TTL_MS;
  const path = new URL(target).pathname;
  if (alias === 'shikimori' && (/^\/api\/animes\/\d+(?:\/|$)/.test(path) || path === '/api/genres')) {
    return TITLE_TTL_MS;
  }
  return TTL_MS;
}

// Shikimori: не больше 5 запросов в секунду и 85 в минуту — под его лимитом 5/90.
const shikiLimiter = createRateLimiter({
  limits: [{ windowMs: 1000, max: 5 }, { windowMs: 60_000, max: 85 }],
  maxWaitMs: 6000,
});
/** Дождаться очереди к API Shikimori; false — очередь слишком длинная, не ждём. */
async function shikiTurn() {
  const waitMs = shikiLimiter.take();
  if (waitMs === null) return false;
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  return true;
}

// Периодическая чистка кэшей: записи раньше только помечались просроченными,
// но не удалялись из Map — память росла к MemoryMax=150M юнита, под давлением
// часть запросов картинок начинала фейлиться (репорт «не все постеры грузятся»).
setInterval(() => {
  const now = Date.now();
  cache.prune(now);
  jsonCache.prune(now);
  kodikShortCache.prune(now);
  anilibriaFindCache.prune(now);
  for (const [k, v] of posterCache) { if (v.exp <= now) posterCache.delete(k); }
  for (const map of [authIpHits, oauthIpHits, proxyIpHits, analyticsIpHits, loginFailHits, forgotEmailHits, resetFailHits, userActionHits]) {
    evictRateLimit(map, now);
  }
  flushLastSeenToUsers();
}, 5 * 60 * 1000).unref();

const safeLookup = createSafeLookup();
const FETCH_DEADLINE_MS = 30_000;
const PROXY_FALLBACK_HOSTS = new Set([
  'shikimori.io',
  'shiki.one',
  'api.jikan.moe',
  's4.anilist.co',
  'cdn.myanimelist.net',
]);
const DIRECT_BLOCK_BACKOFF_MS = 5 * 60 * 1000;
const proxyPreferredHosts = new Map();

function fetchFollowDirect(urlStr, {
  cookieJar = new Map(),
  redirects = 0,
  method = 'GET',
  body = null,
  headers = {},
  maxBytes = 8 * 1024 * 1024,
  redirectAllowed = (from, to) => from.hostname === to.hostname,
  deadlineAt = Date.now() + FETCH_DEADLINE_MS,
} = {}) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) return reject(new Error('upstream deadline exceeded'));
    let u;
    try { u = assertSafeHttpsUrl(urlStr); } catch (e) { return reject(e); }
    const originCookies = cookieJar.get(u.origin) || {};
    const cookieHeader = Object.entries(originCookies).map(([k, v]) => `${k}=${v}`).join('; ');
    const h = { 'User-Agent': UA, 'Accept': 'application/json, text/html, image/*, */*', ...headers };
    if (cookieHeader) h['Cookie'] = cookieHeader;
    if (body) {
      if (!Object.keys(h).some(key => key.toLowerCase() === 'content-type')) {
        h['Content-Type'] = 'application/x-www-form-urlencoded';
      }
      h['Content-Length'] = Buffer.byteLength(body);
    }
    let settled = false;
    let deadlineTimer = null;
    const finish = (fn, val) => {
      if (!settled) {
        settled = true;
        if (deadlineTimer) clearTimeout(deadlineTimer);
        fn(val);
      }
    };
    const req = https.request(u, { method, headers: h, lookup: safeLookup }, (res) => {
      const updatedCookies = { ...originCookies };
      (res.headers['set-cookie'] || []).forEach((c) => {
        const [pair] = c.split(';'); const idx = pair.indexOf('=');
        if (idx > 0) updatedCookies[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      });
      cookieJar.set(u.origin, updatedCookies);
      if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
        let next;
        try { next = assertSafeHttpsUrl(new URL(res.headers.location, u)); } catch (e) {
          res.resume();
          return finish(reject, e);
        }
        if (!redirectAllowed(u, next)) {
          res.resume();
          return finish(reject, new Error('upstream redirect host is not allowed'));
        }
        const keepMethod = res.statusCode === 307 || res.statusCode === 308;
        const sameOrigin = next.origin === u.origin;
        const nextHeaders = sameOrigin
          ? headers
          : Object.fromEntries(Object.entries(headers).filter(([key]) =>
            !['authorization', 'cookie', 'proxy-authorization'].includes(key.toLowerCase())));
        res.resume();
        return finish(resolve, fetchFollowDirect(next.toString(), {
          cookieJar,
          redirects: redirects + 1,
          method: keepMethod ? method : 'GET',
          body: keepMethod ? body : null,
          headers: nextHeaders,
          maxBytes,
          redirectAllowed,
          deadlineAt,
        }));
      }
      const ch = []; let received = 0;
      res.on('data', d => {
        received += d.length;
        if (received > maxBytes) return req.destroy(new Error('upstream response too large'));
        ch.push(d);
      });
      res.on('error', (err) => finish(reject, err));
      res.on('aborted', () => finish(reject, new Error('upstream response aborted')));
      res.on('end', () => finish(resolve, { status: res.statusCode, body: Buffer.concat(ch), ctype: res.headers['content-type'] || 'application/json' }));
    });
    deadlineTimer = setTimeout(() => req.destroy(new Error('upstream deadline exceeded')), remainingMs);
    if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
    req.on('error', (err) => finish(reject, err));
    req.setTimeout(Math.min(25000, remainingMs), () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

async function fetchFollow(urlStr, opts = {}) {
  let u;
  try { u = assertSafeHttpsUrl(urlStr); } catch (e) { throw e; }
  const canProxy = Boolean(KODIK_PROXY) && opts.useProxy !== false && PROXY_FALLBACK_HOSTS.has(u.hostname);
  if (!canProxy) {
    return fetchFollowDirect(urlStr, opts);
  }
  const now = Date.now();
  const deadlineAt = opts.deadlineAt || (now + FETCH_DEADLINE_MS);
  const remainingMs = Math.max(1500, deadlineAt - now);
  const proxyOpts = {
    method: opts.method || 'GET',
    body: opts.body || null,
    headers: opts.headers || {},
    redirectAllowed: opts.redirectAllowed || ((from, to) => from.hostname === to.hostname),
  };
  const maxBytes = opts.maxBytes || 8 * 1024 * 1024;
  const blockedUntil = proxyPreferredHosts.get(u.hostname) || 0;
  if (now < blockedUntil) {
    try {
      return await fetchHttpsViaProxy(urlStr, KODIK_PROXY, Math.min(12_000, remainingMs), maxBytes, proxyOpts);
    } catch (proxyErr) {
      return fetchFollowDirect(urlStr, { ...opts, deadlineAt: Math.min(deadlineAt, Date.now() + 5000) });
    }
  }
  try {
    return await fetchFollowDirect(urlStr, { ...opts, deadlineAt: Math.min(deadlineAt, now + 4500) });
  } catch (directErr) {
    proxyPreferredHosts.set(u.hostname, Date.now() + DIRECT_BLOCK_BACKOFF_MS);
    return fetchHttpsViaProxy(urlStr, KODIK_PROXY, Math.min(12_000, Math.max(4000, deadlineAt - Date.now())), maxBytes, proxyOpts);
  }
}

// Повтор для JSON-апстримов, отвечающих 5xx. Появился из-за api.aniskip.com:
// с сервера он отдаёт 500 примерно через раз (500/200/500/200 подряд) — похоже,
// за балансировщиком лежит один из бэкендов. Клиент делал один запрос, ловил
// ошибку, и пропуск опенинга молча не работал у половины зрителей.
//
// Только для kind === 'json': ответы маленькие, запросы идемпотентные. Картинки
// сюда не попадают намеренно — повторы на них дали бы шторм трафика.
// 4xx не повторяем: это ответ по существу, а не сбой.
async function fetchJsonUpstream(target, options, retries = 2) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 300 * attempt));
    try {
      last = await fetchFollow(target, options);
    } catch (error) {
      if (attempt === retries) throw error;
      continue;
    }
    if (last.status < 500 || last.status > 599) return last;
  }
  return last;
}

// Расшифровка src Kodik — в kodik-decode.js (там же объяснение и тесты).
const { kodikDecode } = require('./kodik-decode');
const {
  kodikSelectedEpisode,
  parseKodikPlayerDubs,
  parseKodikSearchDubs,
  mergeKodikDubs,
  extractKodikEpisodeOffset,
  applyKodikEpisodeOffsetToDubs,
} = require('./kodik-dubs');
// Обход недоступного входного узла CDN — в kodik-redirect.js.
const { resolveBlockedFront, normalizeProxy } = require('./kodik-redirect');
const KODIK_PROXY = normalizeProxy(process.env.KODIK_PROXY || (() => {
  try { return fs.readFileSync(dataPath('kodik-proxy'), 'utf8').trim(); } catch (_) { return ''; }
})());

const tlsModule = require('tls');

const ALLOWED_PROXY_CONNECT_HOSTS = new Set([
  ...PROXY_FALLBACK_HOSTS,
  'kodik-api.com',
]);

// GET/POST по HTTPS через HTTP/HTTPS CONNECT-прокси (для обхода блокировок РФ / ТСПУ).
function fetchHttpsViaProxy(urlStr, proxyUrl, timeoutMs = 8000, maxBytes = 512 * 1024, opts = {}) {
  const {
    method = 'GET',
    body = null,
    headers: extraHeaders = {},
    redirects = 0,
    redirectAllowed = (from, to) => from.hostname === to.hostname,
  } = opts || {};
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    let target, proxy;
    try {
      target = assertSafeHttpsUrl(urlStr);
      proxy = new URL(proxyUrl);
    } catch (e) { return reject(e); }
    if (!ALLOWED_PROXY_CONNECT_HOSTS.has(target.hostname.toLowerCase())) {
      return reject(new Error('proxy target host is not allowed'));
    }
    if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
      return reject(new Error('only http or https proxy is supported'));
    }
    const startedAt = Date.now();
    let done = false;
    let cleanup = () => {};
    const finish = (fn, val) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        cleanup();
        fn(val);
      }
    };
    const timer = setTimeout(() => finish(reject, new Error('proxy timeout')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const targetPort = Number(target.port) || 443;
    const headers = { Host: `${target.hostname}:${targetPort}` };
    if (proxy.username || proxy.password) {
      const auth = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(auth).toString('base64');
    }
    const transport = proxy.protocol === 'https:' ? https : http;
    const defaultPort = proxy.protocol === 'https:' ? 443 : 80;
    const connectReq = transport.request({
      host: proxy.hostname,
      port: Number(proxy.port) || defaultPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers,
    });
    cleanup = () => connectReq.destroy();
    connectReq.on('connect', (res, socket) => {
      if (done) {
        socket.destroy();
        return;
      }
      if (res.statusCode !== 200) {
        socket.destroy();
        return finish(reject, new Error(`proxy CONNECT ${res.statusCode}`));
      }
      const secure = tlsModule.connect({ socket, servername: target.hostname });
      let req = null;
      cleanup = () => {
        if (req) req.destroy();
        secure.destroy();
        socket.destroy();
      };
      socket.on('error', (e) => finish(reject, e));
      secure.on('error', (e) => finish(reject, e));
      const reqHeaders = { 'User-Agent': UA, Accept: 'application/json, text/html, image/*, */*', ...extraHeaders };
      if (body) {
        if (!Object.keys(reqHeaders).some((key) => key.toLowerCase() === 'content-type')) {
          reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
        }
        reqHeaders['Content-Length'] = Buffer.byteLength(body);
      }
      req = https.request({
        host: target.hostname,
        port: targetPort,
        path: target.pathname + target.search,
        method,
        headers: reqHeaders,
        createConnection: () => secure,
      }, (upstream) => {
        if ([301, 302, 303, 307, 308].includes(upstream.statusCode) && upstream.headers.location) {
          let next;
          try { next = assertSafeHttpsUrl(new URL(upstream.headers.location, target)); } catch (e) {
            upstream.resume();
            return finish(reject, e);
          }
          if (!redirectAllowed(target, next)) {
            upstream.resume();
            return finish(reject, new Error('upstream redirect host is not allowed'));
          }
          const keepMethod = upstream.statusCode === 307 || upstream.statusCode === 308;
          const sameOrigin = next.origin === target.origin;
          const nextHeaders = sameOrigin
            ? extraHeaders
            : Object.fromEntries(Object.entries(extraHeaders).filter(([key]) =>
              !['authorization', 'cookie', 'proxy-authorization'].includes(key.toLowerCase())));
          upstream.resume();
          const leftMs = Math.max(1500, timeoutMs - (Date.now() - startedAt));
          return finish(resolve, fetchHttpsViaProxy(next.toString(), proxyUrl, leftMs, maxBytes, {
            method: keepMethod ? method : 'GET',
            body: keepMethod ? body : null,
            headers: nextHeaders,
            redirects: redirects + 1,
            redirectAllowed,
          }));
        }
        const ch = []; let received = 0;
        upstream.on('data', (d) => {
          received += d.length;
          if (received > maxBytes) return finish(reject, new Error('upstream response too large'));
          ch.push(d);
        });
        upstream.on('error', (e) => finish(reject, e));
        upstream.on('aborted', () => finish(reject, new Error('upstream response aborted')));
        upstream.on('end', () => finish(resolve, {
          status: upstream.statusCode,
          body: Buffer.concat(ch),
          ctype: upstream.headers['content-type'] || 'application/json',
        }));
      });
      req.on('error', (e) => finish(reject, e));
      if (body) req.write(body);
      req.end();
    });
    connectReq.on('error', (e) => finish(reject, e));
    connectReq.end();
  });
}

// Запрос к kodik-api.com: пробуем напрямую (быстрый таймаут 5с) и параллельно через KODIK_PROXY.
async function fetchKodikApi(urlStr) {
  const direct = () => fetchFollow(urlStr, {
    maxBytes: 512 * 1024,
    deadlineAt: Date.now() + 5000,
  });
  const attempts = [direct()];
  if (KODIK_PROXY) attempts.push(fetchHttpsViaProxy(urlStr, KODIK_PROXY, 8000, 512 * 1024));
  try {
    return await Promise.any(attempts);
  } catch (e) {
    const msg = (e.errors || [e]).map((x) => x.message).join('; ');
    throw new Error(msg);
  }
}

const kodikShortCache = new ByteLruCache({ maxBytes: 8 * 1024 * 1024, maxEntries: 500 });
const kodikInflight = new Map();
function runKodikCached(key, ttlMs, loader) {
  const hit = kodikShortCache.get(key);
  if (hit) return Promise.resolve({ body: hit.body, cacheHit: true });
  let pending = kodikInflight.get(key);
  if (pending) return pending;
  pending = (async () => {
    const body = await loader();
    kodikShortCache.set(key, { body, exp: Date.now() + ttlMs });
    return { body, cacheHit: false };
  })();
  kodikInflight.set(key, pending);
  pending.then(() => kodikInflight.delete(key), () => kodikInflight.delete(key));
  return pending;
}

const MERGED_PREQUEL_KINDS = new Set(['tv', 'ona', 'ova', 'tv_special']);

async function fetchKodikDirectDubs(id) {
  const [playerApiRes, searchApiRes] = await Promise.allSettled([
    fetchKodikApi(`${KODIK_API}/get-player?shikimoriID=${id}&token=${KODIK_TOKEN}&title=x`),
    fetchKodikApi(`${KODIK_API}/search?shikimori_id=${id}&token=${KODIK_TOKEN}&with_episodes=false`),
  ]);

  let searchDubs = [];
  if (searchApiRes.status === 'fulfilled') {
    try {
      searchDubs = parseKodikSearchDubs(JSON.parse(searchApiRes.value.body.toString()));
    } catch {}
  }

  let playerDubs = [];
  if (playerApiRes.status === 'fulfilled') {
    const j = JSON.parse(playerApiRes.value.body.toString());
    if (j.found && j.link) {
      const pageUrl = j.link.startsWith('//') ? 'https:' + j.link : j.link;
      const pageHost = assertSafeHttpsUrl(pageUrl).hostname;
      if (!isAllowedKodikHost(pageHost)) throw new Error('unexpected Kodik player host');
      const page = (await fetchFollow(pageUrl, {
        maxBytes: 2 * 1024 * 1024,
        redirectAllowed: (_from, to) => isAllowedKodikHost(to.hostname),
      })).body.toString();
      playerDubs = parseKodikPlayerDubs(page, j);
    }
  } else if (searchDubs.length === 0) {
    throw playerApiRes.reason;
  }

  return mergeKodikDubs(playerDubs, searchDubs);
}

/**
 * Фолбэк для многосезонных онгоингов/донхуа (например, «Пожиратель звёзд 3–4»),
 * у которых Kodik хранит все последующие сезоны внутри одного сериала по shikimori_id приквела.
 * Проходит до 4 звеньев Prequel в Shikimori и подхватывает озвучки только если число серий
 * в Kodik строго превышает суммарный сдвиг предыдущих сезонов.
 */
async function resolveMergedPrequelKodikDubs(targetId) {
  const startId = Number(targetId);
  if (!Number.isSafeInteger(startId) || startId <= 0 || BLOCKED_ANIME_IDS.has(startId)) return [];
  try {
    const { body } = await runKodikCached(`prequel-dubs:${startId}`, 30 * 60 * 1000, async () => {
      let targetEpisodes = 0;
      try {
        if (await shikiTurn()) {
          const metaResp = await fetchFollow(`${UPSTREAMS.shikimori}/api/animes/${startId}`, {
            headers: { Accept: 'application/json' },
            maxBytes: 256 * 1024,
            deadlineAt: Date.now() + 6000,
          });
          if (metaResp.status === 200) {
            const meta = JSON.parse(metaResp.body.toString('utf8'));
            const kind = String(meta && meta.kind || '').toLowerCase();
            if (kind && !MERGED_PREQUEL_KINDS.has(kind)) {
              return Buffer.from('[]');
            }
            const eps = Number(meta && meta.episodes);
            if (Number.isInteger(eps) && eps > 0) targetEpisodes = eps;
          }
        }
      } catch {}

      const visited = new Set([startId]);
      let curId = startId;
      let offset = 0;

      for (let hop = 0; hop < 4; hop++) {
        if (!(await shikiTurn())) break;
        let related;
        try {
          const relResp = await fetchFollow(`${UPSTREAMS.shikimori}/api/animes/${curId}/related`, {
            headers: { Accept: 'application/json' },
            maxBytes: 512 * 1024,
            deadlineAt: Date.now() + 6000,
          });
          if (relResp.status !== 200) break;
          related = JSON.parse(relResp.body.toString('utf8'));
        } catch {
          break;
        }
        if (!Array.isArray(related)) break;
        const prequelEntry = related.find(
          (r) => r && String(r.relation || '').toLowerCase() === 'prequel' && r.anime && Number(r.anime.id) > 0,
        );
        if (!prequelEntry || !prequelEntry.anime) break;

        const prev = prequelEntry.anime;
        const prevId = Math.trunc(Number(prev.id));
        if (!Number.isSafeInteger(prevId) || prevId <= 0 || visited.has(prevId) || BLOCKED_ANIME_IDS.has(prevId)) break;
        const prevKind = String(prev.kind || '').toLowerCase();
        if (prevKind && !MERGED_PREQUEL_KINDS.has(prevKind)) break;
        const prevEps = Math.trunc(Number(prev.episodes));
        if (!Number.isInteger(prevEps) || prevEps <= 0) break;

        visited.add(prevId);
        offset += prevEps;

        let prevDubs = [];
        try {
          prevDubs = await fetchKodikDirectDubs(prevId);
        } catch {
          prevDubs = [];
        }

        const mapped = applyKodikEpisodeOffsetToDubs(prevDubs, offset, targetEpisodes);
        if (mapped.length > 0) {
          return Buffer.from(JSON.stringify(mapped));
        }
        // Если приквел есть в Kodik, но серий <= offset, значит сезоны не склеены — дальше не идём.
        if (prevDubs.length > 0) break;
        curId = prevId;
      }

      return Buffer.from('[]');
    });
    const parsed = JSON.parse(body.toString('utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// /alapi/kodik-find?shikimoriId=X -> {link, translation, quality} (маппинг по shikimori_id)
async function handleKodikFind(id, res) {
  try {
    const { body, cacheHit } = await runKodikCached(`find:${id}`, 5 * 60 * 1000, async () => {
      const r = await fetchKodikApi(`${KODIK_API}/get-player?shikimoriID=${id}&token=${KODIK_TOKEN}&title=x`);
      const parsed = JSON.parse(r.body.toString());
      if (!parsed.found) {
        const mergedFallback = await resolveMergedPrequelKodikDubs(id);
        if (mergedFallback.length > 0) {
          const best = mergedFallback[0];
          return Buffer.from(JSON.stringify({
            found: true,
            allowed: 1,
            quality: '720p',
            translation: best.title,
            link: best.link,
          }));
        }
      }
      return Buffer.from(JSON.stringify(parsed));
    });
    res.writeHead(200, { 'Content-Type': 'application/json', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
    res.end(body);
  } catch (e) {
    console.error('kodik-find error:', e.message);
    res.writeHead(502); res.end('kodik-find error');
  }
}


// /alapi/kodik-dubs?shikimoriId=X -> [{title,type,link,episodesCount}] — ВСЕ озвучки Kodik.
async function handleKodikDubs(id, res) {
  try {
    const { body, cacheHit } = await runKodikCached(`dubs:${id}`, 5 * 60 * 1000, async () => {
      let merged = await fetchKodikDirectDubs(id);
      if (merged.length === 0) {
        merged = await resolveMergedPrequelKodikDubs(id);
      }
      return Buffer.from(JSON.stringify(merged));
    });
    res.writeHead(200, { 'Content-Type': 'application/json', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
    res.end(body);
  } catch (e) {
    console.error('kodik-dubs error:', e.message);
    res.writeHead(502); res.end('kodik-dubs error');
  }
}

// /alapi/kodik?link=<kodikplayer url>&episode=N -> {"480":"m3u8", "720":..}
// link приходит от клиента (query-параметр) — без белого списка это открытый SSRF
// (сервер сходит по любому https-хосту от имени VPS). Разрешаем только сам Kodik.
function isAllowedKodikHost(host) {
  return /^([a-z0-9-]+\.)*kodikplayer\.com$/i.test(host);
}
async function handleKodik(link, episode, res, req) {
  try {
    const { cleanLink, episodeOffset } = extractKodikEpisodeOffset(link);
    let pageUrl = cleanLink.startsWith('//') ? 'https:' + cleanLink : cleanLink;
    const parsedPage = assertSafeHttpsUrl(pageUrl);
    if (!isAllowedKodikHost(parsedPage.hostname)) { res.writeHead(400); return res.end('kodik error: недопустимый хост'); }
    const requestedEpisode = episode ? Number(episode) : 0;
    const effectiveEpisode = requestedEpisode > 0 ? requestedEpisode + episodeOffset : 0;
    if (episode && (!Number.isInteger(effectiveEpisode) || effectiveEpisode < 1)) {
      res.writeHead(400);
      return res.end('kodik error: некорректный номер серии');
    }
    if (effectiveEpisode > 0) {
      const sep = pageUrl.includes('?') ? '&' : '?';
      pageUrl += `${sep}season=1&episode=${effectiveEpisode}`;
    }
    const cacheKey = `kodik:${pageUrl}`;
    const { body, cacheHit } = await runKodikCached(cacheKey, 2 * 60 * 1000, async () => {
      const host = parsedPage.hostname;
      const page = (await fetchFollow(pageUrl, {
        maxBytes: 2 * 1024 * 1024,
        redirectAllowed: (_from, to) => isAllowedKodikHost(to.hostname),
      })).body.toString();
      if (effectiveEpisode > 0) {
        const selected = kodikSelectedEpisode(page);
        if (selected != null && selected !== effectiveEpisode) {
          const err = new Error('episode not found');
          err.statusCode = 404;
          err.lastEpisode = Math.max(0, selected - episodeOffset);
          throw err;
        }
      }
      const vt = page.match(/vInfo\.type\s*=\s*'([^']+)'/);
      const vh = page.match(/vInfo\.hash\s*=\s*'([^']+)'/);
      const vi = page.match(/vInfo\.id\s*=\s*'([^']+)'/);
      const pm = page.match(/urlParams\s*=\s*'([^']+)'/);
      if (!vt || !vh || !vi || !pm) {
        const err = new Error('no vInfo');
        err.statusCode = 502;
        throw err;
      }
      const params = JSON.parse(pm[1]);
      const form = new URLSearchParams({ type: vt[1], hash: vh[1], id: vi[1], bad_user: 'true', info: '{}' });
      for (const k of ['d','d_sign','pd','pd_sign','ref','ref_sign']) if (params[k] != null) form.append(k, params[k]);
      const ftor = (await fetchFollow('https://' + host + '/ftor', {
        method: 'POST', body: form.toString(),
        headers: { 'Referer': pageUrl, 'X-Requested-With': 'XMLHttpRequest' },
        maxBytes: 2 * 1024 * 1024,
        redirectAllowed: (_from, to) => isAllowedKodikHost(to.hostname),
      })).body.toString();
      const links = JSON.parse(ftor).links || {};
      const out = {};
      for (const q of Object.keys(links)) {
        const src = links[q][0] && links[q][0].src; if (!src) continue;
        let url = src.startsWith('//') ? 'https:'+src : (src.startsWith('http') ? src : kodikDecode(src));
        if (url) { if (url.startsWith('//')) url = 'https:'+url; out[q] = url; }
      }
      await Promise.all(Object.keys(out).map(async (q) => { out[q] = await resolveBlockedFront(out[q], KODIK_PROXY); }));
      return Buffer.from(JSON.stringify(out));
    });
    const outBody = req && isTrustedEdgeProxy(req)
      ? rewriteKodikForEdge(body, { relayOrigin: EDGE_RELAY_ORIGIN, secret: EDGE_PROXY_SECRET })
      : body;
    res.writeHead(200, { 'Content-Type': 'application/json', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
    res.end(outBody);
  } catch (e) {
    if (e && e.statusCode === 404) {
      return jsonRes(res, 404, { error: 'episode not found', lastEpisode: e.lastEpisode });
    }
    console.error('kodik error:', e.message);
    res.writeHead(502); res.end('kodik error');
  }
}

// Jikan лимитирует ~3 запроса/сек: экран «Эфир» стреляет 20 постерами разом,
// без очереди большинство получало 429 → пустые карточки. Очередь с зазором 400мс
// + короткий негативный кэш (не долбим Jikan по тайтлам без постера).
async function anilistCover(id) {
  try {
    const body = JSON.stringify({
      query: 'query($m:Int){Media(idMal:$m,type:ANIME){coverImage{large}}}',
      variables: { m: Number(id) },
    });
    const response = await fetchFollow('https://graphql.anilist.co', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      maxBytes: 256 * 1024,
    });
    return JSON.parse(response.body.toString())?.data?.Media?.coverImage?.large || null;
  } catch (_) {
    return null;
  }
}
// Shikimori перенёс постеры в новое хранилище (/uploads/poster/animes/…). REST
// /api/animes для таких тайтлов отдаёт заглушку missing_*, а настоящий постер есть
// только в GraphQL (poster.mainUrl). В расписании на 08.10.2026 так было у 87 тайтлов
// из 101: все они шли в медленную очередь Jikan/AniList, часть получала 503 «очередь
// полна» или 404, и на сайте и в приложении оставались пустые карточки.
// Экран просит десятки постеров разом, поэтому id копятся 30 мс и уходят одним
// запросом GraphQL (до 50 id), а запросы идут друг за другом: по запросу на постер
// упёрлись бы в лимит Shikimori (5 в секунду).
const SHIKI_POSTER_BATCH = 50;
const SHIKI_POSTER_WAIT_MS = 30;
const MAX_SHIKI_POSTER_PENDING = 200;
let shikiPosterPending = 0;
let shikiPosterWaiters = new Map(); // id -> [resolve, ...]
let shikiPosterTimer = null;
let shikiPosterChain = Promise.resolve();
function shikimoriPoster(id) {
  const existing = shikiPosterWaiters.get(id);
  if (existing) {
    return new Promise((resolve) => existing.push(resolve));
  }
  if (shikiPosterPending >= MAX_SHIKI_POSTER_PENDING) {
    return Promise.reject(new Error('poster queue is full'));
  }
  shikiPosterPending++;
  return new Promise((resolve) => {
    shikiPosterWaiters.set(id, [resolve]);
    if (shikiPosterWaiters.size >= SHIKI_POSTER_BATCH) flushShikimoriPosters();
    else if (!shikiPosterTimer) shikiPosterTimer = setTimeout(flushShikimoriPosters, SHIKI_POSTER_WAIT_MS);
  });
}
function flushShikimoriPosters() {
  clearTimeout(shikiPosterTimer);
  shikiPosterTimer = null;
  const batch = shikiPosterWaiters;
  shikiPosterWaiters = new Map();
  if (!batch.size) return;
  shikiPosterChain = shikiPosterChain
    .then(() => fetchShikimoriPosters([...batch.keys()]))
    .catch(() => new Map())
    .then((found) => {
      shikiPosterPending = Math.max(0, shikiPosterPending - batch.size);
      for (const [id, waiters] of batch) for (const resolve of waiters) resolve(found.get(id) || null);
    });
}
async function fetchShikimoriPosters(ids) {
  const found = new Map();
  // id приходят из маршрута /alapi/poster/(\d+), но в текст запроса подставляем
  // только цифры — на случай, если функцию когда-нибудь вызовут иначе.
  const safeIds = ids.filter((id) => /^\d{1,10}$/.test(id));
  if (!safeIds.length) return found;
  const body = JSON.stringify({
    query: `{ animes(ids: "${safeIds.join(',')}", limit: ${safeIds.length}) { id poster { mainUrl } } }`,
  });
  // Тот же лимит Shikimori, что и у прокси: очередь длинная — идём в запасной путь.
  if (!(await shikiTurn())) return found;
  const response = await fetchFollow(`${UPSTREAMS.shikimori}/api/graphql`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    maxBytes: 512 * 1024,
  });
  const shikiHost = new URL(UPSTREAMS.shikimori).hostname;
  for (const anime of JSON.parse(response.body.toString())?.data?.animes || []) {
    let url;
    try { url = new URL(anime?.poster?.mainUrl); } catch (_) { continue; }
    if (url.hostname === shikiHost && isShikimoriPosterPath(url.pathname)) {
      found.set(String(anime.id), '/alapi/shikimori' + url.pathname);
    }
  }
  return found;
}

let jikanChain = Promise.resolve();
const posterPending = new Map();
const MAX_POSTER_QUEUE = 64;
let fallbackQueued = 0;
function putPosterCache(id, value) {
  if (!posterCache.has(id) && posterCache.size >= 1000) {
    posterCache.delete(posterCache.keys().next().value);
  }
  posterCache.set(id, value);
}
function resolvePoster(id) {
  const hit = posterCache.get(id);
  if (hit && hit.exp > Date.now()) return Promise.resolve(hit.path);
  const pending = posterPending.get(id);
  if (pending) return pending;

  const job = shikimoriPoster(id).then((path) => {
    if (!path) return resolveFallbackPoster(id);
    putPosterCache(id, { path, exp: Date.now() + POSTER_TTL_MS });
    return path;
  });
  posterPending.set(id, job);
  job.then(() => posterPending.delete(id), () => posterPending.delete(id));
  return job;
}
// Запасной путь для тайтлов, которых нет и в GraphQL Shikimori: Jikan, затем AniList.
function resolveFallbackPoster(id) {
  if (fallbackQueued >= MAX_POSTER_QUEUE) return Promise.reject(new Error('poster queue is full'));
  fallbackQueued++;

  const job = jikanChain.then(async () => {
    const h2 = posterCache.get(id);
    if (h2 && h2.exp > Date.now()) return h2.path;
    let posterPath = null;
    try {
      const r = await fetchFollow(`${UPSTREAMS.jikan}/v4/anime/${id}`, { maxBytes: 512 * 1024 });
      const img = JSON.parse(r.body.toString())?.data?.images?.jpg?.large_image_url || null;
      if (img) posterPath = '/alapi/malcdn' + new URL(img).pathname;
    } catch (e) {}
    if (!posterPath) {
      const al = await anilistCover(id);
      if (al) posterPath = '/alapi/anilistcdn' + new URL(al).pathname;
    }
    putPosterCache(id, {
      path: posterPath,
      exp: Date.now() + (posterPath ? POSTER_TTL_MS : 10 * 60 * 1000),
    });
    await new Promise(r => setTimeout(r, 400));
    return posterPath;
  });
  jikanChain = job.catch(() => {});
  job.then(() => fallbackQueued--, () => fallbackQueued--);
  return job;
}
async function handlePoster(id, res) {
  try {
    const posterPath = await resolvePoster(id);
    if (!posterPath) { res.writeHead(404); return res.end('no poster'); }
    res.writeHead(302, { Location: posterPath });
    return res.end();
  } catch (e) {
    const overloaded = e.message === 'poster queue is full';
    if (!overloaded) console.error('poster error:', e.message);
    res.writeHead(overloaded ? 503 : 502, overloaded ? { 'Retry-After': '10' } : {});
    return res.end(overloaded ? 'poster queue is full' : 'poster error');
  }
}
function handleAppVersion(res) {
  try { return jsonRes(res, 200, JSON.parse(fs.readFileSync(dataPath('app-version.json'), 'utf8'))); }
  catch (e) { return jsonRes(res, 200, { versionCode: 0 }); }
}
function handleApkDownload(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return jsonRes(res, 405, { error: 'method' });
  let versionName = '';
  try {
    const versionData = JSON.parse(fs.readFileSync(dataPath('app-version.json'), 'utf8'));
    const rawName = versionData && typeof versionData.versionName === 'string' ? versionData.versionName.trim() : '';
    if (rawName && /^v?[0-9A-Za-z._-]{1,32}$/.test(rawName)) {
      versionName = rawName.startsWith('v') ? rawName : `v${rawName}`;
    }
  } catch (_) {}
  const downloadFilename = versionName ? `AniPulse-${versionName}.apk` : 'AniPulse-latest.apk';
  const versionedApkPath = dataPath(downloadFilename);
  const latestApkPath = dataPath('AniPulse-latest.apk');
  const apkPath = fs.existsSync(versionedApkPath) ? versionedApkPath : latestApkPath;

  fs.stat(apkPath, (error, stat) => {
    if (error || !stat.isFile()) { res.writeHead(404); return res.end(req.method === 'HEAD' ? undefined : 'no apk'); }
    const headers = {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${downloadFilename}"`,
      'Content-Length': stat.size,
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      return res.end();
    }
    if (req.headers['x-anipulse-monitor'] !== '1') {
      try { analyticsStore.recordDownload(dataPath('analytics.json')); } catch (analyticsError) {
        console.error('analytics download write failed:', analyticsError.code || analyticsError.message);
      }
    }
    res.writeHead(200, headers);
    const stream = fs.createReadStream(apkPath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}


// /alapi/anilibria-updates -> объединённая лента свежих серий (AniLibria + все онгоинги из календаря Shikimori)
let updatesCache = { exp: 0, body: null };
let updatesInflight = null;
async function handleAnilibriaUpdates(res) {
  try {
    if (updatesCache.body && updatesCache.exp > Date.now()) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Cache': 'HIT' });
      return res.end(updatesCache.body);
    }
    if (!updatesInflight) {
      updatesInflight = (async () => {
        const calTarget = UPSTREAMS.shikimori + '/api/calendar?censored=false';
        const cachedCal = jsonCache.get(calTarget) || jsonCache.getStale(calTarget);
        const [alRes, calRes] = await Promise.allSettled([
          fetchFollow(UPSTREAMS.anilibria + '/api/v1/anime/releases/latest?limit=30', { deadlineAt: Date.now() + 7000 }),
          cachedCal && cachedCal.exp > Date.now()
            ? Promise.resolve({ status: 200, body: cachedCal.body })
            : fetchJsonUpstream(calTarget, { maxBytes: 1024 * 1024, deadlineAt: Date.now() + 5000 }, 0),
        ]);
        const alList = alRes.status === 'fulfilled'
          ? (() => { try { return JSON.parse(alRes.value.body.toString()); } catch (_) { return []; } })()
          : [];
        let calBody = null;
        if (calRes.status === 'fulfilled' && calRes.value.status >= 200 && calRes.value.status < 300) {
          calBody = calRes.value.body;
        } else if (cachedCal && cachedCal.body) {
          calBody = cachedCal.body;
        }
        const calList = calBody
          ? (() => { try { return JSON.parse(calBody.toString()); } catch (_) { return []; } })()
          : [];
        if ((!Array.isArray(alList) || !alList.length) && (!Array.isArray(calList) || !calList.length)) {
          throw new Error('both anilibria and shikimori calendar failed');
        }
        const out = mergeRecentUpdates(alList, calList, {
          nowMs: Date.now(),
          windowHours: 72,
          limit: 60,
          releaseToShikimori: anilibriaCatalogIndex.byReleaseId,
          blockedIds: BLOCKED_ANIME_IDS,
        });
        const body = JSON.stringify(out);
        updatesCache = { exp: Date.now() + 10 * 60 * 1000, body };
        return body;
      })();
      updatesInflight.then(() => { updatesInflight = null; }, () => { updatesInflight = null; });
    }
    const body = await updatesInflight;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
  } catch (e) {
    console.error('anilibria-updates error:', e.message);
    if (updatesCache.body) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Cache': 'STALE' });
      return res.end(updatesCache.body);
    }
    res.writeHead(502); res.end('anilibria-updates error');
  }
}

// /alapi/anilibria-find?shikimoriId=X&names=a|b|c -> кэшированный релиз AniLibria 1080p с точным ID-матчингом.
const anilibriaFindCache = new ByteLruCache({ maxBytes: 8 * 1024 * 1024, maxEntries: 600 });
const anilibriaFindInflight = new Map();

// Лёгкий фоновый индекс каталога AniLiberty: shikimoriId / malId <-> releaseId (~1900 релизов, <250 КБ RAM).
// Убирает промахи текстового поиска, когда названия в Shikimori и AniLiberty различаются.
const ANILIBRIA_INDEX_TTL_MS = 6 * 60 * 60 * 1000;
const anilibriaCatalogIndex = {
  byId: new Map(),        // shikimoriId или malId -> releaseId
  byReleaseId: new Map(), // releaseId -> shikimoriId или malId
  updatedAt: 0,
  refreshPromise: null,
};

function scheduleAnilibriaIndexRefresh() {
  if (anilibriaCatalogIndex.refreshPromise) return anilibriaCatalogIndex.refreshPromise;
  if (anilibriaCatalogIndex.updatedAt && Date.now() - anilibriaCatalogIndex.updatedAt < ANILIBRIA_INDEX_TTL_MS) {
    return Promise.resolve();
  }
  const job = (async () => {
    const nextMap = new Map();
    const nextReverse = new Map();
    const maxPages = 80;
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages && page <= maxPages) {
      const r = await fetchJsonUpstream(
        `${UPSTREAMS.anilibria}/api/v1/anime/catalog/releases?limit=50&page=${page}&include=id,shikimori,mal`,
        { maxBytes: 512 * 1024 },
        1,
      );
      if (r.status < 200 || r.status >= 300) throw new Error(`anilibria catalog HTTP ${r.status}`);
      const payload = JSON.parse(r.body.toString());
      const items = Array.isArray(payload?.data) ? payload.data : [];
      for (const item of items) {
        const relId = Number(item?.id || 0);
        if (!relId) continue;
        const shikiId = Number(item?.shikimori?.id || 0);
        const malId = Number(item?.mal?.id || 0);
        if (shikiId > 0 && !nextMap.has(shikiId)) nextMap.set(shikiId, relId);
        if (malId > 0 && !nextMap.has(malId)) nextMap.set(malId, relId);
        const canonicalId = shikiId > 0 ? shikiId : malId;
        if (canonicalId > 0 && !nextReverse.has(relId)) nextReverse.set(relId, canonicalId);
      }
      const pagTotal = Number(payload?.meta?.pagination?.total_pages || 1);
      if (Number.isFinite(pagTotal) && pagTotal > 0) totalPages = pagTotal;
      page += 1;
      if (page <= totalPages) await new Promise((resolve) => setTimeout(resolve, 120));
    }
    if (nextMap.size > 0) {
      anilibriaCatalogIndex.byId = nextMap;
      anilibriaCatalogIndex.byReleaseId = nextReverse;
      anilibriaCatalogIndex.updatedAt = Date.now();
    }
  })()
    .catch((err) => {
      console.error('anilibria index refresh failed:', err && err.message ? err.message : err);
    })
    .finally(() => {
      anilibriaCatalogIndex.refreshPromise = null;
    });
  anilibriaCatalogIndex.refreshPromise = job;
  return job;
}

if (require.main === module) {
  setTimeout(() => { scheduleAnilibriaIndexRefresh(); }, 5000).unref();
  setInterval(() => { scheduleAnilibriaIndexRefresh(); }, ANILIBRIA_INDEX_TTL_MS).unref();
}

async function fetchAnilibriaReleaseSummary(releaseId) {
  const fullResp = await fetchJsonUpstream(
    `${UPSTREAMS.anilibria}/api/v1/anime/releases/${releaseId}`,
    { maxBytes: 2 * 1024 * 1024 },
  );
  if (fullResp.status < 200 || fullResp.status >= 300) return null;
  const summary = summarizeAnilibriaRelease(JSON.parse(fullResp.body.toString()));
  return summary && summary.found ? summary : null;
}

async function resolveAnilibriaReleaseById(shikimoriId, rawNames) {
  const idNum = Number(shikimoriId);
  let hadUpstreamError = false;

  // Приоритет 1: мгновенное точное сопоставление по фоновому ID-индексу каталога AniLiberty.
  if (idNum > 0) {
    if (!anilibriaCatalogIndex.updatedAt || Date.now() - anilibriaCatalogIndex.updatedAt >= ANILIBRIA_INDEX_TTL_MS) {
      scheduleAnilibriaIndexRefresh();
    }
    const indexedReleaseId = anilibriaCatalogIndex.byId.get(idNum);
    if (indexedReleaseId) {
      try {
        const summary = await fetchAnilibriaReleaseSummary(indexedReleaseId);
        if (summary) return { result: summary, hadUpstreamError: false };
      } catch (_) {
        hadUpstreamError = true;
      }
    }
  }

  let names = String(rawNames || '')
    .split('|')
    .map(s => s.trim())
    .filter(Boolean);
  if (!names.length && idNum > 0) {
    try {
      if (await shikiTurn()) {
        const shiki = await fetchJsonUpstream(`${UPSTREAMS.shikimori}/api/animes/${idNum}`, { maxBytes: 512 * 1024 });
        if (shiki.status >= 200 && shiki.status < 300) {
          const meta = JSON.parse(shiki.body.toString());
          names = [meta.russian, meta.name, ...(Array.isArray(meta.english) ? meta.english : [])]
            .map(s => String(s || '').trim())
            .filter(Boolean);
        } else {
          hadUpstreamError = true;
        }
      } else {
        hadUpstreamError = true;
      }
    } catch (_) {
      hadUpstreamError = true;
    }
  }
  const uniqueNames = buildAnilibriaSearchQueries(names, 6);
  for (const name of uniqueNames) {
    try {
      const r = await fetchJsonUpstream(
        `${UPSTREAMS.anilibria}/api/v1/app/search/releases?query=${encodeURIComponent(name)}`,
        { maxBytes: 512 * 1024 },
      );
      if (r.status < 200 || r.status >= 300) {
        hadUpstreamError = true;
        continue;
      }
      const list = JSON.parse(r.body.toString());
      const match = pickAnilibriaRelease(list, idNum, uniqueNames);
      if (match && match.id) {
        const summary = await fetchAnilibriaReleaseSummary(match.id);
        if (summary) {
          if (idNum > 0) anilibriaCatalogIndex.byId.set(idNum, match.id);
          return { result: summary, hadUpstreamError: false };
        }
      }
    } catch (_) {
      hadUpstreamError = true;
    }
  }
  return {
    result: { found: false, id: 0, alias: '', episodesCount: 0, has1080: false, episodes: [] },
    hadUpstreamError,
  };
}

async function handleAnilibriaFind(req, res) {
  try {
    const parsed = new URL('http://x' + req.url);
    const idStr = String(parsed.searchParams.get('shikimoriId') || '').trim();
    if (!/^\d{1,8}$/.test(idStr)) return jsonRes(res, 400, { error: 'shikimoriId required' });
    const idNum = Number(idStr);
    if (BLOCKED_ANIME_IDS.has(idNum)) return jsonRes(res, 404, { error: 'not found' });
    const rawNames = String(parsed.searchParams.get('names') || '').slice(0, 400);
    const cacheKey = `alfind:${idNum}`;
    const hit = anilibriaFindCache.get(cacheKey);
    if (hit && hit.exp > Date.now()) {
      const outBody = isTrustedEdgeProxy(req) ? rewriteAnilibriaForEdge(hit.body) : hit.body;
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Cache': 'HIT' });
      return res.end(outBody);
    }
    let pending = anilibriaFindInflight.get(cacheKey);
    if (!pending) {
      pending = resolveAnilibriaReleaseById(idNum, rawNames).then(({ result, hadUpstreamError }) => {
        const buf = Buffer.from(JSON.stringify(result));
        const ttl = result.found
          ? 15 * 60 * 1000
          : hadUpstreamError
            ? 60 * 1000
            : 10 * 60 * 1000;
        anilibriaFindCache.set(cacheKey, { body: buf, exp: Date.now() + ttl });
        return buf;
      });
      anilibriaFindInflight.set(cacheKey, pending);
      pending.then(() => anilibriaFindInflight.delete(cacheKey), () => anilibriaFindInflight.delete(cacheKey));
    }
    const body = await pending;
    const outBody = isTrustedEdgeProxy(req) ? rewriteAnilibriaForEdge(body) : body;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(outBody);
  } catch (e) {
    console.error('anilibria-find error:', e.message);
    res.writeHead(502); res.end('anilibria-find error');
  }
}


// ===== Аккаунты AniPulse (регистрация ник/почта/пароль, токены HMAC) =====
const crypto = require('crypto');
const USERS_FILE = dataPath('users.json');
const SECRET_FILE = dataPath('auth-secret');
if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const AUTH_SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();
const REVOKED_TOKENS_FILE = dataPath('revoked-tokens.json');
const MAX_REVOKED_TOKENS = 50_000;

function safeDecodeURIComponent(value) {
  try { return decodeURIComponent(String(value || '')); } catch (_) { return ''; }
}
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function isHttpsRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(req.socket && req.socket.encrypted) || proto === 'https';
}
const MIRROR_ORIGINS = new Set([
  'https://anipulsetv.duckdns.org:8443',
  ...String(process.env.ANIPULSE_MIRROR_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
]);
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (/^https:\/\/(www\.)?anipulsetv\.ru$/.test(origin)) return true;
  if (MIRROR_ORIGINS.has(origin)) return true;
  if (process.env.ANIPULSE_DEV_CORS === '1' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return true;
  return false;
}
function appendSetCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', [value]);
  else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, value]);
  else res.setHeader('Set-Cookie', [String(prev), value]);
}
function parseCookies(req) {
  const out = Object.create(null);
  const header = String(req.headers['cookie'] || '');
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    out[name] = safeDecodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}
function sessionCookieName(req) {
  return isHttpsRequest(req) ? '__Host-anipulse_session' : 'anipulse_session';
}
function oauthBindCookieName(req) {
  return isHttpsRequest(req) ? '__Host-oauth_bind' : 'oauth_bind';
}
function extractAuthToken(req) {
  const authHeader = String(req.headers['authorization'] || '').trim();
  const bearer = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (bearer) return { token: bearer[1], viaCookie: false };
  const cookies = parseCookies(req);
  const cookieToken = cookies['__Host-anipulse_session'] || cookies['anipulse_session'] || '';
  if (cookieToken) return { token: cookieToken, viaCookie: true };
  return { token: '', viaCookie: false };
}
function isWebAuthClient(req) {
  if (String(req.headers['x-anipulse-client'] || '').toLowerCase() === 'web') return true;
  return isAllowedOrigin(String(req.headers['origin'] || ''));
}
function setSessionCookie(req, res, token) {
  if (!isWebAuthClient(req)) return;
  const securePart = isHttpsRequest(req) ? '; Secure' : '';
  appendSetCookie(res, `${sessionCookieName(req)}=${token}; HttpOnly${securePart}; SameSite=Lax; Path=/; Max-Age=15552000`);
  res.setHeader('X-Session-Cookie', '1');
}
function clearSessionCookie(req, res) {
  const securePart = isHttpsRequest(req) ? '; Secure' : '';
  appendSetCookie(res, `${sessionCookieName(req)}=; HttpOnly${securePart}; SameSite=Lax; Path=/; Max-Age=0`);
}

// Rate limiting: изолированные карты по классам риска (переполнение proxy/analytics не вытеснит auth-блокировки)
const authIpHits = new Map();
const oauthIpHits = new Map();
const proxyIpHits = new Map();
const analyticsIpHits = new Map();
const loginFailHits = new Map();
const forgotEmailHits = new Map();
const resetFailHits = new Map();
const userActionHits = new Map();
const RATE_LIMIT_MAX_KEYS = 5000;
const RATE_LIMIT_MAX_WINDOW_MS = 24 * 60 * 60 * 1000; // самое длинное окно из используемых (жалобы: 10/сутки)
function evictRateLimit(map, now) {
  for (const [key, hits] of map) {
    if (!hits.length || now - hits[hits.length - 1] >= RATE_LIMIT_MAX_WINDOW_MS) map.delete(key);
  }
  if (map.size <= RATE_LIMIT_MAX_KEYS) return;
  const byRisk = [...map.entries()].sort((a, b) =>
    a[1].length - b[1].length || a[1][a[1].length - 1] - b[1][b[1].length - 1]);
  for (const [key] of byRisk.slice(0, map.size - RATE_LIMIT_MAX_KEYS)) map.delete(key);
}
function tooMany(map, key, limit, windowMs) {
  const now = Date.now();
  const arr = (map.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= limit) { map.set(key, arr); return true; }
  arr.push(now); map.set(key, arr);
  if (map.size > RATE_LIMIT_MAX_KEYS) evictRateLimit(map, now);
  return false;
}
const LOGIN_FAIL_LIMIT = 10;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const RESET_FAIL_LIMIT = 5;
const RESET_FAIL_WINDOW_MS = 60 * 60 * 1000;
/** Сколько отметок по ключу за окно — без добавления новой. */
function recentHits(map, key, windowMs) {
  const now = Date.now();
  return (map.get(key) || []).filter(t => now - t < windowMs).length;
}
const EDGE_PROXY_SECRET = process.env.ANIPULSE_EDGE_SECRET || (() => {
  try { return fs.readFileSync(dataPath('edge-proxy-secret'), 'utf8').trim(); } catch (_) { return ''; }
})();
const EDGE_RELAY_ORIGIN = (process.env.ANIPULSE_EDGE_RELAY_ORIGIN || 'https://anipulsetv.duckdns.org:8443').replace(/\/+$/, '');
function isTrustedEdgeProxy(req) {
  if (!EDGE_PROXY_SECRET) return false;
  const provided = String(req.headers['x-anipulse-edge-secret'] || '').trim();
  if (!provided || provided.length !== EDGE_PROXY_SECRET.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(EDGE_PROXY_SECRET, 'utf8'));
  } catch (_) {
    return false;
  }
}
const netModule = require('net');
function normalizeRateLimitIp(rawIp) {
  const ip = String(rawIp || '').trim();
  if (!ip) return 'unknown';
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (netModule.isIPv4(mapped)) return mapped;
  }
  // Для IPv6 нормализуем ключ rate-limit до подсети /64 (первые 4 хекстета),
  // чтобы один клиент не обходил лимит перебором адресов внутри своей /64.
  if (netModule.isIPv6(ip)) {
    const clean = ip.toLowerCase().split('%', 1)[0];
    const halves = clean.split('::');
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const full = halves.length === 2
      ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
      : left;
    return full.slice(0, 4).map((g) => (g || '0').padStart(4, '0')).join(':') + '::/64';
  }
  return ip;
}
function rawClientIp(req) {
  if (isTrustedEdgeProxy(req)) {
    const edgeIp = String(req.headers['x-anipulse-client-ip'] || '').split(',')[0].trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(edgeIp)) return edgeIp;
  }
  const xff = (req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return xff[xff.length - 1] || req.socket.remoteAddress || 'unknown';
}
function clientIp(req) {
  return normalizeRateLimitIp(rawClientIp(req));
}
let _usersLock = Promise.resolve();
function withUsersLock(fn) {
  const next = _usersLock.then(fn, fn);
  _usersLock = next.then(() => {}, () => {});
  return next;
}
const RESERVED_NICKS = new Set([
  'anipulse', 'admin', 'administrator', 'moderator', 'system', 'support',
  'удалённый аккаунт', 'удаленный аккаунт', 'скрыто', '__proto__', 'constructor', 'prototype',
]);
function isValidNick(raw) {
  if (typeof raw !== 'string') return false;
  if (raw.length < 3 || raw.length > 24) return false;
  if (!/^[A-Za-zА-Яа-яЁё0-9][A-Za-zА-Яа-яЁё0-9 _.-]{1,22}[A-Za-zА-Яа-яЁё0-9]$/u.test(raw)) return false;
  if (/\s{2,}/.test(raw)) return false;
  if (RESERVED_NICKS.has(raw.toLowerCase())) return false;
  return true;
}
let _usersCache = null; // { key, db, byId, byNick }
function invalidateUsersCache() { _usersCache = null; }
function loadUsersReadOnly() {
  let stat;
  try { stat = fs.statSync(USERS_FILE); } catch (e) {
    if (e && e.code === 'ENOENT') return { seq: 0, users: [], _byId: new Map(), _byNick: new Map() };
    throw e;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (_usersCache && _usersCache.key === key) return _usersCache.entry;
  let raw;
  try { raw = fs.readFileSync(USERS_FILE, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { seq: 0, users: [], _byId: new Map(), _byNick: new Map() };
    throw e;
  }
  let db;
  try { db = JSON.parse(raw); } catch (e) { throw new Error(`corrupt users store: ${e.message}`); }
  const byId = new Map();
  const byNick = new Map();
  for (const u of (db.users || [])) {
    if (u && u.id != null) byId.set(u.id, u);
    if (u && u.nick) byNick.set(u.nick.toLowerCase(), u);
  }
  const entry = { seq: db.seq || 0, users: db.users || [], _byId: byId, _byNick: byNick };
  _usersCache = { key, db, entry };
  return entry;
}
function loadUsers() {
  let stat;
  try { stat = fs.statSync(USERS_FILE); } catch (e) {
    if (e && e.code === 'ENOENT') return { seq: 0, users: [] };
    throw e;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (_usersCache && _usersCache.key === key) return structuredClone(_usersCache.db);
  loadUsersReadOnly();
  return _usersCache ? structuredClone(_usersCache.db) : { seq: 0, users: [] };
}
function saveUsers(db) {
  fs.writeFileSync(USERS_FILE + '.tmp', JSON.stringify(db, null, 1), { mode: 0o600 });
  fs.renameSync(USERS_FILE + '.tmp', USERS_FILE);
  invalidateUsersCache(); // не полагаемся на разрешение mtime: сбрасываем явно
}
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
// Ограничиваем параллельность scrypt (2 из 4 потоков libuv), чтобы dns.lookup
// в createSafeLookup никогда не голодал при всплеске логинов/регистраций.
const SCRYPT_MAX_CONCURRENT = 2;
const SCRYPT_MAX_QUEUE = 24;
let scryptActive = 0;
const scryptQueue = [];
function runScryptSlot(task) {
  return new Promise((resolve, reject) => {
    const exec = () => {
      scryptActive++;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          scryptActive--;
          const next = scryptQueue.shift();
          if (next) next();
        });
    };
    if (scryptActive < SCRYPT_MAX_CONCURRENT) {
      exec();
    } else if (scryptQueue.length >= SCRYPT_MAX_QUEUE) {
      const err = new Error('scrypt busy');
      err.code = 'SCRYPT_BUSY';
      reject(err);
    } else {
      scryptQueue.push(exec);
    }
  });
}
function scryptAsync(pw, salt, N = 16384, r = 8, p = 1) {
  return runScryptSlot(() => new Promise((resolve, reject) => {
    crypto.scrypt(String(pw), salt, SCRYPT_KEYLEN, { N, r, p, maxmem: SCRYPT_MAXMEM }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  }));
}
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(pw, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt2$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}
async function checkPassword(pw, stored) {
  if (typeof stored !== 'string' || !stored) return false;
  if (stored.startsWith('scrypt2$')) {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    const salt = parts[4], hex = parts[5];
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) ||
        N < 16384 || N > 131072 || !salt || !/^[0-9a-f]{64}$/i.test(hex)) {
      return false;
    }
    try {
      const derived = await scryptAsync(pw, salt, N, r, p);
      const expected = Buffer.from(hex, 'hex');
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
    } catch (_) {
      return false;
    }
  }
  // Поддержка legacy-хешей формата <salt>:<hex> с прозрачным обновлением при входе
  if (!stored.includes(':')) return false;
  const idx = stored.indexOf(':');
  const salt = stored.slice(0, idx);
  const hex = stored.slice(idx + 1);
  if (!salt || !/^[0-9a-f]{64}$/i.test(hex)) return false;
  try {
    const derived = await scryptAsync(pw, salt, 16384, 8, 1);
    const expected = Buffer.from(hex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch (_) {
    return false;
  }
}
const DUMMY_SCRYPT_HASH = `scrypt2$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$dummy-timing-salt$${crypto.scryptSync('dummy-password', 'dummy-timing-salt', SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM }).toString('hex')}`;
function sameCode(given, expected) {
  if (typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(String(given || '')), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

let _revokedCache = null; // { key, db }
function loadRevokedTokens() {
  let stat;
  try { stat = fs.statSync(REVOKED_TOKENS_FILE); } catch (_) { return { tokens: {} }; }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (_revokedCache && _revokedCache.key === key) return _revokedCache.db;
  let raw;
  try { raw = fs.readFileSync(REVOKED_TOKENS_FILE, 'utf8'); } catch (_) { return { tokens: {} }; }
  let db;
  try { db = JSON.parse(raw); } catch (e) { throw new Error(`corrupt revoked tokens store: ${e.message}`); }
  if (!db || typeof db !== 'object' || !db.tokens || typeof db.tokens !== 'object') db = { tokens: {} };
  _revokedCache = { key, db };
  return db;
}
function tokenDigest(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function isTokenRevoked(token) {
  const db = loadRevokedTokens();
  const exp = db.tokens[tokenDigest(token)];
  return typeof exp === 'number' && exp >= Date.now();
}
function revokeToken(token) {
  if (!token || typeof token !== 'string') return;
  const parts = token.split('.');
  if (parts.length !== 3) return;
  const exp = Number(parts[1]);
  const now = Date.now();
  if (!Number.isFinite(exp) || exp < now) return;
  const digest = tokenDigest(token);
  const current = loadRevokedTokens();
  if (typeof current.tokens[digest] === 'number' && current.tokens[digest] >= exp) return;
  const tokens = { ...current.tokens };
  for (const [k, v] of Object.entries(tokens)) {
    if (typeof v !== 'number' || v < now) delete tokens[k];
  }
  tokens[digest] = exp;
  const entries = Object.entries(tokens);
  if (entries.length > MAX_REVOKED_TOKENS) {
    entries.sort((a, b) => a[1] - b[1]);
    for (let i = 0; i < entries.length - MAX_REVOKED_TOKENS; i++) {
      delete tokens[entries[i][0]];
    }
  }
  const next = { tokens };
  fs.writeFileSync(REVOKED_TOKENS_FILE + '.tmp', JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(REVOKED_TOKENS_FILE + '.tmp', REVOKED_TOKENS_FILE);
  _revokedCache = null;
}

function makeToken(userId) {
  const u = loadUsersReadOnly()._byId.get(userId);
  const tv = (u && u.tv) || 0;
  const exp = Date.now() + 180 * 24 * 3600 * 1000;
  const payload = userId + '.' + exp;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload + '.' + tv).digest('hex');
  return payload + '.' + sig;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < Date.now()) return null;
  if (isTokenRevoked(token)) return null;
  const userId = Number(parts[0]);
  const u = loadUsersReadOnly()._byId.get(userId);
  if (!u) return null;
  const tv = u.tv || 0;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(parts[0] + '.' + parts[1] + '.' + tv).digest('hex');
  const a = Buffer.from(sig), b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return userId;
}
const MAX_BODY = 64 * 1024; // защита от гигантских тел
const SYNC_MAX_BODY = 2 * 1024 * 1024; // до 5000 серий + 2000 закладок в /alapi/sync
function readRawBody(req, maxBytes = MAX_BODY) {
  return new Promise((resolve) => {
    const ch = [];
    let size = 0;
    let settled = false;
    const done = (val) => {
      if (!settled) {
        settled = true;
        ch.length = 0;
        resolve(val);
      }
    };
    req.on('data', d => {
      if (settled) return;
      size += d.length;
      if (size > maxBytes) {
        req._bodyTooLarge = true;
        ch.length = 0;
        req.pause();
        done(null);
        return;
      }
      ch.push(d);
    });
    req.on('aborted', () => done(null));
    req.on('error', () => done(null));
    req.on('close', () => { if (!req.complete) done(null); });
    req.on('end', () => {
      if (settled) return;
      done(Buffer.concat(ch).toString('utf8'));
    });
  });
}
function readBody(req, maxBytes = MAX_BODY) {
  return readRawBody(req, maxBytes).then((raw) => {
    if (raw == null) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  });
}
function jsonRes(res, code, obj) {
  const headers = { 'Content-Type': 'application/json' };
  const req = res && res.req;
  if (req && req._bodyTooLarge) {
    headers['Connection'] = 'close';
    res.once('finish', () => { try { req.socket && req.socket.destroy(); } catch (_) {} });
  }
  res.writeHead(code, headers);
  res.end(JSON.stringify(obj));
}
function authUserEarly(req) {
  const { token } = extractAuthToken(req);
  const userId = verifyToken(token);
  if (!userId) return null;
  return loadUsersReadOnly()._byId.get(userId) || null;
}
const SMTP_FILE = dataPath('smtp.json');
let _mailer = null;
function sendMail(to, subject, text, html) {
  try {
    if (!_mailer) {
      const cfg = JSON.parse(fs.readFileSync(SMTP_FILE, 'utf8'));
      _mailer = require('nodemailer').createTransport({ host: 'smtp.yandex.ru', port: 465, secure: true, auth: { user: cfg.user, pass: cfg.pass } });
      _mailer._from = cfg.user;
    }
    _mailer.sendMail({
      from: 'AniPulse <' + _mailer._from + '>',
      to,
      subject,
      text,
      html,
      headers: {
        'X-Entity-Ref-ID': crypto.randomUUID(),
        'Auto-Submitted': 'auto-generated',
        'X-Auto-Response-Suppress': 'All',
      },
    }, (error) => {
      if (error) console.error('SMTP delivery failed:', error.responseCode || error.code || 'unknown');
    });
  } catch (e) {}
}
const BUGREPORT_FILE = dataPath('bugreport.json');
const BUG_REPORTS_LOG = dataPath('bug-reports.jsonl');
function bugReportConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(BUGREPORT_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        emailEnabled: raw.emailEnabled !== false,
        to: raw.to || null,
      };
    }
  } catch (e) {}
  return { emailEnabled: true, to: null };
}
function bugReportTo() {
  const cfg = bugReportConfig();
  if (!cfg.emailEnabled) return null;
  if (cfg.to) return cfg.to;
  try { return JSON.parse(fs.readFileSync(SMTP_FILE, 'utf8')).user; } catch (e) { return null; }
}

const ANALYTICS_FILE = dataPath('analytics.json');

async function handleAnalyticsHeartbeat(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(analyticsIpHits, 'analytics:' + clientIp(req), 180, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
  const body = await readBody(req, 4096) || {};
  const payload = {
    ...body,
    source: body.source || req.headers['x-anipulse-source'] || '',
    deviceType: body.deviceType || req.headers['x-anipulse-device'] || '',
  };
  const user = authUserEarly(req);
  const result = analyticsStore.recordHeartbeat(ANALYTICS_FILE, payload, user && user.id);
  if (!result) return jsonRes(res, 400, { error: 'invalid install id' });
  return jsonRes(res, 200, result);
}

function analyticsEmailText(value) {
  const line = (title, period) =>
    `${title}: ${period.active} активных (${period.android} приложение, ${period.web} сайт), ` +
    `${period.firstOpens} первых запусков, ${period.downloads} скачиваний, ` +
    `${period.averageSessionMinutes} мин. на пользователя`;
  return [
    'Еженедельная статистика AniPulse', '',
    `Онлайн сейчас: ${value.online} (приложение ${value.onlineAndroid}, сайт ${value.onlineWeb})`,
    line('Сегодня', value.today),
    line('За 7 дней', value.last7Days),
    line('За 30 дней', value.last30Days), '',
    `Всего зафиксировано установок: ${value.totalInstalls}`,
    `Всего скачиваний APK с сайта: ${value.totalDownloads}`, '',
    'Статистика RuStore учитывается отдельно в кабинете RuStore.',
  ].join('\n');
}

function maybeSendWeeklyAnalytics() {
  const now = new Date();
  if (now.getUTCDay() !== 1 || now.getUTCHours() < 6) return;
  let recipient;
  try {
    const smtp = JSON.parse(fs.readFileSync(SMTP_FILE, 'utf8'));
    recipient = smtp.analyticsTo || smtp.user;
  } catch (_) { return; }
  if (!recipient) return;
  try {
    if (!analyticsStore.claimWeeklyReport(ANALYTICS_FILE, now.getTime())) return;
    sendMail(recipient, 'Еженедельная статистика AniPulse', analyticsEmailText(analyticsStore.summary(ANALYTICS_FILE, now.getTime())));
  } catch (error) {
    console.error('weekly analytics failed:', error.code || error.message);
  }
}

setTimeout(maybeSendWeeklyAnalytics, 30_000).unref();
setInterval(maybeSendWeeklyAnalytics, 60 * 60 * 1000).unref();

async function handleBugReport(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(analyticsIpHits, 'bug:' + clientIp(req), 3, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'Слишком много репортов, попробуйте позже' });
  const to = bugReportTo();
  const b = await readBody(req);
  const text = sanitizeText(b && b.text, 2000);
  if (!text) return jsonRes(res, 400, { error: 'Опишите проблему' });
  const contact = sanitizeText(b && b.contact, 120);
  const device = sanitizeText(b && b.device, 80);
  const osVersion = sanitizeText(b && b.osVersion, 40);
  const appVersion = sanitizeText(b && b.appVersion, 40);
  const user = authUserEarly(req);
  const isPlusReporter = !!(user && supporterPublicInfo(user).plusActive);
  const record = bugReportStore.buildBugReportRecord({
    text,
    contact,
    device,
    osVersion,
    appVersion,
    userId: user ? user.id : null,
  });
  if (isPlusReporter) record.isPlus = true;
  let saved = false;
  try {
    bugReportStore.recordBugReport(BUG_REPORTS_LOG, record);
    saved = true;
  } catch (error) {
    console.error('bug report persist failed:', error.code || error.message);
  }
  if (!to && !saved) return jsonRes(res, 503, { error: 'Отправка отчётов временно недоступна' });
  if (to) {
    const lines = [
      user ? `Аккаунт ID: ${user.id}${isPlusReporter ? ' [Хранитель]' : ''}` : 'Аккаунт: гость',
      record.appVersion ? 'Версия: ' + record.appVersion : null,
      contact ? 'Контакт для ответа: ' + contact : null,
      device ? 'Устройство: ' + device : null,
      osVersion ? 'Android: ' + osVersion : null,
      '',
      text,
    ].filter(Boolean);
    const prefix = isPlusReporter ? '[Хранитель] ' : '';
    sendMail(to, prefix + (record.kind === 'crash' ? 'Краш-репорт AniPulse' : 'Баг-репорт AniPulse'), lines.join('\n'));
  }
  if (isPlusReporter && record.kind !== 'crash') {
    notifyAdminTelegram(`[Хранитель] Репорт от ${user.nick || `id ${user.id}`}:\n${text.slice(0, 600)}`);
  }
  return jsonRes(res, 200, { ok: true, id: record.id });
}
function newVerifyCode(u) {
  u.verifyCode = String(crypto.randomInt(100000, 1000000));
  u.verifyExp = Date.now() + 15 * 60 * 1000;
  const code = u.verifyCode;
  sendMail(
    u.email,
    'Код подтверждения AniPulse',
    'Ваш код подтверждения AniPulse: ' + code + '\n\nКод действует 15 минут.',
    '<!doctype html><html><body style="margin:0;background:#f5f5f7;font-family:Arial,sans-serif;color:#18181b">' +
      '<div style="max-width:520px;margin:32px auto;padding:28px;background:#fff;border-radius:16px">' +
      '<h1 style="margin:0 0 16px;font-size:24px">Подтверждение почты</h1>' +
      '<p style="margin:0 0 20px;line-height:1.5">Введите этот код в приложении AniPulse:</p>' +
      '<div style="font-size:34px;font-weight:700;letter-spacing:8px;text-align:center;padding:18px;' +
        'background:#f1f1f5;border-radius:12px">' + code + '</div>' +
      '<p style="margin:20px 0 0;color:#71717a;font-size:14px;line-height:1.5">' +
        'Код действует 15 минут. Если вы не запрашивали его, просто проигнорируйте письмо.</p>' +
      '</div></body></html>',
  );
}

async function handleAuth(req, res, path) {
  if (path === 'exchange' && req.method === 'POST') {
    if (tooMany(authIpHits, 'oauth-exchange:' + clientIp(req), 10, 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
    const b = await readBody(req);
    const grant = b && consumeOAuthCode(String(b.code || ''), 'login');
    if (!grant) {
      clearOAuthBindCookie(req, res);
      return jsonRes(res, 400, { error: 'Код использован или устарел' });
    }
    if (grant.bindHash) {
      const bindOk = verifyOAuthBindCookie(req, grant.bindHash);
      clearOAuthBindCookie(req, res);
      if (!bindOk) {
        return jsonRes(res, 400, { error: 'Сессия авторизации не подтверждена. Попробуйте войти заново.' });
      }
    }
    const user = loadUsersReadOnly()._byId.get(grant.userId);
    if (!user) return jsonRes(res, 400, { error: 'Код использован или устарел' });
    const token = makeToken(user.id);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { token, nick: user.nick, email: user.email });
  }
  if (path === 'link-code' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'auth' });
    if (user.emailVerified === false) {
      return jsonRes(res, 403, { error: 'Подтвердите почту перед привязкой соцсети' });
    }
    if (tooMany(userActionHits, 'oauth-link:' + user.id, 5, 10 * 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
    return jsonRes(res, 200, { code: createOAuthCode('link', { userId: user.id }, 5 * 60 * 1000) });
  }
  if (path === 'bind-email-request' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    if (!String(user.email || '').endsWith('@social.anipulse')) {
      return jsonRes(res, 400, { error: 'Почта уже привязана к аккаунту' });
    }
    const b = await readBody(req);
    const email = String((b && b.email) || '').trim().toLowerCase();
    if (!email || email.length > 120 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.endsWith('@social.anipulse')) {
      return jsonRes(res, 400, { error: 'Некорректная почта' });
    }
    if (
      tooMany(userActionHits, 'be-min:' + user.id, 1, 60 * 1000) ||
      tooMany(userActionHits, 'be-hr:' + user.id, 3, 60 * 60 * 1000) ||
      tooMany(userActionHits, 'be-day:' + user.id, 5, 24 * 60 * 60 * 1000) ||
      tooMany(forgotEmailHits, 'be-mail:' + email, 3, 60 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много запросов кода — попробуйте позже' });
    }
    const reqOut = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'Не авторизован' } };
      if (!String(u.email || '').endsWith('@social.anipulse')) {
        return { status: 400, body: { error: 'Почта уже привязана к аккаунту' } };
      }
      if (db.users.some(x => x.id !== u.id && String(x.email || '').trim().toLowerCase() === email)) {
        return { status: 409, body: { error: 'Почта уже зарегистрирована' } };
      }
      u.bindEmailPending = email;
      u.bindEmailCode = String(crypto.randomInt(100000, 1000000));
      u.bindEmailExp = Date.now() + 15 * 60 * 1000;
      u.bindEmailAttempts = 0;
      saveUsers(db);
      sendMail(
        email,
        'Привязка почты AniPulse',
        'Код для привязки почты и установки пароля: ' + u.bindEmailCode + '\n\nКод действует 15 минут. Если это были не вы — просто проигнорируйте письмо.',
      );
      return { status: 200, body: { ok: true } };
    });
    return jsonRes(res, reqOut.status, reqOut.body);
  }
  if (path === 'bind-email-confirm' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    if (
      tooMany(userActionHits, 'be-cf:' + user.id, 10, 15 * 60 * 1000) ||
      tooMany(authIpHits, 'be-cf-ip:' + clientIp(req), 20, 15 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много попыток — попробуйте позже' });
    }
    const b = await readBody(req);
    const email = String((b && b.email) || '').trim().toLowerCase();
    const code = String((b && b.code) || '').trim();
    const password = String((b && b.password) || '');
    if (!email || !code || email.length > 120 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.endsWith('@social.anipulse')) {
      return jsonRes(res, 400, { error: 'Укажите почту и код' });
    }
    if (password.length < 8 || password.length > 128) {
      return jsonRes(res, 400, { error: 'Пароль: 8–128 символов' });
    }
    const preCheck = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'Не авторизован' } };
      if (!String(u.email || '').endsWith('@social.anipulse')) {
        return { status: 400, body: { error: 'Почта уже привязана к аккаунту' } };
      }
      if ((u.bindEmailAttempts || 0) >= 5) {
        delete u.bindEmailPending; delete u.bindEmailCode; delete u.bindEmailExp; delete u.bindEmailAttempts;
        saveUsers(db);
        return { status: 429, body: { error: 'Слишком много попыток — запросите новый код' } };
      }
      if (!u.bindEmailPending || u.bindEmailPending !== email || !sameCode(code, u.bindEmailCode) || (u.bindEmailExp || 0) < Date.now()) {
        u.bindEmailAttempts = (u.bindEmailAttempts || 0) + 1;
        if (u.bindEmailAttempts >= 5) {
          delete u.bindEmailPending; delete u.bindEmailCode; delete u.bindEmailExp; delete u.bindEmailAttempts;
          saveUsers(db);
          return { status: 429, body: { error: 'Слишком много попыток — запросите новый код' } };
        }
        saveUsers(db);
        return { status: 400, body: { error: 'Неверный или просроченный код' } };
      }
      if (db.users.some(x => x.id !== u.id && String(x.email || '').trim().toLowerCase() === email)) {
        return { status: 409, body: { error: 'Почта уже зарегистрирована' } };
      }
      return { status: 200 };
    });
    if (preCheck.status !== 200) return jsonRes(res, preCheck.status, preCheck.body);
    let newHash;
    try {
      newHash = await hashPassword(password);
    } catch (e) {
      if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      throw e;
    }
    const confirmOut = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'Не авторизован' } };
      if (!String(u.email || '').endsWith('@social.anipulse')) {
        return { status: 400, body: { error: 'Почта уже привязана к аккаунту' } };
      }
      if (!u.bindEmailPending || u.bindEmailPending !== email || (u.bindEmailAttempts || 0) >= 5 || !sameCode(code, u.bindEmailCode) || (u.bindEmailExp || 0) < Date.now()) {
        return { status: 400, body: { error: 'Неверный или просроченный код' } };
      }
      if (db.users.some(x => x.id !== u.id && String(x.email || '').trim().toLowerCase() === email)) {
        return { status: 409, body: { error: 'Почта уже зарегистрирована' } };
      }
      u.email = email;
      u.emailVerified = true;
      u.pass = newHash;
      // ВАЖНО: сохраняем привязки OAuth (u.linked), чтобы вход через Яндекс/VK продолжал работать.
      delete u.bindEmailPending; delete u.bindEmailCode; delete u.bindEmailExp; delete u.bindEmailAttempts;
      u.tv = (u.tv || 0) + 1;
      saveUsers(db);
      return { status: 200, userId: u.id, email: u.email };
    });
    if (confirmOut.status !== 200) return jsonRes(res, confirmOut.status, confirmOut.body);
    const token = makeToken(confirmOut.userId);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { ok: true, token, email: confirmOut.email, emailVerified: true });
  }
  if (path === 'unlink' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    if (
      tooMany(userActionHits, 'pw:' + user.id, 5, 15 * 60 * 1000) ||
      tooMany(authIpHits, 'pw-ip:' + clientIp(req), 10, 15 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много попыток, подождите 15 минут' });
    }
    const b = await readBody(req);
    const provider = String((b && b.provider) || '');
    if (provider !== 'vk' && provider !== 'yandex') {
      return jsonRes(res, 400, { error: 'Неизвестный провайдер' });
    }
    const snapUser = loadUsersReadOnly()._byId.get(user.id);
    if (!snapUser) return jsonRes(res, 401, { error: 'Не авторизован' });
    const isSocialOnly = String(snapUser.email || '').endsWith('@social.anipulse');
    if (!isSocialOnly) {
      let passOk = false;
      try {
        passOk = Boolean(b && b.password && await checkPassword(String(b.password), snapUser.pass));
      } catch (e) {
        if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      }
      if (!passOk) return jsonRes(res, 403, { error: 'Неверный пароль' });
    }
    const result = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'Не авторизован' } };
      const linked = u.linked || {};
      if (String(u.email || '').endsWith('@social.anipulse')) {
        const remaining = Object.keys(linked).filter(p => p !== provider);
        if (remaining.length === 0) {
          return { status: 400, body: { error: 'Нельзя отвязать единственный способ входа' } };
        }
      }
      if (Object.prototype.hasOwnProperty.call(linked, provider)) {
        delete linked[provider];
        u.linked = linked;
        saveUsers(db);
      }
      return { status: 200, body: { ok: true, linked: Object.keys(u.linked || {}) } };
    });
    return jsonRes(res, result.status, result.body);
  }
  if (path === 'logout' && req.method === 'POST') {
    if (tooMany(authIpHits, 'logout-ip:' + clientIp(req), 30, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много запросов' });
    }
    const { token } = extractAuthToken(req);
    if (token && verifyToken(token)) {
      revokeToken(token);
    }
    clearSessionCookie(req, res);
    return jsonRes(res, 200, { ok: true });
  }
  if ((path === 'register' || path === 'login') && req.method === 'POST') {
    if (tooMany(authIpHits, 'auth:' + clientIp(req), 5, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много попыток, подождите минуту' });
    }
    // Ответ «Почта уже зарегистрирована» по своей природе подтверждает наличие
    // аккаунта. Убрать его нельзя, не сломав контракт с Android-клиентом, поэтому
    // перебор почт душим отдельным часовым лимитом поверх минутного.
    if (path === 'register' && tooMany(authIpHits, 'reg:' + clientIp(req), 10, 60 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много регистраций с этого адреса, попробуйте позже' });
    }
  }
  if (path === 'logoutall' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    if (tooMany(userActionHits, 'logoutall:' + user.id, 10, 15 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много попыток' });
    }
    const ok = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return false;
      u.tv = (u.tv || 0) + 1;
      saveUsers(db);
      return true;
    });
    if (!ok) return jsonRes(res, 401, { error: 'Не авторизован' });
    clearSessionCookie(req, res);
    return jsonRes(res, 200, { ok: true });
  }
  if (path === 'delete-account' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    if (
      tooMany(userActionHits, 'pw:' + user.id, 5, 15 * 60 * 1000) ||
      tooMany(authIpHits, 'pw-ip:' + clientIp(req), 10, 15 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много попыток, подождите 15 минут' });
    }
    const b = await readBody(req);
    if (!b || b.confirm !== 'DELETE') return jsonRes(res, 400, { error: 'Подтвердите удаление' });
    if (user.email && !String(user.email).endsWith('@social.anipulse')) {
      let passOk = false;
      try {
        passOk = Boolean(b.password && await checkPassword(String(b.password), user.pass));
      } catch (e) {
        if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      }
      if (!passOk) return jsonRes(res, 403, { error: 'Неверный пароль' });
    }
    await withUsersLock(() => {
      const fresh = loadUsersReadOnly()._byId.get(user.id);
      if (fresh) deleteAccountData(fresh);
    });
    clearSessionCookie(req, res);
    return jsonRes(res, 200, { ok: true });
  }
  if (path === 'register' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b || !b.nick || !b.email || !b.password) return jsonRes(res, 400, { error: 'Заполните все поля' });
    if (b.acceptTerms !== true || b.privacyConsent !== true) {
      return jsonRes(res, 400, { error: 'Примите условия и дайте отдельное согласие на обработку данных' });
    }
    const nick = String(b.nick).trim(), email = String(b.email).trim().toLowerCase();
    if (!isValidNick(nick)) return jsonRes(res, 400, { error: 'Ник: 3–24 символа (буквы, цифры, пробел, _ . -)' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return jsonRes(res, 400, { error: 'Некорректная почта' });
    if (String(b.password).length < 8 || String(b.password).length > 128) return jsonRes(res, 400, { error: 'Пароль: 8–128 символов' });
    const preDb = loadUsersReadOnly();
    if (preDb._byNick.has(nick.toLowerCase())) return jsonRes(res, 409, { error: 'Ник занят' });
    if (preDb.users.some(u => u.email === email)) return jsonRes(res, 409, { error: 'Почта уже зарегистрирована' });
    let passHash;
    try {
      passHash = await hashPassword(String(b.password));
    } catch (e) {
      if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      throw e;
    }
    const regResult = await withUsersLock(() => {
      const db = loadUsers();
      if (db.users.some(u => u.nick.toLowerCase() === nick.toLowerCase())) return { status: 409, body: { error: 'Ник занят' } };
      if (db.users.some(u => u.email === email)) return { status: 409, body: { error: 'Почта уже зарегистрирована' } };
      const now = Date.now();
      const user = {
        id: ++db.seq, nick, email, pass: passHash, linked: {}, createdAt: now,
        termsAcceptedAt: now, termsVersion: '2026-07-22',
        privacyConsentAt: now, privacyConsentVersion: '2026-07-22',
        verifyWindowStart: now, verifyAttempts: 0,
      };
      user.emailVerified = false; newVerifyCode(user);
      db.users.push(user); saveUsers(db);
      return { status: 200, user };
    });
    if (regResult.status !== 200) return jsonRes(res, regResult.status, regResult.body);
    const user = regResult.user;
    const token = makeToken(user.id);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { token, nick: user.nick, email: user.email });
  }
  if (path === 'login' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b || !b.login || !b.password) return jsonRes(res, 400, { error: 'Заполните все поля' });
    const login = String(b.login).trim().toLowerCase();
    // Лимит по IP не спасает от перебора одного аккаунта с множества адресов.
    // Считаем неудачи и по самому логину — существует он или нет, чтобы ответ
    // не выдавал наличие аккаунта.
    const failKey = 'login-fail:' + login;
    if (recentHits(loginFailHits, failKey, LOGIN_FAIL_WINDOW_MS) >= LOGIN_FAIL_LIMIT) {
      return jsonRes(res, 429, { error: 'Слишком много неудачных попыток входа, попробуйте через 15 минут' });
    }
    const ro = loadUsersReadOnly();
    const snapUser = ro._byNick.get(login) || ro.users.find(u => u.email === login);
    const rawPass = String(b.password);
    let valid = false;
    try {
      valid = snapUser
        ? await checkPassword(rawPass, snapUser.pass)
        : (await checkPassword(rawPass, DUMMY_SCRYPT_HASH), false);
    } catch (e) {
      if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      throw e;
    }
    if (!snapUser || !valid) {
      tooMany(loginFailHits, failKey, Infinity, LOGIN_FAIL_WINDOW_MS);
      return jsonRes(res, 401, { error: 'Неверный логин или пароль' });
    }
    if (tooMany(userActionHits, 'login-ok:' + snapUser.id, 30, 60 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много входов в аккаунт за час' });
    }
    loginFailHits.delete(failKey);
    let upgradedHash = null;
    if (typeof snapUser.pass === 'string' && !snapUser.pass.startsWith('scrypt2$')) {
      try {
        upgradedHash = await hashPassword(rawPass);
      } catch (e) {
        if (e && e.code !== 'SCRYPT_BUSY') throw e;
      }
    }
    const needsConsentUpdate = b.acceptTerms === true && b.privacyConsent === true;
    let activeUser = snapUser;
    if (upgradedHash || needsConsentUpdate) {
      activeUser = await withUsersLock(() => {
        const db = loadUsers();
        const u = db.users.find(x => x.id === snapUser.id);
        if (!u) return null;
        let dirty = false;
        if (upgradedHash && typeof u.pass === 'string' && !u.pass.startsWith('scrypt2$')) {
          u.pass = upgradedHash;
          dirty = true;
        }
        if (needsConsentUpdate) {
          const now = Date.now();
          u.termsAcceptedAt = now; u.termsVersion = '2026-07-22';
          u.privacyConsentAt = now; u.privacyConsentVersion = '2026-07-22';
          dirty = true;
        }
        if (dirty) saveUsers(db);
        return u;
      });
      if (!activeUser) return jsonRes(res, 401, { error: 'Неверный логин или пароль' });
    }
    const token = makeToken(activeUser.id);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { token, nick: activeUser.nick, email: activeUser.email });
  }
  if (path === 'verify' && req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'auth' });
    if (tooMany(userActionHits, 'verify:' + user.id, 10, 15 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много попыток — попробуйте позже' });
    }
    const b = await readBody(req);
    const out = await withUsersLock(() => {
      const db = loadUsers(); const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'auth' } };
      if (u.emailVerified !== false) return { status: 200, body: { ok: true } };
      if ((u.verifyAttempts || 0) >= 5) {
        if (u.verifyCode !== undefined || u.verifyExp !== undefined) {
          delete u.verifyCode; delete u.verifyExp; saveUsers(db);
        }
        return { status: 429, body: { error: 'Слишком много попыток — запросите новый код' } };
      }
      if (!b || !sameCode(b.code, u.verifyCode) || (u.verifyExp || 0) < Date.now()) {
        u.verifyAttempts = (u.verifyAttempts || 0) + 1; saveUsers(db);
        return { status: 400, body: { error: 'Неверный или просроченный код' } };
      }
      u.emailVerified = true; delete u.verifyCode; delete u.verifyExp; delete u.verifyAttempts; delete u.verifyWindowStart; saveUsers(db);
      return { status: 200, body: { ok: true } };
    });
    return jsonRes(res, out.status, out.body);
  }
  if (path === 'resend' && req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'auth' });
    if (tooMany(userActionHits, 'vr:' + user.id, 1, 60 * 1000)) return jsonRes(res, 429, { error: 'Не чаще раза в минуту' });
    if (tooMany(userActionHits, 'vr-hr:' + user.id, 5, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'Слишком много запросов кода за час' });
    if (tooMany(userActionHits, 'vr-day:' + user.id, 10, 24 * 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'Превышен суточный лимит запросов кода' });
    await withUsersLock(() => {
      const db = loadUsers(); const u = db.users.find(x => x.id === user.id);
      if (!u || u.emailVerified !== false) return;
      const now = Date.now();
      if (!u.verifyWindowStart || now - u.verifyWindowStart >= 60 * 60 * 1000) {
        u.verifyWindowStart = now;
        u.verifyAttempts = 0;
      }
      newVerifyCode(u); saveUsers(db);
    });
    return jsonRes(res, 200, { ok: true });
  }
  if (path === 'forgot' && req.method === 'POST') {
    // Всегда отвечаем ok — не раскрываем, зарегистрирована ли почта.
    if (tooMany(authIpHits, 'fg:' + clientIp(req), 3, 60 * 1000)) return jsonRes(res, 429, { error: 'Слишком часто, подождите минуту' });
    const b = await readBody(req);
    const email = String((b && b.email) || '').trim().toLowerCase();
    if (!email) return jsonRes(res, 400, { error: 'Укажите почту' });
    // Не больше трёх кодов на почту в час: иначе жертву можно засыпать письмами,
    // а каждый новый код раньше обнулял счётчик попыток и открывал перебор заново.
    if (tooMany(forgotEmailHits, 'fg-mail:' + email, 3, 60 * 60 * 1000)) return jsonRes(res, 200, { ok: true });
    await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.email === email);
      if (u) {
        // Попытки считаются в часовом окне и переживают перевыпуск кода.
        if (!u.resetWindowStart || Date.now() - u.resetWindowStart > 60 * 60 * 1000) {
          u.resetWindowStart = Date.now();
          u.resetAttempts = 0;
        }
        u.resetCode = String(crypto.randomInt(100000, 1000000));
        u.resetExp = Date.now() + 15 * 60 * 1000;
        saveUsers(db);
        sendMail(u.email, 'Восстановление пароля AniPulse', 'Код для смены пароля: ' + u.resetCode + '\n\nКод действует 15 минут. Если это были не вы — просто проигнорируйте письмо.');
      }
    });
    return jsonRes(res, 200, { ok: true });
  }
  if (path === 'reset' && req.method === 'POST') {
    if (tooMany(authIpHits, 'rs:' + clientIp(req), 5, 60 * 1000)) return jsonRes(res, 429, { error: 'Слишком много попыток' });
    const b = await readBody(req);
    const email = String((b && b.email) || '').trim().toLowerCase();
    const code = String((b && b.code) || '');
    const password = String((b && b.password) || '');
    if (!email || !code) return jsonRes(res, 400, { error: 'Укажите почту и код' });
    if (password.length < 8 || password.length > 128) return jsonRes(res, 400, { error: 'Пароль: 8–128 символов' });
    const preCheck = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.email === email);
      if (recentHits(resetFailHits, email, RESET_FAIL_WINDOW_MS) >= RESET_FAIL_LIMIT || (u && (u.resetAttempts || 0) >= 5)) {
        if (u && (u.resetCode || u.resetExp)) {
          delete u.resetCode; delete u.resetExp; saveUsers(db);
        }
        return { status: 429, body: { error: 'Слишком много попыток — попробуйте через час' } };
      }
      if (!u || !sameCode(code, u.resetCode) || (u.resetExp || 0) < Date.now()) {
        tooMany(resetFailHits, email, Infinity, RESET_FAIL_WINDOW_MS);
        if (u) { u.resetAttempts = (u.resetAttempts || 0) + 1; saveUsers(db); }
        return { status: 400, body: { error: 'Неверный или просроченный код' } };
      }
      return { status: 200 };
    });
    if (preCheck.status !== 200) return jsonRes(res, preCheck.status, preCheck.body);
    let newHash;
    try {
      newHash = await hashPassword(password);
    } catch (e) {
      if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      throw e;
    }
    const resetResult = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.email === email);
      if (!u || (u.resetAttempts || 0) >= 5 || !sameCode(code, u.resetCode) || (u.resetExp || 0) < Date.now()) {
        return { status: 400, body: { error: 'Неверный или просроченный код' } };
      }
      resetFailHits.delete(email);
      const wasUnverified = u.emailVerified === false;
      u.pass = newHash;
      delete u.resetCode; delete u.resetExp; delete u.resetAttempts; delete u.resetWindowStart;
      u.emailVerified = true; // владение почтой доказано кодом
      if (wasUnverified) u.linked = {}; // сбрасываем привязки соцсетей, добавленные до подтверждения почты
      u.tv = (u.tv || 0) + 1; // отзыв всех старых токенов
      saveUsers(db);
      return { status: 200, user: u };
    });
    if (resetResult.status !== 200) return jsonRes(res, resetResult.status, resetResult.body);
    const u = resetResult.user;
    const token = makeToken(u.id);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { token, nick: u.nick, email: u.email });
  }
  if (path === 'me') {
    const { token } = extractAuthToken(req);
    const userId = verifyToken(token);
    if (!userId) return jsonRes(res, 401, { error: 'Не авторизован' });
    const user = loadUsers().users.find(u => u.id === userId);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    return jsonRes(res, 200, {
      userId: user.id,
      nick: user.nick,
      email: user.email,
      avatar: avatarOf(user),
      avatarRev: user.avatarRev || 0,
      linked: Object.keys(user.linked || {}),
      emailVerified: user.emailVerified !== false,
      admin: !!user.admin,
      supporter: supporterPublicInfo(user),
    });
  }
  jsonRes(res, 404, { error: 'not found' });
}


// ===== Соцчасть: общий чат, комментарии к тайтлам, свой рейтинг 1-10 =====
const CHAT_FILE = dataPath('chat.json');
const COMMENTS_FILE = dataPath('comments.json');
const RATINGS_FILE = dataPath('ratings.json');
const BLOCKS_FILE = dataPath('blocks.json');
const REPORTS_FILE = dataPath('reports.json');
const SYNC_FILE = dataPath('sync.json');
const DONATIONS_FILE = dataPath('donations.json');
const ANNOUNCEMENTS_FILE = dataPath('announcements.json');

const ANNOUNCEMENT_AUDIENCES = new Set(['all', 'keepers', 'keepers_no_tg', 'non_keepers']);
const ANNOUNCEMENT_ACTIONS = new Set(['none', 'keeper_hub', 'keeper_telegram', 'support', 'url']);

function isAllowedAnnouncementUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 240) return false;
  let parsed;
  try { parsed = new URL(s); } catch { return false; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || '/';
  if (host === 'anipulsetv.ru' || host === 'www.anipulsetv.ru') return true;
  if (host === 't.me' && /^\/anipulsetv(?:$|\/|_bot(?:$|\/))/i.test(path)) return true;
  if (host === 'vk.ru' && /^\/anipulsetv_ru(?:$|\/)/i.test(path)) return true;
  return false;
}

function isAnnouncementVisibleForUser(ann, user, nowMs = Date.now()) {
  if (!ann || typeof ann !== 'object' || !ann.id || !ann.title) return false;
  if (Number(ann.expiresAt) > 0 && Number(ann.expiresAt) <= nowMs) return false;
  const audience = ANNOUNCEMENT_AUDIENCES.has(ann.audience) ? ann.audience : 'all';
  if (audience === 'all') return true;
  const st = user ? supporterPublicInfo(user, nowMs) : null;
  const isPaidKeeper = Boolean(st && st.active && !st.trial);
  const hasTg = Boolean(user && Number(user.telegramId) > 0);
  if (audience === 'keepers') return isPaidKeeper;
  if (audience === 'keepers_no_tg') return isPaidKeeper && !hasTg;
  if (audience === 'non_keepers') return !isPaidKeeper;
  return false;
}

function handlePublicAnnouncement(req, res) {
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(proxyIpHits, 'ann:' + clientIp(req), 120, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const user = authUser(req);
  const db = loadJson(ANNOUNCEMENTS_FILE, { active: null, history: [] });
  const active = db && db.active && typeof db.active === 'object' ? db.active : null;
  const visible = isAnnouncementVisibleForUser(active, user, Date.now()) ? active : null;
  res.setHeader('Cache-Control', 'no-store');
  return jsonRes(res, 200, { announcement: visible });
}

const YOOMONEY_RECEIVER = process.env.YOOMONEY_RECEIVER || (() => {
  try { return fs.readFileSync(dataPath('yoomoney-receiver'), 'utf8').trim(); } catch (_) { return ''; }
})() || '4100119648189567';
const BOOSTY_URL = process.env.BOOSTY_URL || '';

function getYooMoneySecret() {
  if (process.env.YOOMONEY_SECRET) return process.env.YOOMONEY_SECRET.trim();
  try { return fs.readFileSync(dataPath('yoomoney-secret'), 'utf8').trim(); } catch (_) { return ''; }
}
// «Файла нет» → дефолт (норма при первом запуске). «Файл есть, но не парсится» → throw:
// иначе следующий saveJson молча затёр бы всё хранилище дефолтом (полная потеря чата/ЛС и т.п.).
// throw ловится общим обработчиком route() → клиент получит 500, данные останутся нетронуты.
let syncMemCache = null;
let syncDirty = false;
let syncDirtySince = 0;
let syncFlushTimer = null;
const SYNC_FLUSH_DELAY_MS = Number(process.env.ANIPULSE_SYNC_WRITE_DELAY_MS ?? 45000);
const SYNC_MAX_DEFER_MS = 120000;

function flushSyncStore() {
  if (syncFlushTimer) { clearTimeout(syncFlushTimer); syncFlushTimer = null; }
  if (!syncDirty || !syncMemCache) return;
  fs.writeFileSync(SYNC_FILE + '.tmp', JSON.stringify(syncMemCache), { mode: 0o600 });
  fs.renameSync(SYNC_FILE + '.tmp', SYNC_FILE);
  syncDirty = false;
  syncDirtySince = 0;
}

function scheduleSyncFlush() {
  if (!syncDirty) syncDirtySince = Date.now();
  syncDirty = true;
  if (Date.now() - syncDirtySince >= SYNC_MAX_DEFER_MS) {
    try { flushSyncStore(); } catch (e) { console.error('sync flush failed:', e.message); }
    return;
  }
  if (!syncFlushTimer) {
    syncFlushTimer = setTimeout(() => {
      syncFlushTimer = null;
      try { flushSyncStore(); } catch (e) { console.error('sync flush failed:', e.message); }
    }, SYNC_FLUSH_DELAY_MS);
    if (typeof syncFlushTimer.unref === 'function') syncFlushTimer.unref();
  }
}

function flushAllGatewayStores() {
  try { flushSyncStore(); } catch (e) { console.error('shutdown sync flush failed:', e.message); }
  try { flushLastSeenToUsers(); } catch (e) { console.error('shutdown lastSeen flush failed:', e.message); }
  try { if (typeof analyticsStore !== 'undefined' && analyticsStore.flushAll) analyticsStore.flushAll(); } catch (_) {}
}
process.once('beforeExit', flushAllGatewayStores);
process.once('SIGTERM', () => { flushAllGatewayStores(); process.exit(0); });
process.once('SIGINT', () => { flushAllGatewayStores(); process.exit(0); });

const _roJsonCache = new Map(); // file -> { key, data }
function loadJsonReadOnly(f, def) {
  if (f === SYNC_FILE && SYNC_FLUSH_DELAY_MS > 0) return loadJson(f, def);
  let stat;
  try { stat = fs.statSync(f); } catch (e) {
    if (e && e.code === 'ENOENT') return def;
    throw e;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  const hit = _roJsonCache.get(f);
  if (hit && hit.key === key) return hit.data;
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return def;
    throw e;
  }
  let data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error(`corrupt json store ${f}: ${e.message}`); }
  _roJsonCache.set(f, { key, data });
  return data;
}
function loadJson(f, def) {
  if (f === SYNC_FILE && SYNC_FLUSH_DELAY_MS > 0) {
    if (syncMemCache) return syncMemCache;
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') { syncMemCache = def; return syncMemCache; }
      throw e;
    }
    try { syncMemCache = JSON.parse(raw); return syncMemCache; } catch (e) { throw new Error(`corrupt json store ${f}: ${e.message}`); }
  }
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return def;
    throw e;
  }
  try { return JSON.parse(raw); } catch (e) { throw new Error(`corrupt json store ${f}: ${e.message}`); }
}
function saveJson(f, obj) {
  if (f === SYNC_FILE && SYNC_FLUSH_DELAY_MS > 0) {
    syncMemCache = obj;
    scheduleSyncFlush();
    return;
  }
  fs.writeFileSync(f + '.tmp', JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(f + '.tmp', f);
  _roJsonCache.delete(f);
}
const REPORT_RETENTION_MS = 3 * 365 * 24 * 60 * 60 * 1000;
function loadReports() {
  const all = loadJson(REPORTS_FILE, { seq: 0, items: [] });
  const cutoff = Date.now() - REPORT_RETENTION_MS;
  const retained = (all.items || []).filter(report => !Number(report.createdAt) || Number(report.createdAt) >= cutoff);
  if (retained.length !== (all.items || []).length) {
    all.items = retained;
    saveJson(REPORTS_FILE, all);
  }
  return all;
}
try { loadReports(); } catch (e) { console.error('report retention cleanup failed:', e.message); }
setInterval(() => {
  try { loadReports(); } catch (e) { console.error('report retention cleanup failed:', e.message); }
}, 24 * 60 * 60 * 1000).unref();
function authUser(req) {
  const { token } = extractAuthToken(req);
  const userId = verifyToken(token);
  if (!userId) return null;
  const u = loadUsersReadOnly()._byId.get(userId) || null;
  if (u) touchLastSeen(u);
  return u;
}
function sanitizeText(t, max) { return String(t || '').replace(/\s+/g, ' ').trim().slice(0, max); }

function sanitizeSyncProgress(value) {
  const animeId = Math.trunc(Number(value && value.animeId));
  const episode = Math.trunc(Number(value && value.episode));
  if (!Number.isSafeInteger(animeId) || animeId < 1 || !Number.isSafeInteger(episode) || episode < 1 || episode > 100000) return null;
  const durationMs = Math.min(24 * 60 * 60 * 1000, Math.max(0, Math.trunc(Number(value.durationMs) || 0)));
  const positionMs = Math.min(durationMs || 24 * 60 * 60 * 1000, Math.max(0, Math.trunc(Number(value.positionMs) || 0)));
  const updatedAt = Math.min(Date.now() + 5 * 60 * 1000, Math.max(1, Math.trunc(Number(value.updatedAt) || Date.now())));
  return {
    animeId, episode, positionMs, durationMs, watched: value.watched === true,
    dubId: sanitizeText(value.dubId, 120) || null, title: sanitizeText(value.title, 200),
    posterId: Math.max(0, Math.trunc(Number(value.posterId) || animeId)),
    totalEpisodes: Math.min(100000, Math.max(0, Math.trunc(Number(value.totalEpisodes) || 0))), updatedAt,
    // Отметка удаления, как у избранного. Без неё удаление из «Продолжить
    // просмотр» не переживало синхронизацию: клиент стирал запись у себя, сервер
    // про это не знал и возвращал тайтл обратно при следующем заходе.
    deleted: value.deleted === true,
  };
}
function sanitizeSyncFavorite(value) {
  const animeId = Math.trunc(Number(value && value.animeId));
  if (!Number.isSafeInteger(animeId) || animeId < 1) return null;
  const updatedAt = Math.min(Date.now() + 5 * 60 * 1000, Math.max(1, Math.trunc(Number(value.updatedAt) || Date.now())));
  const status = ['none', 'watching', 'planned', 'completed'].includes(value.status) ? value.status : 'none';
  return {
    animeId, title: sanitizeText(value.title, 200), score: sanitizeText(value.score, 20) || null,
    status, updatedAt, deleted: value.deleted === true,
  };
}
function sanitizeHiddenContinue(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 5000) break;
    const animeId = Math.trunc(Number(k));
    if (!Number.isSafeInteger(animeId) || animeId < 1) continue;
    const ts = Math.min(Date.now() + 5 * 60 * 1000, Math.max(1, Math.trunc(Number(v) || 0)));
    if (!Number.isFinite(ts) || ts < 1) continue;
    out[String(animeId)] = ts;
    count++;
  }
  return out;
}
function syncResponse(entry) {
  return {
    progress: Object.values(entry.progress || {}).slice(-5000).map(({ ranking, ...progress }) => progress),
    favorites: Object.values(entry.favorites || {}).slice(-2000),
    hiddenContinue: entry.hiddenContinue || {},
  };
}
function pruneObjectByTimestamp(obj, maxKeys, getTs) {
  const keys = Object.keys(obj);
  if (keys.length <= maxKeys) return;
  keys.sort((a, b) => getTs(obj[a]) - getTs(obj[b]));
  for (let i = 0; i < keys.length - maxKeys; i++) {
    delete obj[keys[i]];
  }
}
/** Перед удалением старых серий сверх лимита 5000 сохраняет их вклад в archivedStats. */
function pruneProgressWithArchive(entry, maxKeys, nowMs) {
  const obj = entry.progress || {};
  const keys = Object.keys(obj);
  if (keys.length <= maxKeys) return;
  keys.sort((a, b) => (Number(obj[a]?.updatedAt) || 0) - (Number(obj[b]?.updatedAt) || 0));
  const archived = entry.archivedStats || { episodesWatched: 0, watchMs: 0 };
  for (let i = 0; i < keys.length - maxKeys; i++) {
    const item = obj[keys[i]];
    if (item) {
      const r = episodeRanking(item, nowMs);
      if (r.completedAt != null) archived.episodesWatched += 1;
      archived.watchMs += r.watchMs;
    }
    delete obj[keys[i]];
  }
  entry.archivedStats = archived;
}
async function handleSync(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  const parsedUrl = new URL(req.url, 'http://local');
  const fullUser = loadUsersReadOnly()._byId.get(user.id) || user;
  const resolveEntry = (store, requestedPid) => {
    const { profileId, slotKey } = resolveSyncSlotKey(fullUser, requestedPid);
    store.users = store.users || {};
    const e = store.users[slotKey] || { progress: {}, favorites: {}, hiddenContinue: {} };
    e.progress = e.progress || {}; e.favorites = e.favorites || {};
    e.hiddenContinue = e.hiddenContinue || {};
    return { profileId, slotKey, entry: e };
  };
  if (req.method === 'GET') {
    const { profileId, entry } = resolveEntry(loadJson(SYNC_FILE, { users: {} }), parsedUrl.searchParams.get('profileId'));
    return jsonRes(res, 200, { ...syncResponse(entry), profileId });
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(userActionHits, 'sync:' + user.id, 180, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
  const body = await readBody(req, SYNC_MAX_BODY);
  if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
  // Снапшот берём ПОСЛЕ await: взятый до него затирал бы записи параллельных
  // синхронизаций других аккаунтов целиком (lost update по всему файлу).
  const all = loadJson(SYNC_FILE, { users: {} });
  const { profileId, slotKey, entry } = resolveEntry(
    all,
    (body && body.profileId) || parsedUrl.searchParams.get('profileId'),
  );
  const isMainProfile = profileId === 'main';
  const nowMs = Date.now();
  if (nowMs - (entry.rankingSamplesPrunedAt || 0) >= DAY_MS) {
    for (const progress of Object.values(entry.progress)) {
      if (progress?.ranking) {
        progress.ranking.watchSamples = recentWatchSamples(progress.ranking, nowMs);
      }
    }
    entry.rankingSamplesPrunedAt = nowMs;
  }
  // Сохраняем уже выполненные условия для старых записей до их первого обновления.
  const previousAchievementCount = entry.earnedAchievements?.length || 0;
  if (isMainProfile) rememberAchievements(entry, calculateUserStats(user.id, entry, { nowMs }));
  if (!Array.isArray(entry.serverWatchDays)) entry.serverWatchDays = [];
  const serverTodayKey = mskDayKey(nowMs);
  for (const raw of Array.isArray(body && body.progress) ? body.progress.slice(0, 5000) : []) {
    const item = sanitizeSyncProgress(raw); if (!item) continue;
    const key = item.animeId + ':' + item.episode, old = entry.progress[key];
    const incomingTs = Number(item.updatedAt);
    const oldTs = Number(old?.updatedAt || 0);
    const shouldApply = !old || incomingTs > oldTs || (
      incomingTs === oldTs && (
        (item.watched && !old.watched) ||
        (item.deleted && !old.deleted) ||
        item.positionMs > Number(old.positionMs || 0)
      )
    );
    if (shouldApply) {
      const merged = { ...item, ranking: mergeEpisodeRanking(old, item, nowMs) };
      if (isMainProfile && !isCredibleWatchedEpisode(old) && isCredibleWatchedEpisode(merged)) {
        if (!entry.serverWatchDays.includes(serverTodayKey)) {
          entry.serverWatchDays.push(serverTodayKey);
          if (entry.serverWatchDays.length > 400) entry.serverWatchDays = entry.serverWatchDays.slice(-400);
        }
      }
      entry.progress[key] = merged;
    }
  }
  for (const raw of Array.isArray(body && body.favorites) ? body.favorites.slice(0, 2000) : []) {
    const item = sanitizeSyncFavorite(raw); if (!item) continue;
    const key = String(item.animeId), old = entry.favorites[key];
    if (!old || Number(item.updatedAt) >= Number(old.updatedAt || 0)) {
      // Сохраняем уже известный score, если клиент (напр. старый веб) прислал null.
      if (!item.score && old?.score && !item.deleted) item.score = old.score;
      entry.favorites[key] = item;
    }
  }
  const hiddenIncoming = sanitizeHiddenContinue(body && body.hiddenContinue);
  for (const [k, ts] of Object.entries(hiddenIncoming)) {
    const prev = Number(entry.hiddenContinue[k] || 0);
    if (ts >= prev) entry.hiddenContinue[k] = ts;
  }
  pruneProgressWithArchive(entry, 5000, nowMs);
  pruneObjectByTimestamp(entry.favorites, 2000, v => Number(v && v.updatedAt) || 0);
  pruneObjectByTimestamp(entry.hiddenContinue, 2000, v => Number(v) || 0);
  const computed = calculateUserStats(user.id, entry, { nowMs });
  if (isMainProfile) rememberAchievements(entry, computed);
  all.users[slotKey] = entry;
  saveJson(SYNC_FILE, all);
  if (isMainProfile && entry.earnedAchievements.length > previousAchievementCount) flushSyncStore();
  let statsChanged = false;
  let trialJustGranted = false;
  if (isMainProfile) {
    // Держим stats в users.json синхронными, но пишем файл только если числа реально изменились.
    const usersDb = loadUsers();
    const u = usersDb.users.find(x => x.id === user.id);
    const nextStats = {
      watchedEpisodes: computed.episodesWatched,
      watchMinutes: computed.watchMinutes,
      startedTitles: computed.startedTitles,
      favoritesCount: computed.favoritesCount,
    };
    if (u) {
      const prev = u.stats || {};
      statsChanged =
        prev.watchedEpisodes !== nextStats.watchedEpisodes ||
        prev.watchMinutes !== nextStats.watchMinutes ||
        prev.startedTitles !== nextStats.startedTitles ||
        prev.favoritesCount !== nextStats.favoritesCount;
      if (statsChanged) {
        u.stats = nextStats;
        saveUsers(usersDb);
      }
    }
    const serverStreak = computeStreaks(entry.serverWatchDays || [], nowMs).streakDays;
    if (computed.streakDays >= 7 && serverStreak >= 7) {
      trialJustGranted = await maybeGrantStreakTrial(user.id, nowMs);
    }
    if (statsChanged || trialJustGranted || SYNC_FLUSH_DELAY_MS === 0) {
      clearLeaderboardCache();
    }
  }
  const resp = { ...syncResponse(entry), profileId };
  if (trialJustGranted) resp.trialJustGranted = true;
  return jsonRes(res, 200, resp);
}

// ===== Статистика просмотров, ранги, достижения и Таблица лидеров =====
const MAX_DAILY_RANK_EPISODES = 40;
const MAX_EPISODE_WATCH_MS = 4 * 60 * 60 * 1000;
const MAX_DAILY_WATCH_MS = 16 * 60 * 60 * 1000;
const DAY_MS = 86400_000;
const RANKING_WINDOW_MS = 30 * DAY_MS;
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

function getLevelInfo(episodesCount) {
  if (episodesCount >= 500) return { level: 6, title: 'Легенда', badge: '⚡💎', minTarget: 500, nextTarget: null };
  if (episodesCount >= 300) return { level: 5, title: 'Сенсей', badge: '👑', minTarget: 300, nextTarget: 500 };
  if (episodesCount >= 150) return { level: 4, title: 'Отаку', badge: '⭐', minTarget: 150, nextTarget: 300 };
  if (episodesCount >= 50)  return { level: 3, title: 'Анимешник', badge: '🔥', minTarget: 50, nextTarget: 150 };
  if (episodesCount >= 10)  return { level: 2, title: 'Любитель', badge: '🍿', minTarget: 10, nextTarget: 50 };
  return { level: 1, title: 'Новичок', badge: '🌱', minTarget: 0, nextTarget: 10 };
}

function mskDayKey(ts) {
  const d = new Date(Number(ts) + MSK_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function mskHour(ts) {
  return new Date(Number(ts) + MSK_OFFSET_MS).getUTCHours();
}

function dayKeyToEpochDays(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function computeStreaks(dayKeys, nowMs = Date.now()) {
  if (!dayKeys || dayKeys.length === 0) return { streakDays: 0, bestStreakDays: 0 };
  const sortedEpochDays = Array.from(new Set(dayKeys.map(dayKeyToEpochDays))).sort((a, b) => a - b);
  let best = 1;
  let run = 1;
  for (let i = 1; i < sortedEpochDays.length; i++) {
    if (sortedEpochDays[i] === sortedEpochDays[i - 1] + 1) {
      run++;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }
  const todayEpoch = dayKeyToEpochDays(mskDayKey(nowMs));
  const lastEpoch = sortedEpochDays[sortedEpochDays.length - 1];
  let current = 0;
  if (lastEpoch >= todayEpoch - 1) {
    current = 1;
    for (let i = sortedEpochDays.length - 2; i >= 0; i--) {
      if (sortedEpochDays[i] === sortedEpochDays[i + 1] - 1) current++;
      else break;
    }
  }
  return { streakDays: current, bestStreakDays: best };
}

/**
 * Мягкая антинакрутка: серия засчитывается, если у неё есть реальный прогресс или длительность
 * (>= 1 мин и >= 80% просмотра, либо watched=true при positionMs >= 60с / durationMs >= 60с).
 * Отсекает пустой спам вида { watched: true, positionMs: 0, durationMs: 0 } и ролики короче минуты.
 */
function isCredibleWatchedEpisode(p) {
  if (!p || p.deleted) return false;
  const pos = Number(p.positionMs) || 0;
  const dur = Number(p.durationMs) || 0;
  if (dur > 0 && dur < 60_000) return false;
  if (dur >= 60_000 && pos >= 0.8 * dur) return true;
  if (p.watched === true) {
    return pos >= 60_000 || dur >= 60_000;
  }
  return false;
}

function episodeWatchMs(progress) {
  if (!progress || progress.deleted) return 0;
  const position = Math.max(0, Number(progress.positionMs) || 0);
  const duration = Math.max(0, Number(progress.durationMs) || 0);
  const cappedDur = duration > 0 ? Math.min(duration, MAX_EPISODE_WATCH_MS) : 7200_000;
  const effectivePos = (progress.watched === true && position === 0 && duration >= 60_000) ? cappedDur : position;
  return Math.min(effectivePos, cappedDur, MAX_EPISODE_WATCH_MS);
}

function episodeRanking(progress, nowMs = Date.now()) {
  if (progress?.ranking) return progress.ranking;
  // У старых записей известна только дата последнего сохранения; режем будущие часы клиента.
  const rawAt = Math.max(0, Number(progress?.updatedAt) || 0);
  const at = rawAt > 0 ? Math.min(nowMs, rawAt) : 0;
  const watchMs = episodeWatchMs(progress);
  return {
    completedAt: isCredibleWatchedEpisode(progress) ? at : null,
    watchMs,
    watchSamples: watchMs && at > 0 ? [[at, watchMs]] : [],
  };
}

function recentWatchSamples(ranking, nowMs) {
  return ranking.watchSamples.filter(([stamp]) => stamp >= nowMs - RANKING_WINDOW_MS);
}

function mergeEpisodeRanking(previous, progress, nowMs) {
  const ranking = episodeRanking(previous, nowMs);
  const at = Math.min(nowMs, progress.updatedAt);
  const watchMs = Math.max(ranking.watchMs, episodeWatchMs(progress));
  const watchSamples = recentWatchSamples(ranking, nowMs);
  if (watchMs > ranking.watchMs && at >= nowMs - RANKING_WINDOW_MS) {
    watchSamples.push([at, watchMs - ranking.watchMs]);
  }
  return {
    completedAt: ranking.completedAt ?? (isCredibleWatchedEpisode(progress) ? at : null),
    watchMs,
    watchSamples,
  };
}

function normalizeLeaderboardPeriod(raw) {
  if (raw === 'week' || raw === 'month') return raw;
  return 'all';
}

function calculateUserStats(userId, syncEntry, options = {}) {
  const period = normalizeLeaderboardPeriod(options.period);
  const nowMs = options.nowMs || Date.now();
  const cutoffMs = period === 'week'
    ? nowMs - 7 * DAY_MS
    : period === 'month'
      ? nowMs - RANKING_WINDOW_MS
      : 0;

  const progressItems = Object.values((syncEntry && syncEntry.progress) || {});
  const favoriteItems = Object.values((syncEntry && syncEntry.favorites) || {});
  const archived = (syncEntry && syncEntry.archivedStats) || null;

  let legacyWatchMs = Math.max(0, Number(archived?.watchMs) || 0);
  const startedSet = new Set();
  const dailyCounts = new Map();
  const periodDailyCounts = new Map();
  const dailyWatchMs = new Map();
  const periodDailyWatchMs = new Map();
  let nightEpisodesCount = 0;

  for (const p of progressItems) {
    if (!p) continue;
    if (!p.deleted) startedSet.add(p.animeId);
    const { completedAt, watchMs, watchSamples } = episodeRanking(p, nowMs);
    const cappedWatchMs = Math.min(Math.max(0, Number(watchMs) || 0), MAX_EPISODE_WATCH_MS);
    const watchAt = completedAt && completedAt > 0
      ? Math.min(nowMs, completedAt)
      : Math.min(nowMs, Math.max(0, Number(p.updatedAt) || 0));
    if (watchAt > 0) {
      const wDay = mskDayKey(watchAt);
      dailyWatchMs.set(wDay, (dailyWatchMs.get(wDay) || 0) + cappedWatchMs);
    } else {
      legacyWatchMs += cappedWatchMs;
    }
    if (cutoffMs) {
      for (const [at, delta] of watchSamples) {
        const clampedAt = Math.min(nowMs, at);
        if (clampedAt >= cutoffMs && clampedAt <= nowMs) {
          const dKey = mskDayKey(clampedAt);
          periodDailyWatchMs.set(dKey, (periodDailyWatchMs.get(dKey) || 0) + Math.min(Math.max(0, Number(delta) || 0), MAX_EPISODE_WATCH_MS));
        }
      }
    }
    if (completedAt != null) {
      const safeCompleted = completedAt > 0 ? Math.min(nowMs, completedAt) : 0;
      const dayKey = safeCompleted > 0 ? mskDayKey(safeCompleted) : 'legacy';
      dailyCounts.set(dayKey, (dailyCounts.get(dayKey) || 0) + 1);
      if (safeCompleted > 0) {
        const hour = mskHour(safeCompleted);
        if (hour >= 1 && hour < 5) nightEpisodesCount++;
      }
      if (cutoffMs && safeCompleted >= cutoffMs && safeCompleted <= nowMs) {
        periodDailyCounts.set(dayKey, (periodDailyCounts.get(dayKey) || 0) + 1);
      }
    }
  }

  // Суточный лимит против массовой накрутки (не больше 40 серий и 16 часов в зачёт за одни сутки).
  let allTimeEpisodesWatched = Math.max(0, Number(archived?.episodesWatched) || 0);
  let maxEpisodesInSingleDay = 0;
  const realDayKeys = [];
  for (const [dayKey, count] of dailyCounts.entries()) {
    const capped = dayKey === 'legacy' ? count : Math.min(count, MAX_DAILY_RANK_EPISODES);
    allTimeEpisodesWatched += capped;
    if (dayKey !== 'legacy') {
      realDayKeys.push(dayKey);
      if (capped > maxEpisodesInSingleDay) maxEpisodesInSingleDay = capped;
    }
  }

  let totalWatchMs = legacyWatchMs;
  for (const ms of dailyWatchMs.values()) {
    totalWatchMs += Math.min(ms, MAX_DAILY_WATCH_MS);
  }
  let periodWatchMs = 0;
  for (const ms of periodDailyWatchMs.values()) {
    periodWatchMs += Math.min(ms, MAX_DAILY_WATCH_MS);
  }

  let periodEpisodesWatched = 0;
  for (const count of periodDailyCounts.values()) {
    periodEpisodesWatched += Math.min(count, MAX_DAILY_RANK_EPISODES);
  }

  const episodesWatched = period === 'all' ? allTimeEpisodesWatched : periodEpisodesWatched;
  const effectiveWatchMs = period === 'all' ? totalWatchMs : periodWatchMs;

  let completedTitlesCount = 0;
  let favoritesCount = 0;
  for (const f of favoriteItems) {
    if (f && !f.deleted) {
      favoritesCount++;
      if (f.status === 'completed') {
        completedTitlesCount++;
      }
    }
  }

  const watchMinutes = Math.round(effectiveWatchMs / 60000);
  const watchHours = +(watchMinutes / 60).toFixed(1);
  const allTimeWatchHours = +(Math.round(totalWatchMs / 60000) / 60).toFixed(1);
  const levelInfo = getLevelInfo(allTimeEpisodesWatched);
  const { streakDays, bestStreakDays } = computeStreaks(realDayKeys, nowMs);

  return {
    episodesWatched,
    allTimeEpisodesWatched,
    watchMinutes,
    watchHours,
    allTimeWatchHours,
    allTimeWatchMs: totalWatchMs,
    startedTitles: startedSet.size,
    completedTitles: completedTitlesCount,
    favoritesCount,
    level: levelInfo.level,
    levelTitle: levelInfo.title,
    badge: levelInfo.badge,
    currentLevelMin: levelInfo.minTarget,
    nextTarget: levelInfo.nextTarget,
    streakDays,
    bestStreakDays,
    maxEpisodesInSingleDay,
    nightEpisodesCount,
  };
}

function computeUserAchievements(stats, extras = {}, earned = []) {
  const ep = stats.allTimeEpisodesWatched != null ? stats.allTimeEpisodesWatched : (stats.episodesWatched || 0);
  const hours = Math.floor(Math.round((stats.allTimeWatchMs || 0) / 60000) / 60);
  const completed = stats.completedTitles || 0;
  const favs = stats.favoritesCount || 0;
  const bestStreak = stats.bestStreakDays || 0;
  const maxDay = stats.maxEpisodesInSingleDay || 0;
  const night = stats.nightEpisodesCount || 0;
  const commentsCount = extras.commentsCount || 0;
  const ratingsCount = extras.ratingsCount || 0;
  const allTimeRank = extras.allTimeRank || 0;
  const isPatron = !!extras.isPatron;

  const defs = [
    { id: 'first_episode', title: 'Первая серия', description: 'Досмотреть первую серию до конца', category: 'watch', rarity: 'common', icon: 'play', value: ep, target: 1 },
    { id: 'episodes_25', title: 'Втянулся', description: 'Посмотреть 25 серий аниме', category: 'watch', rarity: 'common', icon: 'flame', value: ep, target: 25 },
    { id: 'episodes_100', title: 'Сотня серий', description: 'Посмотреть 100 серий аниме', category: 'watch', rarity: 'rare', icon: 'star', value: ep, target: 100 },
    { id: 'episodes_500', title: 'Живая легенда', description: 'Посмотреть 500 серий аниме', category: 'watch', rarity: 'legendary', icon: 'crown', value: ep, target: 500 },
    { id: 'watch_hours_50', title: '50 часов в эфире', description: 'Набрать 50 часов просмотра', category: 'watch', rarity: 'rare', icon: 'clock', value: hours, target: 50 },
    { id: 'marathon_day', title: 'Марафонец', description: 'Посмотреть 5+ серий за один день', category: 'watch', rarity: 'rare', icon: 'bolt', value: maxDay, target: 5 },
    { id: 'night_owl', title: 'Ночной дозор', description: 'Досмотреть серию ночью (01:00–05:00 МСК)', category: 'watch', rarity: 'rare', icon: 'moon', value: night, target: 1 },
    { id: 'streak_3', title: 'В ритме', description: 'Смотреть аниме 3 дня подряд', category: 'watch', rarity: 'common', icon: 'streak', value: bestStreak, target: 3 },
    { id: 'streak_7', title: 'Неделя без пауз', description: 'Смотреть аниме 7 дней подряд', category: 'watch', rarity: 'epic', icon: 'streak', value: bestStreak, target: 7 },
    { id: 'streak_30', title: 'Железный ритм', description: 'Смотреть аниме 30 дней подряд', category: 'watch', rarity: 'legendary', icon: 'streak', value: bestStreak, target: 30 },
    { id: 'first_completed', title: 'Первый финал', description: 'Завершить первый тайтл в «Моё»', category: 'collection', rarity: 'common', icon: 'check', value: completed, target: 1 },
    { id: 'completed_10', title: 'Мастер финалов', description: 'Завершить 10 тайтлов', category: 'collection', rarity: 'epic', icon: 'trophy', value: completed, target: 10 },
    { id: 'collector_25', title: 'Коллекционер', description: 'Собрать 25 тайтлов в «Моё»', category: 'collection', rarity: 'rare', icon: 'bookmark', value: favs, target: 25 },
    { id: 'first_comment', title: 'Голос зала', description: 'Оставить первый комментарий', category: 'social', rarity: 'common', icon: 'chat', value: commentsCount, target: 1 },
    { id: 'critic_10', title: 'Критик', description: 'Оценить 10 разных тайтлов', category: 'social', rarity: 'rare', icon: 'heart', value: ratingsCount, target: 10 },
    { id: 'top_10', title: 'Элита AniPulse', description: 'Войти в Топ-10 зрителей (от 10 серий)', category: 'loyalty', rarity: 'epic', icon: 'medal', value: (allTimeRank > 0 && allTimeRank <= 10 && ep >= 10) ? 1 : 0, target: 1 },
    { id: 'patron', title: 'Хранитель AniPulse', description: 'Поддержать проект и помочь оплатить серверы', category: 'loyalty', rarity: 'legendary', icon: 'patron', value: isPatron ? 1 : 0, target: 1 },
  ];

  const achievements = defs.map(d => ({
    id: d.id,
    title: d.title,
    description: d.description,
    category: d.category,
    rarity: d.rarity,
    icon: d.icon,
    progress: earned.includes(d.id) ? d.target : Math.min(d.value, d.target),
    target: d.target,
    unlocked: earned.includes(d.id) || d.value >= d.target,
  }));
  const achievementsUnlocked = achievements.filter(a => a.unlocked).length;
  return { achievements, achievementsUnlocked, achievementsTotal: achievements.length };
}

function rememberAchievements(entry, stats, extras) {
  const earned = entry.earnedAchievements || [];
  const result = computeUserAchievements(stats, extras, earned);
  entry.earnedAchievements = result.achievements.filter(a => a.unlocked).map(a => a.id);
  return result;
}

function achievementSnapshot(syncDb, userId, stats, extras) {
  syncDb.users ||= {};
  const entry = syncDb.users[userId] || {};
  const previousCount = entry.earnedAchievements?.length || 0;
  const result = rememberAchievements(entry, stats, extras);
  if (entry.earnedAchievements.length > previousCount) {
    syncDb.users[userId] = entry;
    saveJson(SYNC_FILE, syncDb);
    flushSyncStore();
  }
  return result;
}

function rememberAchievement(userId, id) {
  const syncDb = loadJson(SYNC_FILE, { users: {} });
  syncDb.users ||= {};
  const entry = syncDb.users[userId] ||= {};
  const earned = entry.earnedAchievements ||= [];
  if (earned.includes(id)) return;
  earned.push(id);
  saveJson(SYNC_FILE, syncDb);
  flushSyncStore();
}

function countUserSocialActivity(userId, commentsMap, ratingsMap) {
  const comments = commentsMap || loadJson(COMMENTS_FILE, {});
  const ratings = ratingsMap || loadJson(RATINGS_FILE, {});
  const commentsCount = Object.values(comments).reduce((a, list) => a + list.filter(c => c.userId === userId).length, 0);
  const ratingsCount = Object.values(ratings).filter(v => v[userId] != null).length;
  return { commentsCount, ratingsCount };
}

let leaderboardCache = { all: { exp: 0, data: null }, month: { exp: 0, data: null }, week: { exp: 0, data: null } };

function clearLeaderboardCache() {
  leaderboardCache = { all: { exp: 0, data: null }, month: { exp: 0, data: null }, week: { exp: 0, data: null } };
}

function generateLeaderboard(period = 'all') {
  const p = normalizeLeaderboardPeriod(period);
  const syncDb = loadJson(SYNC_FILE, { users: {} });
  const usersDb = loadUsers().users || [];
  const userMap = new Map();
  for (const u of usersDb) {
    if (u && u.id && !isBanned(u) && !u.banned) {
      userMap.set(String(u.id), u);
    }
  }

  const list = [];
  for (const [userIdStr, entry] of Object.entries(syncDb.users || {})) {
    const user = userMap.get(userIdStr);
    if (!user) continue;
    const stats = calculateUserStats(user.id, entry, { period: p });
    if (stats.episodesWatched > 0 || (p === 'all' && stats.watchMinutes > 0)) {
      const av = avatarOf(user);
      list.push({
        userId: user.id,
        nick: user.nick,
        avatar: av,
        avatarRev: av === -1 ? (user.avatarRev || 0) : 0,
        avatarCustom: av === -1,
        episodesWatched: stats.episodesWatched,
        watchHours: stats.watchHours,
        watchMinutes: stats.watchMinutes,
        completedTitles: stats.completedTitles,
        level: stats.level,
        levelTitle: stats.levelTitle,
        badge: stats.badge,
        streakDays: stats.streakDays,
        supporter: supporterCompactInfo(user),
      });
    }
  }

  list.sort((a, b) => b.episodesWatched - a.episodesWatched || b.watchMinutes - a.watchMinutes);

  for (let i = 0; i < list.length; i++) {
    list[i].rank = i + 1;
  }

  return list;
}

function getLeaderboardData(period = 'all') {
  const p = normalizeLeaderboardPeriod(period);
  const now = Date.now();
  const bucket = leaderboardCache[p];
  if (bucket && bucket.data && bucket.exp > now) {
    return bucket.data;
  }
  const allRanked = generateLeaderboard(p);
  leaderboardCache[p] = {
    exp: now + 60 * 1000,
    data: allRanked,
  };
  return allRanked;
}

async function handleLeaderboard(req, res) {
  const currentUser = authUser(req);
  const periodMatch = String(req.url || '').match(/[?&]period=(all|month|week)\b/);
  const period = normalizeLeaderboardPeriod(periodMatch ? periodMatch[1] : 'all');
  const allRanked = getLeaderboardData(period);
  const top50 = allRanked.slice(0, 50);

  let myRank = null;
  if (currentUser && !isBanned(currentUser) && !currentUser.banned) {
    const found = allRanked.find(x => x.userId === currentUser.id);
    if (found) {
      myRank = found;
    } else {
      const syncDb = loadJson(SYNC_FILE, { users: {} });
      const stats = calculateUserStats(currentUser.id, syncDb.users && syncDb.users[currentUser.id], { period });
      const av = avatarOf(currentUser);
      myRank = {
        rank: 0,
        userId: currentUser.id,
        nick: currentUser.nick,
        avatar: av,
        avatarRev: av === -1 ? (currentUser.avatarRev || 0) : 0,
        avatarCustom: av === -1,
        episodesWatched: stats.episodesWatched,
        watchHours: stats.watchHours,
        watchMinutes: stats.watchMinutes,
        completedTitles: stats.completedTitles,
        level: stats.level,
        levelTitle: stats.levelTitle,
        badge: stats.badge,
        streakDays: stats.streakDays,
        supporter: supporterCompactInfo(currentUser),
      };
    }
  }

  return jsonRes(res, 200, {
    period,
    leaderboard: top50,
    totalParticipants: allRanked.length,
    myRank,
  });
}

async function handleMyStats(req, res) {
  const currentUser = authUser(req);
  if (!currentUser) return jsonRes(res, 401, { error: 'auth' });
  const syncDb = loadJson(SYNC_FILE, { users: {} });
  const entry = syncDb.users && syncDb.users[currentUser.id];
  const stats = calculateUserStats(currentUser.id, entry, { period: 'all' });
  const allRanked = getLeaderboardData('all');
  const rankEntry = allRanked.find(x => x.userId === currentUser.id);
  const rank = rankEntry ? rankEntry.rank : 0;
  const av = avatarOf(currentUser);
  const { commentsCount, ratingsCount } = countUserSocialActivity(currentUser.id);
  const supporter = supporterPublicInfo(currentUser);
  const ach = achievementSnapshot(syncDb, currentUser.id, stats, {
    commentsCount, ratingsCount, allTimeRank: rankEntry ? rankEntry.rank : 0, isPatron: supporter.active,
  });

  return jsonRes(res, 200, {
    userId: currentUser.id,
    nick: currentUser.nick,
    avatar: av,
    avatarRev: av === -1 ? (currentUser.avatarRev || 0) : 0,
    avatarCustom: av === -1,
    rank,
    totalParticipants: allRanked.length,
    commentsCount,
    ratingsCount,
    supporter,
    ...stats,
    ...ach,
  });
}

function blocksDb() { return loadJson(BLOCKS_FILE, {}); }
function blockedIds(db, userId) { return (db[String(userId)] || []).map(Number); }
function hasBlocked(db, userId, targetId) { return blockedIds(db, userId).includes(Number(targetId)); }
function blockedEither(db, a, b) { return hasBlocked(db, a, b) || hasBlocked(db, b, a); }
function bilateralHiddenIds(db, viewerId) {
  const hidden = new Set(blockedIds(db, viewerId));
  for (const [otherId, ids] of Object.entries(db)) {
    if ((ids || []).map(Number).includes(Number(viewerId))) hidden.add(Number(otherId));
  }
  return hidden;
}
function userIdByNick(nick) {
  const u = loadUsers().users.find(x => x.nick && x.nick.toLowerCase() === String(nick || '').toLowerCase());
  return u ? u.id : null;
}

function deleteAccountData(user) {
  const db = loadUsers();
  db.users = db.users.filter(u => u.id !== user.id);

  const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
  chat.messages = chat.messages.filter(m => m.userId !== user.id);
  for (const message of chat.messages) {
    if (message.replyTo && (
      Number(message.replyTo.userId) === user.id ||
      String(message.replyTo.nick || '').toLowerCase() === String(user.nick).toLowerCase()
    )) {
      message.replyTo.userId = null;
      message.replyTo.nick = 'Удалённый аккаунт';
      message.replyTo.text = 'Сообщение удалено';
    }
  }
  saveJson(CHAT_FILE, chat);

  const comments = loadJson(COMMENTS_FILE, {});
  for (const key of Object.keys(comments)) comments[key] = comments[key].filter(c => c.userId !== user.id);
  saveJson(COMMENTS_FILE, comments);

  const ratings = loadJson(RATINGS_FILE, {});
  for (const votes of Object.values(ratings)) delete votes[user.id];
  saveJson(RATINGS_FILE, ratings);

  const dms = loadJson(DM_FILE, { seq: 0, threads: {}, lastRead: {} });
  for (const key of Object.keys(dms.threads || {})) {
    if (key.split(':').map(Number).includes(user.id)) { delete dms.threads[key]; delete dms.lastRead[key]; }
  }
  saveJson(DM_FILE, dms);

  const friends = friendsDb(); delete friends[user.id];
  for (const value of Object.values(friends)) {
    value.friends = (value.friends || []).filter(id => Number(id) !== user.id);
    value.incoming = (value.incoming || []).filter(id => Number(id) !== user.id);
  }
  saveJson(FRIENDS_FILE, friends);

  const notifications = loadJson(NOTIF_FILE, { seq: 0, byUser: {} });
  delete notifications.byUser[user.id];
  for (const ownerId of Object.keys(notifications.byUser)) {
    notifications.byUser[ownerId] = (notifications.byUser[ownerId] || []).filter(n =>
      (n && n.type === 'system') || (
        Number(n.fromUserId) !== user.id &&
        String(n.from || '').toLowerCase() !== String(user.nick).toLowerCase()
      )
    );
  }
  saveJson(NOTIF_FILE, notifications);

  const blocks = blocksDb(); delete blocks[user.id];
  for (const key of Object.keys(blocks)) blocks[key] = blockedIds(blocks, key).filter(id => id !== user.id);
  saveJson(BLOCKS_FILE, blocks);

  const sync = loadJson(SYNC_FILE, { users: {} });
  if (sync.users) delete sync.users[user.id];
  saveJson(SYNC_FILE, sync);
  flushSyncStore();
  analyticsStore.anonymizeUser(ANALYTICS_FILE, user.id);

  const reports = loadReports();
  for (const r of reports.items) {
    if (r.reporterId === user.id) { r.reporterId = null; r.reporterNick = 'Удалённый аккаунт'; }
    const targetsUser = reportedUserId(r) === user.id ||
      (r.targetNick && r.targetNick.toLowerCase() === String(user.nick).toLowerCase());
    if (targetsUser) {
      r.targetUserId = null;
      r.targetNick = 'Удалённый аккаунт';
      if (String(r.targetId || '').toLowerCase() === String(user.nick).toLowerCase()) {
        r.targetId = 'Удалённый аккаунт';
      }
      if (r.snapshot) {
        r.snapshot.userId = null;
        if (String(r.snapshot.nick || '').toLowerCase() === String(user.nick).toLowerCase()) {
          r.snapshot.nick = 'Удалённый аккаунт';
        }
        if (String(r.snapshot.from || '').toLowerCase() === String(user.nick).toLowerCase()) {
          r.snapshot.from = 'Удалённый аккаунт';
        }
        if (String(r.snapshot.to || '').toLowerCase() === String(user.nick).toLowerCase()) {
          r.snapshot.to = 'Удалённый аккаунт';
        }
      }
    }
    if (String(r.resolvedBy || '').toLowerCase() === String(user.nick).toLowerCase()) {
      r.resolvedBy = 'Удалённый аккаунт';
    }
  }
  saveJson(REPORTS_FILE, reports);

  const oauth = oauthStateAll();
  for (const key of Object.keys(oauth.codes)) {
    if (Number(oauth.codes[key]?.userId) === user.id) delete oauth.codes[key];
  }
  oauthStateSweepSave(oauth);
  lastSeenMem.delete(user.id);
  for (const key of [...userActionHits.keys()]) if (key.endsWith(':' + user.id)) userActionHits.delete(key);

  // Save the account removal last. If cleanup of any auxiliary store fails, the
  // token remains usable so the user can retry instead of being left half-deleted.
  saveUsers(db);
  clearLeaderboardCache();
  try { fs.unlinkSync(`${AVATARS_DIR}/${user.id}.img`); } catch (_) {}
}
// ===== Соцчасть v2: уведомления, @упоминания, ЛС =====
const NOTIF_FILE = dataPath('notifications.json');
const DM_FILE = dataPath('dms.json');

function addNotification(toUserId, notif) {
  const all = loadJson(NOTIF_FILE, { seq: 0, byUser: {} });
  notif.id = ++all.seq;
  notif.at = Date.now();
  const list = all.byUser[toUserId] || [];
  list.push(notif);
  all.byUser[toUserId] = list.slice(-100);
  saveJson(NOTIF_FILE, all);
}

function removeInteractionNotifications(a, b) {
  const all = loadJson(NOTIF_FILE, { seq: 0, byUser: {} });
  const users = loadUsers().users;
  const senderId = n => Number(n.fromUserId)
    || users.find(u => u.nick && u.nick.toLowerCase() === String(n.from || '').toLowerCase())?.id
    || 0;
  for (const [ownerId, otherId] of [[a, b], [b, a]]) {
    const list = all.byUser[ownerId] || [];
    all.byUser[ownerId] = list.filter(n =>
      n.type === 'system' || senderId(n) !== Number(otherId)
    );
  }
  saveJson(NOTIF_FILE, all);
}

// Разбирает @ники в тексте и шлёт уведомления существующим пользователям.
function notifyMentions(text, fromUser, source) {
  const nicks = [...new Set((text.match(/@[\w.-]{2,24}/g) || []).map(s => s.slice(1).toLowerCase()))];
  if (!nicks.length) return;
  const users = loadUsers().users;
  const blocks = blocksDb();
  for (const n of nicks) {
    const u = users.find(x => x.nick && x.nick.toLowerCase() === n);
    if (!u || u.id === fromUser.id || isBanned(u) || blockedEither(blocks, u.id, fromUser.id)) continue;
    addNotification(u.id, {
      type: 'mention', from: fromUser.nick, fromUserId: fromUser.id,
      text: String(text).slice(0, 200), source,
    });
  }
}

async function handleNotifications(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  const all = loadJson(NOTIF_FILE, { seq: 0, byUser: {} });
  const list = all.byUser[user.id] || [];
  if (req.method === 'POST' && req.url.startsWith('/alapi/notifications/read')) {
    list.forEach(n => { n.read = true; });
    all.byUser[user.id] = list;
    saveJson(NOTIF_FILE, all);
    return jsonRes(res, 200, { ok: true });
  }
  if (req.method === 'GET') {
    const after = Number((req.url.match(/[?&]after=(\d+)/) || [])[1] || 0);
    const users = loadUsers().users;
    const blocks = blocksDb();
    const visible = list.filter(n => {
      if (n.type === 'system') return true;
      const fromUserId = Number(n.fromUserId)
        || users.find(u => u.nick && u.nick.toLowerCase() === String(n.from || '').toLowerCase())?.id
        || 0;
      return !fromUserId || !blockedEither(blocks, user.id, fromUserId);
    });
    return jsonRes(res, 200, visible.filter(n => n.id > after).slice(-50));
  }
  jsonRes(res, 405, { error: 'method' });
}

function dmKey(a, b) { return [a, b].sort((x, y) => x - y).join(':'); }

async function handleDm(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы писать ЛС' });
    if (user.emailVerified === false) return jsonRes(res, 403, { error: 'Подтвердите почту: Профиль → код из письма' });
  // ВАЖНО: в POST-ветке файл читается ЗАНОВО после await readBody — снапшот,
  // взятый до await, затирал бы параллельные записи (lost update + дубли id).
  if (req.method === 'GET' && req.url.startsWith('/alapi/dm/list')) {
    const all = loadJson(DM_FILE, { seq: 0, threads: {}, lastRead: {} });
    const users = loadUsers().users;
    const blocks = blocksDb();
    const friendIds = new Set(friendsOf(friendsDb(), user.id).friends.map(Number));
    const out = [];
    for (const [key, msgs] of Object.entries(all.threads)) {
      const ids = key.split(':').map(Number);
      if (!ids.includes(user.id) || !msgs.length) continue;
      const otherId = ids[0] === user.id ? ids[1] : ids[0];
      if (blockedEither(blocks, user.id, otherId)) continue;
      const other = users.find(u => u.id === otherId);
      const last = msgs[msgs.length - 1];
      const lastRead = (all.lastRead[key] || {})[user.id] || 0;
      out.push({
        withUserId: other ? other.id : 0,
        withNick: other ? other.nick : '?',
        withAvatar: other ? avatarOf(other) : 0,
        withAvatarRev: other ? (other.avatarRev || 0) : 0,
        withOnline: other && friendIds.has(otherId) ? isOnline(other) : false,
        lastText: last.text, lastAt: last.at,
        unread: msgs.filter(m => m.id > lastRead && m.from !== user.nick).length,
      });
    }
    out.sort((a, b) => b.lastAt - a.lastAt);
    return jsonRes(res, 200, out);
  }
  if (req.method === 'GET') {
    const all = loadJson(DM_FILE, { seq: 0, threads: {}, lastRead: {} });
    const withNick = safeDecodeURIComponent((req.url.match(/[?&]with=([^&]+)/) || [])[1] || '');
    const other = loadUsers().users.find(u => u.nick && u.nick.toLowerCase() === withNick.toLowerCase());
    if (!other) return jsonRes(res, 404, { error: 'Пользователь не найден' });
    if (blockedEither(blocksDb(), user.id, other.id)) return jsonRes(res, 403, { error: 'Переписка недоступна: один из вас заблокировал другого' });
    const after = Number((req.url.match(/[?&]after=(\d+)/) || [])[1] || 0);
    const key = dmKey(user.id, other.id);
    const msgs = (all.threads[key] || []).filter(m => m.id > after).slice(-100)
      .map(m => ({ ...m, fromAvatar: avatarOf(m.from && m.from.toLowerCase() === user.nick.toLowerCase() ? user : other) }));
    const lr = all.lastRead[key] || {};
    const maxId = (all.threads[key] || []).reduce((a, m) => Math.max(a, m.id), 0);
    if ((lr[user.id] || 0) < maxId) { lr[user.id] = maxId; all.lastRead[key] = lr; saveJson(DM_FILE, all); }
    return jsonRes(res, 200, msgs);
  }
  if (req.method === 'POST') {
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    const b = await readBody(req);
    const toNick = sanitizeText(b && b.to, 24);
    let text = sanitizeText(b && b.text, 500);
    if (!toNick || !text) return jsonRes(res, 400, { error: 'Пустое сообщение' });
    if (hasViolence(text)) return jsonRes(res, 400, { error: 'Сообщение нарушает правила и не отправлено' });
    text = filterProfanity(text);
    if (tooMany(userActionHits, 'dm:' + user.id, 10, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро — до 10 ЛС в минуту' });
    const other = loadUsers().users.find(u => u.nick && u.nick.toLowerCase() === toNick.toLowerCase());
    if (!other) return jsonRes(res, 404, { error: 'Пользователь не найден' });
    if (other.id === user.id) return jsonRes(res, 400, { error: 'Нельзя писать себе' });
    if (isBanned(other)) return jsonRes(res, 403, { error: 'Аккаунт получателя временно недоступен' });
    if (blockedEither(blocksDb(), user.id, other.id)) return jsonRes(res, 403, { error: 'Переписка недоступна: один из вас заблокировал другого' });
    const all = loadJson(DM_FILE, { seq: 0, threads: {}, lastRead: {} });
    const key = dmKey(user.id, other.id);
    const msg = { id: ++all.seq, from: user.nick, fromAvatar: avatarOf(user), to: other.nick, text, at: Date.now() };
    const list = all.threads[key] || [];
    list.push(msg);
    all.threads[key] = list.slice(-500);
    saveJson(DM_FILE, all);
    addNotification(other.id, {
      type: 'dm', from: user.nick, fromUserId: user.id, text: String(text).slice(0, 200),
    });
    return jsonRes(res, 200, msg);
  }
  jsonRes(res, 405, { error: 'method' });
}
// ===== конец соцчасти v2 =====

// ===== Соцчасть v3: онлайн-статус, публичная карточка, профиль, друзья =====
const FRIENDS_FILE = dataPath('friends.json');
const ONLINE_MS = 2 * 60 * 1000; // активность за 2 минуты = онлайн

// Отметка активности в памяти с периодическим сбросом на диск (раз в 5 мин),
// чтобы не вызывать синхронный saveUsers() по каждому онлайн-пользователю каждую минуту.
const lastSeenMem = new Map();
const lastSeenDirty = new Map();
function touchLastSeen(user) {
  const now = Date.now();
  if (lastSeenMem.size > 5000) {
    for (const [id, t] of lastSeenMem) { if (t < now - ONLINE_MS) lastSeenMem.delete(id); }
  }
  if ((lastSeenMem.get(user.id) || 0) > now - 60 * 1000) return;
  lastSeenMem.set(user.id, now);
  lastSeenDirty.set(user.id, now);
}
function flushLastSeenToUsers() {
  if (lastSeenDirty.size === 0) return;
  const pending = new Map(lastSeenDirty);
  lastSeenDirty.clear();
  try {
    const db = loadUsers();
    let changed = false;
    for (const u of db.users) {
      const ts = pending.get(u.id);
      if (ts && ts > (u.lastSeen || 0)) {
        u.lastSeen = ts;
        changed = true;
      }
    }
    if (changed) saveUsers(db);
  } catch (e) {
    console.error('lastSeen flush failed:', e.message);
  }
}

function isOnline(u) {
  const seen = Math.max(Number(u.lastSeen) || 0, Number(lastSeenMem.get(u.id)) || 0);
  return seen > Date.now() - ONLINE_MS;
}

function friendsDb() { return loadJson(FRIENDS_FILE, {}); }
function friendsOf(db, id) { return db[id] || (db[id] = { friends: [], incoming: [] }); }

function syncStatsForUser(userId, fallbackStats, syncDb = null) {
  const store = syncDb || loadJson(SYNC_FILE, { users: {} });
  const entry = store.users && store.users[userId];
  const hasSyncRecords = !!(entry && (
    Object.keys(entry.progress || {}).length > 0
    || Object.keys(entry.favorites || {}).length > 0
  ));
  if (!hasSyncRecords) return fallbackStats || null;
  const s = calculateUserStats(userId, entry);
  return {
    watchedEpisodes: s.episodesWatched,
    watchMinutes: s.watchMinutes,
    startedTitles: s.startedTitles,
    favoritesCount: s.favoritesCount,
  };
}

function publicUser(u, { showPresence = false, syncDb = null } = {}) {
  const banned = isBanned(u);
  return {
    userId: u.id, nick: u.nick, avatar: banned ? 0 : avatarOf(u),
    avatarRev: banned ? 0 : (u.avatarRev || 0), bio: banned ? '' : (u.bio || ''),
    createdAt: u.createdAt || null, lastSeen: null, online: showPresence && !banned && isOnline(u),
    favoriteGenre: banned ? null : (u.favoriteGenre || null),
    stats: banned ? null : syncStatsForUser(u.id, u.stats, syncDb),
    supporter: banned ? { active: false, frame: 'none' } : supporterCompactInfo(u),
    restricted: banned,
  };
}

async function handleUserCard(req, res) {
  if (tooMany(proxyIpHits, 'user-card:' + clientIp(req), 60, 60 * 1000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const nick = safeDecodeURIComponent((req.url.match(/[?&]nick=([^&]+)/) || [])[1] || '');
  if (!nick) return jsonRes(res, 404, { error: 'Пользователь не найден' });
  const db = loadUsers();
  const u = db.users.find(x => x.nick && x.nick.toLowerCase() === nick.toLowerCase());
  if (!u) return jsonRes(res, 404, { error: 'Пользователь не найден' });
  const me = authUser(req);
  const blocks = blocksDb();
  if (me && me.id !== u.id && blockedEither(blocks, me.id, u.id)) {
    return jsonRes(res, 200, {
      userId: u.id,
      nick: u.nick,
      avatar: 0,
      avatarRev: 0,
      bio: '',
      lastSeen: null,
      online: false,
      friendState: 'none',
      blocked: hasBlocked(blocks, me.id, u.id),
      blockedByTarget: hasBlocked(blocks, u.id, me.id),
      restricted: true,
    });
  }
  let areFriends = false;
  if (me && me.id !== u.id) {
    const fdb = friendsDb();
    areFriends = friendsOf(fdb, me.id).friends.includes(u.id);
  }
  const syncDb = loadJson(SYNC_FILE, { users: {} });
  const out = publicUser(u, { showPresence: !!me && (me.id === u.id || areFriends), syncDb });
  // отношения с запрашивающим
  if (me && me.id !== u.id) {
    const fdb = friendsDb();
    const mine = friendsOf(fdb, me.id), theirs = friendsOf(fdb, u.id);
    out.friendState = mine.friends.includes(u.id) ? 'friends'
      : mine.incoming.includes(u.id) ? 'incoming'
      : theirs.incoming.includes(me.id) ? 'outgoing' : 'none';
    out.blocked = false;
    out.blockedByTarget = false;
  } else if (me) out.friendState = 'self';
  if (out.restricted) return jsonRes(res, 200, out);

  const activity = countUserSocialActivity(u.id);
  const stats = calculateUserStats(u.id, syncDb.users?.[u.id]);
  const effectiveLevel = stats.allTimeEpisodesWatched > 0
    ? { level: stats.level, title: stats.levelTitle, badge: stats.badge }
    : getLevelInfo(Number(out.stats?.watchedEpisodes) || 0);
  const rank = getLeaderboardData('all').find(x => x.userId === u.id)?.rank || 0;
  const achievements = computeUserAchievements(
    stats,
    { ...activity, allTimeRank: rank, isPatron: supporterPublicInfo(u).active },
    syncDb.users?.[u.id]?.earnedAchievements || [],
  );
  return jsonRes(res, 200, {
    ...out,
    ...activity,
    level: effectiveLevel.level,
    levelTitle: effectiveLevel.title,
    badge: effectiveLevel.badge,
    rank,
    streakDays: stats.streakDays,
    bestStreakDays: stats.bestStreakDays,
    ...achievements,
  });
}

async function handleProfileUpdate(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'profile:' + user.id, 20, 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
  const b = await readBody(req);
  const db = loadUsers();
  const u = db.users.find(x => x.id === user.id);
  if (!u) return jsonRes(res, 404, { error: 'user' });
  if (b && typeof b.bio === 'string') {
    if (user.emailVerified === false) {
      return jsonRes(res, 403, { error: 'Подтвердите почту, чтобы редактировать описание профиля' });
    }
    u.bio = sanitizeText(b.bio, 200);
  }
  if (b && typeof b.favoriteGenre === 'string') u.favoriteGenre = sanitizeText(b.favoriteGenre, 40);
  const derivedStats = syncStatsForUser(user.id, null);
  if (derivedStats) u.stats = derivedStats;
  saveUsers(db);
  return jsonRes(res, 200, { ok: true });
}

async function handleProfileSupporter(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'supporter:' + user.id, 30, 60 * 1000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const b = await readBody(req);
  const result = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return { status: 404, body: { error: 'user' } };
    const current = supporterPublicInfo(u);
    if (b && b.frame !== undefined) {
      if (!current.active) {
        return { status: 403, body: { error: 'Рамка аватара доступна со статусом «Хранитель»' } };
      }
      const frame = normalizeSupporterFrame(b.frame);
      if (!frame) return { status: 400, body: { error: 'Неизвестная рамка' } };
      u.supporterFrame = frame;
    }
    if (b && b.accentTheme !== undefined) {
      const accent = normalizeAccentTheme(b.accentTheme);
      if (!accent) return { status: 400, body: { error: 'Неизвестная цветовая тема' } };
      if (accent !== 'default' && !current.plusActive) {
        return { status: 403, body: { error: 'Цветовые палитры и OLED Black доступны со статусом «Хранитель»' } };
      }
      u.accentTheme = accent;
    }
    if (b && b.bannerPreset !== undefined) {
      const preset = normalizeBannerPreset(b.bannerPreset);
      if (!preset) return { status: 400, body: { error: 'Неизвестная обложка профиля' } };
      if (preset !== 'none' && !current.plusActive) {
        return { status: 403, body: { error: 'Обложка профиля доступна со статусом «Хранитель»' } };
      }
      if (preset === 'custom' && !u.customBanner) {
        return { status: 400, body: { error: 'Сначала загрузите свою обложку профиля' } };
      }
      u.bannerPreset = preset;
    }
    if (b && typeof b.hideName === 'boolean') {
      u.supporterHideName = b.hideName;
    }
    if (b && typeof b.tgPushEnabled === 'boolean') {
      u.telegramPushEnabled = b.tgPushEnabled;
    }
    if (b && typeof b.tgDubFilter === 'string') {
      u.telegramDubFilter = sanitizeText(b.tgDubFilter, 60);
    }
    saveUsers(db);
    clearLeaderboardCache();
    return { status: 200, body: { ok: true, supporter: supporterPublicInfo(u) } };
  });
  return jsonRes(res, result.status, result.body);
}

async function handleDonateConfig(req, res) {
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(proxyIpHits, 'donate-cfg:' + clientIp(req), 120, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const users = loadUsersReadOnly().users || [];
  const donationsDb = loadJsonReadOnly(DONATIONS_FILE, { operations: {}, history: [] });
  const monthlyGoalRub = Number(process.env.ANIPULSE_MONTHLY_GOAL_RUB) || undefined;
  const summary = buildDonateSummary(users, donationsDb, { avatarOf, isBanned, monthlyGoalRub });
  res.setHeader('Cache-Control', 'no-store');
  return jsonRes(res, 200, {
    yoomoneyReceiver: YOOMONEY_RECEIVER,
    boostyUrl: BOOSTY_URL,
    ...summary,
  });
}

/**
 * Клиентская POST-форма на https://yoomoney.ru/quickpay/confirm:
 * отправка идёт прямо из браузера пользователя с его IP и сессией ЮMoney,
 * чтобы антифрод ЮMoney не отдавал пустой блок «Откуда» на серверный requestId.
 */
async function handleDonatePay(req, res) {
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(proxyIpHits, 'ym-pay:' + clientIp(req), 25, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const parsed = new URL(req.url, 'http://local');
  const rawSum = Number(parsed.searchParams.get('sum') || '250');
  const rawType = parsed.searchParams.get('type') || 'AC';
  const rawPlan = String(parsed.searchParams.get('plan') || '').trim().toLowerCase();
  const knownPlan = normalizePlusPlan(rawPlan);
  const isPatronMode = rawPlan === 'don';
  const rawUid = Number(parsed.searchParams.get('uid') || '0');
  const authed = authUser(req);
  // Защита от подмены получателя внешней ссылкой ?uid=<чужой_id>:
  // если пользователь авторизован, приоритет всегда у его собственного аккаунта.
  const effectiveUid = (authed && Number.isSafeInteger(authed.id) && authed.id > 0)
    ? authed.id
    : (Number.isSafeInteger(rawUid) && rawUid > 0 ? rawUid : 0);
  const targetUser = effectiveUid > 0 ? loadUsersReadOnly()._byId.get(effectiveUid) : null;

  const successOrigin = isTrustedEdgeProxy(req) ? EDGE_RELAY_ORIGIN : 'https://anipulsetv.ru';
  const successSuffix = knownPlan ? `?paid=1&plan=${knownPlan.id}` : (isPatronMode ? '?paid=1&plan=don' : '?paid=1');
  const params = buildYooMoneyQuickpayParams({
    receiver: YOOMONEY_RECEIVER,
    amountRub: knownPlan ? knownPlan.rub : rawSum,
    paymentType: rawType,
    userId: effectiveUid,
    plan: knownPlan ? knownPlan.id : (isPatronMode ? 'don' : ''),
    successUrl: `${successOrigin}/support${successSuffix}`,
  });

  const hiddenInputs = Array.from(params.entries())
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join('\n    ');
  const sumLabel = escapeHtml(params.get('sum') || '250');
  const recipientLine = targetUser && targetUser.nick
    ? knownPlan
      ? `<p style="font-size:13px;color:#d6d2e4;margin:0 0 14px">Статус <strong>«Хранитель» (${escapeHtml(knownPlan.label)})</strong> будет активирован на аккаунте <strong>${escapeHtml(targetUser.nick)}</strong>.</p>`
      : `<p style="font-size:13px;color:#d6d2e4;margin:0 0 14px">Статус <strong>«Хранитель»</strong> будет зачислен аккаунту <strong>${escapeHtml(targetUser.nick)}</strong>.</p>`
    : '';

  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Переход к оплате ЮMoney — AniPulse</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#08080d;color:#f4f2f9;font-family:system-ui,-apple-system,sans-serif;padding:24px}
    .card{max-width:420px;width:100%;background:#12121b;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:24px;text-align:center}
    h1{font-size:18px;margin:0 0 8px}
    p{font-size:14px;color:#a7a3b8;margin:0 0 18px;line-height:1.45}
    button{width:100%;height:46px;border:0;border-radius:10px;background:#ff4d8d;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
  </style>
</head>
<body>
  <div class="card">
    <h1>Переход в ЮMoney</h1>
    <p>Открываем защищённую форму перевода на ${sumLabel}&nbsp;₽…</p>
    ${recipientLine}
    <form id="ym" method="POST" action="https://yoomoney.ru/quickpay/confirm" accept-charset="UTF-8">
    ${hiddenInputs}
      <button type="submit">Перейти к оплате — ${sumLabel} ₽</button>
    </form>
  </div>
  <script>document.getElementById('ym').submit();</script>
</body>
</html>`;

  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}

function pushTelegramRelay(payload) {
  if (!EDGE_PROXY_SECRET || !EDGE_RELAY_ORIGIN || !payload) return;
  fetch(`${EDGE_RELAY_ORIGIN}/internal/tg-notify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Anipulse-Edge-Secret': EDGE_PROXY_SECRET,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  }).then(async (r) => {
    if (!r.ok) {
      const msg = await r.text().catch(() => '');
      console.warn('[tg-notify] failed:', r.status, msg.slice(0, 160));
    }
  }).catch((err) => {
    console.warn('[tg-notify] error:', err && err.message);
  });
}

function notifyAdminTelegram(text) {
  if (!text) return;
  pushTelegramRelay({ action: 'admin', text: String(text).slice(0, 3500) });
}

function syncUserTelegramTag(user) {
  if (!user || !(Number(user.telegramId) > 0)) return;
  const info = supporterPublicInfo(user);
  pushTelegramRelay({
    action: 'tag',
    telegramId: Number(user.telegramId),
    tag: isBanned(user) ? '' : info.tgTag,
  });
}

function notifyUserTelegramDm(user, text) {
  if (!user || !(Number(user.telegramId) > 0) || !text) return;
  pushTelegramRelay({
    action: 'dm',
    telegramId: Number(user.telegramId),
    text: String(text).slice(0, 3500),
  });
}

async function maybeGrantStreakTrial(userId, nowMs = Date.now()) {
  let grantedUser = null;
  await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === userId);
    if (!u || isBanned(u) || u.plusTrialUsed) return;
    if (supporterPublicInfo(u, nowMs).plusActive) return;
    applyPlusGrant(u, { days: 3, nowMs, isTrial: true });
    saveUsers(db);
    addNotification(u.id, {
      type: 'system',
      from: 'AniPulse',
      text: '7 дней просмотра подряд! Дарим 3 дня статуса «Хранитель» — попробуйте OLED-тему, баннер профиля, импорт с Shikimori и уведомления в Telegram.',
    });
    grantedUser = { ...u };
  });
  if (grantedUser) {
    syncUserTelegramTag(grantedUser);
    notifyUserTelegramDm(
      grantedUser,
      '7 дней подряд с AniPulse! Подарили 3 дня статуса «Хранитель»: в профиле открылись OLED-тема, цветовые палитры, баннер профиля и уведомления о сериях.',
    );
    return true;
  }
  return false;
}

function notifyAdmins(text, { inApp = true, telegram = true } = {}) {
  if (inApp) {
    try {
      const admins = (loadUsers().users || []).filter(u => u && u.admin && !isBanned(u));
      for (const a of admins) {
        addNotification(a.id, { type: 'system', from: 'AniPulse', text });
      }
    } catch (_) {}
  }
  if (telegram) notifyAdminTelegram(text);
}

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    const n = Number(p);
    if (!/^\d{1,3}$/.test(p) || n < 0 || n > 255) return null;
    out = (out * 256) + n;
  }
  return out >>> 0;
}
function isYooMoneyIp(rawIp) {
  let ip = String(rawIp || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  const v = ipv4ToInt(ip);
  if (v === null) return false;
  // Официальные адреса HTTP-уведомлений ЮMoney:
  // 185.71.76.0/27, 185.71.77.0/27, 77.75.153.0/25, 77.75.154.128/25, 77.75.156.11, 77.75.156.35
  const cidrs = [
    ['185.71.76.0', 27],
    ['185.71.77.0', 27],
    ['77.75.153.0', 25],
    ['77.75.154.128', 25],
    ['77.75.156.11', 32],
    ['77.75.156.35', 32],
  ];
  for (const [netIp, prefix] of cidrs) {
    const base = ipv4ToInt(netIp);
    const mask = prefix === 32 ? 0xffffffff : (~((1 << (32 - prefix)) - 1)) >>> 0;
    if ((v & mask) === (base & mask)) return true;
  }
  return false;
}

let ymRejectAlertAt = 0;
let ymRejectSuppressed = 0;
async function handleYooMoneyWebhook(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(proxyIpHits, 'ym-hook:' + clientIp(req), 60, 60_000)) {
    console.warn('[yoomoney-webhook] rate limited');
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const raw = await readRawBody(req, 32 * 1024);
  if (raw == null) {
    console.warn('[yoomoney-webhook] bad body');
    return jsonRes(res, 400, { error: 'bad body' });
  }
  const params = Object.fromEntries(new URLSearchParams(raw).entries());
  const verified = verifyYooMoneyNotification(params, getYooMoneySecret());
  if (!verified.ok) {
    console.warn('[yoomoney-webhook] rejected:', verified.reason, {
      type: params.notification_type || '',
      op: params.operation_id || '',
      amount: params.amount || '',
      currency: params.currency || '',
      label: params.label || '',
      test: params.test_notification || '',
      keys: Object.keys(params).sort(),
      sha1Len: String(params.sha1_hash || '').length,
    });
    const fromYooMoney = isYooMoneyIp(rawClientIp(req));
    if (
      (verified.reason === 'secret_not_configured' || (fromYooMoney && ['sign_mismatch', 'hash_mismatch'].includes(verified.reason))) &&
      params.amount
    ) {
      const now = Date.now();
      if (now - ymRejectAlertAt >= 15 * 60 * 1000) {
        const cleanAmount = sanitizeText(params.amount, 20);
        const cleanLabel = sanitizeText(params.label, 40) || 'нет';
        const cleanOp = sanitizeText(params.operation_id, 40) || '—';
        const extra = ymRejectSuppressed > 0 ? ` (+${ymRejectSuppressed} скрыто за 15 мин)` : '';
        ymRejectAlertAt = now;
        ymRejectSuppressed = 0;
        notifyAdmins(
          `Внимание: вебхук ЮMoney отклонён (${verified.reason}). Сумма: ${cleanAmount}, метка: ${cleanLabel}, op: ${cleanOp}${extra}`,
          { inApp: false, telegram: true },
        );
      } else {
        ymRejectSuppressed += 1;
      }
    }
    const code = verified.reason === 'secret_not_configured' ? 503 : 403;
    return jsonRes(res, code, { ok: false, reason: verified.reason });
  }
  if (verified.isTest) {
    console.log('[yoomoney-webhook] test notification verified OK', { op: verified.operationId, label: params.label || '' });
    return jsonRes(res, 200, { ok: true, test: true });
  }
  const now = Date.now();
  const creditedAmount = Math.max(verified.amount || 0, verified.withdrawAmount || 0);
  let duplicate = false;
  let grantedUserId = null;
  let grantedNick = '';
  let grantedDays = 0;
  let paymentResult = null;
  let updatedUserSnapshot = null;
  let record = null;

  await withUsersLock(() => {
    const rawDonations = loadJson(DONATIONS_FILE, { operations: {}, history: [] });
    const donationsDb = (rawDonations && typeof rawDonations === 'object' && !Array.isArray(rawDonations))
      ? rawDonations
      : { operations: {}, history: [] };
    if (!donationsDb.operations || typeof donationsDb.operations !== 'object' || Array.isArray(donationsDb.operations)) {
      donationsDb.operations = {};
    }
    if (!Array.isArray(donationsDb.history)) donationsDb.history = [];
    if (verified.operationId && Object.hasOwn(donationsDb.operations, verified.operationId)) {
      duplicate = true;
      return;
    }

    let db = null;
    let targetUser = null;
    if (verified.userId && creditedAmount > 0) {
      db = loadUsers();
      const u = db.users.find(x => x.id === verified.userId);
      if (u && !isBanned(u)) {
        paymentResult = applyVerifiedPayment(u, {
          kind: verified.kind,
          planId: verified.planId,
          amountRub: creditedAmount,
          nowMs: now,
        });
        if (paymentResult.applied) {
          targetUser = u;
          grantedUserId = u.id;
          grantedNick = u.nick || '';
          grantedDays = paymentResult.days || 0;
          updatedUserSnapshot = { ...u };
        }
      }
    }

    // Фиксируем operationId в DONATIONS_FILE ДО записи users.json, чтобы при сбое диска
    // повторный вебхук YooMoney не смог дважды начислить дни Хранителя.
    record = {
      operationId: verified.operationId || `anon_${now}`,
      at: now,
      amount: creditedAmount,
      userId: grantedUserId,
      days: grantedUserId ? grantedDays : 0,
      kind: (paymentResult && paymentResult.kind) || 'keeper',
      planId: verified.planId || null,
      provider: 'yoomoney',
      source: 'yoomoney',
    };
    donationsDb.operations[record.operationId] = { at: now, userId: grantedUserId, amount: creditedAmount, kind: record.kind };
    donationsDb.history.push(record);
    if (donationsDb.history.length > 2000) donationsDb.history = donationsDb.history.slice(-2000);
    saveJson(DONATIONS_FILE, donationsDb);

    if (targetUser && db) {
      saveUsers(db);
      rememberAchievement(targetUser.id, 'patron');
      clearLeaderboardCache();
      const msgText = paymentResult.patronUnlocked
        ? `Спасибо за поддержку серверов! Статус «Хранитель» активирован на ${paymentResult.days} дн. Настройте тему, баннер и Telegram в кабинете.`
        : `Спасибо за поддержку AniPulse! Статус «Хранитель» продлён на ${paymentResult.days} дн.`;
      addNotification(targetUser.id, {
        type: 'system',
        from: 'AniPulse',
        text: msgText,
      });
    }
  });

  if (duplicate) {
    return jsonRes(res, 200, { ok: true, duplicate: true });
  }

  if (updatedUserSnapshot) {
    syncUserTelegramTag(updatedUserSnapshot);
    const dmText = `Спасибо за поддержку серверов! Статус «Хранитель» активен (+${grantedDays} дн.). Тег в @anipulsetv обновлён.`;
    notifyUserTelegramDm(updatedUserSnapshot, dmText);
  }
  console.log('[yoomoney-webhook] processed:', { op: record.operationId, amount: creditedAmount, label: params.label || '', kind: record.kind, grantedUserId, days: record.days });

  const netPart = verified.amount && verified.amount !== creditedAmount ? ` (на счёт ${verified.amount} ₽)` : '';
  const kindTitle = 'Поддержка «Хранитель»';
  const accountLine = grantedUserId
    ? `Аккаунт: ${grantedNick || `id ${grantedUserId}`} (ap_${grantedUserId})\nХранитель: +${record.days} дн.`
    : `Аккаунт: без привязки (гость${params.label ? `, метка: ${params.label}` : ''})`;
  const alertText = [
    `${kindTitle}: +${creditedAmount} ₽${netPart}`,
    accountLine,
    `Операция: ${record.operationId}`,
  ].join('\n');
  notifyAdmins(alertText, { inApp: true, telegram: true });

  return jsonRes(res, 200, { ok: true, grantedUserId, days: record.days, kind: record.kind });
}

async function handleFriends(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Войдите' });
  const db = loadUsers();
  if (req.method === 'GET') {
    const fdb = friendsDb();
    const mine = friendsOf(fdb, user.id);
    const hidden = bilateralHiddenIds(blocksDb(), user.id);
    const toCard = id => {
      const u = db.users.find(x => x.id === id);
      return u && !hidden.has(Number(id)) ? publicUser(u, { showPresence: true }) : null;
    };
    const friends = mine.friends.map(toCard).filter(Boolean)
      .sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));
    const incoming = mine.incoming.map(toCard).filter(Boolean);
    return jsonRes(res, 200, { friends, incoming });
  }
  if (req.method === 'POST') {
    const b = await readBody(req);
    // Файл дружбы читаем ПОСЛЕ await readBody: снапшот, взятый до await,
    // затирал бы параллельные заявки (lost update / односторонняя дружба).
    const fdb = friendsDb();
    const mine = friendsOf(fdb, user.id);
    const nick = sanitizeText(b && b.nick, 24);
    const other = db.users.find(x => x.nick && x.nick.toLowerCase() === nick.toLowerCase());
    if (!other) return jsonRes(res, 404, { error: 'Пользователь не найден' });
    if (other.id === user.id) return jsonRes(res, 400, { error: 'Это вы' });
    const theirs = friendsOf(fdb, other.id);
    const isContactAction = req.url.startsWith('/alapi/friends/add')
      || req.url.startsWith('/alapi/friends/accept');
    if (isContactAction && isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (isContactAction && isBanned(other)) {
      return jsonRes(res, 403, { error: 'Аккаунт пользователя временно недоступен' });
    }
    if (isContactAction && blockedEither(blocksDb(), user.id, other.id)) {
      return jsonRes(res, 403, { error: 'Взаимодействие недоступно из-за блокировки' });
    }
    // Идемпотентное добавление: двойной тап/повторный запрос не плодит дубли в списках.
    const addOnce = (arr, id) => { if (!arr.includes(id)) arr.push(id); };
    if (req.url.startsWith('/alapi/friends/add')) {
      if (mine.friends.includes(other.id)) return jsonRes(res, 200, { state: 'friends' });
      if (mine.incoming.includes(other.id)) {
        // встречная заявка — сразу дружба
        mine.incoming = mine.incoming.filter(i => i !== other.id);
        addOnce(mine.friends, other.id); addOnce(theirs.friends, user.id);
        theirs.incoming = theirs.incoming.filter(i => i !== user.id);
        saveJson(FRIENDS_FILE, fdb);
        addNotification(other.id, {
          type: 'friend_accept', from: user.nick, fromUserId: user.id, text: 'Теперь вы друзья!',
        });
        return jsonRes(res, 200, { state: 'friends' });
      }
      if (!theirs.incoming.includes(user.id)) {
        if (tooMany(userActionHits, 'fr:' + user.id, 10, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро' });
        theirs.incoming.push(user.id);
        saveJson(FRIENDS_FILE, fdb);
        addNotification(other.id, {
          type: 'friend_request', from: user.nick, fromUserId: user.id,
          text: 'Хочет добавить вас в друзья',
        });
      }
      return jsonRes(res, 200, { state: 'outgoing' });
    }
    if (req.url.startsWith('/alapi/friends/accept')) {
      if (!mine.incoming.includes(other.id)) return jsonRes(res, 400, { error: 'Нет заявки' });
      mine.incoming = mine.incoming.filter(i => i !== other.id);
      addOnce(mine.friends, other.id); addOnce(theirs.friends, user.id);
      theirs.incoming = theirs.incoming.filter(i => i !== user.id);
      saveJson(FRIENDS_FILE, fdb);
      addNotification(other.id, {
        type: 'friend_accept', from: user.nick, fromUserId: user.id,
        text: 'Принял(а) вашу заявку — теперь вы друзья!',
      });
      return jsonRes(res, 200, { state: 'friends' });
    }
    if (req.url.startsWith('/alapi/friends/decline')) {
      mine.incoming = mine.incoming.filter(i => i !== other.id);
      saveJson(FRIENDS_FILE, fdb);
      return jsonRes(res, 200, { state: 'none' });
    }
    if (req.url.startsWith('/alapi/friends/remove')) {
      mine.friends = mine.friends.filter(i => i !== other.id);
      theirs.friends = theirs.friends.filter(i => i !== user.id);
      saveJson(FRIENDS_FILE, fdb);
      return jsonRes(res, 200, { state: 'none' });
    }
  }
  jsonRes(res, 405, { error: 'method' });
}
// ===== конец соцчасти v3 =====

// ===== Соцчасть v4: модерация (админ, бан, удаление), мат-фильтр, спойлеры =====
// Мат-фильтр: корни → замена слова на ***. Призывы к насилию — блок отправки.
const PROFANITY_ROOTS = ['хуй', 'хуе', 'хуё', 'хуя', 'пизд', 'ебат', 'ебан', 'ебал', 'ебут', 'еби', 'ёбан', 'заеб', 'заёб', 'уебк', 'уёбк', 'блядь', 'бляд', 'сука', 'мудак', 'мудач', 'долбоеб', 'долбоёб', 'пидор', 'пидар', 'гандон', 'шлюх', 'fuck', 'shit', 'bitch'];
const VIOLENCE_ROOTS = ['убей себя', 'убью тебя', 'сдохни', 'выпились', 'зарежу', 'kill yourself', 'kys'];

function filterProfanity(text) {
  let t = String(text);
  for (const root of PROFANITY_ROOTS) {
    const re = new RegExp('[а-яa-zё]*' + root + '[а-яa-zё]*', 'gi');
    t = t.replace(re, m => '*'.repeat(Math.min(m.length, 5)));
  }
  return t;
}
function hasViolence(text) {
  const low = String(text).toLowerCase();
  return VIOLENCE_ROOTS.some(r => low.includes(r));
}

// Автодетект спойлеров в комментариях
const SPOILER_HINTS = ['спойлер', 'умрёт', 'умрет', 'умирает', 'погибнет', 'погибает', 'убьют', 'убивает', 'концовк', 'финале', 'окажется предателем'];
function looksSpoiler(text) {
  const low = String(text).toLowerCase();
  return SPOILER_HINTS.some(r => low.includes(r));
}

function isBanned(u) { return (u.bannedUntil || 0) > Date.now(); }
function banMessage(u) {
  return 'Вы заблокированы до ' + new Date(u.bannedUntil).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });
}

function removeReportedContent(report) {
  const targetId = Number(report.targetId) || 0;
  if (report.type === 'chat') {
    const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
    const before = chat.messages.length;
    chat.messages = chat.messages.filter(m => m.id !== targetId);
    saveJson(CHAT_FILE, chat);
    return before - chat.messages.length;
  }
  if (report.type === 'comment') {
    const animeId = String(report.animeId || '');
    if (!isSafeCommentKey(animeId)) return 0;
    const all = loadJson(COMMENTS_FILE, {});
    const list = commentList(all, animeId);
    all[animeId] = list.filter(c => c.id !== targetId);
    saveJson(COMMENTS_FILE, all);
    return list.length - all[animeId].length;
  }
  if (report.type === 'dm') {
    const all = loadJson(DM_FILE, { seq: 0, threads: {}, lastRead: {} });
    let removed = 0;
    for (const [key, messages] of Object.entries(all.threads || {})) {
      const before = messages.length;
      all.threads[key] = messages.filter(m => m.id !== targetId);
      removed += before - all.threads[key].length;
    }
    saveJson(DM_FILE, all);
    return removed;
  }
  if (report.type === 'profile') {
    const targetUserId = Number(report.targetUserId || report.snapshot?.userId) || 0;
    if (!targetUserId) return 0;
    const db = loadUsers();
    const target = db.users.find(x => x.id === targetUserId);
    if (!target) return 0;
    target.bio = '';
    target.favoriteGenre = '';
    target.customAvatar = false;
    target.avatar = 0;
    target.avatarRev = (target.avatarRev || 0) + 1;
    try { fs.unlinkSync(pathModule.join(AVATARS_DIR, `${target.id}.img`)); } catch (_) {}
    saveUsers(db);
    return 1;
  }
  return 0;
}

function reportedUserId(report) {
  return Number(report.targetUserId || report.snapshot?.userId) || 0;
}

function banReportedUser(report, bannedUntil) {
  const targetUserId = reportedUserId(report);
  if (!targetUserId) return { error: 'В старой жалобе нет надёжного ID пользователя — автоматический бан запрещён' };
  const db = loadUsers();
  const target = db.users.find(x => x.id === targetUserId);
  if (!target) return { error: 'Исходный аккаунт уже удалён' };
  if (target.admin) return { error: 'Нельзя забанить администратора' };
  target.bannedUntil = Math.max(Number(target.bannedUntil) || 0, bannedUntil);
  saveUsers(db);
  clearLeaderboardCache();
  const notifications = loadJson(NOTIF_FILE, { seq: 0, byUser: {} });
  const existing = notifications.byUser[target.id] || [];
  if (!existing.some(n => n.moderationReportId === report.id)) {
    addNotification(target.id, {
      type: 'system',
      from: 'AniPulse',
      text: 'Ваш аккаунт временно ограничен по результатам жалобы',
      moderationReportId: report.id,
    });
  }
  return { bannedUntil: target.bannedUntil };
}

const ADMIN_AUDIT_FILE = dataPath('admin-audit.jsonl');
const ADMIN_AUDIT_MAX_BYTES = 5 * 1024 * 1024;
function appendAdminAudit(actorId, action, target, details = {}) {
  try {
    try {
      const stat = fs.statSync(ADMIN_AUDIT_FILE);
      if (stat.size >= ADMIN_AUDIT_MAX_BYTES) {
        fs.renameSync(ADMIN_AUDIT_FILE, ADMIN_AUDIT_FILE + '.1');
      }
    } catch (_) {}
    const line = JSON.stringify({ ts: Date.now(), actorId, action, target, ...details }) + '\n';
    fs.appendFileSync(ADMIN_AUDIT_FILE, line, { mode: 0o600 });
  } catch (e) {
    console.error('admin audit write failed:', e.message);
  }
}

async function handleAdmin(req, res) {
  const user = authUser(req);
  if (!user || !user.admin) return jsonRes(res, 403, { error: 'Только для администратора' });
  if (req.method === 'GET' && req.url.startsWith('/alapi/admin/analytics')) {
    const result = analyticsStore.summary(ANALYTICS_FILE);
    result.registeredUsers = loadUsers().users.length;
    return jsonRes(res, 200, result);
  }
  if (req.method === 'GET' && req.url.startsWith('/alapi/admin/announcement')) {
    const db = loadJson(ANNOUNCEMENTS_FILE, { active: null, history: [] });
    const nowMs = Date.now();
    const active = db && db.active && (!(Number(db.active.expiresAt) > 0) || Number(db.active.expiresAt) > nowMs)
      ? db.active
      : null;
    res.setHeader('Cache-Control', 'no-store');
    return jsonRes(res, 200, {
      active,
      history: Array.isArray(db && db.history) ? db.history.slice(0, 10) : [],
    });
  }
  if (req.method === 'GET' && req.url.startsWith('/alapi/admin/reports')) {
    const all = loadReports();
    const status = new URL('http://x' + req.url).searchParams.get('status') || 'open';
    return jsonRes(res, 200, all.items.filter(x => status === 'all' || x.status === status).slice(-200).reverse());
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  const b = await readBody(req);
  if (req.url.startsWith('/alapi/admin/reports/action')) {
    const decisions = {
      reject: { status: 'rejected', remove: false, banHours: 0 },
      resolve: { status: 'resolved', remove: false, banHours: 0 },
      remove: { status: 'resolved', remove: true, banHours: 0 },
      ban_24h: { status: 'resolved', remove: false, banHours: 24 },
      remove_ban_24h: { status: 'resolved', remove: true, banHours: 24 },
      remove_ban_168h: { status: 'resolved', remove: true, banHours: 168 },
    };
    const decisionName = String((b && b.action) || '');
    const decision = decisions[decisionName];
    if (!decision) return jsonRes(res, 400, { error: 'Неизвестное решение по жалобе' });
    const all = loadReports();
    const report = all.items.find(x => x.id === Number(b && b.id));
    if (!report) return jsonRes(res, 404, { error: 'Жалоба не найдена' });
    if (report.status !== 'open') {
      if (report.action?.name === decisionName && report.action?.state === 'done') {
        return jsonRes(res, 200, {
          ok: true,
          removed: report.action.removed || 0,
          bannedUntil: report.action.bannedUntil || 0,
          repeated: true,
        });
      }
      return jsonRes(res, 409, { error: 'Жалоба уже обработана' });
    }
    if (report.action?.state === 'processing' && report.action.name !== decisionName) {
      return jsonRes(res, 409, { error: 'По жалобе уже выполняется другое решение' });
    }

    const plannedBannedUntil = decision.banHours > 0
      ? (report.action?.plannedBannedUntil || Date.now() + decision.banHours * 3600 * 1000)
      : 0;
    if (decision.banHours > 0) {
      const targetUserId = reportedUserId(report);
      const target = targetUserId && loadUsers().users.find(x => x.id === targetUserId);
      if (!targetUserId) return jsonRes(res, 400, { error: 'В старой жалобе нет надёжного ID пользователя — автоматический бан запрещён' });
      if (!target) return jsonRes(res, 400, { error: 'Исходный аккаунт уже удалён' });
      if (target.admin) return jsonRes(res, 400, { error: 'Нельзя забанить администратора' });
    }

    report.action = {
      ...(report.action || {}),
      name: decisionName,
      state: 'processing',
      plannedBannedUntil,
      startedAt: report.action?.startedAt || Date.now(),
    };
    saveJson(REPORTS_FILE, all);

    let removed = 0;
    let bannedUntil = 0;
    if (decision.banHours > 0) {
      const ban = banReportedUser(report, plannedBannedUntil);
      if (ban.error) return jsonRes(res, 400, { error: ban.error });
      bannedUntil = ban.bannedUntil;
    }
    if (decision.remove) removed = removeReportedContent(report);

    report.status = decision.status;
    report.resolvedAt = Date.now();
    report.resolvedBy = user.nick;
    report.resolution = sanitizeText(b && b.resolution, 300) || decisionName;
    report.action = {
      ...report.action,
      state: 'done',
      removed,
      bannedUntil,
      completedAt: report.resolvedAt,
    };
    saveJson(REPORTS_FILE, all);
    appendAdminAudit(user.id, `report.${decisionName}`, String(report.id), { removed, bannedUntil });
    return jsonRes(res, 200, { ok: true, removed, bannedUntil });
  }
  if (req.url.startsWith('/alapi/admin/reports/resolve')) {
    const all = loadReports();
    const report = all.items.find(x => x.id === Number(b && b.id));
    if (!report) return jsonRes(res, 404, { error: 'Жалоба не найдена' });
    report.status = ['resolved', 'rejected'].includes(b && b.status) ? b.status : 'resolved';
    report.resolvedAt = Date.now(); report.resolvedBy = user.nick;
    report.resolution = sanitizeText(b && b.resolution, 300);
    saveJson(REPORTS_FILE, all);
    appendAdminAudit(user.id, `report.resolve.${report.status}`, String(report.id));
    return jsonRes(res, 200, { ok: true });
  }
  if (req.url.startsWith('/alapi/admin/delete-chat')) {
    const id = Number(b && b.id) || 0;
    const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
    const before = chat.messages.length;
    chat.messages = chat.messages.filter(m => m.id !== id);
    saveJson(CHAT_FILE, chat);
    const removed = before - chat.messages.length;
    appendAdminAudit(user.id, 'delete-chat', String(id), { removed });
    return jsonRes(res, 200, { removed });
  }
  if (req.url.startsWith('/alapi/admin/delete-comment')) {
    const animeId = String((b && b.animeId) || '');
    if (!isSafeCommentKey(animeId)) return jsonRes(res, 400, { error: 'animeId required' });
    const id = Number(b && b.id) || 0;
    const all = loadJson(COMMENTS_FILE, {});
    const list = commentList(all, animeId);
    all[animeId] = list.filter(c => c.id !== id);
    saveJson(COMMENTS_FILE, all);
    const removed = list.length - all[animeId].length;
    appendAdminAudit(user.id, 'delete-comment', `${animeId}:${id}`, { removed });
    return jsonRes(res, 200, { removed });
  }
  if (req.url.startsWith('/alapi/admin/ban')) {
    const nick = sanitizeText(b && b.nick, 24);
    const hours = Number(b && b.hours);
    if (!Number.isFinite(hours) || hours < 0 || hours > 87600) {
      return jsonRes(res, 400, { error: 'Укажите срок бана от 0 до 87600 часов' });
    }
    const banRes = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.nick && x.nick.toLowerCase() === nick.toLowerCase());
      if (!u) return { status: 404, body: { error: 'Пользователь не найден' } };
      if (u.admin) return { status: 400, body: { error: 'Нельзя банить админа' } };
      u.bannedUntil = hours > 0 ? Date.now() + hours * 3600 * 1000 : 0;
      saveUsers(db);
      clearLeaderboardCache();
      if (hours > 0) addNotification(u.id, { type: 'system', from: 'AniPulse', text: 'Вы заблокированы на ' + hours + ' ч за нарушение правил' });
      appendAdminAudit(user.id, hours > 0 ? 'ban' : 'unban', String(u.id), { hours });
      return { status: 200, body: { bannedUntil: u.bannedUntil } };
    });
    return jsonRes(res, banRes.status, banRes.body);
  }
  if (req.url.startsWith('/alapi/admin/announcement')) {
    const db = loadJson(ANNOUNCEMENTS_FILE, { active: null, history: [] });
    if (!Array.isArray(db.history)) db.history = [];
    if (b && b.clear) {
      db.active = null;
      saveJson(ANNOUNCEMENTS_FILE, db);
      appendAdminAudit(user.id, 'announcement-clear', 'active', {});
      return jsonRes(res, 200, { ok: true, active: null });
    }
    const title = sanitizeText(b && b.title, 120);
    const body = sanitizeText(b && b.body, 400);
    if (title.length < 2) return jsonRes(res, 400, { error: 'Заголовок объявления должен быть от 2 до 120 символов' });
    if (body.length < 2) return jsonRes(res, 400, { error: 'Текст объявления должен быть от 2 до 400 символов' });
    const audience = String(b && b.audience || 'all').trim();
    if (!ANNOUNCEMENT_AUDIENCES.has(audience)) {
      return jsonRes(res, 400, { error: 'Недопустимая аудитория объявления' });
    }
    const action = String(b && b.action || 'none').trim();
    if (!ANNOUNCEMENT_ACTIONS.has(action)) {
      return jsonRes(res, 400, { error: 'Недопустимое действие кнопки' });
    }
    const actionLabel = action === 'none' ? '' : sanitizeText(b && b.actionLabel, 40);
    const rawUrl = action === 'url' ? String(b && b.actionUrl || '').trim() : '';
    if (action === 'url' && !isAllowedAnnouncementUrl(rawUrl)) {
      return jsonRes(res, 400, { error: 'Разрешены только HTTPS-ссылки на anipulsetv.ru, t.me/anipulsetv или vk.ru/anipulsetv_ru' });
    }
    const rawTtl = Number(b && b.ttlDays);
    const ttlDays = Number.isFinite(rawTtl) && rawTtl >= 1 && rawTtl <= 90 ? Math.round(rawTtl) : 7;
    const now = Date.now();
    const ann = {
      id: `ann_${now}`,
      title,
      body,
      audience,
      action,
      actionLabel,
      actionUrl: rawUrl,
      sendPush: Boolean(b && b.sendPush),
      createdAt: now,
      expiresAt: now + ttlDays * 24 * 3600_000,
    };
    db.active = ann;
    db.history.unshift(ann);
    db.history = db.history.slice(0, 20);
    saveJson(ANNOUNCEMENTS_FILE, db);
    appendAdminAudit(user.id, 'announcement-publish', ann.id, { audience, action, sendPush: ann.sendPush, ttlDays });
    return jsonRes(res, 200, { ok: true, active: ann });
  }
  if (req.url.startsWith('/alapi/admin/supporter')) {
    const nick = sanitizeText(b && b.nick, 24);
    let updatedSnap = null;
    const admRes = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.nick && x.nick.toLowerCase() === nick.toLowerCase());
      if (!u) return { status: 404, body: { error: 'Пользователь не найден' } };
      if (b && b.revoke) {
        u.plusUntil = 0;
        u.supporterUntil = 0;
        u.patronPermanent = false;
        u.paidKeeper = false;
        u.lastGrantIsTrial = false;
        u.patronRevoked = true;
        u.patronTier = null;
        u.supporterTier = null;
        u.supporterFrame = 'none';
        u.accentTheme = 'default';
        u.bannerPreset = 'none';
        saveUsers(db);
        clearLeaderboardCache();
        appendAdminAudit(user.id, 'supporter-revoke', String(u.id), {});
        updatedSnap = { ...u };
        return { status: 200, body: { ok: true, supporter: supporterPublicInfo(u) } };
      }
      const days = Number(b && b.days);
      if (!Number.isFinite(days) || days < 1 || days > 3650) {
        return { status: 400, body: { error: 'Укажите срок от 1 до 3650 дней' } };
      }
      const safeDays = Math.min(3650, Math.round(days));
      const amountRub = Math.max(0, Number(b && b.amountRub) || 0);
      applySupporterGrant(u, { days: safeDays, amountRub });
      saveUsers(db);
      if (amountRub > 0) {
        const donationsDb = loadJson(DONATIONS_FILE, { operations: {}, history: [] });
        if (!donationsDb.operations || typeof donationsDb.operations !== 'object') donationsDb.operations = {};
        if (!Array.isArray(donationsDb.history)) donationsDb.history = [];
        const opId = `manual_${u.id}_${Date.now()}`;
        donationsDb.operations[opId] = { at: Date.now(), userId: u.id, amount: amountRub, days: safeDays, kind: 'keeper' };
        donationsDb.history.push({ operationId: opId, userId: u.id, amount: amountRub, at: Date.now(), days: safeDays, kind: 'keeper', provider: 'manual' });
        if (donationsDb.history.length > 2000) donationsDb.history = donationsDb.history.slice(-2000);
        saveJson(DONATIONS_FILE, donationsDb);
      }
      rememberAchievement(u.id, 'patron');
      clearLeaderboardCache();
      const noteText = `Спасибо за поддержку AniPulse! Статус «Хранитель» активен (${safeDays} дн.).`;
      addNotification(u.id, { type: 'system', from: 'AniPulse', text: noteText });
      appendAdminAudit(user.id, 'supporter-grant', String(u.id), { days: safeDays, amountRub, kind: 'keeper' });
      updatedSnap = { ...u };
      return { status: 200, body: { ok: true, supporter: supporterPublicInfo(u) } };
    });
    if (updatedSnap) syncUserTelegramTag(updatedSnap);
    return jsonRes(res, admRes.status, admRes.body);
  }
  jsonRes(res, 405, { error: 'method' });
}
// ===== конец v4 =====

async function handleChat(req, res) {
  if (req.method === 'GET') {
    const after = Number((req.url.match(/[?&]after=(\d+)/) || [])[1] || 0);
    const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
    // Аватар отдаём АКТУАЛЬНЫЙ по нику, а не снапшот на момент отправки —
    // иначе после смены аватарки старые сообщения показывали старую.
    const avByNick = {};
    for (const u of loadUsers().users) {
      if (u.nick) avByNick[u.nick.toLowerCase()] = { avatar: avatarOf(u), avatarRev: u.avatarRev || 0, userId: u.id };
    }
    const viewer = authUser(req);
    const hidden = viewer ? bilateralHiddenIds(blocksDb(), viewer.id) : new Set();
    const usersByNick = new Map(loadUsers().users.filter(u => u.nick).map(u => [u.nick.toLowerCase(), u.id]));
    const out = chat.messages.filter(m => m.id > after && !hidden.has(Number(m.userId))).slice(-100).map(({ userId, ...rest }) => {
      const replyUserId = Number(rest.replyTo?.userId)
        || usersByNick.get(String(rest.replyTo?.nick || '').toLowerCase())
        || 0;
      const replyTo = rest.replyTo && hidden.has(Number(replyUserId))
        ? { ...rest.replyTo, nick: 'Скрыто', text: 'Сообщение скрыто' }
        : rest.replyTo;
      return {
        ...rest,
        userId,
        ...(replyTo ? { replyTo } : {}),
        avatar: avByNick[String(rest.nick || '').toLowerCase()] !== undefined
          ? avByNick[String(rest.nick || '').toLowerCase()].avatar
          : (rest.avatar || 0),
        avatarRev: avByNick[String(rest.nick || '').toLowerCase()]?.avatarRev || 0,
      };
    });
    return jsonRes(res, 200, out);
  }
  if (req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы писать в чат' });
    if (user.emailVerified === false) return jsonRes(res, 403, { error: 'Подтвердите почту: Профиль → код из письма' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    const b = await readBody(req);
    let text = sanitizeText(b && b.text, 500);
    if (!text) return jsonRes(res, 400, { error: 'Пустое сообщение' });
    if (hasViolence(text)) return jsonRes(res, 400, { error: 'Сообщение нарушает правила и не отправлено' });
    text = filterProfanity(text);
    if (tooMany(userActionHits, 'chat:' + user.id, 5, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро — до 5 сообщений в минуту' });
    const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
    const msg = { id: ++chat.seq, userId: user.id, nick: user.nick, avatar: avatarOf(user), text, at: Date.now() };
    const rid = Number(b && b.replyTo) || 0;
    if (rid) {
      const orig = chat.messages.find(m => m.id === rid);
      if (orig) msg.replyTo = { id: orig.id, userId: orig.userId, nick: orig.nick, text: String(orig.text).slice(0, 80) };
    }
    chat.messages.push(msg);
    if (chat.messages.length > 500) chat.messages = chat.messages.slice(-500);
    saveJson(CHAT_FILE, chat);
    notifyMentions(text, user, "chat");
    return jsonRes(res, 200, msg);
  }
  if (req.method === 'DELETE') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы удалить сообщение' });
    const id = Number((req.url.match(/[?&]id=(\d+)/) || [])[1] || 0);
    const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
    const before = chat.messages.length;
    chat.messages = chat.messages.filter(m => m.id !== id || (m.userId !== user.id && !user.admin));
    saveJson(CHAT_FILE, chat);
    return jsonRes(res, 200, { removed: before - chat.messages.length });
  }
  jsonRes(res, 405, { error: 'method' });
}
function isSafeCommentKey(id) {
  return /^[\w:.-]{1,40}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);
}
function isStrictCommentKey(id) {
  return /^\d{1,7}(?::ep\d{1,5})?$/.test(id);
}
function commentList(all, id) {
  return Object.prototype.hasOwnProperty.call(all, id) && Array.isArray(all[id]) ? all[id] : [];
}
const userDailyKeys = new Map(); // `${userId}:${kind}:${day}` -> Set<string>
function tooManyDailyUniqueKeys(userId, kind, key, limit = 200) {
  const day = new Date().toISOString().slice(0, 10);
  const bucketKey = `${userId}:${kind}:${day}`;
  if (userDailyKeys.size > 5000) {
    for (const k of userDailyKeys.keys()) {
      if (!k.endsWith(':' + day)) userDailyKeys.delete(k);
    }
    if (userDailyKeys.size > 5000) {
      const first = userDailyKeys.keys().next().value;
      if (first !== undefined) userDailyKeys.delete(first);
    }
  }
  let set = userDailyKeys.get(bucketKey);
  if (!set) {
    set = new Set();
    userDailyKeys.set(bucketKey, set);
  }
  if (set.has(key)) return false;
  if (set.size >= limit) return true;
  set.add(key);
  return false;
}
async function handleComments(req, res) {
  const animeId = safeDecodeURIComponent((req.url.match(/[?&]animeId=([\w:.%-]+)/) || [])[1] || '');
  if (req.method === 'GET') {
    if (tooMany(proxyIpHits, 'comments:' + clientIp(req), 180, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    if (!animeId) return jsonRes(res, 400, { error: 'animeId required' });
    const all = loadJsonReadOnly(COMMENTS_FILE, {});
    const list = commentList(all, animeId);
    if (!list.length) return jsonRes(res, 200, []);
    const viewer = authUser(req);
    const hidden = viewer ? bilateralHiddenIds(blocksDb(), viewer.id) : new Set();
    const visible = list.filter(c => !hidden.has(Number(c.userId))).slice(-100);
    if (!visible.length) return jsonRes(res, 200, []);
    const usersRo = loadUsersReadOnly();
    const rankById = new Map();
    for (const r of getLeaderboardData('all')) {
      rankById.set(r.userId, r);
    }
    const out = visible.map(({ userId, ...rest }) => {
      const u = usersRo._byNick.get(String(rest.nick || '').toLowerCase()) || usersRo._byId.get(Number(userId));
      if (!u) {
        return {
          ...rest,
          userId,
          avatar: rest.avatar || 0,
          avatarRev: 0,
          level: 1,
          levelTitle: 'Новичок',
          badge: '🌱',
          supporter: { active: false, frame: 'none' },
        };
      }
      if (isBanned(u)) {
        return {
          ...rest,
          userId,
          avatar: 0,
          avatarRev: 0,
          level: 1,
          levelTitle: 'Новичок',
          badge: '🌱',
          supporter: { active: false, frame: 'none' },
        };
      }
      const rk = rankById.get(u.id);
      const lv = rk
        ? { level: rk.level, levelTitle: rk.levelTitle, badge: rk.badge }
        : getLevelInfo((u.stats && u.stats.watchedEpisodes) || 0);
      return {
        ...rest,
        userId,
        avatar: avatarOf(u),
        avatarRev: u.avatarRev || 0,
        level: lv.level,
        levelTitle: lv.levelTitle || lv.title,
        badge: lv.badge,
        supporter: supporterCompactInfo(u),
      };
    });
    return jsonRes(res, 200, out);
  }
  if (req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы комментировать' });
    if (user.emailVerified === false) return jsonRes(res, 403, { error: 'Подтвердите почту: Профиль → код из письма' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    const b = await readBody(req);
    const id = String((b && b.animeId) || '').slice(0, 40);
    // Ключ хранилища — только строгий идентификатор тайтла/серии.
    if (!isSafeCommentKey(id) || !isStrictCommentKey(id)) return jsonRes(res, 400, { error: 'Некорректный тайтл' });
    let text = sanitizeText(b && b.text, 1000);
    if (!id || !text) return jsonRes(res, 400, { error: 'Пустой комментарий' });
    if (hasViolence(text)) return jsonRes(res, 400, { error: 'Комментарий нарушает правила и не отправлен' });
    text = filterProfanity(text);
    if (tooMany(userActionHits, 'cm:' + user.id, 3, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро — до 3 комментариев в минуту' });
    if (tooManyDailyUniqueKeys(user.id, 'cm', id, 200)) return jsonRes(res, 429, { error: 'Достигнут суточный лимит уникальных тайтлов' });
    const all = loadJson(COMMENTS_FILE, {});
    const list = commentList(all, id);
    const cm = { id: Date.now() + Math.floor(Math.random() * 1000), userId: user.id, nick: user.nick, avatar: avatarOf(user), text, at: Date.now() };
    if ((b && b.spoiler) || looksSpoiler(text)) cm.spoiler = true;
    list.push(cm);
    all[id] = list.slice(-300);
    saveJson(COMMENTS_FILE, all);
    rememberAchievement(user.id, 'first_comment');
    notifyMentions(text, user, "comment:" + id);
    const rk = getLeaderboardData('all').find(x => x.userId === user.id);
    const lv = rk
      ? { level: rk.level, levelTitle: rk.levelTitle, badge: rk.badge }
      : getLevelInfo((user.stats && user.stats.watchedEpisodes) || 0);
    return jsonRes(res, 200, {
      ...cm,
      level: lv.level,
      levelTitle: lv.levelTitle || lv.title,
      badge: lv.badge,
      supporter: supporterCompactInfo(user),
    });
  }
  if (req.method === 'DELETE') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы удалить комментарий' });
    if (tooMany(userActionHits, 'cm-del:' + user.id, 30, 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
    const id = Number((req.url.match(/[?&]id=(\d+)/) || [])[1] || 0);
    if (!isSafeCommentKey(animeId)) return jsonRes(res, 400, { error: 'animeId required' });
    const all = loadJson(COMMENTS_FILE, {});
    const list = commentList(all, animeId);
    const next = list.filter(c => c.id !== id || (c.userId !== user.id && !user.admin));
    const removed = list.length - next.length;
    if (removed > 0) {
      all[animeId] = next;
      saveJson(COMMENTS_FILE, all);
    }
    return jsonRes(res, 200, { removed });
  }
  jsonRes(res, 405, { error: 'method' });
}
async function handleRating(req, res) {
  // Батч для бейджей на постерах: GET /alapi/ratings?ids=1,2,3 -> { id: {avg,count} }
  if (req.method === "GET" && req.url.startsWith("/alapi/ratings")) {
    if (tooMany(proxyIpHits, 'ratings:' + clientIp(req), 240, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const ids = safeDecodeURIComponent((req.url.match(/[?&]ids=([^&]+)/) || [])[1] || "")
      .split(",").map(x => x.trim()).filter(x => /^\d{1,7}$/.test(x)).slice(0, 100);
    const all = loadJsonReadOnly(RATINGS_FILE, {});
    const out = {};
    for (const id of ids) {
      const vals = Object.values(all[id] || {});
      if (!vals.length) continue;
      out[id] = { avg: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10, count: vals.length };
    }
    return jsonRes(res, 200, out);
  }

  const animeId = String((req.url.match(/[?&]animeId=(\d+)/) || [])[1] || '');
  if (req.method === 'GET') {
    if (tooMany(proxyIpHits, 'rating-get:' + clientIp(req), 240, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    if (!animeId) return jsonRes(res, 400, { error: 'animeId required' });
    const all = loadJsonReadOnly(RATINGS_FILE, {});
    const votes = all[animeId] || {};
    const vals = Object.values(votes);
    const user = authUser(req);
    return jsonRes(res, 200, {
      avg: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10 : null,
      count: vals.length,
      my: user ? (votes[user.id] || null) : null,
    });
  }
  if (req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы оценивать' });
    if (user.emailVerified === false) return jsonRes(res, 403, { error: 'Подтвердите почту' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (tooMany(userActionHits, 'rating:' + user.id, 30, 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
    const b = await readBody(req);
    const id = String((b && b.animeId) || '');
    const score = Number(b && b.score);
    if (!/^\d{1,7}$/.test(id) || !Number.isInteger(score) || !(score >= 1 && score <= 10)) return jsonRes(res, 400, { error: 'Оценка 1-10' });
    if (tooManyDailyUniqueKeys(user.id, 'rating', id, 200)) return jsonRes(res, 429, { error: 'Достигнут суточный лимит оценок' });
    const all = loadJson(RATINGS_FILE, {});
    const votes = all[id] || {};
    votes[user.id] = Math.round(score);
    all[id] = votes;
    saveJson(RATINGS_FILE, all);
    if (Object.values(all).filter(v => v[user.id] != null).length >= 10) {
      rememberAchievement(user.id, 'critic_10');
    }
    const vals = Object.values(votes);
    return jsonRes(res, 200, { avg: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10, count: vals.length, my: votes[user.id] });
  }
  if (req.method === 'DELETE') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите, чтобы удалить оценку' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (tooMany(userActionHits, 'rating:' + user.id, 30, 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
    if (!/^\d{1,7}$/.test(animeId)) return jsonRes(res, 400, { error: 'animeId required' });
    const all = loadJson(RATINGS_FILE, {});
    const votes = all[animeId] || {};
    delete votes[user.id];
    if (Object.keys(votes).length === 0) delete all[animeId];
    else all[animeId] = votes;
    saveJson(RATINGS_FILE, all);
    const vals = Object.values(votes);
    return jsonRes(res, 200, { avg: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10 : null, count: vals.length, my: null });
  }
  jsonRes(res, 405, { error: 'method' });
}
// смена аватара (пресет 0-11)
async function handleAvatar(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(userActionHits, 'av-preset:' + user.id, 20, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро' });
  const b = await readBody(req);
  const avatar = Number(b && b.avatar);
  if (!Number.isInteger(avatar) || avatar < 0 || avatar > 11) return jsonRes(res, 400, { error: 'avatar 0-11' });
  const db = loadUsers();
  const u = db.users.find(x => x.id === user.id);
  if (!u) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (u.avatar === avatar && !u.customAvatar) {
    return jsonRes(res, 200, { avatar });
  }
  u.avatar = avatar;
  u.customAvatar = false; // выбор пресета отключает кастомную аватарку
  saveUsers(db);
  clearLeaderboardCache();
  return jsonRes(res, 200, { avatar });
}

// ===== Кастомные аватарки: загрузка своего изображения =====
const AVATARS_DIR = dataPath('avatars');
if (!fs.existsSync(AVATARS_DIR)) fs.mkdirSync(AVATARS_DIR, { mode: 0o700 });
const AVATAR_MAX_B64 = 400 * 1024; // ~300КБ картинки; клиент жмёт до 256x256 JPEG (~20-40КБ)

function jpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let p = 2;
  while (p + 1 < buf.length) {
    if (buf[p] !== 0xFF) return null;
    while (p < buf.length && buf[p] === 0xFF) p++;
    if (p >= buf.length) return null;
    const marker = buf[p++];
    if (marker === 0xD9 || marker === 0xDA) break;
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
    if (p + 2 > buf.length) return null;
    const length = buf.readUInt16BE(p);
    if (length < 2 || p + length > buf.length) return null;
    if ([0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF].includes(marker)) {
      if (length < 7 || p + 7 > buf.length) return null;
      return { height: buf.readUInt16BE(p + 3), width: buf.readUInt16BE(p + 5) };
    }
    p += length;
  }
  return null;
}

// ===== Модерация: жалобы и пользовательские блокировки =====
function removeRelationship(a, b) {
  const fdb = friendsDb();
  const aa = friendsOf(fdb, a), bb = friendsOf(fdb, b);
  aa.friends = aa.friends.filter(id => id !== b); aa.incoming = aa.incoming.filter(id => id !== b);
  bb.friends = bb.friends.filter(id => id !== a); bb.incoming = bb.incoming.filter(id => id !== a);
  saveJson(FRIENDS_FILE, fdb);
}

function reportSnapshot(type, targetId, animeId, reporterId) {
  if (type === 'chat') {
    return loadJson(CHAT_FILE, { messages: [] }).messages.find(m => m.id === Number(targetId)) || null;
  }
  if (type === 'comment') {
    const key = String(animeId || '');
    if (!isSafeCommentKey(key)) return null;
    const all = loadJson(COMMENTS_FILE, {});
    return commentList(all, key).find(m => m.id === Number(targetId)) || null;
  }
  if (type === 'dm') {
    const all = loadJson(DM_FILE, { threads: {} });
    for (const [key, list] of Object.entries(all.threads || {})) {
      if (!key.split(':').map(Number).includes(reporterId)) continue;
      const found = list.find(m => m.id === Number(targetId));
      if (found) return found;
    }
    return null;
  }
  if (type === 'profile') {
    const nick = sanitizeText(targetId, 24);
    const target = loadUsers().users.find(u => u.nick && u.nick.toLowerCase() === nick.toLowerCase());
    if (!target) return null;
    return {
      userId: target.id,
      nick: target.nick,
      text: [target.bio, target.favoriteGenre].filter(Boolean).join(' · '),
      avatar: avatarOf(target),
    };
  }
  return null;
}

async function handleModeration(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Войдите в аккаунт' });
  if (req.method === 'GET' && req.url.startsWith('/alapi/blocks')) {
    const ids = blockedIds(blocksDb(), user.id);
    const users = loadUsers().users;
    return jsonRes(res, 200, ids.map(id => users.find(u => u.id === id)?.nick).filter(Boolean));
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  const b = await readBody(req);
  if (req.url.startsWith('/alapi/blocks')) {
    if (tooMany(userActionHits, 'blocks:' + user.id, 30, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Не так быстро' });
    }
    const nick = sanitizeText(b && b.nick, 24);
    const targetId = userIdByNick(nick);
    if (!targetId) return jsonRes(res, 404, { error: 'Пользователь не найден' });
    if (targetId === user.id) return jsonRes(res, 400, { error: 'Нельзя заблокировать себя' });
    const all = blocksDb();
    const mine = blockedIds(all, user.id);
    const block = b.action !== 'unblock';
    all[String(user.id)] = block ? [...new Set([...mine, targetId])] : mine.filter(id => id !== targetId);
    saveJson(BLOCKS_FILE, all);
    if (block) {
      removeRelationship(user.id, targetId);
      removeInteractionNotifications(user.id, targetId);
    }
    return jsonRes(res, 200, { blocked: block });
  }
  if (req.url.startsWith('/alapi/reports')) {
    if (user.emailVerified === false) {
      return jsonRes(res, 403, { error: 'Подтвердите почту, чтобы отправлять жалобы' });
    }
    if (tooMany(userActionHits, 'report:' + user.id, 10, 24 * 60 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Не более 10 жалоб в сутки' });
    }
    const type = String((b && b.type) || '');
    if (!['chat', 'comment', 'dm', 'profile'].includes(type)) return jsonRes(res, 400, { error: 'Неверный тип жалобы' });
    const targetId = String((b && b.targetId) || '');
    const cleanAnimeId = sanitizeText(b && b.animeId, 40);
    const snapshot = reportSnapshot(type, targetId, b && b.animeId, user.id);
    if (!snapshot) return jsonRes(res, 404, { error: 'Объект жалобы не найден' });
    const reason = sanitizeText(b && b.reason, 80);
    if (!reason) return jsonRes(res, 400, { error: 'Укажите причину' });
    const all = loadReports();
    if (all.items.some(r =>
      r.status === 'open' &&
      r.reporterId === user.id &&
      r.type === type &&
      r.targetId === targetId &&
      String(r.animeId || '') === cleanAnimeId
    )) {
      return jsonRes(res, 409, { error: 'Вы уже отправили жалобу на этот объект' });
    }
    const snapshotNick = type === 'profile'
      ? snapshot.nick
      : (snapshot.nick || snapshot.from);
    const targetUserId = Number(snapshot.userId) || userIdByNick(snapshotNick) || 0;
    const evidence = { ...snapshot, ...(targetUserId ? { userId: targetUserId } : {}) };
    const report = {
      id: ++all.seq, reporterId: user.id, reporterNick: user.nick, type,
      targetId, targetNick: sanitizeText(snapshotNick, 24), targetUserId,
      animeId: cleanAnimeId, reason,
      details: sanitizeText(b && b.details, 500), snapshot: evidence, status: 'open', createdAt: Date.now(),
    };
    all.items.push(report); all.items = all.items.slice(-2000); saveJson(REPORTS_FILE, all);
    return jsonRes(res, 200, { ok: true, reportId: report.id });
  }
  return jsonRes(res, 404, { error: 'not found' });
}

/** Аватар пользователя для публичных ответов: -1 = кастомный (клиент грузит /alapi/avatar-img). */
function avatarOf(u) { return isBanned(u) ? 0 : (u.customAvatar ? -1 : (u.avatar || 0)); }

async function handleAvatarUpload(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (user.emailVerified === false) return jsonRes(res, 403, { error: 'Подтвердите почту: Профиль → код из письма' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'av:' + user.id, 5, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро' });
  const b = await readBody(req, AVATAR_MAX_B64 + 4096);
  const b64 = b && typeof b.image === 'string' ? b.image : null;
  if (!b64 || b64.length > AVATAR_MAX_B64) return jsonRes(res, 400, { error: 'Картинка не больше 300КБ' });
  let buf;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return jsonRes(res, 400, { error: 'Битые данные' });
  try { buf = Buffer.from(b64, 'base64'); } catch (e) { return jsonRes(res, 400, { error: 'Битые данные' }); }
  // Официальный клиент всегда предварительно обрезает и перекодирует аватар в JPEG.
  // Один формат уменьшает поверхность парсеров; дополнительно проверяем структуру и размеры.
  const isJpeg = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  const dimensions = isJpeg && jpegDimensions(buf);
  if (!dimensions || dimensions.width < 32 || dimensions.height < 32 || dimensions.width > 512 || dimensions.height > 512) {
    return jsonRes(res, 400, { error: 'Нужен корректный JPEG размером до 512×512' });
  }
  // Имя файла — только числовой id пользователя, никакого пользовательского ввода в пути.
  const avFile = `${AVATARS_DIR}/${Number(user.id)}.img`;
  fs.writeFileSync(`${avFile}.tmp`, buf, { mode: 0o600 });
  fs.renameSync(`${avFile}.tmp`, avFile);
  const avRes = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return null;
    u.customAvatar = true;
    u.avatarRev = (u.avatarRev || 0) + 1; // для сброса клиентского кэша картинки
    saveUsers(db);
    clearLeaderboardCache();
    return u.avatarRev;
  });
  if (avRes == null) return jsonRes(res, 401, { error: 'Не авторизован' });
  return jsonRes(res, 200, { ok: true, avatar: -1, avatarRev: avRes });
}

function handleAvatarImg(req, res) {
  if (tooMany(proxyIpHits, 'av-img:' + clientIp(req), 240, 60_000)) {
    res.writeHead(429);
    return res.end('rate limit');
  }
  const nick = safeDecodeURIComponent((req.url.match(/[?&]nick=([^&]+)/) || [])[1] || '');
  const u = loadUsersReadOnly()._byNick.get(nick.toLowerCase());
  if (!u || !u.customAvatar || isBanned(u)) { res.writeHead(404); return res.end('no avatar'); }
  let buf;
  try { buf = fs.readFileSync(`${AVATARS_DIR}/${Number(u.id)}.img`); } catch (e) { res.writeHead(404); return res.end('no avatar'); }
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(buf);
}

const BANNER_MAX_B64 = 340 * 1024; // до ~250 КБ JPEG (1280×480)
async function handleBannerUpload(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (user.emailVerified === false) return jsonRes(res, 403, { error: 'Подтвердите почту: Профиль → код из письма' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (!supporterPublicInfo(user).plusActive) {
    return jsonRes(res, 403, { error: 'Своя обложка профиля доступна со статусом «Хранитель»' });
  }
  if (tooMany(userActionHits, 'banner:' + user.id, 5, 60 * 1000)) return jsonRes(res, 429, { error: 'Не так быстро' });
  const b = await readBody(req, BANNER_MAX_B64 + 4096);
  const b64 = b && typeof b.image === 'string' ? b.image : null;
  if (!b64 || b64.length > BANNER_MAX_B64) return jsonRes(res, 400, { error: 'Картинка не больше 250 КБ' });
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return jsonRes(res, 400, { error: 'Битые данные' });
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch (_) { return jsonRes(res, 400, { error: 'Битые данные' }); }
  const isJpeg = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  const dimensions = isJpeg && jpegDimensions(buf);
  if (!dimensions || dimensions.width < 320 || dimensions.height < 100 || dimensions.width > 1280 || dimensions.height > 480) {
    return jsonRes(res, 400, { error: 'Нужен корректный JPEG размером от 320×100 до 1280×480' });
  }
  const bnFile = `${AVATARS_DIR}/banner_${Number(user.id)}.img`;
  fs.writeFileSync(`${bnFile}.tmp`, buf, { mode: 0o600 });
  fs.renameSync(`${bnFile}.tmp`, bnFile);
  const bnRes = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return null;
    u.customBanner = true;
    u.bannerPreset = 'custom';
    u.bannerRev = (u.bannerRev || 0) + 1;
    saveUsers(db);
    return supporterPublicInfo(u);
  });
  if (!bnRes) return jsonRes(res, 401, { error: 'Не авторизован' });
  return jsonRes(res, 200, { ok: true, supporter: bnRes });
}

function handleBannerImg(req, res) {
  if (tooMany(proxyIpHits, 'bn-img:' + clientIp(req), 240, 60_000)) {
    res.writeHead(429);
    return res.end('rate limit');
  }
  const nick = safeDecodeURIComponent((req.url.match(/[?&]nick=([^&]+)/) || [])[1] || '');
  const u = loadUsersReadOnly()._byNick.get(nick.toLowerCase());
  if (!u || !u.customBanner || isBanned(u) || !supporterPublicInfo(u).plusActive) {
    res.writeHead(404);
    return res.end('no banner');
  }
  let buf;
  try { buf = fs.readFileSync(`${AVATARS_DIR}/banner_${Number(u.id)}.img`); } catch (_) { res.writeHead(404); return res.end('no banner'); }
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(buf);
}

async function handleImportShikimori(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (!supporterPublicInfo(user).plusActive) {
    return jsonRes(res, 403, { error: 'Импорт списка с Shikimori доступен со статусом «Хранитель»' });
  }
  if (tooMany(userActionHits, 'imp-shiki:' + user.id, 3, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Подождите несколько минут перед повторным импортом' });
  }
  const b = await readBody(req, 8192);
  const rawNick = String(b && b.nickname || '').trim();
  if (!/^[A-Za-z0-9_.\- ]{2,40}$/.test(rawNick)) {
    return jsonRes(res, 400, { error: 'Укажите корректный ник на Shikimori (от 2 до 40 символов)' });
  }
  const includeHold = Boolean(b && b.includeHold);

  let shikiUser;
  try {
    await shikiTurn();
    const uResp = await fetchFollow(`${UPSTREAMS.shikimori}/api/users/${encodeURIComponent(rawNick)}`, {
      headers: { Accept: 'application/json' },
      maxBytes: 128 * 1024,
      timeout: 8000,
    });
    if (uResp.status === 404) return jsonRes(res, 404, { error: `Профиль «${rawNick}» не найден на Shikimori` });
    if (uResp.status !== 200) return jsonRes(res, 502, { error: 'Shikimori временно недоступен, попробуйте позже' });
    shikiUser = JSON.parse(uResp.body.toString('utf8'));
  } catch (_) {
    return jsonRes(res, 502, { error: 'Не удалось связаться с Shikimori' });
  }
  const shikiId = Number(shikiUser && shikiUser.id);
  if (!Number.isSafeInteger(shikiId) || shikiId <= 0) {
    return jsonRes(res, 404, { error: 'Профиль на Shikimori не найден' });
  }

  let rates;
  try {
    await shikiTurn();
    const rResp = await fetchFollow(`${UPSTREAMS.shikimori}/api/users/${shikiId}/anime_rates?limit=500&censored=false`, {
      headers: { Accept: 'application/json' },
      maxBytes: 2 * 1024 * 1024,
      timeout: 12000,
    });
    if (rResp.status === 403) return jsonRes(res, 403, { error: 'Список аниме этого профиля скрыт настройками приватности Shikimori' });
    if (rResp.status !== 200) return jsonRes(res, 502, { error: 'Не удалось загрузить список аниме с Shikimori' });
    rates = JSON.parse(rResp.body.toString('utf8'));
  } catch (_) {
    return jsonRes(res, 502, { error: 'Ошибка чтения списка Shikimori' });
  }
  if (!Array.isArray(rates)) return jsonRes(res, 502, { error: 'Некорректный ответ Shikimori' });

  const statusMap = {
    watching: 'watching',
    rewatching: 'watching',
    planned: 'planned',
    completed: 'completed',
    ...(includeHold ? { on_hold: 'planned' } : {}),
  };
  const nowMs = Date.now();
  const fullUser = loadUsersReadOnly()._byId.get(user.id) || user;
  const { profileId, slotKey } = resolveSyncSlotKey(fullUser, b && b.profileId);
  const isMainProfile = profileId === 'main';
  const all = loadJson(SYNC_FILE, { users: {} });
  all.users = all.users || {};
  const entry = all.users[slotKey] || { progress: {}, favorites: {}, hiddenContinue: {} };
  entry.progress = entry.progress || {};
  entry.favorites = entry.favorites || {};
  entry.hiddenContinue = entry.hiddenContinue || {};

  let imported = 0;
  let skipped = 0;
  for (const rate of rates.slice(0, 500)) {
    const anime = rate && rate.anime;
    const animeId = Math.trunc(Number(anime && anime.id));
    if (!Number.isSafeInteger(animeId) || animeId < 1 || BLOCKED_ANIME_IDS.has(animeId)) {
      skipped++;
      continue;
    }
    const mapped = statusMap[String(rate && rate.status || '').toLowerCase()];
    if (!mapped) {
      skipped++;
      continue;
    }
    const key = String(animeId);
    const existing = entry.favorites[key];
    if (existing && !existing.deleted && existing.status && existing.status !== 'none') {
      skipped++;
      continue;
    }
    const title = sanitizeText((anime && (anime.russian || anime.name)) || '', 200);
    const scoreRaw = Number(rate && rate.score);
    const score = Number.isFinite(scoreRaw) && scoreRaw >= 1 && scoreRaw <= 10 ? String(Math.round(scoreRaw)) : null;
    entry.favorites[key] = {
      animeId,
      title,
      score,
      status: mapped,
      updatedAt: nowMs,
      deleted: false,
    };
    imported++;
  }
  pruneObjectByTimestamp(entry.favorites, 2000, v => Number(v && v.updatedAt) || 0);
  all.users[slotKey] = entry;
  saveJson(SYNC_FILE, all);
  flushSyncStore();

  if (isMainProfile) {
    const computed = calculateUserStats(user.id, entry, { nowMs });
    await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (u) {
        u.stats = {
          watchedEpisodes: computed.episodesWatched,
          watchMinutes: computed.watchMinutes,
          startedTitles: computed.startedTitles,
          favoritesCount: computed.favoritesCount,
        };
        saveUsers(db);
      }
    });
    clearLeaderboardCache();
  }
  return jsonRes(res, 200, {
    ok: true,
    profileId,
    nick: sanitizeText(shikiUser.nickname || rawNick, 60),
    imported,
    skipped,
    totalFound: rates.length,
  });
}

async function handleMoments(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  const parsedUrl = new URL(req.url, 'http://local');
  const fullUser = loadUsersReadOnly()._byId.get(user.id) || user;

  if (req.method === 'GET') {
    const filterAnimeId = Number(parsedUrl.searchParams.get('animeId') || '0');
    const { profileId, slotKey } = resolveSyncSlotKey(fullUser, parsedUrl.searchParams.get('profileId'));
    const all = loadJson(SYNC_FILE, { users: {} });
    const list = Array.isArray(all.users?.[slotKey]?.moments) ? all.users[slotKey].moments : [];
    const filtered = Number.isSafeInteger(filterAnimeId) && filterAnimeId > 0
      ? list.filter(m => m && m.animeId === filterAnimeId)
      : list;
    return jsonRes(res, 200, {
      profileId,
      moments: filtered.slice().sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)),
    });
  }

  if (req.method === 'POST') {
    if (!supporterPublicInfo(fullUser).plusActive) {
      return jsonRes(res, 403, { error: 'Закладки любимых моментов доступны со статусом «Хранитель»' });
    }
    if (tooMany(userActionHits, 'moments:' + user.id, 30, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Не так быстро' });
    }
    const b = await readBody(req, 8192);
    const animeId = Math.trunc(Number(b && b.animeId));
    const episode = Math.trunc(Number(b && b.episode));
    const timeSec = Math.trunc(Number(b && b.timeSec));
    if (!Number.isSafeInteger(animeId) || animeId < 1 || !Number.isSafeInteger(episode) || episode < 1 || episode > 5000) {
      return jsonRes(res, 400, { error: 'Некорректный тайтл или серия' });
    }
    if (!Number.isSafeInteger(timeSec) || timeSec < 0 || timeSec > 86400) {
      return jsonRes(res, 400, { error: 'Некорректный таймкод' });
    }
    const { profileId, slotKey } = resolveSyncSlotKey(fullUser, (b && b.profileId) || parsedUrl.searchParams.get('profileId'));
    const moment = {
      id: crypto.randomBytes(6).toString('hex'),
      animeId,
      animeTitle: sanitizeText(b && b.animeTitle, 140),
      episode,
      timeSec,
      dub: sanitizeText(b && b.dub, 60),
      note: sanitizeText(b && b.note, 160),
      createdAt: Date.now(),
    };
    const all = loadJson(SYNC_FILE, { users: {} });
    all.users = all.users || {};
    const entry = all.users[slotKey] || { progress: {}, favorites: {}, hiddenContinue: {} };
    entry.moments = Array.isArray(entry.moments) ? entry.moments : [];
    entry.moments.push(moment);
    if (entry.moments.length > 200) entry.moments = entry.moments.slice(-200);
    all.users[slotKey] = entry;
    saveJson(SYNC_FILE, all);
    flushSyncStore();
    return jsonRes(res, 200, { ok: true, profileId, moment });
  }

  if (req.method === 'DELETE') {
    const idParam = String(parsedUrl.searchParams.get('id') || '').trim();
    const b = idParam ? null : await readBody(req, 4096);
    const targetId = idParam || String(b && b.id || '').trim();
    if (!/^[a-f0-9]{6,24}$/.test(targetId)) {
      return jsonRes(res, 400, { error: 'Укажите ID момента' });
    }
    const { profileId, slotKey } = resolveSyncSlotKey(fullUser, parsedUrl.searchParams.get('profileId') || (b && b.profileId));
    const all = loadJson(SYNC_FILE, { users: {} });
    const entry = all.users && all.users[slotKey];
    if (entry && Array.isArray(entry.moments)) {
      entry.moments = entry.moments.filter(m => m && m.id !== targetId);
      saveJson(SYNC_FILE, all);
      flushSyncStore();
    }
    return jsonRes(res, 200, { ok: true, profileId });
  }

  return jsonRes(res, 405, { error: 'method' });
}

const TV_AUTH_TTL_MS = 5 * 60 * 1000;
const TV_AUTH_MAX_CODES = 500;
const TV_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ' + '23456789';
const tvAuthCodes = new Map();

function pruneTvAuthCodes(nowMs = Date.now()) {
  for (const [code, entry] of tvAuthCodes) {
    if (!entry || entry.expiresAt <= nowMs) tvAuthCodes.delete(code);
  }
  while (tvAuthCodes.size > TV_AUTH_MAX_CODES) {
    const oldest = tvAuthCodes.keys().next().value;
    if (!oldest) break;
    tvAuthCodes.delete(oldest);
  }
}

function normalizeTvCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function generateTvCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(6);
    let out = '';
    for (let i = 0; i < 6; i++) out += TV_CODE_CHARS[bytes[i] % TV_CODE_CHARS.length];
    if (!tvAuthCodes.has(out)) return out;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

async function handleTvLoginCode(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(authIpHits, 'tv-code:' + clientIp(req), 12, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много запросов QR-кода, подождите немного' });
  }
  const nowMs = Date.now();
  pruneTvAuthCodes(nowMs);
  const code = generateTvCode();
  const pollSecret = crypto.randomBytes(32).toString('hex');
  tvAuthCodes.set(code, {
    code,
    pollSecret,
    createdAt: nowMs,
    expiresAt: nowMs + TV_AUTH_TTL_MS,
    approvedUserId: null,
  });
  const base = (process.env.ANIPULSE_PUBLIC_URL || 'https://anipulsetv.ru').replace(/\/+$/, '');
  return jsonRes(res, 200, {
    ok: true,
    code,
    pollSecret,
    verifyUrl: `${base}/tv?code=${code}`,
    expiresInSec: Math.round(TV_AUTH_TTL_MS / 1000),
  });
}

async function handleTvLoginPoll(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(authIpHits, 'tv-poll:' + clientIp(req), 240, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const b = await readBody(req, 2048);
  const code = normalizeTvCode(b && b.code);
  const pollSecret = String(b && b.pollSecret || '').trim().toLowerCase();
  if (code.length !== 6 || !/^[a-f0-9]{64}$/.test(pollSecret)) {
    return jsonRes(res, 400, { status: 'invalid', error: 'Некорректные параметры кода' });
  }
  const nowMs = Date.now();
  pruneTvAuthCodes(nowMs);
  const entry = tvAuthCodes.get(code);
  if (!entry || entry.expiresAt <= nowMs) {
    tvAuthCodes.delete(code);
    return jsonRes(res, 410, { status: 'expired', error: 'Срок действия QR-кода истёк' });
  }
  const a = Buffer.from(pollSecret, 'hex');
  const expected = Buffer.from(entry.pollSecret, 'hex');
  if (a.length !== expected.length || !crypto.timingSafeEqual(a, expected)) {
    return jsonRes(res, 403, { status: 'forbidden', error: 'Неверный ключ сессии' });
  }
  if (!entry.approvedUserId) {
    return jsonRes(res, 200, { status: 'pending', expiresInSec: Math.max(1, Math.round((entry.expiresAt - nowMs) / 1000)) });
  }
  const user = loadUsersReadOnly()._byId.get(entry.approvedUserId);
  tvAuthCodes.delete(code);
  if (!user || isBanned(user)) {
    return jsonRes(res, 403, { status: 'denied', error: 'Аккаунт недоступен' });
  }
  const token = makeToken(user.id);
  return jsonRes(res, 200, { status: 'approved', token, nick: user.nick, email: user.email });
}

async function handleTvLoginApprove(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Войдите в аккаунт, чтобы подтвердить вход на ТВ' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'tv-approve:' + user.id, 15, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много попыток, подождите пару минут' });
  }
  const b = await readBody(req, 2048);
  const code = normalizeTvCode(b && b.code);
  if (code.length !== 6) {
    return jsonRes(res, 400, { error: 'Введите 6-значный код с экрана телевизора' });
  }
  const nowMs = Date.now();
  pruneTvAuthCodes(nowMs);
  const entry = tvAuthCodes.get(code);
  if (!entry || entry.expiresAt <= nowMs) {
    tvAuthCodes.delete(code);
    return jsonRes(res, 404, { error: 'Код не найден или уже истёк — обновите QR на телевизоре' });
  }
  if (entry.approvedUserId && entry.approvedUserId !== user.id) {
    return jsonRes(res, 409, { error: 'Код уже подтверждён другим аккаунтом' });
  }
  entry.approvedUserId = user.id;
  return jsonRes(res, 200, { ok: true, nick: user.nick });
}

const TG_BOT_USERNAME = (process.env.ANIPULSE_TG_BOT_USERNAME || 'anipulsetv_bot').replace(/^@/, '');

async function handleTgLinkCode(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'tg-link:' + user.id, 10, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много попыток, подождите немного' });
  }
  const code = crypto.randomBytes(12).toString('hex');
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const all = oauthStateAll();
  all.tgLink = all.tgLink || {};
  all.tgLink[code] = { userId: user.id, exp: expiresAt };
  oauthStateSweepSave(all);
  return jsonRes(res, 200, {
    ok: true,
    code,
    botUsername: TG_BOT_USERNAME,
    deepLink: `https://t.me/${TG_BOT_USERNAME}?start=link_${code}`,
    expiresAt,
  });
}

async function handleTgUnlink(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  let oldTgId = 0;
  const out = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return null;
    oldTgId = Number(u.telegramId) || 0;
    delete u.telegramId;
    delete u.telegramUsername;
    delete u.telegramLinkedAt;
    saveUsers(db);
    return supporterPublicInfo(u);
  });
  if (!out) return jsonRes(res, 404, { error: 'user' });
  if (oldTgId > 0) {
    pushTelegramRelay({ action: 'tag', telegramId: oldTgId, tag: '' });
  }
  return jsonRes(res, 200, { ok: true, supporter: out });
}

async function handleTgTestPush(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'tg-test:' + user.id, 3, 5 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Подождите пару минут перед повторной проверкой' });
  }
  const u = loadUsersReadOnly()._byId.get(user.id);
  if (!u || !(Number(u.telegramId) > 0)) {
    return jsonRes(res, 400, { error: 'Сначала привяжите Telegram' });
  }
  const info = supporterPublicInfo(u);
  const filterNote = info.tgDubFilter ? `Фильтр озвучки: ${info.tgDubFilter}.` : 'Фильтр озвучки: любая.';
  notifyUserTelegramDm(
    u,
    `Проверка связи AniPulse!\nАккаунт: ${u.nick}\nУведомления о новых сериях из списка «Смотрю» ${info.plusActive && info.tgPushEnabled ? 'включены' : 'выключены'}. ${filterNote}`,
  );
  return jsonRes(res, 200, { ok: true });
}

async function handleInternalTg(req, res) {
  if (!isTrustedEdgeProxy(req)) {
    return jsonRes(res, 403, { error: 'forbidden' });
  }
  const parsedUrl = new URL(req.url, 'http://local');
  const subPath = parsedUrl.pathname.replace(/^\/alapi\/internal\/tg\/?/, '');

  if (subPath === 'link-complete' && req.method === 'POST') {
    const b = await readBody(req, 8192);
    const code = String(b && b.code || '').trim().toLowerCase();
    const telegramId = Number(b && b.telegramId);
    const telegramUsername = sanitizeText(String(b && b.username || '').replace(/^@/, ''), 40);
    if (!/^[a-f0-9]{16,48}$/.test(code) || !Number.isSafeInteger(telegramId) || telegramId <= 0) {
      return jsonRes(res, 400, { error: 'bad_params' });
    }
    const all = oauthStateAll();
    const entry = all.tgLink && all.tgLink[code];
    if (!entry || entry.exp < Date.now()) {
      return jsonRes(res, 410, { error: 'Ссылка привязки истекла. Создайте новую в профиле AniPulse.' });
    }
    delete all.tgLink[code];
    oauthStateSweepSave(all);

    const bindRes = await withUsersLock(() => {
      const db = loadUsers();
      const target = db.users.find(x => x.id === entry.userId);
      if (!target || isBanned(target)) {
        return { status: 404, body: { error: 'Аккаунт AniPulse не найден' } };
      }
      // Один Telegram может быть привязан только к одному аккаунту AniPulse.
      for (const other of db.users) {
        if (other && other.id !== target.id && Number(other.telegramId) === telegramId) {
          delete other.telegramId;
          delete other.telegramUsername;
          delete other.telegramLinkedAt;
        }
      }
      target.telegramId = telegramId;
      target.telegramUsername = telegramUsername;
      target.telegramLinkedAt = Date.now();
      if (target.telegramPushEnabled === undefined) target.telegramPushEnabled = true;
      saveUsers(db);
      const info = supporterPublicInfo(target);
      return {
        status: 200,
        body: {
          ok: true,
          userId: target.id,
          nick: target.nick,
          tag: info.tgTag,
          plusActive: info.plusActive,
          plusUntil: info.plusUntil,
          patronActive: info.patronActive,
          patronTier: info.patronTier,
          tgPushEnabled: info.tgPushEnabled,
          tgDubFilter: info.tgDubFilter,
        },
      };
    });
    return jsonRes(res, bindRes.status, bindRes.body);
  }

  if (subPath === 'sync-state' && req.method === 'GET') {
    const nowMs = Date.now();
    const users = loadUsersReadOnly().users || [];
    const syncDb = loadJsonReadOnly(SYNC_FILE, { users: {} });
    const donationsDb = loadJsonReadOnly(DONATIONS_FILE, { operations: {}, history: [] });
    const linkedUsers = [];
    for (const u of users) {
      if (!u || !(Number(u.telegramId) > 0)) continue;
      const banned = isBanned(u);
      const info = supporterPublicInfo(u, nowMs);
      const userSync = syncDb.users && syncDb.users[u.id];
      const watchingAnimeIds = [];
      if (!banned && info.plusActive && info.tgPushEnabled && userSync && userSync.favorites) {
        for (const fav of Object.values(userSync.favorites)) {
          if (fav && !fav.deleted && fav.status === 'watching' && Number(fav.animeId) > 0) {
            watchingAnimeIds.push(Number(fav.animeId));
            if (watchingAnimeIds.length >= 60) break;
          }
        }
      }
      const expiryReminderDue = !banned
        && info.patronActive
        && info.plusUntil
        && (info.plusUntil - nowMs) <= EXPIRY_REMINDER_MS
        && (info.plusUntil - nowMs) > 0
        && (Number(u.plusExpiryNotifiedUntil) || 0) < info.plusUntil;

      linkedUsers.push({
        userId: u.id,
        nick: u.nick,
        telegramId: Number(u.telegramId),
        tag: banned ? '' : info.tgTag,
        plusActive: !banned && info.plusActive,
        plusUntil: !banned ? info.plusUntil : null,
        plusMonths: !banned ? info.plusMonths : 0,
        patronActive: !banned && info.patronActive,
        patronTier: !banned ? info.patronTier : null,
        tgPushEnabled: !banned && info.tgPushEnabled,
        tgDubFilter: !banned ? info.tgDubFilter : '',
        expiryReminderDue,
        watchingAnimeIds,
      });
    }

    const weekAgo = nowMs - 7 * DAY_MS;
    const byId = loadUsersReadOnly()._byId;
    const seenNew = new Set();
    const weeklyNewMembers = [];
    const hist = Array.isArray(donationsDb.history) ? donationsDb.history : [];
    for (let i = hist.length - 1; i >= 0; i--) {
      const h = hist[i];
      if (!h || Number(h.at) < weekAgo || !h.userId || seenNew.has(h.userId)) continue;
      const u = byId.get(Number(h.userId));
      if (!u || isBanned(u) || u.supporterHideName) continue;
      const info = supporterPublicInfo(u, nowMs);
      if (!info.patronActive) continue;
      seenNew.add(h.userId);
      weeklyNewMembers.push({
        nick: u.nick,
        plusActive: info.plusActive,
        patronActive: info.patronActive,
        patronTier: info.patronTier,
      });
      if (weeklyNewMembers.length >= 20) break;
    }

    res.setHeader('Cache-Control', 'no-store');
    return jsonRes(res, 200, { ok: true, linkedUsers, weeklyNewMembers });
  }

  if (subPath === 'mark-reminded' && req.method === 'POST') {
    const b = await readBody(req, 4096);
    const uid = Number(b && b.userId);
    const plusUntil = Number(b && b.plusUntil);
    if (!Number.isSafeInteger(uid) || uid <= 0 || !Number.isFinite(plusUntil) || plusUntil <= 0) {
      return jsonRes(res, 400, { error: 'bad_params' });
    }
    await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === uid);
      if (u) {
        u.plusExpiryNotifiedUntil = plusUntil;
        saveUsers(db);
      }
    });
    return jsonRes(res, 200, { ok: true });
  }

  if (subPath === 'user-card' && req.method === 'GET') {
    const telegramId = Number(parsedUrl.searchParams.get('telegramId') || '0');
    if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
      return jsonRes(res, 400, { error: 'bad_telegram_id' });
    }
    const users = loadUsersReadOnly().users || [];
    const u = users.find(x => x && Number(x.telegramId) === telegramId && !isBanned(x));
    if (!u) return jsonRes(res, 404, { error: 'not_linked' });
    const syncDb = loadJsonReadOnly(SYNC_FILE, { users: {} });
    const entry = syncDb.users && syncDb.users[u.id];
    const stats = calculateUserStats(u.id, entry, { period: 'all' });
    const rank = getLeaderboardData('all').find(x => x.userId === u.id)?.rank || 0;
    const favs = Object.values(entry?.favorites || {}).filter(f => f && !f.deleted && f.title);
    favs.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0) || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    const topTitles = favs.slice(0, 3).map(f => ({
      animeId: f.animeId,
      title: f.title,
      score: f.score || null,
      status: f.status,
    }));
    const supporter = supporterCompactInfo(u);
    return jsonRes(res, 200, {
      ok: true,
      userId: u.id,
      nick: u.nick,
      avatar: avatarOf(u),
      avatarRev: u.avatarRev || 0,
      level: stats.level,
      levelTitle: stats.levelTitle,
      rank,
      streakDays: stats.streakDays,
      watchedEpisodes: stats.episodesWatched,
      watchMinutes: stats.watchMinutes,
      favoritesCount: stats.favoritesCount,
      supporter,
      topTitles,
    });
  }

  return jsonRes(res, 404, { error: 'not_found' });
}


// ===== OAuth: Яндекс (ключи в /opt/anipulse/oauth.json, chmod 600) + VK ID (PKCE, без секрета) =====
const OAUTH_FILE = dataPath('oauth.json');
function oauthCfg() { try { return JSON.parse(fs.readFileSync(OAUTH_FILE, 'utf8')); } catch (e) { return {}; } }
const OAUTH_REDIRECT_BASE = 'https://anipulsetv.ru/alapi/auth';
// OAuth-состояния (PKCE/nonce) хранятся в ФАЙЛЕ, а не в памяти: рестарт сервера
// (деплой) раньше стирал их — если вкладка авторизации VK была открыта до рестарта,
// колбэк приходил с валидным кодом, но неизвестным state («Ссылка устарела»).
const OAUTH_STATE_FILE = dataPath('oauth-state.json');
const MAX_OAUTH_ENTRIES = 1000;
let _oauthCache = null; // { key, db }
function oauthStateAll() {
  let stat;
  try { stat = fs.statSync(OAUTH_STATE_FILE); } catch (_) {
    return { pkce: {}, yandex: {}, codes: {}, tgLink: {} };
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (_oauthCache && _oauthCache.key === key) return structuredClone(_oauthCache.db);
  const all = loadJson(OAUTH_STATE_FILE, { pkce: {}, yandex: {}, codes: {}, tgLink: {} });
  all.pkce = all.pkce || {}; all.yandex = all.yandex || {}; all.codes = all.codes || {}; all.tgLink = all.tgLink || {};
  _oauthCache = { key, db: all };
  return structuredClone(all);
}
function oauthStateSweepSave(all) {
  const now = Date.now();
  for (const bucket of ['pkce', 'yandex', 'codes', 'tgLink']) {
    const map = all[bucket] || (all[bucket] = {});
    for (const k of Object.keys(map)) {
      if (!map[k] || map[k].exp < now) delete map[k];
    }
    const keys = Object.keys(map);
    if (keys.length > MAX_OAUTH_ENTRIES) {
      keys.sort((a, b) => (Number(map[a] && map[a].exp) || 0) - (Number(map[b] && map[b].exp) || 0));
      for (let i = 0; i < keys.length - MAX_OAUTH_ENTRIES; i++) {
        delete map[keys[i]];
      }
    }
  }
  saveJson(OAUTH_STATE_FILE, all);
  let stat;
  try { stat = fs.statSync(OAUTH_STATE_FILE); } catch (_) {}
  _oauthCache = stat ? { key: `${stat.mtimeMs}:${stat.size}`, db: structuredClone(all) } : null;
}
function isValidOAuthInitState(s) {
  return s === '' ||
    s === 'web' ||
    s === 'consent.2026-07-22' ||
    s === 'web.consent.2026-07-22' ||
    /^(web\.)?link\.[A-Za-z0-9_-]{40,128}$/.test(s);
}
function setOAuthBindCookie(req, res, secret) {
  const securePart = isHttpsRequest(req) ? '; Secure' : '';
  appendSetCookie(res, `${oauthBindCookieName(req)}=${secret}; HttpOnly${securePart}; SameSite=Lax; Path=/; Max-Age=600`);
}
function clearOAuthBindCookie(req, res) {
  const securePart = isHttpsRequest(req) ? '; Secure' : '';
  appendSetCookie(res, `${oauthBindCookieName(req)}=; HttpOnly${securePart}; SameSite=Lax; Path=/; Max-Age=0`);
}
function verifyOAuthBindCookie(req, savedBindHash) {
  if (!savedBindHash) return true;
  const cookies = parseCookies(req);
  const secret = cookies['__Host-oauth_bind'] || cookies['oauth_bind'] || '';
  if (!secret) return false;
  const gotHash = crypto.createHash('sha256').update(secret).digest('hex');
  const a = Buffer.from(gotHash), b = Buffer.from(String(savedBindHash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function oauthCodeKey(code) { return crypto.createHash('sha256').update(String(code)).digest('hex'); }
function createOAuthCode(type, value, ttlMs = 60 * 1000) {
  const code = crypto.randomBytes(32).toString('base64url');
  const all = oauthStateAll();
  all.codes[oauthCodeKey(code)] = { type, ...value, exp: Date.now() + ttlMs };
  oauthStateSweepSave(all);
  return code;
}
function consumeOAuthCode(code, type) {
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(code)) return null;
  const all = oauthStateAll(), key = oauthCodeKey(code), value = all.codes[key];
  delete all.codes[key]; oauthStateSweepSave(all);
  return value && value.type === type && value.exp > Date.now() ? value : null;
}
const pkceStore = {
  set(k, v) { const a = oauthStateAll(); a.pkce[k] = v; oauthStateSweepSave(a); },
  get(k) { const v = oauthStateAll().pkce[k]; return v && v.exp > Date.now() ? v : undefined; },
  delete(k) { const a = oauthStateAll(); delete a.pkce[k]; oauthStateSweepSave(a); },
};
function uniqueNick(db, base) {
  let nick = String(base || 'user').replace(/[^A-Za-zА-Яа-яЁё0-9 _.-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20) || 'user';
  if (nick.length < 3 || RESERVED_NICKS.has(nick.toLowerCase())) nick = 'user';
  let candidate = nick, i = 1;
  while (RESERVED_NICKS.has(candidate.toLowerCase()) || db.users.some(u => u.nick.toLowerCase() === candidate.toLowerCase())) {
    candidate = nick + (++i);
  }
  return candidate;
}
async function socialLogin(provider, extId, displayName, req, res, state, bindHash = null) {
  // Источник входа: веб (state 'web'/'web.<...>') → редирект на сайт; иначе deep link Android.
  let web = false, realState = state || '';
  if (realState === 'web') { web = true; realState = ''; }
  else if (realState.startsWith('web.')) { web = true; realState = realState.slice(4); }
  const consentAccepted = realState === 'consent.2026-07-22';
  if (realState && realState.startsWith('link.')) {
    clearOAuthBindCookie(req, res);
    const linkGrant = consumeOAuthCode(realState.slice(5), 'link');
    const userId = linkGrant && linkGrant.userId;
    const linkOutcome = await withUsersLock(() => {
      const db = loadUsers();
      const u = userId && db.users.find(x => x.id === userId);
      if (!u) return { kind: 'expired' };
      if (u.emailVerified === false) return { kind: 'unverified' };
      const conflict = db.users.find(x => x.id !== u.id && x.linked && x.linked[provider] === String(extId));
      if (conflict) return { kind: 'conflict' };
      u.linked = u.linked || {}; u.linked[provider] = String(extId); saveUsers(db);
      return { kind: 'ok' };
    });
    if (linkOutcome.kind === 'expired') {
      if (web) {
        res.writeHead(302, { Location: 'https://anipulsetv.ru/profile?error=link_expired' });
        return res.end();
      }
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Ссылка привязки устарела или уже использована.');
    }
    if (linkOutcome.kind === 'unverified') {
      if (web) {
        res.writeHead(302, { Location: 'https://anipulsetv.ru/profile?error=email_unverified' });
        return res.end();
      }
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Подтвердите почту перед привязкой соцсети.');
    }
    if (linkOutcome.kind === 'conflict') {
      if (web) {
        res.writeHead(302, { Location: 'https://anipulsetv.ru/profile?error=already_linked' });
        return res.end();
      }
      res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Этот аккаунт соцсети уже привязан к другому профилю.');
    }
    const loc = web ? 'https://anipulsetv.ru/profile?linked=' + provider : 'https://anipulsetv.ru/auth/android-callback?linked=' + provider;
    res.writeHead(302, { Location: loc }); return res.end();
  }
  const existing = loadUsersReadOnly().users.find(u => u.linked && u.linked[provider] === String(extId));
  let preparedHash = null;
  if (!existing) {
    if (!consentAccepted) {
      clearOAuthBindCookie(req, res);
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Для создания аккаунта вернитесь в AniPulse и примите условия и согласие на обработку данных.');
    }
    preparedHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  }
  const user = await withUsersLock(() => {
    const db = loadUsers();
    let u = db.users.find(x => x.linked && x.linked[provider] === String(extId));
    if (!u) {
      if (!consentAccepted || !preparedHash) return null;
      const now = Date.now();
      u = {
        id: ++db.seq,
        nick: uniqueNick(db, displayName),
        email: provider + '_' + extId + '@social.anipulse',
        pass: preparedHash,
        linked: {}, createdAt: now,
        termsAcceptedAt: now, termsVersion: '2026-07-22',
        privacyConsentAt: now, privacyConsentVersion: '2026-07-22',
      };
      u.linked[provider] = String(extId);
      db.users.push(u); saveUsers(db);
    } else if (consentAccepted && (!u.termsAcceptedAt || !u.privacyConsentAt)) {
      const now = Date.now();
      u.termsAcceptedAt = now; u.termsVersion = '2026-07-22';
      u.privacyConsentAt = now; u.privacyConsentVersion = '2026-07-22';
      saveUsers(db);
    }
    return u;
  });
  if (!user) {
    clearOAuthBindCookie(req, res);
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('Для создания аккаунта вернитесь в AniPulse и примите условия и согласие на обработку данных.');
  }
  // Для Android куку сбрасываем сразу (обмен кода делает OkHttp в приложении без браузерных кук);
  // для Web оставляем __Host-oauth_bind до POST /alapi/auth/exchange (защита от Login CSRF).
  if (!web) clearOAuthBindCookie(req, res);
  const code = createOAuthCode('login', { userId: user.id, bindHash: web ? bindHash : null });
  const loc = web
    ? 'https://anipulsetv.ru/auth/callback?code=' + encodeURIComponent(code)
    : 'https://anipulsetv.ru/auth/android-callback?code=' + encodeURIComponent(code);
  res.writeHead(302, { Location: loc });
  res.end();
}
// CSRF-защита колбэка Яндекса: клиентский state не проверялся на возврате (login CSRF) —
// заводим свой серверный nonce и связываем его с исходным (link-)state, как у VK.
const yandexStateStore = {
  set(k, v) { const a = oauthStateAll(); a.yandex[k] = v; oauthStateSweepSave(a); },
  get(k) { const v = oauthStateAll().yandex[k]; return v && v.exp > Date.now() ? v : undefined; },
  delete(k) { const a = oauthStateAll(); delete a.yandex[k]; oauthStateSweepSave(a); },
};
async function handleOAuthYandex(req, res, isCallback) {
  try {
    const cfg = (oauthCfg().yandex) || {};
    if (!cfg.client_id) { res.writeHead(503); return res.end('yandex oauth not configured'); }
    const q = new URL('http://x' + req.url).searchParams;
    if (!isCallback) {
      if (tooMany(oauthIpHits, 'oauth-init:' + clientIp(req), 15, 60 * 1000)) {
        res.writeHead(429); return res.end('rate limit');
      }
      const rawState = q.get('state') || '';
      if (!isValidOAuthInitState(rawState)) {
        res.writeHead(400); return res.end('invalid state');
      }
      const bindSecret = crypto.randomBytes(24).toString('base64url');
      const bindHash = crypto.createHash('sha256').update(bindSecret).digest('hex');
      setOAuthBindCookie(req, res, bindSecret);
      const nonce = crypto.randomBytes(16).toString('hex');
      yandexStateStore.set(nonce, { linkState: rawState, bindHash, exp: Date.now() + 10 * 60 * 1000 });
      const url = 'https://oauth.yandex.ru/authorize?response_type=code&client_id=' + cfg.client_id +
        '&redirect_uri=' + encodeURIComponent(OAUTH_REDIRECT_BASE + '/yandex/callback') +
        '&state=' + encodeURIComponent(nonce);
      res.writeHead(302, { Location: url }); return res.end();
    }
    if (tooMany(oauthIpHits, 'oauth-cb:' + clientIp(req), 20, 60 * 1000)) {
      res.writeHead(429); return res.end('rate limit');
    }
    const code = q.get('code'), nonce = q.get('state') || '';
    const saved = yandexStateStore.get(nonce);
    if (!code || !saved) { clearOAuthBindCookie(req, res); res.writeHead(400); return res.end('no code/state'); }
    yandexStateStore.delete(nonce);
    if (!verifyOAuthBindCookie(req, saved.bindHash)) {
      clearOAuthBindCookie(req, res);
      res.writeHead(400); return res.end('invalid oauth binding');
    }
    const body = 'grant_type=authorization_code&code=' + encodeURIComponent(code) +
      '&client_id=' + cfg.client_id + '&client_secret=' + cfg.client_secret;
    const tokenResp = JSON.parse((await fetchFollow('https://oauth.yandex.ru/token', { method: 'POST', body })).body.toString());
    if (!tokenResp.access_token) { clearOAuthBindCookie(req, res); res.writeHead(502); return res.end('yandex token error'); }
    const info = JSON.parse((await fetchFollow('https://login.yandex.ru/info?format=json', {
      headers: { 'Authorization': 'OAuth ' + tokenResp.access_token },
    })).body.toString());
    if (!info.id) { clearOAuthBindCookie(req, res); res.writeHead(502); return res.end('yandex info error'); }
    await socialLogin('yandex', info.id, info.display_name || info.real_name || info.login, req, res, saved.linkState, saved.bindHash);
  } catch (e) { clearOAuthBindCookie(req, res); console.error('oauth error:', e.message); res.writeHead(502); res.end('oauth error'); }
}
async function handleOAuthVk(req, res, isCallback) {
  try {
    const cfg = (oauthCfg().vk) || {};
    if (!cfg.client_id) { res.writeHead(503); return res.end('vk oauth not configured'); }
    const q = new URL('http://x' + req.url).searchParams;
    if (!isCallback) {
      if (tooMany(oauthIpHits, 'oauth-init:' + clientIp(req), 15, 60 * 1000)) {
        res.writeHead(429); return res.end('rate limit');
      }
      const rawState = q.get('state') || '';
      if (!isValidOAuthInitState(rawState)) {
        res.writeHead(400); return res.end('invalid state');
      }
      const bindSecret = crypto.randomBytes(24).toString('base64url');
      const bindHash = crypto.createHash('sha256').update(bindSecret).digest('hex');
      setOAuthBindCookie(req, res, bindSecret);
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const state = crypto.randomBytes(16).toString('hex');
      // Код привязки хранится только на сервере и не отправляется OAuth-провайдеру.
      pkceStore.set(state, { verifier, link: rawState, bindHash, exp: Date.now() + 10 * 60 * 1000 });
      const url = 'https://id.vk.ru/authorize?response_type=code&client_id=' + cfg.client_id +
        '&redirect_uri=' + encodeURIComponent(OAUTH_REDIRECT_BASE + '/vk/callback') +
        '&state=' + encodeURIComponent(state) +
        '&code_challenge=' + challenge + '&code_challenge_method=s256&scope=vkid.personal_info';
      res.writeHead(302, { Location: url }); return res.end();
    }
    if (tooMany(oauthIpHits, 'oauth-cb:' + clientIp(req), 20, 60 * 1000)) {
      res.writeHead(429); return res.end('rate limit');
    }
    const code = q.get('code'), state = q.get('state') || '', deviceId = q.get('device_id') || '';
    const saved = pkceStore.get(state);
    if (!code || !saved) {
      clearOAuthBindCookie(req, res);
      // Диагностика в journal (без секретов и активных state).
      console.error('vk callback rejected:', JSON.stringify({
        hasCode: !!code, hasState: !!state, knownState: !!saved,
        storedCount: Object.keys(oauthStateAll().pkce).length,
        vkError: q.get('error'), vkErrorDesc: q.get('error_description'),
      }));
      const human = q.get('error')
        ? 'VK отклонил вход: ' + (q.get('error_description') || q.get('error'))
        : (!saved && state)
          ? 'Ссылка уже использована или устарела (10 мин) — вернитесь в приложение и попробуйте ещё раз'
          : 'VK не вернул код авторизации — попробуйте ещё раз';
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(human);
    }
    pkceStore.delete(state);
    if (!verifyOAuthBindCookie(req, saved.bindHash)) {
      clearOAuthBindCookie(req, res);
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('invalid oauth binding');
    }
    const body = 'grant_type=authorization_code&code=' + encodeURIComponent(code) +
      '&code_verifier=' + saved.verifier + '&client_id=' + cfg.client_id +
      '&device_id=' + encodeURIComponent(deviceId) + '&state=' + encodeURIComponent(state) +
      '&redirect_uri=' + encodeURIComponent(OAUTH_REDIRECT_BASE + '/vk/callback');
    const tokenResp = JSON.parse((await fetchFollow('https://id.vk.ru/oauth2/auth', { method: 'POST', body })).body.toString());
    if (!tokenResp.access_token) { clearOAuthBindCookie(req, res); console.error('vk token error:', tokenResp && tokenResp.error); res.writeHead(502); return res.end('vk token error'); }
    const infoResp = JSON.parse((await fetchFollow('https://id.vk.ru/oauth2/user_info', {
      method: 'POST',
      body: 'client_id=' + cfg.client_id + '&access_token=' + encodeURIComponent(tokenResp.access_token),
    })).body.toString());
    const u = infoResp.user || {};
    if (!u.user_id) { clearOAuthBindCookie(req, res); res.writeHead(502); return res.end('vk info error'); }
    const linkState = saved.link || ''; // из своего хранилища, не из эха VK
    await socialLogin('vk', u.user_id, [u.first_name, u.last_name].filter(Boolean).join(' '), req, res, linkState, saved.bindHash);
  } catch (e) { clearOAuthBindCookie(req, res); console.error('oauth error:', e.message); res.writeHead(502); res.end('oauth error'); }
}

// ===== Публичные юридические страницы =====
const LEGAL_CONTACT = 'marc.1010@yandex.ru';
const LEGAL_UPDATED = '13 ноября 2026';
const LEGAL_FILE = dataPath('legal.json');
function legalCfg() {
  return loadJson(LEGAL_FILE, {
    operatorName: 'Ившин Максим Сергеевич', operatorAddress: 'НЕ ЗАПОЛНЕНО', operatorInn: '',
    serverCountry: 'Российская Федерация', contact: LEGAL_CONTACT,
  });
}

function legalAddressText(cfg) {
  const address = String(cfg.operatorAddress || '').trim();
  if (!address || address === 'НЕ ЗАПОЛНЕНО') return '';
  const inn = String(cfg.operatorInn || '').trim();
  return ` Адрес: ${escapeHtml(address)}.${inn ? ` ИНН: ${escapeHtml(inn)}.` : ''}`;
}

function handleLegalInfo(res) {
  const cfg = legalCfg();
  const address = String(cfg.operatorAddress || '').trim();
  res.setHeader('Cache-Control', 'public, max-age=300');
  return jsonRes(res, 200, {
    operatorName: String(cfg.operatorName || 'Ившин Максим Сергеевич').trim(),
    operatorAddress: !address || address === 'НЕ ЗАПОЛНЕНО' ? '' : address,
    operatorInn: String(cfg.operatorInn || '').trim(),
    serverCountry: String(cfg.serverCountry || 'Российская Федерация').trim(),
    contact: String(cfg.contact || LEGAL_CONTACT).trim() || LEGAL_CONTACT,
    updated: LEGAL_UPDATED,
  });
}

function legalPage(title, bodyHtml) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — AniPulse</title>
<style>
  body{background:#0C0C12;color:#F2F0F7;font-family:-apple-system,Segoe UI,Roboto,sans-serif;
    max-width:720px;margin:0 auto;padding:32px 20px 64px;line-height:1.6;}
  h1{font-size:26px;background:linear-gradient(90deg,#7C4DFF,#FF4D8D);-webkit-background-clip:text;
    background-clip:text;color:transparent;}
  h2{font-size:18px;margin-top:32px;color:#F2F0F7;}
  p,li{color:#C9C6D6;font-size:15px;}
  a{color:#FF4D8D;}
  .updated{color:#8B889C;font-size:13px;margin-bottom:24px;}
  .notice{border:1px solid #FF4D8D;border-radius:12px;padding:12px;color:#F2F0F7;background:#24131d;}
</style></head><body>
<h1>AniPulse</h1>
<div class="updated">Обновлено: ${LEGAL_UPDATED}</div>
${bodyHtml}
</body></html>`;
}

function handlePrivacyPage(res) {
  const cfg = legalCfg();
  const operatorName = escapeHtml(cfg.operatorName || 'Ившин Максим Сергеевич');
  const serverCountry = escapeHtml(cfg.serverCountry || 'Российская Федерация');
  const contact = escapeHtml(cfg.contact || LEGAL_CONTACT);
  const html = legalPage('Политика конфиденциальности', `
<h2>1. Оператор</h2>
<p>Оператор персональных данных: <b>${operatorName}</b>.${legalAddressText(cfg)} Контакт: <a href="mailto:${contact}">${contact}</a>.</p>
<h2>Какие данные мы собираем</h2>
<p>При регистрации: ник, почта, пароль (хранится только в виде необратимого хеша scrypt — мы никогда не видим и не храним пароль в открытом виде). При входе через VK/Яндекс — идентификатор вашего аккаунта в этом сервисе, без пароля.</p>
<p>По желанию: аватар (готовый пресет или загруженное и обрезанное пользователем изображение), короткое «о себе», любимый жанр.</p>
<p>Для вошедших пользователей список «Моё», статусы тайтлов и прогресс серий (номер серии, позиция, длительность и время обновления) синхронизируются с сервером, чтобы продолжать просмотр на сайте и других устройствах. Эти данные доступны только владельцу аккаунта, хранятся до их удаления или удаления аккаунта и не передаются поставщикам каталога или видео. Токен входа и настройки приложения хранятся отдельно в зашифрованном хранилище Android.</p>
<p>Контент, который вы создаёте сами: комментарии, оценки тайтлов и жалобы — хранится на нашем сервере для публикации, учёта оценки и модерации. Встроенные чат, личные сообщения и друзья отключены.</p>
<p>Публичная витрина профиля и таблица лидеров: если у аккаунта есть просмотренные серии или оценки, его ник, выбранный аватар, уровень, любимый жанр, короткое описание «о себе» и агрегированная статистика просмотров (количество серий, часы просмотра, оценка активности) могут отображаться в публичном профиле <code>/u/[ник]</code> и в «Таблице лидеров» <code>/leaderboard</code> без раскрытия email, пароля, токенов и истории конкретных видео. Адрес электронной почты, статус онлайн и список продолжения просмотра посторонним не показываются.</p>
<p>Автоматически: IP-адрес (только для защиты от злоупотреблений — ограничение частоты запросов, не хранится долговременно), при добровольной отправке баг-репорта — модель устройства и версия Android.</p>
<p>Для псевдонимизированной технической статистики использования создаётся случайный идентификатор установки. После входа он может быть связан с ID аккаунта. Мы учитываем первый запуск, версию приложения, активность приложения или сайта, примерную длительность активной сессии и факт скачивания APK с нашего сайта. Идентификатор не является рекламным идентификатором или отпечатком устройства; постоянный сбор в фоне не выполняется, IP-адрес в статистике не сохраняется. При удалении аккаунта связь идентификатора с ID аккаунта удаляется.</p>
<h2>Как мы используем данные</h2>
<ul>
<li>Вход и работа аккаунта, восстановление пароля, подтверждение почты</li>
<li>Публикация комментариев, учёт рейтингов и обработка жалоб</li>
<li>Защита от спама и злоупотреблений (ограничения частоты, бан за нарушение правил)</li>
<li>Уведомления о новых сериях и упоминаниях в комментариях</li>
<li>Псевдонимизированная оценка числа активных пользователей, качества обновлений и стабильности сервиса</li>
</ul>
<h2>Кому мы передаём данные</h2>
<p>Никому не продаём и не передаём третьим лицам для рекламы. Для работы приложения используются:</p>
<ul>
<li><b>Shikimori</b> — каталог и описания тайтлов (без передачи ваших персональных данных)</li>
<li><b>Kodik, AniLibria и их CDN</b> — источники видео. При прямом воспроизведении источник получает IP-адрес устройства и стандартные технические сведения сетевого запроса; отдельные узлы Kodik могут находиться за пределами России. Ник, email, сообщения и токен AniPulse этим источникам не передаются</li>
<li><b>VK, Яндекс</b> — только если вы сами выбрали вход через них, по их собственным политикам конфиденциальности</li>
<li><b>Яндекс.Почта</b> — для отправки писем с кодом подтверждения/восстановления пароля</li>
</ul>
<p>Правовые основания: отдельное согласие пользователя, исполнение пользовательского соглашения и законный интерес в защите сервиса от злоупотреблений.</p>
<p>При прямом обращении к каталогу, CDN или источнику видео соответствующий сервис технически получает ваш IP-адрес и стандартные сетевые данные запроса. Для Kodik такая передача может осуществляться в Нидерланды. AniPulse не передаёт этим сервисам ваш ник, почту, сообщения или токен входа. Трансграничное воспроизведение допускается только после выполнения применимых требований законодательства и получения необходимого согласия пользователя.</p>
<h2>Хранение и безопасность</h2>
<p>Основная база данных находится в стране: ${serverCountry}. Пароли хешируются scrypt, токены можно отозвать, а локальный токен хранится в защищённом хранилище Android.</p>
<h2>Сроки хранения</h2>
<ul><li>аккаунт и профиль — до удаления аккаунта;</li><li>комментарии и оценки — до удаления автором, лимита хранилища или аккаунта;</li><li>псевдонимизированные события статистики — до удаления аккаунта или достижения цели обработки;</li><li>жалобы и решения модерации — до 3 лет после удаления связи с аккаунтом;</li><li>технические журналы защиты — не более 30 дней.</li></ul>
<h2>Ваши права</h2>
<p>Вы можете получить сведения об обработке, исправить данные, отозвать согласие и удалить аккаунт из экрана «Аккаунт». По запросу на ${contact} ответ или удаление выполняются не позднее 30 календарных дней, если закон не требует хранить отдельные сведения дольше.</p>
<h2>Контакты</h2>
<p>По вопросам конфиденциальности: <a href="mailto:${contact}">${contact}</a></p>
<p>Мы можем обновлять эту политику; дата последнего обновления указана вверху страницы.</p>
`);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function sendLegalPage(res, title, body) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
  res.end(legalPage(title, body));
}

function handleTermsPage(res) {
  const cfg = legalCfg();
  const operatorName = escapeHtml(cfg.operatorName || 'Ившин Максим Сергеевич');
  const contact = escapeHtml(cfg.contact || LEGAL_CONTACT);
  sendLegalPage(res, 'Пользовательское соглашение', `<h2>1. Общие условия</h2><p>AniPulse — онлайн-сервис ${operatorName} (веб-версия, Android и Android TV). Создавая аккаунт, вы принимаете эти условия. Отдельные материалы каталога могут иметь возрастную маркировку вплоть до 18+. Добровольная поддержка проекта возможна через сервис ЮMoney и не является обязательной платной подпиской.</p><h2>2. Аккаунт</h2><p>Вы отвечаете за сохранность доступа и действия в аккаунте. Аккаунт можно удалить в приложении.</p><h2>3. Пользовательский контент</h2><p>Пользователь сохраняет права на свои комментарии и даёт сервису неисключительное право показывать их в AniPulse. Встроенные чат, личные сообщения и друзья отключены. Запрещены угрозы, травля, спам, мошенничество, ненависть, порнография и нарушение чужих прав. Детали: <a href="/community-rules">Правила сообщества</a>.</p><h2>4. Модерация</h2><p>Мы можем скрыть или удалить комментарий, ограничить или заблокировать аккаунт при нарушениях. Жалобы подаются из меню комментария или профиля.</p><h2>5. Рекомендации</h2><p>Правила формирования блока «Для вас» опубликованы отдельно: <a href="/recommendations-rules">Правила рекомендательных технологий</a>.</p><h2>6. Доступность сервиса</h2><p>Функции могут развиваться и меняться, а доступность материалов зависит от внешних источников. Мы не гарантируем бесперебойную работу.</p><h2>7. Контакт</h2><p><a href="mailto:${contact}">${contact}</a></p>`);
}

function handleCommunityRulesPage(res) {
  sendLegalPage(res, 'Правила сообщества', `<h2>Будьте уважительны</h2><p>Нельзя угрожать, травить, преследовать, оскорблять или раскрывать чужие личные данные в комментариях, профиле, нике или аватаре.</p><h2>Запрещённый контент</h2><ul><li>порнография, особенно с участием несовершеннолетних;</li><li>призывы к насилию, суициду, экстремизму или ненависти;</li><li>наркотики, оружие, мошенничество, фишинг и вредоносные ссылки;</li><li>спам, реклама без согласования и нарушение авторских прав.</li></ul><h2>Спойлеры</h2><p>Отмечайте спойлеры и не раскрывайте сюжет в нике или аватаре.</p><h2>Жалобы</h2><p>Выберите «Пожаловаться» в меню комментария или профиля. Заведомо ложные жалобы также нарушают правила.</p>`);
}

function handleConsentPage(res) {
  const cfg = legalCfg();
  const operatorName = escapeHtml(cfg.operatorName || 'Ившин Максим Сергеевич');
  const contact = escapeHtml(cfg.contact || LEGAL_CONTACT);
  sendLegalPage(res, 'Согласие на обработку персональных данных', `<p>Я свободно, своей волей и в своём интересе даю ${operatorName}${legalAddressText(cfg)}, согласие на автоматизированную обработку моих данных: ника, email, ID аккаунта, аватара, профиля, оценок, списков, прогресса просмотра, псевдонимизированной технической статистики, комментариев, жалоб и технических данных.</p><p>Цели: создание и защита аккаунта, синхронизация, публикация комментариев, учёт оценок, формирование публичного рейтинга пользователей (таблицы лидеров и публичной карточки профиля по нику без раскрытия email), модерация, уведомления и техническая поддержка. Действия: сбор, запись, хранение, уточнение, использование, передача указанным в политике обработчикам, блокирование, удаление и уничтожение.</p><p>При отдельном выборе источника Kodik пользовательское устройство может передать IP-адрес и стандартные технические сведения сетевого запроса CDN, расположенному в Нидерландах, исключительно для доставки выбранного видеопотока. Ник, email, комментарии и токен AniPulse не передаются.</p><p>Согласие действует до удаления аккаунта или отзыва согласия. Отозвать его можно письмом на <a href="mailto:${contact}">${contact}</a> или удалением аккаунта. <a href="/privacy">Полная политика</a>.</p>`);
}

function handleRecommendationsRulesPage(res) {
  const contact = escapeHtml(legalCfg().contact || LEGAL_CONTACT);
  sendLegalPage(res, 'Правила рекомендательных технологий', `<h2>Как формируется блок «Для вас»</h2><p>AniPulse подбирает тайтлы автоматически на основании выбранных пользователем жанров, списка «Моё», статусов, оценок и истории просмотра. Также учитываются общая популярность и рейтинг тайтлов. Рекомендации не используются для рекламы и не основаны на чувствительных персональных данных.</p><h2>Как изменить рекомендации</h2><p>Пользователь может изменить рекомендации, обновив любимый жанр, оценки и статусы в списке «Моё», удалив отдельные записи прогресса либо аккаунт целиком. При отсутствии достаточной истории показываются общие популярные тайтлы.</p><h2>Обращения</h2><p>Сообщить о неподходящей рекомендации или запросить сведения о правилах их формирования можно по адресу <a href="mailto:${contact}">${contact}</a>.</p>`);
}

function handleRightHoldersPage(res) {
  const contact = escapeHtml(legalCfg().contact || LEGAL_CONTACT);
  const html = legalPage('Для правообладателей', `
<h2>О сервисе</h2>
<p>AniPulse — каталог и агрегатор ссылок на аниме. Мы не храним и не размещаем видеофайлы на своих серверах: воспроизведение происходит через сторонние источники (Kodik, AniLibria), уже находящиеся в открытом доступе в интернете. Описания и метаданные тайтлов берутся из открытого каталога Shikimori.</p>
<h2>Если вы правообладатель</h2>
<p>Если вы считаете, что какой-то тайтл в нашем каталоге нарушает ваши права, напишите нам, указав:</p>
<ul>
<li>Подтверждение ваших прав на произведение (документы или ссылки на официальные источники)</li>
<li>Точное название тайтла/серии и источник, на который жалоба</li>
<li>Ваши контактные данные для обратной связи</li>
</ul>
<p>Мы оперативно рассмотрим обращение и, при обоснованности претензии, уберём тайтл или конкретный источник озвучки из нашего каталога. Обратите внимание: мы можем убрать ссылку/привязку в нашем приложении, но не можем удалить сам видеофайл — он размещён на стороннем сервисе (Kodik/AniLibria), и для полного удаления также нужно обращаться напрямую к ним.</p>
<h2>Контакты</h2>
<p><a href="mailto:${contact}">${contact}</a></p>
`);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

// ===== Волна 3: «Смотреть вместе», семейные профили, аналитика, списки и голосование =====

async function handleWatchRooms(req, res) {
  const parsedUrl = new URL(req.url, 'http://local');
  const sub = parsedUrl.pathname.replace(/^\/alapi\/rooms\/?/, '');
  const parts = sub ? sub.split('/').filter(Boolean) : [];
  const ip = clientIp(req);

  // POST /alapi/rooms — создать комнату (только со статусом «Хранитель»)
  if (parts.length === 0 && req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите в аккаунт, чтобы создать комнату' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (tooMany(userActionHits, 'room-create:' + user.id, 20, 15 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком частое создание комнат, подождите немного' });
    }
    const u = loadUsersReadOnly()._byId.get(user.id) || user;
    const sup = supporterPublicInfo(u);
    if (!sup.plusActive) {
      return jsonRes(res, 403, { error: 'Создавать комнаты можно со статусом «Хранитель», а подключаться по коду друга — бесплатно' });
    }
    const b = await readBody(req, 4096);
    if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
    const animeId = Number(b && b.animeId);
    if (!Number.isFinite(animeId) || animeId <= 0 || BLOCKED_ANIME_IDS.has(Math.floor(animeId))) {
      return jsonRes(res, 400, { error: 'Некорректный тайтл для комнаты' });
    }
    const room = watchPartyHub.createRoom({
      hostUserId: u.id,
      hostNick: u.nick,
      hostPlus: sup.plusActive,
      hostPatron: sup.patronActive,
      animeId,
      animeTitle: b && b.animeTitle,
      episode: b && b.episode,
      dub: b && b.dub,
      positionSec: b && b.positionSec,
      playing: Boolean(b && b.playing),
    });
    if (!room) return jsonRes(res, 503, { error: 'Не удалось создать комнату' });
    return jsonRes(res, 200, {
      ok: true,
      room,
      shareUrl: `https://anipulsetv.ru/watch/${room.animeId}/${room.episode}?room=${room.code}`,
    });
  }

  if (parts.length === 0) return jsonRes(res, 405, { error: 'method' });
  const code = parts[0];
  const action = parts[1] || '';

  // GET /alapi/rooms/<CODE> — получить состояние комнаты (бесплатно для всех, включая гостей)
  if (!action && req.method === 'GET') {
    if (tooMany(proxyIpHits, 'room-get:' + ip, 240, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const snap = watchPartyHub.getRoomSnapshot(code);
    if (!snap) return jsonRes(res, 404, { error: 'Комната не найдена или уже закрыта' });
    return jsonRes(res, 200, { ok: true, room: snap });
  }

  // GET /alapi/rooms/<CODE>/stream — SSE-поток синхронизации (бесплатно для всех)
  if (action === 'stream' && req.method === 'GET') {
    const user = authUser(req);
    const fullUser = user ? (loadUsersReadOnly()._byId.get(user.id) || user) : null;
    const sup = fullUser ? supporterPublicInfo(fullUser) : null;
    const guestName = String(parsedUrl.searchParams.get('guest') || '').trim();
    const attached = watchPartyHub.attachSse(code, req, res, {
      ip,
      userId: fullUser ? fullUser.id : null,
      nick: fullUser ? fullUser.nick : (guestName || 'Гость'),
      plusActive: Boolean(sup && sup.plusActive),
      patronActive: Boolean(sup && sup.patronActive),
    });
    if (attached.error) return jsonRes(res, attached.status || 404, { error: attached.error });
    return;
  }

  // POST /alapi/rooms/<CODE>/sync — обновить таймкод/паузу/серию (только хост)
  if (action === 'sync' && req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'auth' });
    if (tooMany(userActionHits, 'room-sync:' + user.id, 180, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const b = await readBody(req, 4096);
    if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
    const out = watchPartyHub.syncRoom(code, user.id, b || {});
    if (out.error) return jsonRes(res, out.status || 400, { error: out.error });
    return jsonRes(res, 200, out);
  }

  // POST /alapi/rooms/<CODE>/chat — сообщение в мини-чат комнаты (бесплатно для всех участников)
  if (action === 'chat' && req.method === 'POST') {
    const user = authUser(req);
    const fullUser = user ? (loadUsersReadOnly()._byId.get(user.id) || user) : null;
    if (fullUser && isBanned(fullUser)) return jsonRes(res, 403, { error: banMessage(fullUser) });
    const rateKey = fullUser ? `room-chat:u:${fullUser.id}` : `room-chat:ip:${ip}`;
    if (tooMany(userActionHits, rateKey, 20, 60_000)) {
      return jsonRes(res, 429, { error: 'Не пишите так часто, подождите пару секунд' });
    }
    const b = await readBody(req, 4096);
    if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
    const sup = fullUser ? supporterPublicInfo(fullUser) : null;
    const out = watchPartyHub.addChatMessage(code, {
      userId: fullUser ? fullUser.id : null,
      nick: fullUser ? fullUser.nick : String(b && b.nick || 'Гость'),
      plusActive: Boolean(sup && sup.plusActive),
      patronActive: Boolean(sup && sup.patronActive),
      text: b && b.text,
    });
    if (out.error) return jsonRes(res, out.status || 400, { error: out.error });
    return jsonRes(res, 200, out);
  }

  // POST /alapi/rooms/<CODE>/close — закрыть комнату (только хост)
  if (action === 'close' && req.method === 'POST') {
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'auth' });
    const out = watchPartyHub.closeRoom(code, user.id);
    if (out.error) return jsonRes(res, out.status || 400, { error: out.error });
    return jsonRes(res, 200, out);
  }

  return jsonRes(res, 405, { error: 'method' });
}

async function handleFamilyProfiles(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method === 'GET') {
    const u = loadUsersReadOnly()._byId.get(user.id) || user;
    const sup = supporterPublicInfo(u);
    return jsonRes(res, 200, { ok: true, ...listUserProfiles(u, sup.plusActive) });
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'profiles:' + user.id, 30, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много запросов' });
  }
  const b = await readBody(req, 4096);
  if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
  const result = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return { status: 404, error: 'user' };
    const sup = supporterPublicInfo(u);
    const mut = applyProfileMutation(u, b || {}, sup.plusActive);
    if (mut.status === 200) saveUsers(db);
    return mut;
  });
  if (result.status === 200 && result.deletedId) {
    const all = loadJson(SYNC_FILE, { users: {} });
    const delKey = `${user.id}::${result.deletedId}`;
    if (all.users && all.users[delKey]) {
      delete all.users[delKey];
      saveJson(SYNC_FILE, all);
      flushSyncStore();
    }
  }
  return jsonRes(res, result.status, result);
}

async function handleProfileAnalytics(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  const parsedUrl = new URL(req.url, 'http://local');
  const fullUser = loadUsersReadOnly()._byId.get(user.id) || user;
  const sup = supporterPublicInfo(fullUser);
  const { profileId, slotKey } = resolveSyncSlotKey(fullUser, parsedUrl.searchParams.get('profileId'));
  const syncDb = loadJson(SYNC_FILE, { users: {} });
  const entry = (syncDb.users && syncDb.users[slotKey]) || { progress: {}, favorites: {} };
  const stats = calculateUserStats(user.id, entry, { period: 'all' });
  const analytics = buildUserAnalytics(fullUser, entry, {
    plusActive: sup.plusActive,
    streakDays: stats.streakDays,
    level: stats.level,
  });
  return jsonRes(res, 200, { ok: true, profileId, supporter: sup, ...analytics });
}

async function handleProfileExport(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(userActionHits, 'export:' + user.id, 15, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много экспортов, подождите пару минут' });
  }
  const parsedUrl = new URL(req.url, 'http://local');
  const fullUser = loadUsersReadOnly()._byId.get(user.id) || user;
  const { profileId, slotKey } = resolveSyncSlotKey(fullUser, parsedUrl.searchParams.get('profileId'));
  const syncDb = loadJson(SYNC_FILE, { users: {} });
  const entry = (syncDb.users && syncDb.users[slotKey]) || { progress: {}, favorites: {}, moments: [] };
  const favorites = Object.values(entry.favorites || {}).filter(f => f && !f.deleted && f.status !== 'none');
  const progress = Object.values(entry.progress || {}).filter(p => p && !p.deleted).map(p => ({
    animeId: p.animeId,
    episode: p.episode,
    title: p.title,
    dubId: p.dubId,
    watched: Boolean(p.watched),
    positionMs: p.positionMs,
    durationMs: p.durationMs,
    updatedAt: p.updatedAt,
  }));
  return jsonRes(res, 200, {
    ok: true,
    exportedAt: new Date().toISOString(),
    nick: fullUser.nick,
    profileId,
    favorites,
    progress,
    customLists: publicCustomLists(fullUser),
    moments: Array.isArray(entry.moments) ? entry.moments : [],
  });
}

async function handleCustomLists(req, res) {
  const parsedUrl = new URL(req.url, 'http://local');
  if (parsedUrl.pathname === '/alapi/lists/public' && req.method === 'GET') {
    const nick = String(parsedUrl.searchParams.get('nick') || '').trim().toLowerCase();
    const slug = String(parsedUrl.searchParams.get('slug') || '').trim().toLowerCase();
    if (!nick) return jsonRes(res, 400, { error: 'Укажите ник' });
    const target = loadUsersReadOnly()._byNick.get(nick);
    if (!target || isBanned(target)) return jsonRes(res, 404, { error: 'Пользователь не найден' });
    const pub = publicCustomLists(target).filter(l => l.isPublic);
    if (slug) {
      const found = pub.find(l => l.slug.toLowerCase() === slug || l.id.toLowerCase() === slug);
      if (!found) return jsonRes(res, 404, { error: 'Подборка не найдена или скрыта' });
      return jsonRes(res, 200, {
        ok: true,
        owner: { nick: target.nick, supporter: supporterCompactInfo(target) },
        list: found,
      });
    }
    return jsonRes(res, 200, {
      ok: true,
      owner: { nick: target.nick, supporter: supporterCompactInfo(target) },
      lists: pub,
    });
  }

  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method === 'GET') {
    const u = loadUsersReadOnly()._byId.get(user.id) || user;
    const sup = supporterPublicInfo(u);
    return jsonRes(res, 200, { ok: true, plusActive: sup.plusActive, lists: publicCustomLists(u) });
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  if (tooMany(userActionHits, 'lists:' + user.id, 60, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много изменений, подождите немного' });
  }
  const b = await readBody(req, 16_384);
  if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
  const result = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return { status: 404, error: 'user' };
    const sup = supporterPublicInfo(u);
    const mut = applyCustomListMutation(u, b || {}, sup.plusActive);
    if (mut.status === 200) saveUsers(db);
    return mut;
  });
  return jsonRes(res, result.status, result);
}

async function handleFeatureVotes(req, res) {
  const user = authUser(req);
  const fullUser = user ? (loadUsersReadOnly()._byId.get(user.id) || user) : null;
  const sup = fullUser ? supporterPublicInfo(fullUser) : null;
  if (req.method === 'GET') {
    const store = loadJson(FEATURE_VOTES_FILE, { byUser: {} });
    return jsonRes(res, 200, {
      ok: true,
      ...buildVotesView(store, fullUser ? fullUser.id : null, Boolean(sup && sup.plusActive)),
    });
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (!fullUser) return jsonRes(res, 401, { error: 'Войдите, чтобы голосовать за новые функции' });
  if (isBanned(fullUser)) return jsonRes(res, 403, { error: banMessage(fullUser) });
  if (tooMany(userActionHits, 'votes:' + fullUser.id, 30, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком частые нажатия, подождите немного' });
  }
  const b = await readBody(req, 2048);
  if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
  const store = loadJson(FEATURE_VOTES_FILE, { byUser: {} });
  const out = toggleFeatureVote(store, fullUser.id, b && b.featureId, Boolean(sup && sup.plusActive));
  if (out.status === 200) saveJson(FEATURE_VOTES_FILE, store);
  return jsonRes(res, out.status, out);
}

// Любой не пойманный throw в async-хендлере раньше становился unhandledRejection
// и валил весь процесс (полный даунтайм до рестарта systemd). Теперь: 500 клиенту,
// лог в journal, сервер живёт дальше.
const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error('handler error:', String(req.url || '').split('?', 1)[0], e);
    try {
      if (!res.headersSent) jsonRes(res, 500, { error: 'Внутренняя ошибка сервера' });
      else res.end();
    } catch (_) { /* сокет уже закрыт */ }
  });
});
async function route(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Vary', 'Origin');
  // CORS для веб-клиента (anipulsetv.ru + локальная разработка при ANIPULSE_DEV_CORS=1).
  const origin = req.headers['origin'] || '';
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-AniPulse-Client');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'X-Session-Cookie');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const reqPath = String(req.url || '').split('?', 1)[0];
  if (/^\/alapi\/(?:auth\/|profile(?:$|\/)|profiles(?:$|\/)|lists(?:$|\/)|votes(?:$|\/)|rooms(?:$|\/)|sync(?:$|\/)|stats\/|admin\/|reports(?:$|\/)|blocks(?:$|\/))/.test(reqPath)) {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  }
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && extractAuthToken(req).viaCookie) {
    if (!isAllowedOrigin(origin)) {
      return jsonRes(res, 403, { error: 'csrf' });
    }
  }
  if (req.url === '/.well-known/assetlinks.json') {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return jsonRes(res, 200, [{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'com.anipulse.app',
        sha256_cert_fingerprints: ['4D:53:4C:C7:64:4D:F0:D7:3A:0A:4A:34:30:EA:BB:90:DB:FB:BB:30:8F:FC:4D:6F:F9:22:C1:32:B7:EE:AB:62'],
      },
    }]);
  }
  if (req.url === '/privacy') return handlePrivacyPage(res);
  if (req.url === '/terms') return handleTermsPage(res);
  if (req.url === '/community-rules') return handleCommunityRulesPage(res);
  if (req.url === '/personal-data-consent') return handleConsentPage(res);
  if (req.url === '/recommendations-rules') return handleRecommendationsRulesPage(res);
  if (req.url === '/for-right-holders') { res.writeHead(308, { Location: '/rightholders' }); return res.end(); }
  if (req.url === '/rightholders') return handleRightHoldersPage(res);
  if (req.url === '/alapi/legal') return handleLegalInfo(res);
  if (req.url.startsWith('/auth/android-callback')) {
    const html = legalPage('Возврат в приложение', '<h2>Вернитесь в AniPulse</h2><p>Если приложение не открылось автоматически, установите актуальную версию приложения и повторите вход.</p>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  const dubsM = req.url.match(/^\/alapi\/kodik-dubs\?shikimoriId=(\d+)/);
  if (dubsM) {
    if (tooMany(proxyIpHits, 'kodik-dubs:' + clientIp(req), 60, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    if (BLOCKED_ANIME_IDS.has(Number(dubsM[1]))) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'not found' }));
    }
    return handleKodikDubs(dubsM[1], res);
  }
  const findM = req.url.match(/^\/alapi\/kodik-find\?shikimoriId=(\d+)/);
  if (findM) {
    if (tooMany(proxyIpHits, 'kodik-find:' + clientIp(req), 60, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    if (BLOCKED_ANIME_IDS.has(Number(findM[1]))) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'not found' }));
    }
    return handleKodikFind(findM[1], res);
  }
  const kodikM = req.url.match(/^\/alapi\/kodik\?link=([^&]+)(?:&episode=(\d+))?/);
  if (kodikM) {
    if (tooMany(proxyIpHits, 'kodik:' + clientIp(req), 40, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    return handleKodik(safeDecodeURIComponent(kodikM[1]), kodikM[2], res, req);
  }
  if (req.url.startsWith('/alapi/anilibria-find')) {
    if (tooMany(proxyIpHits, 'al-find:' + clientIp(req), 60, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    return handleAnilibriaFind(req, res);
  }
  if (req.url.startsWith('/alapi/internal/tg/')) return handleInternalTg(req, res);
  if (req.url.startsWith('/alapi/import/shikimori')) return handleImportShikimori(req, res);
  if (req.url.startsWith('/alapi/moments')) return handleMoments(req, res);
  if (req.url.startsWith('/alapi/banner-upload')) return handleBannerUpload(req, res);
  if (req.url.startsWith('/alapi/banner-img')) return handleBannerImg(req, res);
  if (req.url.startsWith('/alapi/auth/tv-code')) return handleTvLoginCode(req, res);
  if (req.url.startsWith('/alapi/auth/tv-poll')) return handleTvLoginPoll(req, res);
  if (req.url.startsWith('/alapi/auth/tv-approve')) return handleTvLoginApprove(req, res);
  if (req.url.startsWith('/alapi/auth/tg-link-code')) return handleTgLinkCode(req, res);
  if (req.url.startsWith('/alapi/auth/tg-unlink')) return handleTgUnlink(req, res);
  if (req.url.startsWith('/alapi/auth/tg-test')) return handleTgTestPush(req, res);
  if (req.url.startsWith('/alapi/donate/yoomoney-webhook')) return handleYooMoneyWebhook(req, res);
  if (req.url.startsWith('/alapi/donate/pay')) return handleDonatePay(req, res);
  if (req.url.startsWith('/alapi/donate/config')) return handleDonateConfig(req, res);
  if (req.url.startsWith('/alapi/bugreport')) return handleBugReport(req, res);
  if (req.url.startsWith('/alapi/analytics/heartbeat')) return handleAnalyticsHeartbeat(req, res);
  if (req.url.startsWith('/alapi/announcements')) return handlePublicAnnouncement(req, res);
  if (req.url.startsWith('/alapi/admin/')) return handleAdmin(req, res);
  if (req.url.startsWith('/alapi/blocks') || req.url.startsWith('/alapi/reports')) return handleModeration(req, res);
  if (req.url.startsWith('/alapi/user')) return handleUserCard(req, res);
  if (req.url.startsWith('/alapi/rooms')) return handleWatchRooms(req, res);
  if (req.url.startsWith('/alapi/profiles')) return handleFamilyProfiles(req, res);
  if (req.url.startsWith('/alapi/lists')) return handleCustomLists(req, res);
  if (req.url.startsWith('/alapi/votes')) return handleFeatureVotes(req, res);
  if (req.url.startsWith('/alapi/profile/analytics')) return handleProfileAnalytics(req, res);
  if (req.url.startsWith('/alapi/profile/export')) return handleProfileExport(req, res);
  if (req.url.startsWith('/alapi/profile/supporter')) return handleProfileSupporter(req, res);
  if (req.url.startsWith('/alapi/profile')) return handleProfileUpdate(req, res);
  if (req.url.startsWith('/alapi/friends') || req.url.startsWith('/alapi/dm') || req.url.startsWith('/alapi/chat')) {
    return jsonRes(res, 410, {
      error: 'Встроенное общение отключено',
      code: 'SOCIAL_FEATURE_REMOVED',
      message: 'Чаты, личные сообщения и друзья больше недоступны. Используйте официальное сообщество AniPulse.',
    });
  }
  if (req.url.startsWith('/alapi/notifications')) return handleNotifications(req, res);
  if (req.url.startsWith('/alapi/comments')) return handleComments(req, res);
  if (req.url.startsWith('/alapi/sync')) return handleSync(req, res);
  if (req.url.startsWith('/alapi/leaderboard')) return handleLeaderboard(req, res);
  if (req.url.startsWith('/alapi/stats/me')) return handleMyStats(req, res);
  if (req.url.startsWith('/alapi/rating')) return handleRating(req, res);
  if (req.url.startsWith('/alapi/avatar-upload')) return handleAvatarUpload(req, res);
  if (req.url.startsWith('/alapi/avatar-img')) return handleAvatarImg(req, res);
  if (req.url.startsWith('/alapi/avatar')) return handleAvatar(req, res);
  if (req.url.startsWith('/alapi/auth/yandex/callback')) return handleOAuthYandex(req, res, true);
  if (req.url.startsWith('/alapi/auth/yandex')) return handleOAuthYandex(req, res, false);
  if (req.url.startsWith('/alapi/auth/vk/callback')) return handleOAuthVk(req, res, true);
  if (req.url.startsWith('/alapi/auth/vk')) return handleOAuthVk(req, res, false);
  const authM = req.url.match(/^\/alapi\/auth\/([a-z-]+)/);
  if (authM) return handleAuth(req, res, authM[1]);
  if (req.url.startsWith('/alapi/app-version')) return handleAppVersion(res);
  if (req.url.startsWith('/alapi/apk')) {
    if (tooMany(proxyIpHits, 'apk:' + clientIp(req), 10, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    return handleApkDownload(req, res);
  }
  if (req.url.startsWith('/alapi/anilibria-updates')) return handleAnilibriaUpdates(res);
  const poster = req.url.match(/^\/alapi\/poster\/(\d+)/);
  if (poster) {
    if (tooMany(proxyIpHits, 'poster:' + clientIp(req), 90, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    if (BLOCKED_ANIME_IDS.has(Number(poster[1]))) {
      res.writeHead(404); return res.end('no poster');
    }
    return handlePoster(poster[1], res);
  }

  const m = req.url.match(/^\/alapi\/([a-z0-9]+)\/(.*)$/);
  if (!m) { res.writeHead(404); return res.end('not found'); }
  const alias = m[1];
  const base = UPSTREAMS[alias];
  if (!base) { res.writeHead(404); return res.end('unknown source'); }
  let normalizedUrl;
  try {
    normalizedUrl = new URL(base + '/' + m[2]);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'invalid proxy target' }));
  }
  const target = normalizedUrl.toString();
  const policy = publicProxyPolicy(alias, target);
  if (!policy) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'proxy route is not allowed' }));
  }
  const isDirectLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)
    && !req.headers['x-forwarded-for'];
  if (alias === 'shikimori') {
    const detail = normalizedUrl.pathname.match(/^\/api\/animes\/(\d+)(?:[/-].*)?$/) ||
      normalizedUrl.pathname.match(/^\/uploads\/poster\/animes\/(\d+)\//) ||
      normalizedUrl.pathname.match(/^\/system\/animes\/(?:original|preview|x48|x96)\/(\d+)\./);
    if (detail && BLOCKED_ANIME_IDS.has(Number(detail[1]))) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'not found' }));
    }
  }
  // Постеры не меняются по URL — неделя клиентского кэша (дисковый кэш Coil),
  // повторные заходы в каталог больше не тянут картинки по сети вообще.
  // Кэш проверяем ДО строгого IP-лимита на апстрим, чтобы пользователи за общим IP VPN
  // не получали 429 на уже закэшированных ответах каталога и постеров.
  const maybeEdgeRewrite = (buf) => (
    alias === 'anilibria' && policy.kind === 'json' && isTrustedEdgeProxy(req)
      ? rewriteAnilibriaForEdge(buf)
      : buf
  );
  const store = policy.kind === 'json' ? jsonCache : cache;
  const hit = store.get(target);
  if (hit) {
    if (!isDirectLoopback && tooMany(proxyIpHits, `proxy-hit:${clientIp(req)}`, 1800, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '60' });
      return res.end(JSON.stringify({ error: 'too many proxy requests' }));
    }
    res.writeHead(hit.status, safeProxyHeaders(hit.ctype, { cacheHit: true }));
    return res.end(maybeEdgeRewrite(hit.body));
  }
  const proxyLimit = isDirectLoopback ? 1200 : 300;
  if (tooMany(proxyIpHits, `proxy:${clientIp(req)}`, proxyLimit, 60_000)) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '60' });
    return res.end(JSON.stringify({ error: 'too many proxy requests' }));
  }

  // Сходить к источнику и положить удачный ответ в кэш. Один запрос на адрес,
  // сколько бы клиентов его ни ждали. Результат: { ok, body, ctype, noStore }
  // или { ok: false, status, error, retryAfter }.
  const load = () => {
    let pending = proxyInflight.get(target);
    if (pending) return pending;
    pending = (async () => {
      if (activeUpstream >= MAX_PROXY_INFLIGHT) {
        return { ok: false, status: 503, error: 'proxy is busy', retryAfter: '2' };
      }
      if (alias === 'aniskip' && activeAniskipUpstream >= MAX_ANISKIP_INFLIGHT) {
        return { ok: false, status: 503, error: 'aniskip busy', retryAfter: '2' };
      }
      if (alias === 'shikimori' && policy.kind === 'json' && !(await shikiTurn())) {
        return { ok: false, status: 429, error: 'upstream request failed' };
      }
      if (activeUpstream >= MAX_PROXY_INFLIGHT) {
        return { ok: false, status: 503, error: 'proxy is busy', retryAfter: '2' };
      }
      activeUpstream++;
      if (alias === 'aniskip') activeAniskipUpstream++;
      let r;
      try {
        r = await (policy.kind === 'json'
          ? fetchJsonUpstream(target, { maxBytes: policy.maxBytes })
          : fetchFollow(target, { maxBytes: policy.maxBytes }));
      } finally {
        activeUpstream--;
        if (alias === 'aniskip') activeAniskipUpstream--;
      }
      if (alias === 'aniskip' && r.status === 404) {
        // Отрицательный кэш 404 AniSkip на 10 мин: свежие онгоинги и несовпавшие длины
        // не долбят upstream на каждом зрителе и не выедают лимит MAX_PROXY_INFLIGHT.
        const negExp = Date.now() + ANISKIP_NEG_TTL_MS;
        store.set(target, {
          status: 404,
          body: Buffer.from('{"found":false,"results":[]}'),
          ctype: 'application/json; charset=utf-8',
          exp: negExp,
          staleUntil: negExp,
        });
        return { ok: false, status: 404, error: 'not found' };
      }
      if (r.status < 200 || r.status >= 300) {
        return { ok: false, status: r.status >= 400 && r.status <= 599 ? r.status : 502, error: 'upstream request failed' };
      }
      let body;
      let ctype;
      if (policy.kind === 'json') {
        let parsed;
        try { parsed = JSON.parse(r.body.toString('utf8')); } catch (_) {
          return { ok: false, status: 502, error: 'invalid upstream JSON' };
        }
        if (alias === 'shikimori') {
          sanitizeShikimoriPayload(parsed);
        }
        body = Buffer.from(JSON.stringify(parsed));
        ctype = 'application/json; charset=utf-8';
      } else {
        ctype = detectRasterContentType(r.body);
        if (!ctype || !isSafeProxyContentType(ctype)) {
          return { ok: false, status: 502, error: 'invalid upstream image' };
        }
        body = r.body;
      }
      if (alias === 'shikimori' && policy.kind === 'json') {
        const filtered = filterBlockedAnimePayload(normalizedUrl.pathname, body);
        if (filtered) {
          if (filtered.blockedSingle) {
            return { ok: false, status: 404, error: 'not found' };
          }
          body = filtered.body;
        }
      }
      const now = Date.now();
      const exp = now + (policy.kind === 'image' ? IMG_TTL_MS : jsonTtl(alias, target));
      store.set(target, {
        status: 200,
        body,
        ctype,
        exp,
        // JSON при отказе источника отдаём до суток давности — см. jsonCache.
        staleUntil: policy.kind === 'json' ? now + STALE_TTL_MS : exp,
      });
      return { ok: true, body, ctype };
    })();
    proxyInflight.set(target, pending);
    pending.then(() => proxyInflight.delete(target), () => proxyInflight.delete(target));
    return pending;
  };

  // Устаревшая копия есть — отдаём её сразу, а свежую подтягиваем в фоне:
  // человек не ждёт ни очереди к Shikimori, ни его отказа, а кэш обновится
  // к следующему заходу. Устаревшее описание лучше упавшей карточки.
  const stale = store.getStale(target);
  if (stale && stale.status === 200) {
    res.writeHead(200, { ...safeProxyHeaders(stale.ctype), 'X-Cache': 'STALE' });
    res.end(maybeEdgeRewrite(stale.body));
    load().catch((e) => console.error('proxy refresh error:', alias, e.message));
    return;
  }

  try {
    const result = await load();
    if (!result.ok) {
      const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
      if (result.retryAfter) headers['Retry-After'] = result.retryAfter;
      res.writeHead(result.status, headers);
      return res.end(JSON.stringify({ error: result.error }));
    }
    if (result.noStore) {
      res.writeHead(200, { 'Content-Type': result.ctype, 'Cache-Control': 'no-store' });
      return res.end(maybeEdgeRewrite(result.body));
    }
    res.writeHead(200, safeProxyHeaders(result.ctype));
    return res.end(maybeEdgeRewrite(result.body));
  } catch (e) {
    console.error('proxy error:', alias, e.message);
    res.writeHead(502);
    res.end('gateway error');
  }
}
// Страховка на случай промисов вне запросов (таймеры, почта): лог вместо падения процесса.
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
const LISTEN_PORT = Number(process.env.ANIPULSE_PORT || 8090);
server.listen(LISTEN_PORT, '127.0.0.1', () => console.log(`AniPulse gateway on 127.0.0.1:${LISTEN_PORT}`));
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;
server.maxRequestsPerSocket = 100;
