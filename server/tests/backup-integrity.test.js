'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { test } = require('node:test');
const { execFileSync, spawnSync } = require('node:child_process');
const {
  createBackup, backupAvatars, restoreAvatars, verifyBackup, restoreBackup, confirmSeqFloor, encryptBackup,
} = require('../backup');
const { appendDeletionJournalEntry, readAndVerifyDeletionJournal } = require('../account-deletion');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-dr-integrity-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dataDir = path.join(root, 'src');
  const backupDir = path.join(root, 'archives');
  const outDir = path.join(root, 'restored');
  const keyFile = path.join(root, 'synthetic.key');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(keyFile, crypto.randomBytes(32));
  const usersFile = path.join(dataDir, 'users.json');
  fs.writeFileSync(usersFile, JSON.stringify({ seq: 4, users: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] }));
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  const { tip } = appendDeletionJournalEntry(deletionJournalFile, { userId: 1, seqFloor: 50 });
  return {
    root, usersFile,
    src: { dataDir, backupDir, keyFile, deletionJournalFile },
    dest: { outDir, keyFile, deletionJournalFile, expectedDeletionTip: tip },
  };
}

function coreFixture(t) {
  const { src, dest, root } = fixture(t);
  fs.writeFileSync(path.join(src.dataDir, 'sync.json'), '{"users":{}}');
  fs.writeFileSync(path.join(src.dataDir, 'donations.json'), '{"operations":{},"history":[]}');
  return { src: { ...src, requireCore: true }, dest: { ...dest, requireCore: true }, root };
}

test('Q2: защита свежих данных второго аккаунта до первой записи и при повторном восстановлении', async t => {
  const { src, dest } = coreFixture(t);
  const archive = await createBackup(src);
  const copy = () => Object.fromEntries(fs.readdirSync(dest.outDir).map(name =>
    [name, fs.readFileSync(path.join(dest.outDir, name), 'utf8')]));
  fs.mkdirSync(dest.outDir);
  const sync = path.join(dest.outDir, 'sync.json');
  const recent = JSON.stringify({ users: { 2: { progress: [{ episode: 7 }] } } });
  fs.writeFileSync(sync, recent);
  const unchanged = () => {
    const before = copy();
    assert.throws(() => restoreBackup(archive, dest), /restore_target_conflict/);
    assert.deepEqual(copy(), before);
  };
  unchanged();
  fs.unlinkSync(sync);
  restoreBackup(archive, dest);
  restoreBackup(archive, dest);
  fs.writeFileSync(sync, recent);
  unchanged();
});

test('Q2: отписка в папке назначения не теряется при пустой очереди в снимке', async t => {
  const { src, dest } = fixture(t);
  const name = 'tg-revocations.json';
  fs.writeFileSync(path.join(src.dataDir, name), '[]');
  const archive = await createBackup(src);
  fs.mkdirSync(dest.outDir);
  const file = path.join(dest.outDir, name);
  const pending = JSON.stringify([{ id: 'later', userId: 2, clearManualSubs: true }]);
  fs.writeFileSync(file, pending);
  assert.throws(() => restoreBackup(archive, dest), /queue requires reconciliation/);
  assert.deepEqual(fs.readdirSync(dest.outDir), [name]);
  assert.equal(fs.readFileSync(file, 'utf8'), pending);
});

test('Q2: DR не смешивает чужие данные с восстановленным снимком, отказ до первой записи', async t => {
  const { src, dest } = coreFixture(t);
  const archive = await createBackup(src);
  fs.mkdirSync(dest.outDir);
  const users = path.join(dest.outDir, 'users.json');
  const old = '{"seq":71,"users":[]}';
  fs.writeFileSync(users, old);
  for (const name of ['dms.json', 'friends.json', 'admin-audit.jsonl.1', 'bug-reports.jsonl']) {
    const file = path.join(dest.outDir, name);
    fs.writeFileSync(file, '{}');
    assert.throws(() => restoreBackup(archive, dest), /restore_target_conflict/);
    assert.equal(fs.readFileSync(users, 'utf8'), old);
    assert.equal(fs.readFileSync(file, 'utf8'), '{}');
    assert.deepEqual(fs.readdirSync(dest.outDir).sort(), [name, 'users.json'].sort());
    fs.unlinkSync(file);
  }
  assert.equal(restoreBackup(archive, dest).seqFloor, 71);
  assert.equal(restoreBackup(archive, dest).seqFloor, 71);
});

test('Q2: DR не вытесняет пригодный комплект снимком, который нельзя восстановить из-за даты', async t => {
  const { src } = coreFixture(t);
  const file = path.join(src.dataDir, 'admin-audit.jsonl');
  const line = JSON.stringify({ ts: Date.now() - 31 * 86400000 }) + '\n';
  fs.writeFileSync(file, line);
  for (let n = 0; n < 14; n++) await createBackup({ ...src, retentionMode: 'preview' });
  const before = fs.readdirSync(src.backupDir).sort();
  const malformed = JSON.stringify({ ts: Math.floor(Date.now() / 1000) }) + '\n';
  fs.writeFileSync(file, malformed);
  await assert.rejects(createBackup({ ...src, retentionMode: 'preview' }), /review_required/);
  assert.deepEqual(fs.readdirSync(src.backupDir).sort(), before);
  assert.equal(fs.readFileSync(file, 'utf8'), malformed);
  for (const name of before.filter(n => n.startsWith('anipulse-backup-'))) {
    assert.ok(verifyBackup(path.join(src.backupDir, name), src).ok);
  }
});

test('Q2: DR отказывает с чужим ключом, с копией ключа восстанавливает без исходного файла', async t => {
  const { src, dest, root } = coreFixture(t);
  const archive = await createBackup(src);
  const journal = path.join(src.backupDir, fs.readdirSync(src.backupDir).find(n => n.startsWith('anipulse-deletions-')));
  const other = path.join(root, 'other.key');
  const copy = path.join(root, 'copy.key');
  fs.writeFileSync(other, crypto.randomBytes(32));
  fs.copyFileSync(src.keyFile, copy);
  fs.unlinkSync(src.keyFile);
  const live = path.join(root, 'state', 'account-deletions.jsonl');
  const command = (key, action) => spawnSync(process.execPath, [
    require.resolve('../backup'), action, archive, '--key-file', key, '--require-core',
    ...(action === '--restore' ? ['--out-dir', dest.outDir, '--deletion-journal', journal,
      '--expected-deletion-tip', dest.expectedDeletionTip, '--out-deletion-journal', live] : []),
  ], { encoding: 'utf8', windowsHide: true });
  for (const action of ['--verify', '--restore']) {
    const result = command(other, action);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('check_key_and_archive'));
    assert.ok(!result.stderr.includes(other));
    assert.equal(fs.existsSync(dest.outDir), false);
    assert.equal(fs.existsSync(live), false);
  }
  assert.equal(command(copy, '--verify').status, 0);
  assert.equal(command(copy, '--restore').status, 0);
  assert.equal(readAndVerifyDeletionJournal(live).tip, dest.expectedDeletionTip);
  const db = JSON.parse(fs.readFileSync(path.join(dest.outDir, 'users.json')));
  assert.deepEqual(db.users.map(u => u.id), [2, 3, 4]);
  assert.equal(db.seq, 50);
});

test('Q2: DR при ошибке JSON в архиве обе команды завершаются без фрагментов данных', t => {
  const { src, root } = coreFixture(t);
  const archive = path.join(root, 'anipulse-backup-2026-01-01_00-00.json.gz.enc');
  const marker = 'Q2_PRIVATE';
  const bundle = { 'users.json': marker, 'sync.json': '{"users":{}}',
    'donations.json': '{"operations":{},"history":[]}' };
  fs.writeFileSync(archive, encryptBackup(zlib.gzipSync(JSON.stringify(bundle)), fs.readFileSync(src.keyFile)));
  const result = [
    [require.resolve('../backup'), '--verify', archive, '--require-core'],
    [require.resolve('../../scripts/ops-backup-drill.mjs'), '--source', archive, '--tmp-dir', root, '--json'],
  ].map(args => {
    const run = spawnSync(process.execPath, [...args, '--key-file', src.keyFile], { encoding: 'utf8', windowsHide: true });
    const output = run.stdout + run.stderr;
    return [run.status, output.includes(marker), output.includes('invalid_json')];
  });
  assert.deepEqual(result, [[1, false, true], [1, false, true]]);
});

test('DR: обязательное ядро — шифрование, история и операции поддержки до публикации и восстановления', async t => {
  const { src, dest, root, usersFile } = fixture(t);
  const strict = { ...src, requireCore: true };
  const existing = await createBackup(src);
  const before = fs.readdirSync(src.backupDir);
  await assert.rejects(createBackup(strict), /sync\.json/);
  assert.throws(() => verifyBackup(existing, strict), /sync\.json/);
  assert.throws(() => restoreBackup(existing, { ...dest, requireCore: true }), /sync\.json/);
  fs.writeFileSync(path.join(src.dataDir, 'sync.json'), '{"users":{}}');
  await assert.rejects(createBackup(strict), /donations\.json/);
  assert.deepEqual(fs.readdirSync(src.backupDir), before);
  const bundle = {
    'users.json': fs.readFileSync(usersFile, 'utf8'),
    'sync.json': '{"users":{}}',
    'donations.json': '{"operations":{},"history":[]}',
  };
  const plain = path.join(root, 'plain.json.gz');
  fs.writeFileSync(plain, zlib.gzipSync(JSON.stringify(bundle)));
  assert.throws(() => verifyBackup(plain, strict), /encrypted/);
  const script = path.resolve(__dirname, '../backup.js');
  const cli = file => require('node:child_process').spawnSync(process.execPath,
    [script, '--verify', file, '--require-core', '--key-file', src.keyFile], { stdio: 'ignore' }).status;
  assert.equal(cli(plain), 1);
  assert.equal(cli(existing), 1);
  for (const [file, value] of [['sync.json', '{"users":[]}'], ['donations.json', '{"operations":{},"history":null}']]) {
    const bad = path.join(root, 'bad.enc');
    const compressed = zlib.gzipSync(JSON.stringify({ ...bundle, [file]: value }));
    fs.writeFileSync(bad, encryptBackup(compressed, fs.readFileSync(src.keyFile)));
    assert.throws(() => verifyBackup(bad, strict), new RegExp(file));
    assert.throws(() => restoreBackup(bad, { ...dest, requireCore: true }), new RegExp(file));
  }
  assert.equal(fs.existsSync(dest.outDir), false);
  fs.writeFileSync(path.join(src.dataDir, 'donations.json'), bundle['donations.json']);
  assert.equal(cli(await createBackup(strict)), 0);
});

test('DR: неполный снимок отклоняется до ротации, проверки и изменения данных', async (t) => {
  const { src, dest, root, usersFile } = fixture(t);
  for (let n = 0; n < 14; n++) await createBackup(src);
  const before = fs.readdirSync(src.backupDir);
  const bad = path.join(root, 'broken.json.gz.enc');
  for (const users of [null, {}, { seq: 0 }, { users: [] }, { seq: 1, users: [1] },
    { seq: -1, users: [] }, { seq: 1, users: [{ id: 2 }] }, { seq: 2, users: [{ id: 2 }, { id: 2 }] }]) {
    const bundle = {};
    if (users) {
      bundle['users.json'] = JSON.stringify(users);
      fs.writeFileSync(usersFile, bundle['users.json']);
    } else {
      fs.unlinkSync(usersFile);
    }
    await assert.rejects(createBackup(src), /users.json/);
    fs.writeFileSync(bad, encryptBackup(zlib.gzipSync(JSON.stringify(bundle)), fs.readFileSync(src.keyFile)));
    assert.throws(() => verifyBackup(bad, dest), /users.json/);
    assert.throws(() => restoreBackup(bad, { ...dest, confirmSeq: 51 }), /users.json/);
    assert.deepEqual(fs.readdirSync(src.backupDir), before);
    assert.equal(fs.existsSync(dest.outDir), false);
  }
});

test('DR: перенос журнала на пустой узел, второе удаление, повторное восстановление и запрет отката', async (t) => {
  const { src, dest, root } = coreFixture(t);
  const archive = await createBackup(src);
  const journal = path.join(src.backupDir, fs.readdirSync(src.backupDir).find(f => f.startsWith('anipulse-deletions-')));
  const live = path.join(root, 'state', 'account-deletions.jsonl');
  const script = path.resolve(__dirname, '../backup.js');
  // Оператор пропустил --require-core. Штатный CLI всё равно закрывает
  // восстановление неполного архива и не разрешает сохранить старые сеансы.
  const legacy = fixture(t);
  const incomplete = await createBackup(legacy.src);
  for (const [file, input, target, flags] of [
    [incomplete, legacy.src, legacy.dest, []],
    [archive, src, dest, ['--no-invalidate-sessions']],
    [archive, src, dest, ['--confirm-seq', '50']],
  ]) {
    const refusal = spawnSync(process.execPath, [script, '--restore', file, '--key-file', input.keyFile,
      '--out-dir', target.outDir, '--deletion-journal', input.deletionJournalFile,
      '--expected-deletion-tip', target.expectedDeletionTip, '--out-deletion-journal', live, ...flags],
    { encoding: 'utf8', windowsHide: true });
    assert.equal(refusal.status, 1);
    assert.equal(fs.existsSync(target.outDir), false);
    assert.equal(fs.existsSync(live), false);
  }
  execFileSync(process.execPath, [script, '--restore', archive, '--key-file', src.keyFile, '--out-dir', dest.outDir,
    '--deletion-journal', journal, '--expected-deletion-tip', dest.expectedDeletionTip, '--out-deletion-journal', live]);
  assert.equal(readAndVerifyDeletionJournal(live).tip, dest.expectedDeletionTip);
  const next = appendDeletionJournalEntry(live, { userId: 2, seqFloor: 55 });
  assert.equal(next.tipSeq, 2);
  assert.throws(() => restoreBackup(archive, { ...dest, outDeletionJournalFile: live }), /regression/);
  assert.throws(() => confirmSeqFloor(dest.outDir, 51, { outDeletionJournalFile: live }), /floor/);
  assert.throws(() => require('./_withdrawal-review.cjs')(dest.outDir, 56, live), /withdrawal_review_required/);
  restoreBackup(archive, { ...dest, deletionJournalFile: live, expectedDeletionTip: next.tip, outDeletionJournalFile: live });
  require('./_withdrawal-review.cjs')(dest.outDir, 56, live);
  const second = await createBackup({ ...src, dataDir: dest.outDir, deletionJournalFile: live });
  const outDir = path.join(root, 'second');
  restoreBackup(second, { ...dest, outDir, deletionJournalFile: live, expectedDeletionTip: next.tip });
  require('./_withdrawal-review.cjs')(outDir, 56);
  assert.equal(readAndVerifyDeletionJournal(path.join(outDir, 'account-deletions.jsonl')).tip, next.tip);
  const db = JSON.parse(fs.readFileSync(path.join(outDir, 'users.json'), 'utf8'));
  assert.deepEqual(db.users.map(u => u.id), [3, 4]);
  assert.equal(db.seq, 56);
  const before = fs.readdirSync(src.backupDir);
  fs.unlinkSync(live);
  await assert.rejects(createBackup({ ...src, deletionJournalFile: live }), /journal/i);
  assert.deepEqual(fs.readdirSync(src.backupDir), before);
});

test('DR: снятие паузы учитывает ранее записанную границу и требует валидную базу', async (t) => {
  const { src, dest } = fixture(t);
  const archive = await createBackup(src);
  restoreBackup(archive, { ...dest, minSeq: 75 });
  const file = path.join(dest.outDir, 'users.json');
  const flag = path.join(dest.outDir, 'registration-paused.flag');
  fs.unlinkSync(file);
  assert.throws(() => confirmSeqFloor(dest.outDir, 76), /users.json/);
  assert.equal(fs.existsSync(file), false);
  fs.copyFileSync(path.join(src.dataDir, 'users.json'), file);
  assert.throws(() => confirmSeqFloor(dest.outDir, 51), /floor/);
  assert.throws(() => restoreBackup(archive, { ...dest, confirmSeq: 51 }), /floor/);
  assert.equal(fs.existsSync(flag), true);
  assert.equal(confirmSeqFloor(dest.outDir, 76).seq, 76);
});

test('DR: для изображений обязателен полный журнал, устаревшие подтверждения не принимаются', async (t) => {
  const { src, dest } = fixture(t);
  await assert.rejects(backupAvatars(src), /avatars directory/);
  fs.mkdirSync(path.join(src.dataDir, 'avatars'));
  for (const name of ['1.img', 'banner_1.img', '2.img']) fs.writeFileSync(path.join(src.dataDir, 'avatars', name), name);
  const archive = await backupAvatars(src);
  for (const expectedDeletionTip of ['', dest.expectedDeletionTip]) {
    assert.throws(() => restoreAvatars(archive, { ...dest, deletionJournalFile: '', expectedDeletionTip }), /deletion-journal/);
  }
  const old = { ...dest, expectedDeletionTip: '', confirmDeletionsCompleteAsOf: '2020-01-01T00:00:00Z' };
  assert.throws(() => restoreAvatars(archive, old), /timestamp/);
  const db = await createBackup(src);
  assert.throws(() => restoreBackup(db, old), /timestamp/);
  assert.equal(fs.existsSync(dest.outDir), false);
  assert.deepEqual(restoreAvatars(archive, dest).restoredFiles, ['2.img']);
});

test('DR: незавершённый платёж или повреждённая ревизия не публикуют снимок, завершённый даёт согласованную пару', async (t) => {
  const { src, dest, usersFile } = fixture(t);
  const state = path.join(src.dataDir, 'snapshot-revision.json');
  for (const raw of ['{', '{}', '{"revision":"one","pending":true}']) {
    fs.writeFileSync(state, raw);
    await assert.rejects(createBackup(src), /revision/i);
    assert.deepEqual(fs.readdirSync(src.backupDir), []);
  }
  fs.writeFileSync(state, '{"revision":"start","pending":false}');
  const read = fs.readFileSync;
  let modified = false;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    const content = read(file, ...args);
    if (file === usersFile && !modified) {
      modified = true;
      const db = JSON.parse(content);
      db.users[3].patronUntil = 123;
      fs.writeFileSync(usersFile, JSON.stringify(db));
      fs.writeFileSync(path.join(src.dataDir, 'donations.json'), '{"operations":{"one":{"userId":4}}}');
      fs.writeFileSync(state, '{"revision":"complete","pending":false}');
    }
    return content;
  });
  const archive = await createBackup(src);
  assert.equal(modified, true);
  restoreBackup(archive, dest);
  assert.equal(JSON.parse(read(path.join(dest.outDir, 'donations.json'))).operations.one.userId, 4);
  assert.equal(JSON.parse(read(path.join(dest.outDir, 'users.json'))).users.find(u => u.id === 4).patronUntil, 123);
});

test('DR: удаление после снимка возвращает выбор отписки и не дублирует отзыв при повторе', async (t) => {
  const { src, dest, usersFile } = fixture(t);
  const db = JSON.parse(fs.readFileSync(usersFile));
  const botLinkRevision = 'a'.repeat(32);
  Object.assign(db.users[1], { telegramId: 7, linked: { vk: '9' }, botLinkRevision });
  Object.assign(db.users[2], { telegramId: 8, botLinkRevision: 'b'.repeat(32) });
  fs.writeFileSync(usersFile, JSON.stringify(db));
  const archive = await createBackup(src);
  const record = (clearManualSubs, deletedAt) => appendDeletionJournalEntry(
    src.deletionJournalFile, { userId: 2, seqFloor: 50, clearManualSubs, deletedAt, botLinkRevision },
  );
  const now = Date.now();
  record(false, now - 4);
  const other = { userId: 3, seqFloor: 50, botLinkRevision: 'b'.repeat(32) };
  appendDeletionJournalEntry(src.deletionJournalFile, { ...other, clearManualSubs: true, deletedAt: now - 3 });
  const event = record(true, now - 2);
  const last = appendDeletionJournalEntry(src.deletionJournalFile, { ...other, clearManualSubs: false, deletedAt: now - 1 });
  for (let n = 0; n < 2; n++) {
    const restored = restoreBackup(archive, { ...dest, expectedDeletionTip: last.tip });
    assert.deepEqual(restored.replayedUserIds, [1, 2, 3]);
    const queue = JSON.parse(fs.readFileSync(path.join(dest.outDir, 'tg-revocations.json')));
    assert.equal(queue.length, 2);
    assert.equal(queue[0].clearManualSubs, true);
    assert.equal(queue[0].createdAt, event.entry.deletedAt);
    assert.equal(queue[0].telegramId, 7);
    assert.equal(queue[0].vkUserId, 9);
    assert.equal(queue[1].clearManualSubs, false);
    assert.equal(queue[1].createdAt, last.entry.deletedAt);
  }
});

test('DR: смена привязки и отсутствие аккаунта в снимке требуют сверки до рассылки', async t => {
  const { src, dest, usersFile } = fixture(t);
  const db = JSON.parse(fs.readFileSync(usersFile));
  Object.assign(db.users[1], { telegramId: 7, botLinkRevision: 'a'.repeat(32) });
  fs.writeFileSync(usersFile, JSON.stringify(db));
  const archive = await createBackup(src);
  const changed = appendDeletionJournalEntry(src.deletionJournalFile, {
    userId: 2, seqFloor: 50, clearManualSubs: true, botLinkRevision: 'b'.repeat(32),
  });
  const r = restoreBackup(archive, { ...dest, expectedDeletionTip: changed.tip });
  assert.equal(r.botReconciliationRequired, true);
  const queue = path.join(dest.outDir, 'tg-revocations.json');
  assert.equal(fs.existsSync(queue), false);
  const unknown = appendDeletionJournalEntry(src.deletionJournalFile, {
    userId: 72, seqFloor: 72, clearManualSubs: true, botLinkRevision: 'c'.repeat(32),
  });
  const fresh = path.join(dest.outDir, 'fresh');
  assert.equal(restoreBackup(archive, { ...dest, outDir: fresh, expectedDeletionTip: unknown.tip })
    .botReconciliationRequired, true);
  const previous = JSON.stringify([{ id: 'old-event', userId: 2 }]);
  fs.writeFileSync(queue, previous);
  assert.throws(() => restoreBackup(archive, { ...dest, expectedDeletionTip: unknown.tip }), /queue requires reconciliation/);
  assert.equal(fs.readFileSync(queue, 'utf8'), previous);
});

test('DR: незакрытая сверка ботов видна в итоге и CLI, повтор не снимает флаг', async (t) => {
  const { src, dest } = coreFixture(t);
  fs.writeFileSync(path.join(src.dataDir, 'users.json'), JSON.stringify({ seq: 50, users: [], lastDeletionEventSeq: 1 }));
  const archive = await createBackup(src);
  const flag = path.join(dest.outDir, 'bot-reconciliation-required.flag');
  assert.equal(restoreBackup(archive, dest).botReconciliationRequired, false);
  fs.writeFileSync(flag, 'pending');
  assert.equal(restoreBackup(archive, dest).botReconciliationRequired, true);
  const result = execFileSync(process.execPath, [path.resolve(__dirname, '../backup.js'),
    '--restore', archive, '--key-file', src.keyFile, '--out-dir', dest.outDir,
    '--deletion-journal', src.deletionJournalFile, '--expected-deletion-tip', dest.expectedDeletionTip],
  { encoding: 'utf8' });
  assert.match(result, /botReconciliationRequired=true/);
  assert.equal(fs.readFileSync(flag, 'utf8'), 'pending');
});

test('DR: после отказа записи нельзя подтвердить частичное восстановление', async (t) => {
  const { src, dest } = fixture(t);
  fs.writeFileSync(path.join(src.dataDir, 'sync.json'), '{"users":{}}');
  const archive = await createBackup(src);
  fs.mkdirSync(path.join(dest.outDir, 'sync.json'), { recursive: true });
  assert.throws(() => restoreBackup(archive, { ...dest, confirmSeq: 51 }));
  assert.throws(() => confirmSeqFloor(dest.outDir, 51), /incomplete restore/);
  fs.rmdirSync(path.join(dest.outDir, 'sync.json'));
  assert.equal(restoreBackup(archive, { ...dest, confirmSeq: 51 }).registrationPaused, false);
});
