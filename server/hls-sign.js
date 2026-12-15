'use strict';

const crypto = require('crypto');

const ALLOWED_HLS_HOST_RE = /^([a-z0-9-]+\.)*(solodcdn\.com|libria\.fun)$/i;
const ALLOWED_HLS_PATH_RE = /\.(m3u8|ts|mp4|m4s|vtt|key)$/i;
const DEFAULT_TTL_SEC = 6 * 3600;

function isAllowedHlsHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return Boolean(h && h.length <= 120 && ALLOWED_HLS_HOST_RE.test(h));
}

function isSafePathname(pathname) {
  if (!pathname || !pathname.startsWith('/')) return false;
  if (pathname.includes('..') || pathname.includes('\\') || /[\x00-\x1f\x7f]/.test(pathname)) {
    return false;
  }
  if (/%2e|%2f|%5c|%00/i.test(pathname)) {
    return false;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    return false;
  }
  if (decoded.includes('..') || decoded.includes('\\') || /[\x00-\x1f\x7f]/.test(decoded)) {
    return false;
  }
  return true;
}

function extractDirPrefix(pathname) {
  const idx = pathname.lastIndexOf('/');
  return idx >= 0 ? pathname.slice(0, idx + 1) : '/';
}

function signHlsPrefix(secret, expSec, host, dirPrefix) {
  return crypto
    .createHmac('sha256', String(secret).trim())
    .update(`${expSec}:${String(host).toLowerCase()}:${dirPrefix}`, 'utf8')
    .digest('hex')
    .slice(0, 24);
}

function buildSignedRelayUrl(rawUrl, { relayOrigin, secret, ttlSec = DEFAULT_TTL_SEC, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!rawUrl || !relayOrigin || !secret) return rawUrl;
  let u;
  try {
    u = new URL(rawUrl);
  } catch (_) {
    return rawUrl;
  }
  if (u.protocol !== 'https:' || (u.port && u.port !== '443') || u.username || u.password) {
    return rawUrl;
  }
  const host = u.hostname.toLowerCase();
  if (!isAllowedHlsHost(host) || !isSafePathname(u.pathname)) {
    return rawUrl;
  }
  const expSec = nowSec + ttlSec;
  const dirPrefix = extractDirPrefix(u.pathname);
  const sig = signHlsPrefix(secret, expSec, host, dirPrefix);
  const cleanOrigin = String(relayOrigin).replace(/\/+$/, '');
  return `${cleanOrigin}/hls/${expSec}/${sig}/${host}${u.pathname}${u.search}`;
}

function verifySignedRelayPath(reqUrl, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || !reqUrl) return { ok: false, reason: 'missing' };
  let parsed;
  try {
    parsed = new URL(reqUrl, 'http://relay.local');
  } catch (_) {
    return { ok: false, reason: 'bad_url' };
  }
  const m = parsed.pathname.match(/^\/hls\/(\d{9,12})\/([a-f0-9]{24})\/([a-z0-9.-]+)(\/.*)$/i);
  if (!m) return { ok: false, reason: 'bad_path' };
  const expSec = Number(m[1]);
  const providedSig = m[2].toLowerCase();
  const host = m[3].toLowerCase();
  const upstreamPath = m[4];

  if (!Number.isSafeInteger(expSec) || expSec < nowSec) {
    return { ok: false, reason: 'expired' };
  }
  if (!isAllowedHlsHost(host)) {
    return { ok: false, reason: 'forbidden_host' };
  }
  if (!isSafePathname(upstreamPath) || !ALLOWED_HLS_PATH_RE.test(upstreamPath)) {
    return { ok: false, reason: 'forbidden_path' };
  }
  const dirPrefix = extractDirPrefix(upstreamPath);
  const expectedSig = signHlsPrefix(secret, expSec, host, dirPrefix);
  const a = Buffer.from(providedSig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_sig' };
  }
  return {
    ok: true,
    host,
    upstreamUrl: `https://${host}${upstreamPath}`,
    isPlaylist: /\.m3u8$/i.test(upstreamPath),
  };
}

function rewriteKodikForEdge(bodyBuf, { relayOrigin, secret, ttlSec = DEFAULT_TTL_SEC, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!relayOrigin || !secret) return bodyBuf;
  try {
    const obj = JSON.parse(bodyBuf.toString('utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return bodyBuf;
    const out = {};
    for (const [q, val] of Object.entries(obj)) {
      out[q] = typeof val === 'string'
        ? buildSignedRelayUrl(val, { relayOrigin, secret, ttlSec, nowSec })
        : val;
    }
    return Buffer.from(JSON.stringify(out));
  } catch (_) {
    return bodyBuf;
  }
}

function rewriteAnilibriaForEdge(bodyBuf) {
  try {
    const text = bodyBuf.toString('utf8');
    // Переводим российские узлы cache-rfn*.libria.fun на Cloudflare-узел cache.libria.fun,
    // чтобы трафик видео шёл через VPN (не geoip:ru) без нагрузки на наш сервер.
    const replaced = text.replace(/https:\/\/cache-[a-z0-9-]+\.libria\.fun\//gi, 'https://cache.libria.fun/');
    return replaced === text ? bodyBuf : Buffer.from(replaced, 'utf8');
  } catch (_) {
    return bodyBuf;
  }
}

module.exports = {
  isAllowedHlsHost,
  extractDirPrefix,
  signHlsPrefix,
  buildSignedRelayUrl,
  verifySignedRelayPath,
  rewriteKodikForEdge,
  rewriteAnilibriaForEdge,
};
