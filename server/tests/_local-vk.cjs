'use strict';

// Провайдеры в дочернем процессе теста. VK и Kodik не вызываются по сети.
const crypto = require('node:crypto');
const upstream = require('../upstream-http');
const original = upstream.createUpstreamHttp;
const session = crypto.randomUUID();
const linkSession = crypto.randomUUID();
const reply = value => ({ status: 200, body: Buffer.from(JSON.stringify(value)) });
upstream.createUpstreamHttp = (...args) => {
  const client = original(...args);
  const calls = new Map();
  function count(key) {
    const n = 1 + (calls.get(key) || 0);
    calls.set(key, n);
    return n;
  }
  client.fetchKodikApi = async () => ({ status: 200, body: Buffer.from('Z_PRIVATE_RESPONSE') });
  client.fetchFollow = async (target, options) => {
    const url = new URL(target);
    if (url.origin === 'https://kodikplayer.com') {
      if (url.pathname === '/ftor') {
        const path = new URL(options.headers.Referer).pathname;
        const n = count('links:' + path);
        if (path === '/qa-html' && n === 1) return { status: 200, body: Buffer.from('<html>Z_PRIVATE</html>') };
        if (path === '/qa-links' && n === 1) return reply({ links: { 720: [{ src: '' }] } });
        if (path === '/qa-busy') return { status: 503, body: Buffer.from('<html>Z_PRIVATE</html>') };
        if (path === '/qa-mixed') return reply({ links: {
          360: [null], 480: [{ src: 'https://localhost/unsafe' }],
          720: [{ src: 'https:broken' }, { src: '//media.example/second.m3u8' }],
        } });
        return reply({ links: { 720: [{ src: '//media.example/first.m3u8' }] } });
      }
      if (url.pathname.startsWith('/qa-')) {
        const n = count('page:' + url.pathname);
        if (url.pathname === '/qa-partial' && n === 1) {
          return { status: 200, body: Buffer.from("vInfo.type = 't';") };
        }
        if (url.pathname === '/qa-retry' && n === 1) {
          await new Promise(resolve => setTimeout(resolve, 50));
          return { status: 503, body: Buffer.from('<html>Z_PRIVATE</html>') };
        }
        if (url.pathname === '/qa-limit' && n === 1) return { status: 429, body: Buffer.alloc(0) };
        if (url.pathname === '/qa-deferred' && n === 1) {
          return { status: 503, retryDeferred: true, body: Buffer.alloc(0) };
        }
        if (url.pathname === '/qa-burst') {
          await new Promise(resolve => setTimeout(resolve, 75));
          return { status: 504, body: Buffer.from('Z_PRIVATE_RESPONSE') };
        }
        if (url.pathname === '/qa-ambiguous') return { status: 200, body: Buffer.from(
          '<select class="serial-series-box"><option value="1"></select>' +
          "vInfo.type='t';vInfo.hash='h';vInfo.id='1';urlParams='{}';") };
        const player = url.pathname === '/qa-format'
          ? '<script>var urlParams = "{\\"d\\":\\"abc\\"}";</script><script>vInfo.type="t";vInfo.hash="h";vInfo.id=123;</script>'
          : "vInfo.type='t';vInfo.hash='h';vInfo.id='1';urlParams='{}';";
        const choices = url.pathname === '/qa-series'
          ? "<div class='serial-series-box'><select><option selected value='15'>15</select></div>" : '';
        return { status: 200, body: Buffer.from(choices + player) };
      }
      if (url.pathname === '/local-error') throw new Error('Z_PRIVATE_RESPONSE\nextra-log-line');
      if (url.pathname === '/local-malformed') {
        return { status: 200, body: Buffer.from("vInfo.type = 't'; vInfo.hash = 'h'; vInfo.id = '1'; urlParams = 'Z_PRIVATE_RESPONSE';") };
      }
      if (url.pathname === '/local-empty') return { status: 200, body: Buffer.alloc(0) };
    }
    if (url.hostname === 'oauth.yandex.ru') {
      return { status: 502, body: Buffer.from('Z_PRIVATE_PROVIDER') };
    }
    if (url.origin !== 'https://id.vk.ru' || options.method !== 'POST') throw new Error('Внешний вызов запрещён');
    const form = new URLSearchParams(options.body);
    if (form.get('client_id') !== 'vk-client') throw new Error('Неверное приложение');
    if (url.pathname === '/oauth2/auth') {
      const challenge = crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url');
      if (form.get('code') !== challenge || !['local-device', 'link-device'].includes(form.get('device_id')) ||
          form.get('grant_type') !== 'authorization_code' || !form.get('state') ||
          form.get('redirect_uri') !== 'https://anipulsetv.ru/alapi/auth/vk/callback') {
        return reply({ error: 'invalid_request' });
      }
      return reply({ access_token: form.get('device_id') === 'link-device' ? linkSession : session });
    }
    if (url.pathname === '/oauth2/user_info' && form.get('access_token') === session) {
      return reply({ user: { user_id: '820145', first_name: 'LocalViewer' } });
    }
    if (url.pathname === '/oauth2/user_info' && form.get('access_token') === linkSession) {
      return reply({ user: { user_id: '820146', first_name: 'LocalLink' } });
    }
    throw new Error('Неверный запрос профиля');
  };
  return client;
};
