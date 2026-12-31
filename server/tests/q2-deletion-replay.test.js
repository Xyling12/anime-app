'use strict';

/**
 * Q2 · КП-1 (Q2-B3), КП-2 (Q2-B4a), КП-5 ч.1 (Q2-B6), live-удаление под SYNC_FLUSH_DELAY_MS=60000
 * и проверка bash-приёмников/синхронизатора (Q2-B1, Q2-T1).
 *
 * Каждый тест полностью независим и проходит отдельно через `--test-name-pattern`.
 * Все операции выполняются строго в изолированных каталогах `os.tmpdir()` при 0 внешних вызовах.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const {
  createBackup,
  backupAvatars,
  restoreAvatars,
  verifyBackup,
  inspectBackup,
  restoreBackup,
  confirmSeqFloor,
} = require('../backup');
const {
  GENESIS_PREV_HASH,
  resolveDeletionJournalFile,
  computeDeletionEntryHash,
  readAndVerifyDeletionJournal,
  appendDeletionJournalEntry,
  applyAccountDeletionToDir,
  purgeUserFromNotificationsDb,
} = require('../account-deletion');
const { computeYooMoneySign } = require('../donate');
const { stopChildAndCleanup } = require('./_cleanup');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const GATEWAY_PATH = path.join(PROJECT_ROOT, 'server', 'gateway.js');
const BACKUP_SCRIPT_PATH = path.join(PROJECT_ROOT, 'server', 'backup.js');
const RECV_SCRIPT_PATH = path.join(PROJECT_ROOT, 'server', 'deploy', 'anipulse-backup-recv.sh');
const SYNC_SCRIPT_PATH = path.join(PROJECT_ROOT, 'server', 'deploy', 'anipulse-backup-sync.sh');
const BOT_RECV_SCRIPT_PATH = path.join(PROJECT_ROOT, 'server', 'deploy', 'anipulse-bot-backup-recv.sh');

const SYNTH_PASS = 'Q2SynthPass-2026!'; // gitleaks:allow — синтетическая фикстура теста
const SYNTH_YM_SECRET = 'q2-synth-yoomoney-secret-local'; // gitleaks:allow — синтетический секрет

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function startGateway(dataDir, extraEnv = {}) {
  const journal = path.join(dataDir, 'account-deletions.jsonl');
  if (!fs.existsSync(journal) && !fs.existsSync(path.join(dataDir, 'users.json'))) {
    fs.writeFileSync(journal, '', { flag: 'wx', mode: 0o600 });
  }
  const port = await freePort();
  const env = {
    ...process.env,
    ANIPULSE_DATA_DIR: dataDir,
    ANIPULSE_DELETION_JOURNAL_FILE: path.join(dataDir, 'account-deletions.jsonl'),
    ANIPULSE_PORT: String(port),
    ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
    ANIPULSE_ANALYTICS_WRITE_DELAY_MS: '0',
    ANIPULSE_DONATE_FUNNEL_WRITE_DELAY_MS: '0',
    ANIPULSE_PLAYBACK_WRITE_DELAY_MS: '0',
    ANIPULSE_SKIP_MX_CHECK: '1',
    ANIPULSE_EDGE_SECRET: '',
    ANIPULSE_TG_BRIDGE_SECRET: '',
    ANIPULSE_EDGE_RELAY_ORIGIN: 'http://127.0.0.1:0',
    YOOMONEY_SECRET: '',
    YOOMONEY_RECEIVER: 'DISABLED_TEST_SANDBOX',
    KODIK_TOKEN: '',
    KODIK_PROXY: '',
    ...extraEnv,
  };
  const child = spawn(process.execPath, [GATEWAY_PATH], {
    cwd: PROJECT_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`gateway start timeout: ${stderr}`)), 12_000);
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`gateway exited (${code}): ${stderr}`)); });
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes(`AniPulse gateway on 127.0.0.1:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  });
  return {
    child,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    async stop() {
      await stopChildAndCleanup(child, null);
    },
  };
}

async function apiJson(baseUrl, route, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

function invokeSocialLoginInSubprocess(dataDir, { provider, extId, displayName, state, bindHash = null }) {
  const script = `
    const gw = require(${JSON.stringify(GATEWAY_PATH)});
    (async () => {
      const headersOut = Object.create(null);
      let status = 200;
      let body = '';
      const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
      const res = {
        getHeader(k) { return headersOut[String(k).toLowerCase()]; },
        setHeader(k, v) { headersOut[String(k).toLowerCase()] = v; },
        writeHead(code, hdrs) {
          status = code;
          if (hdrs) {
            for (const [k, v] of Object.entries(hdrs)) headersOut[String(k).toLowerCase()] = v;
          }
        },
        end(chunk) { if (chunk) body += String(chunk); },
      };
      await gw.socialLogin(${JSON.stringify(provider)}, ${JSON.stringify(extId)}, ${JSON.stringify(displayName)}, req, res, ${JSON.stringify(state)}, ${JSON.stringify(bindHash)});
      process.stdout.write(JSON.stringify({ status, headers: headersOut, body }));
    })().catch((err) => {
      console.error(err && err.stack ? err.stack : err);
      process.exit(1);
    });
  `;
  const run = spawnSync(process.execPath, ['-e', script], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: dataDir,
      ANIPULSE_DELETION_JOURNAL_FILE: path.join(dataDir, 'account-deletions.jsonl'),
      ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
      ANIPULSE_SKIP_MX_CHECK: '1',
    },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, `socialLogin helper failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

function findBashExecutable() {
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }
  return fs.existsSync('/bin/bash') ? '/bin/bash' : null;
}

function toPosixPath(p) {
  if (process.platform !== 'win32') return p;
  return p.replace(/^([A-Za-z]):\\/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');
}

// =============================================================================
// КП-1 (Q2-B3): Неполный журнал удалений, подмена при том же числе строк,
// --inspect vs fail-closed --restore, полный replay без воскрешения SynthAlpha
// =============================================================================
test('Q2: подтверждение удаления в старой вкладке не действует на текущую сессию другого владельца', async t => {
  const root = mkTmp('anipulse-dr-tab-');
  const gw = await startGateway(root);
  t.after(async () => {
    await gw.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const headers = { 'x-anipulse-client': 'web', origin: 'https://anipulsetv.ru' };
  const make = async nick => {
    const res = await apiJson(gw.baseUrl, '/alapi/auth/register', {
      method: 'POST', headers, body: { nick, email: nick + '@example.com', password: SYNTH_PASS,
        acceptTerms: true, privacyConsent: true },
    });
    assert.equal(res.status, 200);
    return res;
  };
  const a = await make('OldTab');
  const b = await make('NewTab');
  const session = b.headers.getSetCookie().find(s => s.includes('anipulse_session='));
  assert.ok(session);
  const remove = async expectedUserId => apiJson(gw.baseUrl, '/alapi/auth/delete-account', {
    method: 'POST', headers: { ...headers, cookie: session.split(';')[0] },
    body: { confirm: 'DELETE', password: SYNTH_PASS, expectedUserId },
  });
  const journal = () => readAndVerifyDeletionJournal(path.join(root, 'account-deletions.jsonl'));
  for (const id of [a.json.userId, undefined, null, String(b.json.userId)]) {
    const denied = await remove(id);
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.has('set-cookie'), false);
    assert.equal(journal().entries.length, 0);
  }
  assert.equal((await remove(b.json.userId)).status, 200);
  assert.deepEqual(journal().entries.map(e => e.userId), [b.json.userId]);
});

test('Q2: очистка одиночного платёжного оповещения учитывается при записи и не повторяется', () => {
  const notice = { type: 'system', from: 'AniPulse',
    text: 'Поддержка «Хранитель» (ЮMoney): +50 ₽\nАккаунт: OldName (ap_11)\nХранитель: +15 дн.\nОперация: qa-11' };
  const db = { byUser: { 2: [{ ...notice }], 3: [{ ...notice }] } };
  assert.equal(purgeUserFromNotificationsDb(db, 1, 'OldName'), false);
  assert.equal(purgeUserFromNotificationsDb(db, 11), true);
  const expected = { ...notice, text: notice.text.replace('OldName (ap_11)', 'удалён') };
  assert.deepEqual(db.byUser, { 2: [expected], 3: [expected] });
  assert.equal(purgeUserFromNotificationsDb(db, 11), false);
});

test('Q2: комментарии сохраняют автора при смене ника, удалении и повторном восстановлении', async t => {
  const root = mkTmp('anipulse-dr-comments-');
  const gateways = [];
  t.after(async () => {
    for (const gw of gateways) await gw.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const dataDir = path.join(root, 'original');
  const outDir = path.join(root, 'restored');
  const keyFile = path.join(root, 'synthetic.key');
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
  fs.writeFileSync(deletionJournalFile, '');
  const write = (name, value) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(value));
  const salt = 'qa-comments';
  const pass = salt + ':' + crypto.scryptSync(SYNTH_PASS, salt, 32).toString('hex');
  write('users.json', { seq: 2, users: [
    { id: 1, nick: 'ArchiveA', email: 'a@example.com', emailVerified: true, pass, avatar: 4, avatarRev: 11 },
    { id: 2, nick: 'ArchiveB', email: 'b@example.com', emailVerified: true, pass, customAvatar: true, avatarRev: 22 },
  ] });
  write('sync.json', { users: {} });
  write('donations.json', { operations: {}, history: [] });
  const kept = [
    { id: 21, userId: 2, nick: 'ArchiveA', avatar: 3, text: 'keep', spoiler: true },
    { id: 22, nick: 'ArchiveB', avatar: -1, text: 'legacy' },
    { id: 23, userId: 99, nick: 'ArchiveB', avatar: -1, text: 'missing' },
  ];
  write('comments.json', { 42: [...kept, { id: 24, userId: 1, nick: 'ArchiveB', text: 'delete' }] });
  const portrait = Buffer.from('synthetic-avatar-of-second');
  fs.mkdirSync(path.join(dataDir, 'avatars'));
  fs.writeFileSync(path.join(dataDir, 'avatars', '2.img'), portrait);
  const pictures = await backupAvatars({ dataDir, backupDir: path.join(root, 'backups'), keyFile });
  async function checkComments(gw, before = false) {
    const res = await apiJson(gw.baseUrl, '/alapi/comments?animeId=42');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.map(c => c.id), before ? [21, 22, 23, 24] : [21, 22, 23]);
    const [author, legacy, missing] = res.json;
    // Загрузка пользовательской картинки использует актуальный ник вместе с ревизией.
    assert.deepEqual([author.userId, author.nick, author.avatar, author.avatarRev, author.text, author.spoiler],
      [2, 'ArchiveB', -1, 22, 'keep', true]);
    const image = await fetch(gw.baseUrl + '/alapi/avatar-img?nick=' + encodeURIComponent(author.nick));
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), portrait);
    for (const c of [legacy, missing]) {
      assert.equal(c.nick, 'Скрыто');
      assert.equal(c.avatar, 0);
      assert.equal(c.avatarRev, 0);
      assert.equal(c.supporter.active, false);
    }
    assert.equal(legacy.userId, undefined);
    assert.equal(missing.userId, 99);
  }
  const live = await startGateway(dataDir);
  gateways.push(live);
  await checkComments(live, true);
  const snapshot = await createBackup({ dataDir, backupDir: path.join(root, 'backups'), keyFile, requireCore: true });
  const login = await apiJson(live.baseUrl, '/alapi/auth/login', {
    method: 'POST', body: { login: 'ArchiveA', password: SYNTH_PASS },
  });
  assert.equal(login.status, 200);
  const deleted = await apiJson(live.baseUrl, '/alapi/auth/delete-account', {
    method: 'POST', token: login.json.token, body: { confirm: 'DELETE', password: SYNTH_PASS },
  });
  assert.equal(deleted.status, 200);
  await checkComments(live);
  const expectedDeletionTip = readAndVerifyDeletionJournal(deletionJournalFile).tip;
  for (let i = 0; i < 2; i++) {
    const result = restoreBackup(snapshot, { outDir, keyFile, requireCore: true, deletionJournalFile, expectedDeletionTip });
    assert.deepEqual(result.replayedUserIds, [1]);
    const images = restoreAvatars(pictures, { outDir, keyFile, deletionJournalFile, expectedDeletionTip });
    assert.deepEqual(images.restoredFiles, ['2.img']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'comments.json'), 'utf8')), { 42: kept });
  }
  require('./_withdrawal-review.cjs')(outDir, 2);
  const recovered = await startGateway(outDir);
  gateways.push(recovered);
  const replacement = await apiJson(recovered.baseUrl, '/alapi/auth/register', {
    method: 'POST', body: { nick: 'ArchiveA', email: 'new@example.com', password: SYNTH_PASS,
      acceptTerms: true, privacyConsent: true },
  });
  assert.equal(replacement.status, 200);
  assert.ok(replacement.json.userId > 2);
  await checkComments(recovered);
  for (const dir of [dataDir, outDir]) {
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'comments.json'), 'utf8')), { 42: kept });
  }
});

test('Q2: удаление и повторное восстановление сохраняют второго владельца при совпадении старого ника', async t => {
  const root = mkTmp('anipulse-dr-pair-');
  const dataDir = path.join(root, 'original');
  const backupDir = path.join(root, 'backups');
  const keyFile = path.join(root, 'synthetic.key');
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(keyFile, crypto.randomBytes(32));
  const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
  const save = (name, value) => fs.writeFileSync(path.join(dataDir, name + '.json'), JSON.stringify(value));
  // Старый ник второго пользователя теперь принадлежит первому.
  const historical = { userId: 2, nick: 'PairAlpha', text: 'keep' };
  const mention = { type: 'mention', fromUserId: 2, from: historical.nick, text: 'keep' };
  const payment = (id, status, nick = historical.nick) => ({
    type: 'system', from: 'AniPulse', read: true,
    text: ['Поддержка «Хранитель» (ЮMoney): +100 ₽ (на счёт 98.5 ₽)',
      `Аккаунт: ${nick} (ap_${id})`, status, 'Операция: qa-payment'].join('\n'),
  });
  const granted = payment(1, 'Хранитель: +30 дн.', 'OldAlpha');
  const small = payment(1, 'Без статуса «Хранитель» (сумма ниже 50 ₽)', 'id 1');
  small.text = small.text.replace('+100 ₽ (на счёт 98.5 ₽)', '+10 ₽');
  const untouched = [
    payment(11, 'Хранитель: +30 дн.'),
    { ...granted, from: 'Moderator' },
    { ...granted, text: 'Сообщение администратора\nАккаунт: OldAlpha (ap_1)' },
    { ...granted, text: granted.text.split('\n').slice(0, 3).join('\n') },
    { ...granted, text: granted.text.replace('(ap_1)', '(ap_1) дописано') },
  ];
  const complaint = { id: 1, reporterId: 2, targetNick: historical.nick, targetUserId: 2,
    snapshot: historical, createdAt: Date.now(), status: 'open' };
  const removed = 'Удалённый аккаунт';
  const old = { userId: 1, nick: 'OldAlpha', text: 'old message' };
  const profile = { ...complaint, id: 3, type: 'profile', targetId: old.nick, targetNick: old.nick,
    targetUserId: 1, snapshot: old };
  const cited = { ...complaint, id: 4, type: 'chat', targetId: '51',
    snapshot: { ...historical, replyTo: { ...old, id: 50 } } };
  const dm = { ...complaint, id: 5, type: 'dm', targetId: '60', reporterId: 1, reporterNick: old.nick,
    snapshot: { userId: 2, from: historical.nick, to: old.nick, text: 'keep evidence' } };
  const sent = { ...complaint, id: 6, type: 'dm', targetId: '61', targetUserId: 1, targetNick: old.nick,
    snapshot: { userId: 1, from: old.nick, to: historical.nick, text: 'retained evidence' } };
  const otherQuote = { ...complaint, id: 7, type: 'chat', targetId: '52',
    snapshot: { ...historical, replyTo: historical } };
  const kept = [complaint, { ...complaint, id: 2, targetUserId: 0 }];
  save('chat', { messages: [{ userId: 2, replyTo: historical },
    { userId: 2, replyTo: { ...historical, userId: 1, nick: 'OldAlpha' } }] });
  save('notifications', { byUser: { 2: [mention, { ...mention, fromUserId: 1 },
    { type: 'mention', from: 'PairAlpha' }, granted, small, ...untouched] } });
  save('reports', { seq: 7, items: [...kept, profile, cited, dm, sent, otherQuote] });
  save('dms', { threads: {}, lastRead: { '1:2': 49, '2:11': 75 } });
  save('donations', { operations: {}, history: [] });
  const gateways = [];
  t.after(async () => {
    for (const gw of gateways) await gw.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const gw = await startGateway(dataDir);
  gateways.push(gw);
  async function register(nick) {
    const response = await apiJson(gw.baseUrl, '/alapi/auth/register', {
      method: 'POST', body: { nick, email: nick + '@example.com', password: SYNTH_PASS,
        acceptTerms: true, privacyConsent: true },
    });
    assert.equal(response.status, 200);
    return response.json.token;
  }
  const first = await register('PairAlpha');
  const second = await register('PairBeta');
  async function watch(token, episode) {
    const updatedAt = Date.now();
    const res = await apiJson(gw.baseUrl, '/alapi/sync', {
      token, method: 'POST', body: { profileId: 'main', progress: [
        { animeId: 5114, episode, positionMs: 200000, durationMs: 1440000, watched: false, updatedAt },
      ], favorites: [{ animeId: 5114, title: 'Pair', status: 'watching', updatedAt }] },
    });
    assert.equal(res.status, 200);
  }
  await watch(first, 1);
  await watch(second, 2);
  const state = dir => {
    const user = read(dir, 'users').users.find(u => u.id === 2);
    return { consent: [user.termsAcceptedAt, user.termsVersion, user.privacyConsentAt, user.privacyConsentVersion],
      sync: read(dir, 'sync').users[2] };
  };
  const original = state(dataDir);
  assert.ok(original.sync && original.consent.every(Boolean));
  const snapshot = await createBackup({ dataDir, backupDir, keyFile, requireCore: true });
  await watch(second, 3);
  const moreRecent = state(dataDir);
  assert.notDeepEqual(moreRecent.sync, original.sync);
  const result = await apiJson(gw.baseUrl, '/alapi/auth/delete-account', {
    method: 'POST', token: first, body: { confirm: 'DELETE', password: SYNTH_PASS, deleteBotSubscriptions: true },
  });
  assert.equal(result.status, 200);
  assert.equal((await apiJson(gw.baseUrl, '/alapi/auth/me', { token: first })).status, 401);
  assert.equal((await apiJson(gw.baseUrl, '/alapi/auth/me', { token: second })).status, 200);
  const check = (dir, before) => {
    assert.deepEqual(read(dir, 'users').users.map(u => u.id), [2]);
    assert.deepEqual(state(dir), before);
    assert.equal(read(dir, 'sync').users[1], undefined);
    assert.deepEqual(read(dir, 'notifications').byUser[2], [mention,
      { ...granted, text: granted.text.replace('Аккаунт: OldAlpha (ap_1)', 'Аккаунт: удалён') },
      { ...small, text: small.text.replace('Аккаунт: id 1 (ap_1)', 'Аккаунт: удалён') },
      ...untouched,
    ]);
    // В жалобах очищаем и копии старых имён, и цитату. Текст доказательства,
    // второй участник ЛС и цитата второго автора с совпавшим ником сохраняются.
    assert.deepEqual(read(dir, 'reports').items, [...kept,
      { ...profile, targetUserId: null, targetNick: removed, targetId: removed,
        snapshot: { ...old, userId: null, nick: removed } },
      { ...cited, snapshot: { ...historical,
        replyTo: { id: 50, userId: null, nick: removed, text: 'Сообщение удалено' } } },
      { ...dm, reporterId: null, reporterNick: removed, snapshot: { ...dm.snapshot, to: removed } },
      { ...sent, targetUserId: null, targetNick: removed, snapshot: { ...sent.snapshot, userId: null, from: removed } },
      otherQuote,
    ]);
    const messages = read(dir, 'chat').messages;
    assert.deepEqual(messages[0].replyTo, historical);
    assert.equal(messages[1].replyTo.userId, null);
    assert.deepEqual(read(dir, 'dms').lastRead, { '2:11': 75 });
  };
  check(dataDir, moreRecent);
  const journal = readAndVerifyDeletionJournal(deletionJournalFile);
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].clearManualSubs, true);
  const outDir = path.join(root, 'recovered');
  const options = { outDir, keyFile, deletionJournalFile, requireCore: true, expectedDeletionTip: journal.tip };
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(restoreBackup(snapshot, options).replayedUserIds, [1]);
    check(outDir, original);
    check(dataDir, moreRecent);
  }
  require('./_withdrawal-review.cjs')(outDir, 2);
  const restored = await startGateway(outDir);
  gateways.push(restored);
  const login = login => apiJson(restored.baseUrl, '/alapi/auth/login', {
    method: 'POST', body: { login, password: SYNTH_PASS },
  });
  assert.equal((await login('PairAlpha')).status, 401);
  const beta = await login('PairBeta');
  assert.equal(beta.status, 200);
  const res = await apiJson(restored.baseUrl, '/alapi/sync', { token: beta.json.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.progress[0].episode, 2);
  assert.equal(res.json.favorites[0].animeId, 5114);
  check(dataDir, moreRecent);
});

test('КП-1 (Q2-B3): fail-closed --restore catches truncated tail and same-line-count tampering before touching disk, --inspect works in os.tmpdir(), and full replay erases SynthAlpha while preserving SynthBeta', async () => {
  const root = mkTmp('anipulse-kp1-');
  const liveDir = path.join(root, 'live');
  const backupDir = path.join(root, 'backups');
  const keyFile = path.join(root, 'kp1.key');
  fs.mkdirSync(liveDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
  fs.writeFileSync(path.join(liveDir, 'auth-secret'), 'k1-secret-'.padEnd(64, '0'), { mode: 0o600 });

  // Убеждаемся, что resolveDeletionJournalFile без ENV ведёт в dataDir, а не в E:\var\lib\anipulse
  assert.equal(resolveDeletionJournalFile(liveDir, {}), path.join(liveDir, 'account-deletions.jsonl'));
  const forbiddenWinVarLib = path.resolve(path.parse(PROJECT_ROOT).root, 'var', 'lib', 'anipulse');
  const existedBefore = fs.existsSync(forbiddenWinVarLib);

  let gwLive = null;
  let gwRestored = null;
  try {
    gwLive = await startGateway(liveDir, { YOOMONEY_SECRET: SYNTH_YM_SECRET });

    // Создаём 3 пользователей: PreDeleted (id=1), SynthAlpha (id=2), SynthBeta (id=3)
    const regPre = await apiJson(gwLive.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'PreDeleted', email: 'pre@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    const regAlpha = await apiJson(gwLive.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'SynthAlpha', email: 'alpha@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    const regBeta = await apiJson(gwLive.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'SynthBeta', email: 'beta@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(regPre.status, 200);
    assert.equal(regAlpha.status, 200);
    assert.equal(regBeta.status, 200);
    assert.equal(regAlpha.json.userId, 2);
    assert.equal(regBeta.json.userId, 3);

    // Донаты для Alpha (чтобы проверить отвязку при replay) и семейный профиль
    const payAlpha = {
      notification_type: 'card-incoming',
      operation_id: 'kp1_op_alpha_199',
      amount: '199.00',
      withdraw_amount: '199.00',
      currency: '643',
      datetime: new Date().toISOString(),
      sender: '',
      codepro: 'false',
      label: 'ap_2_plus1m',
    };
    payAlpha.sign = computeYooMoneySign(payAlpha, SYNTH_YM_SECRET);
    assert.equal((await fetch(`${gwLive.baseUrl}/alapi/donate/yoomoney-webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(payAlpha).toString(),
    })).status, 200);

    const famAlpha = await apiJson(gwLive.baseUrl, '/alapi/profiles', {
      method: 'POST',
      token: regAlpha.json.token,
      body: { action: 'create', name: 'AlphaKid', avatar: 'fox', color: '#7c4dff' },
    });
    assert.equal(famAlpha.status, 200);
    const alphaFamId = famAlpha.json.profile.id;

    // Синк main + family для Alpha и main для Beta + аналитика
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: regAlpha.json.token,
      body: {
        profileId: 'main',
        progress: [{ animeId: 52991, episode: 1, positionMs: 600_000, durationMs: 1_440_000, watched: false, updatedAt: Date.now() }],
        favorites: [{ animeId: 52991, title: 'Alpha Main', status: 'watching', updatedAt: Date.now() }],
      },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: regAlpha.json.token,
      body: {
        profileId: alphaFamId,
        progress: [{ animeId: 5114, episode: 2, positionMs: 300_000, durationMs: 1_440_000, watched: false, updatedAt: Date.now() }],
        favorites: [],
      },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: regBeta.json.token,
      body: {
        profileId: 'main',
        progress: [{ animeId: 16498, episode: 1, positionMs: 900_000, durationMs: 1_440_000, watched: true, updatedAt: Date.now() }],
        favorites: [{ animeId: 16498, title: 'Beta Main', status: 'completed', updatedAt: Date.now() }],
      },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/analytics/heartbeat', {
      method: 'POST',
      token: regAlpha.json.token,
      body: { installId: '11111111-aaaa-bbbb-cccc-111111111111', platform: 'web', version: 'web', event: 'start' },
    })).status, 200);

    // 1. Удаляем PreDeleted (eventSeq = K = 1), делаем Снимок A и сохраняем старую копию журнала [1..K]
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/auth/delete-account', {
      method: 'POST',
      token: regPre.json.token,
      body: { confirm: 'DELETE', password: SYNTH_PASS },
    })).status, 200);

    const journalLivePath = path.join(liveDir, 'account-deletions.jsonl');
    const journalAtA = readAndVerifyDeletionJournal(journalLivePath);
    assert.equal(journalAtA.tipSeq, 1);
    assert.equal(journalAtA.entries[0].prevHash, GENESIS_PREV_HASH);

    const snapshotA = await createBackup({ dataDir: liveDir, backupDir, keyFile });
    assert.ok(snapshotA);
    const oldJournalCopy = path.join(root, 'journal-1-to-K.jsonl');
    fs.copyFileSync(journalLivePath, oldJournalCopy);

    // Проверяем, что createBackup также зашифровал anipulse-deletions-*.jsonl.gz.enc
    const delArchivesA = fs.readdirSync(backupDir).filter((f) => f.startsWith('anipulse-deletions-') && f.endsWith('.jsonl.gz.enc'));
    assert.equal(delArchivesA.length, 1);

    // 2. После Снимка A штатно удаляем SynthAlpha (eventSeq = K+1 = 2, фиксируем внешний tip-якорь)
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/auth/delete-account', {
      method: 'POST',
      token: regAlpha.json.token,
      body: { confirm: 'DELETE', password: SYNTH_PASS },
    })).status, 200);

    const journalFull = readAndVerifyDeletionJournal(journalLivePath);
    assert.equal(journalFull.tipSeq, 2);
    assert.equal(journalFull.entries[1].eventSeq, 2);
    assert.equal(journalFull.entries[1].prevHash, journalFull.entries[0].entryHash);
    assert.equal(journalFull.entries[1].userId, 2);
    const externalTipKPlus1 = journalFull.tip;

    // Создаём шифрованную копию полного журнала (eventSeq=2) и проверяем, что откат журнала на eventSeq=1 ловится в createBackup()!
    await createBackup({ dataDir: liveDir, backupDir, keyFile });
    const fullDelArchive = fs.readdirSync(backupDir)
      .find((f) => f.startsWith('anipulse-deletions-') && f.endsWith('.jsonl.gz.enc') && !delArchivesA.includes(f));
    assert.ok(fullDelArchive);
    await assert.rejects(
      createBackup({ dataDir: liveDir, backupDir, keyFile, deletionJournalFile: oldJournalCopy }),
      /Deletion journal regression detected/,
    );

    await gwLive.stop();
    gwLive = null;

    // 3a. Боевой --restore БЕЗ якоря полноты останавливается fail-closed ДО создания outDir
    const noAnchorOut = path.join(root, 'restore-no-anchor');
    assert.throws(
      () => restoreBackup(snapshotA, { keyFile, outDir: noAnchorOut, deletionJournalFile: oldJournalCopy }),
      /completeness anchor/i,
    );
    assert.equal(fs.existsSync(noAnchorOut), false, 'outDir must not be created when completeness anchor is missing');

    // 3b. Усечённый хвост: старая пара (Snapshot A, journal [1..K]) при внешнем tip=(K+1):hash останавливается ДО создания outDir
    const truncOut = path.join(root, 'restore-truncated');
    assert.throws(
      () => restoreBackup(snapshotA, {
        keyFile,
        outDir: truncOut,
        deletionJournalFile: oldJournalCopy,
        expectedDeletionTip: externalTipKPlus1,
      }),
      /completeness mismatch/i,
    );
    assert.equal(fs.existsSync(truncOut), false, 'outDir must not be created on truncated journal tail');

    // 3c. Подмена/пропуск записи при ТОМ ЖЕ числе строк K+1 (нарушение eventSeq / prevHash / entryHash)
    const tamperedSameCountPath = path.join(root, 'journal-tampered-same-count.jsonl');
    const e1 = { ...journalFull.entries[0] };
    const e2Tampered = { ...journalFull.entries[1], userId: 1 }; // валидный seqFloor >= userId, но не пересчитанный entryHash -> ловится
    fs.writeFileSync(tamperedSameCountPath, `${JSON.stringify(e1)}\n${JSON.stringify(e2Tampered)}\n`);
    const badHashOut = path.join(root, 'restore-bad-hash');
    assert.throws(
      () => restoreBackup(snapshotA, {
        keyFile,
        outDir: badHashOut,
        deletionJournalFile: tamperedSameCountPath,
        expectedDeletionTip: externalTipKPlus1,
      }),
      /entryHash mismatch/,
    );
    assert.equal(fs.existsSync(badHashOut), false);

    // Подмена при том же числе строк с пересчётом entryHash, но с битой цепочкой prevHash
    const e2BrokenPrev = {
      v: 1,
      eventSeq: 2,
      prevHash: GENESIS_PREV_HASH, // сломанная ссылка на предыдущую строку!
      userId: 2,
      deletedAt: journalFull.entries[1].deletedAt,
      seqFloor: journalFull.entries[1].seqFloor,
      source: 'self_delete',
    };
    e2BrokenPrev.entryHash = computeDeletionEntryHash(e2BrokenPrev);
    fs.writeFileSync(tamperedSameCountPath, `${JSON.stringify(e1)}\n${JSON.stringify(e2BrokenPrev)}\n`);
    assert.throws(
      () => restoreBackup(snapshotA, {
        keyFile,
        outDir: badHashOut,
        deletionJournalFile: tamperedSameCountPath,
        confirmDeletionsCompleteAsOf: new Date().toISOString(),
      }),
      /prevHash chain broken/,
    );
    assert.equal(fs.existsSync(badHashOut), false);

    // Пропуск записи с тем же числом строк (eventSeq: 1, 3 вместо 1, 2)
    const e3Skipped = {
      v: 1,
      eventSeq: 3,
      prevHash: e1.entryHash,
      userId: 2,
      deletedAt: journalFull.entries[1].deletedAt,
      seqFloor: journalFull.entries[1].seqFloor,
      source: 'self_delete',
    };
    e3Skipped.entryHash = computeDeletionEntryHash(e3Skipped);
    fs.writeFileSync(tamperedSameCountPath, `${JSON.stringify(e1)}\n${JSON.stringify(e3Skipped)}\n`);
    assert.throws(
      () => restoreBackup(snapshotA, {
        keyFile,
        outDir: badHashOut,
        deletionJournalFile: tamperedSameCountPath,
        confirmDeletionsCompleteAsOf: new Date().toISOString(),
      }),
      /eventSeq mismatch/,
    );
    assert.equal(fs.existsSync(badHashOut), false);

    // Полностью перехешированная поддельная цепочка того же размера K+1 ловится внешним tip!
    const e2Forged = {
      v: 1,
      eventSeq: 2,
      prevHash: e1.entryHash,
      userId: 99,
      deletedAt: journalFull.entries[1].deletedAt,
      seqFloor: 99,
      source: 'self_delete',
    };
    e2Forged.entryHash = computeDeletionEntryHash(e2Forged);
    fs.writeFileSync(tamperedSameCountPath, `${JSON.stringify(e1)}\n${JSON.stringify(e2Forged)}\n`);
    assert.throws(
      () => restoreBackup(snapshotA, {
        keyFile,
        outDir: badHashOut,
        deletionJournalFile: tamperedSameCountPath,
        expectedDeletionTip: externalTipKPlus1,
      }),
      /completeness mismatch/,
    );
    assert.equal(fs.existsSync(badHashOut), false);

    // 4. --inspect в os.tmpdir() допустим без replay
    const inspectDir = path.join(root, 'inspect-a');
    const inspected = inspectBackup(snapshotA, { keyFile, outDir: inspectDir });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.mode, 'inspect');
    assert.equal(JSON.parse(fs.readFileSync(path.join(inspectDir, 'users.json'), 'utf8')).users.some((u) => u.id === 2), true);

    // 5. Полный зашифрованный журнал anipulse-deletions-*.jsonl.gz.enc + верный внешний tip -> replay стирает SynthAlpha!
    const restoreDir = path.join(root, 'restore-full');
    const restored = restoreBackup(snapshotA, {
      keyFile,
      outDir: restoreDir,
      deletionJournalFile: path.join(backupDir, fullDelArchive),
      expectedDeletionTip: externalTipKPlus1,
      confirmSeq: 3,
    });
    assert.equal(restored.ok, true);
    assert.deepEqual(restored.replayedUserIds, [1, 2]);
    assert.equal(restored.registrationPaused, false);

    // Проверяем дисковые хранилища после offline replay
    const syncAfter = JSON.parse(fs.readFileSync(path.join(restoreDir, 'sync.json'), 'utf8'));
    assert.equal(syncAfter.users['2'], undefined, 'main slot of SynthAlpha must be erased');
    assert.equal(syncAfter.users[`2::${alphaFamId}`], undefined, 'family slot of SynthAlpha must be erased');
    assert.ok(syncAfter.users['3'], 'SynthBeta sync slot must stay intact');

    const analyticsAfter = JSON.parse(fs.readFileSync(path.join(restoreDir, 'analytics.json'), 'utf8'));
    assert.equal(analyticsAfter.installs['11111111-aaaa-bbbb-cccc-111111111111'].userId, null);

    const donationsAfter = JSON.parse(fs.readFileSync(path.join(restoreDir, 'donations.json'), 'utf8'));
    assert.equal(donationsAfter.operations.kp1_op_alpha_199.userId, null);
    assert.equal(donationsAfter.operations.kp1_op_alpha_199.grantedUserId, null);
    assert.equal(donationsAfter.operations.kp1_op_alpha_199.unlinkedAccount, true);
    assert.match(donationsAfter.operations.kp1_op_alpha_199.unlinkedGroup, /^del_[0-9a-f]{16}$/);

    // Поднимаем шлюз на восстановленном каталоге: SynthAlpha -> 401, SynthBeta -> 200 и его прогресс цел
    gwRestored = await startGateway(restoreDir);
    const alphaLogin = await apiJson(gwRestored.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'SynthAlpha', password: SYNTH_PASS },
    });
    assert.equal(alphaLogin.status, 401);

    const betaLogin = await apiJson(gwRestored.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'SynthBeta', password: SYNTH_PASS },
    });
    assert.equal(betaLogin.status, 200);
    const betaSync = await apiJson(gwRestored.baseUrl, '/alapi/sync', { token: betaLogin.json.token });
    assert.equal(betaSync.status, 200);
    assert.equal(betaSync.json.progress.some((p) => p.animeId === 16498 && p.watched === true), true);

    if (!existedBefore) {
      assert.equal(fs.existsSync(forbiddenWinVarLib), false, 'Windows test must NEVER create E:\\var\\lib\\anipulse');
    }
  } finally {
    if (gwLive) await gwLive.stop();
    if (gwRestored) await gwRestored.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// =============================================================================
// КП-2 (Q2-B4a): Неизвестная верхняя граница db.seq (50 -> 51),
// пауза регистраций по умолчанию (register + Web/Android OAuth),
// рабочий вход существующих аккаунтов (login + OAuth <= 50),
// атомарный backup.js --confirm-seq 51 -> новый ID === 52 / 53
// =============================================================================
test('КП-2 (Q2-B4a): DR restore pauses new registrations by default while keeping existing login and OAuth working, and --confirm-seq 51 advances next ID strictly > 51', async () => {
  const root = mkTmp('anipulse-kp2-seq-');
  const srcDir = path.join(root, 'src');
  const backupDir = path.join(root, 'backups');
  const restoreDir = path.join(root, 'restored');
  const keyFile = path.join(root, 'kp2.key');
  fs.mkdirSync(srcDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });

  const salt = 'kp2-salt';
  const passHash = `${salt}:${crypto.scryptSync(SYNTH_PASS, salt, 32).toString('hex')}`;
  // Снимок и журнал заканчиваются номером 50 (есть обычный юзер 49 и OAuth-юзер 50)
  fs.writeFileSync(path.join(srcDir, 'users.json'), JSON.stringify({
    seq: 50,
    users: [
      { id: 49, nick: 'ExistingEmail49', email: 'u49@anipulse-fixture.org', pass: passHash, linked: {}, emailVerified: true, tv: 0 },
      { id: 50, nick: 'ExistingOAuth50', email: 'yandex_ext50@social.anipulse', pass: passHash, linked: { yandex: 'ext50' }, emailVerified: true, tv: 0 },
    ],
  }));
  const journalPath = path.join(srcDir, 'account-deletions.jsonl');
  const jEntry = appendDeletionJournalEntry(journalPath, { userId: 48, deletedAt: Date.now() - 10_000, seqFloor: 50, source: 'self_delete' });

  const snap50 = await createBackup({ dataDir: srcDir, backupDir, keyFile });
  // (В проде после снимка зарегистрировался пользователь 51 без доната и без удаления, затем БД потеряна)

  // Аварийное восстановление из старого снимка (50) БЕЗ --confirm-seq -> ставится registration-paused.flag
  const restored = restoreBackup(snap50, {
    keyFile,
    outDir: restoreDir,
    deletionJournalFile: journalPath,
    expectedDeletionTip: jEntry.tip,
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.seqFloor, 50);
  assert.equal(restored.registrationPaused, true);
  assert.equal(fs.existsSync(path.join(restoreDir, 'registration-paused.flag')), true);
  const flagObj = JSON.parse(fs.readFileSync(path.join(restoreDir, 'registration-paused.flag'), 'utf8'));
  assert.equal(flagObj.reason, 'dr_restore_unconfirmed_seq');
  assert.equal(flagObj.seqFloor, 50);

  let gw = null;
  try {
    gw = await startGateway(restoreDir);

    // 1. Новая парольная регистрация -> 503 REGISTRATION_PAUSED
    const regBlocked = await apiJson(gw.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'NewBlockedUser', email: 'newblocked@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(regBlocked.status, 503);
    assert.equal(regBlocked.json.error, 'REGISTRATION_PAUSED');

    // 2. Существующий пользователь (<= 50) входит по паролю штатно (200)
    const loginExisting = await apiJson(gw.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'ExistingEmail49', password: SYNTH_PASS },
    });
    assert.equal(loginExisting.status, 200);
    assert.equal(loginExisting.json.userId, 49);

    // 3. OAuth socialLogin при паузе:
    // 3a) новый Web OAuth -> 302 /auth/callback?error=registration_paused (Cache-Control: no-store)
    const newWebOauth = invokeSocialLoginInSubprocess(restoreDir, {
      provider: 'yandex',
      extId: 'brand-new-web',
      displayName: 'NewWebOAuth',
      state: 'web.consent.2026-07-22',
    });
    assert.equal(newWebOauth.status, 302);
    assert.equal(newWebOauth.headers.location, 'https://anipulsetv.ru/auth/callback?error=registration_paused');
    assert.equal(newWebOauth.headers['cache-control'], 'no-store');

    // 3b) новый Android OAuth -> 503 text/plain
    const newAndroidOauth = invokeSocialLoginInSubprocess(restoreDir, {
      provider: 'yandex',
      extId: 'brand-new-android',
      displayName: 'NewAndroidOAuth',
      state: 'consent.2026-07-22',
    });
    assert.equal(newAndroidOauth.status, 503);
    assert.match(newAndroidOauth.headers['content-type'] || '', /^text\/plain/);

    // 3c) существующий привязанный OAuth аккаунт (<= 50) входит штатно (302 ...?code=...)!
    const existingOauth = invokeSocialLoginInSubprocess(restoreDir, {
      provider: 'yandex',
      extId: 'ext50',
      displayName: 'ExistingOAuth50',
      state: 'web',
    });
    assert.equal(existingOauth.status, 302);
    assert.match(existingOauth.headers.location || '', /^https:\/\/anipulsetv\.ru\/auth\/callback\?code=/);

    // 4. Атомарная CLI-команда backup.js --confirm-seq 51 --data-dir <restoreDir>
    const cli = spawnSync(process.execPath, [BACKUP_SCRIPT_PATH, '--confirm-seq', '51', '--data-dir', restoreDir], {
      encoding: 'utf8',
    });
    assert.equal(cli.status, 0, `backup.js --confirm-seq failed: ${cli.stderr}`);
    assert.match(cli.stdout, /CONFIRM SEQ OK.*seq=51.*flagRemoved=true/);
    assert.equal(fs.existsSync(path.join(restoreDir, 'registration-paused.flag')), false);

    // 5. Первый новый аккаунт через register получает строго ID = 52 (> 51) БЕЗ рестарта шлюза!
    const reg52 = await apiJson(gw.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'PostConfirm52', email: 'u52@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(reg52.status, 200);
    assert.equal(reg52.json.userId, 52);

    // 6. Первый новый аккаунт через OAuth socialLogin получает строго ID = 53 (> 51)!
    const newOauth53 = invokeSocialLoginInSubprocess(restoreDir, {
      provider: 'vk',
      extId: 'vk-new-53',
      displayName: 'PostConfirmOAuth',
      state: 'web.consent.2026-07-22',
    });
    assert.equal(newOauth53.status, 302);
    assert.match(newOauth53.headers.location || '', /^https:\/\/anipulsetv\.ru\/auth\/callback\?code=/);
    const usersAfter = JSON.parse(fs.readFileSync(path.join(restoreDir, 'users.json'), 'utf8'));
    const createdOauthUser = usersAfter.users.find((u) => u.linked && u.linked.vk === 'vk-new-53');
    assert.ok(createdOauthUser);
    assert.equal(createdOauthUser.id, 53);
  } finally {
    if (gw) await gw.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// =============================================================================
// КП-2 (часть 2): Epoch-инвалидация сессий tv=0->1->2 (без смены и со сменой auth-secret)
// =============================================================================
test('Q2: старый снимок не возвращает отозванный вход по QR или незабранное подтверждение ТВ', async t => {
  const root = mkTmp('anipulse-dr-qr-');
  const dataDir = path.join(root, 'source');
  const outDir = path.join(root, 'restored');
  const backupDir = path.join(root, 'backups');
  const keyFile = path.join(root, 'synthetic.key');
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  let gateway;
  t.after(async () => {
    try { if (gateway) await gateway.stop(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  fs.mkdirSync(dataDir);
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'auth-secret'), crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'sync.json'), '{"users":{}}');
  fs.writeFileSync(path.join(dataDir, 'donations.json'), '{"operations":{},"history":[]}');
  gateway = await startGateway(dataDir);
  const post = (route, body, token) => apiJson(gateway.baseUrl, '/alapi/auth/' + route, {
    method: 'POST', body, token,
  });
  const me = token => apiJson(gateway.baseUrl, '/alapi/auth/me', { token });
  const approve = async phone => {
    const issued = await post('tv-code', {});
    assert.equal(issued.status, 200);
    const { code, pollSecret } = issued.json;
    assert.equal((await post('tv-approve', { code }, phone)).status, 200);
    return { code, pollSecret };
  };
  const signInTv = async phone => {
    const polled = await post('tv-poll', await approve(phone));
    assert.equal(polled.status, 200);
    assert.equal(polled.json.status, 'approved');
    assert.equal(polled.json.userId, 1);
    assert.equal((await me(polled.json.token)).status, 200);
    return polled.json.token;
  };
  const registered = await post('register', {
    nick: 'TvRecovery', email: 'tv-recovery@example.com', password: SYNTH_PASS,
    acceptTerms: true, privacyConsent: true,
  });
  assert.equal(registered.status, 200);
  const phone = registered.json.token;
  const snapshot = await createBackup({ dataDir, backupDir, keyFile, deletionJournalFile, requireCore: true });
  const revoked = await signInTv(phone);
  const outstanding = await approve(phone);
  assert.equal((await post('logoutall', {}, phone)).status, 200);
  assert.equal((await me(revoked)).status, 401);
  await gateway.stop();
  gateway = null;

  const journal = readAndVerifyDeletionJournal(deletionJournalFile);
  assert.equal(journal.entries.length, 0);
  const recovered = restoreBackup(snapshot, {
    outDir, keyFile, requireCore: true, deletionJournalFile, expectedDeletionTip: journal.tip,
  });
  assert.equal(recovered.withdrawalReviewRequired, true);
  assert.deepEqual(recovered.replayedUserIds, []);
  require('./_withdrawal-review.cjs')(outDir, 1);
  // Тот же тестовый ключ подписи. Проверяем именно смену версии сеансов.
  fs.copyFileSync(path.join(dataDir, 'auth-secret'), path.join(outDir, 'auth-secret'));
  gateway = await startGateway(outDir);
  assert.equal((await me(phone)).status, 401);
  assert.equal((await me(revoked)).status, 401);
  const expired = await post('tv-poll', outstanding);
  assert.equal(expired.status, 410);
  assert.equal(expired.json.status, 'expired');
  assert.ok(!expired.json.token);
  const fresh = await post('login', { login: 'TvRecovery', password: SYNTH_PASS });
  assert.equal(fresh.status, 200);
  await signInTv(fresh.json.token);
});

test('КП-2 (Q2-B4a): DR restore epoch u.tv invalidates tv=0->1->2 tokens even without rotating auth-secret, and also with rotated auth-secret', async () => {
  const root = mkTmp('anipulse-kp2-tv-');
  const liveDir = path.join(root, 'live');
  const backupDir = path.join(root, 'backups');
  const restoreSameSecretDir = path.join(root, 'restore-same-secret');
  const restoreRotatedSecretDir = path.join(root, 'restore-rotated-secret');
  const keyFile = path.join(root, 'tv.key');
  fs.mkdirSync(liveDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
  const initialAuthSecret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(liveDir, 'auth-secret'), initialAuthSecret, { mode: 0o600 });

  let gwLive = null;
  let gwSame = null;
  let gwRot = null;
  try {
    gwLive = await startGateway(liveDir);
    // 1. Пользователь с tv = 0 -> токен T0 + Снимок A при tv = 0
    const reg = await apiJson(gwLive.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'TvChainUser', email: 'tvchain@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(reg.status, 200);
    const tok0 = reg.json.token;
    const snapTv0 = await createBackup({ dataDir: liveDir, backupDir, keyFile });

    // 2. logoutall -> tv = 1 -> логин T1 -> logoutall -> tv = 2 -> логин T2
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/auth/logoutall', { method: 'POST', token: tok0 })).status, 200);
    const l1 = await apiJson(gwLive.baseUrl, '/alapi/auth/login', { method: 'POST', body: { login: 'TvChainUser', password: SYNTH_PASS } });
    assert.equal(l1.status, 200);
    const tok1 = l1.json.token;

    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/auth/logoutall', { method: 'POST', token: tok1 })).status, 200);
    const l2 = await apiJson(gwLive.baseUrl, '/alapi/auth/login', { method: 'POST', body: { login: 'TvChainUser', password: SYNTH_PASS } });
    assert.equal(l2.status, 200);
    const tok2 = l2.json.token;

    await gwLive.stop();
    gwLive = null;

    // 3. Восстановление Снимка A (где tv === 0) БЕЗ смены auth-secret:
    // наивный tv += 1 воскресил бы tok1 (tv=1)! Epoch u.tv отклоняет ВСЕ T0, T1, T2!
    const deletionJournalFile = path.join(liveDir, 'account-deletions.jsonl');
    const expectedDeletionTip = require('../account-deletion').readAndVerifyDeletionJournal(deletionJournalFile).tip;
    const rSame = restoreBackup(snapTv0, { keyFile, outDir: restoreSameSecretDir, deletionJournalFile, expectedDeletionTip, confirmSeq: 1 });
    assert.equal(rSame.sessionsInvalidated, true);
    fs.writeFileSync(path.join(restoreSameSecretDir, 'auth-secret'), initialAuthSecret, { mode: 0o600 });
    const restoredUsers = JSON.parse(fs.readFileSync(path.join(restoreSameSecretDir, 'users.json'), 'utf8'));
    assert.ok(restoredUsers.users[0].tv >= Math.floor(Date.now() / 1000) - 5, 'epoch u.tv must jump above legacy counters 0/1/2');

    gwSame = await startGateway(restoreSameSecretDir);
    assert.equal((await apiJson(gwSame.baseUrl, '/alapi/auth/me', { token: tok0 })).status, 401);
    assert.equal((await apiJson(gwSame.baseUrl, '/alapi/auth/me', { token: tok1 })).status, 401, 'T1 must NOT be resurrected after rollback to tv=0');
    assert.equal((await apiJson(gwSame.baseUrl, '/alapi/auth/me', { token: tok2 })).status, 401);
    // Повторный логин работает штатно
    const freshLoginSame = await apiJson(gwSame.baseUrl, '/alapi/auth/login', { method: 'POST', body: { login: 'TvChainUser', password: SYNTH_PASS } });
    assert.equal(freshLoginSame.status, 200);
    assert.equal((await apiJson(gwSame.baseUrl, '/alapi/auth/me', { token: freshLoginSame.json.token })).status, 200);

    // 4. Восстановление Снимка A СО сменой auth-secret
    restoreBackup(snapTv0, { keyFile, outDir: restoreRotatedSecretDir, deletionJournalFile, expectedDeletionTip, confirmSeq: 1 });
    fs.writeFileSync(path.join(restoreRotatedSecretDir, 'auth-secret'), 'tv-rotated-secret-'.padEnd(64, 'b'), { mode: 0o600 });
    gwRot = await startGateway(restoreRotatedSecretDir);
    assert.equal((await apiJson(gwRot.baseUrl, '/alapi/auth/me', { token: tok0 })).status, 401);
    assert.equal((await apiJson(gwRot.baseUrl, '/alapi/auth/me', { token: tok1 })).status, 401);
    assert.equal((await apiJson(gwRot.baseUrl, '/alapi/auth/me', { token: tok2 })).status, 401);
    const freshLoginRot = await apiJson(gwRot.baseUrl, '/alapi/auth/login', { method: 'POST', body: { login: 'TvChainUser', password: SYNTH_PASS } });
    assert.equal(freshLoginRot.status, 200);
  } finally {
    if (gwLive) await gwLive.stop();
    if (gwSame) await gwSame.stop();
    if (gwRot) await gwRot.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// =============================================================================
// Live-удаление под SYNC_FLUSH_DELAY_MS=60000 и параллельным POST /alapi/sync
// =============================================================================
test('Q2-B3 live race: delete-account under SYNC_FLUSH_DELAY_MS=60000 with parallel POST /alapi/sync never resurrects sync or analytics on disk', async () => {
  const root = mkTmp('anipulse-live-race-');
  const liveDir = path.join(root, 'live');
  fs.mkdirSync(liveDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(liveDir, 'auth-secret'), 'race-secret-'.padEnd(64, 'r'), { mode: 0o600 });

  let gw = null;
  let gw2 = null;
  try {
    gw = await startGateway(liveDir, {
      ANIPULSE_SYNC_WRITE_DELAY_MS: '60000',
      ANIPULSE_ANALYTICS_WRITE_DELAY_MS: '60000',
    });

    const reg = await apiJson(gw.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: { nick: 'RaceDeleteUser', email: 'racedel@anipulse-fixture.org', password: SYNTH_PASS, acceptTerms: true, privacyConsent: true },
    });
    assert.equal(reg.status, 200);
    const { token, userId } = reg.json;

    // Пишем прогресс и аналитику в RAM-буфер (delay=60s -> на диске файлов ещё нет!)
    assert.equal((await apiJson(gw.baseUrl, '/alapi/sync', {
      method: 'POST',
      token,
      body: {
        progress: [{ animeId: 52991, episode: 1, positionMs: 500_000, durationMs: 1_440_000, watched: false, updatedAt: Date.now() }],
        favorites: [{ animeId: 52991, title: 'Race Anime', status: 'watching', updatedAt: Date.now() }],
      },
    })).status, 200);
    assert.equal((await apiJson(gw.baseUrl, '/alapi/analytics/heartbeat', {
      method: 'POST',
      token,
      body: { installId: '22222222-aaaa-bbbb-cccc-222222222222', platform: 'web', version: 'web', event: 'start' },
    })).status, 200);

    // Запускаем delete-account параллельно с 5 конкурирующими POST /alapi/sync
    const syncPayload = {
      progress: [{ animeId: 52991, episode: 2, positionMs: 700_000, durationMs: 1_440_000, watched: false, updatedAt: Date.now() + 1000 }],
      favorites: [],
    };
    const [delRes, ...syncResults] = await Promise.all([
      apiJson(gw.baseUrl, '/alapi/auth/delete-account', {
        method: 'POST',
        token,
        body: { confirm: 'DELETE', password: SYNTH_PASS },
      }),
      ...Array.from({ length: 5 }, () => apiJson(gw.baseUrl, '/alapi/sync', { method: 'POST', token, body: syncPayload })),
    ]);

    assert.equal(delRes.status, 200);
    // Все параллельные sync, попавшие в момент удаления или после, обязаны получить 409 или 401 (а попавшие до — стёрты при deleteAccountData)
    for (const sr of syncResults) {
      assert.ok([200, 401, 409].includes(sr.status), `unexpected sync status during race: ${sr.status}`);
    }

    // Проверяем, что прямо сейчас на диске (до shutdown!) и sync.json, и analytics.json очищены
    const syncOnDisk = JSON.parse(fs.readFileSync(path.join(liveDir, 'sync.json'), 'utf8'));
    assert.equal(syncOnDisk.users[String(userId)], undefined, 'deleted user sync slot must not remain on disk');

    const analyticsOnDisk = JSON.parse(fs.readFileSync(path.join(liveDir, 'analytics.json'), 'utf8'));
    assert.equal(analyticsOnDisk.installs['22222222-aaaa-bbbb-cccc-222222222222'].userId, null);

    // Останавливаем шлюз (срабатывает flushAllGatewayStores) и убеждаемся, что RAM-кэш не перезаписал диск старым слотом!
    await gw.stop();
    gw = null;

    const syncAfterShutdown = JSON.parse(fs.readFileSync(path.join(liveDir, 'sync.json'), 'utf8'));
    assert.equal(syncAfterShutdown.users[String(userId)], undefined, 'shutdown flush must not resurrect deleted sync slot');

    // Журнал удалений валиден и содержит запись
    const journal = readAndVerifyDeletionJournal(path.join(liveDir, 'account-deletions.jsonl'));
    assert.equal(journal.tipSeq, 1);
    assert.equal(journal.entries[0].userId, userId);

    // Перезапускаем шлюз -> токен 401
    gw2 = await startGateway(liveDir);
    assert.equal((await apiJson(gw2.baseUrl, '/alapi/auth/me', { token })).status, 401);
  } finally {
    if (gw) await gw.stop();
    if (gw2) await gw2.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// =============================================================================
// КП-5 ч.1 (Q2-B6): Отдельный поток аватаров с replay удалений,
// сохранение старых чатов (410 API, условная запись при existsSync),
// Журналы администратора при восстановлении ограничены 30 сутками.
// =============================================================================
test('КП-5 ч.1 (Q2-B6): avatars stream respects deletion journal replay, chats stay preserved and old admin audit entries expire', async () => {
  const root = mkTmp('anipulse-kp5-');
  const liveDir = path.join(root, 'live');
  const backupDir = path.join(root, 'backups');
  const restoreDir = path.join(root, 'restored');
  const noChatDir = path.join(root, 'no-chats');
  const keyFile = path.join(root, 'kp5.key');
  fs.mkdirSync(path.join(liveDir, 'avatars'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(noChatDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });

  // Создаём аватары/баннеры для SynthAlpha (1) и SynthBeta (2), старые чаты и 2-летние записи admin-audit.jsonl(.1)
  fs.writeFileSync(path.join(liveDir, 'users.json'), JSON.stringify({
    seq: 2,
    users: [
      { id: 1, nick: 'SynthAlpha', email: 'a@anipulse-fixture.org', pass: 'x', emailVerified: true },
      { id: 2, nick: 'SynthBeta', email: 'b@anipulse-fixture.org', pass: 'x', emailVerified: true },
    ],
  }));
  fs.writeFileSync(path.join(liveDir, 'avatars', '1.img'), Buffer.from('alpha-avatar-bin'));
  fs.writeFileSync(path.join(liveDir, 'avatars', 'banner_1.img'), Buffer.from('alpha-banner-bin'));
  fs.writeFileSync(path.join(liveDir, 'avatars', '2.img'), Buffer.from('beta-avatar-bin'));
  fs.writeFileSync(path.join(liveDir, 'avatars', 'banner_2.img'), Buffer.from('beta-banner-bin'));
  fs.writeFileSync(path.join(liveDir, 'chat.json'), JSON.stringify({ seq: 1, messages: [{ id: 1, userId: 2, nick: 'SynthBeta', text: 'archive msg' }] }));
  fs.writeFileSync(path.join(liveDir, 'dms.json'), JSON.stringify({ seq: 0, threads: {}, lastRead: {} }));
  fs.writeFileSync(path.join(liveDir, 'friends.json'), JSON.stringify({}));
  const twoYearsAgo = Date.now() - 730 * 24 * 3600 * 1000;
  fs.writeFileSync(path.join(liveDir, 'admin-audit.jsonl'), `${JSON.stringify({ ts: twoYearsAgo, actorId: 1, action: 'old_current' })}\n`);
  fs.writeFileSync(path.join(liveDir, 'admin-audit.jsonl.1'), `${JSON.stringify({ ts: twoYearsAgo - 86400_000, actorId: 1, action: 'old_rotated' })}\n`);

  // 1. Делаем основной JSON-бэкап и отдельный бэкап аватаров
  const mainArchive = await createBackup({ dataDir: liveDir, backupDir, keyFile });
  const avArchive = await backupAvatars({ dataDir: liveDir, backupDir, keyFile });
  const verifiedMain = verifyBackup(mainArchive, { keyFile });
  assert.equal(verifiedMain.files.some((f) => f.includes('avatar') || f.endsWith('.img')), false, 'avatars must NOT enter main JSON bundle');
  assert.equal(verifiedMain.files.includes('admin-audit.jsonl.1'), true);
  assert.equal(verifiedMain.files.includes('chat.json'), true);

  // 2. Удаляем SynthAlpha (пишем запись в журнал удалений)
  const journalPath = path.join(liveDir, 'account-deletions.jsonl');
  const jTip = appendDeletionJournalEntry(journalPath, { userId: 1, deletedAt: Date.now(), seqFloor: 2, source: 'self_delete' });

  // 2b. Fail-closed проверки restoreAvatars с --deletion-journal ДО создания каталога:
  // без якоря полноты, с усечённым хвостом (несовпадение tip) и с невалидным --confirm-deletions-complete-as-of
  const avFailNoAnchor = path.join(root, 'avatars-fail-no-anchor');
  assert.throws(
    () => restoreAvatars(avArchive, { outDir: avFailNoAnchor, keyFile, deletionJournalFile: journalPath }),
    /completeness anchor/i,
  );
  assert.equal(fs.existsSync(avFailNoAnchor), false, 'restoreAvatars must not create outDir without completeness anchor');

  const avFailTruncTip = path.join(root, 'avatars-fail-trunc-tip');
  const fakeLaterTip = `2:${'a'.repeat(64)}`;
  assert.throws(
    () => restoreAvatars(avArchive, {
      outDir: avFailTruncTip,
      keyFile,
      deletionJournalFile: journalPath,
      expectedDeletionTip: fakeLaterTip,
    }),
    /completeness mismatch/i,
  );
  assert.equal(fs.existsSync(avFailTruncTip), false, 'restoreAvatars must not create outDir on truncated journal tip mismatch');

  const avFailBadAsOf = path.join(root, 'avatars-fail-bad-asof');
  assert.throws(
    () => restoreAvatars(avArchive, {
      outDir: avFailBadAsOf,
      keyFile,
      deletionJournalFile: journalPath,
      confirmDeletionsCompleteAsOf: 'not-a-timestamp',
    }),
    /Invalid --confirm-deletions-complete-as-of/i,
  );
  assert.equal(fs.existsSync(avFailBadAsOf), false);

  const avOkAsOfDir = path.join(root, 'avatars-ok-asof');
  const avOkAsOf = restoreAvatars(avArchive, {
    outDir: avOkAsOfDir,
    keyFile,
    deletionJournalFile: journalPath,
    confirmDeletionsCompleteAsOf: new Date().toISOString(),
  });
  assert.equal(avOkAsOf.ok, true);
  assert.deepEqual(avOkAsOf.restoredFiles.slice().sort(), ['2.img', 'banner_2.img']);
  assert.equal(fs.existsSync(path.join(avOkAsOfDir, 'avatars', '1.img')), false);

  // 3. Восстанавливаем основной бэкап + архив аватаров (предварительно подкладываем устаревший 1.img в restoreDir/avatars)
  restoreBackup(mainArchive, {
    keyFile,
    outDir: restoreDir,
    deletionJournalFile: journalPath,
    expectedDeletionTip: jTip.tip,
    confirmSeq: 2,
  });
  fs.mkdirSync(path.join(restoreDir, 'avatars'), { recursive: true });
  fs.writeFileSync(path.join(restoreDir, 'avatars', '1.img'), Buffer.from('stale-alpha-avatar'));

  const avRes = restoreAvatars(avArchive, {
    outDir: restoreDir,
    keyFile,
    deletionJournalFile: journalPath,
    expectedDeletionTip: jTip.tip,
  });
  assert.equal(avRes.ok, true);
  assert.deepEqual(avRes.restoredFiles.slice().sort(), ['2.img', 'banner_2.img']);
  assert.deepEqual(avRes.skippedDeleted.slice().sort(), ['1.img', 'banner_1.img']);
  assert.equal(fs.existsSync(path.join(restoreDir, 'avatars', '1.img')), false, 'deleted user avatar must be absent and stale file removed');
  assert.equal(fs.existsSync(path.join(restoreDir, 'avatars', 'banner_1.img')), false);
  assert.equal(fs.readFileSync(path.join(restoreDir, 'avatars', '2.img'), 'utf8'), 'beta-avatar-bin');
  assert.equal(fs.readFileSync(path.join(restoreDir, 'avatars', 'banner_2.img'), 'utf8'), 'beta-banner-bin');

  // 4. Старые данные не возвращаются ни из текущего файла, ни из предыдущей части.
  assert.equal(fs.readFileSync(path.join(restoreDir, 'admin-audit.jsonl'), 'utf8'), '');
  assert.equal(fs.readFileSync(path.join(restoreDir, 'admin-audit.jsonl.1'), 'utf8'), '');

  // 5. Старые чаты сохранены в восстановленном каталоге, а API отдаёт 410
  assert.equal(fs.existsSync(path.join(restoreDir, 'chat.json')), true);
  assert.equal(fs.existsSync(path.join(restoreDir, 'dms.json')), true);
  assert.equal(fs.existsSync(path.join(restoreDir, 'friends.json')), true);

  let gw = null;
  try {
    gw = await startGateway(restoreDir);
    assert.equal((await apiJson(gw.baseUrl, '/alapi/chat')).status, 410);
    assert.equal((await apiJson(gw.baseUrl, '/alapi/dm')).status, 410);
    assert.equal((await apiJson(gw.baseUrl, '/alapi/friends')).status, 410);
  } finally {
    if (gw) await gw.stop();
  }

  // 6. Если chat/dms/friends отсутствуют на диске, applyAccountDeletionToDir НЕ создаёт пустые файлы
  fs.writeFileSync(path.join(noChatDir, 'users.json'), JSON.stringify({ seq: 1, users: [{ id: 1, nick: 'Solo' }] }));
  applyAccountDeletionToDir(noChatDir, 1);
  assert.equal(fs.existsSync(path.join(noChatDir, 'chat.json')), false);
  assert.equal(fs.existsSync(path.join(noChatDir, 'dms.json')), false);
  assert.equal(fs.existsSync(path.join(noChatDir, 'friends.json')), false);

  fs.rmSync(root, { recursive: true, force: true });
});

// =============================================================================
// Q2-B1 & Q2-T1: Bash-тесты anipulse-backup-recv.sh, anipulse-backup-sync.sh
// и anipulse-bot-backup-recv.sh через Git Bash
// =============================================================================
test('Q2-B1 & Q2-T1: anipulse-backup-recv.sh, anipulse-backup-sync.sh, and anipulse-bot-backup-recv.sh validate names/SHA/size and rotate streams independently (KEEP_COUNT=14)', (t) => {
  const bashExe = findBashExecutable();
  if (!bashExe) {
    t.skip('Git Bash / /bin/bash is not available in this environment');
    return;
  }

  // Проверяем LF-окончания всех трёх bash-скриптов
  for (const scriptPath of [RECV_SCRIPT_PATH, SYNC_SCRIPT_PATH, BOT_RECV_SCRIPT_PATH]) {
    assert.equal(fs.readFileSync(scriptPath).includes(13), false, `${path.basename(scriptPath)} must have strict LF`);
  }

  const root = mkTmp('anipulse-bash-recv-');
  const moscowDest = path.join(root, 'recv-moscow');
  const botDest = path.join(root, 'recv-bots');
  const syncSrcDir = path.join(root, 'sync-src');
  const syncLogFile = path.join(root, 'sync-ssh.log');
  const mockSshPath = path.join(root, 'mock-ssh.sh');
  fs.mkdirSync(syncSrcDir, { recursive: true });

  try {
    const runRecv = (scriptPath, destEnvKey, destDir, sshCmd, payloadBuf) => {
      return spawnSync(bashExe, [toPosixPath(scriptPath)], {
        input: payloadBuf,
        env: {
          ...process.env,
          [destEnvKey]: toPosixPath(destDir),
          SSH_ORIGINAL_COMMAND: sshCmd,
        },
        encoding: 'utf8',
      });
    };

    const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

    // --- 1. anipulse-backup-recv.sh: legacy HH-MM, new HH-MM-SS, HH-MM-SS-xxxx и 3 потока ---
    const p1 = Buffer.from('encrypted-backup-payload-1');
    const okLegacy = runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `anipulse-backup-2026-12-28_03-40.json.gz.enc ${p1.length} ${sha(p1)}`, p1);
    assert.equal(okLegacy.status, 0, okLegacy.stderr);
    assert.match(okLegacy.stdout, /^OK anipulse-backup-2026-12-28_03-40\.json\.gz\.enc/);

    const p2 = Buffer.from('encrypted-deletions-payload');
    const okDel = runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `anipulse-deletions-2026-12-29_03-40-55-a1b2.jsonl.gz.enc ${p2.length} ${sha(p2)}`, p2);
    assert.equal(okDel.status, 0, okDel.stderr);

    const p3 = Buffer.from('encrypted-avatars-payload');
    const okAv = runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `anipulse-avatars-2026-12-29_03-40-59.tar.gz.enc ${p3.length} ${sha(p3)}`, p3);
    assert.equal(okAv.status, 0, okAv.stderr);

    // Отказ на неверное имя, лишние аргументы, несовпадение размера и SHA-256
    assert.notEqual(runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `../escape.json.gz.enc ${p1.length} ${sha(p1)}`, p1).status, 0);
    assert.notEqual(runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `anipulse-backup-2026-12-29_03-40-55.json.gz.enc ${p1.length} ${sha(p1)} extra`, p1).status, 0);
    assert.notEqual(runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `anipulse-backup-2026-12-29_03-40-55.json.gz.enc ${p1.length + 1} ${sha(p1)}`, p1).status, 0);
    assert.notEqual(runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
      `anipulse-backup-2026-12-29_03-40-55.json.gz.enc ${p1.length} ${'0'.repeat(64)}`, p1).status, 0);

    // Независимая ротация KEEP_COUNT=14: заливаем всего 16 backup, 15 deletions, 2 avatars
    for (let i = 1; i <= 15; i++) {
      const sec = String(i).padStart(2, '0');
      const b = Buffer.from(`bk-${i}`);
      assert.equal(runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
        `anipulse-backup-2026-12-29_04-00-${sec}.json.gz.enc ${b.length} ${sha(b)}`, b).status, 0);
    }
    for (let i = 1; i <= 14; i++) {
      const sec = String(i).padStart(2, '0');
      const d = Buffer.from(`del-${i}`);
      assert.equal(runRecv(RECV_SCRIPT_PATH, 'ANIPULSE_BACKUP_RECV_DIR', moscowDest,
        `anipulse-deletions-2026-12-29_04-00-${sec}.jsonl.gz.enc ${d.length} ${sha(d)}`, d).status, 0);
    }
    const recvFiles = fs.readdirSync(moscowDest);
    assert.equal(recvFiles.filter((f) => f.startsWith('anipulse-backup-')).length, 14);
    assert.equal(recvFiles.filter((f) => f.startsWith('anipulse-deletions-')).length, 14);
    assert.equal(recvFiles.filter((f) => f.startsWith('anipulse-avatars-')).length, 1);

    // --- 2. anipulse-backup-sync.sh: отправляет только полный комплект из трёх свежих потоков ---
    fs.writeFileSync(mockSshPath, `#!/usr/bin/env bash\nprintf '%s\\n' "\${!#}" >> "${toPosixPath(syncLogFile)}"\ncat >/dev/null\nexit 0\n`, { mode: 0o700 });
    const dummyKey = path.join(root, 'dummy.key');
    const dummyKnown = path.join(root, 'dummy.known');
    fs.writeFileSync(dummyKey, 'k');
    fs.writeFileSync(dummyKnown, 'h');

    const syncEnv = {
      ...process.env,
      ANIPULSE_BACKUP_DIR: toPosixPath(syncSrcDir),
      ANIPULSE_BACKUP_SYNC_KEY_FILE: toPosixPath(dummyKey),
      ANIPULSE_BACKUP_SYNC_KNOWN_HOSTS: toPosixPath(dummyKnown),
      ANIPULSE_BACKUP_SYNC_SSH: toPosixPath(mockSshPath),
    };

    // Без основного архива -> EXIT 1
    assert.notEqual(spawnSync(bashExe, [toPosixPath(SYNC_SCRIPT_PATH)], { env: syncEnv, encoding: 'utf8' }).status, 0);

    // Только основной архив — отказ до начала отправки
    const stamp = require('../backup').formatDate(new Date(Date.now() - 30000));
    const mainFile = path.join(syncSrcDir, 'anipulse-backup-' + stamp + '.json.gz.enc');
    fs.writeFileSync(mainFile, Buffer.from('main-enc'));
    const syncMainOnly = spawnSync(bashExe, [toPosixPath(SYNC_SCRIPT_PATH)], { env: syncEnv, encoding: 'utf8' });
    assert.notEqual(syncMainOnly.status, 0);
    assert.match(syncMainOnly.stderr, /missing or invalid required backup stream/);
    assert.ok(!fs.existsSync(syncLogFile) || !fs.readFileSync(syncLogFile, 'utf8').trim());

    // Добавляем deletions и avatars -> отправляются все 3 потока!
    fs.writeFileSync(syncLogFile, '');
    fs.writeFileSync(path.join(syncSrcDir, 'anipulse-deletions-' + stamp + '.jsonl.gz.enc'), Buffer.from('del-enc'));
    fs.writeFileSync(path.join(syncSrcDir, 'anipulse-avatars-' + stamp + '-abcd.tar.gz.enc'), Buffer.from('av-enc'));
    const syncAll3 = spawnSync(bashExe, [toPosixPath(SYNC_SCRIPT_PATH)], { env: syncEnv, encoding: 'utf8' });
    assert.equal(syncAll3.status, 0, syncAll3.stderr);
    const log3 = fs.readFileSync(syncLogFile, 'utf8').trim().split('\n');
    assert.equal(log3.length, 3);
    assert.match(log3[0], /^anipulse-deletions-/);
    assert.match(log3[1], /^anipulse-avatars-/);
    assert.match(log3[2], /^anipulse-backup-/);

    // Основной архив старше 6 часов -> EXIT 1
    const sevenHoursAgo = new Date(Date.now() - 7 * 3600 * 1000);
    fs.utimesSync(mainFile, sevenHoursAgo, sevenHoursAgo);
    const syncStale = spawnSync(bashExe, [toPosixPath(SYNC_SCRIPT_PATH)], { env: syncEnv, encoding: 'utf8' });
    assert.notEqual(syncStale.status, 0);
    assert.match(syncStale.stderr, /outside freshness window/);

    // --- 3. anipulse-bot-backup-recv.sh (Q2-T1): 2 потока ботов + раздельная ротация 14 ---
    const b1 = Buffer.from('encrypted-bots-tar');
    assert.equal(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
      `anipulse-bots-2026-12-29_04-15-00.tar.gz.enc ${b1.length} ${sha(b1)}`, b1).status, 0);

    const u1 = Buffer.from('encrypted-bot-unsub-jsonl');
    assert.equal(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
      `anipulse-bot-unsub-2026-12-29_04-15-00-cafe.jsonl.gz.enc ${u1.length} ${sha(u1)}`, u1).status, 0);

    // Неверные имена / чужой префикс / неверный SHA / лишний аргумент -> отказ
    assert.notEqual(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
      `anipulse-backup-2026-12-29_04-15-00.json.gz.enc ${b1.length} ${sha(b1)}`, b1).status, 0);
    assert.notEqual(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
      `anipulse-bots-2026-12-29_04-15-00.tar.gz.enc ${b1.length} ${'0'.repeat(64)}`, b1).status, 0);
    assert.notEqual(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
      `anipulse-bots-2026-12-29_04-15-00.tar.gz.enc ${b1.length} ${sha(b1)} extra`, b1).status, 0);

    // Раздельная ротация KEEP_COUNT=14 по обоим потокам ботов
    for (let i = 1; i <= 15; i++) {
      const sec = String(i).padStart(2, '0');
      const pb = Buffer.from(`bots-${i}`);
      assert.equal(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
        `anipulse-bots-2026-12-29_04-16-${sec}.tar.gz.enc ${pb.length} ${sha(pb)}`, pb).status, 0);
      const pu = Buffer.from(`unsub-${i}`);
      assert.equal(runRecv(BOT_RECV_SCRIPT_PATH, 'ANIPULSE_BOT_BACKUP_RECV_DIR', botDest,
        `anipulse-bot-unsub-2026-12-29_04-16-${sec}.jsonl.gz.enc ${pu.length} ${sha(pu)}`, pu).status, 0);
    }
    const botFiles = fs.readdirSync(botDest);
    assert.equal(botFiles.filter((f) => f.startsWith('anipulse-bots-')).length, 14);
    assert.equal(botFiles.filter((f) => f.startsWith('anipulse-bot-unsub-')).length, 14);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
