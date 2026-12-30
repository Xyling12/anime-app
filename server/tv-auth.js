'use strict';

// QR / 6-значный код входа на Android TV с привязкой к текущей версии токена (`tv`).

const crypto = require('crypto');

const TV_AUTH_TTL_MS = 5 * 60 * 1000;
const TV_AUTH_MAX_CODES = 500;
const TV_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizeTvCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function createTvAuthHandlers({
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
}) {
  const tvAuthCodes = new Map();

  function pruneTvAuthCodes(nowMs = Date.now()) {
    for (const [code, entry] of tvAuthCodes) {
      if (!entry || entry.expiresAt <= nowMs) tvAuthCodes.delete(code);
    }
    while (tvAuthCodes.size > TV_AUTH_MAX_CODES) {
      const oldest = tvAuthCodes.keys().next().value;
      if (!oldest) break;
      tvAuthCodes.delete(oldest);
    }
  }

  function generateTvCode() {
    for (let attempt = 0; attempt < 20; attempt++) {
      const bytes = crypto.randomBytes(6);
      let out = '';
      for (let i = 0; i < 6; i++) out += TV_CODE_CHARS[bytes[i] % TV_CODE_CHARS.length];
      if (!tvAuthCodes.has(out)) return out;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  async function handleTvLoginCode(req, res) {
    if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
    if (tooMany(authIpHits, 'tv-code:' + clientIp(req), 12, 10 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много запросов QR-кода, подождите немного' });
    }
    const nowMs = Date.now();
    pruneTvAuthCodes(nowMs);
    const code = generateTvCode();
    const pollSecret = crypto.randomBytes(32).toString('hex');
    tvAuthCodes.set(code, {
      code,
      pollSecret,
      createdAt: nowMs,
      expiresAt: nowMs + TV_AUTH_TTL_MS,
      approvedUserId: null,
      approvedTv: null,
    });
    const base = (process.env.ANIPULSE_PUBLIC_URL || 'https://anipulsetv.ru').replace(/\/+$/, '');
    return jsonRes(res, 200, {
      ok: true,
      code,
      pollSecret,
      verifyUrl: `${base}/tv?code=${code}`,
      expiresInSec: Math.round(TV_AUTH_TTL_MS / 1000),
    });
  }

  async function handleTvLoginPoll(req, res) {
    if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
    if (tooMany(authIpHits, 'tv-poll:' + clientIp(req), 240, 10 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'rate limit' });
    }
    const b = await readBody(req, 2048);
    const code = normalizeTvCode(b && b.code);
    const pollSecret = String(b && b.pollSecret || '').trim().toLowerCase();
    if (code.length !== 6 || !/^[a-f0-9]{64}$/.test(pollSecret)) {
      return jsonRes(res, 400, { status: 'invalid', error: 'Некорректные параметры кода' });
    }
    const nowMs = Date.now();
    pruneTvAuthCodes(nowMs);
    const entry = tvAuthCodes.get(code);
    if (!entry || entry.expiresAt <= nowMs) {
      tvAuthCodes.delete(code);
      return jsonRes(res, 410, { status: 'expired', error: 'Срок действия QR-кода истёк' });
    }
    const a = Buffer.from(pollSecret, 'hex');
    const expected = Buffer.from(entry.pollSecret, 'hex');
    if (a.length !== expected.length || !crypto.timingSafeEqual(a, expected)) {
      return jsonRes(res, 403, { status: 'forbidden', error: 'Неверный ключ сессии' });
    }
    if (!entry.approvedUserId) {
      return jsonRes(res, 200, {
        status: 'pending',
        expiresInSec: Math.max(1, Math.round((entry.expiresAt - nowMs) / 1000)),
      });
    }
    const user = loadUsersReadOnly()._byId.get(entry.approvedUserId);
    tvAuthCodes.delete(code);
    if (!user || isBanned(user) || (Number(user.tv) || 0) !== (Number(entry.approvedTv) || 0)) {
      return jsonRes(res, 403, { status: 'denied', error: 'Аккаунт недоступен' });
    }
    const token = makeToken(user.id);
    return jsonRes(res, 200, { status: 'approved', token, userId: user.id, nick: user.nick, email: user.email });
  }

  async function handleTvLoginApprove(req, res) {
    if (req.method !== 'POST') return jsonRes(res, 405, { error: 'method' });
    const user = authUser(req);
    if (!user) return jsonRes(res, 401, { error: 'Войдите в аккаунт, чтобы подтвердить вход на ТВ' });
    if (isBanned(user)) return jsonRes(res, 403, { error: banMessage(user) });
    if (tooMany(userActionHits, 'tv-approve:' + user.id, 15, 10 * 60 * 1000)) {
      return jsonRes(res, 429, { error: 'Слишком много попыток, подождите пару минут' });
    }
    const b = await readBody(req, 2048);
    const code = normalizeTvCode(b && b.code);
    if (code.length !== 6) {
      return jsonRes(res, 400, { error: 'Введите 6-значный код с экрана телевизора' });
    }
    const nowMs = Date.now();
    pruneTvAuthCodes(nowMs);
    const entry = tvAuthCodes.get(code);
    if (!entry || entry.expiresAt <= nowMs) {
      tvAuthCodes.delete(code);
      return jsonRes(res, 404, { error: 'Код не найден или уже истёк — обновите QR на телевизоре' });
    }
    if (entry.approvedUserId && entry.approvedUserId !== user.id) {
      return jsonRes(res, 409, { error: 'Код уже подтверждён другим аккаунтом' });
    }
    const fresh = loadUsersReadOnly()._byId.get(user.id);
    if (!fresh || isBanned(fresh)) {
      return jsonRes(res, 403, { error: 'Аккаунт недоступен' });
    }
    entry.approvedUserId = fresh.id;
    entry.approvedTv = Number(fresh.tv) || 0;
    return jsonRes(res, 200, { ok: true, nick: fresh.nick });
  }

  return {
    handleTvLoginCode,
    handleTvLoginPoll,
    handleTvLoginApprove,
    pruneTvAuthCodes,
  };
}

module.exports = {
  TV_AUTH_TTL_MS,
  TV_AUTH_MAX_CODES,
  normalizeTvCode,
  createTvAuthHandlers,
};
