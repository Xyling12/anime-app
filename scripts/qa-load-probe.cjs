'use strict';

// Подключается только к дочернему шлюзу в локальной песочнице после сетевого фильтра.
const path = require('node:path');
const fs = require('node:fs');
const { monitorEventLoopDelay } = require('node:perf_hooks');
if (!process.send || process.env.QA_OFFLINE !== '1' ||
    !require.cache[require.resolve('./q1-local.cjs')] ||
    path.resolve(process.argv[1]) !== path.resolve(__dirname, '../server/gateway.js') ||
    path.dirname(process.env.TMPDIR || '') !== path.resolve(__dirname, '../qa-report') ||
    path.dirname(process.env.ANIPULSE_DATA_DIR || '') !== process.env.TMPDIR ||
    !path.basename(process.env.TMPDIR).startsWith('local-load-')) {
  throw new Error('Для измерений нужен изолированный дочерний процесс');
}
// До подтверждения от Windows загружаются только средства измерения и сетевой фильтр.
const wait = new Int32Array(new SharedArrayBuffer(4));
const deadline = Date.now() + 10_000;
while (!fs.existsSync(path.join(process.env.TMPDIR, 'limit-applied'))) {
  if (Date.now() >= deadline) throw new Error('Лимит памяти не подтверждён');
  Atomics.wait(wait, 0, 0, 20);
}
const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
let originRequests = 0;
const upstream = require('../server/upstream-http.js');
const create = upstream.createUpstreamHttp;
upstream.createUpstreamHttp = function (...args) {
  const client = create(...args);
  const fetchJson = client.fetchJsonUpstream;
  client.fetchJsonUpstream = async (target, ...rest) => {
    const url = new URL(target);
    if (url.origin !== upstream.UPSTREAMS.shikimori || url.pathname !== '/api/animes') {
      return fetchJson(target, ...rest);
    }
    originRequests++;
    await new Promise(resolve => setTimeout(resolve, 25));
    const page = Number(url.searchParams.get('page') || 1);
    const prefix = url.searchParams.get('search') || 'catalog';
    const rows = Array.from({ length: 20 }, (_, i) => ({
      id: 900000 + page * 100 + i, name: prefix + '-' + i, russian: 'Тестовый сериал ' + i,
      kind: 'tv', status: 'released', episodes: 12, episodes_aired: 12, score: '7.5',
    }));
    return { status: 200, body: Buffer.from(JSON.stringify(rows)) };
  };
  return client;
};

process.on('message', msg => {
  if (msg === 'stop') return process.emit('SIGTERM');
  if (msg === 'collect') {
    global.gc();
    global.gc();
  } else if (msg !== 'measure') return;
  const usage = process.resourceUsage();
  process.send({
    ...process.memoryUsage(), handles: process.getActiveResourcesInfo().length, maxRss: usage.maxRSS * 1024,
    cpuMicros: usage.userCPUTime + usage.systemCPUTime,
    lagMs: lag.max / 1e6, originRequests,
  });
  lag.reset();
});
process.on('disconnect', () => process.exit(1));
