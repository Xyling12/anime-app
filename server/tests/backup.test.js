'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const {
  createBackup,
  backupAvatars,
  restoreAvatars,
  encryptBackup,
  decryptBackup,
  verifyBackup,
  inspectBackup,
  restoreBackup,
  confirmSeqFloor,
  formatDate,
  createTarBuffer,
  INCLUDED_DATA_FILES,
  LEGACY_SKIPPABLE_FILES,
  EXCLUDED_FILES,
} = require('../backup');

function emptyJournal(dir) {
  const deletionJournalFile = path.join(dir, 'empty-journal.jsonl');
  fs.writeFileSync(deletionJournalFile, '');
  return { deletionJournalFile, expectedDeletionTip: require('../account-deletion').verifyDeletionJournalText('').tip };
}

const backupScript = path.resolve(__dirname, '..', 'backup.js');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('createBackup fails closed when ANIPULSE_BACKUP_KEY_FILE is missing unless allowUnencrypted is set', async () => {
  const dataDir = mkTmp('anipulse-bk-failclosed-data-');
  const backupDir = mkTmp('anipulse-bk-failclosed-out-');
  try {
    fs.writeFileSync(path.join(dataDir, 'users.json'), '{"seq":0,"users":[]}');
    await assert.rejects(
      createBackup({ dataDir, backupDir, keyFile: '' }),
      /ANIPULSE_BACKUP_KEY_FILE is required/,
    );
    const plain = await createBackup({ dataDir, backupDir, keyFile: null, allowUnencrypted: true });
    assert.ok(plain && plain.endsWith('.json.gz'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
});

test('createBackup uses strict INCLUDED_DATA_FILES allowlist (includes jsonl, excludes package/version/secrets)', async () => {
  const dataDir = mkTmp('anipulse-bk-allow-data-');
  const backupDir = mkTmp('anipulse-bk-allow-out-');
  const restoreDir = mkTmp('anipulse-bk-allow-restore-');
  try {
    fs.writeFileSync(path.join(dataDir, 'users.json'), JSON.stringify({ seq: 1, users: [{ id: 1, nick: 'Alice' }] }));
    fs.writeFileSync(path.join(dataDir, 'announcements.json'), JSON.stringify({ active: null, history: [] }));
    const currentBug = JSON.stringify({ id: 'b1', text: 'crash', ts: new Date().toISOString() });
    fs.writeFileSync(path.join(dataDir, 'bug-reports.jsonl'), currentBug + '\n');
    fs.writeFileSync(path.join(dataDir, 'admin-audit.jsonl'), JSON.stringify({ ts: Date.now(), action: 'ban' }) + '\n');
    const previousAudit = JSON.stringify({ ts: Date.now() - 86400000, action: 'old_ban' });
    fs.writeFileSync(path.join(dataDir, 'admin-audit.jsonl.1'), previousAudit + '\n');
    // Файлы, которых НЕ должно быть в бэкапе
    fs.writeFileSync(path.join(dataDir, 'package.json'), '{"name":"server"}');
    fs.writeFileSync(path.join(dataDir, 'app-version.json'), '{"versionCode":41}');
    fs.writeFileSync(path.join(dataDir, 'random-temp.json'), '{"junk":true}');
    const { appendDeletionJournalEntry } = require('../account-deletion');
    for (const secretFile of EXCLUDED_FILES) {
      if (secretFile === 'registration-paused.flag') {
        fs.writeFileSync(path.join(dataDir, secretFile), JSON.stringify({ seqFloor: 1 }));
        continue;
      }
      if (secretFile === 'account-deletions.jsonl') {
        appendDeletionJournalEntry(path.join(dataDir, secretFile), { userId: 99, deletedAt: 1700000000000, seqFloor: 99, source: 'self_delete' });
      } else {
        fs.writeFileSync(path.join(dataDir, secretFile), `secret-${secretFile}`);
      }
    }

    const key = crypto.randomBytes(32);
    const keyFile = path.join(backupDir, 'backup.key');
    fs.writeFileSync(keyFile, key);

    const pendingFile = path.join(dataDir, 'sync.pending.json');
    fs.writeFileSync(pendingFile, '[]');
    await assert.rejects(createBackup({ dataDir, backupDir, keyFile }), /Uncheckpointed sync changes/);
    fs.unlinkSync(pendingFile);
    const encPath = await createBackup({ dataDir, backupDir, keyFile });
    assert.ok(encPath && encPath.endsWith('.json.gz.enc'));

    const verified = verifyBackup(encPath, { keyFile });
    assert.equal(verified.ok, true);
    assert.equal(verified.encrypted, true);
    assert.deepEqual(
      verified.files.slice().sort(),
      ['admin-audit.jsonl', 'admin-audit.jsonl.1', 'announcements.json', 'bug-reports.jsonl', 'users.json'],
    );
    assert.equal(verified.files.includes('package.json'), false);
    assert.equal(verified.files.includes('app-version.json'), false);
    assert.equal(verified.files.includes('random-temp.json'), false);
    for (const s of EXCLUDED_FILES) {
      assert.equal(verified.files.includes(s), false, s);
    }

    // Fail-closed: без --deletion-journal restoreBackup падает ДО создания outDir
    const failClosedDir = path.join(restoreDir, 'must-not-exist');
    assert.throws(
      () => restoreBackup(encPath, { keyFile, outDir: failClosedDir }),
      /Fail-closed DR restore requires --deletion-journal/,
    );
    assert.equal(fs.existsSync(failClosedDir), false);

    // Снимок не может наследовать незаписанные данные другой базы с теми же ID.
    for (const name of ['sync.pending.json', 'sync.pending.json.writing', 'sync.json.writing']) {
      const outDir = path.join(restoreDir, 'foreign-' + name);
      fs.mkdirSync(outDir);
      fs.writeFileSync(path.join(outDir, name), '[]');
      assert.throws(() => restoreBackup(encPath, { keyFile, outDir, ...emptyJournal(dataDir) }),
        /restore_target_conflict/);
      assert.deepEqual(fs.readdirSync(outDir), [name]);
    }
    const restored = restoreBackup(encPath, { keyFile, outDir: restoreDir, ...emptyJournal(dataDir), confirmSeq: 1 });
    assert.equal(restored.ok, true);
    assert.equal(restored.registrationPaused, false);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(restoreDir, 'users.json'), 'utf8')).users[0].nick,
      'Alice',
    );
    assert.equal(
      fs.readFileSync(path.join(restoreDir, 'bug-reports.jsonl'), 'utf8').trim(),
      currentBug,
    );
    assert.equal(
      fs.readFileSync(path.join(restoreDir, 'admin-audit.jsonl.1'), 'utf8').trim(),
      previousAudit,
    );
    assert.equal(fs.existsSync(path.join(restoreDir, 'package.json')), false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(restoreDir, { recursive: true, force: true });
  }
});

test('verifyBackup and restoreBackup reject tampered ciphertext, wrong key, and path traversal payloads', () => {
  const dir = mkTmp('anipulse-bk-tamper-');
  const outDir = path.join(dir, 'restore');
  try {
    const key = crypto.randomBytes(32);
    const wrongKey = crypto.randomBytes(32);
    const keyFile = path.join(dir, 'good.key');
    const wrongKeyFile = path.join(dir, 'wrong.key');
    fs.writeFileSync(keyFile, key.toString('hex'));
    fs.writeFileSync(wrongKeyFile, wrongKey);

    const payload = zlib.gzipSync(Buffer.from(JSON.stringify({ 'users.json': '{"seq":0,"users":[]}' }), 'utf8'));
    const encrypted = encryptBackup(payload, key);
    assert.deepEqual(decryptBackup(encrypted, key), payload);

    const encFile = path.join(dir, 'good.json.gz.enc');
    fs.writeFileSync(encFile, encrypted);
    assert.equal(verifyBackup(encFile, { keyFile }).ok, true);
    assert.throws(() => verifyBackup(encFile, { keyFile: wrongKeyFile }));

    // Порча 1 байта шифротекста ломает GCM auth tag
    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] ^= 0xff;
    const tamperedFile = path.join(dir, 'tampered.json.gz.enc');
    fs.writeFileSync(tamperedFile, tampered);
    assert.throws(() => verifyBackup(tamperedFile, { keyFile }));

    // Path traversal, запрещённые секреты и неизвестные файлы в архиве отклоняются ДО записи на диск
    for (const badName of ['../escape.json', 'sub/users.json', 'sub\\users.json', 'a\0b.json', 'smtp.json', 'auth-secret', 'unknown-extra.json']) {
      const evilPayload = zlib.gzipSync(Buffer.from(JSON.stringify({
        'users.json': '{"seq":0,"users":[]}',
        [badName]: '{"pwn":1}',
      }), 'utf8'));
      const evilFile = path.join(dir, 'evil.json.gz.enc');
      fs.writeFileSync(evilFile, encryptBackup(evilPayload, key));
      assert.throws(() => verifyBackup(evilFile, { keyFile }), /Disallowed or unsafe entry/);
      assert.throws(() => restoreBackup(evilFile, { keyFile, outDir }), /unsafe or disallowed entry/);
      assert.equal(fs.existsSync(outDir), false, `outDir must not be created on bad entry ${badName}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyBackup and restoreBackup safely skip legacy metadata files while still rejecting secrets/traversal', () => {
  const dir = mkTmp('anipulse-bk-legacy-');
  const outDir = path.join(dir, 'restored');
  const mixedOutDir = path.join(dir, 'restored-mixed');
  try {
    const key = crypto.randomBytes(32);
    const keyFile = path.join(dir, 'backup.key');
    fs.writeFileSync(keyFile, key);

    const legacyBundle = {
      'users.json': JSON.stringify({ seq: 1, users: [{ id: 1, nick: 'LegacyUser' }] }),
      'bug-reports.jsonl': JSON.stringify({ id: 'b1', text: 'old', ts: new Date().toISOString() }) + '\n',
      'package.json': '{"name":"anipulse-server"}',
      'package-lock.json': '{"lockfileVersion":3}',
      'app-version.json': '{"versionCode":40}',
      'kodik-status.json': '{"ok":true}',
    };
    const legacyEnc = path.join(dir, 'legacy.json.gz.enc');
    fs.writeFileSync(legacyEnc, encryptBackup(zlib.gzipSync(Buffer.from(JSON.stringify(legacyBundle), 'utf8')), key));

    const verified = verifyBackup(legacyEnc, { keyFile });
    assert.equal(verified.ok, true);
    assert.deepEqual(verified.files.slice().sort(), ['bug-reports.jsonl', 'users.json']);
    assert.deepEqual(verified.skipped.slice().sort(), [...LEGACY_SKIPPABLE_FILES].sort());

    const restored = restoreBackup(legacyEnc, { keyFile, outDir, ...emptyJournal(dir) });
    assert.equal(restored.ok, true);
    assert.deepEqual(restored.restoredFiles.slice().sort(), ['bug-reports.jsonl', 'users.json']);
    assert.deepEqual(restored.skipped.slice().sort(), [...LEGACY_SKIPPABLE_FILES].sort());
    assert.equal(JSON.parse(fs.readFileSync(path.join(outDir, 'users.json'), 'utf8')).users[0].nick, 'LegacyUser');
    assert.equal(fs.readFileSync(path.join(outDir, 'bug-reports.jsonl'), 'utf8').trim(), legacyBundle['bug-reports.jsonl'].trim());
    for (const skippedName of LEGACY_SKIPPABLE_FILES) {
      assert.equal(fs.existsSync(path.join(outDir, skippedName)), false, `${skippedName} must not be restored`);
    }

    // Legacy metadata alongside a secret or traversal entry must still fail closed before creating outDir
    for (const bad of ['tg-bridge-secret', '../pwn.json']) {
      const mixedEnc = path.join(dir, 'mixed.json.gz.enc');
      fs.writeFileSync(
        mixedEnc,
        encryptBackup(zlib.gzipSync(Buffer.from(JSON.stringify({ ...legacyBundle, [bad]: 'x' }), 'utf8')), key),
      );
      assert.throws(() => verifyBackup(mixedEnc, { keyFile }), /Disallowed or unsafe entry/);
      assert.throws(() => restoreBackup(mixedEnc, { keyFile, outDir: mixedOutDir }), /unsafe or disallowed entry/);
      assert.equal(fs.existsSync(mixedOutDir), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backup.js CLI exits 1 with usage error on missing flag values and never falls through to createBackup', () => {
  const dataDir = mkTmp('anipulse-bk-clierr-data-');
  const backupDir = mkTmp('anipulse-bk-clierr-out-');
  const keyFile = path.join(dataDir, 'backup.key');
  try {
    fs.writeFileSync(path.join(dataDir, 'users.json'), '{"seq":0,"users":[]}');
    fs.writeFileSync(keyFile, crypto.randomBytes(32));
    const env = {
      ...process.env,
      ANIPULSE_DATA_DIR: dataDir,
      ANIPULSE_BACKUP_DIR: backupDir,
      ANIPULSE_BACKUP_KEY_FILE: keyFile,
    };

    const badInvocations = [
      ['--verify'],
      ['--restore'],
      ['--out-dir'],
      ['--key-file'],
      ['--verify', '--key-file', keyFile],
      ['--restore', 'archive.json.gz.enc'],
      ['--restore', 'archive.json.gz.enc', '--out-dir'],
      ['--unknown-flag'],
    ];
    for (const argv of badInvocations) {
      const res = spawnSync(process.execPath, [backupScript, ...argv], { env, encoding: 'utf8' });
      assert.equal(res.status, 1, `expected exit 1 for ${argv.join(' ')}`);
      assert.match(res.stderr, /Usage error/i, `expected usage error on stderr for ${argv.join(' ')}`);
      const created = fs.readdirSync(backupDir).filter((f) => f.includes('anipulse-backup-'));
      assert.equal(created.length, 0, `CLI must not fall through to createBackup for ${argv.join(' ')}`);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
});

test('backup.js CLI supports --verify and --restore --out-dir and fails closed without key', () => {
  const dataDir = mkTmp('anipulse-bk-cli-data-');
  const backupDir = mkTmp('anipulse-bk-cli-out-');
  const restoreDir = path.join(backupDir, 'restored');
  try {
    fs.writeFileSync(path.join(dataDir, 'users.json'), '{"seq":1,"users":[{"id":1}]}');
    const { deletionJournalFile, expectedDeletionTip } = emptyJournal(dataDir);
    fs.writeFileSync(path.join(dataDir, 'sync.json'), '{"users":{"1":{"progress":{}}}}');
    const keyFile = path.join(backupDir, 'backup.key');
    fs.writeFileSync(keyFile, crypto.randomBytes(32));

    // Без ключа и без --allow-unencrypted CLI завершается с ошибкой
    fs.writeFileSync(path.join(dataDir, 'donations.json'), '{"operations":{},"history":[]}');
    const cleanEnv = { ...process.env, ANIPULSE_DATA_DIR: dataDir, ANIPULSE_BACKUP_DIR: backupDir };
    delete cleanEnv.ANIPULSE_BACKUP_KEY_FILE;
    assert.throws(() => execFileSync(process.execPath, [backupScript], { env: cleanEnv, stdio: 'pipe' }));

    // С ключом CLI создаёт, проверяет и восстанавливает бэкап
    const envWithKey = { ...cleanEnv, ANIPULSE_BACKUP_KEY_FILE: keyFile };
    execFileSync(process.execPath, [backupScript], { env: envWithKey, stdio: 'pipe' });
    const created = fs.readdirSync(backupDir).find(f => f.endsWith('.json.gz.enc'));
    assert.ok(created);
    const fullArchive = path.join(backupDir, created);

    const verifyOut = execFileSync(process.execPath, [backupScript, '--verify', fullArchive, '--key-file', keyFile], {
      env: cleanEnv,
      encoding: 'utf8',
    });
    assert.match(verifyOut, /VERIFY OK/);

    const restoreOut = execFileSync(
      process.execPath,
      [backupScript, '--restore', fullArchive, '--out-dir', restoreDir, '--key-file', keyFile, '--deletion-journal', deletionJournalFile, '--expected-deletion-tip', expectedDeletionTip],
      { env: cleanEnv, encoding: 'utf8' },
    );
    assert.match(restoreOut, /RESTORE OK/);
    assert.match(restoreOut, /withdrawalReviewRequired=true/);
    assert.equal(fs.readFileSync(path.join(restoreDir, 'sync.json'), 'utf8'), '{"users":{"1":{"progress":{}}}}');
    assert.equal(fs.existsSync(path.join(restoreDir, 'registration-paused.flag')), true);
    assert.ok(INCLUDED_DATA_FILES.includes('bug-reports.jsonl'));
    assert.ok(INCLUDED_DATA_FILES.includes('admin-audit.jsonl.1'));
    assert.ok(INCLUDED_DATA_FILES.includes('tg-revocations.json'));

    // --inspect работает в os.tmpdir() без registration-paused.flag и без replay
    const inspectDir = path.join(backupDir, 'inspected');
    const inspectOut = execFileSync(
      process.execPath,
      [backupScript, '--inspect', fullArchive, '--out-dir', inspectDir, '--key-file', keyFile],
      { env: cleanEnv, encoding: 'utf8' },
    );
    assert.match(inspectOut, /INSPECT OK/);
    assert.equal(fs.existsSync(path.join(inspectDir, 'registration-paused.flag')), false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
});

test('Q2-B2: UTC+seconds filenames avoid same-second collisions, Caddyfile blocks /alapi/internal/flush, and corrupt admin-audit.jsonl.1 fails closed', async () => {
  const fixedDate = new Date(Date.UTC(2026, 11, 29, 3, 40, 55));
  assert.equal(formatDate(fixedDate), '2026-12-29_03-40-55');

  const dataDir = mkTmp('anipulse-bk-sec-data-');
  const backupDir = mkTmp('anipulse-bk-sec-out-');
  try {
    fs.writeFileSync(path.join(dataDir, 'users.json'), '{"seq":1,"users":[]}');
    const keyFile = path.join(backupDir, 'backup.key');
    fs.writeFileSync(keyFile, crypto.randomBytes(32));

    // Два бэкапа подряд в одну и ту же секунду создают два разных файла (второй с 4-hex суффиксом)
    const first = await createBackup({ dataDir, backupDir, keyFile });
    const second = await createBackup({ dataDir, backupDir, keyFile });
    assert.notEqual(first, second);
    assert.match(path.basename(first), /^anipulse-backup-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json\.gz\.enc$/);
    assert.match(path.basename(second), /^anipulse-backup-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-[0-9a-f]{4})?\.json\.gz\.enc$/);
    assert.equal(fs.existsSync(first), true);
    assert.equal(fs.existsSync(second), true);

    // Битая строка в admin-audit.jsonl.1 отклоняется при verifyBackup и restoreBackup ДО создания outDir
    const key = fs.readFileSync(keyFile);
    const badAuditBundle = {
      'users.json': '{"seq":1,"users":[]}',
      'admin-audit.jsonl.1': '{"ts":1,"action":"ok"}\n{broken-json\n',
    };
    const badArchive = path.join(backupDir, 'bad-audit1.json.gz.enc');
    fs.writeFileSync(badArchive, encryptBackup(zlib.gzipSync(Buffer.from(JSON.stringify(badAuditBundle), 'utf8')), key));
    const badOut = path.join(backupDir, 'bad-out');
    assert.throws(() => verifyBackup(badArchive, { keyFile }));
    assert.throws(() => restoreBackup(badArchive, { keyFile, outDir: badOut }));
    assert.equal(fs.existsSync(badOut), false);

    // Сам проект тоже может быть внутри TEMP. Задаём временный каталог только дочернему процессу.
    const tmp = fs.mkdtempSync(path.join(backupDir, 'inspect-'));
    const insideDir = path.join(tmp, 'inside');
    const outsideDir = tmp + '-outside';
    const probe = spawnSync(process.execPath, ['-e', `
      const assert = require('node:assert/strict');
      const [script, archive, keyFile, inside, outside] = process.argv.slice(1);
      const { inspectBackup } = require(script);
      inspectBackup(archive, { keyFile, outDir: inside });
      assert.throws(() => inspectBackup(archive, { keyFile, outDir: outside }), /os\\.tmpdir\\(\\)/);
    `, backupScript, first, keyFile, insideDir, outsideDir], {
      env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, windowsHide: true,
    });
    assert.equal(probe.status, 0, 'Проверка границы временного каталога не прошла');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(insideDir, 'users.json'), 'utf8')), { seq: 1, users: [] });
    assert.equal(fs.existsSync(outsideDir), false);

    // Сверяем запрет /alapi/internal/flush в Moscow Caddyfile ДО handle /alapi/*
    const caddyPath = path.resolve(__dirname, '..', 'deploy', 'Caddyfile');
    const caddy = fs.readFileSync(caddyPath, 'utf8');
    assert.equal(caddy.includes('\r'), false, 'Caddyfile must preserve LF');
    const mainBlockStart = caddy.indexOf('\nanipulsetv.ru {');
    assert.ok(mainBlockStart > 0, 'anipulsetv.ru block must exist in Caddyfile');
    const mainBlock = caddy.slice(mainBlockStart, caddy.indexOf('\n}\n', mainBlockStart));
    const idxFlush = mainBlock.indexOf('handle /alapi/internal/flush');
    const idxAlapi = mainBlock.indexOf('handle /alapi/*');
    assert.ok(idxFlush > 0 && idxAlapi > idxFlush, 'handle /alapi/internal/flush must appear before handle /alapi/*');
    assert.match(mainBlock.slice(idxFlush, idxAlapi), /respond 403/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
});

test('Q2-B2: loopback pre-backup flush persists RAM-buffered sync/analytics under 60s delay and rejects proxy headers / bad token', async () => {
  const http = require('node:http');
  const { spawn } = require('node:child_process');
  const { stopChildAndCleanup } = require('./_cleanup');

  const dataDir = mkTmp('anipulse-bk-flush-data-');
  const backupDir = mkTmp('anipulse-bk-flush-out-');
  const keyFile = path.join(backupDir, 'backup.key');
  fs.writeFileSync(keyFile, crypto.randomBytes(32));
  fs.writeFileSync(path.join(dataDir, 'auth-secret'), 'f'.repeat(64));

  const freePort = () => new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let gw = null;
  try {
    gw = spawn(process.execPath, [path.resolve(__dirname, '..', 'gateway.js')], {
      cwd: path.resolve(__dirname, '..', '..'),
      env: {
        ...process.env,
        ANIPULSE_DATA_DIR: dataDir,
        ANIPULSE_PORT: String(port),
        ANIPULSE_SYNC_WRITE_DELAY_MS: '60000',
        ANIPULSE_ANALYTICS_WRITE_DELAY_MS: '60000',
        ANIPULSE_SKIP_MX_CHECK: '1',
        KODIK_TOKEN: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('gateway start timeout')), 10_000);
      gw.stdout.on('data', (d) => {
        if (String(d).includes(`AniPulse gateway on 127.0.0.1:${port}`)) {
          clearTimeout(t);
          resolve();
        }
      });
      gw.once('error', reject);
    });

    const flushTokenInfo = JSON.parse(fs.readFileSync(path.join(dataDir, '.gateway-flush.token'), 'utf8'));
    assert.equal(flushTokenInfo.port, port);
    assert.match(flushTokenInfo.token, /^[0-9a-f]{64}$/);

    // 1. Запрет неверного токена и ЛЮБЫХ прокси-заголовков -> 403
    const badTok = await fetch(`${baseUrl}/alapi/internal/flush`, {
      method: 'POST',
      headers: { 'x-anipulse-flush-token': '0'.repeat(64) },
    });
    assert.equal(badTok.status, 403);

    for (const proxyHeader of [
      ['x-forwarded-for', '203.0.113.10'],
      ['x-forwarded-proto', 'https'],
      ['x-forwarded-host', 'anipulsetv.ru'],
      ['x-real-ip', '203.0.113.10'],
      ['forwarded', 'for=203.0.113.10'],
      ['via', '1.1 caddy'],
      ['x-anipulse-edge-secret', 'any'],
      ['x-anipulse-client-ip', '203.0.113.10'],
    ]) {
      const proxied = await fetch(`${baseUrl}/alapi/internal/flush`, {
        method: 'POST',
        headers: {
          'x-anipulse-flush-token': flushTokenInfo.token,
          [proxyHeader[0]]: proxyHeader[1],
        },
      });
      assert.equal(proxied.status, 403, `header ${proxyHeader[0]} must return 403`);
    }

    // 2. Регистрируем пользователя и пишем sync (при delay=60s sync.json ещё НЕ записан на диск!)
    const regPass = 'FlushTestPass-2026!'; // gitleaks:allow
    const reg = await fetch(`${baseUrl}/alapi/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nick: 'FlushUser',
        email: 'flushuser@anipulse-fixture.org',
        password: regPass,
        acceptTerms: true,
        privacyConsent: true,
      }),
    });
    assert.equal(reg.status, 200);
    const { token } = await reg.json();

    const syncRes = await fetch(`${baseUrl}/alapi/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        progress: [{ animeId: 52991, episode: 7, positionMs: 500_000, durationMs: 1_440_000, watched: false, updatedAt: Date.now() }],
        favorites: [],
      }),
    });
    assert.equal(syncRes.status, 200);
    assert.equal(fs.existsSync(path.join(dataDir, 'sync.json')), false, 'sync.json must still be buffered in RAM before flush');

    // 3. Параллельно запускаем регистрацию второго аккаунта и createBackup() (который дёргает loopback /alapi/internal/flush)
    const [reg2, archivePath] = await Promise.all([
      fetch(`${baseUrl}/alapi/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          nick: 'FlushRaceUser',
          email: 'flushrace@anipulse-fixture.org',
          password: regPass,
          acceptTerms: true,
          privacyConsent: true,
        }),
      }),
      createBackup({ dataDir, backupDir, keyFile }),
    ]);
    assert.equal(reg2.status, 200);
    assert.ok(archivePath && fs.existsSync(archivePath));

    // Свежий sync из RAM-буфера обязан попасть в архив, а .gateway-flush.token — НЕ попасть!
    const inspectDir = mkTmp('anipulse-bk-flush-inspect-');
    try {
      const inspected = inspectBackup(archivePath, { keyFile, outDir: inspectDir });
      assert.equal(inspected.restoredFiles.includes('sync.json'), true);
      assert.equal(fs.existsSync(path.join(inspectDir, '.gateway-flush.token')), false);
      const syncObj = JSON.parse(fs.readFileSync(path.join(inspectDir, 'sync.json'), 'utf8'));
      assert.equal(syncObj.users['1'].progress['52991:7'].positionMs, 500_000);
    } finally {
      fs.rmSync(inspectDir, { recursive: true, force: true });
    }

    // Оба зарегистрированных пользователя целы в users.json (нет гонки withUsersLock)
    const usersNow = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'));
    assert.equal(usersNow.users.length, 2);
  } finally {
    await stopChildAndCleanup(gw, null);
    if (process.platform !== 'win32') {
      assert.equal(fs.existsSync(path.join(dataDir, '.gateway-flush.token')), false, 'flush token must be cleaned up on graceful shutdown');
    } else {
      // На Windows child.kill() делает TerminateProcess без POSIX-обработчиков SIGTERM:
      // проверяем дополнительно, что при устаревшем .gateway-flush.token (ECONNREFUSED) createBackup работает fail-open!
      const staleArchive = await createBackup({ dataDir, backupDir, keyFile });
      assert.ok(staleArchive && fs.existsSync(staleArchive));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
});

test('Q2-B6: backupAvatars / restoreAvatars enforce strict filename allowlist, tar traversal guard, and independent 14-file rotation', async () => {
  const dataDir = mkTmp('anipulse-bk-av-data-');
  const backupDir = mkTmp('anipulse-bk-av-out-');
  const outDir = mkTmp('anipulse-bk-av-restore-');
  try {
    const avatarsDir = path.join(dataDir, 'avatars');
    fs.mkdirSync(avatarsDir, { recursive: true });
    fs.writeFileSync(path.join(avatarsDir, '1.img'), Buffer.from('avatar-one-bytes'));
    fs.writeFileSync(path.join(avatarsDir, 'banner_2.img'), Buffer.from('banner-two-bytes'));
    fs.writeFileSync(path.join(avatarsDir, 'ignored.txt'), Buffer.from('must-skip'));

    const keyFile = path.join(backupDir, 'backup.key');
    const key = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, key);

    const avArchive = await backupAvatars({ dataDir, backupDir, keyFile });
    assert.ok(avArchive && path.basename(avArchive).startsWith('anipulse-avatars-') && avArchive.endsWith('.tar.gz.enc'));

    const restored = restoreAvatars(avArchive, { outDir, keyFile, ...emptyJournal(dataDir) });
    assert.equal(restored.ok, true);
    assert.deepEqual(restored.restoredFiles.slice().sort(), ['1.img', 'banner_2.img']);
    assert.equal(fs.readFileSync(path.join(outDir, 'avatars', '1.img'), 'utf8'), 'avatar-one-bytes');
    assert.equal(fs.readFileSync(path.join(outDir, 'avatars', 'banner_2.img'), 'utf8'), 'banner-two-bytes');
    assert.equal(fs.existsSync(path.join(outDir, 'avatars', 'ignored.txt')), false);

    // Path traversal в tar-заголовке отклоняется ДО создания целевого каталога
    const evilHeader = Buffer.alloc(512, 0);
    evilHeader.write('../evil.img', 0, 11, 'ascii');
    evilHeader.write('0000600\0', 100, 8, 'ascii');
    evilHeader.write('0000000\0', 108, 8, 'ascii');
    evilHeader.write('0000000\0', 116, 8, 'ascii');
    evilHeader.write('00000000004\0', 124, 12, 'ascii');
    evilHeader.write('00000000000\0', 136, 12, 'ascii');
    evilHeader.fill(0x20, 148, 156);
    evilHeader[156] = 0x30;
    evilHeader.write('ustar\0', 257, 6, 'ascii');
    evilHeader.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += evilHeader[i];
    evilHeader.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
    evilHeader[154] = 0;
    evilHeader[155] = 0x20;
    const evilData = Buffer.alloc(512, 0);
    evilData.write('test', 0, 4, 'ascii');
    const evilTar = Buffer.concat([evilHeader, evilData, Buffer.alloc(1024, 0)]);
    const evilArchive = path.join(backupDir, 'evil-avatars.tar.gz.enc');
    fs.writeFileSync(evilArchive, encryptBackup(zlib.gzipSync(evilTar), key));
    const evilOut = path.join(outDir, 'must-not-create-evil');
    assert.throws(() => restoreAvatars(evilArchive, { outDir: evilOut, keyFile, ...emptyJournal(dataDir) }), /Unsafe or disallowed avatar entry/);
    assert.equal(fs.existsSync(evilOut), false);

    // Независимая ротация MAX_BACKUPS=14 для аватаров не затрагивает основной поток
    fs.writeFileSync(path.join(dataDir, 'users.json'), '{"seq":1,"users":[]}');
    const mainArchive = await createBackup({ dataDir, backupDir, keyFile });
    for (let i = 0; i < 16; i++) {
      await backupAvatars({ dataDir, backupDir, keyFile });
    }
    const avatarArchives = fs.readdirSync(backupDir).filter((f) => f.startsWith('anipulse-avatars-') && f.endsWith('.tar.gz.enc'));
    assert.equal(avatarArchives.length, 14);
    assert.equal(fs.existsSync(mainArchive), true, 'avatar rotation must not delete main JSON backups');

    // Проверка confirmSeqFloor CLI
    const seqDir = mkTmp('anipulse-bk-seq-');
    try {
      fs.writeFileSync(path.join(seqDir, 'users.json'), JSON.stringify({ seq: 50, users: [{ id: 50, nick: 'U50' }] }));
      fs.writeFileSync(path.join(seqDir, 'registration-paused.flag'), '{"reason":"dr","seqFloor":50}');
      const res = confirmSeqFloor(seqDir, 51);
      assert.equal(res.seq, 51);
      assert.equal(res.flagRemoved, true);
      assert.equal(fs.existsSync(path.join(seqDir, 'registration-paused.flag')), false);
      assert.equal(JSON.parse(fs.readFileSync(path.join(seqDir, 'users.json'), 'utf8')).seq, 51);
    } finally {
      fs.rmSync(seqDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
