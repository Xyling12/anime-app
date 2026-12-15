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
      return { botToken: String(raw.botToken).trim(), chatId: String(raw.chatId).trim() };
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

function sendTelegramMessage({ botToken, chatId }, text) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify({
      chat_id: chatId,
      text: String(text || '').slice(0, 4000),
      disable_web_page_preview: true,
    }), 'utf8');
    const tgReq = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${botToken}/sendMessage`,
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

async function handleTgNotify(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'method' }));
  }
  if (!isAuthorizedEdgeRequest(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
  }
  const cfg = loadTgNotifyConfig();
  if (!cfg) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'not_configured' }));
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'bad_json' }));
  }
  const text = String(body && body.text || '').trim();
  if (!text) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'empty_text' }));
  }
  try {
    const out = await sendTelegramMessage(cfg, text);
    res.writeHead(out.ok ? 200 : 502, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: out.ok, status: out.status, description: out.description }));
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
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

  const target = new URL(check.upstreamUrl);
  const headers = {
    'User-Agent': UA,
    Accept: '*/*',
  };
  if (req.headers.range) headers.Range = String(req.headers.range);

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
      return res.end();
    }
    upstreamRes.on('error', () => {
      if (!res.destroyed) res.destroy();
    });
    upstreamRes.pipe(res);
  });

  upstreamReq.setTimeout(20000, () => {
    upstreamReq.destroy(new Error('upstream timeout'));
  });
  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, corsHeaders());
      res.end('upstream error');
    } else {
      res.destroy();
    }
  });
  req.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy();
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
