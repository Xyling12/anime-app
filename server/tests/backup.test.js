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
  encryptBackup,
  decryptBackup,
  verifyBackup,
  restoreBackup,
  INCLUDED_DATA_FILES,
  LEGACY_SKIPPABLE_FILES,
  EXCLUDED_FILES,
} = require('../backup');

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
    fs.writeFileSync(path.join(dataDir, 'bug-reports.jsonl'), '{"id":"b1","text":"crash"}\n');
    fs.writeFileSync(path.join(dataDir, 'admin-audit.jsonl'), '{"ts":1,"action":"ban"}\n');
    // Файлы, которых НЕ должно быть в бэкапе
    fs.writeFileSync(path.join(dataDir, 'package.json'), '{"name":"server"}');
    fs.writeFileSync(path.join(dataDir, 'app-version.json'), '{"versionCode":41}');
    fs.writeFileSync(path.join(dataDir, 'random-temp.json'), '{"junk":true}');
    for (const secretFile of EXCLUDED_FILES) {
      fs.writeFileSync(path.join(dataDir, secretFile), `secret-${secretFile}`);
    }

    const key = crypto.randomBytes(32);
    const keyFile = path.join(backupDir, 'backup.key');
    fs.writeFileSync(keyFile, key);

    const encPath = await createBackup({ dataDir, backupDir, keyFile });
    assert.ok(encPath && encPath.endsWith('.json.gz.enc'));

    const verified = verifyBackup(encPath, { keyFile });
    assert.equal(verified.ok, true);
    assert.equal(verified.encrypted, true);
    assert.deepEqual(
      verified.files.slice().sort(),
      ['admin-audit.jsonl', 'announcements.json', 'bug-reports.jsonl', 'users.json'],
    );
    assert.equal(verified.files.includes('package.json'), false);
    assert.equal(verified.files.includes('app-version.json'), false);
    assert.equal(verified.files.includes('random-temp.json'), false);
    for (const s of EXCLUDED_FILES) {
      assert.equal(verified.files.includes(s), false, s);
    }

    const restored = restoreBackup(encPath, { keyFile, outDir: restoreDir });
    assert.equal(restored.ok, true);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(restoreDir, 'users.json'), 'utf8')).users[0].nick,
      'Alice',
    );
    assert.equal(
      fs.readFileSync(path.join(restoreDir, 'bug-reports.jsonl'), 'utf8').trim(),
      '{"id":"b1","text":"crash"}',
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

    const payload = zlib.gzipSync(Buffer.from(JSON.stringify({ 'users.json': '{"users":[]}' }), 'utf8'));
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
        'users.json': '{"users":[]}',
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
      'bug-reports.jsonl': '{"id":"b1","text":"old"}\n',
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

    const restored = restoreBackup(legacyEnc, { keyFile, outDir });
    assert.equal(restored.ok, true);
    assert.deepEqual(restored.restoredFiles.slice().sort(), ['bug-reports.jsonl', 'users.json']);
    assert.deepEqual(restored.skipped.slice().sort(), [...LEGACY_SKIPPABLE_FILES].sort());
    assert.equal(JSON.parse(fs.readFileSync(path.join(outDir, 'users.json'), 'utf8')).users[0].nick, 'LegacyUser');
    assert.equal(fs.readFileSync(path.join(outDir, 'bug-reports.jsonl'), 'utf8').trim(), '{"id":"b1","text":"old"}');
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
    fs.writeFileSync(path.join(dataDir, 'sync.json'), '{"users":{"1":{"progress":{}}}}');
    const keyFile = path.join(backupDir, 'backup.key');
    fs.writeFileSync(keyFile, crypto.randomBytes(32));

    // Без ключа и без --allow-unencrypted CLI завершается с ошибкой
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
      [backupScript, '--restore', fullArchive, '--out-dir', restoreDir, '--key-file', keyFile],
      { env: cleanEnv, encoding: 'utf8' },
    );
    assert.match(restoreOut, /RESTORE OK/);
    assert.equal(fs.readFileSync(path.join(restoreDir, 'sync.json'), 'utf8'), '{"users":{"1":{"progress":{}}}}');
    assert.ok(INCLUDED_DATA_FILES.includes('bug-reports.jsonl'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
});
