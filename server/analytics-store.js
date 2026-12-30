'use strict';

const fs = require('fs');
const path = require('path');

const DAY_MS = 86400000;
const MSK_OFFSET_MS = 3 * 3600000;
const SESSION_GAP_MS = 5 * 60000;
const DAY_RETENTION_DAYS = 120;
const DAY_FOLD_AFTER_DAYS = 31;
const WEB_BOUNCE_RETENTION_DAYS = 35;
const INSTALL_RETENTION_DAYS = 180;
const MAX_INSTALLS = 25_000;
const FLUSH_DELAY_MS = 120000;
const MAX_DEFER_MS = 300000;
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;

const storeCache = new Map();

function saveDelayMs() {
  if (process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS !== undefined) {
    const n = Number(process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return FLUSH_DELAY_MS;
}

function emptyStore() {
  return { installs: {}, archivedInstalls: 0, days: {}, daysMsk: {}, totalDownloads: 0, lastWeeklyReport: null };
}

function dayKey(timestamp = Date.now()) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/** Календарная дата по Europe/Moscow (UTC+3 круглый год, без перехода на летнее время). */
function dayKeyMsk(timestamp = Date.now()) {
  return new Date(timestamp + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDayKey(isoDay, deltaDays) {
  const [y, m, d] = String(isoDay).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

function load(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value && value.installs && value.days) {
      if (typeof value.archivedInstalls !== 'number') value.archivedInstalls = 0;
      if (!value.daysMsk || typeof value.daysMsk !== 'object') value.daysMsk = {};
      return value;
    }
    return emptyStore();
  } catch (error) {
    if (error.code === 'ENOENT') return emptyStore();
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
      if (error.code === 'ENOENT') {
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
  if (saveDelayMs() === 0) {
    return Promise.resolve(flush(key));
  }
  if (!entry.dirty && entry.persistedGeneration >= entry.generation) {
    return Promise.resolve(false);
  }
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
      console.error('analytics async flush failed:', err && (err.code || err.message));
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

function scheduleFlush(file, entry, immediate = false) {
  const key = cacheKey(file);
  const delay = saveDelayMs();
  if (!entry.dirty) entry.dirtySince = Date.now();
  entry.dirty = true;
  entry.generation += 1;
  if (delay === 0) {
    flush(key);
    return;
  }
  if (immediate || Date.now() - entry.dirtySince >= MAX_DEFER_MS) {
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

function cleanText(value, max) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, max);
}

function ensureDay(store, key) {
  if (!store.days[key]) {
    store.days[key] = { active: {}, firstOpens: 0, downloads: 0, sessionMs: 0, completedSessions: 0, completedSessionMs: 0 };
  }
  return store.days[key];
}

function ensureMskDay(store, key) {
  if (!store.daysMsk || typeof store.daysMsk !== 'object') store.daysMsk = {};
  if (!store.daysMsk[key]) {
    store.daysMsk[key] = { active: {}, firstOpens: 0, downloads: 0, sessionMs: 0, completedSessions: 0, completedSessionMs: 0 };
  }
  return store.daysMsk[key];
}

function finalizeInstallSession(store, install, fallbackTime) {
  const ms = Number(install.currentSessionMs) || 0;
  if (!install.sessionActive && ms <= 0) return;
  if (ms > 0) {
    const targetDayKey = install.sessionDayKey || dayKey(fallbackTime);
    const targetMskKey = install.sessionMskDayKey || dayKeyMsk(fallbackTime);
    const d = ensureDay(store, targetDayKey);
    d.completedSessions = (Number(d.completedSessions) || 0) + 1;
    d.completedSessionMs = (Number(d.completedSessionMs) || 0) + ms;
    const dm = ensureMskDay(store, targetMskKey);
    dm.completedSessions = (Number(dm.completedSessions) || 0) + 1;
    dm.completedSessionMs = (Number(dm.completedSessionMs) || 0) + ms;
  }
  install.currentSessionMs = 0;
  install.sessionActive = false;
  install.sessionDayKey = null;
  install.sessionMskDayKey = null;
}

function pruneDayMap(map, cutoff, foldCutoff) {
  if (!map || typeof map !== 'object') return;
  for (const [key, day] of Object.entries(map)) {
    if (key < cutoff) {
      delete map[key];
      continue;
    }
    // Сворачиваем поимённые active-словари старше 31 дня в скалярные счётчики,
    // сохраняя статистику и сокращая объём analytics.json в разы.
    if (key < foldCutoff && day && day.active && typeof day.active === 'object') {
      let activeCount = 0;
      let androidCount = 0;
      let webCount = 0;
      for (const platform of Object.values(day.active)) {
        activeCount += 1;
        if (platform === 'android') androidCount += 1;
        else if (platform === 'web') webCount += 1;
      }
      day.activeCount = activeCount;
      day.androidCount = androidCount;
      day.webCount = webCount;
      delete day.active;
    }
  }
}

function prune(store, now, maxInstalls = MAX_INSTALLS) {
  const cutoff = dayKey(now - DAY_RETENTION_DAYS * DAY_MS);
  const foldCutoff = dayKey(now - DAY_FOLD_AFTER_DAYS * DAY_MS);
  pruneDayMap(store.days, cutoff, foldCutoff);
  pruneDayMap(store.daysMsk, dayKeyMsk(now - DAY_RETENTION_DAYS * DAY_MS), dayKeyMsk(now - DAY_FOLD_AFTER_DAYS * DAY_MS));
  const installCutoff = now - INSTALL_RETENTION_DAYS * DAY_MS;
  const bounceCutoff = now - WEB_BOUNCE_RETENTION_DAYS * DAY_MS;
  let archived = Number(store.archivedInstalls) || 0;
  for (const [id, install] of Object.entries(store.installs)) {
    const seen = Number(install && install.lastSeen);
    if (!Number.isFinite(seen)) continue;
    const isStale = seen < installCutoff;
    const isOldWebBounce = seen < bounceCutoff
      && install.platform === 'web'
      && !install.userId
      && !install.hadAuthenticatedVisit
      && (Number(install.totalMs) || 0) <= 60_000;
    if (isStale || isOldWebBounce) {
      delete store.installs[id];
      archived += 1;
    }
  }
  const remaining = Object.entries(store.installs);
  if (remaining.length > maxInstalls) {
    remaining.sort((a, b) => (Number(a[1]?.lastSeen) || 0) - (Number(b[1]?.lastSeen) || 0));
    const excess = remaining.length - maxInstalls;
    for (let i = 0; i < excess; i++) {
      delete store.installs[remaining[i][0]];
      archived += 1;
    }
  }
  store.archivedInstalls = archived;
}

const DEVICE_TYPES = new Set(['phone', 'tablet', 'tv', 'web_mobile', 'web_desktop']);

function normalizeSource(value) {
  const s = cleanText(value, 40).toLowerCase();
  return s && s !== 'unknown' ? s : '';
}

function normalizeDeviceType(value) {
  const s = String(value || '').trim().toLowerCase();
  return DEVICE_TYPES.has(s) ? s : '';
}

function hasInstall(file, rawInstallId) {
  const installId = cleanText(rawInstallId, 80);
  if (!/^[a-f0-9-]{16,80}$/i.test(installId)) return false;
  const store = getEntry(file).store;
  return Object.prototype.hasOwnProperty.call(store.installs, installId);
}

function recordHeartbeat(file, body, userId = null, now = Date.now()) {
  const installId = cleanText(body && body.installId, 80);
  if (!/^[a-f0-9-]{16,80}$/i.test(installId)) return null;
  const platform = ['android', 'web'].includes(body && body.platform) ? body.platform : 'android';
  const version = cleanText(body && body.version, 40) || 'unknown';
  const event = ['start', 'heartbeat', 'stop'].includes(body && body.event) ? body.event : 'heartbeat';
  const source = normalizeSource(body && body.source);
  const deviceType = normalizeDeviceType(body && body.deviceType);
  const entry = getEntry(file);
  const store = entry.store;
  const existing = store.installs[installId];
  const firstOpen = !existing;
  const install = existing || { firstSeen: now, totalMs: 0 };
  // В старых записях короткий визит с авторизацией отличался от гостевого только по userId.
  // Сохраняем срок хранения до отвязки, в том числе при повторном stop.
  if (install.platform === 'web' && install.userId) install.hadAuthenticatedVisit = true;
  const previousSeen = Number(install.lastSeen) || 0;
  const gapMs = previousSeen && now > previousSeen ? now - previousSeen : 0;
  const utcKey = dayKey(now);
  const mskKey = dayKeyMsk(now);
  // Обратная совместимость со старыми записями на диске до появления поля sessionActive.
  if (existing && install.sessionActive === undefined && install.online) {
    install.sessionActive = true;
  }
  const wasActive = Boolean(existing && install.sessionActive);
  let finalizedStaleSession = false;
  // Закрываем предыдущую сессию при разрыве > SESSION_GAP_MS или новом явном start.
  if (wasActive && (gapMs > SESSION_GAP_MS || (event === 'start' && (install.currentSessionMs || 0) > 0))) {
    finalizeInstallSession(store, install, previousSeen || now);
    finalizedStaleSession = true;
  }
  const sessionStillOpen = Boolean(install.sessionActive);
  if (event === 'stop' && !sessionStillOpen) {
    // Повторный или первый в истории stop без открытой сессии не должен продвигать lastSeen,
    // создавать установку или отмечать активность в days/daysMsk (иначе stop после полуночи
    // порождает ложный возврат D1).
    let mutated = finalizedStaleSession;
    if (existing) {
      if (install.userId != null) { install.userId = null; mutated = true; }
      if (install.online !== false) { install.online = false; mutated = true; }
      if (install.sessionActive !== false) { install.sessionActive = false; mutated = true; }
      if (install.currentSessionMs !== 0) { install.currentSessionMs = 0; mutated = true; }
      if (install.sessionDayKey !== null) { install.sessionDayKey = null; mutated = true; }
      if (install.sessionMskDayKey !== null) { install.sessionMskDayKey = null; mutated = true; }
    }
    if (mutated) {
      scheduleFlush(file, entry, false);
    }
    return { ok: true, firstOpen: false, ignored: true };
  }
  const isContinuous = sessionStillOpen && previousSeen > 0 && now > previousSeen && gapMs <= SESSION_GAP_MS;
  const delta = (isContinuous && event !== 'start') ? gapMs : 0;
  install.lastSeen = Math.max(previousSeen, now);
  install.platform = platform;
  install.version = version;
  // Атрибуция источника — first-touch: не перетираем известный канал словом direct при повторных визитах.
  if (source && (!install.source || (install.source === 'direct' && source !== 'direct'))) {
    install.source = source;
  }
  if (deviceType) {
    install.deviceType = deviceType;
  }
  // На общем устройстве гость и следующий аккаунт не наследуют прежнюю привязку.
  const authenticatedId = Number.isSafeInteger(userId) && userId > 0 ? userId : null;
  if (platform === 'web' && authenticatedId) install.hadAuthenticatedVisit = true;
  install.userId = event === 'stop' ? null : authenticatedId;
  install.totalMs = (Number(install.totalMs) || 0) + delta;
  install.online = event !== 'stop';
  if (event === 'start' || !install.sessionActive) {
    install.sessionActive = true;
    install.sessionDayKey = utcKey;
    install.sessionMskDayKey = mskKey;
    install.currentSessionMs = delta;
  } else {
    install.currentSessionMs = (Number(install.currentSessionMs) || 0) + delta;
  }
  if (event === 'stop') {
    finalizeInstallSession(store, install, now);
  }
  store.installs[installId] = install;
  const day = ensureDay(store, utcKey);
  if (day.active && typeof day.active === 'object') {
    if (Object.prototype.hasOwnProperty.call(day.active, installId) || Object.keys(day.active).length < MAX_INSTALLS) {
      day.active[installId] = platform;
    }
  }
  day.sessionMs += delta;
  if (firstOpen) day.firstOpens += 1;
  const mskDay = ensureMskDay(store, mskKey);
  if (mskDay.active && typeof mskDay.active === 'object') {
    if (Object.prototype.hasOwnProperty.call(mskDay.active, installId) || Object.keys(mskDay.active).length < MAX_INSTALLS) {
      mskDay.active[installId] = platform;
    }
  }
  mskDay.sessionMs += delta;
  if (firstOpen) mskDay.firstOpens += 1;
  if (!entry.lastPruneAt || now - entry.lastPruneAt >= PRUNE_INTERVAL_MS || Object.keys(store.installs).length > MAX_INSTALLS) {
    prune(store, now);
    entry.lastPruneAt = now;
  }
  // Буферизуем все heartbeat'ы (включая первый запуск), чтобы не блокировать event loop синхронной записью.
  scheduleFlush(file, entry, false);
  return { ok: true, firstOpen };
}

function recordDownload(file, now = Date.now()) {
  const entry = getEntry(file);
  const store = entry.store;
  store.totalDownloads = (Number(store.totalDownloads) || 0) + 1;
  const utcDay = ensureDay(store, dayKey(now));
  utcDay.downloads = (Number(utcDay.downloads) || 0) + 1;
  const mskDay = ensureMskDay(store, dayKeyMsk(now));
  mskDay.downloads = (Number(mskDay.downloads) || 0) + 1;
  if (!entry.lastPruneAt || now - entry.lastPruneAt >= PRUNE_INTERVAL_MS) {
    prune(store, now);
    entry.lastPruneAt = now;
  }
  scheduleFlush(file, entry, false);
}

function anonymizeUser(file, userId) {
  const entry = getEntry(file);
  const store = entry.store;
  let changed = false;
  for (const install of Object.values(store.installs)) {
    if (Number(install.userId) === Number(userId)) {
      install.userId = null;
      changed = true;
    }
  }
  if (changed) scheduleFlush(file, entry, true);
}

function period(store, days, now, { timezone = 'utc' } = {}) {
  const keyFn = timezone === 'msk' ? dayKeyMsk : dayKey;
  const dayMap = timezone === 'msk' ? (store.daysMsk || {}) : (store.days || {});
  const windowKeys = new Set();
  const active = new Set();
  let foldedActive = 0;
  let foldedAndroid = 0;
  let foldedWeb = 0;
  let firstOpens = 0;
  let downloads = 0;
  let sessionMs = 0;
  let completedSessions = 0;
  let completedSessionMs = 0;
  const byPlatform = { android: new Set(), web: new Set() };
  for (let offset = 0; offset < days; offset++) {
    const k = keyFn(now - offset * DAY_MS);
    windowKeys.add(k);
    const day = dayMap[k];
    if (!day) continue;
    firstOpens += Number(day.firstOpens) || 0;
    downloads += Number(day.downloads) || 0;
    sessionMs += Number(day.sessionMs) || 0;
    completedSessions += Number(day.completedSessions) || 0;
    completedSessionMs += Number(day.completedSessionMs) || 0;
    if (day.active && typeof day.active === 'object') {
      for (const [id, platform] of Object.entries(day.active)) {
        active.add(id);
        if (byPlatform[platform]) byPlatform[platform].add(id);
      }
    } else {
      foldedActive += Number(day.activeCount) || 0;
      foldedAndroid += Number(day.androidCount) || 0;
      foldedWeb += Number(day.webCount) || 0;
    }
  }
  // Учитываем незакрытые по event=stop сессии, у которых уже истёк таймаут разрыва SESSION_GAP_MS.
  for (const install of Object.values(store.installs || {})) {
    const pendingMs = Number(install && install.currentSessionMs) || 0;
    const lastSeen = Number(install && install.lastSeen) || 0;
    if (!install || !install.sessionActive || pendingMs <= 0 || now - lastSeen <= SESSION_GAP_MS) continue;
    const targetKey = timezone === 'msk'
      ? (install.sessionMskDayKey || dayKeyMsk(lastSeen))
      : (install.sessionDayKey || dayKey(lastSeen));
    if (!windowKeys.has(targetKey)) continue;
    completedSessions += 1;
    completedSessionMs += pendingMs;
  }
  const activeTotal = active.size + foldedActive;
  const sessionMinutes = Math.round(sessionMs / 60000);
  const minutesPerActiveInstall = activeTotal ? Math.round(sessionMs / 60000 / activeTotal) : 0;
  const completedSessionMinutes = Math.round(completedSessionMs / 60000);
  const avgCompletedSessionMinutes = completedSessions
    ? Math.round(completedSessionMs / 60000 / completedSessions)
    : 0;
  return {
    active: activeTotal,
    android: byPlatform.android.size + foldedAndroid,
    web: byPlatform.web.size + foldedWeb,
    firstOpens,
    downloads,
    sessionMinutes,
    // Совместимое поле: исторически это минуты на активную установку за период.
    averageSessionMinutes: minutesPerActiveInstall,
    minutesPerActiveInstall,
    completedSessions,
    completedSessionMinutes,
    avgCompletedSessionMinutes,
  };
}

/**
 * Расчёт D1/D7 строго по полностью наблюдавшимся когортам (без неполного текущего дня,
 * без «недозревших» когорт и без искажения 0% возврата при отсутствии исторического
 * покрытия `daysMsk` или свёрнутых по сроку дней).
 */
function retentionCohorts(store, { now = Date.now(), timezone = 'utc', windowDays = 28 } = {}) {
  const isMsk = timezone === 'msk';
  const keyFn = isMsk ? dayKeyMsk : dayKey;
  const mskKeys = isMsk && store.daysMsk && typeof store.daysMsk === 'object'
    ? Object.keys(store.daysMsk).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort()
    : [];
  const hasMskMap = isMsk && mskKeys.length > 0;
  const dayMap = hasMskMap ? store.daysMsk : (store.days || {});
  const sourceDayMapKind = hasMskMap ? 'daysMsk' : (isMsk ? 'daysUtcFallback' : 'daysUtc');
  const coverageStart = hasMskMap ? mskKeys[0] : null;
  const todayKey = keyFn(now);
  const lastCompleteDay = shiftDayKey(todayKey, -1);
  const windowStart = shiftDayKey(lastCompleteDay, -(Math.max(1, windowDays) - 1));
  const d1MaxCohortDay = shiftDayKey(lastCompleteDay, -1);
  const d7MaxCohortDay = shiftDayKey(lastCompleteDay, -7);

  const isTargetDayCovered = (targetDay) => {
    // Исторический день до старта записи `daysMsk` не имеет данных — нельзя трактовать его как 0% возврата.
    if (coverageStart && targetDay < coverageStart) return false;
    const entry = dayMap[targetDay];
    // Свёрнутые (>31 дн.) дни уже не хранят поимённый словарь `active`.
    if (entry && (!entry.active || typeof entry.active !== 'object') && typeof entry.activeCount === 'number') {
      return false;
    }
    return true;
  };

  const emptyBucket = () => ({ eligible: 0, retained: 0, ratePct: 0 });
  const makeMetric = (maxCohortDay) => ({
    cohortWindow: windowStart <= maxCohortDay ? `${windowStart}..${maxCohortDay}` : null,
    all: emptyBucket(),
    android: emptyBucket(),
    web: emptyBucket(),
    immatureExcluded: 0,
    uncoveredExcluded: 0,
  });
  const d1 = makeMetric(d1MaxCohortDay);
  const d7 = makeMetric(d7MaxCohortDay);

  for (const [installId, install] of Object.entries(store.installs || {})) {
    const firstSeen = Number(install && install.firstSeen);
    if (!Number.isFinite(firstSeen)) continue;
    const cohortDay = keyFn(firstSeen);
    if (cohortDay < windowStart || cohortDay > todayKey) continue;
    const plat = install.platform === 'web' ? 'web' : 'android';

    if (cohortDay <= d1MaxCohortDay) {
      const targetDay = shiftDayKey(cohortDay, 1);
      if (!isTargetDayCovered(targetDay)) {
        d1.uncoveredExcluded += 1;
      } else {
        const hit = Boolean(dayMap[targetDay] && dayMap[targetDay].active && Object.prototype.hasOwnProperty.call(dayMap[targetDay].active, installId));
        d1.all.eligible += 1;
        d1[plat].eligible += 1;
        if (hit) {
          d1.all.retained += 1;
          d1[plat].retained += 1;
        }
      }
    } else {
      d1.immatureExcluded += 1;
    }

    if (cohortDay <= d7MaxCohortDay) {
      const targetDay = shiftDayKey(cohortDay, 7);
      if (!isTargetDayCovered(targetDay)) {
        d7.uncoveredExcluded += 1;
      } else {
        const hit = Boolean(dayMap[targetDay] && dayMap[targetDay].active && Object.prototype.hasOwnProperty.call(dayMap[targetDay].active, installId));
        d7.all.eligible += 1;
        d7[plat].eligible += 1;
        if (hit) {
          d7.all.retained += 1;
          d7[plat].retained += 1;
        }
      }
    } else {
      d7.immatureExcluded += 1;
    }
  }

  for (const metric of [d1, d7]) {
    for (const key of ['all', 'android', 'web']) {
      const b = metric[key];
      b.ratePct = b.eligible ? Number(((b.retained / b.eligible) * 100).toFixed(2)) : 0;
    }
    metric.insufficientCoverage = metric.all.eligible === 0 && metric.uncoveredExcluded > 0;
  }

  return {
    timezone: isMsk ? 'Europe/Moscow' : 'UTC',
    sourceDayMap: sourceDayMapKind,
    coverageStart,
    todayKey,
    lastCompleteDay,
    windowStart,
    d1,
    d7,
  };
}

function summary(file, now = Date.now()) {
  const store = getEntry(file).store;
  const online = Object.values(store.installs).filter(item => item.online && now - Number(item.lastSeen) <= SESSION_GAP_MS);
  const versionsMap = new Map();
  const sourcesMap = new Map();
  const deviceTypesMap = new Map();
  const bump = (map, key) => {
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') return;
    map.set(key, (map.get(key) || 0) + 1);
  };
  for (const item of Object.values(store.installs)) {
    if (now - Number(item.lastSeen) <= 30 * DAY_MS) {
      bump(versionsMap, item.version || 'unknown');
      if (item.source) bump(sourcesMap, item.source);
      if (item.deviceType) bump(deviceTypesMap, item.deviceType);
    }
  }
  const versions = Object.fromEntries(versionsMap);
  const sources = Object.fromEntries(sourcesMap);
  const deviceTypes = Object.fromEntries(deviceTypesMap);
  return {
    generatedAt: now,
    online: online.length,
    onlineAndroid: online.filter(item => item.platform === 'android').length,
    onlineWeb: online.filter(item => item.platform === 'web').length,
    today: period(store, 1, now),
    todayMsk: period(store, 1, now, { timezone: 'msk' }),
    last7Days: period(store, 7, now),
    last30Days: period(store, 30, now),
    cohorts: {
      utc: retentionCohorts(store, { now, timezone: 'utc', windowDays: 28 }),
      msk: retentionCohorts(store, { now, timezone: 'msk', windowDays: 28 }),
    },
    totalInstalls: (Number(store.archivedInstalls) || 0) + Object.keys(store.installs).length,
    totalDownloads: Number(store.totalDownloads) || 0,
    versions,
    sources,
    deviceTypes,
  };
}

function weeklyMarker(now = Date.now()) {
  const date = new Date(now);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return dayKey(now - daysSinceMonday * DAY_MS);
}

function isWeeklyReportDue(file, now = Date.now()) {
  const store = getEntry(file).store;
  return store.lastWeeklyReport !== weeklyMarker(now);
}

function claimWeeklyReport(file, now = Date.now()) {
  const entry = getEntry(file);
  const store = entry.store;
  const marker = weeklyMarker(now);
  if (store.lastWeeklyReport === marker) return false;
  store.lastWeeklyReport = marker;
  scheduleFlush(file, entry, true);
  return true;
}

module.exports = {
  MAX_INSTALLS,
  SESSION_GAP_MS,
  anonymizeUser,
  claimWeeklyReport,
  dayKey,
  dayKeyMsk,
  flush,
  flushAll,
  flushAsync,
  hasInstall,
  isWeeklyReportDue,
  prune,
  recordDownload,
  recordHeartbeat,
  retentionCohorts,
  shiftDayKey,
  summary,
  weeklyMarker,
};
