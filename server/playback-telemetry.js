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
    stallCount,
    recoveredCount: safeRecoveredCount,
    outcome,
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
    if (value && typeof value === 'object' && value.days && typeof value.days === 'object') {
      if (!value.attempts || typeof value.attempts !== 'object') value.attempts = {};
      return value;
    }
    return emptyStore();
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
      }
    }
  }
  return entry;
}

function prune(store, now = Date.now(), maxAttempts = MAX_ACTIVE_ATTEMPTS) {
  const cutoffDay = dayKey(now - DAY_RETENTION_DAYS * DAY_MS);
  for (const key of Object.keys(store.days)) {
    if (key < cutoffDay) delete store.days[key];
  }
  const attemptCutoff = now - ATTEMPT_TTL_MS;
  for (const [id, attempt] of Object.entries(store.attempts)) {
    const lastSeen = Number(attempt && attempt.lastSeen) || 0;
    if (!lastSeen || lastSeen < attemptCutoff) {
      delete store.attempts[id];
    }
  }
  const remaining = Object.entries(store.attempts);
  if (remaining.length > maxAttempts) {
    remaining.sort((a, b) => (Number(a[1] && a[1].lastSeen) || 0) - (Number(b[1] && b[1].lastSeen) || 0));
    const excess = remaining.length - maxAttempts;
    for (let i = 0; i < excess; i++) {
      delete store.attempts[remaining[i][0]];
    }
  }
}

function flush(file) {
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
  const now = Date.now();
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

function migrateUnknownDimension(dayMap, prevKey, nextKey) {
  if (prevKey !== 'unknown' || nextKey === 'unknown') return false;
  const oldBucket = dayMap[prevKey];
  if (oldBucket && oldBucket.attempts > 0) {
    oldBucket.attempts -= 1;
    if (
      oldBucket.attempts === 0 &&
      oldBucket.firstFrames === 0 &&
      oldBucket.stalls === 0 &&
      oldBucket.retries === 0 &&
      oldBucket.qualityDowngrades === 0
    ) {
      delete dayMap[prevKey];
    }
  }
  ensureBucket(dayMap, nextKey).attempts += 1;
  return true;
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
  if (preFirstFrame) day.preFirstFrameStalls += count;
  else day.midPlaybackStalls += count;
  if (wasZero) day.stalledAttempts += 1;
  for (const b of buckets) b.stalls += count;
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
      source: event.source,
      quality: event.quality,
      currentQuality: event.quality,
      playerType: event.playerType,
      deviceType: event.deviceType,
      firstFrame: false,
      ttffMs: null,
      stalls: 0,
      recovered: 0,
      retries: 0,
      qualityDowngrades: 0,
      outcome: null,
      finalized: false,
    };
    store.attempts[event.attemptId] = attempt;
    day.attempts += 1;
    for (const b of attemptBuckets(day, attempt)) b.attempts += 1;
  } else {
    day = ensureDay(store, attempt.day);
    attempt.lastSeen = Math.max(attempt.lastSeen, event.ts);
    // Уточняем исходный источник/качество, если на attempt_start оно ещё было unknown.
    const untouched =
      !attempt.firstFrame &&
      attempt.stalls === 0 &&
      attempt.retries === 0 &&
      attempt.qualityDowngrades === 0 &&
      attempt.outcome === null;
    if (untouched) {
      if (migrateUnknownDimension(day.bySource, attempt.source, event.source)) {
        attempt.source = event.source;
      }
      if (migrateUnknownDimension(day.byQuality, attempt.quality, event.quality)) {
        attempt.quality = event.quality;
        attempt.currentQuality = event.quality;
      }
    }
  }

  const buckets = attemptBuckets(day, attempt);

  switch (event.action) {
    case 'attempt_start':
      if (!attempt.finalized && event.outcome) {
        setAttemptOutcome(day, attempt, event.outcome);
      }
      break;

    case 'first_frame':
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

    case 'stall_12s': {
      const targetStalls = Math.max(attempt.stalls + 1, event.stallCount);
      const deltaStalls = targetStalls - attempt.stalls;
      const preFirstFrame = !attempt.firstFrame && event.ttffMs === null;
      recordStallIncrement(day, attempt, deltaStalls, preFirstFrame);
      if (!attempt.finalized && event.outcome) {
        setAttemptOutcome(day, attempt, event.outcome);
      }
      break;
    }

    case 'retry':
      attempt.retries += 1;
      day.retries += 1;
      for (const b of buckets) b.retries += 1;
      break;

    case 'quality_downgrade':
      attempt.qualityDowngrades += 1;
      attempt.currentQuality = event.quality;
      day.qualityDowngrades += 1;
      for (const b of buckets) b.qualityDowngrades += 1;
      break;

    case 'recovered': {
      if (event.stallCount > attempt.stalls) {
        recordStallIncrement(day, attempt, event.stallCount - attempt.stalls, !attempt.firstFrame);
      }
      const maxRecoverable = Math.max(attempt.stalls, event.stallCount);
      if (attempt.recovered < maxRecoverable) {
        const targetRecovered = Math.min(maxRecoverable, Math.max(attempt.recovered + 1, event.recoveredCount));
        const deltaRec = targetRecovered - attempt.recovered;
        if (deltaRec > 0) {
          attempt.recovered += deltaRec;
          day.recovered += deltaRec;
          for (const b of buckets) b.recovered += deltaRec;
        }
      }
      if (!attempt.finalized) {
        setAttemptOutcome(day, attempt, 'playing');
      }
      break;
    }

    case 'completed':
      attempt.finalized = true;
      setAttemptOutcome(day, attempt, 'completed');
      break;

    case 'exit':
      if (attempt.finalized && attempt.outcome === 'completed') break;
      attempt.finalized = true;
      if (event.stallCount > attempt.stalls) {
        recordStallIncrement(day, attempt, event.stallCount - attempt.stalls, !attempt.firstFrame);
      }
      if (event.recoveredCount > attempt.recovered && event.recoveredCount <= attempt.stalls) {
        const deltaRec = event.recoveredCount - attempt.recovered;
        attempt.recovered += deltaRec;
        day.recovered += deltaRec;
        for (const b of buckets) b.recovered += deltaRec;
      }
      setAttemptOutcome(
        day,
        attempt,
        event.outcome || (attempt.firstFrame ? 'playing' : 'exited_before_first_frame'),
      );
      break;
  }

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
    mergeBreakdown(bySource, day.bySource);
    mergeBreakdown(byQuality, day.byQuality);
    mergeBreakdown(byDevice, day.byDevice);
    mergeBreakdown(byPlayerType, day.byPlayerType);
  }

  return {
    ...buildMetrics(total),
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
  percentile,
  prune,
  record,
  sanitizeEvent,
  summary,
};
