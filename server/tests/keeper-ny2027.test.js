'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { prepare, run } = require('../../scripts/keeper-ny2027.cjs');
const drafts = require('../../scripts/keeper-ny2027-announcements.json');
const server = path.resolve(__dirname, '..');
const { supporterPublicInfo, applyVerifiedPayment, buildDonateSummary } = require('../donate');
const day = 86400000;
const start = Date.parse('2026-12-31T00:00:00+03:00');

function fixture(now) {
  const paid = { paidKeeper: true, plusUntil: now + day, plusMonthsStreak: 2, patronTotalRub: 398 };
  const users = [
    { nick: 'Viewer' },
    { nick: 'Former', ...paid, plusUntil: now, plusTrialUsed: true },
    { nick: 'Trial', ...paid, plusTrialUsed: true, lastGrantIsTrial: true },
    { nick: 'Keeper', ...paid, telegramPushEnabled: false },
    { nick: 'Linked', supporterUntil: now + 5 * day, supporterTotalRub: 199, telegramId: 3001 },
    { nick: 'Banned', bannedUntil: now + day },
    { nick: 'Revoked', ...paid, patronRevoked: true },
    { nick: 'Operator', admin: true },
  ].map((u, i) => ({ id: i + 1, ...u }));
  return { seq: users.length, users };
}

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-ny-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Неделя без изменения доски, стажа, суммы, обычного триала и чужих прав', () => {
  const db = fixture(start);
  const { data, counts } = prepare(db, start, supporterPublicInfo);
  assert.deepEqual(counts, { total: 8, gifts: 3, trials: 1, paid: 2, paidNoTg: 1, excluded: 2 });
  const summary = users => buildDonateSummary(users, { history: [] }, { nowMs: start });
  assert.deepEqual(summary(data.users), summary(db.users));
  for (const [i, days] of [7, 7, 8, 8, 12, 0, 0, 7].entries()) {
    const u = data.users[i];
    if (!days) { assert.deepEqual(u, db.users[i]); continue; }
    const end = start + days * day;
    assert.equal(u.plusUntil, end);
    assert.equal(u.plusTrialUsed, db.users[i].plusTrialUsed);
    assert.equal(u.plusMonthsStreak, db.users[i].plusMonthsStreak);
    const last = supporterPublicInfo(u, end - 1);
    assert.equal(last.plusActive, true);
    assert.equal(last.tgTag, [3, 4].includes(i) ? 'Хранитель' : '');
    assert.equal(supporterPublicInfo(u, end).tgTag, '');
    assert.equal(supporterPublicInfo(u, end).plusActive, false);
  }
  const former = data.users[1];
  applyVerifiedPayment(former, { amountRub: 199, nowMs: start + day });
  assert.equal(former.plusUntil, start + 37 * day);
  assert.equal(supporterPublicInfo(former, start + day).tgTag, 'Хранитель');
});

test('Предпросмотр, окно запуска, остановка шлюза, конфликт записи и защита от повтора', t => {
  const dir = sandbox(t);
  const file = path.join(dir, 'users.json');
  const initial = JSON.stringify(fixture(start));
  fs.writeFileSync(file, initial);
  const execute = (now, apply, offline = () => {}) => run(dir, now, apply, offline, server);
  assert.equal(execute(start, false).paidNoTg, 1);
  const revision = path.join(dir, 'snapshot-revision.json');
  fs.writeFileSync(revision, JSON.stringify({ pending: true, revision: 'test' }));
  assert.throws(() => execute(start, true), /Платежи/);
  fs.unlinkSync(revision);
  for (const now of [start - 1, start + day]) assert.throws(() => execute(now, true), /31 декабря/);
  assert.throws(() => execute(start, true, () => { throw Error('active'); }), /active/);
  assert.equal(fs.readFileSync(file, 'utf8'), initial);
  let checks = 0;
  assert.throws(() => execute(start, true, () => {
    if (++checks === 2) fs.appendFileSync(file, ' ');
  }), /изменились/);
  assert.equal(fs.readFileSync(file, 'utf8'), initial + ' ');
  assert.deepEqual(fs.readdirSync(dir), ['users.json']);
  execute(start, true);
  const written = fs.readFileSync(file, 'utf8');
  assert.equal(JSON.parse(written).users[0].plusUntil, start + 7 * day);
  assert.throws(() => execute(start, true), /уже проведена/);
  assert.equal(fs.readFileSync(file, 'utf8'), written);
});

test('Противоречивые данные не допускают массовую выдачу', () => {
  for (const mutate of [
    db => { db.users[3].patronTotalRub = 0; },
    db => { db.users[1].id = 1; },
    db => { db.users[0].plusUntil = 'bad'; },
    db => { db.botReconciliationRequired = true; },
  ]) {
    const db = fixture(start);
    mutate(db);
    const snapshot = structuredClone(db);
    assert.throws(() => prepare(db, start, supporterPublicInfo));
    assert.deepEqual(db, snapshot);
  }
});

test('Два объявления, привязка и сверка Telegram на изолированном шлюзе', { timeout: 30000 }, async t => {
  const dir = sandbox(t);
  const now = Date.now();
  const { data } = prepare(fixture(now), now, supporterPublicInfo);
  const random = () => crypto.randomBytes(24).toString('hex');
  const bridge = random();
  const password = random();
  const salt = random();
  const pass = salt + ':' + crypto.scryptSync(password, salt, 32).toString('hex');
  for (const u of data.users) Object.assign(u, { pass, email: u.nick + '@test.invalid', emailVerified: true, avatar: 0 });
  fs.writeFileSync(path.join(dir, 'users.json'), JSON.stringify(data));
  const sock = net.createServer().listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  sock.close();
  await once(sock, 'close');
  const child = spawn(process.execPath, ['gateway.js'], {
    cwd: server, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, ANIPULSE_DATA_DIR: dir, ANIPULSE_PORT: String(port), ANIPULSE_TG_BRIDGE_SECRET: bridge },
  });
  try {
    for await (const chunk of child.stdout) {
      if (chunk.toString().includes('AniPulse gateway')) break;
    }
    const api = async (route, auth, body) => {
      const headers = { 'content-type': 'application/json' };
      if (auth === bridge) headers['x-anipulse-internal-secret'] = bridge;
      else if (auth) headers.authorization = 'Bearer ' + auth;
      const res = await fetch('http://127.0.0.1:' + port + '/alapi/' + route, {
        method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
      });
      assert.equal(res.status, 200, route);
      return res.json();
    };
    const login = async nick => (await api('auth/login', null, { login: nick, password })).token;
    const operator = await login('Operator');
    const viewer = await login('Viewer');
    const former = await login('Former');
    const keeper = await login('Keeper');
    const linked = await login('Linked');
    const read = async auth => (await api('announcements', auth)).announcement;
    for (const draft of Object.values(drafts)) {
      const { active } = await api('admin/announcement', operator, draft);
      assert.equal(active.title, draft.title);
      assert.equal(active.body, draft.body);
      assert.equal(active.action, draft.action);
      assert.equal(active.audience, 'all');
      assert.equal(active.sendPush, true);
      assert.equal(active.expiresAt - active.createdAt, draft.ttlDays * day);
      for (const auth of [null, viewer, former, keeper, linked]) {
        assert.deepEqual(await read(auth), active);
      }
    }
    for (const [auth, telegramId, tag] of [[former, 3002, ''], [keeper, 3003, 'Хранитель']]) {
      const { code } = await api('auth/tg-link-code', auth, {});
      const link = await api('internal/tg/link-complete', bridge, { code, telegramId });
      assert.equal(link.tag, tag);
      assert.equal(link.plusActive, true);
      assert.equal((await read(auth)).title, drafts.telegram.title);
    }
    const state = await api('internal/tg/sync-state', bridge);
    const tags = Object.fromEntries(state.linkedUsers.map(u => [u.telegramId, u.tag]));
    assert.deepEqual(tags, { 3001: 'Хранитель', 3002: '', 3003: 'Хранитель' });
    assert.equal(state.linkedUsers.find(u => u.telegramId === 3003).tgPushEnabled, false);
    assert.deepEqual(state.weeklyNewMembers, []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'users.json'))).keeperNewYear2027At, now);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  }
});
