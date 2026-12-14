// Добровольная поддержка AniPulse: проверка HTTP-уведомлений ЮMoney (SHA-1),
// расчёт срока статуса «Хранитель», косметические рамки и публичный список меценатов.

const crypto = require('crypto');

const DAY_MS = 24 * 3600 * 1000;
const SUPPORTER_FRAMES = ['none', 'sakura', 'kitsune', 'neon', 'crimson'];
const DEFAULT_FRAME = 'kitsune';
const MIN_SUPPORTER_RUB = 50;
const LEGEND_TIER_RUB = 1000;
const DEFAULT_MONTHLY_GOAL_RUB = 3000;
const MONTHLY_COUNT_THRESHOLD = 5;
const RU_MONTHS_NOMINATIVE = [
  'январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь',
];

function supporterTierForUser(user, active) {
  if (!active) return null;
  if (user && user.supporterTier === 'legend') return 'legend';
  const totalRub = Number(user && user.supporterTotalRub) || 0;
  return totalRub >= LEGEND_TIER_RUB ? 'legend' : 'keeper';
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

function normalizeSupporterFrame(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return SUPPORTER_FRAMES.includes(s) ? s : null;
}

/**
 * Извлекает ID аккаунта AniPulse из метки перевода ЮMoney (`ap_<userId>` или `ap_<userId>_<nonce>`).
 */
function parseDonateLabel(label) {
  const m = String(label || '').trim().match(/^ap_(\d{1,12})(?:_[a-zA-Z0-9_-]{1,32})?$/);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Срок действия статуса «Хранитель» в днях по сумме доната в рублях:
 * от 50 ₽ — минимум 30 дней; 100 ₽ = 30 дней, 250 ₽ = 75 дней, 500 ₽ = 150 дней,
 * 1200 ₽ и выше = 365 дней. Сумма меньше 50 ₽ статус не продлевает (возвращает 0).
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
  return {
    ok: true,
    isTest,
    operationId: String(params.operation_id || '').trim(),
    amount: Number(params.amount || 0),
    withdrawAmount: Number(params.withdraw_amount || params.amount || 0),
    userId: parseDonateLabel(params.label),
  };
}

/**
 * Применяет продление статуса «Хранитель» к объекту пользователя (мутирует user).
 */
function applySupporterGrant(user, { days, amountRub = 0, nowMs = Date.now() }) {
  const safeDays = Math.max(0, Math.min(3650, Math.round(Number(days) || 0)));
  if (!safeDays) return { extended: false, until: Number(user.supporterUntil) || 0 };
  const base = Math.max(nowMs, Number(user.supporterUntil) || 0);
  user.supporterUntil = base + safeDays * DAY_MS;
  if (!user.supporterSince) user.supporterSince = nowMs;
  if (amountRub > 0) {
    user.supporterTotalRub = Math.round(((Number(user.supporterTotalRub) || 0) + Number(amountRub)) * 100) / 100;
  }
  if (!user.supporterFrame) {
    user.supporterFrame = DEFAULT_FRAME;
  }
  return { extended: true, until: user.supporterUntil, days: safeDays };
}

/**
 * Публичный срез статуса поддержки для профиля, комментариев и таблицы лидеров.
 */
function supporterPublicInfo(user, nowMs = Date.now()) {
  const until = Number(user && user.supporterUntil) || 0;
  const active = until > nowMs;
  const frame = active
    ? (normalizeSupporterFrame(user && user.supporterFrame) || DEFAULT_FRAME)
    : 'none';
  const tier = supporterTierForUser(user, active);
  return {
    active,
    frame,
    tier,
    until: active ? until : null,
    since: (user && user.supporterSince) ? Number(user.supporterSince) : null,
    hideName: !!(user && user.supporterHideName),
  };
}

/**
 * Компактный объект статуса для публичных списков (комментарии / лидерборд — без hideName и без сумм).
 */
function supporterCompactInfo(user, nowMs = Date.now()) {
  const full = supporterPublicInfo(user, nowMs);
  return {
    active: full.active,
    frame: full.frame,
    tier: full.tier,
  };
}

/**
 * Собирает публичную сводку для `/alapi/donate/config`:
 * агрегированный прогресс оплаты серверов за текущий календарный месяц (без раскрытия личных сумм),
 * число поддержавших за 30 дней и список «Хранителей» (старшие меценаты сверху).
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
      since: info.since,
    });
  }
  supporters.sort((a, b) => {
    const tierDiff = (b.tier === 'legend' ? 1 : 0) - (a.tier === 'legend' ? 1 : 0);
    if (tierDiff !== 0) return tierDiff;
    return (b.since || 0) - (a.since || 0);
  });

  const safeGoal = Math.max(100, Math.round(Number(monthlyGoalRub) || DEFAULT_MONTHLY_GOAL_RUB));
  const monthlyCollectedRub = Math.round(monthlyCollectedRaw);
  const monthlyPercent = Math.min(100, Math.round((monthlyCollectedRub / safeGoal) * 100));
  const monthlySupporters = monthlyUnique.size;
  return {
    monthlySupporters,
    showMonthlyCount: monthlySupporters >= MONTHLY_COUNT_THRESHOLD,
    monthlyCollectedRub,
    monthlyGoalRub: safeGoal,
    monthlyPercent,
    monthlyLabel,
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
  successUrl = 'https://anipulsetv.ru/support?paid=1',
}) {
  const safeSum = Math.max(10, Math.min(50000, Math.round(Number(amountRub) || 250)));
  const safeType = String(paymentType || '').toUpperCase() === 'PC' ? 'PC' : 'AC';
  const params = new URLSearchParams();
  params.set('receiver', String(receiver || '').replace(/\D/g, ''));
  params.set('quickpay-form', 'button');
  params.set('paymentType', safeType);
  params.set('sum', String(safeSum));
  if (successUrl) params.set('successURL', String(successUrl));
  const uid = Number(userId);
  if (Number.isSafeInteger(uid) && uid > 0) {
    params.set('label', `ap_${uid}`);
  }
  return params;
}

/** Жёсткая проверка redirect-ссылки ЮMoney — исключает open redirect. */
function isSafeYooMoneyCheckoutUrl(url) {
  return typeof url === 'string' && /^https:\/\/yoomoney\.ru\/transfer\/quickpay\?requestId=[A-Za-z0-9_%-]+$/.test(url);
}

module.exports = {
  DAY_MS,
  SUPPORTER_FRAMES,
  DEFAULT_FRAME,
  MIN_SUPPORTER_RUB,
  LEGEND_TIER_RUB,
  DEFAULT_MONTHLY_GOAL_RUB,
  MONTHLY_COUNT_THRESHOLD,
  normalizeSupporterFrame,
  parseDonateLabel,
  supporterDaysForAmount,
  computeYooMoneySign,
  verifyYooMoneyNotification,
  applySupporterGrant,
  supporterPublicInfo,
  supporterCompactInfo,
  buildDonateSummary,
  buildYooMoneyQuickpayParams,
  isSafeYooMoneyCheckoutUrl,
};
