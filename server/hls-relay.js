'use strict';

// Лёгкий стриминговый HLS-релей для зарубежного зеркала AniPulse.
// Работает на NL VPS (127.0.0.1:8095 за Caddy /hls/*), принимает только
// HMAC-подписанные ссылки на разрешённые CDN видео (solodcdn.com, libria.fun).
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { createSafeLookup } = require('./proxy-security');
const { verifySignedRelayPath } = require('./hls-sign');

const PORT = Number(process.env.HLS_RELAY_PORT || 8095);
const HOST = process.env.HLS_RELAY_HOST || '127.0.0.1';
const SECRET_PATH = process.env.ANIPULSE_EDGE_SECRET_FILE || '/etc/anipulse/edge-proxy-secret';
const TG_NOTIFY_CONFIG_PATH = process.env.ANIPULSE_TG_NOTIFY_FILE || '/etc/anipulse/tg-notify.json';
const SECRET = process.env.ANIPULSE_EDGE_SECRET || (() => {
  try { return fs.readFileSync(SECRET_PATH, 'utf8').trim(); } catch (_) { return ''; }
})();

function loadTgNotifyConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(TG_NOTIFY_CONFIG_PATH, 'utf8'));
    if (raw && raw.botToken && raw.chatId) {
      return {
        botToken: String(raw.botToken).trim(),
        chatId: String(raw.chatId).trim(),
        supergroupChatId: String(raw.supergroupChatId || process.env.ANIPULSE_SUPERGROUP_CHAT_ID || '@anipulsetv').trim(),
      };
    }
  } catch (_) {}
  return null;
}

function isAuthorizedEdgeRequest(req) {
  if (!SECRET) return false;
  const provided = String(req.headers['x-anipulse-edge-secret'] || '').trim();
  if (!provided || provided.length !== SECRET.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(SECRET, 'utf8'));
  } catch (_) {
    return false;
  }
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        return reject(new Error('body too large'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function callTelegramBotApi(botToken, method, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const tgReq = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${botToken}/${method}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.length,
      },
      agent,
    }, (tgRes) => {
      const chunks = [];
      tgRes.on('data', (d) => chunks.push(d));
      tgRes.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
        resolve({ status: tgRes.statusCode || 502, ok: Boolean(parsed && parsed.ok), description: parsed?.description || '' });
      });
    });
    tgReq.setTimeout(10000, () => tgReq.destroy(new Error('telegram timeout')));
    tgReq.on('error', reject);
    tgReq.write(payload);
    tgReq.end();
  });
}

function sendTelegramMessage({ botToken, chatId }, text, targetChatId = null) {
  return callTelegramBotApi(botToken, 'sendMessage', {
    chat_id: targetChatId != null ? targetChatId : chatId,
    text: String(text || '').slice(0, 4000),
    disable_web_page_preview: true,
  });
}

function setTelegramMemberTag({ botToken, supergroupChatId }, telegramId, tag) {
  return callTelegramBotApi(botToken, 'setChatMemberTag', {
    chat_id: supergroupChatId || '@anipulsetv',
    user_id: Number(telegramId),
    tag: String(tag || '').slice(0, 16),
  });
}

const TG_NOTIFY_WINDOW_MS = 60_000;
const TG_NOTIFY_MAX_PER_MIN = 40;
const tgNotifyHits = [];
const MAX_STREAMS_PER_IP = 8;
const MAX_TOTAL_STREAMS = 60;
const SEGMENT_DEADLINE_MS = 45_000;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
let activeTotalStreams = 0;
const activeStreamsByIp = new Map();

function relayClientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff[xff.length - 1] || req.socket?.remoteAddress || 'unknown';
}

function tgNotifyRateLimited() {
  const now = Date.now();
  while (tgNotifyHits.length && now - tgNotifyHits[0] >= TG_NOTIFY_WINDOW_MS) tgNotifyHits.shift();
  if (tgNotifyHits.length >= TG_NOTIFY_MAX_PER_MIN) return true;
  tgNotifyHits.push(now);
  return false;
}

const TG_JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

async function handleTgNotify(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: 'method' }));
  }
  if (!isAuthorizedEdgeRequest(req)) {
    res.writeHead(403, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
  }
  if (tgNotifyRateLimited()) {
    res.writeHead(429, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: 'rate_limit' }));
  }
  const cfg = loadTgNotifyConfig();
  if (!cfg) {
    res.writeHead(503, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: 'not_configured' }));
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    res.writeHead(400, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: 'bad_json' }));
  }
  const action = String(body && body.action || 'admin').trim().toLowerCase();
  if (action === 'tag') {
    const telegramId = Number(body && body.telegramId);
    if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
      res.writeHead(400, TG_JSON_HEADERS);
      return res.end(JSON.stringify({ ok: false, error: 'bad_telegram_id' }));
    }
    const tag = String(body && body.tag || '').trim().slice(0, 16);
    try {
      const out = await setTelegramMemberTag(cfg, telegramId, tag);
      res.writeHead(out.ok ? 200 : 502, TG_JSON_HEADERS);
      return res.end(JSON.stringify({ ok: out.ok, status: out.status, description: out.description }));
    } catch (err) {
      res.writeHead(502, TG_JSON_HEADERS);
      return res.end(JSON.stringify({ ok: false, error: err && err.code ? err.code : 'tg_failed' }));
    }
  }
  const text = String(body && body.text || '').trim();
  if (!text) {
    res.writeHead(400, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: 'empty_text' }));
  }
  let targetChatId = null;
  if (action === 'dm') {
    const telegramId = Number(body && body.telegramId);
    if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
      res.writeHead(400, TG_JSON_HEADERS);
      return res.end(JSON.stringify({ ok: false, error: 'bad_telegram_id' }));
    }
    targetChatId = telegramId;
  }
  try {
    const out = await sendTelegramMessage(cfg, text, targetChatId);
    res.writeHead(out.ok ? 200 : 502, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: out.ok, status: out.status, description: out.description }));
  } catch (err) {
    res.writeHead(502, TG_JSON_HEADERS);
    return res.end(JSON.stringify({ ok: false, error: err && err.code ? err.code : 'tg_failed' }));
  }
}

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const safeLookup = createSafeLookup();
const agent = new https.Agent({ keepAlive: true, maxSockets: 64 });

const ALLOWED_MEDIA_CTYPES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
  'video/mp2t',
  'video/mp4',
  'video/iso.segment',
  'audio/mp4',
  'audio/mpeg',
  'text/vtt',
  'application/octet-stream',
]);

function safeMediaContentType(raw) {
  const base = String(raw || '').split(';', 1)[0].trim().toLowerCase();
  return ALLOWED_MEDIA_CTYPES.has(base) ? base : 'application/octet-stream';
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Origin, Accept',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
}

function handleRequest(req, res) {
  const pathOnly = String(req.url || '').split('?', 1)[0];
  if (pathOnly === '/internal/tg-notify') {
    return void handleTgNotify(req, res);
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders());
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, corsHeaders());
    return res.end('method not allowed');
  }
  const check = verifySignedRelayPath(req.url, SECRET);
  if (!check.ok) {
    res.writeHead(check.reason === 'expired' ? 410 : 403, corsHeaders());
    return res.end('forbidden');
  }

  const ip = relayClientIp(req);
  const ipStreams = activeStreamsByIp.get(ip) || 0;
  if (activeTotalStreams >= MAX_TOTAL_STREAMS || ipStreams >= MAX_STREAMS_PER_IP) {
    res.writeHead(503, { ...corsHeaders(), 'Retry-After': '2' });
    return res.end('relay busy');
  }
  activeTotalStreams += 1;
  activeStreamsByIp.set(ip, ipStreams + 1);
  let released = false;
  let deadlineTimer = null;
  const releaseSlot = () => {
    if (released) return;
    released = true;
    if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
    activeTotalStreams = Math.max(0, activeTotalStreams - 1);
    const cur = (activeStreamsByIp.get(ip) || 1) - 1;
    if (cur <= 0) activeStreamsByIp.delete(ip);
    else activeStreamsByIp.set(ip, cur);
  };

  const target = new URL(check.upstreamUrl);
  const headers = {
    'User-Agent': UA,
    Accept: '*/*',
  };
  if (req.headers.range) headers.Range = String(req.headers.range);
  const maxBytes = check.isPlaylist ? MAX_PLAYLIST_BYTES : MAX_SEGMENT_BYTES;

  const upstreamReq = https.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: 443,
    path: target.pathname + target.search,
    method: req.method,
    headers,
    lookup: safeLookup,
    agent,
  }, (upstreamRes) => {
    const declaredLen = Number(upstreamRes.headers['content-length'] || 0);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      upstreamRes.resume();
      upstreamReq.destroy(new Error('segment too large'));
      releaseSlot();
      if (!res.headersSent) {
        res.writeHead(502, corsHeaders());
        res.end('segment too large');
      }
      return;
    }
    const outHeaders = { ...corsHeaders() };
    outHeaders['content-type'] = safeMediaContentType(upstreamRes.headers['content-type']);
    for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      if (upstreamRes.headers[h]) outHeaders[h] = upstreamRes.headers[h];
    }
    outHeaders['Cache-Control'] = check.isPlaylist
      ? 'no-cache'
      : 'public, max-age=300';
    res.writeHead(upstreamRes.statusCode || 502, outHeaders);
    if (req.method === 'HEAD') {
      upstreamRes.resume();
      releaseSlot();
      return res.end();
    }
    let sentBytes = 0;
    upstreamRes.on('data', (chunk) => {
      sentBytes += chunk.length;
      if (sentBytes > maxBytes) {
        upstreamReq.destroy(new Error('segment too large'));
        if (!res.destroyed) res.destroy();
        releaseSlot();
      }
    });
    upstreamRes.on('error', () => {
      if (!res.destroyed) res.destroy();
      releaseSlot();
    });
    upstreamRes.on('end', releaseSlot);
    upstreamRes.pipe(res);
  });

  deadlineTimer = setTimeout(() => {
    upstreamReq.destroy(new Error('segment deadline exceeded'));
    if (!res.headersSent) {
      res.writeHead(504, corsHeaders());
      res.end('upstream deadline');
    } else if (!res.destroyed) {
      res.destroy();
    }
    releaseSlot();
  }, SEGMENT_DEADLINE_MS);
  if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();

  upstreamReq.setTimeout(20000, () => {
    upstreamReq.destroy(new Error('upstream timeout'));
  });
  upstreamReq.on('error', () => {
    releaseSlot();
    if (!res.headersSent) {
      res.writeHead(502, corsHeaders());
      res.end('upstream error');
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
  res.on('finish', releaseSlot);
  res.on('close', () => {
    releaseSlot();
    if (!res.writableEnded) upstreamReq.destroy();
  });
  req.on('close', () => {
    if (!res.writableEnded) {
      releaseSlot();
      upstreamReq.destroy();
    }
  });
  upstreamReq.end();
}

const server = http.createServer(handleRequest);
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;
server.listen(PORT, HOST, () => {
  console.log(`anipulse-hls-relay listening on ${HOST}:${PORT} (secret=${SECRET ? 'ok' : 'missing'})`);
});
