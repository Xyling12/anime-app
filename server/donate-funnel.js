'use strict';

/**
 * Воронка добровольной поддержки серверов (SUP-02).
 *
 * Инварианты:
 * - Раздельно измеряет показ CTA/формы (и число уникальных увидевших), клик,
 *   выбор суммы (включая источник выбора: preset/custom/default/query), переход
 *   в чекаут, подтверждение оплаты, выдачу статуса «Хранитель» и повторную поддержку.
 * - Хранит независимые незавершённые намерения чекаута (`pendingIntents` по `intentId`,
 *   каналу, сумме и времени): открытие формы в одном канале никогда не перетирает
 *   намерение из другого канала, а неоднозначные подтверждения относятся к `unknown`.
 * - Повторное подтверждение с тем же `operationId` строго идемпотентно
 *   (никогда не удваивает сумму или счётчик оплат).
 * - Считает `confirmedRubPer1000Impressions` строго по согласованным измеряемым
 *   каналам (с одинаковым окном): деньги канала без показов формы никогда не делятся
 *   на показы чужого канала.
 * - Блокирует запуск A/B-эксперимента 199/499 до набора минимальной выборки
 *   внутри согласованной измеряемой когорты.
 * - Не хранит ПДн, IP, ники, почты или сырые URL; идентификаторы зрителей
 *   хешируются SHA-256 (16 hex); атомарная запись (0600).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DAY_MS = 86400_000;
const MSK_OFFSET_MS = 3 * 3600_000;
const RETENTION_DAYS = 90;
const INTENT_TTL_MS = 2 * 3600_000;
const MAX_PENDING_INTENTS = 2_000;
const MAX_SEEN_OPERATIONS = 5_000;
const MAX_VIEWERS_PER_DAY_CHANNEL = 10_000;
const FLUSH_DELAY_MS = 30_000;
const MAX_DEFER_MS = 120_000;

const MIN_EXPERIMENT_IMPRESSIONS_PER_ARM = 2_000;
const MIN_EXPERIMENT_CONFIRMED_PER_ARM = 30;

const ALLOWED_EVENTS = new Set([
  'cta_impression',
  'cta_click',
  'form_impression',
  'amount_select',
]);

const ALLOWED_CHANNELS = new Set([
  'web',
  'android_direct',
  'android_tv',
  'tg',
  'unknown',
]);

const ALLOWED_PLACEMENTS = new Set([
  'home',
  'hero',
  'title',
  'profile',
  'footer',
  'header',
  'player_end',
  'support_page',
  'plus_hub',
  'dialog',
  'tv_qr',
  'unknown',
]);

const ALLOWED_SELECTION_SOURCES = new Set([
  'preset',
  'custom',
  'default',
  'query',
  'unknown',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const storeCache = new Map();

function saveDelayMs() {
  const raw = process.env.ANIPULSE_DONATE_FUNNEL_WRITE_DELAY_MS ?? process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return FLUSH_DELAY_MS;
}

function dayKeyMsk(ts = Date.now()) {
  return new Date(ts + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

function normalizeChannel(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'android' || v === 'direct') return 'android_direct';
  if (v === 'tv' || v === 'tv_qr' || v === 'qr') return 'android_tv';
  if (v === 'telegram') return 'tg';
  return ALLOWED_CHANNELS.has(v) ? v : 'unknown';
}

function normalizePlacement(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return ALLOWED_PLACEMENTS.has(v) ? v : 'unknown';
}

function normalizeSelectionSource(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return ALLOWED_SELECTION_SOURCES.has(v) ? v : 'unknown';
}

function normalizeIntentId(raw) {
  const v = String(raw || '').trim();
  if (!v || FORBIDDEN_KEYS.has(v)) return null;
  return /^[a-zA-Z0-9_-]{4,40}$/.test(v) ? v : null;
}

function hashViewerId(raw) {
  const v = String(raw || '').trim();
  if (v.length < 4 || v.length > 128) return null;
  return crypto.createHash('sha256').update(v, 'utf8').digest('hex').slice(0, 16);
}

function generateIntentId() {
  return `i_${crypto.randomBytes(6).toString('hex')}`;
}

function emptyChannelBucket() {
  return {
    ctaImpressions: 0,
    uniqueCtaViewers: 0,
    ctaClicks: 0,
    formImpressions: 0,
    uniqueFormViewers: 0,
    amountSelects: 0,
    checkoutStarts: 0,
    confirmedPayments: 0,
    statusGrants: 0,
    repeatPayments: 0,
    guestPayments: 0,
    belowThresholdPayments: 0,
    confirmedRub: 0,
  };
}

function emptyDay() {
  return {
    ctaImpressions: 0,
    ctaClicks: 0,
    formImpressions: 0,
    amountSelects: 0,
    checkoutStarts: 0,
    confirmedPayments: 0,
    statusGrants: 0,
    repeatPayments: 0,
    guestPayments: 0,
    belowThresholdPayments: 0,
    ambiguousAttributions: 0,
    confirmedRub: 0,
    byChannel: {},
    byPlacement: {},
    byAmount: {},
    bySelectionSource: {},
    ctaViewers: {},
    formViewers: {},
  };
}

function emptyStore() {
  return {
    days: {},
    seenOperations: {},
    pendingIntents: {},
  };
}

function loadStore(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyStore();
    return {
      days: raw.days && typeof raw.days === 'object' && !Array.isArray(raw.days) ? raw.days : {},
      seenOperations: raw.seenOperations && typeof raw.seenOperations === 'object' && !Array.isArray(raw.seenOperations) ? raw.seenOperations : {},
      pendingIntents: raw.pendingIntents && typeof raw.pendingIntents === 'object' && !Array.isArray(raw.pendingIntents) ? raw.pendingIntents : {},
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') return emptyStore();
    return emptyStore();
  }
}

function saveSync(file, store) {
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function getEntry(file) {
  const key = path.resolve(String(file));
  let entry = storeCache.get(key);
  if (!entry) {
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(key).mtimeMs; } catch (_) {}
    entry = {
      store: loadStore(key),
      dirty: false,
      dirtySince: 0,
      timer: null,
      mtimeMs,
    };
    storeCache.set(key, entry);
    return entry;
  }
  if (!entry.dirty) {
    try {
      const stat = fs.statSync(key);
      if (stat.mtimeMs !== entry.mtimeMs) {
        entry.store = loadStore(key);
        entry.mtimeMs = stat.mtimeMs;
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        entry.store = emptyStore();
        entry.mtimeMs = 0;
      }
    }
  }
  return entry;
}

function scheduleFlush(file, entry, immediate = false) {
  const key = path.resolve(String(file));
  const delay = immediate ? 0 : saveDelayMs();
  const now = Date.now();
  if (!entry.dirty) entry.dirtySince = now;
  entry.dirty = true;
  if (delay === 0 || now - entry.dirtySince >= MAX_DEFER_MS) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    saveSync(key, entry.store);
    entry.dirty = false;
    entry.dirtySince = 0;
    try { entry.mtimeMs = fs.statSync(key).mtimeMs; } catch (_) {}
    return;
  }
  if (!entry.timer) {
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (!entry.dirty) return;
      try {
        saveSync(key, entry.store);
        entry.dirty = false;
        entry.dirtySince = 0;
        try { entry.mtimeMs = fs.statSync(key).mtimeMs; } catch (_) {}
      } catch (e) {
        console.error('[donate-funnel] flush error:', e && e.message);
      }
    }, delay);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
  }
}

function flushAll() {
  for (const [key, entry] of storeCache.entries()) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (!entry.dirty) continue;
    try {
      saveSync(key, entry.store);
      entry.dirty = false;
      entry.dirtySince = 0;
      try { entry.mtimeMs = fs.statSync(key).mtimeMs; } catch (_) {}
    } catch (_) {}
  }
}

function pruneStore(store, nowMs) {
  const minDay = dayKeyMsk(nowMs - RETENTION_DAYS * DAY_MS);
  for (const dk of Object.keys(store.days)) {
    if (dk < minDay) delete store.days[dk];
  }
  for (const [k, v] of Object.entries(store.pendingIntents)) {
    if (!v || (nowMs - Number(v.at || 0)) > INTENT_TTL_MS) {
      delete store.pendingIntents[k];
    }
  }
  const pendingKeys = Object.keys(store.pendingIntents);
  if (pendingKeys.length > MAX_PENDING_INTENTS) {
    pendingKeys
      .sort((a, b) => Number(store.pendingIntents[a]?.at || 0) - Number(store.pendingIntents[b]?.at || 0))
      .slice(0, pendingKeys.length - MAX_PENDING_INTENTS)
      .forEach(k => delete store.pendingIntents[k]);
  }
  const seenKeys = Object.keys(store.seenOperations);
  if (seenKeys.length > MAX_SEEN_OPERATIONS) {
    seenKeys
      .sort((a, b) => Number(store.seenOperations[a]?.at || 0) - Number(store.seenOperations[b]?.at || 0))
      .slice(0, seenKeys.length - MAX_SEEN_OPERATIONS)
      .forEach(k => delete store.seenOperations[k]);
  }
}

function getOrCreateDay(store, dk) {
  if (FORBIDDEN_KEYS.has(dk)) return null;
  if (!store.days[dk] || typeof store.days[dk] !== 'object') {
    store.days[dk] = emptyDay();
  }
  const d = store.days[dk];
  if (!d.byChannel || typeof d.byChannel !== 'object') d.byChannel = {};
  if (!d.byPlacement || typeof d.byPlacement !== 'object') d.byPlacement = {};
  if (!d.byAmount || typeof d.byAmount !== 'object') d.byAmount = {};
  if (!d.bySelectionSource || typeof d.bySelectionSource !== 'object') d.bySelectionSource = {};
  if (!d.ctaViewers || typeof d.ctaViewers !== 'object') d.ctaViewers = {};
  if (!d.formViewers || typeof d.formViewers !== 'object') d.formViewers = {};
  if (typeof d.ambiguousAttributions !== 'number') d.ambiguousAttributions = 0;
  return d;
}

function getOrCreateChannel(day, ch) {
  if (!day.byChannel[ch]) day.byChannel[ch] = emptyChannelBucket();
  return day.byChannel[ch];
}

function getOrCreatePlacement(day, pl) {
  if (!day.byPlacement[pl]) {
    day.byPlacement[pl] = {
      ctaImpressions: 0,
      ctaClicks: 0,
      formImpressions: 0,
      checkoutStarts: 0,
      confirmedPayments: 0,
      confirmedRub: 0,
    };
  }
  return day.byPlacement[pl];
}

function addViewerHash(map, channel, viewerHash) {
  if (!viewerHash || FORBIDDEN_KEYS.has(channel)) return;
  if (!Array.isArray(map[channel])) map[channel] = [];
  const list = map[channel];
  if (list.length >= MAX_VIEWERS_PER_DAY_CHANNEL) return;
  if (!list.includes(viewerHash)) list.push(viewerHash);
}

function amountBucket(rub) {
  const n = Math.round(Number(rub) || 0);
  if (n <= 0) return 'invalid';
  if (n < 50) return '10_49';
  if (n === 199) return '199';
  if (n === 499) return '499';
  if (n === 899) return '899';
  if (n === 1490) return '1490';
  if (n < 199) return '50_198';
  if (n < 499) return '200_498';
  return '500_plus';
}

function intentUserId(key, intent) {
  const explicit = Number(intent && intent.userId);
  if (Number.isSafeInteger(explicit) && explicit > 0) return explicit;
  const legacyMatch = String(key || '').match(/^u:(\d+)$/);
  if (legacyMatch) {
    const parsed = Number(legacyMatch[1]);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Записывает клиентское событие воронки (`cta_impression`, `cta_click`, `form_impression`, `amount_select`).
 */
function recordEvent(file, payload, nowMs = Date.now()) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  const ev = String(payload.event || '').trim().toLowerCase();
  if (!ALLOWED_EVENTS.has(ev)) {
    return { ok: false, reason: 'invalid_event' };
  }
  const channel = normalizeChannel(payload.channel);
  const placement = normalizePlacement(payload.placement);
  const viewerHash = hashViewerId(payload.viewerId ?? payload.sessionId);
  const entry = getEntry(file);
  const dk = dayKeyMsk(nowMs);
  const day = getOrCreateDay(entry.store, dk);
  const ch = getOrCreateChannel(day, channel);
  const pl = getOrCreatePlacement(day, placement);

  if (ev === 'cta_impression') {
    day.ctaImpressions += 1;
    ch.ctaImpressions += 1;
    pl.ctaImpressions += 1;
    if (viewerHash) addViewerHash(day.ctaViewers, channel, viewerHash);
  } else if (ev === 'cta_click') {
    day.ctaClicks += 1;
    ch.ctaClicks += 1;
    pl.ctaClicks += 1;
  } else if (ev === 'form_impression') {
    day.formImpressions += 1;
    ch.formImpressions += 1;
    pl.formImpressions += 1;
    if (viewerHash) addViewerHash(day.formViewers, channel, viewerHash);
  } else if (ev === 'amount_select') {
    day.amountSelects += 1;
    ch.amountSelects += 1;
    const bucket = amountBucket(payload.amountRub);
    day.byAmount[bucket] = (day.byAmount[bucket] || 0) + 1;
    if (payload.selectionSource !== undefined) {
      const sel = normalizeSelectionSource(payload.selectionSource);
      day.bySelectionSource[sel] = (day.bySelectionSource[sel] || 0) + 1;
    }
  }

  pruneStore(entry.store, nowMs);
  scheduleFlush(file, entry, false);
  return { ok: true, event: ev, channel, placement };
}

/**
 * Серверная фиксация перехода в чекаут (`/alapi/donate/pay`).
 * Сохраняет независимое короткоживущее намерение (`intentId`, `userId`, `channel`,
 * `placement`, `amountRub`, `at`) без перезаписи других открытых намерений аккаунта.
 */
function recordCheckout(file, {
  intentId = null,
  channel = 'unknown',
  placement = 'support_page',
  userId = 0,
  amountRub = 0,
  viewerId = null,
  selectionSource = null,
  nowMs = Date.now(),
} = {}) {
  const safeChannel = normalizeChannel(channel);
  const safePlacement = normalizePlacement(placement);
  const safeRub = Math.max(0, Math.round(Number(amountRub) || 0));
  const entry = getEntry(file);
  const dk = dayKeyMsk(nowMs);
  const day = getOrCreateDay(entry.store, dk);
  const ch = getOrCreateChannel(day, safeChannel);
  const pl = getOrCreatePlacement(day, safePlacement);

  day.checkoutStarts += 1;
  ch.checkoutStarts += 1;
  pl.checkoutStarts += 1;

  const uid = Number(userId);
  const hasUid = Number.isSafeInteger(uid) && uid > 0;
  let resolvedIntentId = normalizeIntentId(intentId) || generateIntentId();
  while (!intentId && Object.hasOwn(entry.store.pendingIntents, resolvedIntentId)) {
    resolvedIntentId = generateIntentId();
  }

  entry.store.pendingIntents[resolvedIntentId] = {
    intentId: resolvedIntentId,
    at: nowMs,
    userId: hasUid ? uid : null,
    channel: safeChannel,
    placement: safePlacement,
    amountRub: safeRub,
    viewerHash: hashViewerId(viewerId),
    selectionSource: selectionSource ? normalizeSelectionSource(selectionSource) : null,
  };

  pruneStore(entry.store, nowMs);
  scheduleFlush(file, entry, false);
  return {
    ok: true,
    intentId: resolvedIntentId,
    channel: safeChannel,
    placement: safePlacement,
  };
}

/**
 * Серверная фиксация подтверждённой оплаты (вебхук ЮMoney).
 * - Идемпотентна по `operationId`.
 * - Сначала сопоставляет по явному `intentId` (включая гостевые переходы и ТВ QR).
 * - Без `intentId` сопоставляет по `(userId, amountRub)` среди активных намерений:
 *   однозначное совпадение атрибутируется к каналу, несовпадение суммы или конфликт
 *   разных каналов на одну сумму относится к `unknown`.
 */
function recordConfirmation(file, {
  operationId,
  intentId = null,
  userId = null,
  amountRub = 0,
  statusGranted = false,
  isRepeat = false,
  channel = null,
  placement = null,
  nowMs = Date.now(),
} = {}) {
  const opId = String(operationId || '').trim();
  if (!opId || FORBIDDEN_KEYS.has(opId)) {
    return { ok: false, duplicate: false, reason: 'missing_operation_id' };
  }
  const entry = getEntry(file);
  if (Object.hasOwn(entry.store.seenOperations, opId)) {
    return { ok: true, duplicate: true };
  }

  const uid = Number(userId);
  const hasUid = Number.isSafeInteger(uid) && uid > 0;
  const safeRub = Math.max(0, Math.round(Number(amountRub) || 0));
  const safeIntentId = normalizeIntentId(intentId);

  let resolvedChannel = channel ? normalizeChannel(channel) : null;
  let resolvedPlacement = placement ? normalizePlacement(placement) : null;
  let ambiguous = false;

  const isFresh = (intent) => Boolean(intent && (nowMs - Number(intent.at || 0)) <= INTENT_TTL_MS && (nowMs - Number(intent.at || 0)) >= -60_000);

  // 1. Точное совпадение по intentId (работает и для гостей, и для кросс-устройств).
  let matchedByIntentId = false;
  if (safeIntentId && Object.hasOwn(entry.store.pendingIntents, safeIntentId)) {
    const intent = entry.store.pendingIntents[safeIntentId];
    const iUid = intentUserId(safeIntentId, intent);
    const uidCompatible = !hasUid || !iUid || iUid === uid;
    if (isFresh(intent) && uidCompatible) {
      if (!resolvedChannel || resolvedChannel === 'unknown') resolvedChannel = normalizeChannel(intent.channel);
      if (!resolvedPlacement || resolvedPlacement === 'unknown') resolvedPlacement = normalizePlacement(intent.placement);
      delete entry.store.pendingIntents[safeIntentId];
      matchedByIntentId = true;
    }
  }

  // 2. Сопоставление по (userId, amountRub) среди всех активных намерений пользователя.
  if (!matchedByIntentId && hasUid && (!resolvedChannel || resolvedChannel === 'unknown')) {
    const userIntents = [];
    for (const [k, intent] of Object.entries(entry.store.pendingIntents)) {
      if (!isFresh(intent)) continue;
      if (intentUserId(k, intent) !== uid) continue;
      userIntents.push({ key: k, intent });
    }

    if (userIntents.length > 0 && safeRub > 0) {
      let matches = userIntents.filter(({ intent }) => Math.round(Number(intent.amountRub) || 0) === safeRub);
      // Если точного совпадения нет — допускаем небольшую комиссию ЮMoney (<= 3.5% вниз, без смешения разных тарифов).
      if (matches.length === 0) {
        matches = userIntents.filter(({ intent }) => {
          const expected = Math.round(Number(intent.amountRub) || 0);
          if (expected <= safeRub) return false;
          const maxFee = Math.max(2, Math.ceil(expected * 0.035));
          return (expected - safeRub) <= maxFee;
        });
      }

      if (matches.length === 1) {
        const chosen = matches[0];
        resolvedChannel = normalizeChannel(chosen.intent.channel);
        if (!resolvedPlacement || resolvedPlacement === 'unknown') {
          resolvedPlacement = normalizePlacement(chosen.intent.placement);
        }
        delete entry.store.pendingIntents[chosen.key];
      } else if (matches.length > 1) {
        const distinctChannels = new Set(matches.map(({ intent }) => normalizeChannel(intent.channel)));
        if (distinctChannels.size === 1) {
          const singleChannel = [...distinctChannels][0];
          const distinctPlacements = new Set(matches.map(({ intent }) => normalizePlacement(intent.placement)));
          resolvedChannel = singleChannel;
          if (!resolvedPlacement || resolvedPlacement === 'unknown') {
            resolvedPlacement = distinctPlacements.size === 1 ? [...distinctPlacements][0] : 'unknown';
          }
          // Потребляем самое свежее намерение этого канала, остальные остаются для возможной оплаты/отмены.
          matches.sort((a, b) => Number(b.intent.at || 0) - Number(a.intent.at || 0));
          delete entry.store.pendingIntents[matches[0].key];
        } else {
          // Несколько открытых чекаутов в разных каналах на ту же сумму -> честно относим к unknown.
          ambiguous = true;
          resolvedChannel = 'unknown';
          resolvedPlacement = 'unknown';
        }
      }
    }
  }

  if (!resolvedChannel) resolvedChannel = 'unknown';
  if (!resolvedPlacement) resolvedPlacement = 'unknown';

  const dk = dayKeyMsk(nowMs);
  const day = getOrCreateDay(entry.store, dk);
  const ch = getOrCreateChannel(day, resolvedChannel);
  const pl = getOrCreatePlacement(day, resolvedPlacement);

  day.confirmedPayments += 1;
  day.confirmedRub += safeRub;
  ch.confirmedPayments += 1;
  ch.confirmedRub += safeRub;
  pl.confirmedPayments += 1;
  pl.confirmedRub += safeRub;
  if (ambiguous) {
    day.ambiguousAttributions = (Number(day.ambiguousAttributions) || 0) + 1;
  }

  if (statusGranted) {
    day.statusGrants += 1;
    ch.statusGrants += 1;
  }
  if (isRepeat) {
    day.repeatPayments += 1;
    ch.repeatPayments += 1;
  }
  if (!hasUid) {
    day.guestPayments += 1;
    ch.guestPayments += 1;
  } else if (!statusGranted) {
    day.belowThresholdPayments += 1;
    ch.belowThresholdPayments += 1;
  }

  entry.store.seenOperations[opId] = {
    at: nowMs,
    channel: resolvedChannel,
    amountRub: safeRub,
    ambiguous,
  };

  pruneStore(entry.store, nowMs);
  // Подтверждение оплаты сбрасываем сразу для гарантии идемпотентности после рестарта.
  scheduleFlush(file, entry, true);
  return {
    ok: true,
    duplicate: false,
    ambiguous,
    channel: resolvedChannel,
    placement: resolvedPlacement,
    confirmedRub: safeRub,
  };
}

function pct(part, total) {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : null;
}

function rubPer1000(rub, denominator) {
  return denominator > 0 ? Math.round((rub / denominator) * 1000 * 10) / 10 : null;
}

/**
 * Оценка готовности выборки для A/B-эксперимента 199/499 (80% power, MDE ~20%).
 * Эксперимент разрешён только при достижении порога по показам формы И подтверждённым оплатам.
 */
function evaluateExperiment199vs499(formImpressions, confirmedPayments) {
  const reqImpr = MIN_EXPERIMENT_IMPRESSIONS_PER_ARM * 2;
  const reqPaid = MIN_EXPERIMENT_CONFIRMED_PER_ARM * 2;
  const ready = formImpressions >= reqImpr && confirmedPayments >= reqPaid;
  return {
    ready,
    active: false,
    minImpressionsPerArm: MIN_EXPERIMENT_IMPRESSIONS_PER_ARM,
    minConfirmedPaymentsPerArm: MIN_EXPERIMENT_CONFIRMED_PER_ARM,
    requiredFormImpressionsTotal: reqImpr,
    requiredConfirmedPaymentsTotal: reqPaid,
    currentFormImpressions: formImpressions,
    currentConfirmedPayments: confirmedPayments,
    reason: ready
      ? 'sample_size_reached_ready_for_manual_enable'
      : 'insufficient_sample_size_hold_experiment',
  };
}

/**
 * Сводка воронки за окно `windowDays` (по умолчанию 30 дней МСК).
 * Показатели на 1 000 показов и уникальных зрителей считаются строго по каналам,
 * у которых есть измеренные показы формы в том же окне (`matchedCohort`), и отдельно по каждому каналу.
 */
function summary(file, { nowMs = Date.now(), windowDays = 30 } = {}) {
  const entry = getEntry(file);
  const store = entry.store;
  const minDay = dayKeyMsk(nowMs - (Math.max(1, windowDays) - 1) * DAY_MS);

  const totals = emptyChannelBucket();
  let ambiguousAttributions = 0;
  const byChannelRaw = {};
  const byPlacement = {};
  const byAmount = {};
  const bySelectionSource = {};

  const totalCtaViewers = new Set();
  const totalFormViewers = new Set();
  const channelCtaViewers = {};
  const channelFormViewers = {};

  const sumKeys = [
    'ctaImpressions',
    'ctaClicks',
    'formImpressions',
    'amountSelects',
    'checkoutStarts',
    'confirmedPayments',
    'statusGrants',
    'repeatPayments',
    'guestPayments',
    'belowThresholdPayments',
    'confirmedRub',
  ];

  for (const [dk, day] of Object.entries(store.days)) {
    if (dk < minDay || !day || typeof day !== 'object') continue;
    for (const k of sumKeys) {
      totals[k] += Number(day[k] || 0);
    }
    ambiguousAttributions += Number(day.ambiguousAttributions || 0);

    for (const [chName, chVal] of Object.entries(day.byChannel || {})) {
      if (!byChannelRaw[chName]) byChannelRaw[chName] = emptyChannelBucket();
      const dst = byChannelRaw[chName];
      for (const k of sumKeys) {
        dst[k] += Number(chVal?.[k] || 0);
      }
    }
    for (const [chName, hashes] of Object.entries(day.ctaViewers || {})) {
      if (!Array.isArray(hashes)) continue;
      if (!channelCtaViewers[chName]) channelCtaViewers[chName] = new Set();
      for (const h of hashes) {
        if (typeof h !== 'string') continue;
        channelCtaViewers[chName].add(h);
        totalCtaViewers.add(h);
      }
    }
    for (const [chName, hashes] of Object.entries(day.formViewers || {})) {
      if (!Array.isArray(hashes)) continue;
      if (!channelFormViewers[chName]) channelFormViewers[chName] = new Set();
      for (const h of hashes) {
        if (typeof h !== 'string') continue;
        channelFormViewers[chName].add(h);
        totalFormViewers.add(h);
      }
    }
    for (const [plName, plVal] of Object.entries(day.byPlacement || {})) {
      if (!byPlacement[plName]) {
        byPlacement[plName] = {
          ctaImpressions: 0,
          ctaClicks: 0,
          formImpressions: 0,
          checkoutStarts: 0,
          confirmedPayments: 0,
          confirmedRub: 0,
        };
      }
      const dst = byPlacement[plName];
      for (const k of Object.keys(dst)) {
        dst[k] += Number(plVal?.[k] || 0);
      }
    }
    for (const [amtKey, count] of Object.entries(day.byAmount || {})) {
      byAmount[amtKey] = (byAmount[amtKey] || 0) + Number(count || 0);
    }
    for (const [selKey, count] of Object.entries(day.bySelectionSource || {})) {
      bySelectionSource[selKey] = (bySelectionSource[selKey] || 0) + Number(count || 0);
    }
  }

  totals.uniqueCtaViewers = totalCtaViewers.size;
  totals.uniqueFormViewers = totalFormViewers.size;

  const byChannel = {};
  const measurableChannels = [];
  let matchedCtaClicks = 0;
  let matchedFormImpressions = 0;
  let matchedCheckoutStarts = 0;
  let matchedConfirmedPayments = 0;
  let matchedConfirmedRub = 0;
  const matchedFormViewerSet = new Set();

  for (const [chName, bucket] of Object.entries(byChannelRaw)) {
    const chCtaSet = channelCtaViewers[chName];
    const chFormSet = channelFormViewers[chName];
    bucket.uniqueCtaViewers = chCtaSet ? chCtaSet.size : 0;
    bucket.uniqueFormViewers = chFormSet ? chFormSet.size : 0;

    const measurable = chName !== 'unknown' && bucket.formImpressions > 0;
    if (measurable) {
      measurableChannels.push(chName);
      matchedCtaClicks += bucket.ctaClicks;
      matchedFormImpressions += bucket.formImpressions;
      matchedCheckoutStarts += bucket.checkoutStarts;
      matchedConfirmedPayments += bucket.confirmedPayments;
      matchedConfirmedRub += bucket.confirmedRub;
      if (chFormSet) {
        for (const h of chFormSet) matchedFormViewerSet.add(h);
      }
    }

    byChannel[chName] = {
      ...bucket,
      measurable,
      confirmedRubPer1000Impressions: rubPer1000(bucket.confirmedRub, bucket.formImpressions),
      confirmedRubPer1000UniqueViewers: rubPer1000(bucket.confirmedRub, bucket.uniqueFormViewers),
      rates: {
        ctaClickToFormPct: pct(bucket.formImpressions, bucket.ctaClicks),
        formToCheckoutPct: pct(bucket.checkoutStarts, bucket.formImpressions),
        checkoutToConfirmPct: pct(bucket.confirmedPayments, bucket.checkoutStarts),
        confirmToGrantPct: pct(bucket.statusGrants, bucket.confirmedPayments),
        repeatSharePct: pct(bucket.repeatPayments, bucket.confirmedPayments),
      },
    };
  }

  const matchedUniqueFormViewers = matchedFormViewerSet.size;
  const unknownBucket = byChannel.unknown || emptyChannelBucket();
  // Главная метрика считается строго по согласованным измеряемым каналам (с показами формы в окне).
  const confirmedRubPer1000Impressions = rubPer1000(matchedConfirmedRub, matchedFormImpressions);
  const confirmedRubPer1000UniqueViewers = rubPer1000(matchedConfirmedRub, matchedUniqueFormViewers);

  return {
    windowDays,
    timezone: 'Europe/Moscow',
    funnel: totals,
    confirmedRubPer1000Impressions,
    confirmedRubPer1000UniqueViewers,
    matchedCohort: {
      channels: measurableChannels.sort(),
      formImpressions: matchedFormImpressions,
      uniqueFormViewers: matchedUniqueFormViewers,
      checkoutStarts: matchedCheckoutStarts,
      confirmedPayments: matchedConfirmedPayments,
      confirmedRub: matchedConfirmedRub,
      unmatchedConfirmedPayments: totals.confirmedPayments - matchedConfirmedPayments,
      unmatchedConfirmedRub: totals.confirmedRub - matchedConfirmedRub,
      confirmedRubPer1000Impressions,
      confirmedRubPer1000UniqueViewers,
    },
    unknownChannelPayments: unknownBucket.confirmedPayments,
    unknownChannelRub: unknownBucket.confirmedRub,
    unknownChannelSharePct: pct(unknownBucket.confirmedPayments, totals.confirmedPayments),
    ambiguousAttributions,
    rates: {
      ctaClickToFormPct: pct(matchedFormImpressions, matchedCtaClicks),
      formToCheckoutPct: pct(matchedCheckoutStarts, matchedFormImpressions),
      checkoutToConfirmPct: pct(totals.confirmedPayments, totals.checkoutStarts),
      confirmToGrantPct: pct(totals.statusGrants, totals.confirmedPayments),
      repeatSharePct: pct(totals.repeatPayments, totals.confirmedPayments),
    },
    byChannel,
    byPlacement,
    byAmount,
    bySelectionSource,
    experiment199vs499Readiness: evaluateExperiment199vs499(
      matchedFormImpressions,
      matchedConfirmedPayments,
    ),
  };
}

module.exports = {
  ALLOWED_EVENTS,
  ALLOWED_CHANNELS,
  ALLOWED_PLACEMENTS,
  ALLOWED_SELECTION_SOURCES,
  INTENT_TTL_MS,
  MIN_EXPERIMENT_IMPRESSIONS_PER_ARM,
  MIN_EXPERIMENT_CONFIRMED_PER_ARM,
  normalizeChannel,
  normalizePlacement,
  normalizeSelectionSource,
  normalizeIntentId,
  hashViewerId,
  recordEvent,
  recordCheckout,
  recordConfirmation,
  evaluateExperiment199vs499,
  summary,
  flushAll,
};
