'use strict';

// Безопасный HTTP/HTTPS-клиент апстримов, фильтрация запрещённых тайтлов,
// санитайзер ответов Shikimori и батчинг/фолбэк постеров.

const http = require('http');
const https = require('https');
const tls = require('tls');
const { URL } = require('url');
const { createRateLimiter } = require('./upstream-throttle');
const {
  assertSafeHttpsUrl,
  createSafeLookup,
  isShikimoriPosterPath,
  publicProxyPolicy,
} = require('./proxy-security');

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

// Контент, исключённый из каталога для публикации APK в РФ (ID включают сезоны/спецвыпуски).
const BLOCKED_ANIME_IDS = new Set([
  1535, 2994, // Death Note
  226, 376,   // Elfen Lied
  34542,      // Inuyashiki
  22319, 27899, 36511, 37799, 30458, 31297, // Tokyo Ghoul
]);

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const FETCH_DEADLINE_MS = 30_000;
const DIRECT_BLOCK_BACKOFF_MS = 45 * 60 * 1000;
const DIRECT_PROBE_TIMEOUT_MS = 2000;
const ANILIST_COVER_DEADLINE_MS = 4000;

const TTL_MS = 10 * 60 * 1000;
const TITLE_TTL_MS = 6 * 60 * 60 * 1000;
const ANISKIP_TTL_MS = 60 * 60 * 1000;
const ANISKIP_NEG_TTL_MS = 10 * 60 * 1000;
const STALE_TTL_MS = 24 * 60 * 60 * 1000;
const TITLE_STALE_TTL_MS = 72 * 60 * 60 * 1000;
const IMG_TTL_MS = 6 * 60 * 60 * 1000;
const POSTER_TTL_MS = 24 * 60 * 60 * 1000;

const PROXY_FALLBACK_HOSTS = new Set([
  'shikimori.io',
  'shiki.one',
  'api.jikan.moe',
  's4.anilist.co',
  'cdn.myanimelist.net',
  'graphql.anilist.co',
]);

const ALLOWED_PROXY_CONNECT_HOSTS = new Set([...PROXY_FALLBACK_HOSTS, 'kodik-api.com']);

const DETERMINISTIC_UPSTREAM_ERRORS = [
  'upstream response too large',
  'too many redirects',
  'upstream redirect host is not allowed',
  'private or reserved upstream address',
  'upstream resolved to a private or reserved address',
  'only https upstreams are allowed',
  'non-standard upstream port is not allowed',
  'upstream credentials in url are not allowed',
  'local upstream is not allowed',
];

function isDeterministicUpstreamError(err) {
  const msg = String(err && err.message || '').toLowerCase();
  if (!msg) return false;
  return DETERMINISTIC_UPSTREAM_ERRORS.some((marker) => msg.includes(marker));
}

function normalizeShikimoriScore(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!/^\d+\.\d{3,}$/.test(trimmed)) return raw;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 10) return raw;
  return num === 0 ? '0.0' : num.toFixed(2);
}

function sanitizeShikimoriPayload(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) sanitizeShikimoriPayload(item);
    return value;
  }
  if (typeof value.score === 'string') value.score = normalizeShikimoriScore(value.score);
  for (const key of ['english', 'japanese', 'synonyms']) {
    if (Array.isArray(value[key])) value[key] = value[key].filter((x) => typeof x === 'string' && x.length > 0);
  }
  if (value.anime && typeof value.anime === 'object') sanitizeShikimoriPayload(value.anime);
  return value;
}

function filterBlockedAnimePayload(path, body) {
  if (!String(path).startsWith('/api/')) return null;
  let data;
  try { data = JSON.parse(body.toString()); } catch { return null; }
  const isBlocked = (x) => !!x && (
    BLOCKED_ANIME_IDS.has(Number(x.id)) || BLOCKED_ANIME_IDS.has(Number(x.anime && x.anime.id))
  );
  if (Array.isArray(data)) {
    const filtered = data.filter(x => !isBlocked(x));
    return filtered.length !== data.length ? { body: Buffer.from(JSON.stringify(filtered)), blockedSingle: false } : null;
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
          !removedIds.has(Number(l && l.source_id)) && !removedIds.has(Number(l && l.target_id)) &&
          !removedIds.has(Number(l && l.source)) && !removedIds.has(Number(l && l.target)));
      }
      return { body: Buffer.from(JSON.stringify(next)), blockedSingle: false };
    }
  }
  return null;
}

function isShikimoriTitlePath(alias, target) {
  if (alias !== 'shikimori') return false;
  const path = new URL(target).pathname;
  return /^\/api\/animes\/\d+(?:\/|$)/.test(path) || path === '/api/genres';
}

function jsonTtl(alias, target) {
  if (alias === 'aniskip') return ANISKIP_TTL_MS;
  if (isShikimoriTitlePath(alias, target)) {
    return TITLE_TTL_MS;
  }
  return TTL_MS;
}

function jsonStaleTtl(alias, target) {
  return isShikimoriTitlePath(alias, target) ? TITLE_STALE_TTL_MS : STALE_TTL_MS;
}

function stripCrossOriginAuthHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers).filter(([k]) => !['authorization', 'cookie', 'proxy-authorization'].includes(k.toLowerCase())),
  );
}

function createUpstreamHttp({ kodikProxy = '', fetchDirectImpl = null, fetchProxyImpl = null } = {}) {
  const safeLookup = createSafeLookup();
  const proxyPreferredHosts = new Map();
  const shikiLimiter = createRateLimiter({
    limits: [{ windowMs: 1000, max: 5 }, { windowMs: 60_000, max: 85 }],
    maxWaitMs: 6000,
  });

  async function shikiTurn() {
    const waitMs = shikiLimiter.take();
    if (waitMs === null) return false;
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    return true;
  }
  shikiTurn.retryAfterMs = () => shikiLimiter.retryAfterMs();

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
      const h = { 'User-Agent': UA, Accept: 'application/json, text/html, image/*, */*', ...headers };
      if (cookieHeader) h.Cookie = cookieHeader;
      if (body) {
        if (!Object.keys(h).some(key => key.toLowerCase() === 'content-type')) h['Content-Type'] = 'application/x-www-form-urlencoded';
        h['Content-Length'] = Buffer.byteLength(body);
      }
      let settled = false;
      let deadlineTimer = null;
      const finish = (fn, val) => {
        if (!settled) { settled = true; if (deadlineTimer) clearTimeout(deadlineTimer); fn(val); }
      };
      const req = https.request(u, { method, headers: h, lookup: safeLookup }, (res) => {
        const updatedCookies = { ...originCookies };
        (res.headers['set-cookie'] || []).forEach((c) => {
          const [pair] = c.split(';');
          const idx = pair.indexOf('=');
          if (idx > 0) updatedCookies[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
        });
        cookieJar.set(u.origin, updatedCookies);
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          let next;
          try { next = assertSafeHttpsUrl(new URL(res.headers.location, u)); } catch (e) { res.resume(); return finish(reject, e); }
          if (!redirectAllowed(u, next)) { res.resume(); return finish(reject, new Error('upstream redirect host is not allowed')); }
          const keepMethod = res.statusCode === 307 || res.statusCode === 308;
          const nextHeaders = next.origin === u.origin ? headers : stripCrossOriginAuthHeaders(headers);
          res.resume();
          return finish(resolve, fetchFollowDirect(next.toString(), {
            cookieJar, redirects: redirects + 1, method: keepMethod ? method : 'GET',
            body: keepMethod ? body : null, headers: nextHeaders, maxBytes, redirectAllowed, deadlineAt,
          }));
        }
        const ch = [];
        let received = 0;
        res.on('data', d => {
          received += d.length;
          if (received > maxBytes) return req.destroy(new Error('upstream response too large'));
          ch.push(d);
        });
        res.on('error', (err) => finish(reject, err));
        res.on('aborted', () => finish(reject, new Error('upstream response aborted')));
        res.on('end', () => finish(resolve, {
          status: res.statusCode, body: Buffer.concat(ch), ctype: res.headers['content-type'] || 'application/json',
        }));
      });
      deadlineTimer = setTimeout(() => req.destroy(new Error('upstream deadline exceeded')), remainingMs);
      if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
      req.on('error', (err) => finish(reject, err));
      req.setTimeout(Math.min(25000, remainingMs), () => req.destroy(new Error('timeout')));
      if (body) req.write(body);
      req.end();
    });
  }

  function fetchHttpsViaProxy(urlStr, proxyUrl, timeoutMs = 8000, maxBytes = 512 * 1024, opts = {}) {
    const {
      method = 'GET', body = null, headers: extraHeaders = {},
      redirects = 0, redirectAllowed = (from, to) => from.hostname === to.hostname,
    } = opts || {};
    return new Promise((resolve, reject) => {
      if (redirects > 5) return reject(new Error('too many redirects'));
      let target, proxy;
      try { target = assertSafeHttpsUrl(urlStr); proxy = new URL(proxyUrl); } catch (e) { return reject(e); }
      if (!ALLOWED_PROXY_CONNECT_HOSTS.has(target.hostname.toLowerCase())) return reject(new Error('proxy target host is not allowed'));
      if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') return reject(new Error('only http or https proxy is supported'));
      const startedAt = Date.now();
      let done = false;
      let cleanup = () => {};
      const finish = (fn, val) => { if (!done) { done = true; clearTimeout(timer); cleanup(); fn(val); } };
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
        host: proxy.hostname, port: Number(proxy.port) || defaultPort,
        method: 'CONNECT', path: `${target.hostname}:${targetPort}`, headers,
      });
      cleanup = () => connectReq.destroy();
      connectReq.on('connect', (res, socket) => {
        if (done) { socket.destroy(); return; }
        if (res.statusCode !== 200) { socket.destroy(); return finish(reject, new Error(`proxy CONNECT ${res.statusCode}`)); }
        const secure = tls.connect({ socket, servername: target.hostname });
        let req = null;
        cleanup = () => { if (req) req.destroy(); secure.destroy(); socket.destroy(); };
        socket.on('error', (e) => finish(reject, e));
        secure.on('error', (e) => finish(reject, e));
        const reqHeaders = { 'User-Agent': UA, Accept: 'application/json, text/html, image/*, */*', ...extraHeaders };
        if (body) {
          if (!Object.keys(reqHeaders).some((key) => key.toLowerCase() === 'content-type')) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
          reqHeaders['Content-Length'] = Buffer.byteLength(body);
        }
        req = https.request({
          host: target.hostname, port: targetPort, path: target.pathname + target.search,
          method, headers: reqHeaders, createConnection: () => secure,
        }, (upstream) => {
          if ([301, 302, 303, 307, 308].includes(upstream.statusCode) && upstream.headers.location) {
            let next;
            try { next = assertSafeHttpsUrl(new URL(upstream.headers.location, target)); } catch (e) { upstream.resume(); return finish(reject, e); }
            if (!redirectAllowed(target, next)) { upstream.resume(); return finish(reject, new Error('upstream redirect host is not allowed')); }
            const keepMethod = upstream.statusCode === 307 || upstream.statusCode === 308;
            const nextHeaders = next.origin === target.origin ? extraHeaders : stripCrossOriginAuthHeaders(extraHeaders);
            upstream.resume();
            const leftMs = timeoutMs - (Date.now() - startedAt);
            if (leftMs <= 0) return finish(reject, new Error('proxy timeout'));
            return finish(resolve, fetchHttpsViaProxy(next.toString(), proxyUrl, leftMs, maxBytes, {
              method: keepMethod ? method : 'GET', body: keepMethod ? body : null,
              headers: nextHeaders, redirects: redirects + 1, redirectAllowed,
            }));
          }
          const ch = [];
          let received = 0;
          upstream.on('data', (d) => {
            received += d.length;
            if (received > maxBytes) return finish(reject, new Error('upstream response too large'));
            ch.push(d);
          });
          upstream.on('error', (e) => finish(reject, e));
          upstream.on('aborted', () => finish(reject, new Error('upstream response aborted')));
          upstream.on('end', () => finish(resolve, {
            status: upstream.statusCode, body: Buffer.concat(ch), ctype: upstream.headers['content-type'] || 'application/json',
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

  const directTransport = fetchDirectImpl || fetchFollowDirect;
  const proxyTransport = fetchProxyImpl || fetchHttpsViaProxy;

  async function fetchFollow(urlStr, opts = {}) {
    const u = assertSafeHttpsUrl(urlStr);
    const canProxy = Boolean(kodikProxy) && opts.useProxy !== false && PROXY_FALLBACK_HOSTS.has(u.hostname);
    if (!canProxy) return directTransport(urlStr, opts);
    const now = Date.now();
    const hasExplicitDeadline = Number.isFinite(opts.deadlineAt);
    const deadlineAt = hasExplicitDeadline ? opts.deadlineAt : (now + FETCH_DEADLINE_MS);
    const remainingMs = deadlineAt - now;
    if (remainingMs <= 0) throw new Error('upstream deadline exceeded');
    const proxyOpts = {
      method: opts.method || 'GET', body: opts.body || null, headers: opts.headers || {},
      redirectAllowed: opts.redirectAllowed || ((from, to) => from.hostname === to.hostname),
    };
    const maxBytes = opts.maxBytes || 8 * 1024 * 1024;
    if (now < (proxyPreferredHosts.get(u.hostname) || 0)) {
      const preferredTimeout = Math.min(12_000, hasExplicitDeadline ? remainingMs : Math.max(1500, remainingMs));
      try {
        return await proxyTransport(urlStr, kodikProxy, preferredTimeout, maxBytes, proxyOpts);
      } catch (proxyErr) {
        if (isDeterministicUpstreamError(proxyErr)) throw proxyErr;
        const directLeft = deadlineAt - Date.now();
        if (directLeft <= 100) throw new Error('upstream deadline exceeded');
        const directRes = await directTransport(urlStr, { ...opts, deadlineAt: Math.min(deadlineAt, Date.now() + 5000) });
        proxyPreferredHosts.delete(u.hostname);
        return directRes;
      }
    }
    try {
      return await directTransport(urlStr, { ...opts, deadlineAt: Math.min(deadlineAt, now + DIRECT_PROBE_TIMEOUT_MS) });
    } catch (directErr) {
      if (isDeterministicUpstreamError(directErr)) throw directErr;
      proxyPreferredHosts.set(u.hostname, Date.now() + DIRECT_BLOCK_BACKOFF_MS);
      const proxyLeft = deadlineAt - Date.now();
      if (proxyLeft <= 100) throw new Error('upstream deadline exceeded');
      const proxyTimeout = hasExplicitDeadline
        ? Math.min(12_000, proxyLeft)
        : Math.min(12_000, Math.max(4000, proxyLeft));
      return proxyTransport(urlStr, kodikProxy, proxyTimeout, maxBytes, proxyOpts);
    }
  }

  async function fetchJsonUpstream(target, options, retries = 2) {
    let last;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 300 * attempt));
      try { last = await fetchFollow(target, options); } catch (error) {
        if (attempt === retries || isDeterministicUpstreamError(error)) throw error;
        continue;
      }
      if (last.status < 500 || last.status > 599) return last;
    }
    return last;
  }

  async function fetchKodikApi(urlStr) {
    const attempts = [fetchFollow(urlStr, { maxBytes: 512 * 1024, deadlineAt: Date.now() + 5000 })];
    if (kodikProxy) attempts.push(fetchHttpsViaProxy(urlStr, kodikProxy, 8000, 512 * 1024));
    try {
      return await Promise.any(attempts);
    } catch (e) {
      throw new Error((e.errors || [e]).map((x) => x.message).join('; '));
    }
  }

  // ===== Постеры: батчинг GraphQL Shikimori + валидированный фолбэк Jikan / AniList =====
  const posterCache = new Map();
  const SHIKI_POSTER_BATCH = 50;
  const SHIKI_POSTER_WAIT_MS = 30;
  const MAX_SHIKI_POSTER_PENDING = 200;
  let shikiPosterPending = 0;
  let shikiPosterWaiters = new Map();
  let shikiPosterTimer = null;
  let shikiPosterChain = Promise.resolve();

  function prunePosterCache(now = Date.now()) {
    for (const [k, v] of posterCache) if (v.exp <= now) posterCache.delete(k);
  }

  function putPosterCache(id, value) {
    if (!posterCache.has(id) && posterCache.size >= 1000) posterCache.delete(posterCache.keys().next().value);
    posterCache.set(id, value);
  }

  async function anilistCover(id) {
    try {
      const body = JSON.stringify({
        query: 'query($m:Int){Media(idMal:$m,type:ANIME){coverImage{large}}}',
        variables: { m: Number(id) },
      });
      const response = await fetchFollow('https://graphql.anilist.co', {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        maxBytes: 256 * 1024,
        deadlineAt: Date.now() + ANILIST_COVER_DEADLINE_MS,
      });
      return JSON.parse(response.body.toString())?.data?.Media?.coverImage?.large || null;
    } catch (_) { return null; }
  }

  async function fetchShikimoriPosters(ids) {
    const found = new Map();
    const safeIds = ids.filter((id) => /^\d{1,10}$/.test(id));
    if (!safeIds.length || !(await shikiTurn())) return found;
    const body = JSON.stringify({
      query: `{ animes(ids: "${safeIds.join(',')}", limit: ${safeIds.length}) { id poster { mainUrl } } }`,
    });
    const response = await fetchFollow(`${UPSTREAMS.shikimori}/api/graphql`, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, maxBytes: 512 * 1024,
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

  function shikimoriPoster(id) {
    const existing = shikiPosterWaiters.get(id);
    if (existing) return new Promise((resolve) => existing.push(resolve));
    if (shikiPosterPending >= MAX_SHIKI_POSTER_PENDING) return Promise.reject(new Error('poster queue is full'));
    shikiPosterPending++;
    return new Promise((resolve) => {
      shikiPosterWaiters.set(id, [resolve]);
      if (shikiPosterWaiters.size >= SHIKI_POSTER_BATCH) flushShikimoriPosters();
      else if (!shikiPosterTimer) shikiPosterTimer = setTimeout(flushShikimoriPosters, SHIKI_POSTER_WAIT_MS);
    });
  }

  let jikanChain = Promise.resolve();
  const posterPending = new Map();
  const MAX_POSTER_QUEUE = 64;
  let fallbackQueued = 0;

  function resolveFallbackPoster(id) {
    if (fallbackQueued >= MAX_POSTER_QUEUE) return Promise.reject(new Error('poster queue is full'));
    fallbackQueued++;
    const job = jikanChain.then(async () => {
      const h2 = posterCache.get(id);
      if (h2 && h2.exp > Date.now()) return h2.path;
      let posterPath = null;
      const malHost = new URL(UPSTREAMS.malcdn).hostname;
      const alHost = new URL(UPSTREAMS.anilistcdn).hostname;
      try {
        const r = await fetchFollow(`${UPSTREAMS.jikan}/v4/anime/${id}`, { maxBytes: 512 * 1024 });
        const img = JSON.parse(r.body.toString())?.data?.images?.jpg?.large_image_url || null;
        if (img) {
          const u = new URL(img);
          if (u.protocol === 'https:' && u.hostname.toLowerCase() === malHost && publicProxyPolicy('malcdn', u.toString())) {
            posterPath = '/alapi/malcdn' + u.pathname;
          }
        }
      } catch (_) {}
      if (!posterPath) {
        try {
          const al = await anilistCover(id);
          if (al) {
            const u = new URL(al);
            if (u.protocol === 'https:' && u.hostname.toLowerCase() === alHost && publicProxyPolicy('anilistcdn', u.toString())) {
              posterPath = '/alapi/anilistcdn' + u.pathname;
            }
          }
        } catch (_) {}
      }
      putPosterCache(id, { path: posterPath, exp: Date.now() + (posterPath ? POSTER_TTL_MS : 10 * 60 * 1000) });
      await new Promise(r => setTimeout(r, 400));
      return posterPath;
    });
    jikanChain = job.catch(() => {});
    job.then(() => fallbackQueued--, () => fallbackQueued--);
    return job;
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

  return {
    safeLookup, shikiTurn, fetchFollowDirect, fetchHttpsViaProxy,
    fetchFollow, fetchJsonUpstream, fetchKodikApi, anilistCover,
    resolvePoster, resolveFallbackPoster, prunePosterCache, proxyPreferredHosts,
  };
}

module.exports = {
  UPSTREAMS, BLOCKED_ANIME_IDS, UA, DIRECT_BLOCK_BACKOFF_MS, DIRECT_PROBE_TIMEOUT_MS,
  ANILIST_COVER_DEADLINE_MS, TTL_MS, TITLE_TTL_MS, ANISKIP_TTL_MS,
  ANISKIP_NEG_TTL_MS, STALE_TTL_MS, TITLE_STALE_TTL_MS, IMG_TTL_MS, POSTER_TTL_MS,
  PROXY_FALLBACK_HOSTS, ALLOWED_PROXY_CONNECT_HOSTS,
  normalizeShikimoriScore, sanitizeShikimoriPayload, filterBlockedAnimePayload,
  jsonTtl, jsonStaleTtl, isDeterministicUpstreamError, createUpstreamHttp,
};
