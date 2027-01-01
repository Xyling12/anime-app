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

test('Q2: строгий откат сверяет все слоты и владельцев до завершения повтора удалений', async t => {
  const { src, dest } = coreFixture(t);
  const accounts = { seq: 10, users: [
    { id: 1, familyProfiles: [{ id: 'kid' }, { id: 'second' }] },
    { id: 2, familyProfiles: [{ id: 'kid' }] },
    { id: 10, familyProfiles: [{ id: 'kid' }, { id: 'second' }] },
  ] };
  const slot = n => ({
    progress: { 51: { episode: 3, pos: n } },
    favorites: { 51: { status: 'watching' }, 52: { deleted: true } },
    hiddenContinue: { 53: n }, moments: [{ id: n }], watchSamples: [{ time: n }],
  });
  const sync = { users: {
    1: slot(1), '1::kid': slot(2), '1::old': slot(3), 2: slot(4), '2::kid': slot(5),
    10: slot(6), '10::kid': slot(7), '10::old': slot(8), '1::second': slot(9), '10::second': slot(10),
  }, archivedStats: { count: 8 } };
  const put = (dir, name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data, null, 2));
  put(src.dataDir, 'users.json', accounts);
  put(src.dataDir, 'sync.json', sync);
  const archive = await createBackup(src);
  const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  const { assertRestoreComplete } = require('../backup');
  const rename = fs.renameSync;
  // Имитируем ошибку после удаления, до выпуска подтверждения. Подмена позиции не меняет счётчики.
  const cases = [
    ['sync.json', data => { data.users['10::kid'].progress[51].pos++; }],
    ['sync.json', data => { delete data.users['10::old']; }],
    ['sync.json', data => { data.users['1::old'] = slot(9); }],
    ['sync.json', data => { data.users[2].favorites[52].deleted = false; }],
    ['users.json', data => { data.users.find(u => u.id === 10).familyProfiles = []; }],
    ['users.json', data => { data.users = data.users.filter(u => u.id !== 2); }],
  ];
  for (const [i, [name, change]] of cases.entries()) {
    const outDir = dest.outDir + '-' + i;
    let injected = false;
    const hook = t.mock.method(fs, 'renameSync', function(from, to) {
      rename(from, to);
      if (injected || to !== path.join(outDir, 'sync.json') || Object.hasOwn(read(outDir, 'sync.json').users, '1')) return;
      injected = true;
      const actual = read(outDir, name);
      change(actual);
      put(outDir, name, actual);
    });
    let failure;
    try { restoreBackup(archive, { ...dest, outDir }); }
    catch (err) { failure = err; }
    finally { hook.mock.restore(); }
    assert.equal(injected, true);
    assert.equal(failure?.message, 'restore_replay_mismatch');
    const flag = read(outDir, 'registration-paused.flag');
    assert.equal(flag.restoring, true);
    assert.equal(Object.hasOwn(flag, 'restoreReceipt'), false);
    assert.throws(() => assertRestoreComplete(outDir), /interrupted restore/);
  }
  restoreBackup(archive, dest);
  const expected = structuredClone(sync);
  for (const key of ['1', '1::kid', '1::old', '1::second']) delete expected.users[key];
  assert.deepEqual(read(dest.outDir, 'sync.json'), expected);
  assert.deepEqual(read(dest.outDir, 'users.json').users.map(({ id, familyProfiles }) => ({ id, familyProfiles })),
    accounts.users.slice(1));
  assert.deepEqual(read(src.dataDir, 'sync.json'), sync);
});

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

function imageFixture(t) {
  const { root, src, dest } = coreFixture(t);
  const pictures = path.join(src.dataDir, 'avatars');
  const media = path.join(dest.outDir, 'avatars');
  const flag = path.join(dest.outDir, 'registration-paused.flag');
  const file = path.join(src.dataDir, 'users.json');
  const db = JSON.parse(fs.readFileSync(file));
  Object.assign(db.users[1], { customAvatar: true, customBanner: true });
  fs.writeFileSync(file, JSON.stringify(db));
  fs.mkdirSync(pictures);
  for (const name of ['1.img', 'banner_1.img', '2.img', 'banner_2.img', '3.img', '99.img']) {
    fs.writeFileSync(path.join(pictures, name), 'saved-' + name);
  }
  return { root, src, dest, pictures, media, flag };
}

test('Q2: возврат изображений не заменяет свежий баннер B и не меняет каталог при конфликте', async t => {
  const { src, dest, media } = imageFixture(t);
  const images = await backupAvatars(src);
  fs.mkdirSync(media, { recursive: true });
  const fresh = path.join(media, 'banner_2.img');
  fs.writeFileSync(fresh, 'newer');
  assert.throws(() => restoreAvatars(images, dest), /restore_target_conflict/);
  assert.deepEqual(fs.readdirSync(media), ['banner_2.img']);
  assert.equal(fs.readFileSync(fresh, 'utf8'), 'newer');
  const main = await createBackup(src);
  assert.throws(() => restoreBackup(main, dest), /restore_target_conflict/);
  assert.deepEqual(fs.readdirSync(dest.outDir), ['avatars']);
  assert.equal(fs.readFileSync(fresh, 'utf8'), 'newer');
});

test('Q2: архив изображений не может отступить от уже принятого журнала удалений', async t => {
  const { src, dest, root, media, flag } = imageFixture(t);
  const main = await createBackup(src);
  const images = await backupAvatars(src);
  restoreBackup(main, dest);
  const pause = fs.readFileSync(flag);
  const working = path.join(dest.outDir, 'account-deletions.jsonl');
  fs.unlinkSync(working);
  const empty = path.join(root, 'empty.jsonl');
  fs.writeFileSync(empty, '');
  const old = { ...dest, deletionJournalFile: empty, expectedDeletionTip: readAndVerifyDeletionJournal(empty).tip };
  assert.throws(() => restoreAvatars(images, old), /journal/i);
  assert.throws(() => restoreAvatars(images, dest), /journal/i);
  fs.copyFileSync(src.deletionJournalFile, working);
  const { tip } = appendDeletionJournalEntry(src.deletionJournalFile, { userId: 2, seqFloor: 60 });
  assert.throws(() => restoreAvatars(images, { ...dest, expectedDeletionTip: tip }), /journal/i);
  assert.equal(fs.existsSync(media), false);
  assert.deepEqual(fs.readFileSync(flag), pause);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dest.outDir, 'users.json'))).users.some(u => u.id === 2));
});

test('Q2: к снятию паузы доступны только проверенные аватар и баннер B, повтор без потерь', async t => {
  const { src, dest, media, flag, pictures } = imageFixture(t);
  const confirm = () => require('./_withdrawal-review.cjs')(dest.outDir, 50);
  const main = await createBackup(src);
  const images = await backupAvatars(src);
  fs.unlinkSync(path.join(pictures, 'banner_2.img'));
  const incomplete = await backupAvatars(src);
  restoreBackup(main, dest);
  const pause = fs.readFileSync(flag);
  assert.throws(confirm, /avatar_review_required/);
  assert.throws(() => restoreAvatars(incomplete, dest), /avatar_review_required/);
  assert.equal(fs.existsSync(media), false);
  assert.deepEqual(fs.readFileSync(flag), pause);
  const restored = restoreAvatars(images, dest);
  assert.deepEqual(restored.skippedDeleted.sort(), ['1.img', 'banner_1.img']);
  assert.deepEqual(fs.readdirSync(media).sort(), ['2.img', 'banner_2.img']);
  const banner = path.join(media, 'banner_2.img');
  const original = fs.readFileSync(banner);
  const ok = fs.readFileSync(flag);
  assert.equal(fs.readFileSync(path.join(media, '2.img'), 'utf8'), 'saved-2.img');
  restoreAvatars(images, dest);
  assert.deepEqual(fs.readFileSync(flag), ok);
  fs.writeFileSync(banner, 'changed');
  assert.throws(confirm, /avatar_review_required/);
  assert.throws(() => restoreAvatars(images, dest), /restore_target_conflict/);
  assert.equal(fs.readFileSync(banner, 'utf8'), 'changed');
  assert.deepEqual(fs.readFileSync(flag), ok);
  fs.writeFileSync(banner, original);
  confirm();
  assert.equal(fs.existsSync(flag), false);
  assert.deepEqual(fs.readFileSync(banner), original);
  assert.throws(() => restoreAvatars(images, dest), /restore_target_conflict/);
});

test('Q2: одинаковые имена разных снимков не дают вернуть старый баннер B', async t => {
  const { src, dest, media, flag, pictures } = imageFixture(t);
  const old = await backupAvatars(src);
  const file = path.join(pictures, 'banner_2.img');
  fs.writeFileSync(file, 'active');
  const main = await createBackup(src);
  const current = await backupAvatars(src);
  // CLI возвращает картинки только после базы, даже если в папке пока нет файлов.
  const cli = archive => spawnSync(process.execPath, [require.resolve('../backup'), '--restore-avatars', archive,
    '--out-dir', dest.outDir, '--key-file', src.keyFile, '--deletion-journal', dest.deletionJournalFile,
    '--expected-deletion-tip', dest.expectedDeletionTip], { encoding: 'utf8' });
  assert.equal(cli(old).status, 1);
  assert.equal(fs.existsSync(dest.outDir), false);
  restoreBackup(main, dest);
  const initial = fs.readFileSync(flag);
  assert.throws(() => restoreAvatars(old, dest), /avatar_review_required/);
  assert.match(cli(old).stderr, /avatar_review_required/);
  assert.equal(fs.existsSync(media), false);
  assert.deepEqual(fs.readFileSync(flag), initial);
  assert.equal(cli(current).status, 0);
  for (let i = 0; i < 2; i++) restoreBackup(main, dest);
  for (const dir of [src.dataDir, dest.outDir]) {
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(dir, 'users.json'))), 'backupImageHashes'), false);
  }
  assert.equal(fs.readFileSync(path.join(media, 'banner_2.img'), 'utf8'), 'active');
  const good = fs.readFileSync(flag);
  fs.renameSync(media, media + '-hold');
  assert.throws(() => restoreBackup(main, dest), /avatar_review_required/);
  assert.deepEqual(fs.readFileSync(flag), good);
  fs.renameSync(media + '-hold', media);
  require('./_withdrawal-review.cjs')(dest.outDir, 50);
});

test('Q2: удаление после основного снимка исключает изображения из контрольного списка', async t => {
  const { src, dest, pictures, media } = imageFixture(t);
  const main = await createBackup(src);
  const images = await backupAvatars(src);
  restoreBackup(main, dest);
  restoreAvatars(images, dest);
  const { tip } = appendDeletionJournalEntry(src.deletionJournalFile, { userId: 2, seqFloor: 62 });
  fs.unlinkSync(path.join(pictures, '2.img'));
  const later = await backupAvatars(src);
  const next = { ...dest, expectedDeletionTip: tip };
  restoreBackup(main, next);
  assert.deepEqual(fs.readdirSync(media), []);
  assert.deepEqual(restoreAvatars(later, next).restoredFiles, []);
  require('./_withdrawal-review.cjs')(dest.outDir, 62);
});

function pairedArchives(main) {
  const name = path.basename(main);
  const stamp = name.slice('anipulse-backup-'.length, -'.json.gz.enc'.length);
  return {
    images: path.join(path.dirname(main), 'anipulse-avatars-' + stamp + '.tar.gz.enc'),
    journal: path.join(path.dirname(main), 'anipulse-deletions-' + stamp + '.jsonl.gz.enc'),
  };
}

test('Q2: личная копия ключа проверяет три потока без запуска шлюза и без системного ключа', async t => {
  const { root, src, dest } = imageFixture(t);
  const main = await createBackup({ ...src, snapshotSet: true });
  const { images, journal } = pairedArchives(main);
  const work = path.join(root, 'private work');
  fs.mkdirSync(work, { mode: 0o700 });
  const copy = path.join(root, 'offline.key');
  const other = path.join(root, 'other.key');
  const tip = path.join(root, 'tip');
  fs.writeFileSync(tip, dest.expectedDeletionTip);
  fs.copyFileSync(src.keyFile, copy);
  fs.unlinkSync(src.keyFile);
  fs.writeFileSync(other, crypto.randomBytes(32));
  const otherMain = await createBackup({ ...src, backupDir: path.join(root, 'other'), keyFile: other, snapshotSet: true });
  const otherPair = pairedArchives(otherMain);
  const legacy = path.join(root, 'legacy.json.gz.enc');
  const rawKey = fs.readFileSync(copy);
  const oldBundle = JSON.parse(zlib.gunzipSync(require('../backup').decryptBackup(fs.readFileSync(main), rawKey)));
  const owners = JSON.parse(oldBundle['users.json']);
  delete owners.backupImageHashes;
  oldBundle['users.json'] = JSON.stringify(owners);
  fs.writeFileSync(legacy, encryptBackup(zlib.gzipSync(JSON.stringify(oldBundle)), rawKey));
  const legacyProof = path.join(root, 'legacy-pair');
  const checksum = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(legacyProof, [legacy, images].map(checksum).join('\n'));
  fs.writeFileSync(path.join(src.dataDir, 'avatars', '2.img'), 'updated-image');
  const updatedImages = await backupAvatars({ ...src, backupDir: path.join(root, 'later'), keyFile: copy });
  const args = ['--source', main, '--deletion-journal', journal, '--avatars-archive', images,
    '--tip-file', tip, '--work-dir', work, '--key-file', copy];
  const snapshot = () => [main, journal, images, copy].map(file => fs.readFileSync(file));
  const original = snapshot();
  const script = path.resolve(__dirname, '../../scripts/offline-gateway-check.mjs');
  const guard = path.join(root, 'no-listener.cjs');
  fs.writeFileSync(guard, [
    "const stop = () => { throw new Error('network or child process'); };",
    "require('node:net').Server.prototype.listen = stop;",
    "require('node:net').Socket.prototype.connect = stop;",
    "require('node:child_process').spawn = stop;",
    "require('node:module').syncBuiltinESMExports();",
  ].join('\n'));
  const check = (params, ok = false) => {
    const child = spawnSync(process.execPath, ['--require', guard, script, ...params], {
      encoding: 'utf8', windowsHide: true, cwd: root, timeout: 20000,
      env: { ...process.env, ANIPULSE_BACKUP_KEY_FILE: ok ? other : copy },
    });
    assert.equal(child.status, ok ? 0 : 1);
    assert.equal(child.stderr, '');
    assert.equal(child.stdout.trim(), JSON.stringify({ ok, operation: 'rehearse' }));
    assert.deepEqual(fs.readdirSync(work), []);
  };
  check(args, true);
  const oldArgs = args.map(x => x === main ? legacy : x);
  const withProof = [...oldArgs, '--legacy-pair-file', legacyProof];
  check(args.map(x => x === images ? updatedImages : x));
  check(oldArgs.map(x => x === images ? updatedImages : x));
  check(oldArgs);
  check(withProof, true);
  check(withProof.map(x => x === images ? updatedImages : x));
  check(withProof.map(x => x === legacy ? main : x));
  oldBundle['package.json'] = '{}';
  fs.writeFileSync(legacy, encryptBackup(zlib.gzipSync(JSON.stringify(oldBundle)), rawKey));
  check(withProof);
  fs.writeFileSync(legacyProof, [legacy, images].map(checksum).join('\n'));
  check(withProof, true);
  check(args.slice(0, -2));
  check([...args, '--key-file', copy]);
  check([...args.slice(0, -1), other]);
  for (const [file, replacement] of [[main, otherMain], [journal, otherPair.journal], [images, otherPair.images],
    [journal, src.deletionJournalFile], [work, 'private work'], [work, src.dataDir]]) {
    check(args.map(x => x === file ? replacement : x));
  }
  fs.writeFileSync(tip, '1:' + '0'.repeat(64));
  check(args);
  assert.deepEqual(snapshot(), original);
  assert.equal(fs.existsSync(path.join(src.dataDir, 'registration-paused.flag')), false);
});

test('Q2: комплект фиксирует один баннер для базы и tar, даже если его сменили при публикации', async t => {
  const { src, dest, pictures, media } = imageFixture(t);
  const file = path.join(pictures, 'banner_2.img');
  const link = fs.linkSync;
  const order = [];
  t.mock.method(fs, 'linkSync', function(from, to) {
    if (path.dirname(to) === src.backupDir) {
      order.push(to);
      if (order.length === 1) fs.writeFileSync(file, 'changed-after-capture');
    }
    return link(from, to);
  });
  const main = await createBackup({ ...src, snapshotSet: true });
  const { images, journal } = pairedArchives(main);
  assert.deepEqual(order, [journal, images, main]);
  assert.equal(fs.readFileSync(file, 'utf8'), 'changed-after-capture');
  // В комплект попали только используемые изображения. Сами исходники не трогаем.
  const key = fs.readFileSync(src.keyFile);
  const { decryptBackup, parseTarBuffer } = require('../backup');
  const entries = parseTarBuffer(zlib.gunzipSync(decryptBackup(fs.readFileSync(images), key)));
  assert.deepEqual(entries.map(item => item.name).sort(), ['2.img', 'banner_2.img']);
  assert.ok(fs.existsSync(path.join(pictures, '99.img')));
  const restore = { ...dest, deletionJournalFile: journal };
  restoreBackup(main, restore);
  restoreAvatars(images, restore);
  require('./_withdrawal-review.cjs')(dest.outDir, 50);
  assert.equal(fs.readFileSync(path.join(media, 'banner_2.img'), 'utf8'), 'saved-banner_2.img');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dest.outDir, 'users.json'))).users.some(u => u.id === 1), false);
});

test('Q2: смена ревизии изображения во время чтения повторяет весь снимок, непрерывная смена останавливает его', async t => {
  const { src, dest, pictures, media } = imageFixture(t);
  const file = path.join(pictures, '2.img');
  const users = path.join(src.dataDir, 'users.json');
  const read = fs.readFileSync;
  let changes = 0, continuous = false;
  const hook = t.mock.method(fs, 'readFileSync', function(f, ...args) {
    const data = read(f, ...args);
    if (f === file && (!changes || continuous)) {
      const db = JSON.parse(read(users));
      db.users[1].avatarRev = ++changes;
      fs.writeFileSync(file, 'avatar-' + changes);
      fs.writeFileSync(users, JSON.stringify(db));
    }
    return data;
  });
  const main = await createBackup({ ...src, snapshotSet: true });
  const before = fs.readdirSync(src.backupDir).sort();
  continuous = true;
  await assert.rejects(createBackup({ ...src, snapshotSet: true }), /revision changed/);
  hook.mock.restore();
  assert.deepEqual(fs.readdirSync(src.backupDir).sort(), before);
  restoreBackup(main, dest);
  restoreAvatars(pairedArchives(main).images, dest);
  const db = JSON.parse(fs.readFileSync(path.join(dest.outDir, 'users.json')));
  assert.equal(db.users.find(u => u.id === 2).avatarRev, 1);
  assert.equal(fs.readFileSync(path.join(media, '2.img'), 'utf8'), 'avatar-1');
});

test('Q2: сбой на каждом шаге комплекта не ротирует 14 предыдущих копий, повтор согласует все имена', async t => {
  const { src } = imageFixture(t);
  const create = () => createBackup({ ...src, snapshotSet: true });
  const mains = [];
  for (let i = 0; i < 14; i++) mains.push(await create());
  const before = fs.readdirSync(src.backupDir);
  assert.equal(before.length, 42);
  for (const main of mains) {
    const { images, journal } = pairedArchives(main);
    assert.ok(fs.existsSync(images) && fs.existsSync(journal));
  }
  for (const part of ['deletions', 'avatars', 'backup']) {
    const link = fs.linkSync;
    const failure = t.mock.method(fs, 'linkSync', function(from, to) {
      if (path.basename(to).startsWith('anipulse-' + part + '-')) throw new Error('test interruption');
      return link(from, to);
    });
    await assert.rejects(create(), /test interruption/);
    failure.mock.restore();
    for (const name of before) assert.ok(fs.existsSync(path.join(src.backupDir, name)));
    assert.equal(fs.readdirSync(src.backupDir).filter(n => n.startsWith('anipulse-backup-')).length, 14);
  }
  const main = await create();
  const after = fs.readdirSync(src.backupDir);
  assert.equal(after.length, 42);
  assert.ok(after.includes(path.basename(main)));
  for (const name of after.filter(n => n.startsWith('anipulse-backup-'))) {
    const pair = pairedArchives(path.join(src.backupDir, name));
    assert.ok(fs.existsSync(pair.images) && fs.existsSync(pair.journal));
  }
});

test('Q2: неполный запуск не вытесняет изображения предыдущих пар с разницей меток в секунду', async t => {
  const { src } = imageFixture(t);
  fs.mkdirSync(src.backupDir);
  const old = [];
  for (let day = 1; day <= 14; day++) {
    const stamp = '2020-01-' + String(day).padStart(2, '0') + '_10-30-';
    const main = 'anipulse-backup-' + stamp + '01.json.gz.enc';
    const images = 'anipulse-avatars-' + stamp + '02.tar.gz.enc';
    fs.writeFileSync(path.join(src.backupDir, main), 'old-main');
    fs.writeFileSync(path.join(src.backupDir, images), 'old-images');
    old.push({ main, images });
  }
  fs.writeFileSync(path.join(src.backupDir, 'anipulse-avatars-2021-01-01_10-30-01.tar.gz.enc'), 'partial');
  await createBackup({ ...src, snapshotSet: true });
  const retained = fs.readdirSync(src.backupDir);
  assert.equal(retained.filter(name => name.startsWith('anipulse-avatars-')).length, 14);
  for (const { main, images } of old.slice(1)) {
    assert.ok(retained.includes(main));
    assert.ok(retained.includes(images));
  }
});

test('Q2: удаление без аватара во время упаковки не теряется в журнале снимка', async t => {
  const { src, dest, pictures } = imageFixture(t);
  const read = fs.readFileSync;
  let latest;
  const hook = t.mock.method(fs, 'readFileSync', function(f, ...args) {
    const data = read(f, ...args);
    if (!latest && f === path.join(pictures, 'banner_2.img')) {
      latest = appendDeletionJournalEntry(src.deletionJournalFile, { userId: 3, seqFloor: 60 });
    }
    return data;
  });
  const main = await createBackup({ ...src, snapshotSet: true });
  hook.mock.restore();
  const { images, journal } = pairedArchives(main);
  const opts = { ...dest, expectedDeletionTip: latest.tip, deletionJournalFile: journal };
  restoreBackup(main, opts);
  restoreAvatars(images, opts);
  require('./_withdrawal-review.cjs')(dest.outDir, 60);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest.outDir, 'users.json'))).users.map(u => u.id), [2, 4]);
});

test('Q2: повреждение тега архива картинок не публикует файлы и не меняет паузу', async t => {
  const { root, src, dest, media, flag } = imageFixture(t);
  const main = await createBackup({ ...src, snapshotSet: true });
  const { images } = pairedArchives(main);
  restoreBackup(main, dest);
  const pause = fs.readFileSync(flag);
  const invalid = path.join(root, 'damaged.tar.gz.enc');
  const raw = fs.readFileSync(images);
  raw[12] ^= 1;
  fs.writeFileSync(invalid, raw);
  assert.throws(() => restoreAvatars(invalid, dest));
  assert.equal(fs.existsSync(media), false);
  assert.deepEqual(fs.readFileSync(flag), pause);
  restoreAvatars(images, dest);
  require('./_withdrawal-review.cjs')(dest.outDir, 50);
  assert.equal(fs.readFileSync(path.join(media, '2.img'), 'utf8'), 'saved-2.img');
});

test('Q2: из принятых шифрованных файлов восстанавливаются изображения B и удаление A после обрыва', async t => {
  const { root, src, dest, pictures, media } = imageFixture(t);
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash';
  const deploy = file => path.resolve(__dirname, '../deploy', file).replaceAll('\\', '/');
  const received = path.join(root, 'received');
  const send = () => {
    const command = [
      'function ssh() { exit 91; }',
      'recv="$2"',
      'function local_send() { SSH_ORIGINAL_COMMAND="${!#}" ANIPULSE_BACKUP_RECV_DIR="$PWD/received" bash --noprofile --norc "$recv"; }',
      'ANIPULSE_BACKUP_DIR="$PWD/archives"',
      'ANIPULSE_BACKUP_SYNC_SSH=local_send',
      'source "$1"',
    ].join('\n');
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c', command, 'test',
      deploy('anipulse-backup-sync.sh'), deploy('anipulse-backup-recv.sh')],
      { cwd: root, windowsHide: true, timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
  };
  const main = await createBackup({ ...src, snapshotSet: true });
  const first = pairedArchives(main);
  // Имитируем старую базу до удаления. Следующий комплект сохранит удаление,
  // но не успеет опубликовать новый основной файл.
  const newer = appendDeletionJournalEntry(src.deletionJournalFile, { userId: 3, seqFloor: 60 });
  fs.writeFileSync(path.join(pictures, 'banner_2.img'), 'next-cycle');
  const link = fs.linkSync;
  const fail = t.mock.method(fs, 'linkSync', function(from, to) {
    if (path.basename(to).startsWith('anipulse-backup-')) throw new Error('test interruption');
    return link(from, to);
  });
  await assert.rejects(createBackup({ ...src, snapshotSet: true }), /test interruption/);
  fail.mock.restore();
  // Разводим mtime даже на файловых системах с низкой точностью часов.
  const earlier = new Date(Date.now() - 3000);
  fs.utimesSync(first.journal, earlier, earlier);
  send();
  const names = fs.readdirSync(received).sort();
  assert.equal(names.length, 3);
  assert.ok(names.includes(path.basename(main)) && names.includes(path.basename(first.images)));
  assert.ok(!names.includes(path.basename(first.journal)));
  const mtimes = () => names.map(name => fs.statSync(path.join(received, name)).mtimeMs);
  const before = mtimes();
  send();
  assert.deepEqual(mtimes(), before);
  for (const name of names) {
    assert.deepEqual(fs.readFileSync(path.join(received, name)), fs.readFileSync(path.join(src.backupDir, name)));
  }
  const journal = names.find(name => name.startsWith('anipulse-deletions-'));
  const opts = { ...dest, expectedDeletionTip: newer.tip, deletionJournalFile: path.join(received, journal) };
  restoreBackup(path.join(received, path.basename(main)), opts);
  restoreAvatars(path.join(received, path.basename(first.images)), opts);
  require('./_withdrawal-review.cjs')(dest.outDir, 60);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest.outDir, 'users.json'))).users.map(u => u.id), [2, 4]);
  assert.equal(fs.readFileSync(path.join(media, 'banner_2.img'), 'utf8'), 'saved-banner_2.img');
  assert.deepEqual(fs.readdirSync(media).sort(), ['2.img', 'banner_2.img']);
});

test('Q2: юнит одним вызовом создаёт три зашифрованных архива, без журнала публикации нет', t => {
  const { src } = coreFixture(t);
  const unit = fs.readFileSync(path.join(__dirname, '../deploy/anipulse-backup.service'), 'utf8');
  const commands = [...unit.matchAll(/^ExecStart=\S+ \S+\/backup\.js (.+)$/gm)];
  const run = () => {
    for (const [, args] of commands) {
      const result = spawnSync(process.execPath, [require.resolve('../backup'), ...args.trim().split(/\s+/),
        '--backup-dir', src.backupDir, '--key-file', src.keyFile, '--data-dir', src.dataDir,
        '--deletion-journal', src.deletionJournalFile], { windowsHide: true });
      if (result.status !== 0) return result.status;
    }
    return 0;
  };
  assert.equal(commands.length, 1);
  const journal = fs.readFileSync(src.deletionJournalFile);
  fs.unlinkSync(src.deletionJournalFile);
  assert.equal(run(), 1);
  assert.deepEqual(fs.readdirSync(src.backupDir), []);
  fs.writeFileSync(src.deletionJournalFile, journal);
  assert.equal(run(), 0);
  const names = fs.readdirSync(src.backupDir);
  assert.equal(names.length, 3);
  assert.ok(names.every(name => name.endsWith('.enc')));
});

test('Q2: пропажа или пустой баннер не ротируют последнюю исправную копию', async t => {
  const { src, pictures } = imageFixture(t);
  const main = await createBackup(src);
  const original = fs.readFileSync(main);
  const before = fs.readdirSync(src.backupDir).sort();
  const file = path.join(pictures, 'banner_2.img');
  fs.unlinkSync(file);
  await assert.rejects(createBackup(src), /avatar_review_required/);
  fs.writeFileSync(file, '');
  await assert.rejects(createBackup(src), /avatar_review_required/);
  assert.deepEqual(fs.readdirSync(src.backupDir).sort(), before);
  assert.deepEqual(fs.readFileSync(main), original);
  assert.equal(fs.readFileSync(path.join(pictures, '2.img'), 'utf8'), 'saved-2.img');
});

test('Q2: при обрыве возврата изображений из старой копии нельзя смешать два набора', async t => {
  const { src, dest, media, pictures } = imageFixture(t);
  const main = await createBackup({ ...src, requireCore: false });
  const images = await backupAvatars(src);
  fs.writeFileSync(path.join(pictures, 'banner_2.img'), 'other');
  const alternate = await backupAvatars(src);
  restoreBackup(main, dest);
  const link = fs.linkSync;
  const fail = t.mock.method(fs, 'linkSync', function(from, to) {
    if (to === path.join(media, 'banner_2.img')) throw new Error('test interruption');
    return link(from, to);
  });
  assert.throws(() => restoreAvatars(images, dest), /test interruption/);
  fail.mock.restore();
  assert.deepEqual(fs.readdirSync(media), ['2.img']);
  const confirm = () => require('./_withdrawal-review.cjs')(dest.outDir, 50);
  assert.throws(() => restoreAvatars(alternate, dest), /avatar_review_required/);
  assert.throws(confirm, /avatar_review_required/);
  restoreAvatars(images, dest);
  confirm();
  assert.equal(fs.readFileSync(path.join(media, 'banner_2.img'), 'utf8'), 'saved-banner_2.img');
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
