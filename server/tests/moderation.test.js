const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { anonymizeUserInReportsDb } = require('../account-deletion');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..');
const gatewayPath = path.join(projectRoot, 'server', 'gateway.js');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-moderation-'));
const password = 'AuditPass-2026'; // gitleaks:allow — фикстура теста, не настоящий пароль
let gateway;
let baseUrl;
let adminToken;

function passwordHash(value) {
  const salt = 'moderation-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

function writeJson(name, value) {
  fs.writeFileSync(path.join(dataDir, name), JSON.stringify(value));
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function api(route, { method = 'GET', body, token = adminToken } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, json, text };
}

before(async () => {
  writeJson('users.json', {
    seq: 4,
    users: [
      {
        id: 1,
        nick: 'Moderator',
        email: 'moderator@example.test',
        pass: passwordHash(password),
        linked: {},
        admin: true,
        emailVerified: true,
      },
      {
        id: 2,
        nick: 'Offender',
        email: 'offender@example.test',
        pass: passwordHash(password),
        linked: {},
        emailVerified: true,
        bio: 'unsafe profile',
        favoriteGenre: 'unsafe genre',
        customAvatar: true,
        avatar: -1,
      },
      {
        id: 3,
        nick: 'TargetUser',
        email: 'target@example.test',
        pass: passwordHash(password),
        linked: {},
        emailVerified: true,
      },
      {
        id: 4,
        nick: 'GoneUser',
        bio: 'Биография нового владельца',
        favoriteGenre: 'Приключения',
        customAvatar: true,
        avatar: -1,
        email: 'replacement@example.test',
        pass: passwordHash(password),
        linked: {},
        emailVerified: true,
      },
    ],
  });
  fs.writeFileSync(path.join(dataDir, 'auth-secret'), 'a'.repeat(64));
  writeJson('chat.json', {
    seq: 15,
    messages: [
      { id: 11, userId: 2, nick: 'Offender', text: 'chat evidence', at: 100 },
      { id: 14, userId: 3, nick: 'TargetUser', text: 'target evidence', at: 103 },
      { id: 15, nick: 'GoneUser', text: 'До смены ника', at: 104 },
    ],
  });
  writeJson('comments.json', {
    '43': [{ id: 16, userId: null, nick: 'GoneUser', text: 'Старый комментарий', at: 105 }],
    '42': [{ id: 12, userId: 2, nick: 'Offender', text: 'comment evidence', at: 101 }],
  });
  writeJson('dms.json', {
    seq: 19,
    threads: {
      '1:3': [
        { id: 17, from: 'GoneUser', to: 'Moderator', text: 'Без ID автора', at: 106 },
        { id: 18, userId: '3', from: 'GoneUser', to: 'Moderator', text: 'До переименования', at: 107 },
        { id: 19, userId: 4, from: 'GoneUser', to: 'Moderator', text: 'Автор вне диалога', at: 108 },
      ],
      '1:2': [{ id: 13, from: 'Offender', to: 'Moderator', text: 'dm evidence', at: 102 }],
    },
    lastRead: {},
  });
  writeJson('reports.json', {
    seq: 14,
    items: [
      {
        id: 1, reporterId: 1, reporterNick: 'Moderator', type: 'chat',
        targetId: '11', targetNick: 'Offender', reason: 'chat report',
        snapshot: { id: 11, userId: 2, nick: 'Offender', text: 'chat evidence', at: 100 },
        status: 'open', createdAt: Date.now() - 6000,
      },
      {
        id: 2, reporterId: 1, reporterNick: 'Moderator', type: 'comment',
        targetId: '12', targetNick: 'Offender', animeId: '42', reason: 'comment report',
        snapshot: { id: 12, userId: 2, nick: 'Offender', text: 'comment evidence', at: 101 },
        status: 'open', createdAt: Date.now() - 5000,
      },
      {
        id: 3, reporterId: 1, reporterNick: 'Moderator', type: 'dm',
        targetId: '13', targetNick: 'TargetUser', targetUserId: 2, reason: 'dm report',
        snapshot: { id: 13, userId: 2, from: 'Offender', to: 'Moderator', text: 'dm evidence', at: 102 },
        status: 'open', createdAt: Date.now() - 4000,
      },
      {
        id: 4, reporterId: 1, reporterNick: 'Moderator', type: 'profile', targetUserId: 2,
        targetId: 'Offender', targetNick: 'TargetUser', reason: 'profile report',
        snapshot: { userId: 2, nick: 'Offender' }, status: 'open', createdAt: Date.now() - 3000,
      },
      {
        id: 5, reporterId: 1, reporterNick: 'Moderator', type: 'comment',
        targetId: '12', targetNick: 'Offender', animeId: '42', reason: 'comment removal',
        snapshot: { id: 12, userId: 2, nick: 'Offender', text: 'comment evidence', at: 101 },
        status: 'open', createdAt: Date.now() - 2000,
      },
      {
        id: 6, reporterId: 1, reporterNick: 'Moderator', type: 'profile', targetUserId: 98,
        targetId: 'GoneUser', targetNick: 'GoneUser', reason: 'deleted original account',
        snapshot: { userId: 98, nick: 'GoneUser' }, status: 'open', createdAt: Date.now() - 1000,
      },
      {
        id: 7, reporterId: 1, reporterNick: 'Moderator', type: 'chat',
        targetId: '999', targetNick: 'Expired', reason: 'expired retention record',
        snapshot: { id: 999, userId: 99, nick: 'Expired', text: 'expired evidence' },
        status: 'resolved', createdAt: Date.now() - (3 * 365 + 1) * 24 * 60 * 60 * 1000,
      },
    ],
  });

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  gateway = spawn(process.execPath, [gatewayPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: dataDir,
      ANIPULSE_PORT: String(port),
      // Проверка модерации ниже требует фактического удаления просроченной записи.
      // Сохранность файла без разрешения на очистку проверяет q2-data-retention.
      ANIPULSE_RETENTION_MODE: 'apply',
      KODIK_TOKEN: 'test-token',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('gateway start timeout')), 10_000);
    gateway.once('error', reject);
    gateway.stdout.on('data', (chunk) => {
      if (String(chunk).includes('AniPulse gateway')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    gateway.stderr.on('data', (chunk) => {
      const message = String(chunk);
      if (message.trim()) reject(new Error(message));
    });
  });

  const login = await api('/alapi/auth/login', {
    method: 'POST',
    token: null,
    body: { login: 'Moderator', password },
  });
  assert.equal(login.status, 200);
  adminToken = login.json.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, dataDir);
});

test('шлюз сохраняет стек и группирует падения по версии на момент сбоя', async () => {
  const store = require('../bug-report-store');
  const file = path.join(dataDir, 'bug-reports.jsonl');
  for (const [time, method] of [['08:10', 'chooseConfig'], ['13:04', 'chooseConfig'], ['13:05', 'other']]) {
    const text = [
      '[CRASH] AniPulse v1.2.12 (48)',
      'Время: 2026-12-27T' + time + ':01.990Z | ABI: armeabi-v7a',
      'Поток: main',
      'java.lang.IllegalArgumentException: No config chosen',
      '  at android.opengl.GLSurfaceView$BaseConfigChooser.' + method + '(GLSurfaceView.java:903)',
    ].join('\r\n');
    const res = await api('/alapi/bugreport', { method: 'POST', body: { text, appVersion: '1.2.13 (49)' } });
    assert.equal(res.status, 200);
  }
  const summary = store.summarizeBugReports(file);
  assert.deepEqual(summary.byVersion, { '1.2.12 (48)': 3 });
  assert.deepEqual(summary.topCrashes.map(g => g.count), [2, 1]);
  assert.match(store.loadBugReports(file)[0].text, /\njava\.lang\./);
});

test('admin sees the immutable evidence snapshot', async () => {
  const response = await api('/alapi/admin/reports');
  assert.equal(response.status, 200);
  assert.equal(response.json.length, 6);
  const dm = response.json.find((report) => report.type === 'dm');
  assert.deepEqual(
    { from: dm.snapshot.from, to: dm.snapshot.to, text: dm.snapshot.text },
    { from: 'Offender', to: 'Moderator', text: 'dm evidence' },
  );
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports.json'))).items;
  assert.equal(stored.some(report => report.id === 7), false);
});

test('a reporter cannot forge the target user who will be banned', async () => {
  const login = await api('/alapi/auth/login', {
    method: 'POST',
    token: null,
    body: { login: 'Offender', password },
  });
  assert.equal(login.status, 200);
  const submitted = await api('/alapi/reports', {
    method: 'POST',
    token: login.json.token,
    body: {
      type: 'chat',
      targetId: '14',
      targetNick: 'Moderator',
      reason: 'forged target test',
    },
  });
  assert.equal(submitted.status, 200);
  const reports = await api('/alapi/admin/reports');
  const created = reports.json.find((report) => report.id === submitted.json.reportId);
  assert.equal(created.targetNick, 'TargetUser');
  assert.equal(created.snapshot.nick, 'TargetUser');
});

test('remove deletes the exact chat message and closes the report', async () => {
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 1, action: 'remove', resolution: 'removed by test' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.removed, 1);
  const messages = JSON.parse(fs.readFileSync(path.join(dataDir, 'chat.json'))).messages;
  assert.equal(messages.some((message) => message.id === 11), false);
  assert.equal(messages.some((message) => message.id === 14), true);
  const report = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports.json'))).items
    .find((item) => item.id === 1);
  assert.equal(report.status, 'resolved');
  assert.equal(report.snapshot.text, 'chat evidence');
  assert.equal(report.action.name, 'remove');
});

test('reject preserves reported content', async () => {
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 2, action: 'reject', resolution: 'not confirmed' },
  });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'comments.json')))['42'].length, 1);
  const report = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports.json'))).items
    .find((item) => item.id === 2);
  assert.equal(report.status, 'rejected');
});

test('remove and ban deletes a DM and applies a 24 hour ban', async () => {
  const before = Date.now();
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 3, action: 'remove_ban_24h', resolution: 'confirmed harassment' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.removed, 1);
  assert.ok(response.json.bannedUntil >= before + 23 * 3600 * 1000);
  const dms = JSON.parse(fs.readFileSync(path.join(dataDir, 'dms.json')));
  assert.equal(dms.threads['1:2'].length, 0);
  const offender = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'))).users
    .find((user) => user.nick === 'Offender');
  assert.equal(offender.bannedUntil, response.json.bannedUntil);
  const target = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'))).users
    .find((user) => user.nick === 'TargetUser');
  assert.equal(target.bannedUntil, undefined);
});

test('profile removal clears public profile content', async () => {
  const avatarPath = path.join(dataDir, 'avatars', '2.img');
  fs.writeFileSync(avatarPath, 'reported avatar');
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 4, action: 'remove', resolution: 'unsafe profile removed' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.removed, 1);
  const offender = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'))).users
    .find((user) => user.nick === 'Offender');
  assert.equal(offender.bio, '');
  assert.equal(offender.favoriteGenre, '');
  assert.equal(offender.customAvatar, false);
  assert.equal(offender.avatar, 0);
  assert.equal(fs.existsSync(avatarPath), false);
});

test('remove deletes the exact reported comment', async () => {
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 5, action: 'remove', resolution: 'comment removed' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.removed, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'comments.json')))['42'].length, 0);
});

test('repeating the same closed action is idempotent', async () => {
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 1, action: 'remove', resolution: 'duplicate action' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.repeated, true);
});

test('a closed report rejects a different second action', async () => {
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 1, action: 'ban_24h', resolution: 'different action' },
  });
  assert.equal(response.status, 409);
});

test('a reused nick is never treated as the deleted reported account', async () => {
  const response = await api('/alapi/admin/reports/action', {
    method: 'POST',
    body: { id: 6, action: 'ban_24h', resolution: 'must not ban replacement account' },
  });
  assert.equal(response.status, 400);
  const replacement = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'))).users
    .find((user) => user.id === 4);
  assert.equal(replacement.nick, 'GoneUser');
  assert.equal(replacement.bannedUntil, undefined);
});

async function submitReport(type, targetId, animeId) {
  const response = await api('/alapi/reports', {
    method: 'POST',
    body: { type, targetId, animeId, targetUserId: 4, reason: 'Проверка автора' },
  });
  assert.equal(response.status, 200);
  const reports = await api('/alapi/admin/reports');
  return reports.json.find(r => r.id === response.json.reportId);
}

function decideReport(id, action) {
  return api('/alapi/admin/reports/action', { method: 'POST', body: { id, action } });
}

function replacementProfile() {
  const { users } = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json')));
  const { nick, bio, favoriteGenre, avatar, avatarRev, customAvatar, bannedUntil } = users.find(u => u.id === 4);
  return { nick, bio, favoriteGenre, avatar, avatarRev, customAvatar, bannedUntil };
}

for (const [type, targetId, animeId] of [['chat', 15], ['comment', 16, '43'], ['dm', 17]]) {
  test(`старый ${type} без ID автора не позволяет забанить нового владельца ника`, async () => {
    const report = await submitReport(type, targetId, animeId);
    assert.equal(report.targetUserId, 0);
    assert.ok(report.snapshot.userId == null);
    assert.equal((await decideReport(report.id, 'ban_24h')).status, 400);
    assert.equal(replacementProfile().bannedUntil, undefined);
    assert.equal((await decideReport(report.id, 'reject')).status, 200);
  });
}

test('ID автора вне участников диалога не даёт заблокировать постороннего', async () => {
  const report = await submitReport('dm', 19);
  assert.equal((await decideReport(report.id, 'ban_24h')).status, 400);
  assert.equal(replacementProfile().bannedUntil, undefined);
});

for (const mode of ['replay', 'conflict', 'zero', 'snapshot-null']) {
  test(`неоднозначная жалоба на профиль сохраняет аватар и доступ второго пользователя (${mode})`, async () => {
    const reports = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports.json')));
    const report = {
      id: ++reports.seq, reporterId: 1, reporterNick: 'Moderator', type: 'profile',
      targetId: 'GoneUser', targetNick: 'GoneUser', targetUserId: 98, reason: 'Проверка восстановления',
      snapshot: { userId: 4, nick: 'GoneUser' }, status: 'open', createdAt: Date.now(),
    };
    if (mode === 'replay') {
      const restored = { items: [report] };
      anonymizeUserInReportsDb(restored, 98, 'GoneUser');
      anonymizeUserInReportsDb(restored, 98, 'GoneUser');
      assert.equal(report.targetUserId, null);
      assert.equal(report.snapshot.userId, 4);
    } else if (mode === 'zero') {
      report.targetUserId = 0;
    } else {
      report.targetUserId = 4;
      report.snapshot.userId = mode === 'snapshot-null' ? null : 3;
    }
    reports.items.push(report);
    writeJson('reports.json', reports);
    const avatar = path.join(dataDir, 'avatars', '4.img');
    fs.writeFileSync(avatar, 'Аватар второго пользователя');
    const before = replacementProfile();
    const removal = await decideReport(report.id, 'remove');
    const ban = await decideReport(report.id, 'ban_24h');
    const combined = await decideReport(report.id, 'remove_ban_24h');
    assert.deepEqual(replacementProfile(), before);
    assert.equal(fs.readFileSync(avatar, 'utf8'), 'Аватар второго пользователя');
    assert.equal(removal.status, 400);
    assert.equal(ban.status, 400);
    assert.equal(combined.status, 400);
    assert.equal((await decideReport(report.id, 'reject')).status, 200);
  });
}

test('в личном сообщении подтверждённый ID важнее прежнего ника', async () => {
  const before = replacementProfile();
  const report = await submitReport('dm', 18);
  assert.equal(report.targetUserId, 3);
  assert.equal((await decideReport(report.id, 'ban_24h')).status, 200);
  const { users } = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json')));
  assert.ok(users.find(u => u.id === 3).bannedUntil > Date.now());
  assert.deepEqual(replacementProfile(), before);
});

for (const source of ['snapshot', 'target']) {
  test(`старый профиль с единственным стабильным ID из ${source} обрабатывается после смены ника`, async () => {
    const reports = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports.json')));
    const report = {
      id: ++reports.seq, reporterId: 1, reporterNick: 'Moderator', type: 'profile',
      targetId: 'GoneUser', targetNick: 'GoneUser', reason: 'Проверка старого формата',
      snapshot: { nick: 'GoneUser' }, status: 'open', createdAt: Date.now(),
    };
    if (source === 'snapshot') report.snapshot.userId = '2';
    else report.targetUserId = 2;
    reports.items.push(report);
    writeJson('reports.json', reports);
    const avatar = path.join(dataDir, 'avatars', '2.img');
    fs.writeFileSync(avatar, 'Аватар прежнего владельца');
    const before = replacementProfile();
    const response = await decideReport(report.id, 'remove');
    assert.equal(response.status, 200);
    assert.equal(response.json.removed, 1);
    assert.equal(fs.existsSync(avatar), false);
    assert.deepEqual(replacementProfile(), before);
  });
}
