'use strict';

// Подмена поставщика только в дочернем процессе интеграционного теста.
const upstream = require('../upstream-http');
const create = upstream.createUpstreamHttp;
const ttl = upstream.jsonTtl;
const source = new URL(process.env.ANIPULSE_TEST_SOURCE);
if (source.hostname !== '127.0.0.1' || source.protocol !== 'http:') throw new Error('Expected loopback source');
const detail = '/api/animes/58514';
upstream.jsonTtl = (alias, target) => new URL(target).pathname === detail ? 0 : ttl(alias, target);
upstream.createUpstreamHttp = (...args) => {
  const client = create(...args);
  const follow = client.fetchFollow;
  client.fetchFollow = async (target, options) => {
    const url = new URL(target);
    if (url.origin !== upstream.UPSTREAMS.shikimori || !url.pathname.startsWith('/api/users/')) {
      return follow(target, options);
    }
    const res = await fetch(new URL(url.pathname, source), { redirect: 'error', signal: AbortSignal.timeout(6000) });
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  };
  const request = client.fetchJsonUpstream;
  client.fetchJsonUpstream = async (target, options) => {
    const url = new URL(target);
    if (url.origin !== upstream.UPSTREAMS.shikimori || ![detail, '/api/animes/52991'].includes(url.pathname)) {
      return request(target, options);
    }
    const res = await fetch(new URL(url.pathname, source), { redirect: 'error', signal: AbortSignal.timeout(3000) });
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  };
  return client;
};
