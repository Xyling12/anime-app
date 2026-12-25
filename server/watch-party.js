// «Смотреть вместе» (Watch Party): синхронизированные комнаты просмотра + мини-чат.
// Создавать комнату может только «Хранитель», подключаться и писать в чат — любой зритель бесплатно.
// Всё хранится в памяти с жёсткими лимитами (безопасно под MemoryMax=512M), видео через сервер не идёт.

const crypto = require('crypto');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const MAX_ROOMS = 200;
const ROOM_IDLE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_MEMBERS_PER_ROOM = 20;
const MAX_MESSAGES_PER_ROOM = 80;
const MAX_TOTAL_SSE = 400;
const MAX_SSE_PER_IP = 6;
const SSE_PING_MS = 20_000;

function cleanText(raw, maxLen) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isValidRoomCode(raw) {
  return ROOM_CODE_RE.test(String(raw || '').trim().toUpperCase());
}

function normalizeRoomCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return ROOM_CODE_RE.test(s) ? s : '';
}

function clampInt(val, min, max, fallback) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function createWatchPartyHub() {
  /** @type {Map<string, any>} */
  const rooms = new Map();
  /** @type {Map<string, number>} */
  const sseByIp = new Map();
  let totalSse = 0;

  function generateCode() {
    for (let attempt = 0; attempt < 16; attempt++) {
      const bytes = crypto.randomBytes(6);
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      }
      if (!rooms.has(code)) return code;
    }
    return '';
  }

  function effectivePosition(room, nowMs) {
    const base = Number(room.positionSec) || 0;
    if (!room.playing) return Math.round(base * 10) / 10;
    const elapsed = Math.max(0, (nowMs - (Number(room.updatedAt) || nowMs)) / 1000);
    const next = Math.min(86400, base + elapsed);
    return Math.round(next * 10) / 10;
  }

  function publicMembers(room) {
    const list = [];
    const seen = new Set();
    // Хост всегда показан первым, даже если подключён по polling с ТВ/Android.
    seen.add(`u:${room.hostUserId}`);
    list.push({
      nick: room.hostNick,
      isHost: true,
      plusActive: Boolean(room.hostPlus),
      patronActive: Boolean(room.hostPatron),
    });
    for (const c of room.clients) {
      const key = c.userId ? `u:${c.userId}` : `g:${c.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        nick: c.nick,
        isHost: false,
        plusActive: Boolean(c.plusActive),
        patronActive: Boolean(c.patronActive),
      });
    }
    return list;
  }

  function snapshot(room, nowMs = Date.now()) {
    return {
      code: room.code,
      hostUserId: room.hostUserId,
      hostNick: room.hostNick,
      animeId: room.animeId,
      animeTitle: room.animeTitle,
      episode: room.episode,
      dub: room.dub,
      playing: Boolean(room.playing),
      positionSec: effectivePosition(room, nowMs),
      updatedAt: room.updatedAt,
      serverNow: nowMs,
      participants: publicMembers(room),
      participantCount: Math.max(1, publicMembers(room).length),
      messages: room.messages.slice(-50),
    };
  }

  function isClientBackpressured(res) {
    return !res || res.writableEnded || res.destroyed || (Number(res.writableLength) || 0) > 65536;
  }

  function broadcast(room, eventName, payload) {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of Array.from(room.clients)) {
      if (isClientBackpressured(client.res)) {
        detachClient(room, client, { forceDestroy: (Number(client.res && client.res.writableLength) || 0) > 65536 });
        continue;
      }
      try {
        client.res.write(frame);
      } catch (_) {
        detachClient(room, client);
      }
    }
  }

  function detachClient(room, client, { forceDestroy = false } = {}) {
    if (client.pingTimer) {
      clearInterval(client.pingTimer);
      client.pingTimer = null;
    }
    if (!room.clients.delete(client)) return;
    totalSse = Math.max(0, totalSse - 1);
    const ipCount = (sseByIp.get(client.ip) || 1) - 1;
    if (ipCount <= 0) sseByIp.delete(client.ip);
    else sseByIp.set(client.ip, ipCount);
    try {
      const backpressured = forceDestroy || (Number(client.res && client.res.writableLength) || 0) > 65536;
      if (backpressured && client.res && typeof client.res.destroy === 'function') {
        client.res.destroy();
      } else if (client.res && typeof client.res.end === 'function') {
        client.res.end();
      }
    } catch (_) {}
  }

  function destroyRoom(code, reason = 'closed') {
    const room = rooms.get(code);
    if (!room) return false;
    broadcast(room, 'closed', { code, reason });
    for (const client of Array.from(room.clients)) {
      detachClient(room, client);
    }
    rooms.delete(code);
    return true;
  }

  function sweepExpired(nowMs = Date.now()) {
    let removed = 0;
    for (const [code, room] of rooms.entries()) {
      const idleMs = nowMs - (room.lastActivityAt || room.createdAt);
      if (idleMs > ROOM_IDLE_TTL_MS) {
        destroyRoom(code, 'expired');
        removed++;
      }
    }
    return removed;
  }

  function createRoom({
    hostUserId,
    hostNick,
    hostPlus = true,
    hostPatron = false,
    animeId,
    animeTitle = '',
    episode = 1,
    dub = '',
    positionSec = 0,
    playing = false,
    nowMs = Date.now(),
  }) {
    sweepExpired(nowMs);
    // Один активный хост — одна комната (предыдущая закрывается мягко).
    for (const [code, existing] of rooms.entries()) {
      if (existing.hostUserId === hostUserId) {
        destroyRoom(code, 'replaced');
      }
    }
    if (rooms.size >= MAX_ROOMS) {
      let oldestCode = null;
      let oldestAt = Infinity;
      for (const [c, r] of rooms.entries()) {
        if ((r.lastActivityAt || 0) < oldestAt) {
          oldestAt = r.lastActivityAt || 0;
          oldestCode = c;
        }
      }
      if (oldestCode) destroyRoom(oldestCode, 'evicted');
    }

    const code = generateCode();
    if (!code) return null;
    const safeAnimeId = clampInt(animeId, 1, 99_999_999, 0);
    if (!safeAnimeId) return null;

    const room = {
      code,
      hostUserId: String(hostUserId),
      hostNick: cleanText(hostNick || 'Зритель', 32) || 'Зритель',
      hostPlus: Boolean(hostPlus),
      hostPatron: Boolean(hostPatron),
      animeId: safeAnimeId,
      animeTitle: cleanText(animeTitle, 120),
      episode: clampInt(episode, 1, 5000, 1),
      dub: cleanText(dub, 80),
      playing: Boolean(playing),
      positionSec: clampNum(positionSec, 0, 86400, 0),
      createdAt: nowMs,
      updatedAt: nowMs,
      lastActivityAt: nowMs,
      clients: new Set(),
      messages: [],
    };
    rooms.set(code, room);
    return snapshot(room, nowMs);
  }

  function getLiveRoom(rawCode, nowMs = Date.now()) {
    const code = normalizeRoomCode(rawCode);
    if (!code) return null;
    const room = rooms.get(code);
    if (!room) return null;
    if (nowMs - (room.lastActivityAt || room.createdAt) > ROOM_IDLE_TTL_MS) {
      destroyRoom(code, 'expired');
      return null;
    }
    return room;
  }

  function hasRoom(rawCode, nowMs = Date.now()) {
    return Boolean(getLiveRoom(rawCode, nowMs));
  }

  function closeRoomsByHost(hostUserId) {
    const target = String(hostUserId);
    let closed = 0;
    for (const [code, room] of Array.from(rooms.entries())) {
      if (room.hostUserId === target) {
        destroyRoom(code, 'host_deleted');
        closed++;
      }
    }
    return closed;
  }

  function getRoomSnapshot(rawCode, nowMs = Date.now()) {
    const room = getLiveRoom(rawCode, nowMs);
    return room ? snapshot(room, nowMs) : null;
  }

  function syncRoom(rawCode, hostUserId, patch = {}, nowMs = Date.now()) {
    const room = getLiveRoom(rawCode, nowMs);
    if (!room) return { error: 'not_found', status: 404 };
    if (room.hostUserId !== String(hostUserId)) {
      return { error: 'forbidden', status: 403 };
    }

    if (patch.animeId !== undefined) {
      const aid = clampInt(patch.animeId, 1, 99_999_999, 0);
      if (aid > 0) room.animeId = aid;
    }
    if (patch.animeTitle !== undefined) {
      room.animeTitle = cleanText(patch.animeTitle, 120);
    }
    if (patch.episode !== undefined) {
      room.episode = clampInt(patch.episode, 1, 5000, room.episode);
    }
    if (patch.dub !== undefined) {
      room.dub = cleanText(patch.dub, 80);
    }
    if (patch.positionSec !== undefined) {
      room.positionSec = clampNum(patch.positionSec, 0, 86400, room.positionSec);
    } else {
      room.positionSec = effectivePosition(room, nowMs);
    }
    if (patch.playing !== undefined) {
      room.playing = Boolean(patch.playing);
    }
    room.updatedAt = nowMs;
    room.lastActivityAt = nowMs;

    const snap = snapshot(room, nowMs);
    broadcast(room, 'state', snap);
    return { ok: true, room: snap };
  }

  function addChatMessage(rawCode, { userId = null, nick = 'Гость', plusActive = false, patronActive = false, text = '' }, nowMs = Date.now()) {
    const room = getLiveRoom(rawCode, nowMs);
    if (!room) return { error: 'not_found', status: 404 };

    const safeText = cleanText(text, 280);
    if (!safeText) return { error: 'empty_message', status: 400 };
    const safeNick = cleanText(nick, 28) || 'Гость';

    const msg = {
      id: crypto.randomBytes(6).toString('hex'),
      nick: safeNick,
      isHost: Boolean(userId && String(userId) === room.hostUserId),
      plusActive: Boolean(plusActive),
      patronActive: Boolean(patronActive),
      text: safeText,
      ts: nowMs,
    };
    room.messages.push(msg);
    if (room.messages.length > MAX_MESSAGES_PER_ROOM) {
      room.messages = room.messages.slice(-MAX_MESSAGES_PER_ROOM);
    }
    room.lastActivityAt = nowMs;
    broadcast(room, 'chat', msg);
    return { ok: true, message: msg };
  }

  function closeRoom(rawCode, hostUserId) {
    const code = normalizeRoomCode(rawCode);
    if (!code) return { error: 'not_found', status: 404 };
    const room = rooms.get(code);
    if (!room) return { error: 'not_found', status: 404 };
    if (room.hostUserId !== String(hostUserId)) {
      return { error: 'forbidden', status: 403 };
    }
    destroyRoom(code, 'closed_by_host');
    return { ok: true };
  }

  function attachSse(rawCode, req, res, { ip = 'unknown', userId = null, nick = 'Гость', plusActive = false, patronActive = false }, nowMs = Date.now()) {
    const room = getLiveRoom(rawCode, nowMs);
    if (!room) return { error: 'not_found', status: 404 };
    if (room.clients.size >= MAX_MEMBERS_PER_ROOM) {
      return { error: 'room_full', status: 429 };
    }
    if (totalSse >= MAX_TOTAL_SSE || (sseByIp.get(ip) || 0) >= MAX_SSE_PER_IP) {
      return { error: 'too_many_streams', status: 429 };
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const client = {
      id: crypto.randomBytes(5).toString('hex'),
      ip,
      userId: userId ? String(userId) : null,
      nick: cleanText(nick, 28) || 'Гость',
      plusActive: Boolean(plusActive),
      patronActive: Boolean(patronActive),
      res,
      pingTimer: null,
    };
    room.clients.add(client);
    room.lastActivityAt = nowMs;
    totalSse++;
    sseByIp.set(ip, (sseByIp.get(ip) || 0) + 1);

    try {
      res.write(`event: state\ndata: ${JSON.stringify(snapshot(room, nowMs))}\n\n`);
    } catch (_) {
      detachClient(room, client);
      return { ok: true };
    }
    broadcast(room, 'members', {
      participants: publicMembers(room),
      participantCount: Math.max(1, publicMembers(room).length),
    });
    if (!room.clients.has(client)) {
      return { ok: true };
    }

    let disconnected = false;
    const onDisconnect = () => {
      if (disconnected) return;
      disconnected = true;
      detachClient(room, client);
      if (rooms.has(room.code)) {
        broadcast(room, 'members', {
          participants: publicMembers(room),
          participantCount: Math.max(1, publicMembers(room).length),
        });
      }
    };

    client.pingTimer = setInterval(() => {
      if (isClientBackpressured(res)) {
        onDisconnect();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch (_) {
        onDisconnect();
      }
    }, SSE_PING_MS);
    if (typeof client.pingTimer.unref === 'function') client.pingTimer.unref();

    req.on('close', onDisconnect);
    res.on('close', onDisconnect);
    res.on('error', onDisconnect);

    return { ok: true };
  }

  function stats() {
    return { activeRooms: rooms.size, totalSse };
  }

  return {
    createRoom,
    hasRoom,
    getRoomSnapshot,
    syncRoom,
    addChatMessage,
    closeRoom,
    closeRoomsByHost,
    attachSse,
    sweepExpired,
    stats,
  };
}

module.exports = {
  CODE_ALPHABET,
  MAX_ROOMS,
  MAX_MEMBERS_PER_ROOM,
  MAX_MESSAGES_PER_ROOM,
  isValidRoomCode,
  normalizeRoomCode,
  createWatchPartyHub,
};
