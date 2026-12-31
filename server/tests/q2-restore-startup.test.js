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
      { seq: 1, userId: 1, receivedAt: 100, result: 'deleted' },
      { seq: 2, userId: 2, receivedAt: 200, result: 'reconciled' },
    ],
  };
  const confirmation = { ...options, withdrawalReview: review, withdrawalCount: 2 };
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
    { entries: [a, { ...b, userId: 7 }] }, { entries: [a, { ...b, note: 'LOCAL_PRIVATE_MARKER' }] },
  ]) {
    json(review, { ...base, ...changes });
    unopened();
  }
  const cli = () => require('node:child_process').spawnSync(process.execPath, [
    require.resolve('../backup'), '--confirm-seq', '5', '--data-dir', outDir,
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
  json(review, { ...base, entries: [] });
  assert.throws(() => confirmSeqFloor(outDir, 5, { ...confirmation, withdrawalCount: 0 }), /withdrawal_review/);
  assert.deepEqual(readFlag(), current);
  json(restoredUsers, before);
  json(review, base);
  assert.equal(cli().status, 0);
  assert.equal(fs.existsSync(flag), false);
  assert.deepEqual(users(), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'sync.json'))).users,
    { 2: { position: 72 }, 5: { position: 37 } });
  assert.equal(await startup(outDir), 'started');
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
