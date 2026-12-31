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
  client.fetchKodikApi = async () => ({ status: 200, body: Buffer.from('Z_PRIVATE_RESPONSE') });
  client.fetchFollow = async (target, options) => {
    const url = new URL(target);
    if (url.origin === 'https://kodikplayer.com') {
      if (url.pathname === '/local-error') throw new Error('Z_PRIVATE_RESPONSE\nextra-log-line');
      if (url.pathname === '/local-malformed') {
        return { status: 200, body: Buffer.from("vInfo.type = 't'; vInfo.hash = 'h'; vInfo.id = '1'; urlParams = 'Z_PRIVATE_RESPONSE';") };
      }
      if (url.pathname === '/local-empty') return { status: 200, body: Buffer.alloc(0) };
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
