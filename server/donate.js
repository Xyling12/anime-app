// Единый срочный статус «Хранитель» за добровольную поддержку серверов AniPulse:
// 199 ₽ / 30 дн., 499 ₽ / 90 дн., 899 ₽ / 180 дн., 1 490 ₽ / 365 дн. или своя сумма (от 50 ₽).
// Все возможности (оформление, OLED, обложка, импорт Shikimori, цветокор, моменты, семейные профили,
// «Смотреть вместе», пакетная загрузка, аналитика 9:16, подборки, голос ×3, доска на Главной,
// ТГ-пуши по озвучкам и тег «Хранитель» в @anipulsetv) действуют строго до окончания оплаченного срока.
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

const MIN_DONATE_RUB = 10;
const MIN_SUPPORTER_RUB = 50;
const MAX_DELAYED_CONFIRM_MS = 7 * DAY_MS;
const PATRON_PERMANENT_RUB = 500;
const PATRON_BONUS_PLUS_RUB = 500;
const PATRON_BONUS_PLUS_DAYS = 30;
const LEGEND_TIER_RUB = 1000;
const DEFAULT_MONTHLY_GOAL_RUB = 3000;
const MONTHLY_COUNT_THRESHOLD = 5;

const PLUS_PLANS = Object.freeze({
  plus1m: Object.freeze({ id: 'plus1m', label: '1 месяц', rub: 199, minRub: 189, days: 30, months: 1 }),
  plus3m: Object.freeze({ id: 'plus3m', label: '3 месяца', rub: 499, minRub: 475, days: 90, months: 3 }),
  plus6m: Object.freeze({ id: 'plus6m', label: '6 месяцев', rub: 899, minRub: 855, days: 180, months: 6 }),
  plus1y: Object.freeze({ id: 'plus1y', label: '1 год', rub: 1490, minRub: 1415, days: 365, months: 12 }),
});
const DURATION_POINTS = Object.values(PLUS_PLANS).sort((a, b) => a.rub - b.rub);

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
  if (key === 'plus5m') return PLUS_PLANS.plus6m;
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

function isPaidKeeper(user, nowMs = Date.now()) {
  if (!user || user.patronRevoked) return false;
  const until = effectivePlusUntil(user);
  if (until <= nowMs) return false;
  if (user.lastGrantIsTrial) return false;
  return Boolean(
    user.paidKeeper
    || Number(user.plusMonthsStreak) > 0
    || Number(user.supporterTotalRub) > 0
    || Number(user.patronTotalRub) > 0
    || Number(user.supporterUntil) > nowMs,
  );
}

function isPatronActive(user, nowMs = Date.now()) {
  // Единый срочный статус «Хранитель»: вечного статуса больше нет,
  // после истечения срока (until <= nowMs) всё снимается автоматически.
  return isPaidKeeper(user, nowMs);
}

function patronTierForUser(_user, patronActive) {
  return patronActive ? 'keeper' : null;
}

function supporterTierForUser(_user, active) {
  return active ? 'keeper' : null;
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

function telegramTagForStatus({ patronActive }) {
  return patronActive ? 'Хранитель' : '';
}

function moscowMonthBounds(nowMs = Date.now()) {
  const mskOffsetMs = 3 * 3600 * 1000;
  const mskDate = new Date(nowMs + mskOffsetMs);
  const year = mskDate.getUTCFullYear();
  const month = mskDate.getUTCMonth();
  const startMs = Date.UTC(year, month, 1, 0, 0, 0) - mskOffsetMs;
  const endMs = Date.UTC(year, month + 1, 1, 0, 0, 0) - mskOffsetMs;
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  return { startMs, endMs, label: RU_MONTHS_NOMINATIVE[month] || '', monthKey };
}

/**
 * Определяет фактическое время платежа для отнесения к календарному месяцу МСК:
 * если вебхук пришёл с задержкой (до 7 суток), приоритет у проверенного `paidAt`.
 */
function resolveDelayedPaidAt(rawPaidAtMs, nowMs = Date.now()) {
  const ts = Number(rawPaidAtMs);
  if (!Number.isFinite(ts) || ts <= 0) return nowMs;
  if (ts > nowMs + 10 * 60 * 1000) return nowMs;
  if (nowMs - ts > MAX_DELAYED_CONFIRM_MS) return nowMs;
  return ts;
}

/** Время операции для месячной сводки: сначала фактический `paidAt`, затем `at`. */
function resolveOperationTimestampMs(item) {
  if (!item || typeof item !== 'object') return 0;
  const paidAt = Number(item.paidAt);
  if (Number.isFinite(paidAt) && paidAt > 0) return paidAt;
  const at = Number(item.at);
  return Number.isFinite(at) && at > 0 ? at : 0;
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
 * - `plus1m` / `plus3m` / `plus6m` (legacy `plus5m`) / `plus1y` -> минимум дней тарифа при оплате от minRub
 * - `don` / `patron` -> произвольная сумма по шкале сроков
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
 * С 50 ₽ считаем от нуля до первого тарифа, далее между соседними тарифами.
 * Сумма в копейках исключает погрешности на границе половины дня.
 * Годовой предел относится к одной операции, продления суммируются.
 */
function supporterDaysForAmount(amountRub) {
  const amount = Number(amountRub);
  if (!Number.isFinite(amount) || amount < MIN_SUPPORTER_RUB) return 0;
  const cents = Math.round(amount * 100);
  let lower = 0;
  let days = 0;
  for (const plan of DURATION_POINTS) {
    const upper = plan.rub * 100;
    if (cents <= upper) {
      return days + Math.round((cents - lower) * (plan.days - days) / (upper - lower));
    }
    lower = upper;
    days = plan.days;
  }
  return days;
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
 * 2) Устаревший фолбэк `sha1_hash` отключён по умолчанию и включается только
 *    явным флагом `ANIPULSE_YOOMONEY_ALLOW_LEGACY_SHA1=1` с ограничением
 *    `withdrawAmount <= amount * 1.06`.
 */
function verifyYooMoneyNotification(params, secret, options = {}) {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    return { ok: false, reason: 'secret_not_configured' };
  }
  if (!params || typeof params !== 'object') {
    return { ok: false, reason: 'empty_params' };
  }

  const allowLegacySha1 = options.allowLegacySha1 !== undefined
    ? Boolean(options.allowLegacySha1)
    : process.env.ANIPULSE_YOOMONEY_ALLOW_LEGACY_SHA1 === '1';

  const providedSign = String(params.sign || '').trim().toLowerCase();
  let usedLegacySha1 = false;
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
    if (!allowLegacySha1) {
      return { ok: false, reason: 'legacy_sha1_disabled' };
    }
    usedLegacySha1 = true;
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
  const operationId = String(params.operation_id || '').trim();
  const isTest = String(params.test_notification || '').toLowerCase() === 'true'
    || operationId === 'test-notification';
  if (!isTest && !operationId) {
    return { ok: false, reason: 'missing_operation_id' };
  }
  if (!isTest && String(params.currency || '') !== '643') {
    return { ok: false, reason: 'unsupported_currency' };
  }
  const amount = Math.max(0, Number(params.amount || 0) || 0);
  let withdrawAmount = Number(params.withdraw_amount || params.amount || 0);
  if (!Number.isFinite(withdrawAmount) || withdrawAmount < 0) withdrawAmount = amount;
  if (usedLegacySha1) {
    const maxAllowedWithdraw = Math.round(amount * 1.06 * 100) / 100;
    withdrawAmount = Math.min(withdrawAmount, maxAllowedWithdraw);
  }
  const meta = parseDonateLabelMeta(params.label);
  const parsedDt = params.datetime ? Date.parse(String(params.datetime)) : NaN;
  const datetimeMs = Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : null;
  return {
    ok: true,
    isTest,
    operationId,
    amount,
    withdrawAmount,
    datetimeMs,
    userId: meta.userId,
    kind: meta.kind,
    planId: meta.planId,
  };
}

/**
 * Начисляет срочный статус «Хранитель» на `days` дней.
 * Льготное окно GRACE_MS (5 дней) сохраняет ТОЛЬКО счётчик стажа при продлении,
 * не продлевая сам статус, оформление, доску или тег в Telegram.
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
    user.patronRevoked = false;
    user.patronPermanent = false;
    user.lastGrantIsTrial = false;
    user.paidKeeper = true;
    user.patronTier = 'keeper';
    user.supporterTier = 'keeper';
  } else {
    user.plusTrialUsed = true;
    user.lastGrantIsTrial = true;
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
 * Начисляет единый срочный статус «Хранитель» за добровольную поддержку.
 * Вечного статуса нет — после истечения `days` статус, оформление, доска и тег снимаются.
 */
function applyPatronGrant(user, { amountRub = 0, days = 0, monthsAdd = 0, nowMs = Date.now() }) {
  const safeAmount = Math.max(0, Number(amountRub) || 0);
  const nextTotal = Math.round((effectivePatronTotalRub(user) + safeAmount) * 100) / 100;
  const grantDays = days > 0 ? Math.min(3650, Math.round(days)) : supporterDaysForAmount(safeAmount);
  if (grantDays <= 0) {
    return {
      patronActive: isPatronActive(user, nowMs),
      patronTier: patronTierForUser(user, isPatronActive(user, nowMs)),
      totalRub: effectivePatronTotalRub(user),
      plusBonusDays: 0,
      until: effectivePlusUntil(user),
    };
  }
  if (safeAmount > 0) {
    user.patronTotalRub = nextTotal;
    user.supporterTotalRub = nextTotal;
  }
  const res = applyPlusGrant(user, { days: grantDays, monthsAdd, nowMs, isTrial: false });
  const patronNow = isPatronActive(user, nowMs);
  return {
    patronActive: patronNow,
    patronTier: patronTierForUser(user, patronNow),
    totalRub: nextTotal,
    plusBonusDays: res.days,
    until: res.until,
  };
}

/**
 * Единая точка обработки подтверждённого платежа (ЮMoney или будущий СБП-провайдер).
 * Любая поддержка >= 50 ₽ начисляет единый срочный статус «Хранитель».
 */
function applyVerifiedPayment(user, { kind = 'legacy', planId = null, amountRub = 0, nowMs = Date.now() }) {
  const amount = Number(amountRub);
  const safeRub = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const wasPatron = isPatronActive(user, nowMs);
  const requested = kind === 'plus' ? normalizePlusPlan(planId) : null;
  // Метка с учётом комиссии гарантирует срок тарифа. При переплате
  // берём больший срок по фактической сумме, даже если метка осталась прежней.
  const plan = requested && safeRub >= requested.minRub ? requested : null;
  const days = Math.max(supporterDaysForAmount(safeRub), plan?.days || 0);
  if (days <= 0) {
    return { applied: false, kind: 'keeper', planId: null, days: 0, until: effectivePlusUntil(user), patronUnlocked: false, patronTier: null };
  }
  const monthsAdd = plan && days === plan.days ? plan.months : 0;
  const res = applyPatronGrant(user, { amountRub: safeRub, days, monthsAdd, nowMs });
  return {
    applied: true,
    kind: 'keeper',
    planId: plan?.id || null,
    days: res.plusBonusDays,
    until: res.until,
    patronUnlocked: !wasPatron && res.patronActive,
    patronTier: res.patronTier,
  };
}

/**
 * Обратно совместимая обёртка для ручного продления срочного статуса «Хранитель».
 */
function applySupporterGrant(user, { days, amountRub = 0, nowMs = Date.now() }) {
  const safeDays = Math.max(0, Math.min(3650, Math.round(Number(days) || 0)));
  const grantDays = safeDays > 0 ? safeDays : supporterDaysForAmount(amountRub);
  if (!grantDays) return { extended: false, until: effectivePlusUntil(user), days: 0 };
  const res = applyPatronGrant(user, { amountRub, days: grantDays, nowMs });
  return { extended: res.plusBonusDays > 0, until: res.until, days: res.plusBonusDays };
}

/**
 * Публичный срез единого срочного статуса «Хранитель» для `/alapi/auth/me` и `/alapi/profile/supporter`.
 * Имена полей сохранены для обратной совместимости со старыми клиентами 1.2.1–1.2.6.
 */
function supporterPublicInfo(user, nowMs = Date.now()) {
  const plusUntilRaw = effectivePlusUntil(user);
  const notRevoked = !(user && user.patronRevoked);
  const plusActive = Boolean(user && notRevoked && plusUntilRaw > nowMs);
  const plusGrace = !plusActive && notRevoked && plusUntilRaw > 0 && (nowMs - plusUntilRaw) <= GRACE_MS;
  const patronActive = isPatronActive(user, nowMs);
  const patronTier = patronTierForUser(user, patronActive);
  const active = plusActive;
  const frame = active
    ? (normalizeSupporterFrame(user && user.supporterFrame) || DEFAULT_FRAME)
    : 'none';
  const tier = supporterTierForUser(user, active);
  const accentTheme = active
    ? (normalizeAccentTheme(user && user.accentTheme) || 'default')
    : 'default';
  const rawBanner = normalizeBannerPreset(user && user.bannerPreset) || 'none';
  const banner = active
    ? (rawBanner === 'custom' && !(user && user.customBanner) ? 'none' : rawBanner)
    : 'none';
  const bannerRev = active && banner === 'custom' && user && user.customBanner
    ? (Number(user.bannerRev) || 0)
    : 0;
  const tgLinked = Boolean(user && Number(user.telegramId) > 0);
  const tgTag = telegramTagForStatus({ plusActive, patronActive });

  return {
    active,
    frame,
    tier,
    until: active ? plusUntilRaw : null,
    since: (user && (user.plusSince || user.supporterSince)) ? Number(user.plusSince || user.supporterSince) : null,
    hideName: !!(user && user.supporterHideName),
    plusActive,
    plusUntil: active ? plusUntilRaw : null,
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
    allReached: collectedRub >= stages[stages.length - 1].rub,
    monthlyStages: stages.map(s => ({
      ...s,
      reached: collectedRub >= s.rub,
    })),
  };
}

/**
 * Собирает публичную сводку для `/alapi/donate/config`:
 * ступенчатый прогресс серверов/развития за текущий месяц МСК (без раскрытия личных сумм),
 * раздельные счётчики (операции месяца, уникальные аккаунты месяца, гостевые операции,
 * действующие Хранители), варианты сроков и доска «Хранителей AniPulse».
 */
function buildDonateSummary(
  users,
  donationsDb,
  { nowMs = Date.now(), avatarOf, isBanned, monthlyGoalRub = DEFAULT_MONTHLY_GOAL_RUB } = {},
) {
  const monthCutoff = nowMs - 30 * DAY_MS;
  const { startMs: calMonthStart, endMs: calMonthEnd, label: monthlyLabel, monthKey } = moscowMonthBounds(nowMs);
  const history = Array.isArray(donationsDb?.history) ? donationsDb.history : [];
  const monthlyUnique = new Set();
  const monthAccounts = new Set();
  let operationsThisMonth = 0;
  let guestOperationsThisMonth = 0;
  let monthlyCollectedRaw = 0;

  for (const item of history) {
    if (!item) continue;
    const opTs = resolveOperationTimestampMs(item);
    const uid = Number(item.userId);
    const hasActiveUserId = Number.isSafeInteger(uid) && uid > 0;
    const isUnlinkedAccount = item.unlinkedAccount === true;
    if (opTs >= monthCutoff) {
      let key;
      if (hasActiveUserId) {
        key = `u:${uid}`;
      } else if (isUnlinkedAccount) {
        const grp = typeof item.unlinkedGroup === 'string' && item.unlinkedGroup.trim()
          ? item.unlinkedGroup.trim()
          : 'legacy_unlinked';
        key = `g:${grp}`;
      } else {
        key = `op:${item.operationId}`;
      }
      monthlyUnique.add(key);
    }
    if (opTs >= calMonthStart && opTs < calMonthEnd) {
      operationsThisMonth += 1;
      if (hasActiveUserId) {
        monthAccounts.add(uid);
      } else if (!isUnlinkedAccount) {
        guestOperationsThisMonth += 1;
      }
      const rub = Number(item.withdrawAmount || item.amount || 0);
      if (Number.isFinite(rub) && rub > 0) {
        monthlyCollectedRaw += rub;
      }
    }
  }

  const supporters = [];
  let activeKeepersCount = 0;
  for (const u of (Array.isArray(users) ? users : [])) {
    if (!u || !u.id) continue;
    if (isBanned && isBanned(u)) continue;
    const info = supporterPublicInfo(u, nowMs);
    // Бесплатный 3-дневный авто-триал даёт оформление, но не выводит на доску Хранителей Главной.
    if (!info.patronActive) continue;
    activeKeepersCount += 1;
    monthlyUnique.add(`u:${u.id}`);
    if (info.hideName) continue;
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
    const monthsDiff = (b.plusMonths || 0) - (a.plusMonths || 0);
    if (monthsDiff !== 0) return monthsDiff;
    return (b.since || 0) - (a.since || 0);
  });

  const monthlyCollectedRub = Math.round(monthlyCollectedRaw);
  const stretch = resolveStretchGoals(monthlyCollectedRub, monthlyGoalRub);
  const monthlySupporters = monthlyUnique.size;
  return {
    monthlySupporters,
    showMonthlyCount: monthlySupporters >= MONTHLY_COUNT_THRESHOLD,
    monthKey,
    minDonateRub: MIN_DONATE_RUB,
    keeperThresholdRub: MIN_SUPPORTER_RUB,
    operationsThisMonth,
    accountsThisMonth: monthAccounts.size,
    guestOperationsThisMonth,
    activeKeepersCount,
    publicKeepersCount: supporters.length,
    allMonthlyStagesReached: stretch.allReached,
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
    : Math.max(10, Math.min(50000, Math.round(Number(amountRub) || 499)));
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

/** Во внешний канал уходит только сигнал. Детали остаются в служебном интерфейсе. */
function paymentAdminNotice({ accepted, suppressed = 0 }) {
  if (accepted === true) return 'AniPulse получил поддержку. Подробности доступны в приложении.';
  const extra = Number.isSafeInteger(suppressed) && suppressed > 0
    ? ' Пропущено повторов за 15 минут — ' + suppressed + '.' : '';
  return 'AniPulse отклонил уведомление ЮMoney. Проверьте журнал шлюза.' + extra;
}

module.exports = {
  paymentAdminNotice,
  DAY_MS,
  GRACE_DAYS,
  GRACE_MS,
  EXPIRY_REMINDER_DAYS,
  EXPIRY_REMINDER_MS,
  SUPPORTER_FRAMES,
  ACCENT_THEMES,
  BANNER_PRESETS,
  DEFAULT_FRAME,
  MIN_DONATE_RUB,
  MIN_SUPPORTER_RUB,
  MAX_DELAYED_CONFIRM_MS,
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
  moscowMonthBounds,
  resolveDelayedPaidAt,
  resolveOperationTimestampMs,
  parseDonateLabel,
  parseDonateLabelMeta,
  supporterDaysForAmount,
  telegramTagForStatus,
  isPaidKeeper,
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
