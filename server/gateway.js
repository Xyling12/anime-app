// AniPulse API-шлюз: обход блокировок РФ + ddos-guard + кэш + постеры + Kodik (маппинг по shikimori_id + извлечение HD).
const http = require('http');
const fs = require('fs');
const pathModule = require('path');
const { URL } = require('url');
const analyticsStore = require('./analytics-store');
const playbackTelemetry = require('./playback-telemetry');
const donateFunnel = require('./donate-funnel');
const bugReportStore = require('./bug-report-store');
const {
  buildAnilibriaSearchQueries,
  pickAnilibriaRelease,
  summarizeAnilibriaRelease,
  mergeRecentUpdates,
} = require('./anilibria-match');
const {
  EXPIRY_REMINDER_MS,
  MIN_SUPPORTER_RUB,
  PLUS_PLANS,
  normalizePlusPlan,
  normalizeSupporterFrame,
  normalizeAccentTheme,
  normalizeBannerPreset,
  resolveDelayedPaidAt,
  supporterDaysForAmount,
  verifyYooMoneyNotification,
  applyPlusGrant,
  applyVerifiedPayment,
  applySupporterGrant,
  supporterPublicInfo,
  supporterCompactInfo,
  buildDonateSummary,
  buildYooMoneyQuickpayParams,
  paymentAdminNotice,
  isSafeYooMoneyCheckoutUrl,
} = require('./donate');
const {
  rewriteKodikForEdge,
  rewriteAnilibriaForEdge,
} = require('./hls-sign');
const {
  ByteLruCache,
  SWR_REFRESH_BACKOFF_MS,
  assertSafeHttpsUrl,
  detectRasterContentType,
  isSafeProxyContentType,
  normalizeRateLimitIp,
  publicProxyPolicy,
  safeProxyHeaders,
  triggerStaleRefresh,
} = require('./proxy-security');
const { createWatchPartyHub } = require('./watch-party');
const {
  listUserProfiles,
  MAX_FAMILY_PROFILES,
  resolveSyncSlotKey,
  applyProfileMutation,
  buildUserAnalytics,
  publicCustomLists,
  applyCustomListMutation,
  buildVotesView,
  toggleFeatureVote,
} = require('./wave3');
const { createLegalHandlers, escapeHtml } = require('./legal-pages');
const {
  RESERVED_NICKS,
  isValidNick,
  sanitizeText,
  filterProfanity,
  hasViolence,
  looksSpoiler,
  isBanned,
  banMessage,
  isSafeCommentKey,
  isStrictCommentKey,
  commentList,
  tooManyDailyUniqueKeys,
  sweepUserDailyKeys,
  validateUserEmail,
  checkEmailDomainMx,
  buildVerifyEmailHtml,
  buildResetEmailHtml,
  buildBindEmailHtml,
} = require('./moderation-filters');
const { createTvAuthHandlers } = require('./tv-auth');
const {
  UPSTREAMS,
  BLOCKED_ANIME_IDS,
  ANISKIP_NEG_TTL_MS,
  STALE_TTL_MS,
  IMG_TTL_MS,
  sanitizeShikimoriPayload,
  filterBlockedAnimePayload,
  jsonTtl,
  jsonStaleTtl,
  createUpstreamHttp,
} = require('./upstream-http');
const {
  DAY_MS,
  getLevelInfo,
  mskDayKey,
  computeStreaks,
  isCredibleWatchedEpisode,
  recentWatchSamples,
  mergeEpisodeRanking,
  pruneObjectByTimestamp,
  pruneProgressWithArchive,
  compactAllSyncUsers,
  normalizeLeaderboardPeriod,
  calculateUserStats,
  computeUserAchievements,
  rememberAchievements,
} = require('./stats-and-ranking');
const { parseKodikPlayer, parseKodikStreams } = require('./kodik-decode');
const {
  PREQUEL_KODIK_HIT_TTL_MS,
  PREQUEL_KODIK_EMPTY_TTL_MS,
  PREQUEL_KODIK_MAX_HOPS,
  kodikEpisodeSelection,
  parseKodikPlayerDubs,
  parseKodikSearchDubs,
  mergeKodikDubs,
  extractKodikEpisodeOffset,
  prequelKodikCacheTtlMs,
  kodikFindCacheTtlMs,
  createPrequelKodikResolver,
} = require('./kodik-dubs');
const { resolveBlockedFront, normalizeProxy, needsResolve } = require('./kodik-redirect');
const {
  resolveDeletionJournalFile,
  appendDeletionJournalEntry,
  revocationFromDeletion,
  createDeletionNotifier,
  removeUserFromUsersDb,
  purgeUserFromChatDb,
  purgeUserFromCommentsDb,
  purgeUserFromRatingsDb,
  purgeUserFromDmsDb,
  purgeUserFromFriendsDb,
  purgeUserFromNotificationsDb,
  purgeUserFromBlocksDb,
  purgeUserFromFeatureVotesDb,
  purgeUserFromSyncDb,
  anonymizeUserInReportsDb,
  unlinkDonationsForUser,
  purgeUserFromOAuthState,
  removeUserAvatarFiles,
} = require('./account-deletion');

const DATA_DIR = process.env.ANIPULSE_DATA_DIR || '/opt/anipulse';
// До инициализации хранилищ, фоновых задач и открытия порта.
if (require.main === module) require('./backup').assertRestoreComplete(DATA_DIR);
const dataPath = (name) => pathModule.join(DATA_DIR, name);
const DELETION_JOURNAL_FILE = resolveDeletionJournalFile(DATA_DIR);
const SNAPSHOT_REVISION_FILE = dataPath('snapshot-revision.json');
const REGISTRATION_PAUSED_FLAG = dataPath('registration-paused.flag');
const FLUSH_TOKEN_FILE = dataPath('.gateway-flush.token');
const TG_REVOCATIONS_FILE = dataPath('tg-revocations.json');
const FEATURE_VOTES_FILE = dataPath('feature-votes.json');
const watchPartyHub = createWatchPartyHub();
const deletingUserIds = new Set();
let gatewayFlushToken = '';

const KODIK_API = 'https://kodik-api.com';
const KODIK_TOKEN = process.env.KODIK_TOKEN || (() => {
  try { return fs.readFileSync(dataPath('kodik-token'), 'utf8').trim(); } catch (_) { return ''; }
})();
const KODIK_PROXY = normalizeProxy(process.env.KODIK_PROXY || (() => {
  try { return fs.readFileSync(dataPath('kodik-proxy'), 'utf8').trim(); } catch (_) { return ''; }
})());

const {
  shikiTurn,
  fetchFollow,
  fetchJsonUpstream,
  fetchKodikApi,
  resolvePoster,
  prunePosterCache,
} = createUpstreamHttp({ kodikProxy: KODIK_PROXY });

const cache = new ByteLruCache({ maxBytes: 32 * 1024 * 1024, maxEntries: 600 });
// JSON — в отдельном кэше. В общем кэше его вытесняли картинки, а
// короткий срок означал, что почти каждый просмотр карточки шёл в Shikimori,
// и под нагрузкой лимит 85 req/min давал 429 — карточки падали. Описание тайтла
// держим 6 часов; при отказе источника отдаём копию до 72ч (изображения/прочее — 24ч).
const jsonCache = new ByteLruCache({ maxBytes: 24 * 1024 * 1024, maxEntries: 5000 });
const proxyInflight = new Map();
const MAX_PROXY_INFLIGHT = 12;
const MAX_IMAGE_INFLIGHT = 16;
const MAX_ANISKIP_INFLIGHT = 4;
// Запросы, реально ушедшие наружу. Изображения идут по отдельному семафору,
// чтобы всплеск загрузки постеров не вытеснял JSON/SSR-запросы каталога.
// Ждущие очереди к Shikimori сюда не входят: иначе очередь занимала бы все места.
let activeUpstream = 0;
let activeImageUpstream = 0;
let activeAniskipUpstream = 0;

// Периодическая чистка кэшей, счётчиков, комнат Watch Party и сброс lastSeen.
if (require.main === module) {
  setInterval(() => {
    const now = Date.now();
    cache.prune(now);
    jsonCache.prune(now);
    kodikShortCache.prune(now);
    anilibriaFindCache.prune(now);
    prunePosterCache(now);
    for (const map of [authIpHits, oauthIpHits, proxyIpHits, analyticsIpHits, loginFailHits, forgotEmailHits, resetFailHits, userActionHits]) {
      evictRateLimit(map, now);
    }
    sweepUserDailyKeys(now);
    watchPartyHub.sweepExpired(now);
    sweepSmtpHardBounces(now);
    void flushLastSeenToUsers();
  }, 5 * 60 * 1000).unref();
}

const kodikShortCache = new ByteLruCache({ maxBytes: 8 * 1024 * 1024, maxEntries: 500 });
const kodikInflight = new Map();
function runKodikCached(key, ttlMs, loader, shouldCache = null) {
  const hit = kodikShortCache.get(key);
  if (hit) return Promise.resolve({ body: hit.body, cacheHit: true });
  let pending = kodikInflight.get(key);
  if (pending) return pending;
  pending = (async () => {
    const body = await loader();
    const resolvedTtl = typeof ttlMs === 'function' ? ttlMs(body) : ttlMs;
    if (resolvedTtl > 0 && (!shouldCache || shouldCache(body))) {
      kodikShortCache.set(key, { body, exp: Date.now() + resolvedTtl });
    }
    return { body, cacheHit: false };
  })();
  kodikInflight.set(key, pending);
  pending.then(() => kodikInflight.delete(key), () => kodikInflight.delete(key));
  return pending;
}

async function fetchKodikDirectDubs(id, onIncompleteSearch) {
  const [playerApiRes, searchApiRes] = await Promise.allSettled([
    fetchKodikApi(`${KODIK_API}/get-player?shikimoriID=${id}&token=${KODIK_TOKEN}&title=x`),
    fetchKodikApi(`${KODIK_API}/search?shikimori_id=${id}&token=${KODIK_TOKEN}&with_episodes=false`),
  ]);

  function responseJson(result) {
    if (result.status !== 'fulfilled' || result.value.status < 200 || result.value.status >= 300) {
      throw new Error('kodik upstream failed');
    }
    return JSON.parse(result.value.body.toString());
  }
  let searchDubs = [];
  let checkedSearch = false;
  try {
    const search = responseJson(searchApiRes);
    if (Array.isArray(search?.results) && !search.error) {
      searchDubs = parseKodikSearchDubs(search);
      checkedSearch = !search.results.length || searchDubs.length > 0;
    }
  } catch {
    // Даже при недоступном поиске плеер может вернуть рабочие дорожки.
  }

  let playerDubs = [];
  let checkedPlayer = false;
  try {
    const j = responseJson(playerApiRes);
    if (j?.error || (j?.found !== false && !(j?.found && j.link))) throw new Error('invalid kodik response');
    if (j.found && j.link) {
      const pageUrl = j.link.startsWith('//') ? 'https:' + j.link : j.link;
      const pageHost = assertSafeHttpsUrl(pageUrl).hostname;
      if (!isAllowedKodikHost(pageHost)) throw new Error('unexpected Kodik player host');
      const page = await fetchFollow(pageUrl, {
        maxBytes: 2 * 1024 * 1024,
        redirectAllowed: (_from, to) => isAllowedKodikHost(to.hostname),
      });
      if (page.status < 200 || page.status >= 300) throw new Error('kodik player failed');
      playerDubs = parseKodikPlayerDubs(page.body.toString(), j);
    }
    checkedPlayer = true;
  } catch (error) {
    // Если обе службы недоступны, не нагружаем их обходом приквелов.
    if (!checkedSearch) throw error;
  }

  const merged = mergeKodikDubs(playerDubs, searchDubs);
  if (!merged.length && (!checkedSearch || !checkedPlayer)) {
    // Если сезон объединён с приквелом, сохраняем резервный путь даже при сбое поиска.
    const fallback = await onIncompleteSearch?.(id);
    if (fallback?.length) return fallback;
    throw new Error('incomplete kodik search');
  }
  return merged;
}

/**
 * Фолбэк для многосезонных онгоингов/донхуа (например, «Пожиратель звёзд 3–4»),
 * у которых Kodik хранит последующие сезоны внутри одного сериала по shikimori_id приквела.
 * Проходит до 8 звеньев Prequel в Shikimori с защитой от циклов; пустой `[]` кэшируется
 * на 60 сек, непустой результат — на 30 мин.
 */
const resolveMergedPrequelKodikDubs = createPrequelKodikResolver({
  runCached: runKodikCached,
  shikiTurn,
  fetchAnimeMeta: async (id) => {
    const metaResp = await fetchFollow(`${UPSTREAMS.shikimori}/api/animes/${id}`, {
      headers: { Accept: 'application/json' },
      maxBytes: 256 * 1024,
      deadlineAt: Date.now() + 6000,
    });
    return metaResp.status === 200 ? JSON.parse(metaResp.body.toString('utf8')) : null;
  },
  fetchRelated: async (id) => {
    const relResp = await fetchFollow(`${UPSTREAMS.shikimori}/api/animes/${id}/related`, {
      headers: { Accept: 'application/json' },
      maxBytes: 512 * 1024,
      deadlineAt: Date.now() + 6000,
    });
    return relResp.status === 200 ? JSON.parse(relResp.body.toString('utf8')) : null;
  },
  fetchDirectDubs: fetchKodikDirectDubs,
  blockedIds: BLOCKED_ANIME_IDS,
  hitTtlMs: PREQUEL_KODIK_HIT_TTL_MS,
  emptyTtlMs: PREQUEL_KODIK_EMPTY_TTL_MS,
  maxHops: PREQUEL_KODIK_MAX_HOPS,
});

// JSON.parse и HTTP-клиент могут включать фрагмент ответа или адрес в текст ошибки.
function diagnosticCategory(error) {
  if (error instanceof SyntaxError) return 'invalid_json';
  if (error?.name === 'TimeoutError') return 'timeout';
  // В журнал попадают только известные коды среды, без адресов и текста ошибки.
  if (['EIO', 'ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EMFILE', 'ECONNRESET',
    'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(error?.code)) return error.code;
  return 'failed';
}

function kodikFailureCategory(error) {
  if (error instanceof SyntaxError) return 'invalid_json';
  if (error?.code === 'ETIMEDOUT' || error?.name === 'TimeoutError') return 'timeout';
  return 'upstream_failure';
}

// /alapi/kodik-find?shikimoriId=X -> {link, translation, quality} (маппинг по shikimori_id)
async function handleKodikFind(id, res) {
  try {
    const { body, cacheHit } = await runKodikCached(
      `find:${id}`,
      (buf) => kodikFindCacheTtlMs(buf, 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS),
      async () => {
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
      },
    );
    res.writeHead(200, { 'Content-Type': 'application/json', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
    res.end(body);
  } catch (e) {
    console.error('kodik-find error:', kodikFailureCategory(e));
    res.writeHead(502); res.end('kodik-find error');
  }
}


// /alapi/kodik-dubs?shikimoriId=X -> [{title,type,link,episodesCount}] — ВСЕ озвучки Kodik.
async function handleKodikDubs(id, res) {
  try {
    const { body, cacheHit } = await runKodikCached(
      `dubs:${id}`,
      (buf) => prequelKodikCacheTtlMs(buf, 5 * 60 * 1000, PREQUEL_KODIK_EMPTY_TTL_MS),
      async () => {
        let merged = await fetchKodikDirectDubs(id, resolveMergedPrequelKodikDubs);
        if (merged.length === 0) {
          merged = await resolveMergedPrequelKodikDubs(id);
        }
        return Buffer.from(JSON.stringify(merged));
      },
    );
    res.writeHead(200, { 'Content-Type': 'application/json', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
    res.end(body);
  } catch (e) {
    console.error('kodik-dubs error:', kodikFailureCategory(e));
    res.writeHead(502); res.end('kodik-dubs error');
  }
}

// /alapi/kodik?link=<kodikplayer url>&episode=N -> {"480":"m3u8", "720":..}
// link приходит от клиента (query-параметр) — без белого списка это открытый SSRF
// (сервер сходит по любому https-хосту от имени VPS). Разрешаем только сам Kodik.
function isAllowedKodikHost(host) {
  return /^([a-z0-9-]+\.)*kodikplayer\.com$/i.test(host);
}
class KodikResponseError extends Error {}

function kodikBody(response) {
  const { status, body } = response;
  if (!Number.isInteger(status) || status < 200 || status >= 300) {
    throw new KodikResponseError(Number.isInteger(status) && status >= 100 && status <= 599
      ? 'http_' + status : 'bad_status');
  }
  return body.toString();
}

async function loadKodikStreams(pageUrl, effectiveEpisode, episodeOffset) {
  const options = {
    maxBytes: 2 * 1024 * 1024,
    redirectAllowed: (_from, to) => isAllowedKodikHost(to.hostname),
  };
  let stage = 'page';
  let retried = false;
  try {
    const started = Date.now();
    let player;
    for (;;) {
      const response = await fetchFollow(pageUrl, retried ? { ...options, deadlineAt: started + 5000 } : options);
      const temporary = [502, 503, 504].includes(response.status);
      if (!temporary) {
        const page = kodikBody(response);
        if (effectiveEpisode > 0) {
          const { present, selected } = kodikEpisodeSelection(page);
          if (present && selected == null) throw new KodikResponseError('ambiguous_episode');
          if (selected != null && selected !== effectiveEpisode) {
            const error = new KodikResponseError('episode_not_found');
            error.lastEpisode = Math.max(0, selected - episodeOffset);
            throw error;
          }
        }
        player = parseKodikPlayer(page);
        if (player) break;
      }
      // Одна общая повторная попытка только для быстрого сбоя GET.
      // Не повторяем POST, отказы доступа, ограничения и неверную серию.
      if (retried || response.retryDeferred || Date.now() - started > 2000) {
        if (temporary) kodikBody(response);
        throw new KodikResponseError('missing_player_data');
      }
      retried = true;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const { type, hash, id, params } = player;
    const form = new URLSearchParams({ type, hash, id, bad_user: 'true', info: '{}' });
    for (const k of ['d','d_sign','pd','pd_sign','ref','ref_sign']) if (params[k] != null) form.append(k, params[k]);
    stage = 'links';
    const response = await fetchFollow(new URL('/ftor', pageUrl).href, {
      ...options, method: 'POST', body: form.toString(),
      headers: { 'Referer': pageUrl, 'X-Requested-With': 'XMLHttpRequest' },
    });
    const text = kodikBody(response);
    if (text.trimStart().startsWith('<')) throw new KodikResponseError('html_instead_of_json');
    const out = parseKodikStreams(text);
    const qualities = Object.keys(out);
    if (!qualities.length) throw new KodikResponseError('no_playable_quality');
    stage = 'cdn';
    await Promise.all(qualities.map(async q => { out[q] = await resolveBlockedFront(out[q], KODIK_PROXY); }));
    if (retried) console.info('kodik recovered: page');
    return out;
  } catch (error) {
    if (error instanceof KodikResponseError && error.message === 'episode_not_found') throw error;
    // Одна запись на загрузку, даже если несколько клиентов ждут общий результат.
    const reason = error instanceof KodikResponseError ? error.message : kodikFailureCategory(error);
    console.error('kodik error:', reason, stage, retried ? 'retried' : 'first');
    throw error;
  }
}

async function handleKodik(link, episode, res, req) {
  try {
    const { cleanLink, episodeOffset } = extractKodikEpisodeOffset(link);
    const parsedPage = assertSafeHttpsUrl(cleanLink.startsWith('//') ? 'https:' + cleanLink : cleanLink);
    if (!isAllowedKodikHost(parsedPage.hostname)) { res.writeHead(400); return res.end('kodik error: недопустимый хост'); }
    const embedded = parsedPage.searchParams.getAll('episode');
    const number = episode ?? embedded[0];
    const effectiveEpisode = number == null ? 0 : Number(number) + (episode == null ? 0 : episodeOffset);
    if (embedded.length > 1 || (number != null && (!/^\d+$/.test(number) || Number(number) < 1 ||
        !Number.isSafeInteger(effectiveEpisode)))) {
      res.writeHead(400);
      return res.end('kodik error: некорректный номер серии');
    }
    if (episode != null) {
      if (!parsedPage.searchParams.has('season')) parsedPage.searchParams.set('season', '1');
      parsedPage.searchParams.set('episode', String(effectiveEpisode));
    }
    parsedPage.hash = '';
    const pageUrl = parsedPage.href;
    const cacheKey = 'kodik:' + episodeOffset + ':' + pageUrl;
    let hasUnresolvedFront = false;
    const { body, cacheHit } = await runKodikCached(cacheKey, 2 * 60 * 1000, async () => {
      const out = await loadKodikStreams(pageUrl, effectiveEpisode, episodeOffset);
      hasUnresolvedFront = Object.values(out).some(u => needsResolve(u));
      return Buffer.from(JSON.stringify(out));
    }, () => !hasUnresolvedFront);
    const outBody = req && isTrustedEdgeProxy(req)
      ? rewriteKodikForEdge(body, { relayOrigin: EDGE_RELAY_ORIGIN, secret: EDGE_PROXY_SECRET })
      : body;
    res.writeHead(200, { 'Content-Type': 'application/json', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
    res.end(outBody);
  } catch (e) {
    if (e instanceof KodikResponseError && e.message === 'episode_not_found') {
      return jsonRes(res, 404, { error: 'episode not found', lastEpisode: e.lastEpisode });
    }
    res.writeHead(502); res.end('kodik error');
  }
}

async function handlePoster(id, res) {
  try {
    const posterPath = await resolvePoster(id);
    if (!posterPath) { res.writeHead(404); return res.end('no poster'); }
    res.writeHead(302, { Location: posterPath, 'Cache-Control': 'public, max-age=86400' });
    return res.end();
  } catch (e) {
    const overloaded = e.message === 'poster queue is full';
    if (!overloaded) console.error('poster error:', diagnosticCategory(e));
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
        console.error('analytics download write failed:', diagnosticCategory(analyticsError));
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
    console.error('anilibria-updates error:', diagnosticCategory(e));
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
      console.error('anilibria index refresh failed:', diagnosticCategory(err));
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
  if (fullResp.status === 404) return null;
  if (fullResp.status < 200 || fullResp.status >= 300) throw new Error('anilibria release unavailable');
  const summary = summarizeAnilibriaRelease(JSON.parse(fullResp.body.toString()));
  if (!summary) throw new Error('invalid anilibria release');
  return summary.found ? summary : null;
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
      if (!Array.isArray(list)) {
        hadUpstreamError = true;
        continue;
      }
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
        const buf = Buffer.from(JSON.stringify(!result.found && hadUpstreamError
          ? { ...result, upstreamError: true } : result));
        // Пустой ответ не должен скрывать появившуюся озвучку на десять минут.
        const ttl = result.found ? 15 * 60 * 1000 : hadUpstreamError ? 15_000 : 60_000;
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
    console.error('anilibria-find error:', diagnosticCategory(e));
    res.writeHead(502); res.end('anilibria-find error');
  }
}


// ===== Аккаунты AniPulse (регистрация ник/почта/пароль, токены HMAC) =====
const crypto = require('crypto');
const USERS_FILE = dataPath('users.json');
const SECRET_FILE = dataPath('auth-secret');
let AUTH_SECRET = '';
if (require.main === module) {
  if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  AUTH_SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();
} else {
  AUTH_SECRET = fs.existsSync(SECRET_FILE)
    ? fs.readFileSync(SECRET_FILE, 'utf8').trim()
    : crypto.randomBytes(32).toString('hex');
}
const REVOKED_TOKENS_FILE = dataPath('revoked-tokens.json');
const MAX_REVOKED_TOKENS = 50_000;

function safeDecodeURIComponent(value) {
  try { return decodeURIComponent(String(value || '')); } catch (_) { return ''; }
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
  // По HTTPS принимаем ТОЛЬКО __Host-anipulse_session (защита от подброса cookie с поддоменов/HTTP).
  const cookieToken = cookies[sessionCookieName(req)] || '';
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
const TG_BRIDGE_SECRET = process.env.ANIPULSE_TG_BRIDGE_SECRET || (() => {
  try { return fs.readFileSync(dataPath('tg-bridge-secret'), 'utf8').trim(); } catch (_) { return ''; }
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
function isAuthorizedInternalTg(req) {
  // Блокируем любой проксированный запрос конечного пользователя (NL Caddy всегда ставит X-Anipulse-Client-IP).
  if (Object.prototype.hasOwnProperty.call(req.headers, 'x-anipulse-client-ip')) {
    return false;
  }
  if (TG_BRIDGE_SECRET) {
    const provided = String(req.headers['x-anipulse-internal-secret'] || '').trim();
    if (!provided || provided.length !== TG_BRIDGE_SECRET.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(TG_BRIDGE_SECRET, 'utf8'));
    } catch (_) {
      return false;
    }
  }
  return isTrustedEdgeProxy(req);
}
const netModule = require('net');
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
let _usersCache = null; // { key, db, byId, byNick }
function invalidateUsersCache() { _usersCache = null; }
function ensureUsersSeqFloor(db) {
  if (!db || typeof db !== 'object') return { seq: 0, users: [] };
  if (!Array.isArray(db.users)) db.users = [];
  let floor = Number(db.seq) || 0;
  for (const u of db.users) {
    const id = Number(u && u.id) || 0;
    if (id > floor) floor = Math.trunc(id);
  }
  db.seq = floor;
  return db;
}
function isRegistrationPaused() {
  return process.env.ANIPULSE_REGISTRATION_CLOSED === '1' || fs.existsSync(REGISTRATION_PAUSED_FLAG);
}
function usersStatCacheKey(stat) {
  return `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
}
function loadUsersReadOnly() {
  let stat;
  try { stat = fs.statSync(USERS_FILE); } catch (e) {
    if (e && e.code === 'ENOENT') return { seq: 0, users: [], _byId: new Map(), _byNick: new Map() };
    throw e;
  }
  const key = usersStatCacheKey(stat);
  if (_usersCache && _usersCache.key === key) return _usersCache.entry;
  let raw;
  try { raw = fs.readFileSync(USERS_FILE, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { seq: 0, users: [], _byId: new Map(), _byNick: new Map() };
    throw e;
  }
  let db;
  try { db = ensureUsersSeqFloor(JSON.parse(raw)); } catch { throw new SyntaxError('corrupt users store'); }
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
  const key = usersStatCacheKey(stat);
  if (_usersCache && _usersCache.key === key) return ensureUsersSeqFloor(structuredClone(_usersCache.db));
  loadUsersReadOnly();
  return _usersCache ? ensureUsersSeqFloor(structuredClone(_usersCache.db)) : { seq: 0, users: [] };
}
function saveUsers(db) {
  fs.writeFileSync(USERS_FILE + '.tmp', JSON.stringify(db), { mode: 0o600 });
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
  try { db = JSON.parse(raw); } catch { throw new SyntaxError('corrupt revoked tokens store'); }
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
const SMTP_HARD_BOUNCE_TTL_MS = 24 * 60 * 60 * 1000;
const SMTP_HARD_BOUNCE_MAX = 5000;
const smtpHardBounces = new Map();

function sweepSmtpHardBounces(nowMs = Date.now()) {
  for (const [email, exp] of smtpHardBounces) {
    if (exp <= nowMs) smtpHardBounces.delete(email);
  }
}

function recordSmtpHardBounce(emailLower, nowMs = Date.now()) {
  if (!emailLower) return;
  if (!smtpHardBounces.has(emailLower) && smtpHardBounces.size >= SMTP_HARD_BOUNCE_MAX) {
    smtpHardBounces.delete(smtpHardBounces.keys().next().value);
  }
  smtpHardBounces.set(emailLower, nowMs + SMTP_HARD_BOUNCE_TTL_MS);
}

function isProtectedAdminEmail(emailLower) {
  if (!emailLower) return false;
  const protectedAddrs = new Set();
  const brTo = bugReportTo();
  if (brTo) protectedAddrs.add(String(brTo).trim().toLowerCase());
  const brCfg = bugReportConfig();
  if (brCfg && brCfg.to) protectedAddrs.add(String(brCfg.to).trim().toLowerCase());
  try {
    const cfg = JSON.parse(fs.readFileSync(SMTP_FILE, 'utf8'));
    if (cfg && cfg.analyticsTo) protectedAddrs.add(String(cfg.analyticsTo).trim().toLowerCase());
    if (cfg && cfg.user) protectedAddrs.add(String(cfg.user).trim().toLowerCase());
  } catch (_) {}
  return protectedAddrs.has(emailLower);
}

function sendMail(to, subject, text, html) {
  const toClean = String(to || '').trim();
  const toLower = toClean.toLowerCase();
  if (!toLower || toLower.endsWith('@social.anipulse')) return Promise.resolve(false);
  const bounceExp = smtpHardBounces.get(toLower);
  if (bounceExp && bounceExp > Date.now() && !isProtectedAdminEmail(toLower)) {
    return Promise.resolve(false);
  }
  try {
    if (!_mailer) {
      const cfg = JSON.parse(fs.readFileSync(SMTP_FILE, 'utf8'));
      const port = Number(cfg.port) || 465;
      const secure = cfg.secure !== undefined ? Boolean(cfg.secure) : port === 465;
      _mailer = require('nodemailer').createTransport({
        host: cfg.host || 'smtp.yandex.ru',
        port,
        secure,
        pool: true,
        maxConnections: 2,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
        auth: { user: cfg.user, pass: cfg.pass },
      });
      const fromAddr = String(cfg.from || cfg.user || '').trim();
      _mailer._from = fromAddr.includes('<') ? fromAddr : `AniPulse <${fromAddr}>`;
      _mailer._replyTo = cfg.replyTo ? String(cfg.replyTo).trim() : '';
    }
    return new Promise((resolve) => {
      try {
        _mailer.sendMail({
          from: _mailer._from,
          ...(_mailer._replyTo ? { replyTo: _mailer._replyTo } : {}),
          to: toClean,
          subject,
          text,
          html,
          headers: {
            'X-Entity-Ref-ID': crypto.randomUUID(),
            'Auto-Submitted': 'auto-generated',
            'X-Auto-Response-Suppress': 'All',
          },
        }, (error) => {
          if (error) {
            const code = Number(error.responseCode);
            if ([550, 551, 553].includes(code) && !isProtectedAdminEmail(toLower)) {
              recordSmtpHardBounce(toLower);
            }
            console.error('SMTP delivery failed:', error.responseCode || error.code || 'unknown');
            return resolve(false);
          }
          return resolve(true);
        });
      } catch (_) {
        resolve(false);
      }
    });
  } catch (e) {
    return Promise.resolve(false);
  }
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
const PLAYBACK_TELEMETRY_FILE = dataPath('playback-telemetry.json');
const PLAYBACK_RATE_LIMIT = 120;
const PLAYBACK_RATE_WINDOW_MS = 15 * 60 * 1000;
const BOT_UA_RE = /bot|crawler|spider|headless|lighthouse|preview|slurp|yandexbot|googlebot|bingbot|gptbot/i;

async function handleAnalyticsHeartbeat(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  const ua = String(req.headers['user-agent'] || '');
  if (ua && BOT_UA_RE.test(ua)) {
    res.writeHead(204);
    return res.end();
  }
  const ip = clientIp(req);
  if (tooMany(analyticsIpHits, 'analytics:' + ip, 180, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'rate limit' });
  const body = await readBody(req, 4096) || {};
  const rawInstallId = String(body && body.installId || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80);
  if (!/^[a-f0-9-]{16,80}$/i.test(rawInstallId)) return jsonRes(res, 400, { error: 'invalid install id' });
  if (!analyticsStore.hasInstall(ANALYTICS_FILE, rawInstallId)) {
    if (tooMany(analyticsIpHits, 'analytics-new:' + ip, 10, 60 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
  }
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

async function handleAnalyticsPlayback(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  res.setHeader('Cache-Control', 'no-store');
  const ua = String(req.headers['user-agent'] || '');
  if (ua && BOT_UA_RE.test(ua)) {
    res.writeHead(204);
    return res.end();
  }
  const ip = clientIp(req);
  if (tooMany(analyticsIpHits, 'playback:' + ip, PLAYBACK_RATE_LIMIT, PLAYBACK_RATE_WINDOW_MS)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const body = await readBody(req, 2048);
  if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
  if (!body || typeof body !== 'object') return jsonRes(res, 400, { error: 'invalid telemetry event' });
  const result = playbackTelemetry.record(PLAYBACK_TELEMETRY_FILE, body);
  if (!result) return jsonRes(res, 400, { error: 'invalid telemetry event' });
  return jsonRes(res, 200, result);
}

function analyticsEmailText(value) {
  const line = (title, period) => {
    const perInstall = period.minutesPerActiveInstall ?? period.averageSessionMinutes;
    const perSession = period.avgCompletedSessionMinutes ?? 0;
    const sessions = period.completedSessions ?? 0;
    return `${title}: ${period.active} активных (${period.android} приложение, ${period.web} сайт), ` +
      `${period.firstOpens} первых запусков, ${period.downloads} скачиваний, ` +
      `${perInstall} мин/установку (ср. сессия ${perSession} мин, заверш. ${sessions})`;
  };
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

async function maybeSendWeeklyAnalytics() {
  const now = new Date();
  if (now.getUTCDay() !== 1 || now.getUTCHours() < 6) return;
  let recipient;
  try {
    const smtp = JSON.parse(fs.readFileSync(SMTP_FILE, 'utf8'));
    recipient = smtp.analyticsTo || smtp.user;
  } catch (_) { return; }
  if (!recipient) return;
  try {
    const nowMs = now.getTime();
    if (!analyticsStore.isWeeklyReportDue(ANALYTICS_FILE, nowMs)) return;
    const sent = await sendMail(recipient, 'Еженедельная статистика AniPulse', analyticsEmailText(analyticsStore.summary(ANALYTICS_FILE, nowMs)));
    if (sent) {
      analyticsStore.claimWeeklyReport(ANALYTICS_FILE, nowMs);
    }
  } catch (error) {
    console.error('weekly analytics failed:', diagnosticCategory(error));
  }
}

if (require.main === module) {
  setTimeout(() => { void maybeSendWeeklyAnalytics(); }, 30_000).unref();
  setInterval(() => { void maybeSendWeeklyAnalytics(); }, 60 * 60 * 1000).unref();
}

async function handleBugReport(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(analyticsIpHits, 'bug:' + clientIp(req), 3, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'Слишком много репортов, попробуйте позже' });
  const to = bugReportTo();
  const b = await readBody(req);
  const text = bugReportStore.normalizeReportText(b && b.text);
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
  try {
    bugReportStore.recordBugReport(BUG_REPORTS_LOG, record);
  } catch {
    // Без записи на сервере обезличенный сигнал не позволит разобрать обращение.
    console.error('bug report persist failed');
    return jsonRes(res, 503, { error: 'Отправка отчётов временно недоступна' });
  }
  const alert = bugReportStore.reportAdminNotice(record);
  if (to) void sendMail(to, alert.subject, alert.message);
  if (alert.telegram) notifyAdminTelegram(alert.telegram);
  return jsonRes(res, 200, { ok: true, id: record.id });
}
function newVerifyCode(u) {
  u.verifyCode = String(crypto.randomInt(100000, 1000000));
  u.verifyExp = Date.now() + 15 * 60 * 1000;
  const code = u.verifyCode;
  void sendMail(
    u.email,
    'Код подтверждения AniPulse',
    'Ваш код подтверждения AniPulse: ' + code + '\n\nКод действует 15 минут.',
    buildVerifyEmailHtml(code),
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
    return jsonRes(res, 200, { token, userId: user.id, nick: user.nick, email: user.email });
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
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (!String(user.email || '').endsWith('@social.anipulse')) {
      return jsonRes(res, 400, { error: 'Почта уже привязана к аккаунту' });
    }
    const b = await readBody(req);
    const emailCheck = validateUserEmail(b && b.email);
    if (!emailCheck.ok) {
      return jsonRes(res, 400, { error: emailCheck.error });
    }
    const { email, domain } = emailCheck;
    if (
      tooMany(userActionHits, 'be-min:' + user.id, 1, 60 * 1000) ||
      tooMany(userActionHits, 'be-hr:' + user.id, 3, 60 * 60 * 1000) ||
      tooMany(userActionHits, 'be-day:' + user.id, 5, 24 * 60 * 60 * 1000) ||
      tooMany(forgotEmailHits, 'be-mail:' + email, 3, 60 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много запросов кода — попробуйте позже' });
    }
    const mx = await checkEmailDomainMx(domain);
    if (!mx.ok) {
      return jsonRes(res, 400, { error: 'Почтовый домен не принимает письма — проверьте адрес' });
    }
    const reqOut = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'Не авторизован' } };
      if (isBanned(u)) return { status: 403, body: { error: banMessage(u) } };
      if (!String(u.email || '').endsWith('@social.anipulse')) {
        return { status: 400, body: { error: 'Почта уже привязана к аккаунту' } };
      }
      if (db.users.some(x => x.id !== u.id && String(x.email || '').trim().toLowerCase() === email)) {
        return { status: 409, body: { error: 'Почта уже зарегистрирована' } };
      }
      const now = Date.now();
      if (!u.bindEmailWindowStart || now - u.bindEmailWindowStart >= 60 * 60 * 1000) {
        u.bindEmailWindowStart = now;
        u.bindEmailAttempts = 0;
      }
      if ((u.bindEmailAttempts || 0) >= 5) {
        return { status: 429, body: { error: 'Слишком много попыток — попробуйте через час' } };
      }
      u.bindEmailPending = email;
      u.bindEmailCode = String(crypto.randomInt(100000, 1000000));
      u.bindEmailExp = now + 15 * 60 * 1000;
      saveUsers(db);
      void sendMail(
        email,
        'Привязка почты AniPulse',
        'Код для привязки почты и установки пароля: ' + u.bindEmailCode + '\n\nКод действует 15 минут. Если это были не вы — просто проигнорируйте письмо.',
        buildBindEmailHtml(u.bindEmailCode),
      );
      return { status: 200, body: { ok: true } };
    });
    return jsonRes(res, reqOut.status, reqOut.body);
  }
  if (path === 'bind-email-confirm' && req.method === 'POST') {
    const user = authUserEarly(req);
    if (!user) return jsonRes(res, 401, { error: 'Не авторизован' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (
      tooMany(userActionHits, 'be-cf:' + user.id, 10, 15 * 60 * 1000) ||
      tooMany(authIpHits, 'be-cf-ip:' + clientIp(req), 20, 15 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много попыток — попробуйте позже' });
    }
    const b = await readBody(req);
    const emailCheck = validateUserEmail(b && b.email);
    const code = String((b && b.code) || '').trim();
    const password = String((b && b.password) || '');
    if (!emailCheck.ok || !code) {
      return jsonRes(res, 400, { error: 'Укажите почту и код' });
    }
    const email = emailCheck.email;
    if (password.length < 8 || password.length > 128) {
      return jsonRes(res, 400, { error: 'Пароль: 8–128 символов' });
    }
    const preCheck = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === user.id);
      if (!u) return { status: 401, body: { error: 'Не авторизован' } };
      if (isBanned(u)) return { status: 403, body: { error: banMessage(u) } };
      if (!String(u.email || '').endsWith('@social.anipulse')) {
        return { status: 400, body: { error: 'Почта уже привязана к аккаунту' } };
      }
      if ((u.bindEmailAttempts || 0) >= 5) {
        delete u.bindEmailPending; delete u.bindEmailCode; delete u.bindEmailExp;
        saveUsers(db);
        return { status: 429, body: { error: 'Слишком много попыток — попробуйте через час' } };
      }
      if (!u.bindEmailPending || u.bindEmailPending !== email || !sameCode(code, u.bindEmailCode) || (u.bindEmailExp || 0) < Date.now()) {
        u.bindEmailAttempts = (u.bindEmailAttempts || 0) + 1;
        if (u.bindEmailAttempts >= 5) {
          delete u.bindEmailPending; delete u.bindEmailCode; delete u.bindEmailExp;
          saveUsers(db);
          return { status: 429, body: { error: 'Слишком много попыток — попробуйте через час' } };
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
      if (isBanned(u)) return { status: 403, body: { error: banMessage(u) } };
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
      delete u.bindEmailPending; delete u.bindEmailCode; delete u.bindEmailExp; delete u.bindEmailAttempts; delete u.bindEmailWindowStart;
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
    const snapTv = snapUser.tv || 0;
    const snapEmail = snapUser.email;
    const isSocialOnly = String(snapEmail || '').endsWith('@social.anipulse');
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
      if ((u.tv || 0) !== snapTv || u.email !== snapEmail) {
        return { status: 409, body: { error: 'Состояние аккаунта изменилось — повторите действие' } };
      }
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
        if (provider === 'vk') u.botLinkRevision = crypto.randomBytes(16).toString('hex');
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
    const b = await readBody(req);
    if (!b || b.confirm !== 'DELETE') return jsonRes(res, 400, { error: 'Подтвердите удаление' });
    // В другой вкладке мог смениться владелец общей сессии. У мобильных
    // клиентов отдельный токен, старые версии не передают номер аккаунта.
    if ((extractAuthToken(req).viaCookie || b.expectedUserId !== undefined) && b.expectedUserId !== user.id) {
      return jsonRes(res, 409, { error: 'Обновите страницу и заново откройте удаление в нужном аккаунте' });
    }
    const snapTv = user.tv || 0;
    const snapEmail = user.email;
    const requiresPassword = Boolean(snapEmail && !String(snapEmail).endsWith('@social.anipulse'));
    if (requiresPassword && !String(b.password || '').trim()) {
      return jsonRes(res, 403, { error: 'Введите пароль аккаунта' });
    }
    if (
      tooMany(userActionHits, 'pw:' + user.id, 5, 15 * 60 * 1000) ||
      tooMany(authIpHits, 'pw-ip:' + clientIp(req), 10, 15 * 60 * 1000)
    ) {
      return jsonRes(res, 429, { error: 'Слишком много попыток, подождите 15 минут' });
    }
    if (requiresPassword) {
      let passOk = false;
      try {
        passOk = Boolean(b.password && await checkPassword(String(b.password), user.pass));
      } catch (e) {
        if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      }
      if (!passOk) return jsonRes(res, 403, { error: 'Неверный пароль' });
    }
    const deleteBotSubscriptions = b.deleteBotSubscriptions === true;
    const delOut = await withUsersLock(async () => {
      const fresh = loadUsersReadOnly()._byId.get(user.id);
      if (!fresh) return { status: 401, body: { error: 'Не авторизован' } };
      if ((fresh.tv || 0) !== snapTv || fresh.email !== snapEmail) {
        return { status: 409, body: { error: 'Состояние аккаунта изменилось — повторите удаление' } };
      }
      await deleteAccountData(fresh, { deleteBotSubscriptions });
      return { status: 200, body: { ok: true } };
    });
    if (delOut.status !== 200) return jsonRes(res, delOut.status, delOut.body);
    clearSessionCookie(req, res);
    return jsonRes(res, 200, { ok: true });
  }
  if (path === 'register' && req.method === 'POST') {
    const b = await readBody(req);
    if (isRegistrationPaused()) {
      return jsonRes(res, 503, {
        error: 'REGISTRATION_PAUSED',
        message: 'Регистрация временно приостановлена на время технических работ',
      });
    }
    if (!b || !b.nick || !b.email || !b.password) return jsonRes(res, 400, { error: 'Заполните все поля' });
    if (b.acceptTerms !== true || b.privacyConsent !== true) {
      return jsonRes(res, 400, { error: 'Примите условия и дайте отдельное согласие на обработку данных' });
    }
    const nick = String(b.nick).trim();
    if (!isValidNick(nick)) return jsonRes(res, 400, { error: 'Ник: 3–24 символа (буквы, цифры, пробел, _ . -)' });
    const emailCheck = validateUserEmail(b.email);
    if (!emailCheck.ok) return jsonRes(res, 400, { error: emailCheck.error });
    const { email, domain } = emailCheck;
    if (String(b.password).length < 8 || String(b.password).length > 128) return jsonRes(res, 400, { error: 'Пароль: 8–128 символов' });
    const preDb = loadUsersReadOnly();
    if (preDb._byNick.has(nick.toLowerCase())) return jsonRes(res, 409, { error: 'Ник занят' });
    if (preDb.users.some(u => u.email === email)) return jsonRes(res, 409, { error: 'Почта уже зарегистрирована' });
    const mx = await checkEmailDomainMx(domain);
    if (!mx.ok) return jsonRes(res, 400, { error: 'Почтовый домен не принимает письма — проверьте адрес' });
    let passHash;
    try {
      passHash = await hashPassword(String(b.password));
    } catch (e) {
      if (e && e.code === 'SCRYPT_BUSY') return jsonRes(res, 503, { error: 'Сервер перегружен, попробуйте через пару секунд' });
      throw e;
    }
    const regResult = await withUsersLock(() => {
      if (isRegistrationPaused()) {
        return {
          status: 503,
          body: {
            error: 'REGISTRATION_PAUSED',
            message: 'Регистрация временно приостановлена на время технических работ',
          },
        };
      }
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
    return jsonRes(res, 200, { token, userId: user.id, nick: user.nick, email: user.email });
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
    // Старые клиенты Android ставили оба флага при каждом входе без выбора
    // пользователя. Вход по паролю не создаёт и не обновляет согласия.
    let activeUser = snapUser;
    if (upgradedHash) {
      activeUser = await withUsersLock(() => {
        const db = loadUsers();
        const u = db.users.find(x => x.id === snapUser.id);
        if (!u) return null;
        if (typeof u.pass === 'string' && !u.pass.startsWith('scrypt2$')) {
          u.pass = upgradedHash;
          saveUsers(db);
        }
        return u;
      });
      if (!activeUser) return jsonRes(res, 401, { error: 'Неверный логин или пароль' });
    }
    const token = makeToken(activeUser.id);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { token, userId: activeUser.id, nick: activeUser.nick, email: activeUser.email });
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
    if (tooMany(userActionHits, 'vr-hr:' + user.id, 3, 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'Слишком много запросов кода за час' });
    if (tooMany(userActionHits, 'vr-day:' + user.id, 3, 24 * 60 * 60 * 1000)) return jsonRes(res, 429, { error: 'Превышен суточный лимит запросов кода' });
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
      if (u && !String(u.email || '').endsWith('@social.anipulse')) {
        // Попытки считаются в часовом окне и переживают перевыпуск кода.
        if (!u.resetWindowStart || Date.now() - u.resetWindowStart > 60 * 60 * 1000) {
          u.resetWindowStart = Date.now();
          u.resetAttempts = 0;
        }
        u.resetCode = String(crypto.randomInt(100000, 1000000));
        u.resetExp = Date.now() + 15 * 60 * 1000;
        saveUsers(db);
        void sendMail(
          u.email,
          'Восстановление пароля AniPulse',
          'Код для смены пароля: ' + u.resetCode + '\n\nКод действует 15 минут. Если это были не вы — просто проигнорируйте письмо.',
          buildResetEmailHtml(u.resetCode),
        );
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
      if (wasUnverified) {
        u.linked = {};
        u.botLinkRevision = crypto.randomBytes(16).toString('hex');
      }
      u.tv = (u.tv || 0) + 1; // отзыв всех старых токенов
      saveUsers(db);
      return { status: 200, user: u };
    });
    if (resetResult.status !== 200) return jsonRes(res, resetResult.status, resetResult.body);
    const u = resetResult.user;
    const token = makeToken(u.id);
    setSessionCookie(req, res, token);
    return jsonRes(res, 200, { token, userId: u.id, nick: u.nick, email: u.email });
  }
  if (path === 'me') {
    const { token } = extractAuthToken(req);
    const userId = verifyToken(token);
    if (!userId) return jsonRes(res, 401, { error: 'Не авторизован' });
    const user = loadUsersReadOnly()._byId.get(userId);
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
const syncJournal = require('./sync-durability').createSyncJournal(DATA_DIR);
const DONATIONS_FILE = dataPath('donations.json');
const DONATE_FUNNEL_FILE = dataPath('donate-funnel.json');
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
  const isPaidKeeper = Boolean(st && st.patronActive);
  const hasTg = Boolean(user && Number(user.telegramId) > 0);
  if (audience === 'keepers') return isPaidKeeper;
  if (audience === 'keepers_no_tg') return isPaidKeeper && !hasTg;
  if (audience === 'non_keepers') return !isPaidKeeper;
  return false;
}

// Личный ответ не попадает в базу общих объявлений и её историю.
function supportAnnouncement(user, now) {
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) return null;
  const list = loadJsonReadOnly(NOTIF_FILE, null)?.byUser?.[user.id];
  if (!Array.isArray(list)) return null;
  const note = list.findLast(n => n?.type === 'system' && n.from === 'AniPulse' &&
    (n.supportStatus === 'accepted' || n.supportStatus === 'resolved'));
  if (!note || note.read || !Number.isSafeInteger(note.id) || note.id <= 0 ||
      typeof note.text !== 'string' || !note.text.trim() ||
      !Number.isSafeInteger(note.at) || note.at > now) return null;
  const expiresAt = note.at + 7 * 86400000;
  if (expiresAt <= now) return null;
  return {
    id: 'support_' + note.id,
    title: note.supportStatus === 'accepted' ? 'Обращения взяли в работу' : 'Ответ по вашему обращению',
    body: note.text, audience: 'private', action: 'none', actionLabel: '', actionUrl: '',
    sendPush: true, createdAt: note.at, expiresAt,
  };
}

function handlePublicAnnouncement(req, res) {
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(proxyIpHits, 'ann:' + clientIp(req), 120, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const user = authUser(req);
  const db = loadJsonReadOnly(ANNOUNCEMENTS_FILE, { active: null, history: [] });
  const active = db && db.active && typeof db.active === 'object' ? db.active : null;
  const now = Date.now();
  const visible = supportAnnouncement(user, now) ||
    (isAnnouncementVisibleForUser(active, user, now) ? active : null);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Authorization, Cookie, Origin');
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
let syncGeneration = 0;
let syncPersistedGeneration = 0;
let syncFlushTimer = null;
let syncFlushInFlight = null;
let syncCompactedOnce = false;
const SYNC_FLUSH_DELAY_MS = Number(process.env.ANIPULSE_SYNC_WRITE_DELAY_MS ?? 45000);
const SYNC_MAX_DEFER_MS = 120000;

// Запрос на удаление может повториться после ошибки диска и уже ничего не
// изменить в памяти. До записи его поколения такой повтор тоже нельзя подтверждать.
const removalGenerations = new WeakMap();
function removalPending(entry) {
  return (removalGenerations.get(entry) || 0) > syncPersistedGeneration;
}
async function persistRemoval(entry) {
  try {
    await flushSyncStoreAsync({ throwOnError: true });
    return !removalPending(entry);
  } catch {
    return false;
  }
}

function flushSyncStoreSync() {
  if (syncFlushTimer) { clearTimeout(syncFlushTimer); syncFlushTimer = null; }
  if ((!syncDirty && syncPersistedGeneration >= syncGeneration) || !syncMemCache) return;
  const targetGen = syncGeneration;
  const tmp = `${SYNC_FILE}.sync.tmp.${process.pid}`;
  syncMemCache.syncCheckpoint = targetGen;
  fs.writeFileSync(tmp, JSON.stringify(syncMemCache), { mode: 0o600 });
  fs.renameSync(tmp, SYNC_FILE);
  syncJournal.checkpoint(targetGen);
  syncPersistedGeneration = Math.max(syncPersistedGeneration, targetGen);
  if (syncPersistedGeneration >= syncGeneration) {
    syncDirty = false;
    syncDirtySince = 0;
  }
}

// Ждём снимок, включающий изменения на момент вызова. Более поздние запросы
// могут присоединиться к следующей записи, не удерживая первый ответ.
function flushSyncStoreAsync({ throwOnError = false, required = syncGeneration } = {}) {
  if (syncFlushTimer) { clearTimeout(syncFlushTimer); syncFlushTimer = null; }
  if (!syncMemCache || (!syncDirty && syncPersistedGeneration >= syncGeneration)) {
    return Promise.resolve();
  }
  if (SYNC_FLUSH_DELAY_MS === 0) {
    try {
      flushSyncStoreSync();
      return Promise.resolve();
    } catch (e) {
      if (throwOnError) return Promise.reject(e);
      console.error('sync flush failed:', diagnosticCategory(e));
      return Promise.resolve();
    }
  }
  let pending = syncFlushInFlight;
  if (!pending) {
    let done = false;
    let run;
    run = (async () => {
      try {
        if (syncMemCache && (syncDirty || syncPersistedGeneration < syncGeneration)) {
          const targetGen = syncGeneration;
          syncMemCache.syncCheckpoint = targetGen;
          const json = JSON.stringify(syncMemCache);
          const tmp = `${SYNC_FILE}.tmp.${process.pid}`;
          await fs.promises.writeFile(tmp, json, { mode: 0o600 });
          if (syncPersistedGeneration >= targetGen) {
            try { await fs.promises.unlink(tmp); } catch (_) {}
          } else {
            await fs.promises.rename(tmp, SYNC_FILE);
            syncJournal.checkpoint(targetGen);
            syncPersistedGeneration = Math.max(syncPersistedGeneration, targetGen);
          }
          if (syncPersistedGeneration >= syncGeneration) {
            syncDirty = false;
            syncDirtySince = 0;
          } else if (!syncFlushTimer) {
            // Отдельный таймер нужен и при фоновом сбросе без ожидающего клиента.
            scheduleSyncFlush({ retry: true });
          }
        }
        done = true;
        if (syncFlushInFlight === run) syncFlushInFlight = null;
        return null;
      } catch (e) {
        syncDirty = true;
        if (!syncDirtySince) syncDirtySince = Date.now();
        done = true;
        if (syncFlushInFlight === run) syncFlushInFlight = null;
        console.error('sync async flush failed:', diagnosticCategory(e));
        scheduleSyncFlush({ retry: true });
        return e;
      }
    })();
    pending = run;
    if (!done) syncFlushInFlight = run;
  }

  return pending.then((err) => {
    if (err && throwOnError) throw err;
    if (throwOnError && syncMemCache && syncPersistedGeneration < required) {
      return flushSyncStoreAsync({ throwOnError: true, required });
    }
  });
}

function scheduleSyncFlush({ retry = false } = {}) {
  if (!syncDirty) syncDirtySince = Date.now();
  syncDirty = true;
  if (!retry) syncGeneration += 1;
  if (SYNC_FLUSH_DELAY_MS === 0) {
    if (!retry) flushSyncStoreSync();
    return;
  }
  if (!retry && Date.now() - syncDirtySince >= SYNC_MAX_DEFER_MS) {
    void flushSyncStoreAsync();
    return;
  }
  if (!syncFlushTimer) {
    syncFlushTimer = setTimeout(() => {
      syncFlushTimer = null;
      void flushSyncStoreAsync();
    }, SYNC_FLUSH_DELAY_MS);
    if (typeof syncFlushTimer.unref === 'function') syncFlushTimer.unref();
  }
}

function runGlobalSyncCompaction(nowMs = Date.now()) {
  try {
    const syncDb = loadJson(SYNC_FILE, { users: {} });
    const res = compactAllSyncUsers(syncDb, nowMs);
    if (res.changed) {
      saveJson(SYNC_FILE, syncDb);
    }
    return res;
  } catch (e) {
    console.error('global sync compaction failed:', diagnosticCategory(e));
    return null;
  }
}

if (require.main === module) {
  setInterval(() => {
    runGlobalSyncCompaction();
  }, 24 * 60 * 60 * 1000).unref();
}

async function flushAllGatewayStoresAsync() {
  await flushSyncStoreAsync({ throwOnError: true });
  await flushLastSeenToUsers();
  if (typeof analyticsStore !== 'undefined' && analyticsStore.flushAll) analyticsStore.flushAll();
  if (typeof playbackTelemetry !== 'undefined' && playbackTelemetry.flushAll) playbackTelemetry.flushAll();
  if (typeof donateFunnel !== 'undefined' && donateFunnel.flushAll) donateFunnel.flushAll();
}

function writeGatewayFlushToken(port) {
  gatewayFlushToken = crypto.randomBytes(32).toString('hex');
  const payload = JSON.stringify({ token: gatewayFlushToken, port, pid: process.pid });
  const tmp = `${FLUSH_TOKEN_FILE}.tmp.${process.pid}`;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch (_) {}
    fs.renameSync(tmp, FLUSH_TOKEN_FILE);
    try { fs.chmodSync(FLUSH_TOKEN_FILE, 0o600); } catch (_) {}
  } catch (e) {
    console.error('failed to write gateway flush token:', diagnosticCategory(e));
  }
}

function cleanupGatewayFlushToken() {
  if (!gatewayFlushToken) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(FLUSH_TOKEN_FILE, 'utf8'));
    if (parsed && parsed.pid === process.pid) {
      fs.unlinkSync(FLUSH_TOKEN_FILE);
    }
  } catch (_) {}
}

const LOOPBACK_FLUSH_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const FORBIDDEN_FLUSH_PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-real-ip',
  'forwarded',
  'via',
  'x-anipulse-edge-secret',
  'x-anipulse-client-ip',
];

async function handleInternalFlush(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  const remoteAddr = req.socket && req.socket.remoteAddress;
  if (!LOOPBACK_FLUSH_ADDRS.has(remoteAddr)) {
    return jsonRes(res, 403, { error: 'forbidden' });
  }
  for (const h of FORBIDDEN_FLUSH_PROXY_HEADERS) {
    if (Object.prototype.hasOwnProperty.call(req.headers, h)) {
      return jsonRes(res, 403, { error: 'forbidden' });
    }
  }
  const provided = String(req.headers['x-anipulse-flush-token'] || '').trim();
  const expectedBuf = Buffer.from(gatewayFlushToken, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (!gatewayFlushToken || providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return jsonRes(res, 403, { error: 'forbidden' });
  }
  await flushAllGatewayStoresAsync();
  return jsonRes(res, 200, { ok: true });
}

function flushAllGatewayStores() {
  try { flushSyncStoreSync(); } catch (e) { console.error('shutdown sync flush failed:', diagnosticCategory(e)); }
  try { flushLastSeenToUsersSync(); } catch (e) { console.error('shutdown lastSeen flush failed:', diagnosticCategory(e)); }
  try { if (typeof analyticsStore !== 'undefined' && analyticsStore.flushAll) analyticsStore.flushAll(); } catch (_) {}
  try { if (typeof playbackTelemetry !== 'undefined' && playbackTelemetry.flushAll) playbackTelemetry.flushAll(); } catch (_) {}
  try { if (typeof donateFunnel !== 'undefined' && donateFunnel.flushAll) donateFunnel.flushAll(); } catch (_) {}
  cleanupGatewayFlushToken();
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
  try { data = JSON.parse(raw); } catch { throw new SyntaxError('corrupt json store'); }
  _roJsonCache.set(f, { key, data });
  return data;
}
function loadJson(f, def) {
  if (f === SYNC_FILE && SYNC_FLUSH_DELAY_MS > 0) {
    if (syncMemCache) return syncMemCache;
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') {
        syncMemCache = def;
        syncCompactedOnce = true;
        return syncMemCache;
      }
      throw e;
    }
    try {
      const parsed = JSON.parse(raw);
      const generation = parsed.syncCheckpoint ?? 0;
      if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('sync checkpoint');
      syncGeneration = syncPersistedGeneration = generation;
      syncMemCache = parsed;
    } catch { throw new SyntaxError('corrupt json store'); }
    if (!syncCompactedOnce) {
      syncCompactedOnce = true;
      const compacted = compactAllSyncUsers(syncMemCache);
      if (compacted.changed) scheduleSyncFlush();
    }
    return syncMemCache;
  }
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return def;
    throw e;
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new SyntaxError('corrupt json store'); }
  if (f === SYNC_FILE && !syncCompactedOnce) {
    syncCompactedOnce = true;
    const compacted = compactAllSyncUsers(parsed);
    if (compacted.changed) saveJson(SYNC_FILE, parsed);
  }
  return parsed;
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
const retention = require('./data-retention');
function loadReports() {
  const all = retention.readComplaints(DATA_DIR);
  const { kept, counts } = retention.retainedComplaints(all.items, Date.now());
  if (process.env.ANIPULSE_RETENTION_MODE === 'apply' && counts.removed && !counts.undated) {
    all.items = kept;
    saveJson(REPORTS_FILE, all);
  }
  return all;
}
if (require.main === module) {
  function dailyRetention() {
    // Здесь нет параллельного писателя. Сохраняем прежний цикл очистки жалоб
    // и независимо от него проверяем операторские журналы и диагностику.
    const mode = process.env.ANIPULSE_RETENTION_MODE || 'preview';
    const result = retention.runDaily(DATA_DIR, mode);
    if (result?.mode === 'apply') {
      _roJsonCache.delete(REPORTS_FILE);
    } else if (result?.mode === 'preview' && !result.undated) {
      try { loadReports(); } catch { console.error('[retention] Проверка жалоб не завершена'); }
    }
  }
  dailyRetention();
  setInterval(dailyRetention, 24 * 60 * 60 * 1000).unref();
}
function authUser(req) {
  const { token } = extractAuthToken(req);
  const userId = verifyToken(token);
  if (!userId) return null;
  const u = loadUsersReadOnly()._byId.get(userId) || null;
  if (u) touchLastSeen(u);
  return u;
}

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
  for (const [k, v] of Object.entries(raw)) {
    const animeId = Math.trunc(Number(k));
    if (!Number.isSafeInteger(animeId) || animeId < 1) continue;
    const ts = Math.min(Date.now() + 5 * 60 * 1000, Math.max(1, Math.trunc(Number(v) || 0)));
    if (!Number.isFinite(ts) || ts < 1) continue;
    out[String(animeId)] = ts;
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
// Старые клиенты не указывают профиль. Явный ID нельзя заменять основным
// даже при конфликте между телом запроса и несколькими параметрами URL.
function requestedSyncSlot(user, parsedUrl, body) {
  const ids = parsedUrl.searchParams.getAll('profileId');
  if (body?.profileId != null) ids.push(body.profileId);
  if (ids.some(id => typeof id !== 'string')) return null;
  const slot = resolveSyncSlotKey(user, ids.find(Boolean));
  return ids.every(id => !id || id === slot.profileId) ? slot : null;
}

// Проверяем именно владельца локальных данных. Cookie может уже принадлежать
// другой вкладке. Для старых приложений с отдельным токеном заголовок необязателен.
function matchesCollectionOwner(req, userId) {
  const owner = req.headers['x-anipulse-owner'];
  return owner === undefined ? !extractAuthToken(req).viaCookie : owner === String(userId);
}

function syncLimited(res, key, limit) {
  const hour = 3600000;
  if (!tooMany(userActionHits, key, limit, hour)) return false;
  const hits = userActionHits.get(key);
  const retry = hits[hits.length - limit] + hour;
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil((retry - Date.now()) / 1000))));
  jsonRes(res, 429, { error: 'rate limit' });
  return true;
}

async function handleSync(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (!matchesCollectionOwner(req, user.id)) return jsonRes(res, 409, { error: 'account_changed' });
  const parsedUrl = new URL(req.url, 'http://local');
  const resolveEntry = (store, { profileId, slotKey }) => {
    store.users = store.users || {};
    const e = store.users[slotKey] || { progress: {}, favorites: {}, hiddenContinue: {} };
    e.progress = e.progress || {}; e.favorites = e.favorites || {};
    e.hiddenContinue = e.hiddenContinue || {};
    return { profileId, slotKey, entry: e };
  };
  if (req.method === 'GET') {
    const liveUser = loadUsersReadOnly()._byId.get(user.id);
    if (!liveUser) return jsonRes(res, 401, { error: 'auth' });
    const slot = requestedSyncSlot(liveUser, parsedUrl);
    if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
    const { profileId, entry } = resolveEntry(loadJson(SYNC_FILE, { users: {} }), slot);
    if (removalPending(entry)) return jsonRes(res, 503, { error: 'sync_pending' });
    return jsonRes(res, 200, { ...syncResponse(entry), profileId });
  }
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
  // Лимит чтения тела до разбора. Смена/удаление профиля не сбрасывает счётчик аккаунта.
  const profileCount = Math.min(MAX_FAMILY_PROFILES, 1 + (Array.isArray(user.familyProfiles) ? user.familyProfiles.length : 0));
  // Отклонённые повторы перегруженного профиля расходуют только лимит чтения.
  if (syncLimited(res, 'sync-body:' + user.id, 180 * (profileCount === 1 ? 1 : profileCount + 1))) return;
  const body = await readBody(req, SYNC_MAX_BODY);
  if (verifyToken(extractAuthToken(req).token) !== user.id) return jsonRes(res, 401, { error: 'auth' });
  if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
  if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
  // Перечитываем актуального пользователя ПОСЛЕ await (без зомби-фолбэка `|| user`).
  const liveUser = loadUsersReadOnly()._byId.get(user.id);
  if (!liveUser) return jsonRes(res, 401, { error: 'auth' });
  // При записи нельзя подменять удалённый профиль основным, даже для старой вкладки.
  const slot = requestedSyncSlot(liveUser, parsedUrl, body);
  if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
  // Только существующий слот. Прежние клиенты без profileId используют квоту основного.
  if (syncLimited(res, 'sync-slot:' + slot.slotKey, 180)) return;
  if (syncLimited(res, 'sync-account:' + user.id, 180 * MAX_FAMILY_PROFILES)) return;
  // Старые клиенты не умеют делить запросы. До общего предела в 2 МиБ
  // обрабатываем весь их пакет, затем оставляем свежие записи штатной обрезкой.
  if (body?.batchVersion === 1 && ((Array.isArray(body.progress) && body.progress.length > 5000) ||
      (Array.isArray(body?.favorites) && body.favorites.length > 2000) ||
      (body?.hiddenContinue && Object.keys(body.hiddenContinue).length > 2000))) {
    return jsonRes(res, 413, { error: 'sync_batch_too_large' });
  }
  // Снапшот берём ПОСЛЕ await: взятый до него затирал бы записи параллельных
  // синхронизаций других аккаунтов целиком (lost update по всему файлу).
  const all = loadJson(SYNC_FILE, { users: {} });
  const { profileId, slotKey, entry } = resolveEntry(all, slot);
  let removed = false;
  const changes = { progress: [], favorites: [], hiddenContinue: [] };
  const isMainProfile = profileId === 'main';
  const nowMs = Date.now();
  if (nowMs - (entry.rankingSamplesPrunedAt || 0) >= DAY_MS) {
    for (const progress of Object.values(entry.progress)) {
      if (progress?.ranking) {
        const compacted = recentWatchSamples(progress.ranking, nowMs);
        if (compacted.length > 0) progress.ranking.watchSamples = compacted;
        else delete progress.ranking.watchSamples;
      }
    }
    entry.rankingSamplesPrunedAt = nowMs;
  }
  // Сохраняем уже выполненные условия для старых записей до их первого обновления.
  if (isMainProfile) rememberAchievements(entry, calculateUserStats(liveUser.id, entry, { nowMs }));
  if (!Array.isArray(entry.serverWatchDays)) entry.serverWatchDays = [];
  const serverTodayKey = mskDayKey(nowMs);
  for (const raw of Array.isArray(body && body.progress) ? body.progress : []) {
    const item = sanitizeSyncProgress(raw); if (!item) continue;
    const key = item.animeId + ':' + item.episode, old = entry.progress[key];
    const incomingTs = Number(item.updatedAt);
    const oldTs = Number(old?.updatedAt || 0);
    const tied = !!old && incomingTs === oldTs && !old.deleted;
    const shouldApply = !old || incomingTs > oldTs || (tied && (
      item.deleted || (item.watched && !old.watched) || item.positionMs > Number(old.positionMs || 0)
    ));
    if (shouldApply) {
      // Как на Android, при равном времени сохраняем дальнюю позицию вместе с её озвучкой.
      // Рейтинг и серию дней считаем по исходному событию, без заимствованной отметки.
      const combine = tied && !item.deleted;
      const merged = {
        ...(combine && old.positionMs > item.positionMs ? old : item),
        watched: item.watched || (combine && old.watched === true),
        ranking: mergeEpisodeRanking(old, item, nowMs),
      };
      if (isMainProfile && !isCredibleWatchedEpisode(old) && isCredibleWatchedEpisode(item)) {
        if (!entry.serverWatchDays.includes(serverTodayKey)) {
          entry.serverWatchDays.push(serverTodayKey);
          if (entry.serverWatchDays.length > 400) entry.serverWatchDays = entry.serverWatchDays.slice(-400);
        }
      }
      entry.progress[key] = merged;
      changes.progress.push(key);
      if (item.deleted) removed = true;
    }
  }
  for (const raw of Array.isArray(body && body.favorites) ? body.favorites : []) {
    const item = sanitizeSyncFavorite(raw); if (!item) continue;
    const key = String(item.animeId), old = entry.favorites[key];
    if (!old || Number(item.updatedAt) > Number(old.updatedAt || 0) ||
        (Number(item.updatedAt) === Number(old.updatedAt || 0) && !old.deleted)) {
      // Сохраняем уже известный score, если клиент (напр. старый веб) прислал null.
      if (!item.score && old?.score && !item.deleted) item.score = old.score;
      if (!old || old.updatedAt !== item.updatedAt || old.deleted !== item.deleted ||
          old.score !== item.score || old.title !== item.title || old.status !== item.status) changes.favorites.push(key);
      entry.favorites[key] = item;
      if (item.deleted) removed = true;
    }
  }
  const hiddenIncoming = sanitizeHiddenContinue(body && body.hiddenContinue);
  for (const [k, ts] of Object.entries(hiddenIncoming)) {
    const prev = Number(entry.hiddenContinue[k] || 0);
    if (ts > prev) {
      entry.hiddenContinue[k] = ts;
      changes.hiddenContinue.push(k);
    }
  }
  pruneProgressWithArchive(entry, 5000, nowMs);
  pruneObjectByTimestamp(entry.favorites, 2000, v => Number(v && v.updatedAt) || 0);
  pruneObjectByTimestamp(entry.hiddenContinue, 2000, v => Number(v) || 0);
  const computed = calculateUserStats(liveUser.id, entry, { nowMs });
  if (isMainProfile) rememberAchievements(entry, computed);
  all.users[slotKey] = entry;
  saveJson(SYNC_FILE, all);
  // Запись, пришедшая поверх ожидающего удаления, тоже не уйдёт в журнал.
  // Обновляем поколение до возможного ожидания асинхронных действий.
  if (removed || removalPending(entry)) removalGenerations.set(entry, syncGeneration);
  if (SYNC_FLUSH_DELAY_MS > 0 && !removalPending(entry)) {
    try {
      if (!syncJournal.remember(slotKey, entry, syncGeneration, changes)) {
        removalGenerations.set(entry, syncGeneration);
      }
    } catch {
      return jsonRes(res, 503, { error: 'sync_pending' });
    }
  }
  let statsChanged = false;
  let trialJustGranted = false;
  if (isMainProfile) {
    // Батчим обновления u.stats в памяти и сбрасываем в users.json раз в 5 мин
    // и при graceful shutdown — избегаем синхронного клона и записи users.json на каждом /sync.
    const nextStats = {
      watchedEpisodes: computed.episodesWatched,
      watchMinutes: computed.watchMinutes,
      startedTitles: computed.startedTitles,
      favoritesCount: computed.favoritesCount,
    };
    statsChanged = queueUserStatsUpdate(liveUser.id, nextStats, liveUser);
    const serverStreak = computeStreaks(entry.serverWatchDays || [], nowMs).streakDays;
    if (computed.streakDays >= 7 && serverStreak >= 7) {
      trialJustGranted = await maybeGrantStreakTrial(liveUser.id, nowMs);
    }
    if (statsChanged || trialJustGranted || SYNC_FLUSH_DELAY_MS === 0) {
      clearLeaderboardCache();
    }
  }
  if (removalPending(entry) && !await persistRemoval(entry)) {
    return jsonRes(res, 503, { error: 'sync_pending' });
  }
  const resp = { ...syncResponse(entry), profileId };
  if (trialJustGranted) resp.trialJustGranted = true;
  return jsonRes(res, 200, resp);
}

// ===== Таблица лидеров и снапшоты достижений =====

function achievementSnapshot(syncDb, userId, stats, extras) {
  syncDb.users ||= {};
  const entry = syncDb.users[userId] || {};
  const previousCount = entry.earnedAchievements?.length || 0;
  const result = rememberAchievements(entry, stats, extras);
  if (entry.earnedAchievements.length > previousCount) {
    syncDb.users[userId] = entry;
    saveJson(SYNC_FILE, syncDb);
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
}

function countUserSocialActivity(userId, commentsMap, ratingsMap) {
  const comments = commentsMap || loadJsonReadOnly(COMMENTS_FILE, {});
  const ratings = ratingsMap || loadJsonReadOnly(RATINGS_FILE, {});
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
  const usersDb = loadUsersReadOnly().users || [];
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
  if (tooMany(proxyIpHits, 'lb:' + clientIp(req), 120, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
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
  if (tooMany(userActionHits, 'stats-me:' + currentUser.id, 60, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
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
    commentsCount, ratingsCount, allTimeRank: rankEntry ? rankEntry.rank : 0, isPatron: supporter.patronActive,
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
  const u = loadUsersReadOnly()._byNick.get(String(nick || '').toLowerCase());
  return u ? u.id : null;
}

function loadTgRevocations() {
  const raw = loadJson(TG_REVOCATIONS_FILE, []);
  return Array.isArray(raw) ? raw.filter((item) => item && typeof item === 'object' && typeof item.id === 'string') : [];
}

function appendTgRevocation({ userId, telegramId = null, vkUserId = null, clearManualSubs = false }) {
  const list = loadTgRevocations();
  const entry = {
    id: crypto.randomBytes(12).toString('hex'),
    userId: Number(userId),
    telegramId: Number.isSafeInteger(Number(telegramId)) && Number(telegramId) > 0 ? Number(telegramId) : null,
    vkUserId: Number.isSafeInteger(Number(vkUserId)) && Number(vkUserId) > 0 ? Number(vkUserId) : null,
    clearManualSubs: Boolean(clearManualSubs),
    createdAt: Date.now(),
  };
  list.push(entry);
  saveJson(TG_REVOCATIONS_FILE, list);
  return entry;
}

function ackTgRevocations(idSet) {
  const list = loadTgRevocations();
  const next = list.filter((item) => !idSet.has(item.id));
  if (next.length !== list.length) {
    saveJson(TG_REVOCATIONS_FILE, next);
  }
  return next.length;
}

async function deleteAccountData(user, { deleteBotSubscriptions = false } = {}) {
  deletingUserIds.add(user.id);
  try {
    const db = loadUsers();
    if (process.env.ANIPULSE_DELETION_JOURNAL_FILE && !fs.existsSync(DELETION_JOURNAL_FILE)) {
      throw new Error('Configured deletion journal is missing');
    }
    const seqFloor = Math.max(
      Number(db.seq) || 0,
      ...db.users.map((u) => Number(u && u.id) || 0),
      Number(user.id) || 0,
    );
    removeUserFromUsersDb(db, user.id);

    // Архивные социальные файлы изменяем и записываем ТОЛЬКО если они уже существуют на диске.
    if (fs.existsSync(CHAT_FILE)) {
      const chat = loadJson(CHAT_FILE, { seq: 0, messages: [] });
      purgeUserFromChatDb(chat, user.id, user.nick);
      saveJson(CHAT_FILE, chat);
    }

    const comments = loadJson(COMMENTS_FILE, {});
    purgeUserFromCommentsDb(comments, user.id);
    saveJson(COMMENTS_FILE, comments);

    const ratings = loadJson(RATINGS_FILE, {});
    purgeUserFromRatingsDb(ratings, user.id);
    saveJson(RATINGS_FILE, ratings);

    if (fs.existsSync(DM_FILE)) {
      const dms = loadJson(DM_FILE, { seq: 0, threads: {}, lastRead: {} });
      purgeUserFromDmsDb(dms, user.id);
      saveJson(DM_FILE, dms);
    }

    if (fs.existsSync(FRIENDS_FILE)) {
      const friends = friendsDb();
      purgeUserFromFriendsDb(friends, user.id);
      saveJson(FRIENDS_FILE, friends);
    }

    const notifications = loadJson(NOTIF_FILE, { seq: 0, byUser: {} });
    purgeUserFromNotificationsDb(notifications, user.id, user.nick);
    saveJson(NOTIF_FILE, notifications);

    const blocks = blocksDb();
    purgeUserFromBlocksDb(blocks, user.id);
    saveJson(BLOCKS_FILE, blocks);

    const votes = loadJson(FEATURE_VOTES_FILE, { byUser: {} });
    if (purgeUserFromFeatureVotesDb(votes, user.id)) {
      saveJson(FEATURE_VOTES_FILE, votes);
    }

    const sync = loadJson(SYNC_FILE, { users: {} });
    purgeUserFromSyncDb(sync, user.id);
    saveJson(SYNC_FILE, sync);
    await flushSyncStoreAsync({ throwOnError: true });

    analyticsStore.anonymizeUser(ANALYTICS_FILE, user.id);
    analyticsStore.flush(ANALYTICS_FILE);
    bugReportStore.anonymizeUser(BUG_REPORTS_LOG, user.id);

    const reports = loadReports();
    anonymizeUserInReportsDb(reports, user.id, user.nick);
    saveJson(REPORTS_FILE, reports);

    if (fs.existsSync(DONATIONS_FILE)) {
      const donationsDb = loadJson(DONATIONS_FILE, { operations: {}, history: [] });
      const unlinkRes = unlinkDonationsForUser(donationsDb, user.id);
      if (unlinkRes.changed) {
        saveJson(DONATIONS_FILE, donationsDb);
      }
    }

    const oauth = oauthStateAll();
    purgeUserFromOAuthState(oauth, user.id);
    oauthStateSweepSave(oauth);

    watchPartyHub.closeRoomsByHost(user.id);
    lastSeenMem.delete(user.id);
    lastSeenDirty.delete(user.id);
    pendingStatsDirty.delete(user.id);
    for (const key of [...userActionHits.keys()]) if (key.endsWith(':' + user.id)) userActionHits.delete(key);

    removeUserAvatarFiles(AVATARS_DIR, user.id);
    // В журнал попадает выбор пользователя без контактов и идентификаторов мессенджеров.
    const journalRes = appendDeletionJournalEntry(DELETION_JOURNAL_FILE, {
      userId: user.id,
      deletedAt: Date.now(),
      seqFloor,
      source: 'self_delete',
      clearManualSubs: deleteBotSubscriptions === true,
      // Для старых привязок без версии оставляем сверку после аварии обязательной.
      botLinkRevision: (user.telegramId || user.linked?.vk)
        ? user.botLinkRevision || crypto.randomBytes(16).toString('hex') : undefined,
    });
    const revocation = revocationFromDeletion(user, journalRes.entry);
    if (revocation) saveJson(TG_REVOCATIONS_FILE, [...loadTgRevocations(), revocation]);
    db.lastDeletionEventSeq = journalRes.entry.eventSeq;

    // Save the account removal last. If cleanup of any auxiliary store fails, the
    // token remains usable so the user can retry instead of being left half-deleted.
    saveUsers(db);
    clearLeaderboardCache();
    if (revocation?.telegramId) {
      pushTelegramRelay({ action: 'tag', telegramId: revocation.telegramId, tag: '' });
    }
    retryDeletionNotice();
  } finally {
    deletingUserIds.delete(user.id);
  }
}
// ===== Соцчасть v2: уведомления, @упоминания =====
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
  const usersRo = loadUsersReadOnly();
  const senderId = n => Number(n.fromUserId)
    || usersRo._byNick.get(String(n.from || '').toLowerCase())?.id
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
  const usersRo = loadUsersReadOnly();
  const blocks = blocksDb();
  for (const n of nicks) {
    const u = usersRo._byNick.get(n);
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
    const usersRo = loadUsersReadOnly();
    const blocks = blocksDb();
    const visible = list.filter(n => {
      if (n.type === 'system') return true;
      const fromUserId = Number(n.fromUserId)
        || usersRo._byNick.get(String(n.from || '').toLowerCase())?.id
        || 0;
      return !fromUserId || !blockedEither(blocks, user.id, fromUserId);
    });
    return jsonRes(res, 200, visible.filter(n => n.id > after).slice(-50));
  }
  jsonRes(res, 405, { error: 'method' });
}
// ===== конец соцчасти v2 =====

// ===== Соцчасть v3: онлайн-статус, публичная карточка, профиль =====
const FRIENDS_FILE = dataPath('friends.json');
const ONLINE_MS = 2 * 60 * 1000; // активность за 2 минуты = онлайн

// Отметка активности и буфер u.stats в памяти с периодическим сбросом на диск (раз в 5 мин),
// чтобы не вызывать синхронный saveUsers() по каждому онлайн-пользователю и каждому /alapi/sync.
const lastSeenMem = new Map();
const lastSeenDirty = new Map();
const pendingStatsDirty = new Map();
function effectiveUserStats(u) {
  if (!u) return null;
  return pendingStatsDirty.get(u.id) || u.stats || null;
}
function queueUserStatsUpdate(userId, nextStats, existingUser = null) {
  const prev = pendingStatsDirty.get(userId) || (existingUser && existingUser.stats) || {};
  const changed =
    prev.watchedEpisodes !== nextStats.watchedEpisodes ||
    prev.watchMinutes !== nextStats.watchMinutes ||
    prev.startedTitles !== nextStats.startedTitles ||
    prev.favoritesCount !== nextStats.favoritesCount;
  if (changed) {
    pendingStatsDirty.set(userId, nextStats);
  }
  return changed;
}
function touchLastSeen(user) {
  const now = Date.now();
  if (lastSeenMem.size > 5000) {
    for (const [id, t] of lastSeenMem) { if (t < now - ONLINE_MS) lastSeenMem.delete(id); }
  }
  if ((lastSeenMem.get(user.id) || 0) > now - 60 * 1000) return;
  lastSeenMem.set(user.id, now);
  lastSeenDirty.set(user.id, now);
}
function flushLastSeenToUsersSync() {
  if (lastSeenDirty.size === 0 && pendingStatsDirty.size === 0) return;
  const pendingSeen = new Map(lastSeenDirty);
  const pendingStats = new Map(pendingStatsDirty);
  lastSeenDirty.clear();
  pendingStatsDirty.clear();
  try {
    const db = loadUsers();
    let changed = false;
    for (const u of db.users) {
      const ts = pendingSeen.get(u.id);
      if (ts && ts > (u.lastSeen || 0)) {
        u.lastSeen = ts;
        changed = true;
      }
      const st = pendingStats.get(u.id);
      if (st) {
        const prev = u.stats || {};
        if (
          prev.watchedEpisodes !== st.watchedEpisodes ||
          prev.watchMinutes !== st.watchMinutes ||
          prev.startedTitles !== st.startedTitles ||
          prev.favoritesCount !== st.favoritesCount
        ) {
          u.stats = st;
          changed = true;
        }
      }
    }
    if (changed) saveUsers(db);
  } catch (e) {
    for (const [id, ts] of pendingSeen) {
      if (!lastSeenDirty.has(id)) lastSeenDirty.set(id, ts);
    }
    for (const [id, st] of pendingStats) {
      if (!pendingStatsDirty.has(id)) pendingStatsDirty.set(id, st);
    }
    console.error('lastSeen/stats flush failed:', diagnosticCategory(e));
  }
}
function flushLastSeenToUsers() {
  if (lastSeenDirty.size === 0 && pendingStatsDirty.size === 0) return Promise.resolve();
  return withUsersLock(() => {
    flushLastSeenToUsersSync();
  });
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
    || Boolean(entry.archivedStats && (entry.archivedStats.episodesWatched > 0 || entry.archivedStats.watchMs > 0))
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
    stats: banned ? null : syncStatsForUser(u.id, effectiveUserStats(u), syncDb),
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
  const u = loadUsersReadOnly()._byNick.get(nick.toLowerCase());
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
    { ...activity, allTimeRank: rank, isPatron: supporterPublicInfo(u).patronActive },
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
  const result = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return { status: 404, body: { error: 'user' } };
    if (isBanned(u)) return { status: 403, body: { error: banMessage(u) } };
    if (b && typeof b.bio === 'string') {
      if (u.emailVerified === false) {
        return { status: 403, body: { error: 'Подтвердите почту, чтобы редактировать описание профиля' } };
      }
      u.bio = sanitizeText(b.bio, 200);
    }
    if (b && typeof b.favoriteGenre === 'string') u.favoriteGenre = sanitizeText(b.favoriteGenre, 40);
    const derivedStats = syncStatsForUser(user.id, null);
    if (derivedStats) {
      u.stats = derivedStats;
      pendingStatsDirty.delete(user.id);
    }
    saveUsers(db);
    return { status: 200, body: { ok: true } };
  });
  return jsonRes(res, result.status, result.body);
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

function buildDonatePayRecipientHtml({ targetUser, knownPlan, amountRub }) {
  if (!targetUser || !targetUser.nick) return '';
  const safeNick = escapeHtml(targetUser.nick);
  const safeAmount = Math.max(0, Math.round(Number(amountRub) || 0));
  // Переход на оплату всегда использует номинал выбранного тарифа.
  const days = supporterDaysForAmount(safeAmount);
  if (days) {
    const label = knownPlan ? ' (' + escapeHtml(knownPlan.label) + ')' : '';
    return `<p style="font-size:13px;color:#d6d2e4;margin:0 0 14px">После подтверждения добавим <strong>${days} дн.</strong> статуса «Хранитель»${label} аккаунту <strong>${safeNick}</strong>. Оставшиеся дни сохранятся.</p>`;
  }
  return `<p style="font-size:13px;color:#d6d2e4;margin:0 0 14px">Добровольная поддержка серверов от аккаунта <strong>${safeNick}</strong> (без начисления статуса — он выдаётся от ${MIN_SUPPORTER_RUB}&nbsp;₽).</p>`;
}

async function handleDonateEvent(req, res) {
  if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(proxyIpHits, 'donate-ev:' + clientIp(req), 30, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const ua = String(req.headers['user-agent'] || '');
  if (/bot|crawler|spider|headless|lighthouse|bingpreview|yandexbot|googlebot/i.test(ua)) {
    return jsonRes(res, 200, { ok: true, ignored: 'bot' });
  }
  const body = await readBody(req, 4096);
  if (!body || typeof body !== 'object') return jsonRes(res, 400, { error: 'bad body' });
  const authed = authUser(req);
  const enriched = (!body.viewerId && !body.sessionId && authed && Number.isSafeInteger(authed.id) && authed.id > 0)
    ? { ...body, viewerId: `u:${authed.id}` }
    : body;
  const result = donateFunnel.recordEvent(DONATE_FUNNEL_FILE, enriched);
  if (!result.ok) return jsonRes(res, 400, { error: result.reason || 'invalid' });
  return jsonRes(res, 200, { ok: true });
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
  const rawChannel = String(parsed.searchParams.get('channel') || parsed.searchParams.get('src') || '').trim().toLowerCase();
  const rawPlacement = String(parsed.searchParams.get('placement') || parsed.searchParams.get('pl') || '').trim().toLowerCase();
  const rawIntent = String(parsed.searchParams.get('intentId') || parsed.searchParams.get('intent') || '').trim();
  const rawViewer = String(parsed.searchParams.get('viewerId') || parsed.searchParams.get('vid') || '').trim();
  const rawSelectionSource = String(parsed.searchParams.get('selectionSource') || parsed.searchParams.get('sel') || '').trim().toLowerCase();
  const knownPlan = normalizePlusPlan(rawPlan);
  const isPatronMode = rawPlan === 'don';
  const rawUid = Number(parsed.searchParams.get('uid') || '0');
  const authed = authUser(req);
  // Защита от подмены получателя внешней ссылкой ?uid=<чужой_id>:
  // если пользователь авторизован, приоритет всегда у его собственного аккаунта.
  const effectiveUid = (authed && Number.isSafeInteger(authed.id) && authed.id > 0)
    ? authed.id
    : (Number.isSafeInteger(rawUid) && rawUid > 0 ? rawUid : 0);
  // Не раскрываем чужой nick неавторизованному перебору ?uid=1..N.
  const targetUser = (authed && effectiveUid === authed.id) ? authed : null;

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

  const effectiveAmountRub = Number(params.get('sum') || 0);
  const sumLabel = escapeHtml(params.get('sum') || '250');
  const checkout = donateFunnel.recordCheckout(DONATE_FUNNEL_FILE, {
    intentId: rawIntent || null,
    channel: rawChannel || 'unknown',
    placement: rawPlacement || 'support_page',
    userId: effectiveUid,
    amountRub: effectiveAmountRub,
    viewerId: rawViewer || (effectiveUid > 0 ? `u:${effectiveUid}` : null),
    selectionSource: rawSelectionSource || null,
  });
  // Для гостевых переводов (в т.ч. гостевой QR с ТВ без uid) передаём обезличенный intentId
  // в метке ЮMoney (`gi_<intentId>`), чтобы вебхук точно сопоставил канал без раскрытия ПДн.
  if (effectiveUid === 0 && !params.get('label') && checkout && checkout.intentId) {
    params.set('label', `gi_${checkout.intentId}`);
  }
  const hiddenInputs = Array.from(params.entries())
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join('\n    ');
  const recipientLine = buildDonatePayRecipientHtml({
    targetUser,
    knownPlan,
    amountRub: effectiveAmountRub,
  });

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
  return fetch(`${EDGE_RELAY_ORIGIN}/internal/tg-notify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Anipulse-Edge-Secret': EDGE_PROXY_SECRET,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  }).then(async (r) => {
    const confirmed = r.ok && (await r.json()).ok === true;
    if (!confirmed) console.warn('[tg-notify] failed:', r.status);
    return confirmed;
  }).catch(() => {
    console.warn('[tg-notify] delivery failed');
    return false;
  });
}

const notifyLatestDeletion = createDeletionNotifier({
  journalFile: DELETION_JOURNAL_FILE,
  receiptFile: dataPath('deletion-notice-receipt.json'),
  send: tip => pushTelegramRelay({ action: 'admin', text: `[AniPulse DR] deletion-journal tip: ${tip}` }),
});
function retryDeletionNotice() {
  if (!EDGE_PROXY_SECRET || !EDGE_RELAY_ORIGIN) return;
  void notifyLatestDeletion().catch(() => console.error('[DR] Не удалось сверить журнал и доставку уведомлений'));
}
if (process.env.ANIPULSE_DELETION_JOURNAL_FILE) {
  setImmediate(retryDeletionNotice);
  setInterval(retryDeletionNotice, 5 * 60 * 1000).unref();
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
    if (!u || isBanned(u) || u.plusTrialUsed || u.patronRevoked) return;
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

function notifyAdminsInApp(text) {
  try {
    const admins = (loadUsersReadOnly().users || []).filter(u => u && u.admin && !isBanned(u));
    for (const a of admins) {
      addNotification(a.id, { type: 'system', from: 'AniPulse', text });
    }
  } catch (_) {}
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
function isYooMoneyIpv6(ip) {
  if (!netModule.isIPv6(ip)) return false;
  const clean = ip.toLowerCase().split('%', 1)[0];
  const halves = clean.split('::');
  if (halves.length > 2) return false;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const full = halves.length === 2
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left;
  if (full.length !== 8) return false;
  const g0 = Number.parseInt(full[0] || '0', 16);
  const g1 = Number.parseInt(full[1] || '0', 16);
  // 2a02:5180::/32 (ЮKassa / СБП)
  return g0 === 0x2a02 && g1 === 0x5180;
}
function isYooMoneyIp(rawIp) {
  let ip = String(rawIp || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (netModule.isIPv6(ip)) return isYooMoneyIpv6(ip);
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

async function creditVerifiedDonation({
  provider,
  providerLabel,
  operationId,
  userId,
  kind,
  planId,
  amountRub,
  netAmountRub,
  rawLabel,
  paidAt = null,
}) {
  const now = Date.now();
  const effectivePaidAt = resolveDelayedPaidAt(paidAt, now);
  let duplicate = false;
  let payerUserId = null;
  let grantedUserId = null;
  let grantedDays = 0;
  let isRepeat = false;
  let paymentResult = null;
  let updatedUserSnapshot = null;
  let record = null;

  await withUsersLock(() => {
    const previousRevision = loadJson(SNAPSHOT_REVISION_FILE, null);
    if (previousRevision !== null && (previousRevision.pending !== false || !previousRevision.revision)) {
      throw new Error('Payment reconciliation required before recording more payments');
    }
    const rawDonations = loadJson(DONATIONS_FILE, { operations: {}, history: [] });
    const donationsDb = (rawDonations && typeof rawDonations === 'object' && !Array.isArray(rawDonations))
      ? rawDonations
      : { operations: {}, history: [] };
    if (!donationsDb.operations || typeof donationsDb.operations !== 'object' || Array.isArray(donationsDb.operations)) {
      donationsDb.operations = {};
    }
    if (!Array.isArray(donationsDb.history)) donationsDb.history = [];
    if (operationId && Object.hasOwn(donationsDb.operations, operationId)) {
      duplicate = true;
      return;
    }

    let db = null;
    let targetUser = null;
    if (userId && amountRub > 0) {
      db = loadUsers();
      const u = db.users.find(x => x.id === userId);
      if (u && !isBanned(u)) {
        payerUserId = u.id;
        isRepeat = Boolean(
          (Number(u.supporterTotalRub) || 0) > 0
          || (Number(u.patronTotalRub) || 0) > 0
          || (Number(u.plusMonthsStreak) || 0) > 0
          || donationsDb.history.some(h => h && Number(h.userId) === u.id),
        );
        paymentResult = applyVerifiedPayment(u, {
          kind,
          planId,
          amountRub,
          nowMs: now,
        });
        if (paymentResult.applied) {
          targetUser = u;
          grantedUserId = u.id;
          grantedDays = paymentResult.days || 0;
          updatedUserSnapshot = { ...u };
        }
      }
    }

    // Фиксируем operationId в DONATIONS_FILE ДО записи users.json, чтобы при сбое диска
    // повторный вебхук не смог дважды начислить дни Хранителя.
    record = {
      operationId: operationId || `anon_${now}`,
      at: now,
      paidAt: effectivePaidAt,
      amount: amountRub,
      userId: payerUserId,
      grantedUserId,
      statusGranted: Boolean(grantedUserId && grantedDays > 0),
      days: grantedUserId ? grantedDays : 0,
      kind: (paymentResult && paymentResult.kind) || 'keeper',
      planId: planId || null,
      provider,
      source: provider,
    };
    donationsDb.operations[record.operationId] = {
      at: now,
      paidAt: effectivePaidAt,
      userId: payerUserId,
      grantedUserId,
      amount: amountRub,
      kind: record.kind,
      provider,
    };
    donationsDb.history.push(record);
    if (donationsDb.history.length > 2000) donationsDb.history = donationsDb.history.slice(-2000);
    // Маркер виден отдельному процессу резервирования. При сбое между двумя
    // записями оставляем pending до сверки, включая повторы уведомления.
    const revision = crypto.randomUUID();
    saveJson(SNAPSHOT_REVISION_FILE, { revision, pending: true });
    saveJson(DONATIONS_FILE, donationsDb);
    if (targetUser && db) saveUsers(db);
    saveJson(SNAPSHOT_REVISION_FILE, { revision, pending: false });

    if (targetUser && db) {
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
    return { duplicate: true, grantedUserId: null, days: 0, kind: 'keeper', record: null };
  }

  const guestIntentMatch = String(rawLabel || '').trim().match(/^gi_([a-zA-Z0-9_-]{4,40})$/);
  const guestIntentId = guestIntentMatch ? guestIntentMatch[1] : null;
  donateFunnel.recordConfirmation(DONATE_FUNNEL_FILE, {
    operationId: record.operationId,
    intentId: guestIntentId,
    userId: payerUserId,
    amountRub,
    statusGranted: Boolean(grantedUserId && grantedDays > 0),
    isRepeat,
    nowMs: now,
  });

  if (updatedUserSnapshot) {
    syncUserTelegramTag(updatedUserSnapshot);
    const dmText = `Спасибо за поддержку серверов! Статус «Хранитель» активен (+${grantedDays} дн.). Тег в @anipulsetv обновлён.`;
    notifyUserTelegramDm(updatedUserSnapshot, dmText);
  }
  console.log('[payment-webhook] processed');

  const netPart = netAmountRub && netAmountRub !== amountRub ? ` (на счёт ${netAmountRub} ₽)` : '';
  const kindTitle = `Поддержка «Хранитель» (${providerLabel})`;
  // Журнал платежей остаётся местом сверки. В системной ленте не дублируем
  // имя, номер аккаунта, метку гостя и идентификатор операции.
  const statusLine = grantedUserId ? `Хранитель: +${record.days} дн.` : 'Без начисления статуса';
  notifyAdminsInApp(`${kindTitle}: +${amountRub} ₽${netPart}\n${statusLine}`);
  notifyAdminTelegram(paymentAdminNotice({ accepted: true }));

  return { duplicate: false, grantedUserId, days: record.days, kind: record.kind, record };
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
    console.warn('[yoomoney-webhook] rejected:', verified.reason);
    const fromYooMoney = isYooMoneyIp(rawClientIp(req));
    if (
      (verified.reason === 'secret_not_configured' || (fromYooMoney && ['sign_mismatch', 'hash_mismatch', 'legacy_sha1_disabled', 'bad_sign_format'].includes(verified.reason))) &&
      params.amount
    ) {
      const now = Date.now();
      if (now - ymRejectAlertAt >= 15 * 60 * 1000) {
        const notice = paymentAdminNotice({ accepted: false, suppressed: ymRejectSuppressed });
        ymRejectAlertAt = now;
        ymRejectSuppressed = 0;
        notifyAdminTelegram(notice);
      } else {
        ymRejectSuppressed += 1;
      }
    }
    const code = verified.reason === 'secret_not_configured' ? 503 : 403;
    return jsonRes(res, code, { ok: false, reason: verified.reason });
  }
  if (verified.isTest) {
    console.log('[yoomoney-webhook] test notification verified OK');
    return jsonRes(res, 200, { ok: true, test: true });
  }
  const creditedAmount = Math.max(verified.amount || 0, verified.withdrawAmount || 0);
  const result = await creditVerifiedDonation({
    provider: 'yoomoney',
    providerLabel: 'ЮMoney',
    operationId: verified.operationId,
    userId: verified.userId,
    kind: verified.kind,
    planId: verified.planId,
    amountRub: creditedAmount,
    netAmountRub: verified.amount,
    rawLabel: params.label || '',
    paidAt: verified.datetimeMs,
  });
  if (result.duplicate) {
    return jsonRes(res, 200, { ok: true, duplicate: true });
  }
  return jsonRes(res, 200, { ok: true, grantedUserId: result.grantedUserId, days: result.days, kind: result.kind });
}

// ===== Соцчасть v4: модерация (админ, бан, удаление) =====

async function removeReportedContent(report) {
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
    const targetUserId = reportedUserId(report);
    if (!targetUserId) return 0;
    return withUsersLock(() => {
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
    });
  }
  return 0;
}

function reportAccountId(value) {
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function reportedUserId(report) {
  // В старых жалобах поле отсутствовало. Явный null после удаления запрещает
  // восстанавливать цель по снимку, который может относиться к другому человеку.
  const snapshotId = reportAccountId(report.snapshot?.userId);
  if (!Object.hasOwn(report, 'targetUserId')) return snapshotId;
  const targetId = reportAccountId(report.targetUserId);
  if (Object.hasOwn(report.snapshot || {}, 'userId') && snapshotId !== targetId) return 0;
  return targetId;
}

async function banReportedUser(report, bannedUntil) {
  const targetUserId = reportedUserId(report);
  if (!targetUserId) return { error: 'В старой жалобе нет надёжного ID пользователя — автоматический бан запрещён' };
  let targetSnap = null;
  const result = await withUsersLock(() => {
    const db = loadUsers();
    const target = db.users.find(x => x.id === targetUserId);
    if (!target) return { error: 'Исходный аккаунт уже удалён' };
    if (target.admin) return { error: 'Нельзя забанить администратора' };
    target.bannedUntil = Math.max(Number(target.bannedUntil) || 0, bannedUntil);
    saveUsers(db);
    clearLeaderboardCache();
    targetSnap = { ...target };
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
  });
  if (targetSnap) syncUserTelegramTag(targetSnap);
  return result;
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
    console.error('admin audit write failed:', diagnosticCategory(e));
  }
}

async function handleAdmin(req, res) {
  const user = authUser(req);
  if (!user || !user.admin) return jsonRes(res, 403, { error: 'Только для администратора' });
  if (req.method === 'GET' && req.url.startsWith('/alapi/admin/analytics')) {
    const result = analyticsStore.summary(ANALYTICS_FILE);
    result.registeredUsers = loadUsersReadOnly().users.length;
    result.playback = playbackTelemetry.summary(PLAYBACK_TELEMETRY_FILE);
    result.donateFunnel = donateFunnel.summary(DONATE_FUNNEL_FILE);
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
      ok: true,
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
    let all = loadReports();
    let report = all.items.find(x => x.id === Number(b && b.id));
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

    const targetUserId = reportedUserId(report);
    if (decision.remove && !targetUserId &&
        (report.type === 'profile' || reportAccountId(report.targetUserId) || reportAccountId(report.snapshot?.userId))) {
      return jsonRes(res, 400, { error: 'Нельзя применить действие без однозначного ID пользователя' });
    }
    const plannedBannedUntil = decision.banHours > 0
      ? (report.action?.plannedBannedUntil || Date.now() + decision.banHours * 3600 * 1000)
      : 0;
    if (decision.banHours > 0) {
      const target = targetUserId && loadUsersReadOnly()._byId.get(targetUserId);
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
      const ban = await banReportedUser(report, plannedBannedUntil);
      if (ban.error) return jsonRes(res, 400, { error: ban.error });
      bannedUntil = ban.bannedUntil;
    }
    if (decision.remove) removed = await removeReportedContent(report);

    all = loadReports();
    report = retention.pendingComplaint(all, report);
    if (!report) return jsonRes(res, 409, { error: 'Жалоба изменилась. Обновите список' });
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
    let targetSnap = null;
    const banRes = await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.nick && x.nick.toLowerCase() === nick.toLowerCase());
      if (!u) return { status: 404, body: { error: 'Пользователь не найден' } };
      if (u.admin) return { status: 400, body: { error: 'Нельзя банить админа' } };
      u.bannedUntil = hours > 0 ? Date.now() + hours * 3600 * 1000 : 0;
      saveUsers(db);
      clearLeaderboardCache();
      targetSnap = { ...u };
      if (hours > 0) addNotification(u.id, { type: 'system', from: 'AniPulse', text: 'Вы заблокированы на ' + hours + ' ч за нарушение правил' });
      appendAdminAudit(user.id, hours > 0 ? 'ban' : 'unban', String(u.id), { hours });
      return { status: 200, body: { bannedUntil: u.bannedUntil } };
    });
    if (targetSnap) syncUserTelegramTag(targetSnap);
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
      // Старый ник мог перейти к другому человеку. Клиенты используют его для
      // ссылки на профиль и загрузки аватара, поэтому берём оба значения по ID.
      const id = typeof userId === 'string' && /^[1-9]\d*$/.test(userId) ? Number(userId) : userId;
      const u = Number.isSafeInteger(id) && id > 0 ? usersRo._byId.get(id) : null;
      if (!u || isBanned(u)) {
        return {
          ...rest,
          userId,
          nick: u?.nick || 'Скрыто',
          avatar: 0,
          avatarRev: 0,
          level: 1,
          levelTitle: 'Новичок',
          badge: '🌱',
          supporter: { active: false, frame: 'none' },
        };
      }
      const rk = rankById.get(u.id);
      const uStats = effectiveUserStats(u);
      const lv = rk
        ? { level: rk.level, levelTitle: rk.levelTitle, badge: rk.badge }
        : getLevelInfo((uStats && uStats.watchedEpisodes) || 0);
      return {
        ...rest,
        userId,
        nick: u.nick,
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
    const authorStats = effectiveUserStats(user);
    const lv = rk
      ? { level: rk.level, levelTitle: rk.levelTitle, badge: rk.badge }
      : getLevelInfo((authorStats && authorStats.watchedEpisodes) || 0);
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
  const avRes = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return { status: 401, body: { error: 'Не авторизован' } };
    if (u.avatar === avatar && !u.customAvatar) {
      return { status: 200, body: { avatar } };
    }
    u.avatar = avatar;
    u.customAvatar = false; // выбор пресета отключает кастомную аватарку
    saveUsers(db);
    clearLeaderboardCache();
    return { status: 200, body: { avatar } };
  });
  return jsonRes(res, avRes.status, avRes.body);
}

// ===== Кастомные аватарки: загрузка своего изображения =====
const AVATARS_DIR = dataPath('avatars');
if (require.main === module && !fs.existsSync(AVATARS_DIR)) fs.mkdirSync(AVATARS_DIR, { mode: 0o700 });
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
      const participants = key.split(':').map(reportAccountId);
      if (participants.length !== 2 || participants.includes(0) || !participants.includes(reporterId)) continue;
      const found = list.find(m => m.id === Number(targetId));
      if (!found) continue;
      // Участие в диалоге не доказывает авторство. ID постороннего тоже не принимаем.
      if (found.userId != null && !participants.includes(reportAccountId(found.userId))) {
        return { ...found, userId: null };
      }
      return found;
    }
    return null;
  }
  if (type === 'profile') {
    const nick = sanitizeText(targetId, 24);
    const target = loadUsersReadOnly()._byNick.get(nick.toLowerCase());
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
    const byId = loadUsersReadOnly()._byId;
    return jsonRes(res, 200, ids.map(id => byId.get(id)?.nick).filter(Boolean));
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
    const targetUserId = reportAccountId(snapshot.userId);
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
  const avRes = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return null;
    fs.writeFileSync(`${avFile}.tmp`, buf, { mode: 0o600 });
    fs.renameSync(`${avFile}.tmp`, avFile);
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
  const bnRes = await withUsersLock(() => {
    const db = loadUsers();
    const u = db.users.find(x => x.id === user.id);
    if (!u) return null;
    fs.writeFileSync(`${bnFile}.tmp`, buf, { mode: 0o600 });
    fs.renameSync(`${bnFile}.tmp`, bnFile);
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
  if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
  if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
  const { token, viaCookie } = extractAuthToken(req);
  const b = await readBody(req, 8192);
  if ((viaCookie || b?.expectedUserId !== undefined) && b?.expectedUserId !== user.id) {
    return jsonRes(res, 409, { error: 'account_changed' });
  }
  // Импорт ждёт внешнего ответа. Отозванная за это время сессия не даёт
  // права на следующий запрос и запись в коллекцию.
  const stillSignedIn = () => verifyToken(token) === user.id;
  if (!stillSignedIn()) return jsonRes(res, 401, { error: 'auth' });
  if (!supporterPublicInfo(user).plusActive) {
    return jsonRes(res, 403, { error: 'Импорт списка с Shikimori доступен со статусом «Хранитель»' });
  }
  if (tooMany(userActionHits, 'imp-shiki:' + user.id, 3, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Подождите несколько минут перед повторным импортом' });
  }
  const rawNick = String(b && b.nickname || '').trim();
  if (!/^[A-Za-z0-9_.\- ]{2,40}$/.test(rawNick)) {
    return jsonRes(res, 400, { error: 'Укажите корректный ник на Shikimori (от 2 до 40 символов)' });
  }
  const includeHold = Boolean(b && b.includeHold);
  const parsedUrl = new URL(req.url, 'http://local');
  if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
  const beforeImport = loadUsersReadOnly()._byId.get(user.id);
  if (!beforeImport || isBanned(beforeImport)) return jsonRes(res, 401, { error: 'Не авторизован' });
  if (!requestedSyncSlot(beforeImport, parsedUrl, b)) return jsonRes(res, 409, { error: 'profile_not_found' });

  let shikiUser;
  try {
    await shikiTurn();
    if (!stillSignedIn()) return jsonRes(res, 401, { error: 'auth' });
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
    if (!stillSignedIn()) return jsonRes(res, 401, { error: 'auth' });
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
  // Перечитываем актуального пользователя ПОСЛЕ внешних await (без зомби-фолбэка `|| user`).
  if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
  if (!stillSignedIn()) return jsonRes(res, 401, { error: 'auth' });
  const liveUser = loadUsersReadOnly()._byId.get(user.id);
  if (!liveUser || isBanned(liveUser)) return jsonRes(res, 401, { error: 'Не авторизован' });
  const slot = requestedSyncSlot(liveUser, parsedUrl, b);
  if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
  const { profileId, slotKey } = slot;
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
  await flushSyncStoreAsync({ throwOnError: true });

  if (isMainProfile) {
    await withUsersLock(() => {
      const db = loadUsers();
      const u = db.users.find(x => x.id === liveUser.id);
      if (u) {
        const derivedStats = syncStatsForUser(liveUser.id, null);
        if (derivedStats) {
          u.stats = derivedStats;
          pendingStatsDirty.delete(liveUser.id);
          saveUsers(db);
        }
      }
    });
    clearLeaderboardCache();
  }
  return jsonRes(res, 200, {
    ok: true,
    profileId,
    ...(viaCookie || b.expectedUserId !== undefined ? { userId: user.id } : {}),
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
  const fullUser = loadUsersReadOnly()._byId.get(user.id);
  if (!fullUser) return jsonRes(res, 401, { error: 'Не авторизован' });

  if (req.method === 'GET') {
    if (tooMany(userActionHits, 'moments-get:' + user.id, 120, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const filterAnimeId = Number(parsedUrl.searchParams.get('animeId') || '0');
    const slot = requestedSyncSlot(fullUser, parsedUrl);
    if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
    const { profileId, slotKey } = slot;
    const all = loadJson(SYNC_FILE, { users: {} });
    if (removalPending(all.users?.[slotKey])) return jsonRes(res, 503, { error: 'sync_pending' });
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
    if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
    if (!supporterPublicInfo(fullUser).plusActive) {
      return jsonRes(res, 403, { error: 'Закладки любимых моментов доступны со статусом «Хранитель»' });
    }
    if (tooMany(userActionHits, 'moments:' + user.id, 30, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Не так быстро' });
    }
    const b = await readBody(req, 8192);
    if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
    const liveUser = loadUsersReadOnly()._byId.get(user.id);
    if (!liveUser) return jsonRes(res, 401, { error: 'Не авторизован' });
    const animeId = Math.trunc(Number(b && b.animeId));
    const episode = Math.trunc(Number(b && b.episode));
    const timeSec = Math.trunc(Number(b && b.timeSec));
    if (!Number.isSafeInteger(animeId) || animeId < 1 || !Number.isSafeInteger(episode) || episode < 1 || episode > 5000) {
      return jsonRes(res, 400, { error: 'Некорректный тайтл или серия' });
    }
    if (!Number.isSafeInteger(timeSec) || timeSec < 0 || timeSec > 86400) {
      return jsonRes(res, 400, { error: 'Некорректный таймкод' });
    }
    const slot = requestedSyncSlot(liveUser, parsedUrl, b);
    if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
    const { profileId, slotKey } = slot;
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
    await flushSyncStoreAsync({ throwOnError: true });
    return jsonRes(res, 200, { ok: true, profileId, moment });
  }

  if (req.method === 'DELETE') {
    if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
    if (tooMany(userActionHits, 'moments-del:' + user.id, 30, 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Не так быстро' });
    }
    const idParam = String(parsedUrl.searchParams.get('id') || '').trim();
    // ID момента может прийти в URL, а ID профиля в теле того же запроса.
    const raw = await readRawBody(req, 4096);
    if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
    if (raw == null) return jsonRes(res, 400, { error: 'Некорректный запрос' });
    let b;
    if (raw.trim()) {
      try { b = JSON.parse(raw); } catch { return jsonRes(res, 400, { error: 'Некорректный запрос' }); }
    }
    if (deletingUserIds.has(user.id)) return jsonRes(res, 409, { error: 'account_deleting' });
    const targetId = idParam || String(b && b.id || '').trim();
    if (!/^[a-f0-9]{6,24}$/.test(targetId)) {
      return jsonRes(res, 400, { error: 'Укажите ID момента' });
    }
    const liveUser = loadUsersReadOnly()._byId.get(user.id);
    if (!liveUser) return jsonRes(res, 401, { error: 'Не авторизован' });
    const slot = requestedSyncSlot(liveUser, parsedUrl, b);
    if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
    const { profileId, slotKey } = slot;
    const all = loadJson(SYNC_FILE, { users: {} });
    const entry = all.users && all.users[slotKey];
    if (entry && Array.isArray(entry.moments)) {
      const before = entry.moments.length;
      entry.moments = entry.moments.filter(m => m && m.id !== targetId);
      if (entry.moments.length !== before) {
        saveJson(SYNC_FILE, all);
        removalGenerations.set(entry, syncGeneration);
      }
    }
    if (removalPending(entry) && !await persistRemoval(entry)) {
      return jsonRes(res, 503, { error: 'sync_pending' });
    }
    return jsonRes(res, 200, { ok: true, profileId });
  }

  return jsonRes(res, 405, { error: 'method' });
}

const {
  handleTvLoginCode,
  handleTvLoginPoll,
  handleTvLoginApprove,
} = createTvAuthHandlers({
  authIpHits,
  userActionHits,
  tooMany,
  clientIp,
  readBody,
  jsonRes,
  authUser,
  isBanned,
  banMessage,
  loadUsersReadOnly,
  makeToken,
});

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
    u.botLinkRevision = crypto.randomBytes(16).toString('hex');
    if (oldTgId > 0) {
      appendTgRevocation({
        userId: u.id,
        telegramId: oldTgId,
        vkUserId: null,
        clearManualSubs: false,
      });
    }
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
  if (!isAuthorizedInternalTg(req)) {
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
          other.botLinkRevision = crypto.randomBytes(16).toString('hex');
        }
      }
      target.telegramId = telegramId;
      target.telegramUsername = telegramUsername;
      target.telegramLinkedAt = Date.now();
      target.botLinkRevision = crypto.randomBytes(16).toString('hex');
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

  if (subPath === 'sync-state' && (req.method === 'GET' || req.method === 'POST')) {
    // Бот перепроверяет получателя после ожидания, перед личной отправкой.
    // Номера передаются только в теле. Для сверки не нужна вся очередь.
    const single = req.method === 'POST';
    const target = single ? await readBody(req, 1024) : null;
    if (single && (!Number.isSafeInteger(target?.userId) || target.userId < 1 ||
        !Number.isSafeInteger(target.telegramId) || target.telegramId < 1)) {
      return jsonRes(res, 400, { error: 'bad_params' });
    }
    res.setHeader('Cache-Control', 'no-store');
    if (fs.existsSync(dataPath('bot-reconciliation-required.flag'))) {
      return jsonRes(res, 503, { error: 'bot_reconciliation_required' });
    }
    const nowMs = Date.now();
    const db = loadUsersReadOnly();
    const users = single ? [db._byId.get(target.userId)] : db.users || [];
    const syncDb = loadJsonReadOnly(SYNC_FILE, { users: {} });
    const linkedUsers = [];
    for (const u of users) {
      if (!u || !(Number(u.telegramId) > 0) || (single && Number(u.telegramId) !== target.telegramId)) continue;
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
        telegramId: Number(u.telegramId),
        linkRevision: u.botLinkRevision || null,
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

    if (single) return jsonRes(res, 200, { ok: true, linkedUsers });

    const donationsDb = loadJsonReadOnly(DONATIONS_FILE, { operations: {}, history: [] });
    const weekAgo = nowMs - 7 * DAY_MS;
    const byId = db._byId;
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

    const pendingRevocations = loadTgRevocations().slice(0, 1000);
    return jsonRes(res, 200, { ok: true, linkedUsers, weeklyNewMembers, pendingRevocations });
  }

  if (subPath === 'ack-revocations' && req.method === 'POST') {
    const b = await readBody(req, 65536);
    if (!b || !Array.isArray(b.ids)) {
      return jsonRes(res, 400, { error: 'bad_params' });
    }
    if (b.ids.length > 1000) return jsonRes(res, 413, { error: 'revocation_batch_too_large' });
    const idSet = new Set(b.ids.filter(v => typeof v === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(v)));
    const remaining = await withUsersLock(() => ackTgRevocations(idSet));
    return jsonRes(res, 200, { ok: true, remaining });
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
function isSpeculativeOAuthRequest(req) {
  if (req.headers['service-worker-navigation-preload']) return true;
  const purpose = String(req.headers['sec-purpose'] || req.headers['purpose'] || '').toLowerCase();
  return purpose.includes('prefetch') || purpose.includes('prerender');
}
function getOrCreateOAuthBindSecret(req) {
  const existing = parseCookies(req)[oauthBindCookieName(req)] || '';
  if (/^[A-Za-z0-9_-]{32,64}$/.test(existing)) return existing;
  return crypto.randomBytes(24).toString('base64url');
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
  // По HTTPS принимаем ТОЛЬКО __Host-oauth_bind (защита от подброса cookie с поддоменов/HTTP).
  const secret = cookies[oauthBindCookieName(req)] || '';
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
      u.linked = u.linked || {};
      u.linked[provider] = String(extId);
      if (provider === 'vk') u.botLinkRevision = crypto.randomBytes(16).toString('hex');
      saveUsers(db);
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
    if (isRegistrationPaused()) {
      clearOAuthBindCookie(req, res);
      if (web) {
        res.writeHead(302, {
          Location: 'https://anipulsetv.ru/auth/callback?error=registration_paused',
          'Cache-Control': 'no-store',
        });
        return res.end();
      }
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Регистрация временно приостановлена на время технических работ.');
    }
    if (!consentAccepted) {
      clearOAuthBindCookie(req, res);
      if (web) {
        res.writeHead(302, {
          Location: 'https://anipulsetv.ru/auth/callback?error=consent_required',
          'Cache-Control': 'no-store',
        });
        return res.end();
      }
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Для создания аккаунта вернитесь в AniPulse и примите условия и согласие на обработку данных.');
    }
    preparedHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  }
  const loginOutcome = await withUsersLock(() => {
    const db = loadUsers();
    let u = db.users.find(x => x.linked && x.linked[provider] === String(extId));
    if (!u) {
      if (isRegistrationPaused()) return { kind: 'registration_paused' };
      if (!consentAccepted || !preparedHash) return { kind: 'consent_required' };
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
      if (provider === 'vk') u.botLinkRevision = crypto.randomBytes(16).toString('hex');
      db.users.push(u); saveUsers(db);
    } else if (consentAccepted && (!u.termsAcceptedAt || !u.privacyConsentAt)) {
      const now = Date.now();
      if (!u.termsAcceptedAt) {
        u.termsAcceptedAt = now;
        u.termsVersion = '2026-07-22';
      }
      if (!u.privacyConsentAt) {
        u.privacyConsentAt = now;
        u.privacyConsentVersion = '2026-07-22';
      }
      saveUsers(db);
    }
    return { kind: 'ok', user: u };
  });
  if (loginOutcome.kind === 'registration_paused') {
    clearOAuthBindCookie(req, res);
    if (web) {
      res.writeHead(302, {
        Location: 'https://anipulsetv.ru/auth/callback?error=registration_paused',
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('Регистрация временно приостановлена на время технических работ.');
  }
  const user = loginOutcome.kind === 'ok' ? loginOutcome.user : null;
  if (!user) {
    clearOAuthBindCookie(req, res);
    if (web) {
      res.writeHead(302, {
        Location: 'https://anipulsetv.ru/auth/callback?error=consent_required',
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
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
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    if (isSpeculativeOAuthRequest(req)) {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      return res.end();
    }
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
      const bindSecret = getOrCreateOAuthBindSecret(req);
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
    if (!code || !saved) {
      clearOAuthBindCookie(req, res);
      console.error('yandex callback rejected:', JSON.stringify({
        reason: 'no_code_or_state',
        hasCode: !!code,
        hasState: !!nonce,
        knownState: !!saved,
        hasBindCookie: Boolean(parseCookies(req)[oauthBindCookieName(req)]),
        providerRejected: Boolean(q.get('error')),
      }));
      const human = q.get('error')
        ? 'Вход через Яндекс не завершён. Вернитесь в AniPulse и повторите попытку.'
        : (!saved && nonce)
          ? 'Ссылка уже использована или устарела (10 мин) — вернитесь на сайт и попробуйте ещё раз'
          : 'Яндекс не вернул код авторизации — попробуйте ещё раз';
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(human);
    }
    yandexStateStore.delete(nonce);
    if (!verifyOAuthBindCookie(req, saved.bindHash)) {
      clearOAuthBindCookie(req, res);
      console.error('yandex callback rejected:', JSON.stringify({
        reason: 'invalid_oauth_binding',
        hasBindCookie: Boolean(parseCookies(req)[oauthBindCookieName(req)]),
      }));
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Сессия авторизации не подтверждена. Вернитесь на сайт и попробуйте войти ещё раз.');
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
  } catch (e) { clearOAuthBindCookie(req, res); console.error('yandex oauth error:', diagnosticCategory(e)); res.writeHead(502); res.end('oauth error'); }
}
async function handleOAuthVk(req, res, isCallback) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  let stage = isCallback ? 'callback' : 'start';
  let webTarget = null;
  // В журнал попадают только собственные обозначения этапов и причин.
  // Адрес возврата берём из проверенного состояния, а не из ответа VK.
  function fail(status, reason, message) {
    console.error('vk oauth:', stage, reason);
    if (res.headersSent) return res.end();
    clearOAuthBindCookie(req, res);
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
    if (webTarget) {
      const error = reason === 'access_denied' && webTarget === '/auth/callback' ? 'access_denied' : 'oauth_failed';
      res.writeHead(302, { ...headers, Location: 'https://anipulsetv.ru' + webTarget + '?error=' + error });
      return res.end();
    }
    res.writeHead(status, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(message);
  }
  try {
    if (isSpeculativeOAuthRequest(req)) {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    const cfg = (oauthCfg().vk) || {};
    if (!cfg.client_id) return fail(503, 'unconfigured', 'Вход через VK временно недоступен.');
    const q = new URL('http://x' + req.url).searchParams;
    if (!isCallback) {
      if (tooMany(oauthIpHits, 'oauth-init:' + clientIp(req), 15, 60 * 1000)) {
        res.writeHead(429); return res.end('rate limit');
      }
      const rawState = q.get('state') || '';
      if (!isValidOAuthInitState(rawState)) {
        res.writeHead(400); return res.end('invalid state');
      }
      const bindSecret = getOrCreateOAuthBindSecret(req);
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
      res.writeHead(302, { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); return res.end();
    }
    if (tooMany(oauthIpHits, 'oauth-cb:' + clientIp(req), 20, 60 * 1000)) {
      res.writeHead(429); return res.end('rate limit');
    }
    const code = q.get('code'), state = q.get('state') || '', deviceId = q.get('device_id') || '';
    const saved = pkceStore.get(state);
    if (!saved) return fail(400, 'invalid_state', 'Ссылка уже использована или устарела. Начните вход заново.');
    if (!verifyOAuthBindCookie(req, saved.bindHash)) {
      return fail(400, 'binding', 'Начните и завершите вход через VK в одном браузере.');
    }
    pkceStore.delete(state);
    if (saved.link?.startsWith('web.link.')) webTarget = '/profile';
    else if (saved.link === 'web' || saved.link?.startsWith('web.')) webTarget = '/auth/callback';
    if (q.has('error') || !code) {
      const reason = q.get('error') === 'access_denied' ? 'access_denied' : 'missing_code';
      return fail(400, reason, 'Вход через VK не завершён. Вернитесь в AniPulse и повторите попытку.');
    }
    stage = 'exchange';
    const body = 'grant_type=authorization_code&code=' + encodeURIComponent(code) +
      '&code_verifier=' + saved.verifier + '&client_id=' + cfg.client_id +
      '&device_id=' + encodeURIComponent(deviceId) + '&state=' + encodeURIComponent(state) +
      '&redirect_uri=' + encodeURIComponent(OAUTH_REDIRECT_BASE + '/vk/callback');
    const tokenResp = JSON.parse((await fetchFollow('https://id.vk.ru/oauth2/auth', { method: 'POST', body })).body.toString());
    if (!tokenResp.access_token) return fail(502, deviceId ? 'rejected' : 'missing_device', 'VK не подтвердил вход. Повторите попытку.');
    stage = 'user_info';
    const infoResp = JSON.parse((await fetchFollow('https://id.vk.ru/oauth2/user_info', {
      method: 'POST',
      body: 'client_id=' + cfg.client_id + '&access_token=' + encodeURIComponent(tokenResp.access_token),
    })).body.toString());
    const u = infoResp.user || {};
    if (!u.user_id) return fail(502, 'missing_profile', 'Не удалось получить профиль VK.');
    const linkState = saved.link || ''; // из своего хранилища, не из эха VK
    stage = linkState.includes('link.') ? 'link' : 'login';
    await socialLogin('vk', u.user_id, [u.first_name, u.last_name].filter(Boolean).join(' '), req, res, linkState, saved.bindHash);
  } catch {
    return fail(502, 'failed', 'Не удалось завершить вход через VK. Попробуйте позже.');
  }
}

// ===== Публичные юридические страницы (legal-pages.js) =====
const LEGAL_FILE = dataPath('legal.json');
const {
  legalPage,
  handleLegalInfo,
  handlePrivacyPage,
  handleTermsPage,
  handleCommunityRulesPage,
  handleConsentPage,
  handleRecommendationsRulesPage,
  handleRightHoldersPage,
} = createLegalHandlers({ legalFile: LEGAL_FILE, loadJson, jsonRes });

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
    const u = loadUsersReadOnly()._byId.get(user.id);
    if (!u || isBanned(u)) return jsonRes(res, 403, { error: 'Аккаунт недоступен' });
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
    const fullUser = user ? loadUsersReadOnly()._byId.get(user.id) : null;
    if (fullUser && isBanned(fullUser)) return jsonRes(res, 403, { error: banMessage(fullUser) });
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
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (tooMany(userActionHits, 'room-sync:' + user.id, 180, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const b = await readBody(req, 4096);
    if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
    if (b && b.animeId !== undefined && b.animeId !== null) {
      const aid = Math.floor(Number(b.animeId));
      if (!Number.isFinite(aid) || aid <= 0 || BLOCKED_ANIME_IDS.has(aid)) {
        return jsonRes(res, 400, { error: 'Некорректный тайтл для комнаты' });
      }
    }
    const out = watchPartyHub.syncRoom(code, user.id, b || {});
    if (out.error) return jsonRes(res, out.status || 400, { error: out.error });
    return jsonRes(res, 200, out);
  }

  // POST /alapi/rooms/<CODE>/chat — сообщение в мини-чат комнаты (бесплатно для всех участников)
  if (action === 'chat' && req.method === 'POST') {
    const user = authUser(req);
    const fullUser = user ? loadUsersReadOnly()._byId.get(user.id) : null;
    if (fullUser && isBanned(fullUser)) return jsonRes(res, 403, { error: banMessage(fullUser) });
    if (!watchPartyHub.hasRoom(code)) {
      return jsonRes(res, 404, { error: 'not_found' });
    }
    const rateMap = fullUser ? userActionHits : proxyIpHits;
    const rateKey = fullUser ? `room-chat:u:${fullUser.id}` : `room-chat:ip:${ip}`;
    if (tooMany(rateMap, rateKey, 20, 60_000)) {
      return jsonRes(res, 429, { error: 'Не пишите так часто, подождите пару секунд' });
    }
    const b = await readBody(req, 4096);
    if (req._bodyTooLarge) return jsonRes(res, 413, { error: 'payload too large' });
    const rawText = sanitizeText(b && b.text, 280);
    if (!rawText) return jsonRes(res, 400, { error: 'empty_message' });
    if (hasViolence(rawText)) {
      return jsonRes(res, 400, { error: 'Сообщение нарушает правила и не отправлено' });
    }
    const cleanChatText = filterProfanity(rawText);
    const sup = fullUser ? supporterPublicInfo(fullUser) : null;
    const out = watchPartyHub.addChatMessage(code, {
      userId: fullUser ? fullUser.id : null,
      nick: fullUser ? fullUser.nick : String(b && b.nick || 'Гость'),
      plusActive: Boolean(sup && sup.plusActive),
      patronActive: Boolean(sup && sup.patronActive),
      text: cleanChatText,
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
      await flushSyncStoreAsync({ throwOnError: true });
    }
  }
  return jsonRes(res, result.status, result);
}

async function handleProfileAnalytics(req, res) {
  const user = authUser(req);
  if (!user) return jsonRes(res, 401, { error: 'auth' });
  if (req.method !== 'GET') return jsonRes(res, 405, { error: 'method' });
  if (tooMany(userActionHits, 'prof-an:' + user.id, 60, 60_000)) {
    return jsonRes(res, 429, { error: 'rate limit' });
  }
  const parsedUrl = new URL(req.url, 'http://local');
  const fullUser = loadUsersReadOnly()._byId.get(user.id);
  if (!fullUser) return jsonRes(res, 401, { error: 'auth' });
  const sup = supporterPublicInfo(fullUser);
  const slot = requestedSyncSlot(fullUser, parsedUrl);
  if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
  const { profileId, slotKey } = slot;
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
  if (!matchesCollectionOwner(req, user.id)) return jsonRes(res, 409, { error: 'account_changed' });
  if (tooMany(userActionHits, 'export:' + user.id, 15, 10 * 60 * 1000)) {
    return jsonRes(res, 429, { error: 'Слишком много экспортов, подождите пару минут' });
  }
  const parsedUrl = new URL(req.url, 'http://local');
  const fullUser = loadUsersReadOnly()._byId.get(user.id);
  if (!fullUser) return jsonRes(res, 401, { error: 'auth' });
  const slot = requestedSyncSlot(fullUser, parsedUrl);
  if (!slot) return jsonRes(res, 409, { error: 'profile_not_found' });
  const { profileId, slotKey } = slot;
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
    ...(req.headers['x-anipulse-owner'] !== undefined ? { userId: user.id } : {}),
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
    if (tooMany(proxyIpHits, 'lists-pub:' + clientIp(req), 120, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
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
    // Путь может включать приглашение в комнату, имя или идентификатор.
    console.error('handler error:', diagnosticCategory(e));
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
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-AniPulse-Client, X-AniPulse-Owner');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'X-Session-Cookie, Retry-After');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const reqPath = String(req.url || '').split('?', 1)[0];
  if (/^\/alapi\/(?:auth\/|profile(?:$|\/)|profiles(?:$|\/)|lists(?:$|\/)|votes(?:$|\/)|rooms(?:$|\/)|sync(?:$|\/)|stats\/|admin\/|reports(?:$|\/)|blocks(?:$|\/)|moments(?:$|\/)|notifications(?:$|\/))/.test(reqPath)) {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  }
  // Ответы, зависящие от зрителя или кода комнаты, нельзя отдавать следующему
  // пользователю из HTTP-кеша. Сводные рейтинги /ratings остаются общими.
  if (/^\/alapi\/(?:auth|profile|profiles|lists|votes|rooms|sync|moments|notifications|admin|blocks|reports|internal|user|comments|rating|import|bugreport|stats\/me)(?:$|\/)/.test(reqPath)) {
    res.setHeader('Cache-Control', 'no-store');
  }
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && extractAuthToken(req).viaCookie) {
    if (!isAllowedOrigin(origin)) {
      return jsonRes(res, 403, { error: 'csrf' });
    }
  }
  if (reqPath === '/.well-known/assetlinks.json') {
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
  if (req.url.startsWith('/alapi/kodik?')) {
    if (tooMany(proxyIpHits, 'kodik:' + clientIp(req), 40, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const query = new URLSearchParams(req.url.slice('/alapi/kodik?'.length));
    const links = query.getAll('link');
    const episodes = query.getAll('episode');
    if (links.length !== 1 || !links[0] || episodes.length > 1) {
      return jsonRes(res, 400, { error: 'invalid player parameters' });
    }
    return handleKodik(links[0], episodes[0], res, req);
  }
  if (req.url.startsWith('/alapi/anilibria-find')) {
    if (tooMany(proxyIpHits, 'al-find:' + clientIp(req), 60, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    return handleAnilibriaFind(req, res);
  }
  if (reqPath === '/alapi/internal/flush') return handleInternalFlush(req, res);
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
  if (req.url.startsWith('/alapi/donate/event')) return handleDonateEvent(req, res);
  if (req.url.startsWith('/alapi/donate/pay')) return handleDonatePay(req, res);
  if (req.url.startsWith('/alapi/donate/config')) return handleDonateConfig(req, res);
  if (req.url.startsWith('/alapi/bugreport')) return handleBugReport(req, res);
  if (req.url.startsWith('/alapi/analytics/heartbeat')) return handleAnalyticsHeartbeat(req, res);
  if (req.url.startsWith('/alapi/analytics/playback')) return handleAnalyticsPlayback(req, res);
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
  if (req.url.startsWith('/alapi/anilibria-updates')) {
    if (tooMany(proxyIpHits, 'al-upd:' + clientIp(req), 120, 60_000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    return handleAnilibriaUpdates(res);
  }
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
    const hitHeaders = safeProxyHeaders(hit.ctype, { cacheHit: true });
    if (hit.status !== 200) hitHeaders['Cache-Control'] = 'no-store';
    res.writeHead(hit.status, hitHeaders);
    return res.end(maybeEdgeRewrite(hit.body));
  }
  const proxyLimit = isDirectLoopback ? 1200 : 300;
  if (tooMany(proxyIpHits, `proxy:${clientIp(req)}`, proxyLimit, 60_000)) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '60' });
    return res.end(JSON.stringify({ error: 'too many proxy requests' }));
  }

  // Сходить к источнику и положить удачный ответ в кэш. Один запрос на адрес,
  // сколько бы клиентов его ни ждали. Результат: { ok, body, ctype, noStore }
  // или { ok: false, status, error, retryAfter, definitive }.
  const isImage = policy.kind === 'image';
  const load = () => {
    let pending = proxyInflight.get(target);
    if (pending) return pending;
    pending = (async () => {
      if (isImage) {
        if (activeImageUpstream >= MAX_IMAGE_INFLIGHT) {
          return { ok: false, status: 503, error: 'proxy is busy', retryAfter: '2' };
        }
      } else {
        if (activeUpstream >= MAX_PROXY_INFLIGHT) {
          return { ok: false, status: 503, error: 'proxy is busy', retryAfter: '2' };
        }
        if (alias === 'aniskip' && activeAniskipUpstream >= MAX_ANISKIP_INFLIGHT) {
          return { ok: false, status: 503, error: 'aniskip busy', retryAfter: '2' };
        }
        if (alias === 'shikimori' && !(await shikiTurn())) {
          const retryMs = typeof shikiTurn.retryAfterMs === 'function' ? shikiTurn.retryAfterMs() : 2000;
          return {
            ok: false,
            status: 429,
            error: 'upstream request failed',
            retryAfter: String(Math.max(1, Math.min(5, Math.ceil(retryMs / 1000)))),
          };
        }
        if (activeUpstream >= MAX_PROXY_INFLIGHT) {
          return { ok: false, status: 503, error: 'proxy is busy', retryAfter: '2' };
        }
      }
      if (isImage) activeImageUpstream++;
      else activeUpstream++;
      if (alias === 'aniskip') activeAniskipUpstream++;
      let r;
      try {
        r = await (policy.kind === 'json'
          ? fetchJsonUpstream(target, { maxBytes: policy.maxBytes })
          : fetchFollow(target, { maxBytes: policy.maxBytes }));
      } finally {
        if (isImage) activeImageUpstream--;
        else activeUpstream--;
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
        return { ok: false, status: 404, error: 'not found', definitive: true };
      }
      if (r.status === 404 || r.status === 410) {
        // Подтверждённое удаление/отсутствие ресурса немедленно сбрасывает устаревшую 200-копию
        // и связанные записи карточки, чтобы stale 200 никогда не маскировал 404/410.
        store.delete(target);
        evictAnimeDetailCacheEntries(store, alias, normalizedUrl.pathname);
        return {
          ok: false,
          status: r.status,
          error: r.status === 410 ? 'gone' : 'not found',
          definitive: true,
        };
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
            store.delete(target);
            evictAnimeDetailCacheEntries(store, alias, normalizedUrl.pathname);
            return { ok: false, status: 404, error: 'not found', definitive: true };
          }
          body = filtered.body;
        }
      }
      const now = Date.now();
      const exp = now + (policy.kind === 'image' ? IMG_TTL_MS : jsonTtl(alias, target));
      const staleTtl = policy.kind === 'image' ? STALE_TTL_MS : jsonStaleTtl(alias, target);
      store.set(target, {
        status: 200,
        body,
        ctype,
        exp,
        // Для карточек/жанров Shikimori держим SWR до 72ч, для изображений и прочего JSON — до 24ч.
        staleUntil: now + staleTtl,
      });
      return { ok: true, body, ctype };
    })();
    proxyInflight.set(target, pending);
    pending.then(() => proxyInflight.delete(target), () => proxyInflight.delete(target));
    return pending;
  };

  try {
    const resolved = await resolveProxyWithCache({
      alias,
      target,
      pathname: normalizedUrl.pathname,
      store,
      inflightMap: proxyInflight,
      load,
      onRefreshError: (e) => console.error('proxy refresh error:', alias, diagnosticCategory(e)),
    });
    res.writeHead(resolved.status, resolved.headers);
    return res.end(maybeEdgeRewrite(resolved.body));
  } catch (e) {
    console.error('proxy error:', alias, diagnosticCategory(e));
    res.writeHead(502);
    res.end('gateway error');
  }
}

function isShikimoriAnimeDetailPath(alias, pathname) {
  return alias === 'shikimori' && /^\/api\/animes\/\d+$/.test(String(pathname || ''));
}

function evictAnimeDetailCacheEntries(store, alias, pathname) {
  if (!store || typeof store.delete !== 'function' || alias !== 'shikimori') return;
  const m = String(pathname || '').match(/^\/api\/animes\/(\d+)$/);
  if (!m) return;
  const base = `${UPSTREAMS.shikimori}/api/animes/${m[1]}`;
  store.delete(base);
  store.delete(`${base}/related`);
  store.delete(`${base}/similar`);
  store.delete(`${base}/franchise`);
}

function swrRefreshBackoffMs() {
  const raw = process.env.ANIPULSE_SWR_BACKOFF_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return SWR_REFRESH_BACKOFF_MS;
}

/**
 * Единая машина состояний кэша и SWR шлюза для переходов 200->404, 404->200,
 * 200->410 и 200->503->200:
 * - просроченные карточки `/api/animes/<id>` синхронно ревалидируют источник
 *   (singleflight), сбрасывают stale 200 на подтверждённом 404/410 и возвращают
 *   stale 200 (`X-Cache: STALE`, `X-Anipulse-Stale: 1`, `Cache-Control: no-store`)
 *   только при временных ошибках (429/5xx/сеть) или в окне backoff;
 * - списки и изображения отдают stale сразу и обновляются в фоне через
 *   `triggerStaleRefresh(stale, load, ...)`, при этом 404/410 также сбрасывает кэш.
 */
async function resolveProxyWithCache({
  alias,
  target,
  pathname,
  store,
  inflightMap,
  load,
  now = () => Date.now(),
  backoffMs = swrRefreshBackoffMs(),
  onRefreshError = null,
}) {
  const hit = store.get(target, now());
  if (hit) {
    const headers = safeProxyHeaders(hit.ctype, { cacheHit: true });
    if (hit.status !== 200) headers['Cache-Control'] = 'no-store';
    return { status: hit.status, headers, body: hit.body };
  }

  const stale = store.getStale(target, now());
  if (stale && stale.status !== 200) {
    // Устаревшая отрицательная запись не должна мешать восстановлению ресурса.
    store.delete(target);
  }
  if (stale && stale.status === 200) {
    if (isShikimoriAnimeDetailPath(alias, pathname)) {
      if (now() < (stale.nextRefreshAt || 0)) {
        return {
          status: 200,
          headers: {
            ...safeProxyHeaders(stale.ctype),
            'X-Cache': 'STALE',
            'X-Anipulse-Stale': '1',
            'Cache-Control': 'no-store',
          },
          body: stale.body,
        };
      }
      try {
        const result = await load();
        if (result && result.ok) {
          const headers = result.noStore
            ? { 'Content-Type': result.ctype, 'Cache-Control': 'no-store', 'X-Cache': 'MISS' }
            : { ...safeProxyHeaders(result.ctype), 'X-Cache': 'MISS' };
          return { status: 200, headers, body: result.body };
        }
        if (result && result.definitive) {
          store.delete(target);
          evictAnimeDetailCacheEntries(store, alias, pathname);
          const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'MISS' };
          if (result.retryAfter) headers['Retry-After'] = result.retryAfter;
          return {
            status: result.status,
            headers,
            body: Buffer.from(JSON.stringify({ error: result.error })),
          };
        }
        stale.nextRefreshAt = now() + backoffMs;
      } catch (err) {
        stale.nextRefreshAt = now() + backoffMs;
        if (typeof onRefreshError === 'function') onRefreshError(err);
      }
      return {
        status: 200,
        headers: {
          ...safeProxyHeaders(stale.ctype),
          'X-Cache': 'STALE',
          'X-Anipulse-Stale': '1',
          'Cache-Control': 'no-store',
        },
        body: stale.body,
      };
    }

    if (!inflightMap.has(target) && now() >= (stale.nextRefreshAt || 0)) {
      triggerStaleRefresh(stale, load, {
        now,
        backoffMs,
        onError: onRefreshError,
      });
    }
    return {
      status: 200,
      headers: {
        ...safeProxyHeaders(stale.ctype),
        'X-Cache': 'STALE',
        'X-Anipulse-Stale': '1',
        'Cache-Control': 'no-store',
      },
      body: stale.body,
    };
  }

  const result = await load();
  if (!result || !result.ok) {
    const status = (result && result.status) || 502;
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'MISS' };
    if (result && result.retryAfter) headers['Retry-After'] = result.retryAfter;
    return {
      status,
      headers,
      body: Buffer.from(JSON.stringify({ error: (result && result.error) || 'upstream request failed' })),
    };
  }
  const headers = result.noStore
    ? { 'Content-Type': result.ctype, 'Cache-Control': 'no-store', 'X-Cache': 'MISS' }
    : { ...safeProxyHeaders(result.ctype), 'X-Cache': 'MISS' };
  return { status: 200, headers, body: result.body };
}

if (require.main === module) {
  // Страховка на случай промисов вне запросов (таймеры, почта): лог вместо падения процесса.
  process.on('unhandledRejection', (e) => console.error('unhandledRejection:', diagnosticCategory(e)));
  syncJournal.recover(() => loadUsersReadOnly()._byId);
  const LISTEN_PORT = Number(process.env.ANIPULSE_PORT || 8090);
  server.listen(LISTEN_PORT, '127.0.0.1', () => {
    const addr = server.address();
    const actualPort = (addr && typeof addr === 'object' && addr.port) || LISTEN_PORT;
    writeGatewayFlushToken(actualPort);
    console.log(`AniPulse gateway on 127.0.0.1:${actualPort}`);
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
}

module.exports = {
  buildDonatePayRecipientHtml,
  evictAnimeDetailCacheEntries,
  isRegistrationPaused,
  isShikimoriAnimeDetailPath,
  resolveProxyWithCache,
  socialLogin,
};
