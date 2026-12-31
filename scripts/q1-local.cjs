'use strict';

// Загружается только процессами локального QA. В журнале только вид события.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const dns = require('node:dns');
const dgram = require('node:dgram');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

const gateway = path.resolve(__dirname, '../server/gateway.js');
const audit = process.env.Q1_NETWORK_LOG;
function record(kind) {
  if (audit) fs.appendFileSync(audit, kind + '\n');
}

function checkHost(host, kind = 'tcp') {
  if (host == null || host === '') return;
  const name = String(host).toLowerCase();
  if (name === 'localhost' || name === '::1' || name === '[::1]' ||
      (net.isIPv4(name) && name.startsWith('127.')) ||
      (name.startsWith('::ffff:') && net.isIPv4(name.slice(7)) && name.slice(7).startsWith('127.'))) return;
  record('blocked-' + kind);
  throw Object.assign(new Error('Q1 разрешает только локальную сеть loopback'), { code: 'ERR_Q1_EXTERNAL' });
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const values = Array.isArray(args[0]) ? args[0] : args;
  const arg = values[0];
  const host = typeof arg === 'object' ? arg?.host : typeof values[1] === 'string' ? values[1] : undefined;
  checkHost(host);
  return connect.apply(this, args);
};

for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.keys(api)) {
    if (!/^(lookup|lookupService|resolve[A-Za-z0-9]*|reverse)$/.test(key) || typeof api[key] !== 'function') continue;
    const original = api[key];
    api[key] = function (host, ...rest) {
      // Числовые адреса lookup не требуют DNS.
      if (key !== 'lookup' || !net.isIP(host)) checkHost(host, 'dns');
      return original.call(this, host, ...rest);
    };
  }
}
for (const method of ['connect', 'send']) {
  const original = dgram.Socket.prototype[method];
  dgram.Socket.prototype[method] = function (...args) {
    const index = method === 'connect' ? 1 : typeof args[3] === 'number' ? 4 : 2;
    if (typeof args[index] === 'string') checkHost(args[index], 'udp');
    return original.apply(this, args);
  };
}

// У R1, R2 и учебного восстановления отдельное окружение без NODE_OPTIONS.
// Передаём только путь к этому тестовому модулю и счётчик текущего шага.
for (const method of ['spawn', 'spawnSync']) {
  const spawn = childProcess[method];
  childProcess[method] = function (bin, args, opts) {
    if (bin !== process.execPath) return spawn(bin, args, opts);
    const options = Array.isArray(args) ? opts : args;
    if (!options?.env) return spawn(bin, args, opts);
    const argv = Array.isArray(args) ? args : [];
    const env = { ...options.env };
    if (audit && !env.Q1_NETWORK_LOG) env.Q1_NETWORK_LOG = audit;
    // Передаём фильтр независимо от имени файла, рабочего каталога и формы пути.
    const loaded = env.NODE_OPTIONS?.replaceAll('\\', '/').includes(__filename.replaceAll('\\', '/'));
    const command = loaded ? argv : ['--require', __filename, ...argv];
    return spawn(bin, command, { ...options, env });
  };
}
syncBuiltinESMExports();
record('node');

// node --check читает исходник без выполнения. При запуске требование изоляции остаётся.
const syntaxOnly = process.execArgv.length === 1 && process.execArgv[0] === '--check';
if (!syntaxOnly && process.argv[1] && path.resolve(process.argv[1]) === gateway) {
  if (!process.env.ANIPULSE_DATA_DIR) throw new Error('В Q1 требуется отдельный каталог данных шлюза');
  record('gateway');
  // Никаких уведомлений за пределами теста, даже если унаследовано окружение.
  process.env.ANIPULSE_EDGE_RELAY_ORIGIN = 'http://127.0.0.1:0';
  const realFetch = globalThis.fetch;
  globalThis.fetch = function (input, ...rest) {
    const url = typeof input === 'string' ? input : input.url || input.href;
    if (url === 'http://127.0.0.1:0/internal/tg-notify') {
      record('relay-fixture');
      return Promise.resolve(Response.json({ ok: true }));
    }
    return realFetch(input, ...rest);
  };

  // Периодическое обновление каталога идёт напрямую из шлюза, минуя Web.
  const upstream = require('../server/upstream-http.js');
  const create = upstream.createUpstreamHttp;
  upstream.createUpstreamHttp = function (...args) {
    const client = create(...args);
    const original = client.fetchJsonUpstream;
    client.fetchJsonUpstream = async function (target, ...rest) {
      const url = new URL(target);
      if (url.origin === upstream.UPSTREAMS.anilibria && url.pathname === '/api/v1/anime/catalog/releases') {
        record('catalog-fixture');
        return { status: 200, body: Buffer.from(JSON.stringify({ data: [], meta: { pagination: { total_pages: 1 } } })) };
      }
      return original.call(this, target, ...rest);
    };
    return client;
  };
}

module.exports = { checkHost };
