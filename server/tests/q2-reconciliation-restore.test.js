'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const zlib = require('node:zlib');
const { appendDeletionJournalEntry } = require('../account-deletion');
const { createBackup, encryptBackup, restoreBackup, verifyBackup } = require('../backup');

const flag = 'bot-reconciliation-required.flag';
const journal = 'account-deletions.jsonl';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-reconciliation-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const keyFile = path.join(root, 'synthetic.key');
  fs.writeFileSync(keyFile, crypto.randomBytes(32));
  const dataDir = path.join(root, 'source');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'users.json'), JSON.stringify({
    seq: 2, users: [{ id: 1, telegramId: 7, botLinkRevision: 'a'.repeat(32) }, { id: 2 }],
  }));
  fs.writeFileSync(path.join(dataDir, 'sync.json'), '{"users":{"2":{"progress":{"qa":42}}}}');
  fs.writeFileSync(path.join(dataDir, 'donations.json'), '{"operations":{},"history":[]}');
  const deletionJournalFile = path.join(dataDir, journal);
  fs.writeFileSync(deletionJournalFile, '');
  const options = { keyFile, requireCore: true };
  const snapshot = dir => createBackup({
    ...options, dataDir: dir, backupDir: path.join(root, 'archives'),
    deletionJournalFile: path.join(dir, journal),
  });
  return { root, dataDir, deletionJournalFile, options, snapshot };
}

test('Q2: повторное восстановление в чистый каталог сохраняет сверку привязок до ручного снятия флага', async t => {
  const { root, dataDir, deletionJournalFile, options, snapshot } = fixture(t);
  const original = await snapshot(dataDir);
  const { tip } = appendDeletionJournalEntry(deletionJournalFile, {
    userId: 1, seqFloor: 2, clearManualSubs: true, botLinkRevision: 'b'.repeat(32),
  });
  const restore = (archive, dir) => restoreBackup(archive, {
    ...options, outDir: dir, outDeletionJournalFile: path.join(dir, journal),
    deletionJournalFile, expectedDeletionTip: tip,
  });
  const first = path.join(root, 'first');
  assert.equal(restore(original, first).botReconciliationRequired, true);
  const readUsers = dir => fs.readFileSync(path.join(dir, 'users.json'), 'utf8');
  await assert.rejects(snapshot(first), /withdrawal_review_required/);
  require('./_withdrawal-review.cjs')(first, 2);
  const before = readUsers(first);
  const secondArchive = await snapshot(first);
  assert.equal(readUsers(first), before);
  assert.deepEqual(verifyBackup(secondArchive, options).files, verifyBackup(original, options).files);
  const second = path.join(root, 'second');
  assert.equal(restore(secondArchive, second).botReconciliationRequired, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(second, flag))), { required: true });
  assert.equal(fs.existsSync(path.join(second, 'tg-revocations.json')), false);
  const users = JSON.parse(readUsers(second));
  assert.deepEqual(users.users.map(u => u.id), [2]);
  assert.equal(users.lastDeletionEventSeq, 1);
  assert.equal(Object.hasOwn(users, 'botReconciliationRequired'), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(second, 'sync.json'))).users, {
    2: { progress: { qa: 42 } },
  });

  // Сверка завершена в учебном каталоге. Очередной снимок не должен вернуть блокировку.
  require('./_withdrawal-review.cjs')(second, 2);
  fs.unlinkSync(path.join(second, flag));
  const cleared = await snapshot(second);
  const third = path.join(root, 'third');
  assert.equal(restore(cleared, third).botReconciliationRequired, false);
  assert.equal(fs.existsSync(path.join(third, flag)), false);
  assert.equal(fs.existsSync(path.join(first, flag)), true);
});

test('Q2: повреждённая отметка сверки в архиве останавливает проверку и восстановление до записи', t => {
  const { root, options, deletionJournalFile } = fixture(t);
  const { tip } = appendDeletionJournalEntry(deletionJournalFile, { userId: 1, seqFloor: 2 });
  const archive = path.join(root, 'invalid.json.gz.enc');
  const outDir = path.join(root, 'target');
  const payload = {
    'users.json': JSON.stringify({ seq: 2, users: [{ id: 2 }], botReconciliationRequired: 'false' }),
    'sync.json': '{"users":{}}',
    'donations.json': '{"operations":{},"history":[]}',
  };
  fs.writeFileSync(archive, encryptBackup(zlib.gzipSync(Buffer.from(JSON.stringify(payload))),
    fs.readFileSync(options.keyFile)));
  assert.throws(() => verifyBackup(archive, options), /botReconciliationRequired/);
  assert.throws(() => restoreBackup(archive, { ...options, outDir, deletionJournalFile, expectedDeletionTip: tip }),
    /botReconciliationRequired/);
  assert.equal(fs.existsSync(outDir), false);
});
