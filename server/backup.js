"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const DEFAULT_DATA_DIR = path.join(__dirname, "..", "data");
const DEFAULT_BACKUP_DIR = path.join(__dirname, "..", "backups");
const MAX_BACKUPS = 14;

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

async function createBackup(options = {}) {
  const dataDir = options.dataDir || process.env.ANIPULSE_DATA_DIR || DEFAULT_DATA_DIR;
  const backupDir = options.backupDir || process.env.ANIPULSE_BACKUP_DIR || DEFAULT_BACKUP_DIR;
  const keyFile = options.keyFile !== undefined ? options.keyFile : process.env.ANIPULSE_BACKUP_KEY_FILE;

  ensureDir(backupDir);
  if (!fs.existsSync(dataDir)) {
    console.log(`[Backup] Data dir ${dataDir} does not exist, nothing to back up.`);
    return null;
  }

  const timestamp = formatDate();
  const useEncryption = Boolean(keyFile);
  const ext = useEncryption ? ".json.gz.enc" : ".json.gz";
  const backupFile = path.join(backupDir, `anipulse-backup-${timestamp}${ext}`);
  const tmpFile = `${backupFile}.tmp`;

  console.log(`[Backup] Starting backup from ${dataDir} to ${backupFile}...`);

  const files = fs.readdirSync(dataDir);
  const bundle = {};

  for (const file of files) {
    if (!file.endsWith(".json") || EXCLUDED_FILES.has(file)) continue;
    const fullPath = path.join(dataDir, file);
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isSymbolicLink() && stat.isFile()) {
        bundle[file] = fs.readFileSync(fullPath, "utf8");
      }
    } catch (err) {
      console.warn(`[Backup] Could not read ${file}:`, err.message);
    }
  }

  const jsonStr = JSON.stringify(bundle);
  const compressed = zlib.gzipSync(Buffer.from(jsonStr, "utf8"));
  const output = useEncryption ? encryptBackup(compressed, loadEncryptionKey(keyFile)) : compressed;

  fs.writeFileSync(tmpFile, output, { mode: 0o600 });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {}
  fs.renameSync(tmpFile, backupFile);

  console.log(`[Backup] Successfully saved ${backupFile} (${(output.length / 1024).toFixed(1)} KB)`);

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

if (require.main === module) {
  createBackup().catch((err) => {
    console.error("[Backup] Fatal error:", err);
    process.exit(1);
  });
}

module.exports = { createBackup, EXCLUDED_FILES };
