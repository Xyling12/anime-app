// Временный HTTPS-стенд для отдельного debug-пакета. Закрытый ключ существует только в памяти.
import { fork, execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const root = fileURLToPath(new URL('../qa-report/android-local/', import.meta.url));
const host = '127.0.0.1';
const port = 18443;
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp, { recursive: true });
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const cert = execFileSync('python', ['-c', [
  'from cryptography import x509',
  'from cryptography.hazmat.primitives import serialization as s, hashes',
  'from datetime import datetime, timezone, timedelta',
  'import sys',
  'k=s.load_pem_private_key(sys.stdin.buffer.read(),None)',
  'n=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,"localhost")])',
  'now=datetime.now(timezone.utc)',
  'b=x509.CertificateBuilder().subject_name(n).issuer_name(n).public_key(k.public_key()).serial_number(x509.random_serial_number())',
  'b=b.not_valid_before(now-timedelta(hours=1)).not_valid_after(now+timedelta(days=1))',
  'b=b.add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]),False)',
  'sys.stdout.buffer.write(b.sign(k,hashes.SHA256()).public_bytes(s.Encoding.PEM))',
].join('\n')], { input: privateKey.export({ type: 'pkcs8', format: 'pem' }), windowsHide: true });
const sharedWeb = process.argv.includes('--shared-web');
const workerProbe = process.argv.includes('--notice-worker');
if (workerProbe && sharedWeb) throw new Error('Для проверки уведомлений нужен отдельный стенд');
// Только счётчики одноразовой песочницы. Обычный режим не открывает этот маршрут.
const workerStats = { accepted: 0, rejected: 0, fetched: 0, released: 0, inspected: 0, timedOut: 0 };
let pending;
function holdReply(stage, reply, res) {
  function release(success) {
    if (pending?.release !== release) return;
    clearTimeout(timer);
    pending = undefined;
    if (!success || res.destroyed) {
      workerStats.timedOut++;
      if (reply.statusCode < 400) counters.errors++;
      reply.destroy();
      if (!res.destroyed) res.writeHead(504).end();
      return;
    }
    if (stage === 'catalog') workerStats.released++;
    else workerStats.inspected++;
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
  }
  const timer = setTimeout(() => release(false), 3500);
  pending = { stage, release };
  res.once('close', () => release(false));
  return true;
}
function observeWorker(name, req, reply, res) {
  if (name === '/alapi/auth/me' && req.method === 'GET') {
    if (reply.statusCode === 200) workerStats.accepted++;
    if (reply.statusCode === 401) {
      workerStats.rejected++;
      // Сначала проверяем, что карточка не появилась до ответа об отзыве сеанса.
      if (!pending && workerStats.released > workerStats.inspected) return holdReply('denied', reply, res);
    }
  }
  if (name === '/alapi/auth/delete-account' && req.method === 'POST' && reply.statusCode === 200 &&
      pending?.stage === 'catalog') pending.release(true);
  if (req.method !== 'GET' || !name.startsWith('/alapi/shikimori/api/animes/')) return false;
  workerStats.fetched++;
  // Задерживаем ответ локального каталога до подтверждения удаления настоящим шлюзом.
  if (name === '/alapi/shikimori/api/animes/57001' && reply.statusCode === 200 && !pending) {
    return holdReply('catalog', reply, res);
  }
  return false;
}
let ready = false;
const counters = { calls: 0, errors: 0, catalog: 0, playlist: 0, segment: 0, account: 0 };
const api = https.createServer({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert }, (req, res) => {
  if (!ready) return res.writeHead(503).end();
  if (workerProbe && req.headers.host === 'localhost:18443') {
    if (req.method === 'GET' && req.url === '/__qa/worker') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ...workerStats, stage: pending?.stage || 'idle', mode: 'notice-worker' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/__qa/worker/confirm') {
      if (pending?.stage !== 'denied') return res.writeHead(409).end();
      pending.release(true);
      return res.writeHead(204).end();
    }
  }
  const name = req.url.split('?')[0];
  // Только синтетическая сессия общей локальной песочницы. Другие маршруты управления закрыты.
  const fixture = sharedWeb && req.method === 'GET' && [
    '/__qa/health', '/__qa/session?role=plus', '/__qa/session?role=regular',
  ].includes(req.url);
  if ((!name.startsWith('/alapi/') && !fixture) || name.includes('..') || req.headers.host !== 'localhost:18443') {
    res.writeHead(403).end();
    return;
  }
  counters.calls++;
  if (name.includes('/shikimori/')) counters.catalog++;
  if (name.endsWith('.m3u8')) counters.playlist++;
  if (name.endsWith('.ts')) counters.segment++;
  if (name.includes('/auth/')) counters.account++;
  const upstream = http.request({
    host, port: 18099, method: req.method, path: req.url,
    headers: { ...req.headers, host: host + ':18099' }, timeout: 20000,
  }, reply => {
    if (reply.statusCode >= 400) counters.errors++;
    if (workerProbe && observeWorker(name, req, reply, res)) return;
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
  });
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => { counters.errors++; if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(upstream);
});
api.listen(port, host);
await once(api, 'listening');
const stop = path.join(root, 'stop');
const ephemeral = [stop, ...['counts.json', 'res/raw/qa_local.pem', 'res/xml/qa_network.xml'].map(name => path.join(root, name))];
function cleanArtifacts() {
  for (const file of ephemeral) fs.rmSync(file, { force: true });
}
cleanArtifacts();
const env = { TMP: tmp, TEMP: tmp, TMPDIR: tmp, QA_FRONT_PORT: '0', QA_ANDROID_HTTPS: '1' };
if (sharedWeb) {
  env.QA_FRONT_PORT = '3005';
  env.QA_WEB_UPSTREAM = 'http://127.0.0.1:3006';
}
for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'SystemDrive', 'LANG']) {
  if (process.env[name]) env[name] = process.env[name];
}
const gateway = fork(fileURLToPath(new URL('./qa-sandbox-gateway.mjs', import.meta.url)),
  ['--offline', '--port', '18099'], {
    env,
    stdio: ['ignore', 'pipe', 'ignore', 'ipc'], windowsHide: true,
  });

function shutdown() {
  clearInterval(tick);
  api.close();
  api.closeAllConnections();
  if (gateway.connected) gateway.disconnect();
}

const deadline = Date.now() + 2 * 60 * 60 * 1000;
const tick = setInterval(() => {
  if (fs.existsSync(stop) || Date.now() >= deadline) return shutdown();
  if (ready) fs.writeFileSync(path.join(root, 'counts.json'), JSON.stringify(counters));
}, 1000);
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
gateway.once('exit', code => {
  shutdown();
  cleanArtifacts();
  process.exitCode = code || (ready ? 0 : 1);
});
let output = '';
gateway.stdout.on('data', chunk => {
  if (ready) return;
  output = (output + chunk.toString()).slice(-8192);
  if (!/"ready"\s*:\s*true/.test(output)) return;
  output = '';
  for (const dir of ['raw', 'xml']) fs.mkdirSync(path.join(root, 'res', dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'res/raw/qa_local.pem'), cert);
  fs.writeFileSync(path.join(root, 'res/xml/qa_network.xml'),
    '<network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors>' +
    '<certificates src="@raw/qa_local"/></trust-anchors></base-config></network-security-config>');
  ready = true;
  console.log('Android QA ready');
});
