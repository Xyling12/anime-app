'use strict';

// Лёгкий стриминговый HLS-релей для зарубежного зеркала AniPulse.
// Работает на NL VPS (127.0.0.1:8095 за Caddy /hls/*), принимает только
// HMAC-подписанные ссылки на разрешённые CDN видео (solodcdn.com, libria.fun).
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { createSafeLookup, normalizeRateLimitIp } = require('./proxy-security');
const {
  isAllowedHlsHost,
  buildSignedRelayUrl,
  verifySignedRelayPath,
} = require('./hls-sign');

const PORT = Number(process.env.HLS_RELAY_PORT || 8095);
const HOST = process.env.HLS_RELAY_HOST || '127.0.0.1';
const SECRET_PATH = process.env.ANIPULSE_EDGE_SECRET_FILE || '/etc/anipulse/edge-proxy-secret';
const TG_NOTIFY_CONFIG_PATH = process.env.ANIPULSE_TG_NOTIFY_FILE || '/etc/anipulse/tg-notify.json';
const SECRET = process.env.ANIPULSE_EDGE_SECRET || (() => {
  try { return fs.readFileSync(SECRET_PATH, 'utf8').trim(); } catch (_) { return ''; }
})();

const MAX_TG_RESPONSE_BYTES = 256 * 1024;
const MAX_HLS_REDIRECTS = 2;
const SAFE_RANGE_RE = /^bytes=(?:\d+-\d*|-\d+)(?:,\s*(?:\d+-\d*|-\d+)){0,3}$/i;

function isValidRangeHeader(raw) {
  const s = String(raw || '').trim();
  return s.length > 0 && s.length <= 128 && SAFE_RANGE_RE.test(s);
}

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
    let settled = false;
    const finish = (fn, val) => {
      if (!settled) {
        settled = true;
        fn(val);
      }
    };
    const tgReq = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${botToken}/${method}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.length,
      },
      lookup: safeLookup,
      agent,
    }, (tgRes) => {
      const chunks = [];
      let received = 0;
      tgRes.on('data', (d) => {
        received += d.length;
        if (received > MAX_TG_RESPONSE_BYTES) {
          tgReq.destroy(new Error('telegram response too large'));
          return finish(reject, new Error('telegram response too large'));
        }
        chunks.push(d);
      });
      tgRes.on('error', (err) => finish(reject, err));
      tgRes.on('aborted', () => finish(reject, new Error('telegram response aborted')));
      tgRes.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
        finish(resolve, { status: tgRes.statusCode || 502, ok: Boolean(parsed && parsed.ok), description: parsed?.description || '' });
      });
    });
    tgReq.setTimeout(10000, () => tgReq.destroy(new Error('telegram timeout')));
    tgReq.on('error', (err) => finish(reject, err));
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
  const raw = xff[xff.length - 1] || req.socket?.remoteAddress || 'unknown';
  return normalizeRateLimitIp(raw);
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

/**
 * Переписывает абсолютные и относительные URI внутри .m3u8 плейлиста
 * в подписанные относительные пути `/hls/<exp>/<sig>/<host><path>`, чтобы
 * после редиректа CDN сегменты, ключи и варианты качества корректно проходили релей.
 */
function rewriteHlsPlaylist(text, baseUrl, { secret, ttlSec, nowSec } = {}) {
  if (!secret || !baseUrl) return text;
  const dummyOrigin = 'https://relay.invalid';
  const signRef = (rawUri) => {
    const trimmed = String(rawUri || '').trim();
    if (!trimmed) return rawUri;
    let resolved;
    try {
      const urlInput = (!trimmed.startsWith('/') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed))
        ? `./${trimmed}`
        : trimmed;
      resolved = new URL(urlInput, baseUrl);
    } catch (_) {
      return rawUri;
    }
    if (
      resolved.protocol !== 'https:'
      || (resolved.port && resolved.port !== '443')
      || resolved.username
      || resolved.password
      || !isAllowedHlsHost(resolved.hostname)
    ) {
      return rawUri;
    }
    const signed = buildSignedRelayUrl(resolved.toString(), {
      relayOrigin: dummyOrigin,
      secret,
      ...(ttlSec ? { ttlSec } : {}),
      ...(nowSec ? { nowSec } : {}),
    });
    return signed.startsWith(dummyOrigin + '/') ? signed.slice(dummyOrigin.length) : rawUri;
  };

  return String(text || '').split('\n').map((rawLine) => {
    const hasCr = rawLine.endsWith('\r');
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (!trimmed) return rawLine;
    if (trimmed.startsWith('#')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${signRef(uri)}"`);
      return hasCr ? rewritten + '\r' : rewritten;
    }
    const rewritten = signRef(trimmed);
    return hasCr ? rewritten + '\r' : rewritten;
  }).join('\n');
}

function isSafeRedirectTarget(rawLocation, baseUrl) {
  let next;
  try {
    next = new URL(rawLocation, baseUrl);
  } catch (_) {
    return null;
  }
  if (
    next.protocol !== 'https:'
    || (next.port && next.port !== '443')
    || next.username
    || next.password
    || !isAllowedHlsHost(next.hostname)
  ) {
    return null;
  }
  return next;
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
  let currentUpstreamReq = null;
  const releaseSlot = () => {
    if (released) return;
    released = true;
    if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
    activeTotalStreams = Math.max(0, activeTotalStreams - 1);
    const cur = (activeStreamsByIp.get(ip) || 1) - 1;
    if (cur <= 0) activeStreamsByIp.delete(ip);
    else activeStreamsByIp.set(ip, cur);
  };

  const baseHeaders = {
    'User-Agent': UA,
    Accept: '*/*',
  };
  if (!check.isPlaylist && req.headers.range && isValidRangeHeader(req.headers.range)) {
    baseHeaders.Range = String(req.headers.range).trim();
  }
  const maxBytes = check.isPlaylist ? MAX_PLAYLIST_BYTES : MAX_SEGMENT_BYTES;

  const fetchUpstream = (targetUrl, redirectCount) => {
    if (released) return;
    const target = targetUrl instanceof URL ? targetUrl : new URL(targetUrl);
    const upstreamReq = https.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: 443,
      path: target.pathname + target.search,
      method: req.method,
      headers: baseHeaders,
      lookup: safeLookup,
      agent,
    }, (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status)) {
        upstreamRes.resume();
        if (redirectCount >= MAX_HLS_REDIRECTS || !upstreamRes.headers.location) {
          releaseSlot();
          if (!res.headersSent) {
            res.writeHead(502, corsHeaders());
            res.end('too many upstream redirects');
          }
          return;
        }
        const nextUrl = isSafeRedirectTarget(upstreamRes.headers.location, target);
        if (!nextUrl) {
          releaseSlot();
          if (!res.headersSent) {
            res.writeHead(502, corsHeaders());
            res.end('invalid upstream redirect');
          }
          return;
        }
        return fetchUpstream(nextUrl, redirectCount + 1);
      }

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
      outHeaders['Cache-Control'] = check.isPlaylist
        ? 'no-cache'
        : 'public, max-age=300';

      if (req.method === 'HEAD') {
        for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
          if (upstreamRes.headers[h]) outHeaders[h] = upstreamRes.headers[h];
        }
        res.writeHead(status, outHeaders);
        upstreamRes.resume();
        releaseSlot();
        return res.end();
      }

      if (check.isPlaylist && status === 200) {
        const chunks = [];
        let received = 0;
        upstreamRes.on('data', (chunk) => {
          received += chunk.length;
          if (received > maxBytes) {
            upstreamReq.destroy(new Error('playlist too large'));
            if (!res.headersSent) {
              res.writeHead(502, corsHeaders());
              res.end('playlist too large');
            } else if (!res.destroyed) {
              res.destroy();
            }
            releaseSlot();
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('error', () => {
          releaseSlot();
          if (!res.headersSent) {
            res.writeHead(502, corsHeaders());
            res.end('upstream error');
          } else if (!res.destroyed) {
            res.destroy();
          }
        });
        upstreamRes.on('end', () => {
          if (released || res.headersSent) return;
          const rawText = Buffer.concat(chunks).toString('utf8');
          const rewritten = rewriteHlsPlaylist(rawText, target.toString(), { secret: SECRET });
          const outBuf = Buffer.from(rewritten, 'utf8');
          outHeaders['content-length'] = String(outBuf.length);
          res.writeHead(status, outHeaders);
          res.end(outBuf);
          releaseSlot();
        });
        return;
      }

      for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        if (upstreamRes.headers[h]) outHeaders[h] = upstreamRes.headers[h];
      }
      res.writeHead(status, outHeaders);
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

    currentUpstreamReq = upstreamReq;
    upstreamReq.setTimeout(20000, () => {
      upstreamReq.destroy(new Error('upstream timeout'));
    });
    upstreamReq.on('error', () => {
      if (currentUpstreamReq !== upstreamReq) return;
      releaseSlot();
      if (!res.headersSent) {
        res.writeHead(502, corsHeaders());
        res.end('upstream error');
      } else if (!res.destroyed) {
        res.destroy();
      }
    });
    upstreamReq.end();
  };

  deadlineTimer = setTimeout(() => {
    if (currentUpstreamReq) currentUpstreamReq.destroy(new Error('segment deadline exceeded'));
    if (!res.headersSent) {
      res.writeHead(504, corsHeaders());
      res.end('upstream deadline');
    } else if (!res.destroyed) {
      res.destroy();
    }
    releaseSlot();
  }, SEGMENT_DEADLINE_MS);
  if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();

  res.on('finish', releaseSlot);
  res.on('close', () => {
    releaseSlot();
    if (!res.writableEnded && currentUpstreamReq) currentUpstreamReq.destroy();
  });
  req.on('close', () => {
    if (!res.writableEnded) {
      releaseSlot();
      if (currentUpstreamReq) currentUpstreamReq.destroy();
    }
  });

  fetchUpstream(check.upstreamUrl, 0);
}

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.listen(PORT, HOST, () => {
    console.log(`anipulse-hls-relay listening on ${HOST}:${PORT} (secret=${SECRET ? 'ok' : 'missing'})`);
  });
}

module.exports = {
  isValidRangeHeader,
  isSafeRedirectTarget,
  rewriteHlsPlaylist,
  relayClientIp,
  handleRequest,
};
