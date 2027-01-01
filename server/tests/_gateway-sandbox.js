'use strict';

// Общая изолированная песочница. Временная база и локальные источники живут только до конца теста.
require('../../scripts/q1-local.cjs');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { stopChildAndCleanup } = require('./_cleanup');

const root = path.resolve(__dirname, '../..');
const gatewayPath = path.join(root, 'server/gateway.js');
const guard = path.join(root, 'scripts/q1-local.cjs');
const drillUrl = pathToFileURL(path.join(root, 'scripts/ops-backup-drill.mjs')).href;
const loopback = '127.0.0.1';

async function sandbox(t, { source, users, pauseSyncWrites = false } = {}) {
  const { buildIsolatedGatewayEnv } = await import(drillUrl);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-resilience-'));
  let child;
  let base;
  t.after(() => stopChildAndCleanup(child, dir));
  fs.writeFileSync(path.join(dir, 'account-deletions.jsonl'), '', { mode: 0o600 });

  if (users) fs.writeFileSync(path.join(dir, 'users.json'), JSON.stringify({ seq: users.length, users }), { mode: 0o600 });

  async function start(delay) {
    const env = buildIsolatedGatewayEnv(dir, 1);
    // Просим ОС сразу зарезервировать свободный порт, без гонки между тестами.
    env.ANIPULSE_PORT = '0';
    if (delay === 'default') delete env.ANIPULSE_SYNC_WRITE_DELAY_MS;
    const args = ['--require', guard];
    if (pauseSyncWrites && delay === 'default') {
      args.push('--require', path.join(__dirname, '_pause-sync-writes.cjs'));
    }
    if (source) {
      env.ANIPULSE_TEST_SOURCE = source;
      args.push('--require', path.join(__dirname, '_local-source.cjs'));
    }
    child = spawn(process.execPath, [...args, gatewayPath], {
      cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Шлюз не готов за 15 секунд')), 15000);
      let output = '';
      child.once('error', () => { clearTimeout(timer); reject(new Error('Не удалось запустить шлюз')); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Шлюз остановился до готовности')); });
      child.stdout.on('data', chunk => {
        output = (output + chunk).slice(-200);
        const found = output.match(/AniPulse gateway on [^:]+:(\d+)\s/);
        if (found) {
          clearTimeout(timer);
          resolve('http://' + loopback + ':' + found[1] + '/alapi/');
        }
      });
    });
  }
  await start();

  async function restart(delay) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    await start(delay);
  }

  function send(route, auth, payload, method = payload === undefined ? 'GET' : 'POST', extraHeaders = {}) {
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (auth) headers.Authorization = 'Bearer ' + auth;
    return fetch(base + route, {
      method,
      headers, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
  }
  async function api(route, auth, payload, expected = 200) {
    const res = await send(route, auth, payload);
    assert.equal(res.status, expected, route + ' вернул HTTP ' + res.status);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    return res.json();
  }
  async function register(nick) {
    const registered = await api('auth/register', null, {
      nick, email: nick.toLowerCase() + '@anipulse-fixture.org',
      password: randomBytes(22).toString('hex') + 'A!', acceptTerms: true, privacyConsent: true,
    });
    assert.equal(typeof registered.token, 'string');
    return registered.token;
  }
  return { api, send, register, restart, dataDir: dir };
}

module.exports = { sandbox, loopback };
