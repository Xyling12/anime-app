'use strict';

const fs = require('fs');
const path = require('path');

const DAY_MS = 86400000;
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
  return { installs: {}, archivedInstalls: 0, days: {}, totalDownloads: 0, lastWeeklyReport: null };
}

function dayKey(timestamp = Date.now()) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function load(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value && value.installs && value.days) {
      if (typeof value.archivedInstalls !== 'number') value.archivedInstalls = 0;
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
  if (!store.days[key]) store.days[key] = { active: {}, firstOpens: 0, downloads: 0, sessionMs: 0 };
  return store.days[key];
}

function prune(store, now, maxInstalls = MAX_INSTALLS) {
  const cutoff = dayKey(now - DAY_RETENTION_DAYS * DAY_MS);
  const foldCutoff = dayKey(now - DAY_FOLD_AFTER_DAYS * DAY_MS);
  for (const [key, day] of Object.entries(store.days)) {
    if (key < cutoff) {
      delete store.days[key];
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
  const previousSeen = Number(install.lastSeen) || 0;
  const delta = previousSeen && now > previousSeen && now - previousSeen <= 5 * 60000 ? now - previousSeen : 0;
  install.lastSeen = now;
  install.platform = platform;
  install.version = version;
  // Атрибуция источника — first-touch: не перетираем известный канал словом direct при повторных визитах.
  if (source && (!install.source || (install.source === 'direct' && source !== 'direct'))) {
    install.source = source;
  }
  if (deviceType) {
    install.deviceType = deviceType;
  }
  install.userId = userId || install.userId || null;
  install.totalMs = (Number(install.totalMs) || 0) + delta;
  install.online = event !== 'stop';
  store.installs[installId] = install;
  const day = ensureDay(store, dayKey(now));
  if (day.active && typeof day.active === 'object') {
    if (Object.prototype.hasOwnProperty.call(day.active, installId) || Object.keys(day.active).length < MAX_INSTALLS) {
      day.active[installId] = platform;
    }
  }
  day.sessionMs += delta;
  if (firstOpen) day.firstOpens += 1;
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
  ensureDay(store, dayKey(now)).downloads += 1;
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

function period(store, days, now) {
  const active = new Set();
  let foldedActive = 0;
  let foldedAndroid = 0;
  let foldedWeb = 0;
  let firstOpens = 0;
  let downloads = 0;
  let sessionMs = 0;
  const byPlatform = { android: new Set(), web: new Set() };
  for (let offset = 0; offset < days; offset++) {
    const day = store.days[dayKey(now - offset * DAY_MS)];
    if (!day) continue;
    firstOpens += Number(day.firstOpens) || 0;
    downloads += Number(day.downloads) || 0;
    sessionMs += Number(day.sessionMs) || 0;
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
  const activeTotal = active.size + foldedActive;
  return {
    active: activeTotal,
    android: byPlatform.android.size + foldedAndroid,
    web: byPlatform.web.size + foldedWeb,
    firstOpens,
    downloads,
    sessionMinutes: Math.round(sessionMs / 60000),
    averageSessionMinutes: activeTotal ? Math.round(sessionMs / 60000 / activeTotal) : 0,
  };
}

function summary(file, now = Date.now()) {
  const store = getEntry(file).store;
  const online = Object.values(store.installs).filter(item => item.online && now - Number(item.lastSeen) <= 5 * 60000);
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
    last7Days: period(store, 7, now),
    last30Days: period(store, 30, now),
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
  anonymizeUser,
  claimWeeklyReport,
  dayKey,
  flush,
  flushAll,
  flushAsync,
  hasInstall,
  isWeeklyReportDue,
  prune,
  recordDownload,
  recordHeartbeat,
  summary,
  weeklyMarker,
};
