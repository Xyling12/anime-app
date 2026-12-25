'use strict';

// Фильтры модерации, валидация ников/почты, MX-проверка доменов и HTML-шаблоны писем.

const dns = require('dns');

const RESERVED_NICKS = new Set([
  'anipulse', 'admin', 'administrator', 'moderator', 'system', 'support',
  'удалённый аккаунт', 'удаленный аккаунт', 'скрыто', '__proto__', 'constructor', 'prototype',
]);

function isValidNick(raw) {
  if (typeof raw !== 'string') return false;
  if (raw.length < 3 || raw.length > 24) return false;
  if (!/^[A-Za-zА-Яа-яЁё0-9][A-Za-zА-Яа-яЁё0-9 _.-]{1,22}[A-Za-zА-Яа-яЁё0-9]$/u.test(raw)) return false;
  if (/\s{2,}/.test(raw)) return false;
  if (RESERVED_NICKS.has(raw.toLowerCase())) return false;
  return true;
}

function sanitizeText(t, max) {
  return String(t || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Мат-фильтр: корни → замена слова на ***. Призывы к насилию — блок отправки.
const PROFANITY_ROOTS = [
  'хуй', 'хуе', 'хуё', 'хуя', 'пизд', 'ебат', 'ебан', 'ебал', 'ебут', 'еби', 'ёбан',
  'заеб', 'заёб', 'уебк', 'уёбк', 'блядь', 'бляд', 'сука', 'мудак', 'мудач',
  'долбоеб', 'долбоёб', 'пидор', 'пидар', 'гандон', 'шлюх', 'fuck', 'shit', 'bitch',
];
const VIOLENCE_ROOTS = ['убей себя', 'убью тебя', 'сдохни', 'выпились', 'зарежу', 'kill yourself', 'kys'];
const SPOILER_HINTS = [
  'спойлер', 'умрёт', 'умрет', 'умирает', 'погибнет', 'погибает',
  'убьют', 'убивает', 'концовк', 'финале', 'окажется предателем',
];

function filterProfanity(text) {
  let t = String(text);
  for (const root of PROFANITY_ROOTS) {
    const re = new RegExp('[а-яa-zё]*' + root + '[а-яa-zё]*', 'gi');
    t = t.replace(re, m => '*'.repeat(Math.min(m.length, 5)));
  }
  return t;
}

function hasViolence(text) {
  const low = String(text).toLowerCase();
  return VIOLENCE_ROOTS.some(r => low.includes(r));
}

function looksSpoiler(text) {
  const low = String(text).toLowerCase();
  return SPOILER_HINTS.some(r => low.includes(r));
}

function isBanned(u) {
  return (Number(u && u.bannedUntil) || 0) > Date.now();
}

function banMessage(u) {
  return 'Вы заблокированы до ' + new Date(u.bannedUntil).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });
}

function isSafeCommentKey(id) {
  return /^[\w:.-]{1,40}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);
}

function isStrictCommentKey(id) {
  return /^\d{1,7}(?::ep\d{1,5})?$/.test(id);
}

function commentList(all, id) {
  return Object.prototype.hasOwnProperty.call(all, id) && Array.isArray(all[id]) ? all[id] : [];
}

const userDailyKeys = new Map(); // `${userId}:${kind}:${day}` -> Set<string>

function sweepUserDailyKeys(nowMs = Date.now()) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  let removed = 0;
  for (const k of userDailyKeys.keys()) {
    if (!k.endsWith(':' + day)) {
      userDailyKeys.delete(k);
      removed += 1;
    }
  }
  return removed;
}

function tooManyDailyUniqueKeys(userId, kind, key, limit = 200) {
  const day = new Date().toISOString().slice(0, 10);
  const bucketKey = `${userId}:${kind}:${day}`;
  if (userDailyKeys.size > 5000) {
    sweepUserDailyKeys();
    if (userDailyKeys.size > 5000) {
      const first = userDailyKeys.keys().next().value;
      if (first !== undefined) userDailyKeys.delete(first);
    }
  }
  let set = userDailyKeys.get(bucketKey);
  if (!set) {
    set = new Set();
    userDailyKeys.set(bucketKey, set);
  }
  if (set.has(key)) return false;
  if (set.size >= limit) return true;
  set.add(key);
  return false;
}

const RESERVED_EMAIL_TLDS = new Set(['test', 'local', 'localhost', 'invalid', 'example']);
const TYPO_EMAIL_DOMAINS = new Map([
  ['gmsil.com', 'gmail.com'],
  ['gmial.com', 'gmail.com'],
  ['gamil.com', 'gmail.com'],
  ['gnail.com', 'gmail.com'],
  ['gmai.com', 'gmail.com'],
  ['yandes.ru', 'yandex.ru'],
  ['yadex.ru', 'yandex.ru'],
  ['mial.ru', 'mail.ru'],
  ['maul.ru', 'mail.ru'],
  ['mail.tu', 'mail.ru'],
  ['ya.tu', 'ya.ru'],
]);

const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;
const EMAIL_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const EMAIL_TLD_RE = /^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/i;

function validateUserEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!email || email.length > 120) {
    return { ok: false, error: 'Некорректная почта' };
  }
  if (email.endsWith('@social.anipulse')) {
    return { ok: false, error: 'Некорректная почта' };
  }
  if (/[,;<>()\s"\\]/.test(email) || email.includes('..')) {
    return { ok: false, error: 'Некорректная почта' };
  }
  const parts = email.split('@');
  if (parts.length !== 2) {
    return { ok: false, error: 'Некорректная почта' };
  }
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || !EMAIL_LOCAL_RE.test(local)) {
    return { ok: false, error: 'Некорректная почта' };
  }
  if (!domain || domain.length < 4 || domain.length > 253) {
    return { ok: false, error: 'Некорректная почта' };
  }
  const labels = domain.split('.');
  if (labels.length < 2) {
    return { ok: false, error: 'Некорректная почта' };
  }
  for (const label of labels) {
    if (!label || label.length > 63 || !EMAIL_LABEL_RE.test(label)) {
      return { ok: false, error: 'Некорректная почта' };
    }
  }
  const tld = labels[labels.length - 1];
  if (!EMAIL_TLD_RE.test(tld)) {
    return { ok: false, error: 'Некорректная почта' };
  }
  if (RESERVED_EMAIL_TLDS.has(tld)) {
    return { ok: false, error: 'Укажите действующий адрес электронной почты' };
  }
  if (TYPO_EMAIL_DOMAINS.has(domain)) {
    return {
      ok: false,
      error: `Проверьте домен почты — возможно, вы имели в виду @${TYPO_EMAIL_DOMAINS.get(domain)}?`,
    };
  }
  return { ok: true, email, domain };
}

const MX_POSITIVE_TTL_MS = 60 * 60 * 1000;
const MX_NEGATIVE_TTL_MS = 10 * 60 * 1000;
const MX_CACHE_MAX = 1000;
const MX_TIMEOUT_MS = 2500;
const mxCache = new Map();

function clearMxCache() {
  mxCache.clear();
}

function setMxCache(domain, ok, nowMs) {
  if (!mxCache.has(domain) && mxCache.size >= MX_CACHE_MAX) {
    mxCache.delete(mxCache.keys().next().value);
  }
  mxCache.set(domain, {
    ok,
    exp: nowMs + (ok ? MX_POSITIVE_TTL_MS : MX_NEGATIVE_TTL_MS),
  });
}

function withTimeout(promise, ms) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('DNS timeout');
      err.code = 'ETIMEOUT';
      reject(err);
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function isPermanentNoDomainError(err) {
  const code = String(err && err.code || '').toUpperCase();
  return code === 'ENOTFOUND' || code === 'ENODATA';
}

async function checkEmailDomainMx(domain, options = {}) {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!cleanDomain) return { ok: false, reason: 'empty' };
  if (!options.force && (process.env.ANIPULSE_SKIP_MX_CHECK === '1' || process.env.NODE_ENV === 'test')) {
    return { ok: true, skipped: true };
  }
  const nowMs = Date.now();
  const cached = mxCache.get(cleanDomain);
  if (cached && cached.exp > nowMs) {
    return { ok: cached.ok, cached: true };
  }

  const resolver = options.dnsPromises || dns.promises;
  const timeoutMs = Number(options.timeoutMs) || MX_TIMEOUT_MS;
  const startedAt = Date.now();

  try {
    const records = await withTimeout(resolver.resolveMx(cleanDomain), timeoutMs);
    if (Array.isArray(records) && records.length > 0) {
      const hasValidExchange = records.some(r => r && typeof r.exchange === 'string' && r.exchange.trim() && r.exchange.trim() !== '.');
      setMxCache(cleanDomain, hasValidExchange, Date.now());
      return { ok: hasValidExchange, reason: hasValidExchange ? 'mx' : 'null_mx' };
    }
  } catch (err) {
    const code = String(err && err.code || '').toUpperCase();
    if (code === 'ENOTFOUND') {
      setMxCache(cleanDomain, false, Date.now());
      return { ok: false, reason: 'not_found' };
    }
    if (!isPermanentNoDomainError(err)) {
      return { ok: true, transient: true };
    }
  }

  // RFC 5321 fallback: домен без MX-записей может принимать почту по A/AAAA
  let transientFallback = false;
  for (const fnName of ['resolve4', 'resolve6']) {
    if (typeof resolver[fnName] !== 'function') continue;
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      transientFallback = true;
      break;
    }
    try {
      const addrs = await withTimeout(resolver[fnName](cleanDomain), remaining);
      if (Array.isArray(addrs) && addrs.length > 0) {
        setMxCache(cleanDomain, true, Date.now());
        return { ok: true, reason: fnName };
      }
    } catch (err) {
      const code = String(err && err.code || '').toUpperCase();
      if (code === 'ENOTFOUND') {
        setMxCache(cleanDomain, false, Date.now());
        return { ok: false, reason: 'not_found' };
      }
      if (!isPermanentNoDomainError(err)) transientFallback = true;
    }
  }
  if (transientFallback) {
    return { ok: true, transient: true };
  }
  setMxCache(cleanDomain, false, Date.now());
  return { ok: false, reason: 'no_mx' };
}

function buildCodeEmailHtml(heading, intro, code, footerNote) {
  const safeCode = String(code || '').replace(/[^0-9A-Za-z-]/g, '');
  return (
    '<!doctype html><html><body style="margin:0;background:#f5f5f7;font-family:Arial,sans-serif;color:#18181b">' +
    '<div style="max-width:520px;margin:32px auto;padding:28px;background:#fff;border-radius:16px">' +
    `<h1 style="margin:0 0 16px;font-size:24px">${heading}</h1>` +
    `<p style="margin:0 0 20px;line-height:1.5">${intro}</p>` +
    '<div style="font-size:34px;font-weight:700;letter-spacing:8px;text-align:center;padding:18px;' +
    `background:#f1f1f5;border-radius:12px">${safeCode}</div>` +
    `<p style="margin:20px 0 0;color:#71717a;font-size:14px;line-height:1.5">${footerNote}</p>` +
    '</div></body></html>'
  );
}

function buildVerifyEmailHtml(code) {
  return buildCodeEmailHtml(
    'Подтверждение почты',
    'Введите этот код в приложении или на сайте AniPulse:',
    code,
    'Код действует 15 минут. Если вы не запрашивали его, просто проигнорируйте письмо.',
  );
}

function buildResetEmailHtml(code) {
  return buildCodeEmailHtml(
    'Восстановление пароля',
    'Введите этот код, чтобы задать новый пароль для аккаунта AniPulse:',
    code,
    'Код действует 15 минут. Если это были не вы — просто проигнорируйте письмо, пароль останется прежним.',
  );
}

function buildBindEmailHtml(code) {
  return buildCodeEmailHtml(
    'Привязка почты к аккаунту',
    'Введите этот код в AniPulse, чтобы привязать почту и установить пароль:',
    code,
    'Код действует 15 минут. Если вы не запрашивали привязку почты, проигнорируйте письмо.',
  );
}

module.exports = {
  RESERVED_NICKS,
  isValidNick,
  sanitizeText,
  PROFANITY_ROOTS,
  VIOLENCE_ROOTS,
  SPOILER_HINTS,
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
  RESERVED_EMAIL_TLDS,
  TYPO_EMAIL_DOMAINS,
  validateUserEmail,
  checkEmailDomainMx,
  clearMxCache,
  buildVerifyEmailHtml,
  buildResetEmailHtml,
  buildBindEmailHtml,
};
