'use strict';
require('../../scripts/q1-local.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { stopChildAndCleanup } = require('./_cleanup');
const { randomBytes } = require('node:crypto');
const { maintainData, runDaily, archiveContent, readComplaints, pendingComplaint } = require('../data-retention');
const { createBackup, inspectBackup, restoreBackup, verifyBackup } = require('../backup');
const { verifyDeletionJournalText } = require('../account-deletion');

const DAY = 86400000;
const nowMs = Date.parse('2026-01-15T12:00:00Z');
const audits = ['admin-audit.jsonl', 'admin-audit.jsonl.1'];
const lines = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-retention-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dir = path.join(root, 'data');
  fs.mkdirSync(dir);
  const write = (name, value) => fs.writeFileSync(path.join(dir, name),
    typeof value === 'string' ? value : JSON.stringify(value));
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const snapshot = () => Object.fromEntries(fs.readdirSync(dir).map(name => [name, read(name)]));
  return { root, dir, read, write, snapshot };
}

test('Q2: шлюз сохраняет журнал и жалобы в preview, apply очищает их до начала обслуживания', async t => {
  const { buildIsolatedGatewayEnv, verifyOutboundIsolation } = await import('../../scripts/ops-backup-drill.mjs');
  // Вторая запись перейдёт порог 30 дней только при следующем запуске.
  const log = lines([{ ts: Date.now() - 31 * DAY }, { ts: Date.now() - 29.5 * DAY }]);
  const recent = { id: 2, createdAt: Date.now() };
  const reports = { seq: 2, items: [{ id: 1, createdAt: Date.now() - 1096 * DAY }, recent] };
  const start = async mode => {
    const { dir, root, write, read } = fixture(t);
    write(audits[0], log);
    write('reports.json', reports);
    const server = require('node:net').createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, 'localhost', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    const env = buildIsolatedGatewayEnv(dir, port, process.env);
    delete env.ANIPULSE_RETENTION_MODE;
    if (mode) env.ANIPULSE_RETENTION_MODE = mode;
    env.ANIPULSE_DELETION_JOURNAL_FILE = path.join(root, 'journal.jsonl');
    assert.ok(verifyOutboundIsolation(dir, env, require('../backup').EXCLUDED_FILES).ok);
    const clock = mode === 'preview' ? ['--require', require.resolve('./_retention-clock.cjs')] : [];
    const child = spawn(process.execPath, ['--require', require.resolve('../../scripts/q1-local.cjs'), ...clock,
      require.resolve('../gateway')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('gateway_start_timeout')), 15000);
        child.once('error', reject);
        child.once('exit', () => { clearTimeout(timer); reject(new Error('gateway_stopped')); });
        child.stdout.on('data', chunk => {
          output += chunk;
          if (!output.includes('AniPulse gateway')) return;
          if (clock.length && (output.match(/^\[retention\] .*\n/gm) || []).length < 2) return;
          clearTimeout(timer);
          resolve();
        });
      });
      assert.ok(output.includes('"mode":"' + (mode || 'preview') + '"'));
      if (clock.length) {
        const reports = [...output.matchAll(/^\[retention\] (.+)$/gm)].map(m => JSON.parse(m[1]));
        assert.deepEqual(reports.map(r => [r.mode, r.undated, r[audits[0]].removed]),
          [['preview', 0, 1], ['preview', 0, 2]]);
      }
    } finally { await stopChildAndCleanup(child); }
    assert.deepEqual(JSON.parse(read('reports.json')), mode === 'apply' ? { seq: 2, items: [recent] } : reports);
    return read(audits[0]);
  };
  assert.equal(await start(), log);
  assert.equal(await start('preview'), log);
  assert.equal(await start('apply'), log.slice(log.indexOf('\n') + 1));
});

test('Q2: предварительный просмотр, обе части журнала, жалобы и неизменность платежей', t => {
  const { dir, read, write, snapshot } = fixture(t);
  for (const name of audits) write(name, lines([{ ts: nowMs - 30 * DAY, actorId: 7 },
    { ts: nowMs - 30 * DAY + 1, actorId: 8 }]));
  write('reports.json', { seq: 90, items: [{ id: 1, createdAt: nowMs - 1095 * DAY },
    { id: 2, createdAt: nowMs - 1095 * DAY + 1 }] });
  const entry = { at: nowMs - 1095 * DAY, amount: 199, userId: 7 };
  write('donations.json', { operations: { marker: entry }, history: [entry] });
  write('account-deletions.jsonl', 'untouched');
  write('users.json', { seq: 55, users: [{ id: 7, plusUntil: nowMs + DAY }] });
  const before = snapshot();
  const check = maintainData(dir, { nowMs });
  assert.equal(check.mode, 'preview');
  assert.equal(check.undated, 0);
  assert.equal(check.payments.operations.review, 1);
  assert.equal(check.payments.history.review, 1);
  assert.deepEqual(snapshot(), before);
  const applied = maintainData(dir, { nowMs, apply: true });
  assert.deepEqual(applied, { ...check, mode: 'apply' });
  for (const name of audits) {
    assert.equal(JSON.parse(read(name)).actorId, 8);
    assert.equal(applied[name].removed, 1);
  }
  const reports = JSON.parse(read('reports.json'));
  assert.equal(reports.seq, 90);
  assert.deepEqual(reports.items.map(item => item.id), [2]);
  for (const name of ['donations.json', 'account-deletions.jsonl', 'users.json']) assert.equal(read(name), before[name]);
  const after = snapshot();
  maintainData(dir, { nowMs, apply: true });
  assert.deepEqual(snapshot(), after);
});

test('Q2: секунды, неизвестная дата и испорченная кодировка останавливают запись до очистки', t => {
  const { dir, write, snapshot } = fixture(t);
  write(audits[0], lines([{ ts: nowMs - 31 * DAY }]));
  write(audits[1], lines([{ ts: Math.floor(nowMs / 1000) }]));
  write('reports.json', { items: [{ id: 2 }] });
  const before = snapshot();
  assert.equal(maintainData(dir, { nowMs }).undated, 2);
  assert.throws(() => maintainData(dir, { nowMs, apply: true }), /review_required/);
  assert.deepEqual(snapshot(), before);
  const bytes = Buffer.concat([Buffer.from('{"items":[],"x":"'), Buffer.from([255]), Buffer.from('"}')]);
  const file = path.join(dir, 'reports.json');
  fs.writeFileSync(file, bytes);
  assert.throws(() => maintainData(dir, { nowMs, apply: true }), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
  assert.throws(() => readComplaints(dir), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('Q2: решение применяется только к актуальной жалобе, не возвращая старую связь и соседние строки', t => {
  const { dir, write } = fixture(t);
  const action = { name: 'remove', state: 'processing', startedAt: nowMs };
  const old = { id: 1, reporterId: 7, status: 'open', action };
  const fresh = { ...old, reporterId: null };
  write('reports.json', { seq: 3, items: [fresh, { id: 3 }] });
  const current = readComplaints(dir);
  const match = pendingComplaint(current, old);
  assert.equal(match.reporterId, null);
  match.status = 'resolved';
  assert.deepEqual(current.items, [{ ...fresh, status: 'resolved' }, { id: 3 }]);
  assert.equal(pendingComplaint(current, old), null);
  assert.equal(pendingComplaint({ items: [] }, old), null);
  assert.equal(pendingComplaint({ items: [{ ...fresh, action: { ...action, startedAt: nowMs + 1 } }] }, old), null);
});

test('Q2: повреждённый архив журнала не приводит к частичной очистке и утечке полей в отчёт', t => {
  const { dir, write, snapshot } = fixture(t);
  write(audits[0], lines([{ ts: Date.UTC(2020, 0, 1) }]));
  write(audits[1], 'bad-qa-fixture');
  const before = snapshot();
  const events = [];
  const log = { info: (...args) => events.push(args), error: (...args) => events.push(args) };
  assert.equal(runDaily(dir, 'apply', log), null);
  assert.equal(runDaily(dir, 'invalid', log), null);
  assert.equal(events.length, 2);
  assert.doesNotMatch(JSON.stringify(events), /bad-qa-fixture/);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => archiveContent(audits[0], '{"ts":null}', nowMs), /review_required/);
});

test('Q2: автономный CLI только для чтения и только агрегаты', t => {
  const { dir, write, snapshot } = fixture(t);
  write(audits[0], lines([{ ts: Date.UTC(2020, 0, 1), action: 'qa-sensitive-action' }]));
  const before = snapshot();
  const run = flag => spawnSync(process.execPath, [require.resolve('../data-retention'), flag, dir],
    { encoding: 'utf8', windowsHide: true });
  const result = run('--preview');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /"removed":1/);
  assert.doesNotMatch(result.stdout + result.stderr, /qa-sensitive-action/);
  assert.equal(run('--apply').status, 2);
  assert.deepEqual(snapshot(), before);
});

test('Q2: архив с очисткой и восстановление прежнего снимка не возвращают истёкшие записи', async t => {
  const { dir, root, write, snapshot } = fixture(t);
  const now = Date.now();
  const keyFile = path.join(root, 'fixture.key');
  fs.writeFileSync(keyFile, randomBytes(32));
  const journal = path.join(dir, 'account-deletions.jsonl');
  write('account-deletions.jsonl', '');
  write('users.json', { seq: 1, users: [{ id: 1, nick: 'Fixture' }] });
  write('reports.json', { seq: 2, items: [{ id: 1, createdAt: now - 1100 * DAY }, { id: 2, createdAt: now }] });
  for (const name of audits) write(name, lines([{ ts: now - 31 * DAY }, { ts: now }]));
  write('bug-reports.jsonl', lines([95, 31, 2].map(days => ({
    ts: new Date(now - days * DAY).toISOString(), text: 'fixture', contact: 'qa-contact', userId: 1,
  }))));
  const before = snapshot();
  const make = retentionMode => createBackup({ dataDir: dir, keyFile, backupDir: path.join(root, retentionMode),
    deletionJournalFile: journal, retentionMode });
  await assert.rejects(make('aply'), /invalid_retention_mode/);
  assert.equal(fs.existsSync(path.join(root, 'aply')), false);
  const original = await make('preview');
  const filtered = await make('apply');
  assert.deepEqual(snapshot(), before);
  const check = target => {
    const read = file => fs.readFileSync(path.join(target, file), 'utf8');
    assert.deepEqual(JSON.parse(read('reports.json')).items.map(v => v.id), [2]);
    for (const name of audits) assert.deepEqual(JSON.parse(read(name)), { ts: now });
    const data = read('bug-reports.jsonl').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(data.length, 2);
    assert.equal(data[0].userId, null);
    assert.equal(data[0].contact, '');
    assert.equal(data[1].userId, 1);
    assert.equal(data[1].contact, 'qa-contact');
  };
  const clean = path.join(root, 'inspected');
  inspectBackup(filtered, { outDir: clean, keyFile });
  check(clean);
  const outDir = path.join(root, 'restored');
  restoreBackup(original, { outDir, keyFile, deletionJournalFile: journal,
    expectedDeletionTip: verifyDeletionJournalText('').tip });
  check(outDir);
  assert.equal(verifyBackup(original, { keyFile }).ok, true);
  write(audits[1], lines([{ ts: Math.floor(now / 1000) }]));
  const legacy = await make('preview');
  assert.throws(() => verifyBackup(legacy, { keyFile }), /review_required/);
  const target = path.join(root, 'not-restorable');
  assert.throws(() => restoreBackup(legacy, { outDir: target, keyFile, deletionJournalFile: journal,
    expectedDeletionTip: verifyDeletionJournalText('').tip }), /review_required/);
  assert.equal(fs.existsSync(target), false);
});
