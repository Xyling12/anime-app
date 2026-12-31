const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appendDeletionJournalEntry, createDeletionNotifier } = require('../account-deletion');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Q2-B3: повтор доставки после рестарта, подтверждение только после успеха и запрет отката', async t => {
  const dir = sandbox(t);
  const journalFile = path.join(dir, 'deletions.jsonl');
  const receiptFile = path.join(dir, 'receipt.json');
  const first = appendDeletionJournalEntry(journalFile, { userId: 7 });
  const firstText = fs.readFileSync(journalFile);
  const calls = [];
  const start = () => createDeletionNotifier({
    journalFile, receiptFile,
    send: async tip => { calls.push(tip); return calls.length > 1; },
  });
  assert.equal(await start()(), false);
  assert.equal(fs.existsSync(receiptFile), false);
  const retry = start();
  await Promise.all([retry(), retry()]);
  assert.equal(await start()(), true);
  const second = appendDeletionJournalEntry(journalFile, { userId: 9 });
  assert.equal(await retry(), true);
  assert.deepEqual(calls, [first.tip, first.tip, second.tip]);
  fs.writeFileSync(journalFile, firstText);
  await assert.rejects(retry(), /diverged/);
  fs.unlinkSync(journalFile);
  await assert.rejects(retry(), /unavailable/);
  assert.equal(calls.length, 3);
});

function delivery(t) {
  const dir = sandbox(t);
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash';
  const script = path.resolve(__dirname, '../deploy/anipulse-backup-sync.sh').replaceAll('\\', '/');
  const send = (failStream = '') => {
    const command = [
      'function ssh() { exit 91; }',
      'function sleep() { :; }',
      'function fake_send() { cat >/dev/null; echo "${!#}" >>sent; [[ "${!#}" != "$fail_stream "* ]]; }',
      'fail_stream="$2"',
      'ANIPULSE_BACKUP_DIR="$PWD"',
      'ANIPULSE_BACKUP_SYNC_SSH=fake_send',
      'source "$1"',
    ].join('\n');
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c', command, 'test', script, failStream],
      { cwd: dir, windowsHide: true, timeout: 15000 });
    assert.ifError(result.error);
    return result.status;
  };
  const sent = path.join(dir, 'sent');
  const attempts = () => fs.readFileSync(sent, 'utf8').trim().split(/\r?\n/).map(line => line.split(' ')[0]);
  return { dir, send, sent, attempts };
}

test('Q2-B6: передача трёх свежих потоков, неполный или устаревший комплект не отправляется', t => {
  const { dir, send, sent, attempts } = delivery(t);
  const { formatDate } = require('../backup');
  const stamp = formatDate(new Date(Date.now() - 30000));
  const main = 'anipulse-backup-' + stamp + '.json.gz.enc';
  const journal = 'anipulse-deletions-' + stamp + '.jsonl.gz.enc';
  const avatars = 'anipulse-avatars-' + stamp + '.tar.gz.enc';
  for (const name of [main, avatars]) fs.writeFileSync(path.join(dir, name), 'test');
  assert.equal(send(), 1);
  assert.equal(fs.existsSync(sent), false);
  fs.writeFileSync(path.join(dir, journal), 'test');
  for (const name of [main, avatars, journal]) {
    const file = path.join(dir, name);
    fs.utimesSync(file, 1000, 1000);
    assert.equal(send(), 1);
    assert.equal(fs.existsSync(sent), false);
    fs.utimesSync(file, new Date(), new Date());
  }
  // Старый архив, скопированный сейчас, не должен ни пройти проверку,
  // ни вытеснить действительно свежий файл с более ранним mtime.
  const current = path.join(dir, avatars);
  for (const delay of [86400, 3600]) {
    const previous = path.join(dir, avatars.replace(stamp, formatDate(new Date(Date.now() - delay * 1000))));
    fs.renameSync(current, previous);
    fs.utimesSync(previous, new Date(), new Date());
    assert.equal(send(), 1);
    assert.equal(fs.existsSync(sent), false);
    fs.writeFileSync(current, 'test');
    const earlier = new Date(Date.now() - 5000);
    fs.utimesSync(current, earlier, earlier);
  }
  const secondJournal = journal.replace('.jsonl', '-abcd.jsonl');
  const first = path.join(dir, journal);
  const second = path.join(dir, secondJournal);
  fs.writeFileSync(second, 'new');
  const tick = Math.floor(Date.now() / 1000) - 2;
  for (const file of [first, second]) fs.utimesSync(file, tick, tick);
  assert.equal(send(), 1);
  assert.equal(fs.existsSync(sent), false);
  fs.utimesSync(second, tick + 0.4, tick + 0.4);
  assert.equal(send(), 0);
  assert.deepEqual(attempts(), [secondJournal, avatars, main]);
});

test('Q2: изображения другого запуска в ту же секунду или позже не заменяют отсутствующую пару', t => {
  const { dir, send, sent } = delivery(t);
  const { formatDate } = require('../backup');
  const stamp = formatDate(new Date(Date.now() - 30000));
  const newer = formatDate(new Date(Date.now() - 10000));
  fs.writeFileSync(path.join(dir, 'anipulse-backup-' + stamp + '-abcd.json.gz.enc'), 'main');
  fs.writeFileSync(path.join(dir, 'anipulse-deletions-' + newer + '.jsonl.gz.enc'), 'journal');
  for (const id of [stamp + '-ffff', stamp, newer]) {
    const wrong = path.join(dir, 'anipulse-avatars-' + id + '.tar.gz.enc');
    fs.writeFileSync(wrong, 'other');
    assert.equal(send(), 1);
    assert.equal(fs.existsSync(sent), false);
    fs.unlinkSync(wrong);
  }
});

test('Q2: при повторной доставке берём свои изображения и самый свежий журнал', t => {
  const { dir, send, sent, attempts } = delivery(t);
  const { formatDate } = require('../backup');
  const stamp = formatDate(new Date(Date.now() - 30000));
  const newer = formatDate(new Date(Date.now() - 10000));
  const main = 'anipulse-backup-' + stamp + '-abcd.json.gz.enc';
  const olderMain = 'anipulse-backup-' + stamp + '.json.gz.enc';
  const avatars = 'anipulse-avatars-' + stamp + '-abcd.tar.gz.enc';
  const journal = 'anipulse-deletions-' + newer + '.jsonl.gz.enc';
  const tick = Math.floor(Date.now() / 1000) - 5;
  for (const name of [main, olderMain, avatars, journal,
    'anipulse-deletions-' + stamp + '-abcd.jsonl.gz.enc',
    'anipulse-avatars-' + stamp + '.tar.gz.enc', 'anipulse-avatars-' + newer + '.tar.gz.enc']) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, 'fixture');
    fs.utimesSync(file, tick, tick);
  }
  // Два основных снимка с одинаковыми временем создания и mtime неразличимы.
  assert.equal(send(), 1);
  assert.equal(fs.existsSync(sent), false);
  fs.utimesSync(path.join(dir, main), tick + 1, tick + 1);
  assert.equal(send(avatars), 1);
  assert.deepEqual(attempts(), [journal, avatars, avatars, avatars]);
  assert.equal(send(), 0);
  assert.deepEqual(attempts(), [journal, avatars, avatars, avatars, journal, avatars, main]);
});
