'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildSignedRelayUrl,
  verifySignedRelayPath,
  rewriteKodikForEdge,
  rewriteAnilibriaForEdge,
} = require('../hls-sign');

const TEST_KEY = ['unit', 'test', 'hmac', 'key', '0123456789'].join('-');
const ORIGIN = 'https://anipulsetv.duckdns.org:8443';

test('signed relay URL authorizes both manifest and relative .ts segments in same directory', () => {
  const now = 1_800_000_000;
  const manifest = 'https://wasp.cloud2.solodcdn.com/useruploads/abc/720.mp4:hls:manifest.m3u8';
  const signed = buildSignedRelayUrl(manifest, { relayOrigin: ORIGIN, secret: TEST_KEY, ttlSec: 3600, nowSec: now });
  assert.ok(signed.startsWith(`${ORIGIN}/hls/${now + 3600}/`));

  const parsedManifest = new URL(signed);
  const checkManifest = verifySignedRelayPath(parsedManifest.pathname + parsedManifest.search, TEST_KEY, now + 60);
  assert.equal(checkManifest.ok, true);
  assert.equal(checkManifest.upstreamUrl, manifest);
  assert.equal(checkManifest.isPlaylist, true);

  // Относительный сегмент из .m3u8 наследует /hls/<exp>/<sig>/<host>/<dir>/ и проходит ту же подпись
  const resolvedSegment = new URL('./720.mp4:hls:seg-1-v1-a1.ts', signed);
  const checkSeg = verifySignedRelayPath(resolvedSegment.pathname + resolvedSegment.search, TEST_KEY, now + 60);
  assert.equal(checkSeg.ok, true);
  assert.equal(checkSeg.upstreamUrl, 'https://wasp.cloud2.solodcdn.com/useruploads/abc/720.mp4:hls:seg-1-v1-a1.ts');
  assert.equal(checkSeg.isPlaylist, false);
});

test('relay path verification rejects forged hosts, directory traversal, tampered signatures and expired URLs', () => {
  const now = 1_800_000_000;
  const manifest = 'https://wasp.cloud2.solodcdn.com/useruploads/abc/720.mp4:hls:manifest.m3u8';
  const signed = buildSignedRelayUrl(manifest, { relayOrigin: ORIGIN, secret: TEST_KEY, ttlSec: 60, nowSec: now });
  const p = new URL(signed).pathname;

  // Истёкший срок
  assert.equal(verifySignedRelayPath(p, TEST_KEY, now + 61).ok, false);
  // Подмена директории
  assert.equal(verifySignedRelayPath(p.replace('/abc/', '/other/'), TEST_KEY, now + 10).ok, false);
  // Чужой хост
  assert.equal(verifySignedRelayPath(p.replace('wasp.cloud2.solodcdn.com', 'evil.example.com'), TEST_KEY, now + 10).ok, false);
  // Path traversal (raw and percent-encoded)
  assert.equal(verifySignedRelayPath(p + '/../../etc/passwd.ts', TEST_KEY, now + 10).ok, false);
  const encodedEscape = p.replace('720.mp4:hls:manifest.m3u8', '%2e%2e%2fsecret.m3u8');
  assert.equal(verifySignedRelayPath(encodedEscape, TEST_KEY, now + 10).ok, false);
  // Запрещённое расширение
  assert.equal(verifySignedRelayPath(p.replace('.m3u8', '.html'), TEST_KEY, now + 10).ok, false);
  // Неподписанные query-параметры отбрасываются
  const withQuery = verifySignedRelayPath(p + '?evil=1', TEST_KEY, now + 10);
  assert.equal(withQuery.ok, true);
  assert.equal(withQuery.upstreamUrl, manifest);
});

test('rewriteKodikForEdge and rewriteAnilibriaForEdge transform only allowed CDN hosts', () => {
  const now = 1_800_000_000;
  const kodikIn = Buffer.from(JSON.stringify({
    480: 'https://wasp.cloud2.solodcdn.com/u/1/480.mp4:hls:manifest.m3u8',
    720: 'https://wasp.cloud2.solodcdn.com/u/1/720.mp4:hls:manifest.m3u8',
  }));
  const kodikOut = JSON.parse(rewriteKodikForEdge(kodikIn, { relayOrigin: ORIGIN, secret: TEST_KEY, nowSec: now }).toString());
  assert.ok(kodikOut['480'].startsWith(`${ORIGIN}/hls/`));
  assert.ok(kodikOut['720'].startsWith(`${ORIGIN}/hls/`));

  const alIn = Buffer.from(JSON.stringify({
    found: true,
    episodes: [{ ordinal: 1, hls_1080: 'https://cache-rfn.libria.fun/videos/media/ts/1/1080/a.m3u8' }],
  }));
  const alOut = JSON.parse(rewriteAnilibriaForEdge(alIn).toString());
  assert.equal(alOut.episodes[0].hls_1080, 'https://cache.libria.fun/videos/media/ts/1/1080/a.m3u8');
});
