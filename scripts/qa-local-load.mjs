// Только локальный Windows-стенд. Node 24, Python с pywin32. --long = 4 × 45 с, --soak = 10 × 60 с + 15 с простоя.
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildIsolatedGatewayEnv, verifyOutboundIsolation } from './ops-backup-drill.mjs';
import { networkSummary } from './q1-verify.mjs';
import { TTL_MS } from '../server/upstream-http.js';

const root = path.resolve(import.meta.dirname, '..');
const host = '127.0.0.1';
const mib = n => +(n / 2 ** 20).toFixed(2);
const round = n => +n.toFixed(2);
// Стабильная выборка для сравнения занятой памяти после прогрева и после простоя.
const soak = process.argv[2] === '--soak';
const stages = soak ? Array(10).fill(200) : [10, 50, 100, 200];
const seconds = soak ? 60 : process.argv[2] === '--long' ? 45 : 3;
const report = { seconds: seconds * stages.length, processLimitMiB: 512, stages: [] };
let interrupted = false;
function interrupt() { interrupted = true; }

class CheckFailed extends Error {}
function check(ok, label) {
  if (!ok) throw new CheckFailed(label);
}

async function timed(promise, label, ms = 10000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new CheckFailed(label)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

async function freePort() {
  const server = net.createServer();
  server.listen(0, host);
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function seed(data) {
  const accounts = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1, nick: 'QaLoad' + i, password: randomBytes(24).toString('hex'), records: [],
  }));
  const users = accounts.map(({ id, nick, password }) => {
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 2 ** 20 });
    return { id, nick, email: nick.toLowerCase() + '@example.invalid', createdAt: Date.now(),
      pass: ['scrypt2', 32768, 8, 1, salt, hash.toString('hex')].join('$') };
  });
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({ seq: users.length, users }), { mode: 0o600 });
  return accounts;
}

function verifyProgress(account, list) {
  check(Array.isArray(list) && list.length === account.records.length, 'progress-count');
  const byEpisode = new Map(list.map(row => [row.episode, row]));
  for (const expected of account.records) {
    const row = byEpisode.get(expected.episode);
    check(Object.keys(expected).every(key => row?.[key] === expected[key]), 'progress-content');
  }
}

function verifyDisk(data, accounts) {
  const read = name => JSON.parse(fs.readFileSync(path.join(data, name + '.json'), 'utf8'));
  const { users } = read('users');
  const sync = read('sync').users;
  const revoked = read('revoked-tokens').tokens;
  check(users.length === accounts.length && Object.keys(sync).length === accounts.length, 'disk-users');
  for (const account of accounts) {
    check(users.some(u => u.id === account.id && u.nick === account.nick), 'disk-identity');
    const digest = createHash('sha256').update(account.session).digest('hex');
    check(revoked[digest] >= Date.now(), 'disk-logout');
    verifyProgress(account, Object.values(sync[account.id].progress));
  }
  report.persisted = { users: users.length, revoked: Object.keys(revoked).length,
    episodes: accounts.reduce((count, a) => count + a.records.length, 0) };
}

function latency(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const pct = n => round(sorted[Math.ceil(sorted.length * n / 100) - 1]);
  return { requests: sorted.length, p50Ms: pct(50), p95Ms: pct(95), p99Ms: pct(99), maxMs: pct(100) };
}

async function runTraffic(port, gateway, accounts) {
  const routes = {};
  const status = report.status = {};
  const cache = report.cache = { hits: 0, misses: 0 };
  const targets = new Set();
  let samples = [];
  async function request(name, route, { account, body, expected = 200 } = {}) {
    const start = performance.now();
    const headers = {};
    if (account) headers.authorization = 'Bearer ' + account.session;
    if (body) headers['content-type'] = 'application/json';
    const response = await fetch('http://' + host + ':' + port + '/alapi/' + route, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), headers,
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    status[response.status] = (status[response.status] || 0) + 1;
    const bytes = await response.text();
    const ms = performance.now() - start;
    samples.push(ms);
    (routes[name] ??= []).push(ms);
    check(response.status === expected, name + '-http-' + response.status);
    if (name === 'catalog' || name === 'search') {
      targets.add(route);
      cache[response.headers.get('x-cache') === 'HIT' ? 'hits' : 'misses']++;
    }
    return JSON.parse(bytes);
  }
  async function measure(collect = false) {
    check(gateway.connected, 'gateway-exit');
    const message = once(gateway, 'message');
    gateway.send(collect ? 'collect' : 'measure');
    const [sample] = await timed(message, 'gateway-timeout', 3000);
    return sample;
  }
  async function viewer(i, tick) {
    if (i < accounts.length) {
      const account = accounts[i];
      let body;
      // 12 записей в минуту на аккаунт в длинной серии, 120 из 180 разрешённых за час.
      const interval = soak ? 5 : 3;
      if (tick % interval === 0) {
        const index = soak ? (tick % seconds) / interval : account.records.length;
        const progress = { animeId: 900100 + i, episode: index + 1,
          positionMs: 20000 + tick, durationMs: 1200000, updatedAt: Date.now() };
        account.records[index] = progress;
        body = { progress: [progress], profileId: 'main', batchVersion: 1 };
      }
      const result = await request(body ? 'syncWrite' : 'syncRead', 'sync', { account, body });
      check(result.profileId === 'main', 'profile');
      return verifyProgress(account, result.progress);
    }
    const search = (i + tick) % 3 === 0;
    const prefix = search ? 'test' + Math.floor((soak ? tick % seconds : tick) / 10) : 'catalog';
    const page = search ? 1 : 1 + (i + tick) % 2;
    const result = await request(search ? 'search' : 'catalog',
      'shikimori/api/animes?limit=20&page=' + page + (search ? '&search=' + prefix : ''));
    check(result.length === 20 && result.every((r, k) =>
      r.id === 900000 + page * 100 + k && r.name === prefix + '-' + k), 'catalog-content');
  }

  const before = await measure();
  await Promise.all(accounts.map(async account => {
    const login = await request('login', 'auth/login', { body: { login: account.nick, password: account.password } });
    check(login.userId === account.id && login.token, 'login');
    account.session = login.token;
  }));
  let prev = await measure();
  report.startRssMiB = mib(before.rss);
  report.loginRssMiB = mib(prev.rss);
  let tick = 0;
  const start = performance.now();
  for (const viewers of stages) {
    samples = [];
    const stageStart = performance.now();
    const initial = prev;
    let lag = 0;
    for (let second = 0; second < seconds; second++, tick++) {
      check(!interrupted, 'interrupted');
      // Одновременно ровно одна операция на зрителя. Новая волна после завершения предыдущей.
      await Promise.all(Array.from({ length: viewers }, (_, i) => viewer(i, tick)));
      await sleep(Math.max(0, stageStart + (second + 1) * 1000 - performance.now()));
      prev = await measure();
      lag = Math.max(lag, prev.lagMs);
    }
    const elapsed = (performance.now() - stageStart) / 1000;
    const memory = soak ? await retained() : {};
    report.stages.push({ viewers, ...latency(samples), seconds: round(elapsed), rps: round(samples.length / elapsed),
      ...memory,
      rssMiB: mib(prev.rss), maxRssMiB: mib(prev.maxRss), lagMaxMs: round(lag),
      cpuPctOfCore: round((prev.cpuMicros - initial.cpuMicros) / (elapsed * 10000)),
      upstream: prev.originRequests - initial.originRequests });
  }
  report.actualSeconds = round((performance.now() - start) / 1000);
  async function retained() {
    const sample = await measure(true);
    return { heapMiB: mib(sample.heapUsed), externalMiB: mib(sample.external),
      buffersMiB: mib(sample.arrayBuffers), handles: sample.handles, rssAfterGcMiB: mib(sample.rss) };
  }
  if (soak) {
    await sleep(15000);
    report.idle15s = await retained();
  }
  await Promise.all(accounts.map(async account => {
    check((await request('logout', 'auth/logout', { account, body: {} })).ok, 'logout');
    await request('afterLogout', 'sync', { account, expected: 401 });
  }));
  const end = await measure();
  report.endRssMiB = mib(end.rss);
  report.maxRssMiB = mib(end.maxRss);
  report.originRequests = end.originRequests;
  report.uniqueTargets = targets.size;
  check(cache.hits && cache.misses && targets.size, 'proxy-not-measured');
  // При долгом прогоне разрешаем повторную загрузку только после истечения TTL.
  const windows = soak ? 1 + Math.floor(report.actualSeconds * 1000 / TTL_MS) : 1;
  check(end.originRequests >= targets.size && end.originRequests <= targets.size * windows,
    'proxy-deduplication');
  report.routes = Object.fromEntries(Object.entries(routes).map(([name, values]) => [name, latency(values)]));
}

async function main() {
  check(process.platform === 'win32' && /^E:/i.test(root), 'requires-windows-project-on-E');
  check(process.argv.length === 2 || (process.argv.length === 3 && ['--short', '--long', '--soak'].includes(process.argv[2])),
    'usage: node scripts/qa-local-load.mjs [--short|--long|--soak]');
  const parent = path.join(root, 'qa-report');
  fs.mkdirSync(parent, { recursive: true });
  check(fs.realpathSync(parent).toLowerCase() === parent.toLowerCase(), 'unsafe-qa-directory');
  const temp = fs.mkdtempSync(path.join(parent, 'local-load-'));
  const data = path.join(temp, 'data');
  const audit = path.join(temp, 'network.log');
  const children = [];
  function launch(bin, args, env, ipc = false) {
    const child = spawn(bin, args, { cwd: temp, windowsHide: true, env,
      stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'] });
    children.push(child);
    child.done = new Promise(resolve => {
      child.once('error', () => resolve(-1));
      child.once('exit', code => resolve(code));
    });
    child.stderr.on('data', () => { report.childErrors = (report.childErrors ?? 0) + 1; });
    return child;
  }
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    process.env.Q1_NETWORK_LOG = audit;
    await import('./q1-local.cjs');
    fs.mkdirSync(data);
    const accounts = seed(data);
    const port = await freePort();
    const env = { ...buildIsolatedGatewayEnv(data, port), QA_OFFLINE: '1',
      TEMP: temp, TMP: temp, TMPDIR: temp, Q1_NETWORK_LOG: audit };
    // В учебном восстановлении запись синхронная. Здесь нужен обычный буфер шлюза и сброс на SIGTERM.
    delete env.ANIPULSE_SYNC_WRITE_DELAY_MS;
    check(verifyOutboundIsolation(data, env).ok, 'outbound-isolation');
    const script = name => path.resolve(import.meta.dirname, name);
    const gateway = launch(process.execPath, [...(soak ? ['--expose-gc'] : []), '--require', script('q1-local.cjs'),
      '--require', script('qa-load-probe.cjs'), script('../server/gateway.js')], env, true);
    let announcements = '';
    gateway.stdout.setEncoding('utf8');
    const listening = new Promise(resolve => gateway.stdout.on('data', text => {
      announcements = (announcements + text).slice(-4096);
      if (announcements.includes('AniPulse gateway on ' + host + ':' + port)) resolve(true);
    }));
    const limiter = launch('python.exe', ['-I', '-B', script('qa-load-limit.py')], env);
    let output = '';
    limiter.stdout.setEncoding('utf8');
    const applied = new Promise(resolve => limiter.stdout.on('data', text => {
      output += text;
      if (output.startsWith('ready')) resolve(true);
    }));
    limiter.stdin.on('error', () => {});
    limiter.stdin.end(String(gateway.pid) + '\n');
    const failed = Promise.race([limiter.done, gateway.done]).then(() => false);
    check(await timed(Promise.race([applied, failed]), 'limit-timeout'), 'limit-unavailable');
    check(await timed(Promise.race([listening, failed]), 'start-timeout'), 'gateway-start');
    check(!interrupted, 'interrupted');
    await runTraffic(port, gateway, accounts);
    gateway.send('stop');
    check(await timed(gateway.done, 'stop-timeout') === 0, 'gateway-exit');
    check(await timed(limiter.done, 'job-timeout') === 0, 'job-exit');
    const peak = Number(output.trim().split(/\s+/)[1]);
    check(peak > 0 && peak <= report.processLimitMiB * 2 ** 20, 'job-peak');
    report.peakCommitMiB = mib(peak);
    verifyDisk(data, accounts);
    check(!report.childErrors, 'child-stderr');
  } finally {
    try {
      for (const child of children) {
        if (child.pid && child.exitCode === null && !child.signalCode) child.kill();
      }
      await timed(Promise.all(children.map(child => child.done)), 'cleanup-timeout');
      if (fs.existsSync(audit)) report.network = networkSummary(fs.readFileSync(audit, 'utf8'));
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  check(!interrupted, 'interrupted');
  check(report.network?.gateways === 1 && report.network.blocked === 0, 'network-isolation');
}

try {
  await main();
  console.log(JSON.stringify({ ok: true, ...report }));
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ ok: false, error: error instanceof CheckFailed ? error.message : error.name, ...report }));
}
