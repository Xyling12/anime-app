"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const DEFAULT_DATA_DIR = path.join(__dirname, "..", "data");
const DEFAULT_BACKUP_DIR = path.join(__dirname, "..", "backups");
const MAX_BACKUPS = 14;

// Явный белый список файлов данных для резервного копирования:
// исключает попадание package.json, app-version.json, временных файлов и любых секретов.
const INCLUDED_DATA_FILES = Object.freeze([
  "users.json",
  "sync.json",
  "donations.json",
  "ratings.json",
  "comments.json",
  "notifications.json",
  "blocks.json",
  "reports.json",
  "analytics.json",
  "announcements.json",
  "feature-votes.json",
  "bug-reports.jsonl",
  "admin-audit.jsonl",
  "chat.json",
  "dms.json",
  "friends.json",
  "legal.json",
]);

const INCLUDED_SET = new Set(INCLUDED_DATA_FILES);

// Безопасные метаданные из старых бэкапов (до Wave A): не восстанавливаем их,
// но пропускаем с предупреждением, чтобы не ломать DR-восстановление прежних архивов.
const LEGACY_SKIPPABLE_FILES = Object.freeze([
  "package.json",
  "package-lock.json",
  "app-version.json",
  "kodik-status.json",
]);

const LEGACY_SKIPPABLE_SET = new Set(LEGACY_SKIPPABLE_FILES);

// Операционные секреты и эфемерные состояния не должны попадать в обычные бэкапы данных.
const EXCLUDED_FILES = new Set([
  "auth-secret",
  "smtp.json",
  "oauth.json",
  "kodik-token",
  "kodik-proxy",
  "bugreport.json",
  "oauth-state.json",
  "revoked-tokens.json",
  "tg-notify.json",
  "edge-proxy-secret",
  "tg-bridge-secret",
  "yoomoney-secret",
  "yoomoney-receiver",
]);

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
}

function formatDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const h = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d}_${h}-${min}`;
}

function loadEncryptionKey(keyFile) {
  if (!keyFile) throw new Error("Backup encryption key file is required");
  const raw = fs.readFileSync(keyFile);
  if (raw.length === 32) return raw;
  const text = raw.toString("utf8").trim();
  if (/^[0-9a-f]{64}$/i.test(text)) return Buffer.from(text, "hex");
  throw new Error(`Backup key file ${keyFile} must contain 32 bytes`);
}

function encryptBackup(compressed, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]);
}

function decryptBackup(encryptedBuf, key) {
  if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length < 28) {
    throw new Error("Encrypted backup payload is truncated or invalid");
  }
  const iv = encryptedBuf.subarray(0, 12);
  const authTag = encryptedBuf.subarray(12, 28);
  const ciphertext = encryptedBuf.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function classifyBackupEntryName(name) {
  if (typeof name !== "string" || !name || name.length > 120) return "unsafe";
  if (
    name.includes("/")
    || name.includes("\\")
    || name.includes("..")
    || name.includes("\0")
    || path.basename(name) !== name
    || name === "."
  ) {
    return "unsafe";
  }
  if (EXCLUDED_FILES.has(name)) return "excluded";
  if (INCLUDED_SET.has(name)) return "allowed";
  if (LEGACY_SKIPPABLE_SET.has(name)) return "legacy_skip";
  return "disallowed";
}

function readBackupBundle(backupFile, { keyFile } = {}) {
  const raw = fs.readFileSync(backupFile);
  const encrypted = backupFile.endsWith(".enc");
  let compressed;
  if (encrypted) {
    const resolvedKeyFile = keyFile !== undefined ? keyFile : process.env.ANIPULSE_BACKUP_KEY_FILE;
    const key = loadEncryptionKey(resolvedKeyFile);
    compressed = decryptBackup(raw, key);
  } else {
    compressed = raw;
  }
  const jsonStr = zlib.gunzipSync(compressed).toString("utf8");
  const bundle = JSON.parse(jsonStr);
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("Backup bundle must be a JSON object");
  }
  return { bundle, encrypted, totalBytes: raw.length };
}

function verifyBackup(backupFile, options = {}) {
  const { bundle, encrypted, totalBytes } = readBackupBundle(backupFile, options);
  const files = [];
  const skipped = [];
  for (const name of Object.keys(bundle)) {
    const kind = classifyBackupEntryName(name);
    if (kind !== "allowed" && kind !== "legacy_skip") {
      throw new Error(`Disallowed or unsafe entry in backup: ${name}`);
    }
    const content = bundle[name];
    if (typeof content !== "string") {
      throw new Error(`Backup entry ${name} is not a string`);
    }
    if (kind === "legacy_skip") {
      skipped.push(name);
      console.warn(`[Backup] Skipping legacy non-data metadata entry during verify: ${name}`);
      continue;
    }
    if (name.endsWith(".json")) {
      JSON.parse(content);
    } else if (name.endsWith(".jsonl")) {
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) JSON.parse(trimmed);
      }
    }
    files.push(name);
  }
  return { ok: true, files, skipped, totalBytes, encrypted };
}

function restoreBackup(backupFile, options = {}) {
  const outDir = options.outDir;
  if (!outDir) throw new Error("restoreBackup requires outDir");
  const resolvedOut = path.resolve(String(outDir));
  const { bundle, encrypted } = readBackupBundle(backupFile, options);

  // Валидируем ВСЕ имена и содержимое ДО записи первого файла на диск.
  const entriesToRestore = [];
  const skipped = [];
  for (const [name, content] of Object.entries(bundle)) {
    const kind = classifyBackupEntryName(name);
    if (kind !== "allowed" && kind !== "legacy_skip") {
      throw new Error(`Refusing to restore unsafe or disallowed entry: ${name}`);
    }
    if (typeof content !== "string") {
      throw new Error(`Refusing to restore non-string entry: ${name}`);
    }
    if (kind === "legacy_skip") {
      skipped.push(name);
      console.warn(`[Backup] Skipping legacy non-data metadata entry during restore: ${name}`);
      continue;
    }
    const targetPath = path.resolve(resolvedOut, name);
    if (path.dirname(targetPath) !== resolvedOut) {
      throw new Error(`Path traversal detected for entry: ${name}`);
    }
    if (name.endsWith(".json")) {
      JSON.parse(content);
    } else if (name.endsWith(".jsonl")) {
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) JSON.parse(trimmed);
      }
    }
    entriesToRestore.push([name, content]);
  }

  ensureDir(resolvedOut);
  const restoredFiles = [];
  for (const [name, content] of entriesToRestore) {
    const targetPath = path.join(resolvedOut, name);
    const tmpPath = `${targetPath}.restore.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, targetPath);
    try { fs.chmodSync(targetPath, 0o600); } catch {}
    restoredFiles.push(name);
  }
  return { ok: true, outDir: resolvedOut, restoredFiles, skipped, encrypted };
}

async function createBackup(options = {}) {
  const dataDir = options.dataDir || process.env.ANIPULSE_DATA_DIR || DEFAULT_DATA_DIR;
  const backupDir = options.backupDir || process.env.ANIPULSE_BACKUP_DIR || DEFAULT_BACKUP_DIR;
  const keyFile = options.keyFile !== undefined ? options.keyFile : process.env.ANIPULSE_BACKUP_KEY_FILE;
  const allowUnencrypted = Boolean(options.allowUnencrypted);

  const useEncryption = Boolean(keyFile);
  if (!useEncryption && !allowUnencrypted) {
    throw new Error("ANIPULSE_BACKUP_KEY_FILE is required (pass allowUnencrypted or --allow-unencrypted to create plaintext backup)");
  }

  ensureDir(backupDir);
  if (!fs.existsSync(dataDir)) {
    console.log(`[Backup] Data dir ${dataDir} does not exist, nothing to back up.`);
    return null;
  }

  const key = useEncryption ? loadEncryptionKey(keyFile) : null;
  const timestamp = formatDate();
  const ext = useEncryption ? ".json.gz.enc" : ".json.gz";
  const backupFile = path.join(backupDir, `anipulse-backup-${timestamp}${ext}`);
  const tmpFile = `${backupFile}.tmp`;

  console.log(`[Backup] Starting backup from ${dataDir} to ${backupFile}...`);

  const bundle = {};
  for (const file of INCLUDED_DATA_FILES) {
    if (EXCLUDED_FILES.has(file)) continue;
    const fullPath = path.join(dataDir, file);
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isSymbolicLink() && stat.isFile()) {
        bundle[file] = fs.readFileSync(fullPath, "utf8");
      }
    } catch (err) {
      if (err && err.code !== "ENOENT") {
        console.warn(`[Backup] Could not read ${file}:`, err.message);
      }
    }
  }

  const jsonStr = JSON.stringify(bundle);
  const compressed = zlib.gzipSync(Buffer.from(jsonStr, "utf8"));
  const output = useEncryption ? encryptBackup(compressed, key) : compressed;

  fs.writeFileSync(tmpFile, output, { mode: 0o600 });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {}
  fs.renameSync(tmpFile, backupFile);

  console.log(`[Backup] Successfully saved ${backupFile} (${(output.length / 1024).toFixed(1)} KB, files=${Object.keys(bundle).length})`);

  // Ротация: удаляем старые бэкапы сверх MAX_BACKUPS
  const allBackups = fs.readdirSync(backupDir)
    .filter((f) => f.startsWith("anipulse-backup-") && (f.endsWith(".json.gz") || f.endsWith(".json.gz.enc")))
    .map((f) => ({ name: f, path: path.join(backupDir, f), time: fs.lstatSync(path.join(backupDir, f)).mtimeMs }))
    .sort((a, b) => b.time - a.time);

  if (allBackups.length > MAX_BACKUPS) {
    const toDelete = allBackups.slice(MAX_BACKUPS);
    for (const old of toDelete) {
      try {
        fs.unlinkSync(old.path);
        console.log(`[Backup] Removed old backup: ${old.name}`);
      } catch {}
    }
  }

  return backupFile;
}

function requireArgValue(args, index, flag) {
  const next = args[index + 1];
  if (!next || next.startsWith("--")) {
    throw new Error(`Usage error: ${flag} requires a value`);
  }
  return next;
}

if (require.main === module) {
  const USAGE = "Usage: node backup.js [--allow-unencrypted] [--key-file <path>] | --verify <archive> [--key-file <path>] | --restore <archive> --out-dir <dir> [--key-file <path>]";
  const args = process.argv.slice(2);
  let allowUnencrypted = false;
  let verifyTarget = "";
  let restoreTarget = "";
  let outDir = "";
  let keyFile;

  try {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--allow-unencrypted") {
        allowUnencrypted = true;
      } else if (arg === "--verify") {
        verifyTarget = requireArgValue(args, i, "--verify");
        i++;
      } else if (arg === "--restore") {
        restoreTarget = requireArgValue(args, i, "--restore");
        i++;
      } else if (arg === "--out-dir") {
        outDir = requireArgValue(args, i, "--out-dir");
        i++;
      } else if (arg === "--key-file") {
        keyFile = requireArgValue(args, i, "--key-file");
        i++;
      } else {
        throw new Error(`Usage error: unknown argument ${arg}`);
      }
    }
    if (verifyTarget && restoreTarget) {
      throw new Error("Usage error: cannot combine --verify and --restore");
    }
    if (outDir && !restoreTarget) {
      throw new Error("Usage error: --out-dir requires --restore <archive>");
    }
    if (restoreTarget && !outDir) {
      throw new Error("Usage error: --restore requires --out-dir <dir>");
    }
  } catch (err) {
    console.error(`[Backup] ${err.message}\n${USAGE}`);
    process.exit(1);
  }

  (async () => {
    if (verifyTarget) {
      const res = verifyBackup(verifyTarget, { keyFile });
      const skipNote = res.skipped.length ? `; skipped legacy: ${res.skipped.join(", ")}` : "";
      console.log(`[Backup] VERIFY OK: ${res.files.length} files (${res.files.join(", ")})${skipNote}`);
      return;
    }
    if (restoreTarget) {
      const res = restoreBackup(restoreTarget, { keyFile, outDir });
      const skipNote = res.skipped.length ? `; skipped legacy: ${res.skipped.join(", ")}` : "";
      console.log(`[Backup] RESTORE OK: ${res.restoredFiles.length} files -> ${res.outDir}${skipNote}`);
      return;
    }
    await createBackup({ allowUnencrypted, keyFile });
  })().catch((err) => {
    console.error("[Backup] Fatal error:", err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  createBackup,
  encryptBackup,
  decryptBackup,
  verifyBackup,
  restoreBackup,
  loadEncryptionKey,
  INCLUDED_DATA_FILES,
  LEGACY_SKIPPABLE_FILES,
  EXCLUDED_FILES,
};
