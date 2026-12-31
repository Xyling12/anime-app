'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { restoreBackup, confirmSeqFloor, createBackup, backupAvatars } = require('../backup');
const { appendDeletionJournalEntry, verifyDeletionJournalText } = require('../account-deletion');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-dr-start-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const outDir = path.join(root, 'out');
  fs.mkdirSync(outDir);
  const archive = path.join(root, 'main.json.gz');
  fs.writeFileSync(archive, zlib.gzipSync(JSON.stringify({
    'users.json': JSON.stringify({ seq: 2, users: [{ id: 1 }, { id: 2 }] }),
    'sync.json': JSON.stringify({ users: { 1: {}, 2: {} } }),
  })));
  const deletionJournalFile = path.join(root, 'events.jsonl');
  const { tip } = appendDeletionJournalEntry(deletionJournalFile, { userId: 1, seqFloor: 5 });
  const outDeletionJournalFile = path.join(outDir, 'account-deletions.jsonl');
  return {
    root, archive, outDir, flag: path.join(outDir, 'registration-paused.flag'),
    users: () => JSON.parse(fs.readFileSync(path.join(outDir, 'users.json'), 'utf8')),
    options: { outDir, deletionJournalFile, outDeletionJournalFile, expectedDeletionTip: tip },
  };
}

// Дочерний процесс видит только тестовый каталог, слушает случайный локальный порт.
// Его полный вывод не передаём ни в лог, ни в сообщение об ошибке.
async function startup(outDir) {
  const child = spawn(process.execPath, [require.resolve('../gateway')], {
    cwd: outDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      SystemRoot: process.env.SystemRoot || '', NODE_ENV: 'test',
      ANIPULSE_DATA_DIR: outDir, ANIPULSE_PORT: '0',
      ANIPULSE_DELETION_JOURNAL_FILE: path.join(outDir, 'account-deletions.jsonl'),
      YOOMONEY_RECEIVER: 'DISABLED_TEST_SANDBOX',
    },
  });
  let listening = false;
  let output = '';
  let errors = '';
  child.stdout.on('data', chunk => {
    output += chunk;
    if (output.includes('AniPulse gateway on ')) {
      listening = true;
      child.kill();
    }
  });
  child.stderr.on('data', chunk => { errors += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (listening) return 'started';
    if (code === 1 && errors.includes('RESTORE_NOT_READY')) return 'blocked';
    throw new Error('Шлюз не прошёл контроль запуска');
  } finally {
    clearTimeout(timer);
  }
}

test('Q2: до сверки письменных отзывов строгий откат не открывает сервис или регистрацию', async t => {
  const { root, outDir, options, flag, users } = fixture(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const keyFile = path.join(root, 'fixture.key');
  fs.writeFileSync(keyFile, require('node:crypto').randomBytes(32));
  json(path.join(input, 'users.json'), {
    seq: 5, users: [{ id: 1 }, { id: 2, privacyConsentAt: 123 }, { id: 5, nick: 'Untouched' }],
  });
  json(path.join(input, 'sync.json'), { users: { 1: {}, 2: { position: 72 }, 5: { position: 37 } } });
  json(path.join(input, 'donations.json'), { operations: {}, history: [] });
  const snapshot = await createBackup({
    dataDir: input, backupDir: path.join(root, 'saved'), keyFile, requireCore: true,
    deletionJournalFile: options.deletionJournalFile,
  });
  const strict = { ...options, keyFile, requireCore: true };
  const preserved = () => {
    assert.deepEqual(users().users.map(({ tv, ...rest }) => rest),
      [{ id: 2, privacyConsentAt: 123 }, { id: 5, nick: 'Untouched' }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'sync.json'))).users,
      { 2: { position: 72 }, 5: { position: 37 } });
  };
  assert.throws(() => restoreBackup(snapshot, { ...strict, invalidateSessions: false }), /session invalidation/);
  restoreBackup(snapshot, strict);
  preserved();
  assert.equal(await startup(outDir), 'blocked');
  const readFlag = () => JSON.parse(fs.readFileSync(flag));
  const firstReview = readFlag().withdrawalReviewId;
  assert.ok(firstReview);
  assert.throws(() => restoreBackup(snapshot, { ...strict, confirmSeq: 5 }), /withdrawal_review/);
  assert.throws(() => restoreBackup(snapshot, { ...strict, requireCore: false }), /withdrawal_review/);
  restoreBackup(snapshot, strict);
  preserved();
  const current = readFlag();
  assert.notEqual(current.withdrawalReviewId, firstReview);
  const before = users();
  const review = path.join(root, 'review.json');
  const base = {
    restoreId: current.withdrawalReviewId, reviewedAt: Date.now(), linksChecked: true,
    entries: [
      { seq: 1, userId: 1, receivedAt: 100, scope: 'delete_account', result: 'deleted' },
      { seq: 2, userId: 2, receivedAt: 200, scope: 'manual', result: 'reconciled' },
    ],
  };
  const register = path.join(root, 'register.json');
  const source = {
    restoreId: current.withdrawalReviewId, checkedAt: base.reviewedAt,
    entries: [
      { seq: 1, userId: 1, receivedAt: 100, verified: true, scope: 'delete_account' },
      { seq: 2, userId: 2, receivedAt: 200, verified: true, scope: 'manual' },
    ],
  };
  json(register, source);
  const confirmation = { ...options, withdrawalReview: review, withdrawalRegister: register, withdrawalCount: 2 };
  const unopened = (opts = confirmation) => {
    assert.throws(() => confirmSeqFloor(outDir, 5, opts), /withdrawal_review/);
    assert.deepEqual(readFlag(), current);
    assert.deepEqual(users(), before);
  };
  unopened(options);
  unopened();
  json(review, base);
  unopened({ ...confirmation, withdrawalCount: 3 });
  unopened({ ...confirmation, withdrawalCount: undefined });
  if (process.platform !== 'win32') {
    fs.chmodSync(review, 0o644);
    unopened();
    fs.chmodSync(review, 0o600);
  }
  const link = path.join(root, 'duplicate.json');
  fs.linkSync(review, link);
  try { unopened(); } finally { fs.unlinkSync(link); }
  const internal = path.join(outDir, 'review.json');
  json(internal, base);
  unopened({ ...confirmation, withdrawalReview: internal });
  const [a, b] = base.entries;
  for (const changes of [
    { restoreId: firstReview }, { reviewedAt: current.pausedAt - 1 }, { reviewedAt: Date.now() + 3600000 },
    { linksChecked: false }, { entries: [a] }, { entries: [a, a] },
    { entries: [a, { ...b, result: 'pending' }] }, { entries: [a, { ...b, result: 'deleted' }] },
    { entries: [a, { ...a, seq: 2 }] }, { entries: [a, { ...b, userId: 3 }] },
    { entries: [a, { ...b, userId: 5 }] }, { entries: [a, { ...b, receivedAt: 201 }] },
    { entries: [a, { ...b, userId: 7 }] }, { entries: [a, { ...b, note: 'LOCAL_PRIVATE_MARKER' }] },
  ]) {
    json(review, { ...base, ...changes });
    unopened();
  }
  const cli = (mode = '--confirm-seq') => require('node:child_process').spawnSync(process.execPath, [
    require.resolve('../backup'), mode, '5', '--data-dir', outDir, '--withdrawal-register', register,
    '--out-deletion-journal', options.outDeletionJournalFile, '--withdrawal-review', review, '--withdrawal-count', '2',
  ], { encoding: 'utf8', windowsHide: true });
  const refused = cli();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /withdrawal_review_required/);
  assert.ok(!(refused.stdout + refused.stderr).includes('LOCAL_PRIVATE_MARKER'));
  assert.equal(await startup(outDir), 'blocked');
  // Даже при отсутствии писем в периоде нельзя подтвердить базу, в которую
  // при ручной сверке случайно вернули ранее удалённую запись.
  const restoredUsers = path.join(outDir, 'users.json');
  json(restoredUsers, { ...before, users: [...before.users, { id: 1 }] });
  json(register, { ...source, entries: [] });
  json(review, { ...base, entries: [] });
  assert.throws(() => confirmSeqFloor(outDir, 5, { ...confirmation, withdrawalCount: 0 }), /withdrawal_review/);
  assert.deepEqual(readFlag(), current);
  json(restoredUsers, before);
  json(register, source);
  json(review, base);
  unopened({ ...confirmation, withdrawalRegister: undefined });
  unopened({ ...confirmation, withdrawalRegister: review });
  const [del, keep] = source.entries;
  for (const changes of [
    { restoreId: firstReview }, { checkedAt: current.pausedAt - 1 }, { checkedAt: base.reviewedAt + 1 },
    { entries: [del] }, { entries: [del, { ...keep, verified: false }] },
    { entries: [del, { ...keep, scope: 'delete_account' }] },
    { entries: [del, { ...keep, scope: 'unknown' }] },
    { entries: [del, { ...keep, scope: 'unlink_vk' }] },
    { entries: [del, { ...keep, unexpected: 'LOCAL_PRIVATE_MARKER' }] },
  ]) {
    json(register, { ...source, ...changes });
    unopened();
  }
  json(register, source);
  // Ранее подтверждённая отписка и более позднее удаление того же владельца.
  const prior = { ...del, receivedAt: 50, scope: 'disable_telegram_push' };
  json(register, { ...source, entries: [prior, keep] });
  json(review, { ...base, entries: [{ ...a, receivedAt: 50, scope: prior.scope }, b] });
  unopened();
  json(review, { ...base, entries: [{ ...a, receivedAt: 50, scope: prior.scope, result: 'superseded_by_deletion' }, b] });
  assert.equal(confirmSeqFloor(outDir, 5, { ...confirmation, reviewOnly: true }).flagRemoved, false);
  assert.deepEqual(readFlag(), current);
  json(register, source);
  json(review, base);
  const dryRun = cli('--check-withdrawals');
  assert.equal(dryRun.status, 0);
  assert.match(dryRun.stdout, /WITHDRAWALS OK/);
  assert.deepEqual(readFlag(), current);
  assert.deepEqual(users(), before);
  assert.equal(await startup(outDir), 'blocked');
  json(register, { ...source, entries: [del, { ...keep, userId: 5 }] });
  assert.equal(cli().status, 1);
  assert.deepEqual(readFlag(), current);
  json(register, source);
  assert.equal(cli().status, 0);
  assert.equal(fs.existsSync(flag), false);
  assert.deepEqual(users(), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'sync.json'))).users,
    { 2: { position: 72 }, 5: { position: 37 } });
  assert.equal(await startup(outDir), 'started');
});

// Проверяем также паузу с решениями, историю другого владельца и очередь отзывов.
function assertRepeatBlocked(outDir, recover) {
  const contents = () => fs.readdirSync(outDir, { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => [
      entry.name, fs.readFileSync(path.join(outDir, entry.name)),
    ]);
  const before = contents();
  assert.throws(recover, /restore_target_conflict/);
  const after = new Map(contents());
  assert.equal(after.size, before.length);
  for (const [name, data] of before) assert.ok(after.get(name)?.equals(data), name);
}

test('Q2: повтор снимка не снимает требование сверки ботов при потере местного флага', async t => {
  const { root, outDir, flag } = fixture(t);
  const dataDir = path.join(root, 'input');
  fs.mkdirSync(dataDir);
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const keyFile = path.join(root, 'fixture.key');
  fs.writeFileSync(keyFile, require('node:crypto').randomBytes(32));
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  fs.writeFileSync(deletionJournalFile, '');
  const options = { deletionJournalFile, keyFile, requireCore: true };
  json(path.join(dataDir, 'users.json'), { seq: 2, users: [{ id: 1 }, { id: 2 }] });
  json(path.join(dataDir, 'sync.json'), { users: { 2: { progress: { untouched: 321 } } } });
  json(path.join(dataDir, 'donations.json'), { operations: {}, history: [] });
  const snap = await createBackup({ ...options, dataDir, backupDir: path.join(root, 'snap') });
  const recover = () => restoreBackup(snap, { ...options, outDir,
    outDeletionJournalFile: path.join(outDir, 'account-deletions.jsonl'),
    expectedDeletionTip: verifyDeletionJournalText('').tip });
  // Требование было только в каталоге восстановления, в снимке его нет.
  const botFlag = path.join(outDir, 'bot-reconciliation-required.flag');
  json(botFlag, { required: true });
  assert.equal(recover().botReconciliationRequired, true);
  assert.equal(recover().botReconciliationRequired, true);
  assert.equal(JSON.parse(fs.readFileSync(flag)).botCheck, true);
  fs.unlinkSync(botFlag);
  assertRepeatBlocked(outDir, recover);
  json(botFlag, { required: true });
  assert.equal(recover().botReconciliationRequired, true);
});

test('Q2: отказ от уведомлений после снимка сверяется с фактической настройкой нужного аккаунта', async t => {
  const { root, outDir, flag, users } = fixture(t);
  const { api, register, dataDir } = await require('./_gateway-sandbox').sandbox(t);
  const first = await register('OptOut');
  const second = await register('KeepSettings');
  const consent = (auth, enabled) => api('profile/supporter', auth, { tgPushEnabled: enabled });
  for (const auth of [first, second]) assert.equal((await consent(auth, true)).supporter.tgPushEnabled, true);
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const keyFile = path.join(root, 'test.key');
  fs.writeFileSync(keyFile, require('node:crypto').randomBytes(32));
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  const options = { deletionJournalFile, requireCore: true, keyFile };
  json(path.join(dataDir, 'donations.json'), { operations: {}, history: [] });
  json(path.join(dataDir, 'sync.json'), { users: { 2: { progress: { untouched: 321 } } } });
  const botFlag = path.join(outDir, 'bot-reconciliation-required.flag');
  json(path.join(dataDir, 'bot-reconciliation-required.flag'), { required: true });
  const snap = await createBackup({ ...options, dataDir, backupDir: path.join(root, 'snap') });
  const receivedAt = Date.now();
  assert.equal((await consent(first, false)).supporter.tgPushEnabled, false);
  const newer = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json')));
  const current = newer.users.find(u => u.id === 1);
  assert.equal(current.telegramPushEnabled, false);
  const withdrawalRegister = path.join(root, 'tickets.json');
  const withdrawalReview = path.join(root, 'decisions.json');
  const confirm = { withdrawalRegister, withdrawalReview, withdrawalCount: 1,
    outDeletionJournalFile: path.join(outDir, 'account-deletions.jsonl') };
  const recover = () => restoreBackup(snap, { ...options, outDir, outDeletionJournalFile: confirm.outDeletionJournalFile,
    expectedDeletionTip: verifyDeletionJournalText('').tip });
  const match = { seq: 1, userId: 1, receivedAt };
  for (let attempt = 0; attempt < 2; attempt++) {
    recover();
    const restoreId = JSON.parse(fs.readFileSync(flag)).withdrawalReviewId;
    const original = users();
    const target = original.users.find(u => u.id === 1);
    const peer = original.users.find(u => u.id === 2);
    assert.equal(target.telegramPushEnabled, true);
    assert.equal(peer.telegramPushEnabled, true);
    const inbox = (verified, scope = 'disable_telegram_push') => json(withdrawalRegister, {
      restoreId, checkedAt: Date.now(), entries: [{ ...match, verified, scope }],
    });
    const sign = (result = 'reconciled') => json(withdrawalReview, {
      restoreId, reviewedAt: Date.now(), linksChecked: true, entries: [{ ...match, scope: 'disable_telegram_push', result }],
    });
    inbox(false);
    sign();
    assert.throws(() => confirmSeqFloor(outDir, 2, confirm), /withdrawal_review_required/);
    inbox(true);
    sign();
    // Одного подтверждения оператора недостаточно, в старой копии уведомления включены.
    assert.throws(() => confirmSeqFloor(outDir, 2, confirm), /withdrawal_review_required/);
    assert.ok(fs.existsSync(flag));
    assert.deepEqual(users(), original);
    if (!attempt) continue;
    const dbPath = path.join(outDir, 'users.json');
    const beforeApply = fs.readFileSync(dbPath);
    const syncPath = path.join(outDir, 'sync.json');
    const sync = fs.readFileSync(syncPath);
    const paused = fs.readFileSync(flag);
    const cli = (mode, id) => require('node:child_process').spawnSync(process.execPath, [
      require.resolve('../backup'), mode, '2', '--data-dir', outDir, '--withdrawal-register', withdrawalRegister,
      '--out-deletion-journal', confirm.outDeletionJournalFile, '--withdrawal-review', withdrawalReview, '--withdrawal-count', '1',
      ...(id ? ['--withdrawal-plan-id', id] : []),
    ], { encoding: 'utf8', windowsHide: true });
    sign('approved');
    const plannedInput = [withdrawalRegister, withdrawalReview].map(file => JSON.parse(fs.readFileSync(file)));
    const plan = cli('--plan-withdrawals');
    assert.equal(plan.status, 0);
    assert.match(plan.stdout, /changes=1 botCheck=true/);
    fs.unlinkSync(botFlag);
    assert.equal(cli('--plan-withdrawals').status, 1);
    json(botFlag, { required: true });
    assert.deepEqual(users(), original);
    assert.deepEqual(fs.readFileSync(flag), paused);
    inbox(false);
    sign('approved');
    const digest = response => response.stdout.match(/planId=([a-f0-9]{64})/)[1];
    const apply = id => cli('--apply-withdrawals', id).status;
    assert.equal(apply(digest(plan)), 1);
    assert.deepEqual(users(), original);
    // Сохраняем обе исходные даты. Меняем только владельца в двух файлах.
    for (const [i, file] of [withdrawalRegister, withdrawalReview].entries()) {
      plannedInput[i].entries[0].userId = 2;
      json(file, plannedInput[i]);
    }
    assert.equal(cli('--plan-withdrawals').status, 0);
    assert.equal(apply(digest(plan)), 1);
    assert.deepEqual(users(), original);
    inbox(true);
    sign('approved');
    const id = digest(cli('--plan-withdrawals'));
    assert.equal(apply(), 1);
    assert.equal(apply(id), 0);
    assert.equal(apply(id), 1);
    assert.equal(cli('--confirm-seq').status, 1);
    assert.equal(await startup(outDir), 'blocked');
    sign();
    target.telegramPushEnabled = current.telegramPushEnabled;
    assert.deepEqual(users(), original);
    // Ошибка после применения. Проверяем и подготовку, и повторную
    // сверку перед снятием паузы, даже если изменён только другой человек.
    const extra = structuredClone(original);
    extra.users.find(u => u.id === 2).telegramPushEnabled = false;
    const rejected = () => {
      for (const reviewOnly of [true, false]) {
        assert.throws(() => confirmSeqFloor(outDir, 2, { ...confirm, reviewOnly }), /withdrawal_review_required/);
        assert.ok(fs.existsSync(flag));
      }
    };
    json(dbPath, extra);
    rejected();
    json(dbPath, { ...original, users: [target] });
    rejected();
    json(dbPath, original);
    json(syncPath, { users: {} });
    rejected();
    fs.writeFileSync(syncPath, sync);
    const after = fs.readFileSync(flag);
    assertRepeatBlocked(outDir, recover);
    // Прерывание между записью ожидаемого результата и заменой базы.
    fs.writeFileSync(dbPath, beforeApply);
    rejected();
    assertRepeatBlocked(outDir, recover);
    assert.deepEqual(fs.readFileSync(flag), after);
    json(dbPath, original);
    // Нельзя занулить обращения в обоих файлах после выполнения.
    json(withdrawalReview, { restoreId, reviewedAt: Date.now(), linksChecked: true, entries: [] });
    json(withdrawalRegister, { restoreId, checkedAt: Date.now(), entries: [] });
    assert.throws(() => confirmSeqFloor(outDir, 2, { ...confirm, withdrawalCount: 0 }), /withdrawal_review_required/);
    inbox(true);
    sign();
    const untouched = () => {
      assert.equal(users().users.find(u => u.id === 1).telegramPushEnabled, false);
      assert.deepEqual(users().users.find(u => u.id === 2), peer);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'sync.json'))).users[2].progress, { untouched: 321 });
    };
    assert.equal(confirmSeqFloor(outDir, 2, { ...confirm, reviewOnly: true }).flagRemoved, false);
    untouched();
    assert.ok(fs.existsSync(flag));
    assert.equal(confirmSeqFloor(outDir, 2, confirm).flagRemoved, true);
    untouched();
    assert.equal(await startup(outDir), 'started');
  }
});

test('Q2: письменная отвязка Telegram, VK или Яндекса не подтверждается при старой связи', async t => {
  const { root, outDir, flag, users } = fixture(t);
  const input = path.join(root, 'source');
  fs.mkdirSync(input);
  const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const keyFile = path.join(root, 'source.key');
  fs.writeFileSync(keyFile, require('node:crypto').randomBytes(32));
  const first = { id: 1, email: 'synth@example.invalid', pass: 'test:' + '0'.repeat(64),
    botLinkRevision: '0'.repeat(32), telegramId: 100, telegramUsername: 'Synth', telegramLinkedAt: 123,
    linked: { vk: '91', yandex: '92' } };
  const peer = { id: 2, email: 'synth@social.anipulse', pass: first.pass, telegramId: 200, linked: { vk: '93', yandex: '94' } };
  const duplicate = { id: 3, linked: { vk: '93', yandex: '95' } };
  const broken = { id: 4, linked: { vk: 'invalid', yandex: '96' }, email: 'broken@example.invalid',
    pass: ['scrypt2', '1', '0', '0', 'test', '0'.repeat(64)].join('$') };
  const invalidCost = { id: 5, linked: { yandex: '97' }, email: 'limit@example.invalid',
    pass: ['scrypt2', '65536', '8', '1', 'test', '0'.repeat(64)].join('$') };
  const invalidCase = { id: 6, linked: { yandex: '98' }, email: 'case@example.invalid',
    pass: ['SCRYPT2', '32768', '8', '1', 'test', '0'.repeat(64)].join('$') };
  put(path.join(input, 'users.json'), { seq: 6, users: [first, peer, duplicate, broken, invalidCost, invalidCase] });
  put(path.join(input, 'sync.json'), { users: {} });
  put(path.join(input, 'donations.json'), { operations: {}, history: [] });
  const deletionJournalFile = path.join(input, 'account-deletions.jsonl');
  fs.writeFileSync(deletionJournalFile, '');
  const options = { deletionJournalFile, requireCore: true, keyFile };
  const snap = await createBackup({ ...options, dataDir: input, backupDir: path.join(root, 'snap') });
  const confirm = { withdrawalRegister: path.join(root, 'tickets.json'), withdrawalReview: path.join(root, 'decisions.json'),
    withdrawalCount: 3, outDeletionJournalFile: path.join(outDir, 'account-deletions.jsonl') };
  restoreBackup(snap, { ...options, outDir, outDeletionJournalFile: confirm.outDeletionJournalFile,
    expectedDeletionTip: verifyDeletionJournalText('').tip });
  const restoreId = JSON.parse(fs.readFileSync(flag)).withdrawalReviewId;
  const rows = ['unlink_telegram', 'unlink_vk', 'unlink_yandex'].map((scope, i) => ({
    seq: i + 1, receivedAt: 100, userId: 1, verified: true, scope,
  }));
  const records = (tickets, result) => {
    put(confirm.withdrawalRegister, { restoreId, checkedAt: Date.now(), entries: tickets });
    put(confirm.withdrawalReview, { restoreId, reviewedAt: Date.now(), linksChecked: true,
      entries: tickets.map(({ seq, userId, receivedAt, scope }) => ({ seq, userId, receivedAt, scope, result })) });
  };
  records(rows, 'reconciled');
  const db = users();
  const other = db.users[1];
  const botFlag = path.join(outDir, 'bot-reconciliation-required.flag');
  const attempt = (correction, planId) => confirmSeqFloor(outDir, 6, { ...confirm, correction, planId });
  assert.throws(() => attempt(), /withdrawal_review_required/);
  // Последняя строка лишает социальную учётку обоих способов входа.
  // Даже уже проверенные строки не должны записываться по отдельности.
  const social = rows.map(row => ({ ...row, userId: 2 }));
  for (const tickets of [social, [rows[0], social[1], social[2]],
    [rows[0], rows[1], social[2]], // У второго остался бы дублированный VK.
    [rows[0], rows[1], { ...rows[2], userId: 4 }], // Непригодны и VK, и пароль.
    [rows[0], rows[1], { ...rows[2], userId: 5 }],
    [rows[0], rows[1], { ...rows[2], userId: 6 }],
    [rows[0], rows[1], { ...rows[2], scope: 'manual' }],
    [rows[0], rows[1], { ...rows[2], scope: 'delete_account' }]]) {
    records(tickets, 'approved');
    assert.throws(() => attempt('plan'), /withdrawal_review_required/);
    assert.throws(() => attempt('apply'), /withdrawal_review_required/);
    assert.deepEqual(users(), db);
    assert.equal(fs.existsSync(botFlag), false);
  }
  // Единственная оставшаяся привязка социального аккаунта уникальна.
  records([rows[0], social[1], rows[2]], 'approved');
  assert.equal(attempt('plan').changes, 3);
  assert.deepEqual(users(), db);
  records(rows, 'approved');
  const planned = attempt('plan');
  assert.equal(planned.changes, 3);
  assert.deepEqual(users(), db);
  assert.equal(attempt('apply', planned.planId).botCheck, true);
  assert.equal(fs.existsSync(botFlag), true);
  assert.equal(fs.existsSync(path.join(outDir, 'tg-revocations.json')), false);
  assert.deepEqual(users().users.slice(1), db.users.slice(1));
  const target = users().users[0];
  assert.ok(['telegramId', 'telegramUsername', 'telegramLinkedAt'].every(key => !Object.hasOwn(target, key)));
  assert.match(target.botLinkRevision, /^[0-9a-f]{32}$/);
  assert.notEqual(target.botLinkRevision, first.botLinkRevision);
  assert.deepEqual(target.linked, {});
  assert.throws(() => attempt(), /withdrawal_review_required/);
  records(rows, 'reconciled');
  fs.unlinkSync(botFlag);
  assert.throws(() => attempt(), /withdrawal_review_required/);
  put(botFlag, { required: true });
  assert.equal(attempt().flagRemoved, true);
  assert.equal(fs.existsSync(botFlag), true);
  assert.deepEqual(users().users[1], other);
});

test('DR: шлюз не запускается между заменой users и replay, повторное восстановление снимает блокировку запуска', async t => {
  const { root, archive, outDir, flag, users, options } = fixture(t);
  // Конфликт со второй записью имитирует сбой после замены users.json.
  const conflict = path.join(outDir, 'sync.json');
  fs.mkdirSync(conflict);
  assert.throws(() => restoreBackup(archive, options));
  assert.equal(JSON.parse(fs.readFileSync(flag)).restoring, true);
  assert.equal(users().users.length, 2);
  fs.rmdirSync(conflict);
  assert.equal(await startup(outDir), 'blocked');
  assert.equal(fs.existsSync(path.join(outDir, 'avatars')), false);
  assert.throws(() => confirmSeqFloor(outDir, 5, options), /incomplete restore/);
  const job = { dataDir: outDir, backupDir: path.join(root, 'archives'), allowUnencrypted: true };
  await assert.rejects(createBackup(job), /RESTORE_NOT_READY/);
  await assert.rejects(backupAvatars(job), /RESTORE_NOT_READY/);

  const old = path.join(root, 'empty.jsonl');
  fs.writeFileSync(old, '');
  const older = { ...options, deletionJournalFile: old, expectedDeletionTip: verifyDeletionJournalText('').tip };
  assert.throws(() => restoreBackup(archive, { ...older, confirmSeq: 5 }), /regression/);
  assert.equal(await startup(outDir), 'blocked');
  restoreBackup(archive, options);
  assert.deepEqual(users().users.map(u => u.id), [2]);
  assert.equal(users().lastDeletionEventSeq, 1);
  assert.equal(JSON.parse(fs.readFileSync(flag)).restoring, undefined);
  assert.equal(await startup(outDir), 'started');
  confirmSeqFloor(outDir, 5, options);
  assert.equal(fs.existsSync(flag), false);
  assert.equal(await startup(outDir), 'started');
  // Даже без прежнего флага и рабочего журнала нельзя откатить уже
  // применённое удаление повторным восстановлением с более коротким журналом.
  fs.unlinkSync(options.outDeletionJournalFile);
  assert.throws(() => restoreBackup(archive, { ...older, confirmSeq: 5 }), /older than existing users/);
  assert.deepEqual(users().users.map(u => u.id), [2]);
  assert.equal(fs.existsSync(flag), false);
  restoreBackup(archive, options);
  assert.deepEqual(users().users.map(u => u.id), [2]);
});

test('DR: испорченная пауза блокирует запуск, старый формат завершённой паузы совместим', async t => {
  const { outDir, flag, archive, options } = fixture(t);
  restoreBackup(archive, options);
  for (const raw of ['{', '{}', '{"seqFloor":5,"restoring":"false"}', '{"seqFloor":5,"journalTip":"?"}']) {
    fs.writeFileSync(flag, raw);
    assert.equal(await startup(outDir), 'blocked');
    assert.throws(() => confirmSeqFloor(outDir, 5, options));
  }
  fs.unlinkSync(flag);
  fs.mkdirSync(flag);
  assert.equal(await startup(outDir), 'blocked');
  fs.rmdirSync(flag);
  fs.writeFileSync(flag, '{"seqFloor":5,"reason":"dr"}');
  assert.equal(await startup(outDir), 'started');
});
