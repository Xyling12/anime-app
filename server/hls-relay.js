'use strict';

// Лёгкий стриминговый HLS-релей для зарубежного зеркала AniPulse.
// Работает на NL VPS (127.0.0.1:8095 за Caddy /hls/*), принимает только
// HMAC-подписанные ссылки на разрешённые CDN видео (solodcdn.com, libria.fun).
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { createSafeLookup } = require('./proxy-security');
const { verifySignedRelayPath } = require('./hls-sign');

const PORT = Number(process.env.HLS_RELAY_PORT || 8095);
const HOST = process.env.HLS_RELAY_HOST || '127.0.0.1';
const SECRET_PATH = process.env.ANIPULSE_EDGE_SECRET_FILE || '/etc/anipulse/edge-proxy-secret';
const SECRET = process.env.ANIPULSE_EDGE_SECRET || (() => {
  try { return fs.readFileSync(SECRET_PATH, 'utf8').trim(); } catch (_) { return ''; }
})();

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const safeLookup = createSafeLookup();
const agent = new https.Agent({ keepAlive: true, maxSockets: 64 });

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Origin, Accept',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    'X-Content-Type-Options': 'nosniff',
  };
}

function handleRequest(req, res) {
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
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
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
server.listen(PORT, HOST, () => {
  console.log(`anipulse-hls-relay listening on ${HOST}:${PORT} (secret=${SECRET ? 'ok' : 'missing'})`);
});
