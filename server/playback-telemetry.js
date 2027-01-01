'use strict';

/**
 * Агрегатор телеметрии воспроизведения (VID-01).
 *
 * Инварианты:
 * - Принимает строго белый список грубых полей без URL потоков и персональных данных.
 * - Связывает события одной попытки по короткоживущему attemptId (attempt_start,
 *   first_frame, stall_12s, retry, quality_downgrade, recovered, completed, exit).
 * - Ограничен по памяти (ring/cap на активные попытки, выборки TTFF и суточные бакеты).
 * - Атомарно сохраняется на диск (temp + rename, 0600) по пути из ANIPULSE_DATA_DIR.
 */

const fs = require('fs');
const path = require('path');

const DAY_MS = 86400_000;
const DAY_RETENTION_DAYS = 35;
const ATTEMPT_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_ACTIVE_ATTEMPTS = 4_000;
const MAX_TTFF_SAMPLES_PER_DAY = 2_000;
const MAX_BUCKET_TTFF_SAMPLES = 256;
const FLUSH_DELAY_MS = 60_000;
const MAX_DEFER_MS = 180_000;
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;

const ALLOWED_ACTIONS = new Set([
  'attempt_start',
  'first_frame',
  'stall_12s',
  'retry',
  'quality_downgrade',
  'recovered',
  'completed',
  'exit',
]);

const ALLOWED_OUTCOMES = new Set([
  'playing',
  'completed',
  'exited_before_first_frame',
  'exited_after_stall',
  'unrecovered_stall',
  'error',
]);

const ALLOWED_SOURCES = new Set(['anilibria', 'kodik', 'unknown']);
const ALLOWED_QUALITIES = new Set(['360', '480', '720', '1080', 'auto', 'unknown']);
const ALLOWED_PLAYER_TYPES = new Set(['hls', 'native', 'iframe']);
const ALLOWED_DEVICE_TYPES = new Set(['web_mobile', 'web_desktop', 'phone', 'tablet', 'tv']);
const ERROR_REASONS = new Set([
  'dubs_unavailable', 'episode_missing', 'rate_limited', 'stream_timeout', 'stream_unavailable',
  'source_unreachable', 'media_failed', 'player_failed', 'unknown',
]);
const EARLY_REASONS = new Set([
  'pagehide', 'player_unmount', 'dub_change', 'episode_change', 'autoplay_blocked', 'unknown',
]);
const WAIT_BANDS = new Set(['lt1', '1to3', '3to12', 'ge12']);
const EXIT_DETAIL_KEYS = new Set();
for (const reason of ERROR_REASONS) {
  EXIT_DETAIL_KEYS.add('error:' + reason + ':before_frame');
  EXIT_DETAIL_KEYS.add('error:' + reason + ':after_frame');
}
for (const reason of EARLY_REASONS) {
  for (const band of WAIT_BANDS) EXIT_DETAIL_KEYS.add('early:' + reason + ':' + band);
}

const ATTEMPT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_VALUE_PATTERNS = [
  /https?:\/\//i,
  /^\/\//,
  /\.(?:m3u8|mp4|mpd|ts|webm)(?:$|[/?#&])/i,
  /[?&][^=\s]+=[^&\s]*/,
  /[^\s@]+@[^\s@]+\.[^\s@]+/,
  /\b(?:bearer|cookie|set-cookie|authorization)\b/i,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
];
const FORBIDDEN_ID_TOKENS_RE = /(?:https?|m3u8|mp4|cookie|bearer|token|email)/i;

const MIN_TS_MS = 1_577_836_800_000;
const MAX_TS_MS = 4_102_444_800_000;
const MAX_TTFF_MS = 300_000;
const MAX_ANIME_ID = 10_000_000;
const MAX_EPISODE = 10_000;
const MAX_STALL_COUNT = 1_000;
const MAX_RECENT_ACTIONS = 16;

const storeCache = new Map();

function saveDelayMs() {
  const raw = process.env.ANIPULSE_PLAYBACK_WRITE_DELAY_MS ?? process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return FLUSH_DELAY_MS;
}

function dayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function emptyOutcomes() {
  return {
    playing: 0,
    completed: 0,
    exited_before_first_frame: 0,
    exited_after_stall: 0,
    unrecovered_stall: 0,
    error: 0,
  };
}

function emptyBucket() {
  return {
    attempts: 0,
    firstFrames: 0,
    stalls: 0,
    recovered: 0,
    retries: 0,
    qualityDowngrades: 0,
    ttff: [],
    ttffSeen: 0,
    outcomes: emptyOutcomes(),
  };
}

function emptyDay() {
  return {
    attempts: 0,
    firstFrames: 0,
    stalls: 0,
    preFirstFrameStalls: 0,
    midPlaybackStalls: 0,
    stalledAttempts: 0,
    recovered: 0,
    retries: 0,
    qualityDowngrades: 0,
    ttff: [],
    ttffSeen: 0,
    outcomes: emptyOutcomes(),
    exitDetails: {},
    bySource: {},
    byQuality: {},
    byDevice: {},
    byPlayerType: {},
  };
}

function emptyStore() {
  return {
    version: 1,
    days: {},
    attempts: {},
  };
}

function ensureDay(store, key) {
  if (!Object.prototype.hasOwnProperty.call(store.days, key) || !store.days[key]) {
    store.days[key] = emptyDay();
  }
  return store.days[key];
}

function ensureBucket(map, key) {
  if (!Object.prototype.hasOwnProperty.call(map, key) || !map[key]) {
    map[key] = emptyBucket();
  }
  return map[key];
}

function isSafeIntInRange(value, min, max) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function containsForbiddenPattern(value) {
  if (!value) return false;
  return FORBIDDEN_VALUE_PATTERNS.some((re) => re.test(value));
}

/**
 * Строгая валидация и очистка события телеметрии по белому списку.
 * Любые поля вне белого списка (URL потока, email, username, token, cookie, userId и т.д.)
 * отбрасываются; при URL/PII внутри разрешённых полей событие отклоняется (null).
 */
function sanitizeEvent(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  if (typeof raw.attemptId !== 'string') return null;
  const attemptId = raw.attemptId.trim();
  if (
    !ATTEMPT_ID_RE.test(attemptId) ||
    FORBIDDEN_PROTO_KEYS.has(attemptId) ||
    containsForbiddenPattern(attemptId) ||
    FORBIDDEN_ID_TOKENS_RE.test(attemptId)
  ) {
    return null;
  }

  const animeId = typeof raw.animeId === 'number' ? raw.animeId : Number.NaN;
  const episode = typeof raw.episode === 'number' ? raw.episode : Number.NaN;
  if (!isSafeIntInRange(animeId, 1, MAX_ANIME_ID) || !isSafeIntInRange(episode, 1, MAX_EPISODE)) {
    return null;
  }

  if (typeof raw.action !== 'string' || !ALLOWED_ACTIONS.has(raw.action)) return null;
  const action = raw.action;

  for (const field of ['source', 'quality', 'playerType', 'deviceType', 'outcome']) {
    const val = raw[field];
    if (typeof val === 'string' && containsForbiddenPattern(val)) return null;
  }

  const rawSource = raw.source === undefined ? 'unknown' : String(raw.source).trim().toLowerCase();
  if (!ALLOWED_SOURCES.has(rawSource)) return null;

  let quality = 'unknown';
  if (raw.quality !== undefined && raw.quality !== null && raw.quality !== '') {
    if (typeof raw.quality !== 'string' && typeof raw.quality !== 'number') return null;
    const rawStr = String(raw.quality).trim().toLowerCase();
    if (containsForbiddenPattern(rawStr)) return null;
    const stripped = rawStr.endsWith('p') ? rawStr.slice(0, -1) : rawStr;
    if (!ALLOWED_QUALITIES.has(stripped)) return null;
    quality = stripped;
  }

  const rawPlayerType = raw.playerType === undefined ? 'hls' : String(raw.playerType).trim().toLowerCase();
  if (!ALLOWED_PLAYER_TYPES.has(rawPlayerType)) return null;

  const rawDeviceType = raw.deviceType === undefined ? 'web_desktop' : String(raw.deviceType).trim().toLowerCase();
  if (!ALLOWED_DEVICE_TYPES.has(rawDeviceType)) return null;

  const stallCount = raw.stallCount === undefined ? 0 : raw.stallCount;
  const recoveredCount = raw.recoveredCount === undefined ? 0 : raw.recoveredCount;
  if (!isSafeIntInRange(stallCount, 0, MAX_STALL_COUNT) || !isSafeIntInRange(recoveredCount, 0, MAX_STALL_COUNT)) {
    return null;
  }
  const safeRecoveredCount = Math.min(recoveredCount, stallCount);

  let stallSeq = null;
  if (raw.stallSeq !== undefined && raw.stallSeq !== null) {
    if (!isSafeIntInRange(raw.stallSeq, 1, MAX_STALL_COUNT)) return null;
    stallSeq = raw.stallSeq;
  }

  let ttffMs = null;
  if (raw.ttffMs !== undefined && raw.ttffMs !== null) {
    if (typeof raw.ttffMs !== 'number' || !Number.isFinite(raw.ttffMs) || raw.ttffMs < 0) return null;
    ttffMs = Math.min(MAX_TTFF_MS, Math.round(raw.ttffMs));
  }

  let outcome = null;
  if (raw.outcome !== undefined && raw.outcome !== null) {
    if (typeof raw.outcome !== 'string' || !ALLOWED_OUTCOMES.has(raw.outcome)) return null;
    outcome = raw.outcome;
  }

  const { exitReason, waitBand } = raw;
  if (exitReason !== undefined || waitBand !== undefined) {
    if (action !== 'exit') return null;
    if (outcome === 'error') {
      if (!ERROR_REASONS.has(exitReason) || waitBand !== undefined) return null;
    } else if (outcome === 'exited_before_first_frame') {
      if (ttffMs !== null) return null;
      if (exitReason !== undefined && !EARLY_REASONS.has(exitReason)) return null;
      if (waitBand !== undefined && !WAIT_BANDS.has(waitBand)) return null;
    } else return null;
  }

  let ts = now;
  if (raw.ts !== undefined && raw.ts !== null) {
    if (typeof raw.ts !== 'number' || !Number.isFinite(raw.ts)) return null;
    const parsedTs = Math.round(raw.ts);
    if (parsedTs < MIN_TS_MS || parsedTs > MAX_TS_MS) return null;
    // Не принимаем время из далёкого будущего/прошлого для суточной корзины — берём now, если расхождение > 24 ч.
    ts = Math.abs(parsedTs - now) <= DAY_MS ? parsedTs : now;
  }

  return {
    attemptId,
    animeId,
    episode,
    source: rawSource,
    quality,
    playerType: rawPlayerType,
    deviceType: rawDeviceType,
    action,
    ttffMs,
    stallSeq,
    stallCount,
    recoveredCount: safeRecoveredCount,
    outcome,
    ...(exitReason !== undefined && { exitReason }),
    ...(waitBand !== undefined && { waitBand }),
    ts,
  };
}

function pushBoundedSample(target, seenCount, value, cap) {
  const nextSeen = seenCount + 1;
  if (target.length < cap) {
    target.push(value);
  } else {
    // Детерминированный кольцевой буфер поверх фиксированной ёмкости.
    target[(nextSeen - 1) % cap] = value;
  }
  return nextSeen;
}

function percentile(sortedAsc, p) {
  if (!Array.isArray(sortedAsc) || sortedAsc.length === 0) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[idx];
}

function load(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const record = section => section !== null && typeof section === 'object' && !Array.isArray(section);
    if (!record(value) || !record(value.days) ||
        (value.attempts !== undefined && !record(value.attempts))) throw new Error('invalid_statistics');
    if (value.attempts === undefined) value.attempts = {};
    return value;
  } catch (error) {
    if (error && error.code === 'ENOENT') return emptyStore();
    throw error;
  }
}

function saveSync(file, value) {
  const temporary = `${file}.sync.tmp.${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function cacheKey(file) {
  return path.resolve(String(file));
}

function readDiskEntry(resolved) {
  const store = load(resolved);
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(resolved).mtimeMs; } catch (_) {}
  return {
    store,
    dirty: false,
    dirtySince: 0,
    generation: 0,
    persistedGeneration: 0,
    timer: null,
    inFlight: null,
    mtimeMs,
    lastPruneAt: 0,
  };
}

function getEntry(file) {
  const key = cacheKey(file);
  let entry = storeCache.get(key);
  if (!entry) {
    entry = readDiskEntry(key);
    storeCache.set(key, entry);
    return entry;
  }
  if (!entry.dirty && entry.persistedGeneration >= entry.generation && !entry.inFlight) {
    try {
      const stat = fs.statSync(key);
      if (stat.mtimeMs !== entry.mtimeMs) {
        entry = readDiskEntry(key);
        storeCache.set(key, entry);
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        entry = {
          store: emptyStore(),
          dirty: false,
          dirtySince: 0,
          generation: 0,
          persistedGeneration: 0,
          timer: null,
          inFlight: null,
          mtimeMs: 0,
          lastPruneAt: 0,
        };
        storeCache.set(key, entry);
      } else {
        // Не перезаписываем повреждённый или недоступный файл старой копией из памяти.
        throw error;
      }
    }
  }
  return entry;
}

function prune(store, now = Date.now(), maxAttempts = MAX_ACTIVE_ATTEMPTS, apply = true) {
  const counts = { days: 0, attempts: 0, undated: 0 };
  // 35 календарных дат UTC, включая текущую.
  const cutoffDay = dayKey(now - (DAY_RETENTION_DAYS - 1) * DAY_MS);
  for (const key of Object.keys(store.days)) {
    const stamp = Date.parse(key);
    if (!Number.isFinite(stamp) || dayKey(stamp) !== key) {
      counts.undated++;
      continue;
    }
    if (key < cutoffDay) {
      counts.days++;
      if (apply) delete store.days[key];
    }
  }
  const attemptCutoff = now - ATTEMPT_TTL_MS;
  // Записи с неизвестной датой оставляем на сверку за пределами лимита исправных.
  const dated = [];
  for (const [id, attempt] of Object.entries(store.attempts)) {
    const lastSeen = attempt?.lastSeen;
    // Не принимать секунды за миллисекунды и не удалять свежую запись как устаревшую.
    if (!Number.isSafeInteger(lastSeen) || lastSeen < Date.UTC(2000, 0, 1) || lastSeen >= Date.UTC(2100, 0, 1)) {
      counts.undated++;
      continue;
    }
    if (lastSeen < attemptCutoff) {
      counts.attempts++;
      if (apply) delete store.attempts[id];
    } else {
      dated.push([id, attempt.lastSeen]);
    }
  }
  if (dated.length > maxAttempts) {
    const excess = dated.length - maxAttempts;
    counts.attempts += excess;
    if (apply) {
      dated.sort((a, b) => a[1] - b[1]);
      for (let i = 0; i < excess; i++) delete store.attempts[dated[i][0]];
    }
  }
  return counts;
}

function maintainRetention(file, now, apply = false) {
  if (!storeCache.has(cacheKey(file)) && !fs.existsSync(file)) return null;
  const entry = getEntry(file);
  const counts = prune(entry.store, now, MAX_ACTIVE_ATTEMPTS, apply);
  if (apply && (counts.days || counts.attempts)) {
    entry.lastPruneAt = now;
    entry.dirty = true;
    entry.generation++;
  }
  // После сбоя записи следующая попытка нужна и при нулевых счётчиках.
  // Не конкурируем с текущей записью. Её цикл уже проверяет generation.
  if (apply && entry.dirty && !entry.inFlight) flush(file, now);
  return counts;
}

function flush(file, now = Date.now()) {
  const key = cacheKey(file);
  const entry = storeCache.get(key);
  if (!entry) return false;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (!entry.dirty && entry.persistedGeneration >= entry.generation) return false;
  if (!fs.existsSync(path.dirname(key))) {
    storeCache.delete(key);
    return false;
  }
  if (!entry.lastPruneAt || now - entry.lastPruneAt >= PRUNE_INTERVAL_MS) {
    prune(entry.store, now);
    entry.lastPruneAt = now;
  }
  const targetGen = entry.generation;
  saveSync(key, entry.store);
  try { entry.mtimeMs = fs.statSync(key).mtimeMs; } catch (_) {}
  entry.persistedGeneration = Math.max(entry.persistedGeneration, targetGen);
  if (entry.persistedGeneration >= entry.generation) {
    entry.dirty = false;
    entry.dirtySince = 0;
  }
  return true;
}

function flushAsync(file) {
  const key = cacheKey(file);
  const entry = storeCache.get(key);
  if (!entry) return Promise.resolve(false);
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (saveDelayMs() === 0) return Promise.resolve(flush(key));
  if (!entry.dirty && entry.persistedGeneration >= entry.generation) return Promise.resolve(false);
  if (entry.inFlight) return entry.inFlight;

  let done = false;
  let run;
  run = (async () => {
    let wrote = false;
    try {
      while (entry.persistedGeneration < entry.generation) {
        if (!fs.existsSync(path.dirname(key))) {
          done = true;
          if (entry.inFlight === run) entry.inFlight = null;
          storeCache.delete(key);
          return wrote;
        }
        const now = Date.now();
        if (!entry.lastPruneAt || now - entry.lastPruneAt >= PRUNE_INTERVAL_MS) {
          prune(entry.store, now);
          entry.lastPruneAt = now;
        }
        const targetGen = entry.generation;
        const temporary = `${key}.tmp.${process.pid}`;
        await fs.promises.writeFile(temporary, JSON.stringify(entry.store), { mode: 0o600 });
        if (entry.persistedGeneration >= targetGen) {
          try { await fs.promises.unlink(temporary); } catch (_) {}
          continue;
        }
        await fs.promises.rename(temporary, key);
        entry.persistedGeneration = Math.max(entry.persistedGeneration, targetGen);
        try {
          const stat = await fs.promises.stat(key);
          entry.mtimeMs = stat.mtimeMs;
        } catch (_) {}
        wrote = true;
      }
      if (entry.persistedGeneration >= entry.generation) {
        entry.dirty = false;
        entry.dirtySince = 0;
        done = true;
        if (entry.inFlight === run) entry.inFlight = null;
      }
      return wrote;
    } catch (err) {
      done = true;
      if (entry.inFlight === run) entry.inFlight = null;
      if (err && err.code === 'ENOENT' && !fs.existsSync(path.dirname(key))) {
        storeCache.delete(key);
        return false;
      }
      entry.dirty = true;
      if (!entry.dirtySince) entry.dirtySince = Date.now();
      console.error('playback telemetry async flush failed:', err && (err.code || err.message));
      const delay = saveDelayMs();
      if (delay > 0 && !entry.timer && storeCache.get(key) === entry) {
        entry.timer = setTimeout(() => {
          entry.timer = null;
          void flushAsync(key);
        }, delay);
        if (typeof entry.timer.unref === 'function') entry.timer.unref();
      }
      return false;
    }
  })();

  if (!done) entry.inFlight = run;
  return run;
}

function flushAll() {
  for (const key of Array.from(storeCache.keys())) {
    try { flush(key); } catch (_) {}
  }
}

process.once('beforeExit', flushAll);

function scheduleFlush(file, entry) {
  const key = cacheKey(file);
  const delay = saveDelayMs();
  if (!entry.dirty) entry.dirtySince = Date.now();
  entry.dirty = true;
  entry.generation += 1;
  if (delay === 0) {
    flush(key);
    return;
  }
  if (Date.now() - entry.dirtySince >= MAX_DEFER_MS) {
    void flushAsync(key);
    return;
  }
  if (!entry.timer) {
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void flushAsync(key);
    }, delay);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
  }
}

function attemptBuckets(day, attempt) {
  return [
    ensureBucket(day.bySource, attempt.source),
    ensureBucket(day.byQuality, attempt.quality),
    ensureBucket(day.byDevice, attempt.deviceType),
    ensureBucket(day.byPlayerType, attempt.playerType),
  ];
}

function isBucketEmpty(bucket) {
  if (!bucket) return true;
  if (
    bucket.attempts > 0 ||
    bucket.firstFrames > 0 ||
    bucket.stalls > 0 ||
    bucket.recovered > 0 ||
    bucket.retries > 0 ||
    bucket.qualityDowngrades > 0 ||
    (Array.isArray(bucket.ttff) && bucket.ttff.length > 0)
  ) {
    return false;
  }
  if (bucket.outcomes) {
    for (const key of ALLOWED_OUTCOMES) {
      if ((bucket.outcomes[key] || 0) > 0) return false;
    }
  }
  return true;
}

function migrateAttemptBucket(dayMap, prevKey, nextKey, attempt) {
  if (!prevKey || !nextKey || prevKey === nextKey) return false;
  // После первого кадра (когда уже записан TTFF-сэмпл) срез попытки фиксируется.
  if (attempt.firstFrame) return false;

  const oldBucket = dayMap[prevKey];
  if (oldBucket) {
    oldBucket.attempts = Math.max(0, oldBucket.attempts - 1);
    oldBucket.stalls = Math.max(0, oldBucket.stalls - (Number(attempt.stalls) || 0));
    oldBucket.recovered = Math.max(0, oldBucket.recovered - (Number(attempt.recovered) || 0));
    oldBucket.retries = Math.max(0, oldBucket.retries - (Number(attempt.retries) || 0));
    oldBucket.qualityDowngrades = Math.max(0, oldBucket.qualityDowngrades - (Number(attempt.qualityDowngrades) || 0));
    if (attempt.outcome && Object.prototype.hasOwnProperty.call(oldBucket.outcomes, attempt.outcome)) {
      oldBucket.outcomes[attempt.outcome] = Math.max(0, (oldBucket.outcomes[attempt.outcome] || 0) - 1);
    }
    if (isBucketEmpty(oldBucket)) {
      delete dayMap[prevKey];
    }
  }

  const nextBucket = ensureBucket(dayMap, nextKey);
  nextBucket.attempts += 1;
  nextBucket.stalls += Number(attempt.stalls) || 0;
  nextBucket.recovered += Number(attempt.recovered) || 0;
  nextBucket.retries += Number(attempt.retries) || 0;
  nextBucket.qualityDowngrades += Number(attempt.qualityDowngrades) || 0;
  if (attempt.outcome && Object.prototype.hasOwnProperty.call(nextBucket.outcomes, attempt.outcome)) {
    nextBucket.outcomes[attempt.outcome] = (nextBucket.outcomes[attempt.outcome] || 0) + 1;
  }
  return true;
}

function normalizeAttemptState(attempt) {
  if (!Array.isArray(attempt.seenStallSeqs)) {
    attempt.seenStallSeqs = [];
    const existingStalls = Math.min(MAX_STALL_COUNT, Math.max(0, Number(attempt.stalls) || 0));
    for (let i = 1; i <= existingStalls; i++) attempt.seenStallSeqs.push(i);
  }
  if (!Array.isArray(attempt.recoveredStallSeqs)) {
    attempt.recoveredStallSeqs = [];
    const existingRecovered = Math.min(MAX_STALL_COUNT, Math.max(0, Number(attempt.recovered) || 0));
    for (let i = 1; i <= existingRecovered; i++) attempt.recoveredStallSeqs.push(i);
  }
  if (typeof attempt.maxReportedStalls !== 'number' || !Number.isFinite(attempt.maxReportedStalls)) {
    attempt.maxReportedStalls = Math.max(0, Number(attempt.stalls) || 0);
  }
  if (typeof attempt.maxReportedRecovered !== 'number' || !Number.isFinite(attempt.maxReportedRecovered)) {
    attempt.maxReportedRecovered = Math.max(0, Number(attempt.recovered) || 0);
  }
  if (typeof attempt.playerTypeTs !== 'number' || !Number.isFinite(attempt.playerTypeTs)) {
    attempt.playerTypeTs = Number(attempt.firstSeen) || 0;
  }
}

function addUniqueSeq(list, seq) {
  if (!isSafeIntInRange(seq, 1, MAX_STALL_COUNT)) return false;
  if (list.includes(seq)) return false;
  if (list.length >= MAX_STALL_COUNT) return false;
  list.push(seq);
  return true;
}

function resolveEventStallSeq(event, attempt) {
  if (event.stallSeq !== null) return event.stallSeq;
  if (event.action === 'stall_12s') {
    if (event.stallCount > 0) return event.stallCount;
    return Math.min(MAX_STALL_COUNT, attempt.stalls + 1);
  }
  if (event.action === 'recovered') {
    if (event.stallCount > 0) return event.stallCount;
    if (attempt.stalls > 0) return attempt.stalls;
    return null;
  }
  return null;
}

function setAttemptOutcome(day, attempt, nextOutcome) {
  if (!nextOutcome || !ALLOWED_OUTCOMES.has(nextOutcome)) return;
  if (attempt.outcome === nextOutcome) return;
  if (attempt.outcome === 'completed') return;

  const buckets = attemptBuckets(day, attempt);
  if (attempt.outcome && Object.prototype.hasOwnProperty.call(day.outcomes, attempt.outcome)) {
    day.outcomes[attempt.outcome] = Math.max(0, (day.outcomes[attempt.outcome] || 0) - 1);
    for (const b of buckets) {
      b.outcomes[attempt.outcome] = Math.max(0, (b.outcomes[attempt.outcome] || 0) - 1);
    }
  }

  attempt.outcome = nextOutcome;
  day.outcomes[nextOutcome] = (day.outcomes[nextOutcome] || 0) + 1;
  for (const b of buckets) {
    b.outcomes[nextOutcome] = (b.outcomes[nextOutcome] || 0) + 1;
  }
}

function recordStallIncrement(day, attempt, count, preFirstFrame) {
  if (count <= 0) return;
  const buckets = attemptBuckets(day, attempt);
  const wasZero = attempt.stalls === 0;
  attempt.stalls += count;
  day.stalls += count;
  if (preFirstFrame) {
    day.preFirstFrameStalls += count;
    if (Number.isInteger(attempt.preFirstFrameStalls)) attempt.preFirstFrameStalls += count;
  } else day.midPlaybackStalls += count;
  if (wasZero) day.stalledAttempts += 1;
  for (const b of buckets) b.stalls += count;
}

function recordRecoveredIncrement(day, attempt, count) {
  if (count <= 0) return;
  const buckets = attemptBuckets(day, attempt);
  attempt.recovered += count;
  day.recovered += count;
  for (const b of buckets) b.recovered += count;
}

function syncAttemptStalls(day, attempt, event) {
  normalizeAttemptState(attempt);
  if (event.stallCount > attempt.maxReportedStalls) {
    attempt.maxReportedStalls = event.stallCount;
  }
  if (event.recoveredCount > attempt.maxReportedRecovered) {
    attempt.maxReportedRecovered = event.recoveredCount;
  }

  const seq = resolveEventStallSeq(event, attempt);
  if (event.action === 'stall_12s' && seq !== null) {
    addUniqueSeq(attempt.seenStallSeqs, seq);
  } else if (event.action === 'recovered' && seq !== null) {
    addUniqueSeq(attempt.seenStallSeqs, seq);
    addUniqueSeq(attempt.recoveredStallSeqs, seq);
  }

  const targetStalls = Math.max(
    attempt.stalls,
    attempt.seenStallSeqs.length,
    attempt.maxReportedStalls,
  );
  if (targetStalls > attempt.stalls) {
    const preFirstFrame = (!attempt.firstFrame && event.ttffMs === null) || event.action === 'first_frame';
    recordStallIncrement(day, attempt, targetStalls - attempt.stalls, preFirstFrame);
  }

  // exit и recovered могут прийти раньше first_frame. У них уже есть TTFF,
  // но часть накопленных задержек случилась ещё до первого кадра. Только
  // first_frame даёт точную границу. Не переносим задержки старых попыток
  // без сохранённого разбиения: суточные итоги включают и других зрителей.
  if (event.action === 'first_frame' && !attempt.firstFrame && Number.isInteger(attempt.preFirstFrameStalls)) {
    const startup = Math.max(0, event.stallCount - attempt.preFirstFrameStalls);
    const moved = Math.min(startup, attempt.stalls - attempt.preFirstFrameStalls, day.midPlaybackStalls);
    if (moved > 0) {
      attempt.preFirstFrameStalls += moved;
      day.preFirstFrameStalls += moved;
      day.midPlaybackStalls -= moved;
    }
  }

  const targetRecovered = Math.min(
    attempt.stalls,
    Math.max(
      attempt.recovered,
      attempt.recoveredStallSeqs.length,
      attempt.maxReportedRecovered,
    ),
  );
  if (targetRecovered > attempt.recovered) {
    recordRecoveredIncrement(day, attempt, targetRecovered - attempt.recovered);
  }
}

// У retry и quality_downgrade нет номера события. Дедуплицируем только
// одинаковые сообщения с точным клиентским временем и известной схемой.
// Не сохраняем произвольные поля и не склеиваем разные причины старых клиентов.
function repeatedAction(attempt, event, raw) {
  if (raw.ts !== event.ts || Object.keys(raw).some(key => !Object.hasOwn(event, key))) return false;
  const key = [
    event.ts, event.action, event.source, event.quality, event.playerType, event.deviceType,
    event.ttffMs, event.stallSeq, event.stallCount, event.recoveredCount, event.outcome,
  ].join(':');
  if (!Array.isArray(attempt.recentActions)) attempt.recentActions = [];
  if (attempt.recentActions.includes(key)) return true;
  if (attempt.recentActions.length >= MAX_RECENT_ACTIONS) attempt.recentActions.shift();
  attempt.recentActions.push(key);
  return false;
}

// Один ключ на попытку. Новые поля необязательны, поэтому старым и
// неполным событиям не подставляем выдуманную причину или время.
function syncExitDetail(day, attempt, acceptedExit) {
  const previous = attempt.exitDetail;
  let next = previous;
  if (acceptedExit?.exitReason) {
    if (acceptedExit.outcome === 'error') {
      next = 'error:' + acceptedExit.exitReason + ':before_frame';
    } else if (acceptedExit.waitBand) {
      next = 'early:' + acceptedExit.exitReason + ':' + acceptedExit.waitBand;
    }
  }
  // TTFF мог сохраниться на другом событии, даже если first_frame потерян.
  if (attempt.firstFrame || attempt.reportedTtff) {
    if (attempt.outcome === 'exited_before_first_frame') {
      setAttemptOutcome(day, attempt, 'playing');
    }
    if (attempt.outcome === 'error' && EXIT_DETAIL_KEYS.has(next)) {
      next = next.replace(/:before_frame$/, ':after_frame');
    }
  }
  if (attempt.outcome !== 'error' && attempt.outcome !== 'exited_before_first_frame') next = undefined;
  if (previous === next) return;
  const counts = day.exitDetails ??= {};
  if (EXIT_DETAIL_KEYS.has(previous)) {
    if (counts[previous] > 1) counts[previous]--;
    else delete counts[previous];
  }
  if (EXIT_DETAIL_KEYS.has(next)) {
    counts[next] = (counts[next] || 0) + 1;
    attempt.exitDetail = next;
  } else delete attempt.exitDetail;
}

function record(file, rawEvent, now = Date.now()) {
  const event = sanitizeEvent(rawEvent, now);
  if (!event) return null;

  const entry = getEntry(file);
  const store = entry.store;
  const existing = Object.prototype.hasOwnProperty.call(store.attempts, event.attemptId)
    ? store.attempts[event.attemptId]
    : null;

  let attempt = existing;
  let day;
  if (!attempt) {
    const dk = dayKey(event.ts);
    day = ensureDay(store, dk);
    attempt = {
      day: dk,
      firstSeen: event.ts,
      lastSeen: event.ts,
      playerTypeTs: event.ts,
      source: event.source,
      quality: event.quality,
      currentQuality: event.quality,
      playerType: event.playerType,
      deviceType: event.deviceType,
      firstFrame: false,
      ttffMs: null,
      stalls: 0,
      preFirstFrameStalls: 0,
      recovered: 0,
      seenStallSeqs: [],
      recoveredStallSeqs: [],
      maxReportedStalls: 0,
      maxReportedRecovered: 0,
      retries: 0,
      qualityDowngrades: 0,
      outcome: null,
      finalized: false,
    };
    store.attempts[event.attemptId] = attempt;
    day.attempts += 1;
    for (const b of attemptBuckets(day, attempt)) b.attempts += 1;
  } else {
    normalizeAttemptState(attempt);
    day = ensureDay(store, attempt.day);
    attempt.lastSeen = Math.max(attempt.lastSeen, event.ts);
    // У первого кадра приоритет перед качеством из опередившего его exit
    // или quality_downgrade. Переносим срез до записи единственного TTFF.
    const canRefineDimensions = !attempt.firstFrame && (!attempt.finalized || event.action === 'first_frame');
    if (canRefineDimensions) {
      if (attempt.source === 'unknown' && event.source !== 'unknown') {
        if (migrateAttemptBucket(day.bySource, attempt.source, event.source, attempt)) {
          attempt.source = event.source;
        }
      }
      if ((attempt.quality === 'unknown' || event.action === 'first_frame') && event.quality !== 'unknown') {
        if (migrateAttemptBucket(day.byQuality, attempt.quality, event.quality, attempt)) {
          attempt.quality = event.quality;
          attempt.currentQuality = event.quality;
        }
      }
      const canRefinePlayerType =
        event.playerType !== attempt.playerType &&
        (event.action === 'first_frame' ||
          (event.action !== 'attempt_start' && event.ts >= attempt.playerTypeTs));
      if (canRefinePlayerType) {
        if (migrateAttemptBucket(day.byPlayerType, attempt.playerType, event.playerType, attempt)) {
          attempt.playerType = event.playerType;
          attempt.playerTypeTs = Math.max(attempt.playerTypeTs, event.ts);
        }
      }
    }
  }

  const buckets = attemptBuckets(day, attempt);
  const acceptedExit = event.action === 'exit' && !attempt.finalized ? event : null;
  if (!attempt.firstFrame && event.ttffMs !== null && event.action !== 'first_frame') {
    attempt.reportedTtff = true;
  }

  switch (event.action) {
    case 'attempt_start':
      syncAttemptStalls(day, attempt, event);
      if (!attempt.finalized && event.outcome) {
        setAttemptOutcome(day, attempt, event.outcome);
      }
      break;

    case 'first_frame':
      syncAttemptStalls(day, attempt, event);
      if (!attempt.firstFrame) {
        attempt.firstFrame = true;
        day.firstFrames += 1;
        for (const b of buckets) b.firstFrames += 1;
        if (event.ttffMs !== null) {
          attempt.ttffMs = event.ttffMs;
          day.ttffSeen = pushBoundedSample(day.ttff, day.ttffSeen || day.ttff.length, event.ttffMs, MAX_TTFF_SAMPLES_PER_DAY);
          for (const b of buckets) {
            b.ttffSeen = pushBoundedSample(b.ttff, b.ttffSeen || b.ttff.length, event.ttffMs, MAX_BUCKET_TTFF_SAMPLES);
          }
        }
      }
      if (!attempt.finalized && !attempt.outcome) {
        setAttemptOutcome(day, attempt, event.outcome || 'playing');
      }
      break;

    case 'stall_12s':
      syncAttemptStalls(day, attempt, event);
      // После retry старый клиент всё ещё передаёт прошлую ошибку вместе
      // с ожиданием буфера. Окончательный отказ приходит в exit.
      if (!attempt.finalized && event.outcome && event.outcome !== 'error') {
        setAttemptOutcome(day, attempt, event.outcome);
      }
      break;

    case 'retry':
      if (repeatedAction(attempt, event, rawEvent)) break;
      syncAttemptStalls(day, attempt, event);
      attempt.retries += 1;
      day.retries += 1;
      for (const b of buckets) b.retries += 1;
      break;

    case 'quality_downgrade':
      if (repeatedAction(attempt, event, rawEvent)) break;
      syncAttemptStalls(day, attempt, event);
      attempt.qualityDowngrades += 1;
      attempt.currentQuality = event.quality;
      day.qualityDowngrades += 1;
      for (const b of buckets) b.qualityDowngrades += 1;
      break;

    case 'recovered':
      syncAttemptStalls(day, attempt, event);
      if (!attempt.finalized) {
        setAttemptOutcome(day, attempt, 'playing');
      }
      break;

    case 'completed':
      syncAttemptStalls(day, attempt, event);
      attempt.finalized = true;
      setAttemptOutcome(day, attempt, 'completed');
      break;

    case 'exit':
      syncAttemptStalls(day, attempt, event);
      if (attempt.finalized) break;
      attempt.finalized = true;
      // При потере first_frame TTFF исключает ранний выход, но сам по
      // себе не заменяет событие кадра в счётчике и выборке задержки.
      setAttemptOutcome(
        day,
        attempt,
        event.outcome || (!attempt.firstFrame && !attempt.reportedTtff ? 'exited_before_first_frame' : 'playing'),
      );
      break;
  }

  if (attempt.finalized) syncExitDetail(day, attempt, acceptedExit);

  if (
    !entry.lastPruneAt ||
    now - entry.lastPruneAt >= PRUNE_INTERVAL_MS ||
    Object.keys(store.attempts).length > MAX_ACTIVE_ATTEMPTS
  ) {
    prune(store, now);
    entry.lastPruneAt = now;
  }

  scheduleFlush(file, entry);
  return {
    ok: true,
    attemptId: event.attemptId,
    action: event.action,
    outcome: attempt.outcome,
  };
}

function finalizeOutcomes(attempts, outcomes) {
  const resolved =
    outcomes.playing +
    outcomes.completed +
    outcomes.exited_before_first_frame +
    outcomes.exited_after_stall +
    outcomes.unrecovered_stall +
    outcomes.error;
  return {
    ...outcomes,
    in_progress: Math.max(0, attempts - resolved),
  };
}

function buildMetrics(agg) {
  const sortedTtff = agg.ttff.slice().sort((a, b) => a - b);
  const unrecoveredStalls = Math.max(0, agg.stalls - agg.recovered);
  return {
    attempts: agg.attempts,
    firstFrames: agg.firstFrames,
    startRate: agg.attempts > 0 ? Number((agg.firstFrames / agg.attempts).toFixed(4)) : 0,
    ttffSamples: sortedTtff.length,
    ttffP50Ms: percentile(sortedTtff, 50),
    ttffP95Ms: percentile(sortedTtff, 95),
    stalls: agg.stalls,
    recovered: agg.recovered,
    unrecoveredStalls,
    stallRatePer1kStarts: agg.firstFrames > 0 ? Number(((agg.stalls / agg.firstFrames) * 1000).toFixed(2)) : 0,
    stallRatePer1kAttempts: agg.attempts > 0 ? Number(((agg.stalls / agg.attempts) * 1000).toFixed(2)) : 0,
    unrecoveredStallRatePer1kStarts:
      agg.firstFrames > 0 ? Number(((unrecoveredStalls / agg.firstFrames) * 1000).toFixed(2)) : 0,
    recoveryRate: agg.stalls > 0 ? Number((agg.recovered / agg.stalls).toFixed(4)) : 0,
    retries: agg.retries,
    qualityDowngrades: agg.qualityDowngrades,
    outcomes: finalizeOutcomes(agg.attempts, agg.outcomes),
  };
}

function mergeBreakdown(targetMap, sourceMap) {
  if (!sourceMap || typeof sourceMap !== 'object') return;
  for (const [k, b] of Object.entries(sourceMap)) {
    if (!b || FORBIDDEN_PROTO_KEYS.has(k)) continue;
    let acc = targetMap.get(k);
    if (!acc) {
      acc = emptyBucket();
      targetMap.set(k, acc);
    }
    acc.attempts += Number(b.attempts) || 0;
    acc.firstFrames += Number(b.firstFrames) || 0;
    acc.stalls += Number(b.stalls) || 0;
    acc.recovered += Number(b.recovered) || 0;
    acc.retries += Number(b.retries) || 0;
    acc.qualityDowngrades += Number(b.qualityDowngrades) || 0;
    if (Array.isArray(b.ttff)) {
      for (const v of b.ttff) {
        if (typeof v === 'number' && Number.isFinite(v)) acc.ttff.push(v);
      }
    }
    if (b.outcomes && typeof b.outcomes === 'object') {
      for (const okKey of ALLOWED_OUTCOMES) {
        acc.outcomes[okKey] += Number(b.outcomes[okKey]) || 0;
      }
    }
  }
}

function serializeBreakdown(map) {
  const out = {};
  for (const [k, acc] of map.entries()) {
    out[k] = buildMetrics(acc);
  }
  return out;
}

function aggregatePeriod(store, days, now) {
  const total = emptyBucket();
  const exitDetails = {};
  let preFirstFrameStalls = 0;
  let midPlaybackStalls = 0;
  let stalledAttempts = 0;
  const bySource = new Map();
  const byQuality = new Map();
  const byDevice = new Map();
  const byPlayerType = new Map();

  for (let offset = 0; offset < days; offset++) {
    const dk = dayKey(now - offset * DAY_MS);
    const day = Object.prototype.hasOwnProperty.call(store.days, dk) ? store.days[dk] : null;
    if (!day) continue;
    total.attempts += Number(day.attempts) || 0;
    total.firstFrames += Number(day.firstFrames) || 0;
    total.stalls += Number(day.stalls) || 0;
    preFirstFrameStalls += Number(day.preFirstFrameStalls) || 0;
    midPlaybackStalls += Number(day.midPlaybackStalls) || 0;
    stalledAttempts += Number(day.stalledAttempts) || 0;
    total.recovered += Number(day.recovered) || 0;
    total.retries += Number(day.retries) || 0;
    total.qualityDowngrades += Number(day.qualityDowngrades) || 0;
    if (Array.isArray(day.ttff)) {
      for (const v of day.ttff) {
        if (typeof v === 'number' && Number.isFinite(v)) total.ttff.push(v);
      }
    }
    if (day.outcomes && typeof day.outcomes === 'object') {
      for (const okKey of ALLOWED_OUTCOMES) {
        total.outcomes[okKey] += Number(day.outcomes[okKey]) || 0;
      }
    }
    if (day.exitDetails) {
      for (const key of EXIT_DETAIL_KEYS) {
        const n = day.exitDetails[key];
        if (Number.isSafeInteger(n) && n > 0) exitDetails[key] = (exitDetails[key] || 0) + n;
      }
    }
    mergeBreakdown(bySource, day.bySource);
    mergeBreakdown(byQuality, day.byQuality);
    mergeBreakdown(byDevice, day.byDevice);
    mergeBreakdown(byPlayerType, day.byPlayerType);
  }

  return {
    ...buildMetrics(total),
    exitDetails,
    preFirstFrameStalls,
    midPlaybackStalls,
    stalledAttempts,
    bySource: serializeBreakdown(bySource),
    byQuality: serializeBreakdown(byQuality),
    byDevice: serializeBreakdown(byDevice),
    byPlayerType: serializeBreakdown(byPlayerType),
  };
}

function summary(file, now = Date.now()) {
  const store = getEntry(file).store;
  return {
    generatedAt: now,
    today: aggregatePeriod(store, 1, now),
    last7Days: aggregatePeriod(store, 7, now),
    last30Days: aggregatePeriod(store, 30, now),
    activeAttempts: Object.keys(store.attempts).length,
  };
}

module.exports = {
  ALLOWED_ACTIONS,
  ALLOWED_OUTCOMES,
  ALLOWED_SOURCES,
  ALLOWED_QUALITIES,
  ALLOWED_PLAYER_TYPES,
  ALLOWED_DEVICE_TYPES,
  ATTEMPT_TTL_MS,
  DAY_RETENTION_DAYS,
  MAX_ACTIVE_ATTEMPTS,
  MAX_TTFF_SAMPLES_PER_DAY,
  dayKey,
  flush,
  flushAll,
  flushAsync,
  maintainRetention,
  percentile,
  prune,
  record,
  sanitizeEvent,
  summary,
};
