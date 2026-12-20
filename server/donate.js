// Двухконтурная поддержка AniPulse:
// 1) Подписка AniPulse Plus (PULSE+): 100 ₽/мес, 270 ₽/3 мес, 990 ₽/год — темы, OLED, баннер,
//    импорт Shikimori, цветокор плеера, закладки моментов, ТГ-пуши по озвучкам и тег в @anipulsetv.
// 2) Добровольный донат «Хранитель серверов»: свободная сумма, от 500 ₽ суммарно — несгораемый
//    орден «Хранитель» (от 1 500 ₽ — «Старший Хранитель»), доска меценатов на Главной.
// Поддерживает вебхуки ЮMoney (HMAC-SHA256 `sign` и фолбэк SHA-1) с заделом под СБП-провайдеров.

const crypto = require('crypto');

const DAY_MS = 24 * 3600 * 1000;
const GRACE_DAYS = 5;
const GRACE_MS = GRACE_DAYS * DAY_MS;
const EXPIRY_REMINDER_DAYS = 3;
const EXPIRY_REMINDER_MS = EXPIRY_REMINDER_DAYS * DAY_MS;

const SUPPORTER_FRAMES = ['none', 'sakura', 'kitsune', 'neon', 'crimson', 'frost'];
const ACCENT_THEMES = ['default', 'oled', 'kitsune', 'neon', 'sakura', 'crimson', 'emerald'];
const BANNER_PRESETS = ['none', 'tokyo', 'shrine', 'cyber', 'sakura', 'cosmos', 'moon', 'custom'];
const DEFAULT_FRAME = 'kitsune';

const MIN_SUPPORTER_RUB = 50;
const PATRON_PERMANENT_RUB = 500;
const PATRON_BONUS_PLUS_RUB = 500;
const PATRON_BONUS_PLUS_DAYS = 30;
const LEGEND_TIER_RUB = 1000;
const DEFAULT_MONTHLY_GOAL_RUB = 3000;
const MONTHLY_COUNT_THRESHOLD = 5;

const PLUS_PLANS = Object.freeze({
  plus1m: Object.freeze({ id: 'plus1m', label: '1 месяц', rub: 100, minRub: 95, days: 30, months: 1 }),
  plus3m: Object.freeze({ id: 'plus3m', label: '3 месяца', rub: 270, minRub: 255, days: 90, months: 3 }),
  plus1y: Object.freeze({ id: 'plus1y', label: '1 год', rub: 990, minRub: 950, days: 365, months: 12 }),
});

const STRETCH_GOALS = Object.freeze([
  Object.freeze({ stage: 1, rub: 3000, title: 'Базовые серверы и бэкапы' }),
  Object.freeze({ stage: 2, rub: 6000, title: 'Зарубежный HLS-канал и зеркало для VPN' }),
  Object.freeze({ stage: 3, rub: 10000, title: 'Кэш 1080p и фонд разработки' }),
]);

const RU_MONTHS_NOMINATIVE = [
  'январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь',
];

function normalizePlusPlan(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PLUS_PLANS, key) ? PLUS_PLANS[key] : null;
}

function normalizeSupporterFrame(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return SUPPORTER_FRAMES.includes(s) ? s : null;
}

function normalizeAccentTheme(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return ACCENT_THEMES.includes(s) ? s : null;
}

function normalizeBannerPreset(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return BANNER_PRESETS.includes(s) ? s : null;
}

function effectivePlusUntil(user) {
  if (!user) return 0;
  return Math.max(Number(user.plusUntil) || 0, Number(user.supporterUntil) || 0);
}

function effectivePatronTotalRub(user) {
  if (!user) return 0;
  return Math.max(Number(user.patronTotalRub) || 0, Number(user.supporterTotalRub) || 0);
}

function isPatronActive(user, nowMs = Date.now()) {
  if (!user) return false;
  if (user.patronRevoked) return false;
  if (user.patronPermanent) return true;
  if (user.supporterTier === 'legend' || user.patronTier === 'legend') return true;
  if (effectivePatronTotalRub(user) >= PATRON_PERMANENT_RUB) return true;
  // Обратная совместимость: действующие «Хранители» с активным supporterUntil до миграции
  // остаются меценатами, если статус не был явно отозван.
  const legacyUntil = Number(user.supporterUntil) || 0;
  return legacyUntil > nowMs;
}

function patronTierForUser(user, patronActive) {
  if (!patronActive || !user) return null;
  if (user.patronTier === 'legend' || user.supporterTier === 'legend') return 'legend';
  return effectivePatronTotalRub(user) >= LEGEND_TIER_RUB ? 'legend' : 'keeper';
}

function supporterTierForUser(user, active, nowMs = Date.now()) {
  if (!active || !user) return null;
  const patronActive = isPatronActive(user, nowMs);
  if (patronActive) return patronTierForUser(user, true);
  if (effectivePlusUntil(user) > nowMs) return 'plus';
  return 'keeper';
}

function plusMonthsCount(user, nowMs = Date.now()) {
  if (!user) return 0;
  const until = effectivePlusUntil(user);
  const inGrace = until > 0 && (nowMs - until) <= GRACE_MS;
  if (until <= nowMs && !inGrace) return 0;
  const stored = Number(user.plusMonthsStreak) || 0;
  if (stored > 0) return stored;
  const since = Number(user.plusSince || user.supporterSince) || 0;
  if (since > 0 && nowMs >= since) {
    return Math.max(1, Math.floor((nowMs - since) / (30 * DAY_MS)) + 1);
  }
  return 1;
}

function telegramTagForStatus({ plusActive, patronActive }) {
  if (plusActive && patronActive) return 'PULSE+ Хранитель'; // ровно 16 символов (лимит Telegram)
  if (plusActive) return 'PULSE+';
  if (patronActive) return 'Хранитель';
  return '';
}

function moscowMonthBounds(nowMs = Date.now()) {
  const mskOffsetMs = 3 * 3600 * 1000;
  const mskDate = new Date(nowMs + mskOffsetMs);
  const year = mskDate.getUTCFullYear();
  const month = mskDate.getUTCMonth();
  const startMs = Date.UTC(year, month, 1, 0, 0, 0) - mskOffsetMs;
  const endMs = Date.UTC(year, month + 1, 1, 0, 0, 0) - mskOffsetMs;
  return { startMs, endMs, label: RU_MONTHS_NOMINATIVE[month] || '' };
}

/**
 * Извлекает ID аккаунта AniPulse из метки перевода ЮMoney (`ap_<userId>` или `ap_<userId>_<suffix>`).
 */
function parseDonateLabel(label) {
  const m = String(label || '').trim().match(/^ap_(\d{1,12})(?:_[a-zA-Z0-9_-]{1,32})?$/);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Разбирает назначение платежа из метки `ap_<userId>[_<suffix>]`:
 * - `plus1m` / `plus3m` / `plus1y` -> подписка AniPulse Plus
 * - `don` -> добровольный донат «Хранитель серверов»
 * - прочее (`ap_42`, `ap_42_web`) -> обратная совместимость (legacy)
 */
function parseDonateLabelMeta(label) {
  const raw = String(label || '').trim();
  const m = raw.match(/^ap_(\d{1,12})(?:_([a-zA-Z0-9_-]{1,32}))?$/);
  if (!m) return { userId: null, kind: 'unknown', planId: null };
  const userId = Number(m[1]);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    return { userId: null, kind: 'unknown', planId: null };
  }
  const suffix = String(m[2] || '').toLowerCase();
  const plan = normalizePlusPlan(suffix);
  if (plan) return { userId, kind: 'plus', planId: plan.id };
  if (suffix === 'don' || suffix === 'patron') return { userId, kind: 'patron', planId: null };
  return { userId, kind: 'legacy', planId: null };
}

/**
 * Срок действия статуса в днях по сумме (обратная совместимость и фолбэк при несовпадении суммы):
 * от 50 ₽ — минимум 30 дней; 100 ₽ = 30 дней, 250 ₽ = 75 дней, 500 ₽ = 150 дней, 1200 ₽+ = 365 дней.
 */
function supporterDaysForAmount(amountRub) {
  const amount = Number(amountRub);
  if (!Number.isFinite(amount) || amount < MIN_SUPPORTER_RUB) return 0;
  return Math.max(30, Math.min(365, Math.round((amount / 100) * 30)));
}

function encodeRfc3986(value) {
  return encodeURIComponent(String(value ?? ''))
    .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * Вычисляет официальную подпись ЮMoney `sign` (HMAC-SHA256 HEX, RFC 3986,
 * все параметры уведомления кроме `sign`, отсортированные по ключам A-Z).
 */
function computeYooMoneySign(params, secret) {
  const keys = Object.keys(params || {})
    .filter(k => k !== 'sign')
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const dataString = keys.map(k => `${k}=${encodeRfc3986(params[k])}`).join('&');
  return crypto
    .createHmac('sha256', String(secret).trim())
    .update(dataString, 'utf8')
    .digest('hex');
}

/**
 * Проверяет подпись HTTP-уведомления ЮMoney:
 * 1) Актуальный стандарт с 2026 года — `sign` (HMAC-SHA256, 64 hex-символа).
 * 2) Устаревший фолбэк — `sha1_hash` (SHA-1, 40 hex-символов), если `sign` не передан.
 */
function verifyYooMoneyNotification(params, secret) {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    return { ok: false, reason: 'secret_not_configured' };
  }
  if (!params || typeof params !== 'object') {
    return { ok: false, reason: 'empty_params' };
  }

  const providedSign = String(params.sign || '').trim().toLowerCase();
  if (providedSign) {
    if (!/^[a-f0-9]{64}$/.test(providedSign)) {
      return { ok: false, reason: 'bad_sign_format' };
    }
    const expectedSign = computeYooMoneySign(params, secret);
    const a = Buffer.from(providedSign, 'hex');
    const b = Buffer.from(expectedSign, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, reason: 'sign_mismatch' };
    }
  } else {
    const provided = String(params.sha1_hash || '').trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(provided)) {
      return { ok: false, reason: 'bad_hash_format' };
    }
    const fields = [
      params.notification_type ?? '',
      params.operation_id ?? '',
      params.amount ?? '',
      params.currency ?? '',
      params.datetime ?? '',
      params.sender ?? '',
      params.codepro ?? '',
      secret.trim(),
      params.label ?? '',
    ];
    const expected = crypto
      .createHash('sha1')
      .update(fields.join('&'), 'utf8')
      .digest('hex');

    const a = Buffer.from(provided, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, reason: 'hash_mismatch' };
    }
  }
  if (String(params.codepro || '').toLowerCase() === 'true') {
    return { ok: false, reason: 'codepro_protected' };
  }
  if (String(params.unaccepted || '').toLowerCase() === 'true') {
    return { ok: false, reason: 'unaccepted' };
  }
  const isTest = String(params.test_notification || '').toLowerCase() === 'true';
  if (!isTest && String(params.currency || '') !== '643') {
    return { ok: false, reason: 'unsupported_currency' };
  }
  const meta = parseDonateLabelMeta(params.label);
  return {
    ok: true,
    isTest,
    operationId: String(params.operation_id || '').trim(),
    amount: Number(params.amount || 0),
    withdrawAmount: Number(params.withdraw_amount || params.amount || 0),
    userId: meta.userId,
    kind: meta.kind,
    planId: meta.planId,
  };
}

/**
 * Начисляет подписку AniPulse Plus на `days` дней, сохраняя стаж при продлении
 * в активном периоде или в течение 5-дневного льготного окна.
 */
function applyPlusGrant(user, { days, monthsAdd = 0, nowMs = Date.now(), isTrial = false }) {
  const safeDays = Math.max(0, Math.min(3650, Math.round(Number(days) || 0)));
  if (!safeDays) return { extended: false, until: effectivePlusUntil(user), days: 0 };
  const prevUntil = effectivePlusUntil(user);
  const keepStreak = prevUntil > 0 && (nowMs - prevUntil) <= GRACE_MS;
  const base = Math.max(nowMs, prevUntil);
  const nextUntil = base + safeDays * DAY_MS;

  user.plusUntil = nextUntil;
  if (!user.plusSince || !keepStreak) {
    user.plusSince = nowMs;
  }
  if (!user.supporterSince) user.supporterSince = nowMs;
  if (!isTrial) {
    const addM = monthsAdd > 0 ? monthsAdd : Math.max(1, Math.round(safeDays / 30));
    user.plusMonthsStreak = keepStreak ? ((Number(user.plusMonthsStreak) || 0) + addM) : addM;
  } else {
    user.plusTrialUsed = true;
  }
  // Сбрасываем маркер уведомления об истечении, т.к. срок продлён.
  if (Number(user.plusExpiryNotifiedUntil) < nextUntil) {
    user.plusExpiryNotifiedUntil = 0;
  }
  if (!user.supporterFrame || user.supporterFrame === 'none') {
    user.supporterFrame = DEFAULT_FRAME;
  }
  return { extended: true, until: nextUntil, days: safeDays };
}

/**
 * Начисляет меценатский вклад «Хранитель серверов».
 * От 500 ₽ суммарно присваивает несгораемый орден «Хранитель» (от 1 000 ₽ — «Старший Хранитель»).
 * При разовом донате от 500 ₽ бонусом продлевает AniPulse Plus на 30 дней.
 */
function applyPatronGrant(user, { amountRub = 0, days = 0, nowMs = Date.now(), permanent = false }) {
  const safeAmount = Math.max(0, Number(amountRub) || 0);
  const nextTotal = Math.round((effectivePatronTotalRub(user) + safeAmount) * 100) / 100;
  user.patronRevoked = false;
  if (safeAmount > 0) {
    user.patronTotalRub = nextTotal;
    user.supporterTotalRub = nextTotal;
  }
  if (!user.supporterSince) user.supporterSince = nowMs;
  if (permanent || nextTotal >= PATRON_PERMANENT_RUB) {
    user.patronPermanent = true;
    user.patronTier = nextTotal >= LEGEND_TIER_RUB ? 'legend' : (user.patronTier || 'keeper');
  }
  if (!user.supporterFrame || user.supporterFrame === 'none') {
    user.supporterFrame = DEFAULT_FRAME;
  }
  let plusBonusDays = 0;
  if (days > 0) {
    const res = applyPlusGrant(user, { days, nowMs });
    plusBonusDays = res.days;
  } else if (safeAmount >= PATRON_BONUS_PLUS_RUB) {
    const res = applyPlusGrant(user, { days: PATRON_BONUS_PLUS_DAYS, monthsAdd: 1, nowMs });
    plusBonusDays = res.days;
  }
  return {
    patronActive: isPatronActive(user, nowMs),
    patronTier: patronTierForUser(user, isPatronActive(user, nowMs)),
    totalRub: nextTotal,
    plusBonusDays,
    until: effectivePlusUntil(user),
  };
}

/**
 * Единая точка обработки подтверждённого платежа (ЮMoney или будущий СБП-провайдер).
 */
function applyVerifiedPayment(user, { kind = 'legacy', planId = null, amountRub = 0, nowMs = Date.now() }) {
  const safeRub = Math.max(0, Number(amountRub) || 0);
  if (kind === 'plus') {
    const plan = normalizePlusPlan(planId);
    if (plan && safeRub >= plan.minRub) {
      const res = applyPlusGrant(user, { days: plan.days, monthsAdd: plan.months, nowMs });
      return { applied: true, kind: 'plus', planId: plan.id, days: res.days, until: res.until, patronUnlocked: false };
    }
    // Защита от занижения суммы в форме ЮMoney: начисляем пропорционально фактической сумме.
    const fallbackDays = supporterDaysForAmount(safeRub);
    if (fallbackDays > 0) {
      const res = applyPlusGrant(user, { days: fallbackDays, nowMs });
      return { applied: true, kind: 'plus', planId: null, days: res.days, until: res.until, patronUnlocked: false };
    }
    return { applied: false, kind: 'plus', planId: null, days: 0, until: effectivePlusUntil(user), patronUnlocked: false };
  }

  if (kind === 'patron') {
    const wasPatron = isPatronActive(user, nowMs);
    const res = applyPatronGrant(user, { amountRub: safeRub, nowMs });
    return {
      applied: safeRub >= MIN_SUPPORTER_RUB || res.patronActive,
      kind: 'patron',
      planId: null,
      days: res.plusBonusDays,
      until: res.until,
      patronUnlocked: !wasPatron && res.patronActive,
      patronTier: res.patronTier,
    };
  }

  // Legacy-метка (`ap_<uid>`, `ap_<uid>_web` от старых версий приложения):
  const days = supporterDaysForAmount(safeRub);
  if (days <= 0) {
    return { applied: false, kind: 'legacy', planId: null, days: 0, until: effectivePlusUntil(user), patronUnlocked: false };
  }
  const wasPatron = isPatronActive(user, nowMs);
  const res = applyPatronGrant(user, { amountRub: safeRub, days, nowMs });
  return {
    applied: true,
    kind: 'legacy',
    planId: null,
    days: res.plusBonusDays,
    until: res.until,
    patronUnlocked: !wasPatron && res.patronActive,
    patronTier: res.patronTier,
  };
}

/**
 * Обратно совместимая обёртка для ручного продления статуса «Хранитель» / `Plus`.
 */
function applySupporterGrant(user, { days, amountRub = 0, nowMs = Date.now(), kind = 'both' }) {
  const safeDays = Math.max(0, Math.min(3650, Math.round(Number(days) || 0)));
  if (kind === 'plus') {
    return applyPlusGrant(user, { days: safeDays, nowMs });
  }
  if (kind === 'patron') {
    const res = applyPatronGrant(user, { amountRub, days: 0, nowMs, permanent: true });
    return { extended: true, until: res.until, days: res.plusBonusDays };
  }
  if (!safeDays && amountRub <= 0) return { extended: false, until: effectivePlusUntil(user) };
  const res = applyPatronGrant(user, { amountRub, days: safeDays, nowMs, permanent: amountRub >= PATRON_PERMANENT_RUB });
  return { extended: safeDays > 0 || res.patronActive, until: res.until, days: safeDays || res.plusBonusDays };
}

/**
 * Публичный срез статуса поддержки и подписки для `/alapi/auth/me` и `/alapi/profile/supporter`.
 */
function supporterPublicInfo(user, nowMs = Date.now()) {
  const plusUntilRaw = effectivePlusUntil(user);
  const plusActive = plusUntilRaw > nowMs;
  const plusGrace = !plusActive && plusUntilRaw > 0 && (nowMs - plusUntilRaw) <= GRACE_MS;
  const patronActive = isPatronActive(user, nowMs);
  const patronTier = patronTierForUser(user, patronActive);
  const active = plusActive || patronActive;
  const frame = active
    ? (normalizeSupporterFrame(user && user.supporterFrame) || DEFAULT_FRAME)
    : 'none';
  const tier = supporterTierForUser(user, active, nowMs);
  const accentTheme = plusActive
    ? (normalizeAccentTheme(user && user.accentTheme) || 'default')
    : 'default';
  const rawBanner = normalizeBannerPreset(user && user.bannerPreset) || 'none';
  const banner = plusActive
    ? (rawBanner === 'custom' && !(user && user.customBanner) ? 'none' : rawBanner)
    : 'none';
  const bannerRev = plusActive && banner === 'custom' && user && user.customBanner
    ? (Number(user.bannerRev) || 0)
    : 0;
  const tgLinked = Boolean(user && Number(user.telegramId) > 0);
  const tgTag = telegramTagForStatus({ plusActive, patronActive });

  return {
    // Поля обратной совместимости для клиентов 1.2.1–1.2.6:
    active,
    frame,
    tier,
    until: plusActive ? plusUntilRaw : null,
    since: (user && (user.plusSince || user.supporterSince)) ? Number(user.plusSince || user.supporterSince) : null,
    hideName: !!(user && user.supporterHideName),
    // Двухконтурные поля AniPulse Plus + Хранитель:
    plusActive,
    plusUntil: plusActive ? plusUntilRaw : null,
    plusMonths: plusMonthsCount(user, nowMs),
    plusGrace,
    plusTrialUsed: !!(user && user.plusTrialUsed),
    patronActive,
    patronTier,
    patronTotalRub: Math.round(effectivePatronTotalRub(user)),
    accentTheme,
    banner,
    bannerRev,
    tgLinked,
    tgUsername: tgLinked ? String(user.telegramUsername || '') : '',
    tgPushEnabled: user ? user.telegramPushEnabled !== false : true,
    tgDubFilter: user ? String(user.telegramDubFilter || '') : '',
    tgTag,
  };
}

/**
 * Компактный объект статуса для публичных списков (комментарии / лидерборд / карточка пользователя — без сумм и hideName).
 */
function supporterCompactInfo(user, nowMs = Date.now()) {
  const full = supporterPublicInfo(user, nowMs);
  return {
    active: full.active,
    frame: full.frame,
    tier: full.tier,
    plusActive: full.plusActive,
    plusMonths: full.plusMonths,
    patronActive: full.patronActive,
    patronTier: full.patronTier,
    accentTheme: full.accentTheme,
    banner: full.banner,
    bannerRev: full.bannerRev,
  };
}

function resolveStretchGoals(collectedRub, baseGoalRub = DEFAULT_MONTHLY_GOAL_RUB) {
  const base = Math.max(100, Math.round(Number(baseGoalRub) || DEFAULT_MONTHLY_GOAL_RUB));
  const stages = base === DEFAULT_MONTHLY_GOAL_RUB
    ? STRETCH_GOALS.map(s => ({ ...s }))
    : [
        { stage: 1, rub: base, title: STRETCH_GOALS[0].title },
        { stage: 2, rub: base * 2, title: STRETCH_GOALS[1].title },
        { stage: 3, rub: Math.round(base * 3.33), title: STRETCH_GOALS[2].title },
      ];
  let current = stages[stages.length - 1];
  for (const s of stages) {
    if (collectedRub < s.rub) {
      current = s;
      break;
    }
  }
  return {
    monthlyGoalRub: current.rub,
    monthlyBaseGoalRub: stages[0].rub,
    monthlyStage: current.stage,
    monthlyStageTitle: current.title,
    monthlyPercent: Math.min(100, Math.round((collectedRub / current.rub) * 100)),
    monthlyStages: stages.map(s => ({
      ...s,
      reached: collectedRub >= s.rub,
    })),
  };
}

/**
 * Собирает публичную сводку для `/alapi/donate/config`:
 * ступенчатый прогресс серверов/развития за текущий месяц (без раскрытия личных сумм),
 * тарифы AniPulse Plus, число поддержавших за 30 дней и доска «Хранителей серверов».
 */
function buildDonateSummary(
  users,
  donationsDb,
  { nowMs = Date.now(), avatarOf, isBanned, monthlyGoalRub = DEFAULT_MONTHLY_GOAL_RUB } = {},
) {
  const monthCutoff = nowMs - 30 * DAY_MS;
  const { startMs: calMonthStart, endMs: calMonthEnd, label: monthlyLabel } = moscowMonthBounds(nowMs);
  const history = Array.isArray(donationsDb?.history) ? donationsDb.history : [];
  const monthlyUnique = new Set();
  let monthlyCollectedRaw = 0;

  for (const item of history) {
    if (!item) continue;
    const at = Number(item.at) || 0;
    if (at >= monthCutoff) {
      const key = item.userId ? `u:${item.userId}` : `op:${item.operationId}`;
      monthlyUnique.add(key);
    }
    if (at >= calMonthStart && at < calMonthEnd) {
      const rub = Number(item.withdrawAmount || item.amount || 0);
      if (Number.isFinite(rub) && rub > 0) {
        monthlyCollectedRaw += rub;
      }
    }
  }

  const supporters = [];
  for (const u of (Array.isArray(users) ? users : [])) {
    if (!u || !u.id) continue;
    if (isBanned && isBanned(u)) continue;
    const info = supporterPublicInfo(u, nowMs);
    if (!info.active) continue;
    // Бесплатный 3-дневный авто-триал даёт все функции Plus, но не выводит на доску платных меценатов Главной.
    const isPaidSupporter = info.patronActive || (Number(u.plusMonthsStreak) > 0) || (Number(u.supporterUntil) > nowMs);
    if (!isPaidSupporter) continue;
    monthlyUnique.add(`u:${u.id}`);
    if (info.hideName) continue;
    // На доске почёта на Главной показываем Хранителей и активных подписчиков Plus (Старшие Хранители сверху).
    const av = avatarOf ? avatarOf(u) : (Number(u.avatar) || 0);
    supporters.push({
      userId: u.id,
      nick: u.nick,
      avatar: av,
      avatarRev: av === -1 ? (u.avatarRev || 0) : 0,
      frame: info.frame,
      tier: info.tier,
      plusActive: info.plusActive,
      plusMonths: info.plusMonths,
      patronActive: info.patronActive,
      patronTier: info.patronTier,
      since: info.since,
    });
  }
  supporters.sort((a, b) => {
    const rankOf = (s) => (s.patronTier === 'legend' ? 3 : s.patronActive ? 2 : s.plusActive ? 1 : 0);
    const diff = rankOf(b) - rankOf(a);
    if (diff !== 0) return diff;
    return (b.since || 0) - (a.since || 0);
  });

  const monthlyCollectedRub = Math.round(monthlyCollectedRaw);
  const stretch = resolveStretchGoals(monthlyCollectedRub, monthlyGoalRub);
  const monthlySupporters = monthlyUnique.size;
  return {
    monthlySupporters,
    showMonthlyCount: monthlySupporters >= MONTHLY_COUNT_THRESHOLD,
    monthlyCollectedRub,
    monthlyGoalRub: stretch.monthlyGoalRub,
    monthlyBaseGoalRub: stretch.monthlyBaseGoalRub,
    monthlyStage: stretch.monthlyStage,
    monthlyStageTitle: stretch.monthlyStageTitle,
    monthlyStages: stretch.monthlyStages,
    monthlyPercent: stretch.monthlyPercent,
    monthlyLabel,
    plusPlans: Object.values(PLUS_PLANS),
    patronMinRub: PATRON_PERMANENT_RUB,
    legendMinRub: LEGEND_TIER_RUB,
    providers: { yoomoney: true, sbp: false },
    supporters: supporters.slice(0, 30),
  };
}

/**
 * Собирает POST-поля для официального эндпоинта https://yoomoney.ru/quickpay/confirm
 * строго по актуальной спецификации ЮMoney (без устаревшего targets).
 */
function buildYooMoneyQuickpayParams({
  receiver,
  amountRub,
  paymentType = 'AC',
  userId = 0,
  plan = '',
  successUrl = 'https://anipulsetv.ru/support?paid=1',
}) {
  const knownPlan = normalizePlusPlan(plan);
  const isPatron = String(plan || '').trim().toLowerCase() === 'don';
  const safeSum = knownPlan
    ? knownPlan.rub
    : Math.max(10, Math.min(50000, Math.round(Number(amountRub) || 250)));
  const safeType = String(paymentType || '').toUpperCase() === 'PC' ? 'PC' : 'AC';
  const params = new URLSearchParams();
  params.set('receiver', String(receiver || '').replace(/\D/g, ''));
  params.set('quickpay-form', 'button');
  params.set('paymentType', safeType);
  params.set('sum', String(safeSum));
  if (successUrl) params.set('successURL', String(successUrl));
  const uid = Number(userId);
  if (Number.isSafeInteger(uid) && uid > 0) {
    const suffix = knownPlan ? `_${knownPlan.id}` : (isPatron ? '_don' : '');
    params.set('label', `ap_${uid}${suffix}`);
  }
  return params;
}

/** Жёсткая проверка redirect-ссылки ЮMoney — исключает open redirect. */
function isSafeYooMoneyCheckoutUrl(url) {
  return typeof url === 'string' && /^https:\/\/yoomoney\.ru\/transfer\/quickpay\?requestId=[A-Za-z0-9_%-]+$/.test(url);
}

module.exports = {
  DAY_MS,
  GRACE_DAYS,
  GRACE_MS,
  EXPIRY_REMINDER_DAYS,
  EXPIRY_REMINDER_MS,
  SUPPORTER_FRAMES,
  ACCENT_THEMES,
  BANNER_PRESETS,
  DEFAULT_FRAME,
  MIN_SUPPORTER_RUB,
  PATRON_PERMANENT_RUB,
  PATRON_BONUS_PLUS_RUB,
  PATRON_BONUS_PLUS_DAYS,
  LEGEND_TIER_RUB,
  DEFAULT_MONTHLY_GOAL_RUB,
  MONTHLY_COUNT_THRESHOLD,
  PLUS_PLANS,
  STRETCH_GOALS,
  normalizePlusPlan,
  normalizeSupporterFrame,
  normalizeAccentTheme,
  normalizeBannerPreset,
  parseDonateLabel,
  parseDonateLabelMeta,
  supporterDaysForAmount,
  telegramTagForStatus,
  computeYooMoneySign,
  verifyYooMoneyNotification,
  applyPlusGrant,
  applyPatronGrant,
  applyVerifiedPayment,
  applySupporterGrant,
  supporterPublicInfo,
  supporterCompactInfo,
  buildDonateSummary,
  buildYooMoneyQuickpayParams,
  isSafeYooMoneyCheckoutUrl,
};
