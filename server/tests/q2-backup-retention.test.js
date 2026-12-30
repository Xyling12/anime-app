'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { createBackup, backupAvatars } = require('../backup');
const { appendDeletionJournalEntry } = require('../account-deletion');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-retention-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'archive with spaces');
  fs.mkdirSync(path.join(dataDir, 'avatars'), { recursive: true });
  fs.mkdirSync(backupDir);
  const deletionJournalFile = path.join(dataDir, 'account-deletions.jsonl');
  fs.writeFileSync(deletionJournalFile, '');
  fs.writeFileSync(path.join(dataDir, 'users.json'), '{"seq":1,"users":[{"id":1}]}');
  return { dataDir, backupDir, deletionJournalFile, allowUnencrypted: true, keyFile: null };
}

function addForeignFiles({ backupDir, dataDir }) {
  const files = ['anipulse-backup-2024-02-31_01-00.json.gz.enc', 'anipulse-backup-notes.json.gz.enc'];
  for (const name of files) fs.writeFileSync(path.join(backupDir, name), 'foreign');
  const link = path.join(backupDir, 'anipulse-backup-2000-01-01_01-00.json.gz.enc');
  // Junction работает в Windows без разрешения на создание файловой символьной ссылки.
  if (process.platform === 'win32') fs.symlinkSync(dataDir, link, 'junction');
  else fs.symlinkSync(path.join(dataDir, 'users.json'), link);
  return () => {
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    for (const name of files) assert.equal(fs.readFileSync(path.join(backupDir, name), 'utf8'), 'foreign');
  };
}

function seed(backupDir, stream, extension) {
  const names = ['2001-01-01_03-12', '2001-01-02_03-12-00-eeee', '2001-01-02_03-12-00-aaaa'];
  for (let day = 3; day <= 14; day++) names.push('2001-01-' + String(day).padStart(2, '0') + '_03-12-59');
  return names.map((stamp, i) => {
    const file = path.join(backupDir, 'anipulse-' + stream + '-' + stamp + extension);
    fs.writeFileSync(file, zlib.gzipSync(''));
    // Самый ранний архив был скопирован последним, одинаковые UTC различаются только долями секунды.
    const mtime = i === 0 ? 1900000000 : 1600000000 + i / 100;
    fs.utimesSync(file, mtime, mtime);
    return file;
  });
}

function assertRetention(files) {
  assert.deepEqual(files.map(file => fs.existsSync(file)), files.map((_, i) => i >= 2));
}

test('Q2: все три потока на основном сервере ранжируются по UTC, затем по mtime', async (t) => {
  const context = fixture(t);
  const checkForeign = addForeignFiles(context);
  const main = seed(context.backupDir, 'backup', '.json.gz');
  const journal = seed(context.backupDir, 'deletions', '.jsonl.gz');
  const images = seed(context.backupDir, 'avatars', '.tar.gz');
  assert.ok(fs.existsSync(await createBackup(context)));
  assert.ok(fs.existsSync(await backupAvatars(context)));
  for (const files of [main, journal, images]) assertRetention(files);
  checkForeign();
});

test('Q2: повторное копирование старого журнала не маскирует потерю новых удалений', async (t) => {
  const context = fixture(t);
  const { backupDir, deletionJournalFile } = context;
  const old = path.join(backupDir, 'anipulse-deletions-2001-01-02_03-12.jsonl.gz');
  const fresh = path.join(backupDir, 'anipulse-deletions-2001-01-02_03-12-01.jsonl.gz');
  fs.writeFileSync(old, zlib.gzipSync(''));
  appendDeletionJournalEntry(deletionJournalFile, { userId: 2, seqFloor: 2 });
  fs.writeFileSync(fresh, zlib.gzipSync(fs.readFileSync(deletionJournalFile)));
  fs.utimesSync(fresh, 1600000000, 1600000000);
  fs.writeFileSync(deletionJournalFile, '');
  await assert.rejects(createBackup(context), /Deletion journal regression/);
  assert.equal(fs.readdirSync(backupDir).length, 2);
});

test('Q2: вместо каталога архивов нельзя подставить ссылку на каталог данных', async (t) => {
  const context = fixture(t);
  const link = path.join(context.backupDir, 'linked');
  fs.symlinkSync(context.dataDir, link, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = { ...context, backupDir: link + path.sep };
  const before = fs.readdirSync(context.dataDir);
  await assert.rejects(createBackup(linked), /Invalid backup directory/);
  await assert.rejects(backupAvatars(linked), /Invalid backup directory/);
  assert.deepEqual(fs.readdirSync(context.dataDir), before);
});

const bash = (process.platform === 'win32'
  ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe']
  : ['/bin/bash']).find(file => fs.existsSync(file));
const shellPath = file => file.replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase()).replace(/\\/g, '/');

function receive(dir, name, input) {
  const digest = crypto.createHash('sha256').update(input).digest('hex');
  return spawnSync(bash, [shellPath(path.resolve(__dirname, '../deploy/anipulse-backup-recv.sh'))], {
    input, encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: {
      ...process.env, ANIPULSE_BACKUP_RECV_DIR: shellPath(dir),
      SSH_ORIGINAL_COMMAND: [name, Buffer.byteLength(input), digest].join(' '),
    },
  });
}

test('Q2: повторная доставка не меняет mtime, конфликт не повреждает исходный архив', {
  skip: !bash && 'Нет Git Bash или Bash',
}, (t) => {
  const { backupDir } = fixture(t);
  const name = 'anipulse-avatars-2024-02-29_01-02.tar.gz.enc';
  const file = path.join(backupDir, name);
  const first = receive(backupDir, name, 'fixture');
  assert.equal(first.status, 0, first.stderr);
  fs.utimesSync(file, 1600000000, 1600000000);
  const again = receive(backupDir, name, 'fixture');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.statSync(file).mtimeMs, 1600000000000);
  const other = receive(backupDir, name, 'other');
  assert.equal(other.status, 1, other.stderr);
  assert.doesNotMatch(other.stdout, /^OK/m);
  assert.equal(fs.readFileSync(file, 'utf8'), 'fixture');
  assert.deepEqual(fs.readdirSync(backupDir), [name]);
});

test('Q2: DE отклоняет вытесненный архив, не удаляет ссылки и чужие файлы', {
  skip: !bash && 'Нет Git Bash или Bash',
}, (t) => {
  const context = fixture(t);
  const { backupDir } = context;
  const checkForeign = addForeignFiles(context);
  const files = seed(backupDir, 'backup', '.json.gz.enc');
  const name = 'anipulse-backup-2024-02-28_01-02-03-abcd.json.gz.enc';
  const current = receive(backupDir, name, 'current');
  assert.equal(current.status, 0, current.stderr);
  assertRetention(files);
  const before = fs.readdirSync(backupDir);
  for (const stamp of ['2000-01-02_00-00', '2023-02-29_00-00', '2000-01-01_01-00']) {
    const stale = receive(backupDir, 'anipulse-backup-' + stamp + '.json.gz.enc', 'old');
    assert.equal(stale.status, 1, stale.stderr);
    assert.doesNotMatch(stale.stdout, /^OK/m);
  }
  assert.deepEqual(fs.readdirSync(backupDir), before);
  assert.equal(fs.readFileSync(path.join(backupDir, name), 'utf8'), 'current');
  checkForeign();
});
