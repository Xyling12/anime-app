"use strict";

const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { archiveContent } = require("./data-retention");
const zlib = require("node:zlib");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const {
  resolveDeletionJournalFile,
  parseDeletionTip,
  verifyDeletionJournalText,
  readAndVerifyDeletionJournal,
  applyAccountDeletionToDir,
  revocationFromDeletion,
} = require("./account-deletion");

const DEFAULT_DATA_DIR = path.join(__dirname, "..", "data");
const DEFAULT_BACKUP_DIR = path.join(__dirname, "..", "backups");
const MAX_BACKUPS = 14;
const MAX_DELIVERY_BYTES = 64 * 1024 * 1024;
const PRE_BACKUP_FLUSH_TIMEOUT_MS = 5000;
const AVATAR_ENTRY_RE = /^(\d+|banner_\d+)\.img$/;
const MAX_AVATAR_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_AVATAR_ARCHIVE_ENTRIES = 100_000;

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
  "admin-audit.jsonl.1",
  "tg-revocations.json",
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
  ".gateway-flush.token",
  "account-deletions.jsonl",
  "registration-paused.flag",
]);

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
}

function ensureBackupDir(dir) {
  const stat = fs.lstatSync(path.resolve(dir), { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("Invalid backup directory");
  ensureDir(dir);
}

/** Формирует UTC-штамп вида YYYY-MM-DD_HH-MM-SS. */
function formatDate(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const h = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  const sec = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}-${m}-${d}_${h}-${min}-${sec}`;
}

function allocateUniqueBackupPath(backupDir, prefix, timestamp, ext) {
  const base = path.join(backupDir, `${prefix}-${timestamp}${ext}`);
  if (!fs.lstatSync(base, { throwIfNoEntry: false })) return base;
  for (let i = 0; i < 32; i++) {
    const suffix = crypto.randomBytes(2).toString("hex");
    const candidate = path.join(backupDir, `${prefix}-${timestamp}-${suffix}${ext}`);
    if (!fs.lstatSync(candidate, { throwIfNoEntry: false })) return candidate;
  }
  throw new Error(`Unable to allocate unique backup filename in ${backupDir}`);
}

function writeFileAtomicSync(targetPath, data, { encoding, fsync = false, exclusive = false } = {}) {
  const tmpPath = targetPath + ".tmp." + crypto.randomUUID();
  const fd = fs.openSync(tmpPath, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, data, { encoding });
      if (fsync) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (exclusive) {
      // Не заменяем чужой файл или ссылку при одновременных запусках.
      fs.linkSync(tmpPath, targetPath);
      fs.unlinkSync(tmpPath);
    } else {
      fs.renameSync(tmpPath, targetPath);
    }
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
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
  const data = decipher.update(ciphertext);
  // Сначала обязательно проверяем тег, затем отдаём проверенные данные.
  const tail = decipher.final();
  return tail.length ? Buffer.concat([data, tail]) : data;
}

function isJsonlEntryName(name) {
  return name.endsWith(".jsonl") || name.endsWith(".jsonl.1");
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

function isPathStrictlyInsideDir(targetPath, parentDir) {
  const normTarget = path.resolve(String(targetPath));
  const normParent = path.resolve(String(parentDir));

  let realParent = normParent;
  try {
    realParent = fs.realpathSync(normParent);
  } catch {}

  let checkTarget = normTarget;
  if (fs.existsSync(normTarget)) {
    try {
      checkTarget = fs.realpathSync(normTarget);
    } catch {}
  } else {
    // Разрешаем ближайшего существующего предка, чтобы пресечь symlink-побег.
    let probe = path.dirname(normTarget);
    const tail = [path.basename(normTarget)];
    while (probe && probe !== path.dirname(probe) && !fs.existsSync(probe)) {
      tail.unshift(path.basename(probe));
      probe = path.dirname(probe);
    }
    try {
      checkTarget = path.join(fs.realpathSync(probe), ...tail);
    } catch {}
  }

  const a = process.platform === "win32" ? checkTarget.toLowerCase() : checkTarget;
  const b = process.platform === "win32" ? realParent.toLowerCase() : realParent;
  const rel = path.relative(b, a);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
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
  const jsonStr = new TextDecoder("utf-8", { fatal: true }).decode(zlib.gunzipSync(compressed));
  const bundle = JSON.parse(jsonStr);
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("Backup bundle must be a JSON object");
  }
  return { bundle, encrypted, totalBytes: raw.length };
}

const BOT_RECONCILIATION_FLAG = "bot-reconciliation-required.flag";

function needsBotReconciliation(dir) {
  // Как в шлюзе, важен сам факт блокировки. Ошибка доступа не означает её снятия.
  return Boolean(fs.lstatSync(path.join(dir, BOT_RECONCILIATION_FLAG), { throwIfNoEntry: false }));
}

function validateUsers(content) {
  if (typeof content !== "string") throw new Error("Missing required users.json");
  const db = JSON.parse(content);
  if (!db || !Array.isArray(db.users) || !Number.isSafeInteger(db.seq) || db.seq < 0) {
    throw new Error("Invalid users.json: expected users array and non-negative seq");
  }
  if (Object.hasOwn(db, "botReconciliationRequired") && typeof db.botReconciliationRequired !== "boolean") {
    throw new Error("Invalid users.json: expected boolean botReconciliationRequired");
  }
  const ids = new Set();
  for (const user of db.users) {
    if (!Number.isSafeInteger(user?.id) || user.id < 1 || user.id > db.seq || ids.has(user.id)) {
      throw new Error("Invalid users.json: duplicate or out-of-range account ID");
    }
    ids.add(user.id);
  }
  if (Object.hasOwn(db, "backupImageHashes")) {
    const hashes = db.backupImageHashes;
    const required = requiredImages(db);
    if (!hashes || typeof hashes !== "object" || Array.isArray(hashes) ||
        Object.keys(hashes).length !== required.size || [...required].some(name =>
          typeof hashes[name] !== "string" || !/^[a-f0-9]{64}$/.test(hashes[name]))) {
      throw new Error("avatar_review_required: invalid image list");
    }
  }
  return db;
}

function validateAndCollectBundleEntries(bundle, resolvedOut, modeLabel, quietLegacy = false) {
  const entriesToRestore = [];
  const skipped = [];
  for (const [name, content] of Object.entries(bundle)) {
    const kind = classifyBackupEntryName(name);
    if (kind !== "allowed" && kind !== "legacy_skip") {
      throw new Error(`Refusing to ${modeLabel} unsafe or disallowed entry: ${name}`);
    }
    if (typeof content !== "string") {
      throw new Error(`Refusing to ${modeLabel} non-string entry: ${name}`);
    }
    if (kind === "legacy_skip") {
      skipped.push(name);
      if (!quietLegacy) console.warn(`[Backup] Skipping legacy non-data metadata entry during ${modeLabel}: ${name}`);
      continue;
    }
    const targetPath = path.resolve(resolvedOut, name);
    if (path.dirname(targetPath) !== resolvedOut) {
      throw new Error(`Path traversal detected for entry: ${name}`);
    }
    if (name !== "users.json" && name.endsWith(".json")) {
      JSON.parse(content);
    } else if (isJsonlEntryName(name)) {
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) JSON.parse(trimmed);
      }
    }
    entriesToRestore.push([name, content]);
  }
  const users = modeLabel === "inspect" ? null : validateUsers(bundle["users.json"]);
  return { entriesToRestore, skipped, users };
}

// Для основного узла отсутствие хранилища не равно пустому хранилищу.
// Неполные старые архивы доступны для разбора, но не проходят строгую проверку.
function requireCoreStores(bundle, encrypted) {
  if (!encrypted) throw new Error("Expected encrypted core backup");
  const required = ["users.json", "sync.json", "donations.json"];
  const missing = required.filter(name => !Object.hasOwn(bundle, name));
  if (missing.length) throw new Error("Отсутствуют обязательные данные: " + missing.join(", "));
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const sync = JSON.parse(bundle["sync.json"]);
  const donations = JSON.parse(bundle["donations.json"]);
  if (!record(sync?.users)) throw new Error("Invalid sync.json: expected users map");
  if (!record(donations?.operations) || !Array.isArray(donations?.history)) {
    throw new Error("Invalid donations.json: expected operations map and history array");
  }
}

// Контроль повтора до снятия паузы. Учитываем содержимое снимка и фактический
// результат после применения журнала, включая созданные при этом файлы.
function restoreReceipt(bundle, outDir) {
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  return digest(JSON.stringify(INCLUDED_DATA_FILES.map(name => {
    const file = path.join(outDir, name);
    return [name, Object.hasOwn(bundle, name) ? digest(bundle[name]) : null,
      fs.existsSync(file) ? digest(fs.readFileSync(file)) : null];
  })));
}

function checkRestoreTarget(bundle, outDir) {
  const pause = readPauseFlag(outDir);
  // После записи решения база ещё может совпадать с исходным снимком,
  // если замена users.json прервалась. Сам флаг сверки ботов в снимок не входит.
  if (Object.hasOwn(pause, "withdrawalCorrection") || (pause.botCheck === true && !needsBotReconciliation(outDir))) {
    throw new Error("restore_target_conflict: preserve withdrawal review and bot reconciliation");
  }
  const present = [];
  for (const name of INCLUDED_DATA_FILES) {
    const stat = fs.lstatSync(path.join(outDir, name), { throwIfNoEntry: false });
    if (!stat) continue;
    const covered = Object.hasOwn(bundle, name) || name === "tg-revocations.json";
    if (!covered || !stat.isFile() || stat.nlink !== 1) {
      throw new Error("restore_target_conflict: " + name);
    }
    present.push(name);
  }
  if (!present.length) return;
  // Допустим только пустой счётчик номеров без аккаунтов и иных данных.
  if (present.length === 1 && present[0] === "users.json") {
    const db = validateUsers(fs.readFileSync(path.join(outDir, "users.json"), "utf8"));
    if (!db.users.length && Object.keys(db).every(k => k === "seq" || k === "users")) return;
  }
  if (!pause.restoring && pause.restoreReceipt && pause.restoreReceipt === restoreReceipt(bundle, outDir)) return;
  throw new Error("restore_target_conflict: use a clean directory");
}

function verifyBackup(backupFile, options = {}) {
  const { bundle, encrypted, totalBytes } = readBackupBundle(backupFile, options);
  if (options.requireCore) requireCoreStores(bundle, encrypted);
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
    if (name !== "users.json" && name.endsWith(".json")) {
      JSON.parse(content);
    } else if (isJsonlEntryName(name)) {
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) JSON.parse(trimmed);
      }
    }
    // Снимок с непроверяемой датой нельзя признать пригодным для восстановления.
    archiveContent(name, content, Date.now());
    files.push(name);
  }
  validateUsers(bundle["users.json"]);
  return { ok: true, files, skipped, totalBytes, encrypted };
}

/**
 * Читает и проверяет журнал удалений как из обычного `.jsonl`, так и из
 * шифрованного/сжатого архива `anipulse-deletions-*.jsonl.gz(.enc)`.
 */
function readDeletionJournalSource(journalFile, { keyFile } = {}) {
  const resolved = path.resolve(String(journalFile));
  if (!fs.existsSync(resolved)) {
    throw new Error(`Deletion journal not found: ${resolved}`);
  }
  if (resolved.endsWith(".jsonl.gz.enc")) {
    const resolvedKeyFile = keyFile !== undefined ? keyFile : process.env.ANIPULSE_BACKUP_KEY_FILE;
    const key = loadEncryptionKey(resolvedKeyFile);
    const compressed = decryptBackup(fs.readFileSync(resolved), key);
    const text = zlib.gunzipSync(compressed).toString("utf8");
    return verifyDeletionJournalText(text, path.basename(resolved));
  }
  if (resolved.endsWith(".jsonl.gz")) {
    const text = zlib.gunzipSync(fs.readFileSync(resolved)).toString("utf8");
    return verifyDeletionJournalText(text, path.basename(resolved));
  }
  return readAndVerifyDeletionJournal(resolved);
}

function validateConfirmAsOf(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.trunc(value);
  const str = String(value || "").trim();
  if (!str) return null;
  if (/^\d{10,16}$/.test(str)) {
    const num = Number(str);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function workingJournalPath(outDir, options) {
  const dst = path.resolve(options.outDeletionJournalFile || resolveDeletionJournalFile(outDir));
  if (!dst.endsWith(".jsonl") || INCLUDED_SET.has(path.basename(dst))) {
    throw new Error("Invalid --out-deletion-journal: expected a dedicated .jsonl path");
  }
  return dst;
}

function assertJournalExtends(current, previous) {
  if (current.tipSeq < previous.tipSeq) throw new Error("Deletion journal regression detected");
  if (previous.tipSeq && current.entries[previous.tipSeq - 1].entryHash !== previous.tipHash) {
    throw new Error("Deletion journal prefix diverged from previous backup");
  }
}

function verifiedRestoreJournal(outDir, options, mode) {
  const file = String(options.deletionJournalFile || "").trim();
  if (!file) throw new Error("Fail-closed " + mode + " restore requires --deletion-journal");
  const tip = String(options.expectedDeletionTip || "").trim();
  const asOf = String(options.confirmDeletionsCompleteAsOf ?? "").trim();
  if (!tip && !asOf) {
    throw new Error("Fail-closed " + mode + " restore requires completeness anchor: --expected-deletion-tip or --confirm-deletions-complete-as-of");
  }
  const journal = readDeletionJournalSource(file, { keyFile: options.keyFile });
  if (tip && parseDeletionTip(tip).tip !== journal.tip) throw new Error("Deletion journal completeness mismatch");
  if (asOf) {
    const ts = validateConfirmAsOf(asOf);
    const ms = /^\d{10}$/.test(asOf) ? ts * 1000 : ts;
    if (!ms || ms > Date.now() || journal.entries.some(entry => entry.deletedAt > ms)) {
      throw new Error("Invalid --confirm-deletions-complete-as-of timestamp: must cover all deletions and not be in the future");
    }
  }
  const target = workingJournalPath(outDir, options);
  if (fs.existsSync(target)) assertJournalExtends(journal, readAndVerifyDeletionJournal(target));
  return { journal, target };
}

function readPauseFlag(outDir) {
  const file = path.join(outDir, "registration-paused.flag");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { seqFloor: 0 };
  if (!stat.isFile()) throw new Error("Invalid registration pause file");
  let flag;
  try { flag = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { throw new Error("Unreadable registration pause file"); }
  if (!Number.isSafeInteger(flag?.seqFloor) || flag.seqFloor < 0) throw new Error("Invalid registration pause seq floor");
  if (Object.hasOwn(flag, "restoring") && typeof flag.restoring !== "boolean") {
    throw new Error("Invalid registration pause restore status");
  }
  if (Object.hasOwn(flag, "restoreReceipt") &&
      (typeof flag.restoreReceipt !== "string" || !/^[a-f0-9]{64}$/.test(flag.restoreReceipt))) {
    throw new Error("withdrawal_review_required");
  }
  if (Object.hasOwn(flag, "withdrawalReviewId") && (
      !/^[a-f0-9]{32}$/.test(String(flag.withdrawalReviewId)) || typeof flag.withdrawalReviewId !== "string" ||
      !Number.isSafeInteger(flag.pausedAt) || flag.pausedAt <= 0 ||
      !flag.journalTip || !flag.restoreReceipt)) throw new Error("withdrawal_review_required");
  for (const field of ["expectedImages", "avatarReceipt"]) {
    if (Object.hasOwn(flag, field) && (!flag.withdrawalReviewId ||
        typeof flag[field] !== "string" || !/^[a-f0-9]{64}$/.test(flag[field]))) {
      throw new Error("avatar_review_required");
    }
  }
  if (Object.hasOwn(flag, "journalTip")) {
    try { parseDeletionTip(flag.journalTip); }
    catch { throw new Error("Invalid registration pause journal tip"); }
  }
  return flag;
}

// Обычная пауза блокирует лишь регистрации. До конца replay нельзя ни
// обслуживать прежние сеансы, ни выдавать промежуточный набор за новый снимок.
function assertRestoreComplete(dataDir) {
  let flag;
  try { flag = readPauseFlag(dataDir); }
  catch { throw new Error("RESTORE_NOT_READY: invalid or unreadable registration pause file"); }
  if (flag.restoring) throw new Error("RESTORE_NOT_READY: interrupted restore, repeat full restore before startup");
  if (flag.withdrawalReviewId || flag.restoreReceipt) throw new Error("RESTORE_NOT_READY: withdrawal_review_required");
}

function computeBundleSeqFloor(bundle, journal, minSeqOpt = 0) {
  let floor = Math.max(0, Math.trunc(Number(minSeqOpt) || 0));
  if (typeof bundle["users.json"] === "string") {
    const usersDb = JSON.parse(bundle["users.json"]);
    if (usersDb && typeof usersDb === "object") {
      if (Number(usersDb.seq) > floor) floor = Math.trunc(Number(usersDb.seq));
      if (Array.isArray(usersDb.users)) {
        for (const u of usersDb.users) {
          const id = Number(u && u.id) || 0;
          if (id > floor) floor = Math.trunc(id);
        }
      }
    }
  }
  if (typeof bundle["donations.json"] === "string") {
    const donationsDb = JSON.parse(bundle["donations.json"]);
    if (donationsDb && typeof donationsDb === "object") {
      for (const op of Object.values(donationsDb.operations || {})) {
        if (!op || typeof op !== "object") continue;
        for (const v of [op.userId, op.grantedUserId]) {
          const id = Number(v) || 0;
          if (id > floor) floor = Math.trunc(id);
        }
      }
      for (const item of (Array.isArray(donationsDb.history) ? donationsDb.history : [])) {
        if (!item || typeof item !== "object") continue;
        for (const v of [item.userId, item.grantedUserId]) {
          const id = Number(v) || 0;
          if (id > floor) floor = Math.trunc(id);
        }
      }
    }
  }
  if (journal) {
    if (journal.maxUserId > floor) floor = journal.maxUserId;
    if (journal.maxSeqFloor > floor) floor = journal.maxSeqFloor;
  }
  return floor;
}

/**
 * Диагностическая распаковка архива строго в изолированный каталог внутри `os.tmpdir()`.
 * Не выполняет replay удалений, не меняет `u.tv` и не ставит `registration-paused.flag`.
 */
function inspectBackup(backupFile, options = {}) {
  const outDir = options.outDir;
  if (!outDir) throw new Error("inspectBackup requires outDir");
  const resolvedOut = path.resolve(String(outDir));
  if (!isPathStrictlyInsideDir(resolvedOut, os.tmpdir())) {
    throw new Error(`--inspect is allowed ONLY into a directory inside os.tmpdir() (got ${resolvedOut})`);
  }

  const { bundle, encrypted } = readBackupBundle(backupFile, options);
  const { entriesToRestore, skipped } = validateAndCollectBundleEntries(bundle, resolvedOut, "inspect");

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
  return { ok: true, mode: "inspect", outDir: resolvedOut, restoredFiles, skipped, encrypted };
}

/**
 * Боевое DR-восстановление архива (fail-closed):
 * - Без `--deletion-journal` останавливается ДО записи на диск.
 * - При переданном `--deletion-journal` ОБЯЗАТЕЛЬНО проверяет цепочку `eventSeq`/`prevHash`/`entryHash`
 *   и требует внешний якорь полноты `--expected-deletion-tip <seq>:<hash>` или явное подтверждение
 *   оператора `--confirm-deletions-complete-as-of <ts>`.
 * - Идемпотентно применяет удаления аккаунтов (КП-1), поднимает монотонный пол `users.seq` и
 *   по умолчанию закрывает новые регистрации (`registration-paused.flag`), пока верхняя граница
 *   не подтверждена через `--confirm-seq <N>` (КП-2).
 * - По умолчанию инвалидирует все прежние сессии через epoch-based `u.tv` (`--invalidate-sessions`).
 */
function restoreBackup(backupFile, options = {}) {
  if (options.mode === "inspect") {
    return inspectBackup(backupFile, options);
  }

  const outDir = options.outDir;
  if (!outDir) throw new Error("restoreBackup requires outDir");
  const resolvedOut = path.resolve(String(outDir));
  // Журнал рабочей базы нельзя накладывать на восстановленный снимок по совпавшим ID.
  for (const name of ["sync.pending.json", "sync.pending.json.writing", "sync.json.writing"]) {
    if (fs.lstatSync(path.join(resolvedOut, name), { throwIfNoEntry: false })) {
      throw new Error("restore_target_conflict: " + name);
    }
  }

  // 1. Валидируем ВЕСЬ архив в памяти ДО записи первого файла на диск.
  const { bundle, encrypted } = readBackupBundle(backupFile, options);
  if (options.requireCore) requireCoreStores(bundle, encrypted);
  const { entriesToRestore, skipped, users: archivedUsers } =
    validateAndCollectBundleEntries(bundle, resolvedOut, "restore", options.quietLegacy);
  const hashes = archivedUsers.backupImageHashes;
  if (hashes) {
    // Служебная опись принадлежит зашифрованному архиву, а не рабочей базе.
    delete archivedUsers.backupImageHashes;
    entriesToRestore.find(([name]) => name === "users.json")[1] = JSON.stringify(archivedUsers);
  }
  if (options.requireCore && options.invalidateSessions === false) throw new Error("Strict restore requires session invalidation");
  if (options.requireCore) {
    checkRestoreTarget(bundle, resolvedOut);
    const flag = readPauseFlag(resolvedOut);
    if (existingImages(resolvedOut).length || flag.avatarReceipt) {
      if (!flag.avatarReceipt) throw new Error("restore_target_conflict: existing avatars");
      checkRestoredImages(resolvedOut, flag, validateUsers(fs.readFileSync(path.join(resolvedOut, "users.json"), "utf8")));
    }
  }
  // Осмотр остаётся точной копией. При восстановлении не возвращаем данные
  // с истёкшим сроком даже из снимков до введения ограничений.
  const restoredAt = Date.now();
  for (const entry of entriesToRestore) {
    entry[1] = archiveContent(entry[0], entry[1], restoredAt);
  }

  // 2. Fail-closed STOP-gate по журналу удалений ДО создания outDir.
  const { journal, target } = verifiedRestoreJournal(resolvedOut, options, "DR");
  const archivedSeq = JSON.parse(bundle["users.json"]).lastDeletionEventSeq ?? 0;
  if (!Number.isSafeInteger(archivedSeq) || archivedSeq < 0 || archivedSeq > journal.tipSeq) {
    throw new Error("Deletion journal is older than restored users");
  }
  // Не смешиваем очередь из другого цикла с восстановленной. Повтор того же
  // восстановления допустим, если все прежние отзывы будут воссозданы.
  const oldQueue = path.join(resolvedOut, "tg-revocations.json");
  if (fs.existsSync(oldQueue)) {
    const archived = JSON.parse(bundle["tg-revocations.json"] ?? "[]");
    const queued = JSON.parse(fs.readFileSync(oldQueue, "utf8"));
    const activeEvents = new Map(journal.entries.map(e => [e.userId, e]));
    const owners = new Map(JSON.parse(bundle["users.json"]).users.map(u => [Number(u.id), u]));
    const archivedById = new Map(Array.isArray(archived) ? archived.map(e => [e?.id, e]) : []);
    if (!Array.isArray(archived) || !Array.isArray(queued) || queued.some(item => {
      if (!item?.id) return true;
      if (archivedById.has(item.id)) return !isDeepStrictEqual(archivedById.get(item.id), item);
      const event = activeEvents.get(item.userId);
      const owner = owners.get(item.userId);
      return !event?.botLinkRevision || owner?.botLinkRevision !== event.botLinkRevision ||
        !isDeepStrictEqual(revocationFromDeletion(owner, event), item);
    })) {
      throw new Error("Existing revocation queue requires reconciliation in a clean restore directory");
    }
  }

  // 3. Проверка пола db.seq и --confirm-seq ДО записи на диск.
  const minSeqNum = options.minSeq !== undefined && options.minSeq !== null && options.minSeq !== ""
    ? Number(options.minSeq)
    : 0;
  if (!Number.isSafeInteger(minSeqNum) || minSeqNum < 0) {
    throw new Error(`Invalid --min-seq value: ${options.minSeq}`);
  }
  const usersFile = path.join(resolvedOut, "users.json");
  const oldUsers = fs.existsSync(usersFile) ? validateUsers(fs.readFileSync(usersFile, "utf8")) : null;
  const oldSeq = oldUsers?.seq ?? 0;
  // После снятия паузы и утраты рабочего журнала эта метка остаётся
  // независимой нижней границей для повторного восстановления поверх базы.
  const priorEvent = oldUsers?.lastDeletionEventSeq ?? 0;
  if (!Number.isSafeInteger(priorEvent) || priorEvent < 0 || priorEvent > journal.tipSeq) {
    throw new Error("Deletion journal is older than existing users");
  }
  const priorPause = readPauseFlag(resolvedOut);
  if (!options.requireCore && (priorPause.withdrawalReviewId || priorPause.restoreReceipt)) {
    throw new Error("withdrawal_review_required");
  }
  if (priorPause.journalTip) assertJournalExtends(journal, parseDeletionTip(priorPause.journalTip));
  const computedSeqFloor = Math.max(oldSeq, priorPause.seqFloor, computeBundleSeqFloor(bundle, journal, minSeqNum));
  if (!Number.isSafeInteger(computedSeqFloor)) throw new Error("Invalid computed seq floor");

  let confirmSeqNum = null;
  if (options.confirmSeq !== undefined && options.confirmSeq !== null && options.confirmSeq !== "") {
    confirmSeqNum = Number(options.confirmSeq);
    if (!Number.isSafeInteger(confirmSeqNum) || confirmSeqNum < 0) {
      throw new Error(`Invalid --confirm-seq value: ${options.confirmSeq}`);
    }
    if (confirmSeqNum < computedSeqFloor) {
      throw new Error(
        `--confirm-seq (${confirmSeqNum}) cannot be lower than computed seq floor (${computedSeqFloor})`,
      );
    }
  }
  if (options.requireCore && confirmSeqNum !== null) throw new Error("withdrawal_review_required");
  const finalSeqFloor = confirmSeqNum !== null ? Math.max(computedSeqFloor, confirmSeqNum) : computedSeqFloor;

  // 4. До первой замены данных закрываем регистрацию. При сбое она останется закрытой.
  ensureDir(resolvedOut);
  const pauseFlagFile = path.join(resolvedOut, "registration-paused.flag");
  const flagPayload = {
    pausedAt: Date.now(),
    reason: "dr_restore_unconfirmed_seq",
    seqFloor: finalSeqFloor,
    journalTip: journal.tip,
  };
  writeFileAtomicSync(pauseFlagFile, JSON.stringify({ ...flagPayload, restoring: true }), { fsync: true });
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const lines = journal.entries.map(entry => JSON.stringify(entry) + "\n").join("");
  writeFileAtomicSync(target, lines, { fsync: true });
  const restoredFiles = [];
  for (const [name, content] of entriesToRestore) {
    writeFileAtomicSync(path.join(resolvedOut, name), content, { fsync: true });
    restoredFiles.push(name);
  }

  // 5. Идемпотентный replay удалений аккаунтов из проверенного журнала (КП-1 + КП-3).
  // При повторном запросе учитываем последний выбор пользователя в порядке журнала.
  const latest = new Map();
  for (const entry of journal.entries) {
    latest.delete(entry.userId);
    latest.set(entry.userId, entry);
  }
  const replayedUserIds = [];
  for (const entry of latest.values()) {
    applyAccountDeletionToDir(resolvedOut, entry.userId, { unlinkDonations: true, deletionEntry: entry });
    replayedUserIds.push(entry.userId);
  }

  // 6. Применяем монотонный пол users.seq и epoch-инвалидацию сессий u.tv (КП-2).
  const invalidateSessions = options.invalidateSessions !== false;
  const usersDb = validateUsers(fs.readFileSync(usersFile, "utf8"));
  // До смены версии сессий записи всех остальных владельцев должны совпасть со снимком.
  const removed = options.requireCore && new Set(journal.entries.map(entry => String(entry.userId)));
  if (removed && !isDeepStrictEqual(
    usersDb.users, archivedUsers.users.filter(user => !removed.has(String(user.id)))
  )) throw new Error("restore_replay_mismatch");
  // Повторное восстановление может уже не найти удалённого пользователя.
  // Вернём блокировку до снятия паузы, не заменяя существующее требование сверки.
  if (usersDb.botReconciliationRequired && !needsBotReconciliation(resolvedOut)) {
    writeFileAtomicSync(path.join(resolvedOut, BOT_RECONCILIATION_FLAG),
      JSON.stringify({ required: true }), { fsync: true, exclusive: true });
  }
  delete usersDb.botReconciliationRequired;
  usersDb.seq = Math.max(usersDb.seq, finalSeqFloor);
  usersDb.lastDeletionEventSeq = journal.tipSeq;
  if (invalidateSessions) {
    const epochTv = Math.floor(Date.now() / 1000);
    for (const u of usersDb.users) u.tv = Math.max((Number(u.tv) || 0) + 1, epochTv);
  }
  writeFileAtomicSync(usersFile, JSON.stringify(usersDb), { fsync: true });

  const registrationPaused = confirmSeqNum === null;
  if (registrationPaused && options.requireCore) {
    flagPayload.restoreReceipt = restoreReceipt(bundle, resolvedOut);
    flagPayload.withdrawalState = withdrawalChecksum(resolvedOut, usersDb, {
      snapshot: bundle["sync.json"], removed,
    })();
    flagPayload.botCheck = needsBotReconciliation(resolvedOut);
    flagPayload.withdrawalReviewId = crypto.randomBytes(16).toString("hex");
    // Повтор мог добавить удаления. Учитываем только оставшиеся профили.
    const required = requiredImages(usersDb);
    if (hashes) flagPayload.expectedImages = imageReceipt(required, name => hashes[name]);
    if (priorPause.avatarReceipt) {
      flagPayload.avatarReceipt = imageReceipt(required, name => imageHash(fs.readFileSync(path.join(resolvedOut, "avatars", name))));
      checkRestoredImages(resolvedOut, flagPayload, usersDb);
    }
  }
  if (registrationPaused) writeFileAtomicSync(pauseFlagFile, JSON.stringify(flagPayload), { fsync: true });
  else fs.unlinkSync(pauseFlagFile);

  return {
    ok: true,
    mode: "restore",
    outDir: resolvedOut,
    restoredFiles,
    skipped,
    encrypted,
    replayedUserIds,
    botReconciliationRequired: needsBotReconciliation(resolvedOut),
    seqFloor: finalSeqFloor,
    registrationPaused,
    withdrawalReviewRequired: Boolean(flagPayload.withdrawalReviewId),
    sessionsInvalidated: invalidateSessions,
    journalTip: journal.tip,
  };
}

// Сверка вне каталога восстановления. В приложение не передаются письма,
// контакты или данные автора обращения. Содержимое файла не пишем в журнал.
function readWithdrawalFile(dir, file) {
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error("withdrawal_review_required");
  const relative = path.relative(fs.realpathSync(dir), fs.realpathSync(file));
  const link = fs.lstatSync(file);
  if (!link.isFile() || link.nlink !== 1 ||
      !(relative.startsWith(".." + path.sep) || path.isAbsolute(relative))) throw new Error("withdrawal_review_required");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== link.dev || stat.ino !== link.ino ||
        stat.size > 8 * 1024 * 1024 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
      throw new Error("withdrawal_review_required");
    }
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } finally { fs.closeSync(fd); }
}

// Снимок после повторения удалений. Сохраняем только сводную контрольную
// сумму, без второй копии профилей. Для правок меняется только users.json.
// Не повторяем вызов удаления для построения эталона. Сверяем владельца ключа
// целиком, включая старые семейные слоты, которых уже нет в списке профилей.
function checkReplayedSync({ snapshot, removed }, data) {
  const actual = data.toString("utf8");
  if (!removed.size && actual === snapshot) return;
  const expected = JSON.parse(snapshot);
  let changed = false;
  for (const key of Object.keys(expected.users)) {
    const owner = key.split("::", 1)[0];
    if (removed.has(owner)) {
      delete expected.users[key];
      changed = true;
    }
  }
  // В обычном случае не держим в памяти две разобранные базы синхронизации.
  if (actual === (changed ? JSON.stringify(expected) : snapshot)) return;
  if (!isDeepStrictEqual(JSON.parse(actual), expected)) throw new Error("restore_replay_mismatch");
}

function withdrawalChecksum(dir, db, replay) {
  const sums = INCLUDED_DATA_FILES.map(name => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (replay && name === "sync.json" && !stat) throw new Error("restore_replay_mismatch");
    if (!stat && name !== "users.json") return null;
    if (!stat?.isFile() || stat.nlink !== 1) throw new Error("withdrawal_review_required");
    const data = fs.readFileSync(file);
    if (replay && name === "sync.json") checkReplayedSync(replay, data);
    if (name === "users.json" && !isDeepStrictEqual(validateUsers(data.toString("utf8")), db)) {
      throw new Error("withdrawal_review_required");
    }
    return name === "users.json" ? null : crypto.createHash("sha256").update(data).digest("hex");
  });
  return () => crypto.createHash("sha256").update(JSON.stringify([sums, db])).digest("hex");
}

function hasRemainingLogin(user, loginCounts) {
  for (const p of ["vk", "yandex"]) {
    const id = user.linked?.[p];
    if (typeof id === "string" && /^[1-9]\d*$/.test(id) && loginCounts.get(p + ":" + id) === 1) return true;
  }
  // Технический адрес социального аккаунта и его внутренний пароль
  // не дают владельцу запасного способа войти. Берём известные форматы шлюза.
  if (typeof user.email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(user.email) ||
      user.email.toLowerCase().endsWith("@social.anipulse") || typeof user.pass !== "string" ||
      loginCounts.get("email:" + user.email.toLowerCase()) !== 1) return false;
  if (user.pass.startsWith("scrypt2$")) {
    return /^scrypt2\$(?:16384|32768)\$8\$1\$[^$]+\$[a-fA-F0-9]{64}$/.test(user.pass);
  }
  return /^[^:]+:[a-fA-F0-9]{64}$/.test(user.pass);
}

// Работаем в памяти до проверки всего пакета. Никаких запросов к провайдерам,
// удалений аккаунтов или отправки отзыва на старый адрес из архива.
function prepareWithdrawals(targets, db, botCheck) {
  const loginCounts = new Map();
  for (const user of db.users) {
    for (const key of ["email", "vk", "yandex"]) {
      const value = key === "email" ? user.email : user.linked?.[key];
      if (typeof value !== "string") continue;
      const name = key + ":" + value.toLowerCase();
      loginCounts.set(name, (loginCounts.get(name) || 0) + 1);
    }
  }
  let changes = 0;
  for (const [user, scopes] of targets) {
    for (const scope of scopes) {
      if (withdrawalMatchesUser(scope, user)) continue;
      if (scope === "disable_telegram_push") user.telegramPushEnabled = false;
      else if (scope === "unlink_telegram") {
        delete user.telegramId;
        delete user.telegramUsername;
        delete user.telegramLinkedAt;
      } else if (scope === "unlink_vk" || scope === "unlink_yandex") {
        if (!user.linked || typeof user.linked !== "object" || Array.isArray(user.linked)) {
          throw new Error("withdrawal_review_required");
        }
        delete user.linked[scope.slice(7)];
      } else throw new Error("withdrawal_review_required");
      if (scope === "unlink_vk" || scope === "unlink_telegram") {
        user.botLinkRevision = crypto.randomBytes(16).toString("hex");
        botCheck = true;
      }
      changes++;
    }
    if ((scopes.has("unlink_vk") || scopes.has("unlink_yandex")) && !hasRemainingLogin(user, loginCounts)) {
      throw new Error("withdrawal_review_required");
    }
  }
  return { changes, botCheck };
}

// Проверка фактически сохранённых настроек.
function withdrawalMatchesUser(scope, user) {
  switch (scope) {
    case "unlink_telegram":
      return ["telegramId", "telegramUsername", "telegramLinkedAt"].every(k => !Object.hasOwn(user, k));
    case "unlink_vk":
    case "unlink_yandex":
      return user.linked === undefined || (user.linked !== null && typeof user.linked === "object" &&
        !Array.isArray(user.linked) && !Object.hasOwn(user.linked, scope.slice(7)));
    case "disable_telegram_push": return user.telegramPushEnabled === false;
    case "manual": return true;
    default: return false;
  }
}

function verifyWithdrawalReview(dir, flag, db, journal, targetSeq, options) {
  const { withdrawalReview, withdrawalRegister, withdrawalCount } = options;
  const fail = () => { throw new Error("withdrawal_review_required"); };
  if (!flag.restoreReceipt && !flag.withdrawalReviewId) {
    if (options.correction !== undefined) fail();
    if (withdrawalReview !== undefined || withdrawalRegister !== undefined ||
        withdrawalCount !== undefined || options.reviewOnly) fail();
    return;
  }
  if (!flag.withdrawalReviewId || !Number.isSafeInteger(withdrawalCount) || withdrawalCount < 0) fail();
  let review, register;
  try {
    register = readWithdrawalFile(dir, withdrawalRegister);
    review = readWithdrawalFile(dir, withdrawalReview);
  } catch { fail(); }
  const exact = (obj, fields) => obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).length === fields.length && fields.every(k => Object.hasOwn(obj, k));
  if (!exact(review, ["restoreId", "reviewedAt", "linksChecked", "entries"]) ||
      review.restoreId !== flag.withdrawalReviewId || review.linksChecked !== true ||
      !Number.isSafeInteger(review.reviewedAt) || review.reviewedAt < flag.pausedAt ||
      review.reviewedAt > Date.now() || !Array.isArray(review.entries) ||
      review.entries.length !== withdrawalCount) fail();
  if (!exact(register, ["restoreId", "checkedAt", "entries"]) ||
      register.restoreId !== flag.withdrawalReviewId || !Number.isSafeInteger(register.checkedAt) ||
      register.checkedAt < flag.pausedAt || register.checkedAt > review.reviewedAt ||
      !Array.isArray(register.entries) || register.entries.length !== withdrawalCount) fail();
  if (!journal || journal.tip !== flag.journalTip || db.lastDeletionEventSeq !== journal.tipSeq) fail();
  const seen = new Set();
  const correction = options.correction;
  if (correction !== undefined && (!["plan", "apply"].includes(correction) || options.reviewOnly)) fail();
  if (typeof flag.botCheck !== "boolean" || (flag.botCheck && !needsBotReconciliation(dir))) fail();
  const checksum = withdrawalChecksum(dir, db);
  const receipts = register.entries.map(t => [t?.seq, t?.userId, t?.receivedAt, t?.scope]);
  const registerHash = crypto.createHash("sha256").update(JSON.stringify(receipts)).digest("hex");
  const applied = flag.withdrawalCorrection;
  if (!flag.withdrawalState || (applied !== undefined && (
      !exact(applied, ["at", "state", "registerHash", "botCheck"]) ||
      !Number.isSafeInteger(applied.at) || applied.at < flag.pausedAt || applied.at > review.reviewedAt ||
      applied.registerHash !== registerHash || typeof applied.botCheck !== "boolean" ||
      (applied.botCheck && !needsBotReconciliation(dir)) || correction !== undefined))) fail();
  if (checksum() !== (applied ? applied.state : flag.withdrawalState)) fail();
  const targets = new Map();
  const active = new Map(db.users.map(u => [u.id, u]));
  const removed = new Map(journal.entries.map(e => [e.userId, e.deletedAt]));
  const scopes = new Set(["delete_account", "unlink_telegram", "unlink_vk", "unlink_yandex", "disable_telegram_push", "manual"]);
  // Письма и журнал независимы. Даже при нуле обращений нельзя открывать
  // восстановленную базу, если в неё снова попал удалённый аккаунт.
  for (const id of removed.keys()) if (active.has(id)) fail();
  for (const [i, entry] of review.entries.entries()) {
    if (!exact(entry, ["seq", "userId", "receivedAt", "scope", "result"]) || entry.seq !== i + 1 ||
        !Number.isSafeInteger(entry.userId) || entry.userId < 1 || entry.userId > targetSeq ||
        !Number.isSafeInteger(entry.receivedAt) || entry.receivedAt < 1 || entry.receivedAt > review.reviewedAt) fail();
    const ticket = register.entries[i];
    if (!exact(ticket, ["seq", "userId", "receivedAt", "scope", "verified"]) ||
        ticket.verified !== true || ticket.seq !== entry.seq || ticket.userId !== entry.userId ||
        ticket.scope !== entry.scope || !scopes.has(ticket.scope) ||
        ticket.receivedAt !== entry.receivedAt || ticket.receivedAt > register.checkedAt) fail();
    const request = entry.userId + ":" + entry.receivedAt + ":" + entry.scope;
    if (seen.has(request)) fail();
    seen.add(request);
    if (removed.has(entry.userId)) {
      // Самостоятельное удаление после обращения может сделать отвязку
      // неактуальной. Не выдаём такой отзыв за запрос на удаление аккаунта.
      const expected = ticket.scope === "delete_account" ? "deleted" : "superseded_by_deletion";
      const at = removed.get(entry.userId);
      if (entry.result !== expected || at < entry.receivedAt || at > review.reviewedAt) fail();
    } else {
      const user = active.get(entry.userId);
      if (!user) fail();
      if (correction && entry.result === "approved" &&
          ["disable_telegram_push", "unlink_telegram", "unlink_yandex", "unlink_vk"].includes(ticket.scope)) {
        if (!targets.has(user)) targets.set(user, new Set());
        targets.get(user).add(ticket.scope);
      } else if (entry.result !== "reconciled" || !withdrawalMatchesUser(ticket.scope, user)) fail();
    }
  }
  if (correction) {
    const { changes, botCheck } = prepareWithdrawals(targets, db, needsBotReconciliation(dir));
    const planId = crypto.createHash("sha256").update(JSON.stringify([
      flag.withdrawalReviewId, flag.withdrawalState, journal.tip, targetSeq, registerHash,
      register.checkedAt, review.reviewedAt, review.entries.map(row => row.result), botCheck,
    ])).digest("hex");
    if (correction === "apply" && options.planId !== planId) fail();
    if (!changes) fail();
    return { changes, botCheck, state: checksum(), registerHash, planId };
  }
}

// Снимаем паузу регистрации только после проверки номеров и письменных отзывов.
function confirmSeqFloor(dataDir, seq, options = {}) {
  if (!dataDir) throw new Error("confirmSeqFloor requires dataDir");
  const targetSeq = Number(seq);
  if (!Number.isSafeInteger(targetSeq) || targetSeq < 1) {
    throw new Error(`Invalid --confirm-seq value (expected positive integer): ${seq}`);
  }
  const resolvedDir = path.resolve(String(dataDir));
  const usersFile = path.join(resolvedDir, "users.json");
  const db = validateUsers(fs.readFileSync(usersFile, "utf8"));
  const file = workingJournalPath(resolvedDir, options);
  const journal = fs.existsSync(file) ? readAndVerifyDeletionJournal(file) : null;
  const pauseFlagFile = path.join(resolvedDir, "registration-paused.flag");
  const flag = readPauseFlag(resolvedDir);
  if (flag.restoring) throw new Error("Cannot confirm seq during an incomplete restore");
  if (flag.journalTip) {
    const previous = parseDeletionTip(flag.journalTip);
    if (!journal) throw new Error("Restored deletion journal missing");
    assertJournalExtends(journal, previous);
  }
  const existingFloor = Math.max(db.seq, flag.seqFloor, journal?.maxSeqFloor || 0);
  if (targetSeq < existingFloor) {
    throw new Error(`--confirm-seq (${targetSeq}) is lower than current users.json floor (${existingFloor})`);
  }
  const plan = verifyWithdrawalReview(resolvedDir, flag, db, journal, targetSeq, options);
  if (flag.withdrawalReviewId) checkRestoredImages(resolvedDir, flag, db);
  if (options.correction !== undefined) {
    if (!plan) throw new Error("withdrawal_review_required");
    const { changes, planId, ...receipt } = plan;
    if (options.correction === "apply") {
      // Сначала блокируем синхронизацию ботов и фиксируем ожидаемый результат.
      // При обрыве между заменами файлов запуск останется запрещён.
      if (receipt.botCheck && !needsBotReconciliation(resolvedDir)) {
        writeFileAtomicSync(path.join(resolvedDir, BOT_RECONCILIATION_FLAG),
          JSON.stringify({ required: true }), { fsync: true, exclusive: true });
      }
      flag.withdrawalCorrection = { ...receipt, at: Date.now() };
      writeFileAtomicSync(pauseFlagFile, JSON.stringify(flag), { fsync: true });
      writeFileAtomicSync(usersFile, JSON.stringify(db), { encoding: "utf8", fsync: true });
    }
    return { ok: true, changes, planId, botCheck: receipt.botCheck, flagRemoved: false };
  }
  if (options.reviewOnly) return { ok: true, flagRemoved: false };
  db.seq = Math.max(existingFloor, targetSeq);
  writeFileAtomicSync(usersFile, JSON.stringify(db), { encoding: "utf8", fsync: true });

  let flagRemoved = false;
  try {
    fs.unlinkSync(pauseFlagFile);
    flagRemoved = true;
  } catch (err) {
    if (!err || err.code !== "ENOENT") throw err;
  }

  return {
    ok: true,
    dataDir: resolvedDir,
    seq: db.seq,
    flagRemoved,
  };
}

/**
 * Посылает loopback POST /alapi/internal/flush живому шлюзу перед чтением файлов данных.
 * При отсутствии файла токена (ENOENT) или остановке шлюза (ECONNREFUSED) логирует предупреждение
 * и продолжает (fail-open для offline-бэкапов).
 */
async function triggerPreBackupFlush(dataDir) {
  const tokenFile = path.join(dataDir, ".gateway-flush.token");
  let raw;
  try {
    raw = fs.readFileSync(tokenFile, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { attempted: false, ok: false, reason: "no_token_file" };
    }
    console.warn("[Backup] Pre-backup flush configuration unavailable; continuing offline");
    return { attempted: false, ok: false, reason: err.code || "read_error" };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn("[Backup] Malformed .gateway-flush.token; continuing without pre-backup flush");
    return { attempted: false, ok: false, reason: "malformed_token" };
  }

  const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
  const port = Number(parsed?.port);
  if (!token || token.length < 16 || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.warn("[Backup] Invalid .gateway-flush.token payload; continuing without pre-backup flush");
    return { attempted: false, ok: false, reason: "invalid_token_payload" };
  }

  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/alapi/internal/flush",
        method: "POST",
        headers: {
          "X-AniPulse-Flush-Token": token,
          "Content-Length": "0",
        },
        timeout: PRE_BACKUP_FLUSH_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          if (res.statusCode === 200) {
            console.log(`[Backup] Pre-backup loopback flush succeeded on 127.0.0.1:${port}`);
            resolve({ attempted: true, ok: true, status: 200 });
          } else {
            console.warn(`[Backup] Pre-backup loopback flush returned HTTP ${res.statusCode}; continuing`);
            resolve({ attempted: true, ok: false, status: res.statusCode });
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", (err) => {
      console.warn("[Backup] Pre-backup loopback flush failed; continuing");
      resolve({ attempted: true, ok: false, reason: err.code || err.message });
    });
    req.end();
  });
}

// Только штатные имена с UTC до минуты либо до секунды и необязательным суффиксом.
function archiveCreationStamp(name) {
  const match = /^anipulse-(backup|deletions|avatars)-(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})(?:-(\d{2})(?:-[a-f0-9]{4})?)?\.(json|jsonl|tar)\.gz(?:\.enc)?$/.exec(name);
  if (!match) return null;
  const [, stream, day, hour, minute, second = "00", type] = match;
  if ({ backup: "json", deletions: "jsonl", avatars: "tar" }[stream] !== type) return null;
  const stamp = `${day}_${hour}-${minute}-${second}`;
  const date = new Date(`${day}T${hour}:${minute}:${second}Z`);
  return formatDate(date) === stamp ? date.getTime() : null;
}

function listStreamArchives(backupDir, filterFn, publishedFile) {
  return fs.readdirSync(backupDir)
    .filter(filterFn)
    .map((f) => {
      const created = archiveCreationStamp(f);
      if (created === null) return null;
      const fullPath = path.join(backupDir, f);
      const stat = fs.lstatSync(fullPath, { bigint: true });
      if (!stat.isFile()) return null;
      if (stat.nlink !== 1n) {
        if (f.startsWith("anipulse-deletions-")) throw new Error("Linked deletion archive");
        return null;
      }
      return { name: f, path: fullPath, created, modified: stat.mtimeNs, published: publishedFile === fullPath };
    })
    .filter(Boolean)
    .sort((a, b) => b.created - a.created ||
      (a.modified > b.modified ? -1 : a.modified < b.modified ? 1 : 0) ||
      Number(b.published) - Number(a.published) || b.name.localeCompare(a.name));
}

function rotationPlan(backupDir, filterFn, publishedFile) {
  const all = listStreamArchives(backupDir, filterFn, publishedFile);
  if (!all.slice(0, MAX_BACKUPS).some(entry => entry.published)) {
    throw new Error("New archive falls outside retention window; check backup clock");
  }
  return all;
}

function applyRotation(all) {
  for (const old of all.slice(MAX_BACKUPS)) {
    const stat = fs.lstatSync(old.path, { throwIfNoEntry: false, bigint: true });
    if (!stat?.isFile() || stat.nlink !== 1n || stat.mtimeNs !== old.modified) continue;
    fs.unlinkSync(old.path);
    console.log(`[Backup] Removed old backup: ${old.name}`);
  }
}

function rotateBackupStream(backupDir, filterFn, publishedFile) {
  applyRotation(rotationPlan(backupDir, filterFn, publishedFile));
}

function prioritizePairs(files, retained, stream, type) {
  const names = new Set(files.map(entry => entry.name));
  const order = retained.map(({ name }) => name.replace("anipulse-backup-", "anipulse-" + stream + "-")
    .replace(".json.gz", "." + type + ".gz"));
  const keep = new Set(order.filter(name => names.has(name)));
  if (stream === "avatars") {
    // Старый таймер сохранял картинки чуть позже базы. Только при ротации
    // бережём первый подходящий архив до следующей базы. Это не доказательство
    // соответствия для отправки либо восстановления.
    const ascending = [...files].reverse();
    for (const [i, main] of retained.entries()) {
      if (keep.has(order[i])) continue;
      const next = retained[i - 1]?.created ?? Infinity;
      const candidate = ascending.find(file => file.created >= main.created && file.created < next &&
        !keep.has(file.name) && file.name.endsWith(".enc") === main.name.endsWith(".enc"));
      if (candidate) keep.add(candidate.name);
    }
  }
  files.sort((a, b) => Number(keep.has(b.name)) - Number(keep.has(a.name)));
}

function rotateSnapshotSet(backupDir, set) {
  const list = (stream, type, published) => rotationPlan(backupDir,
    f => f.startsWith("anipulse-" + stream + "-") && (f.endsWith("." + type + ".gz") || f.endsWith("." + type + ".gz.enc")),
    published);
  const mains = list("backup", "json", set.main);
  const journals = list("deletions", "jsonl", set.journal);
  const images = list("avatars", "tar", set.images);
  // При одновременном запуске не удалять более свежий журнал или изображения.
  if (![mains, journals, images].every(files => files[0].published)) {
    throw new Error("Newer archive detected before snapshot rotation");
  }
  const retained = mains.slice(0, MAX_BACKUPS);
  prioritizePairs(journals, retained, "deletions", "jsonl");
  prioritizePairs(images, retained, "avatars", "tar");
  applyRotation(mains);
  applyRotation(images);
  applyRotation(journals);
}

function prepareDeletionJournal({ dataDir, backupDir, deletionJournalFile, key, useEncryption, timestamp }) {
  const resolvedJournal = deletionJournalFile
    ? path.resolve(String(deletionJournalFile))
    : resolveDeletionJournalFile(dataDir);
  if (!fs.existsSync(resolvedJournal)) {
    const hasArchive = fs.readdirSync(backupDir).some(f => /^anipulse-deletions-.*\.jsonl\.gz(?:\.enc)?$/.test(f));
    if (hasArchive || process.env.ANIPULSE_DELETION_JOURNAL_FILE) throw new Error("Missing deletion journal");
    return null;
  }

  const rawText = fs.readFileSync(resolvedJournal, "utf8");
  const current = verifyDeletionJournalText(rawText, path.basename(resolvedJournal));

  // Сверяемся с последним локальным архивом журнала удалений: запрещаем откат eventSeq и подмену префикса.
  const ext = useEncryption ? ".jsonl.gz.enc" : ".jsonl.gz";
  const prevList = listStreamArchives(
    backupDir,
    (f) => f.startsWith("anipulse-deletions-") && f.endsWith(ext),
  );
  if (prevList.length > 0) {
    const prevRaw = fs.readFileSync(prevList[0].path);
    const prevCompressed = useEncryption ? decryptBackup(prevRaw, key) : prevRaw;
    const prevText = zlib.gunzipSync(prevCompressed).toString("utf8");
    const prev = verifyDeletionJournalText(prevText, prevList[0].name);
    assertJournalExtends(current, prev);
  }

  const outFile = allocateUniqueBackupPath(backupDir, "anipulse-deletions", timestamp, ext);
  const compressed = zlib.gzipSync(Buffer.from(rawText, "utf8"));
  const output = useEncryption ? encryptBackup(compressed, key) : compressed;
  return { outFile, output, journalFile: resolvedJournal, tip: current.tip };
}

function readSnapshotRevision(dataDir) {
  const marker = path.join(dataDir, "snapshot-revision.json");
  let raw;
  try {
    raw = fs.readFileSync(marker, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
  let state;
  try { state = JSON.parse(raw); } catch { throw new Error("Malformed snapshot revision"); }
  if (!state || typeof state.revision !== "string" || !state.revision.trim() || state.pending !== false) {
    throw new Error("Pending or invalid snapshot revision");
  }
  return raw;
}

function collectSnapshot(dataDir, journalOptions) {
  // Две попытки позволяют закончить параллельный платёж, но никогда не публикуют смесь двух ревизий.
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = readSnapshotRevision(dataDir);
    const pending = needsBotReconciliation(dataDir);
    const bundle = {};
    for (const file of INCLUDED_DATA_FILES) {
      if (EXCLUDED_FILES.has(file)) continue;
      const fullPath = path.join(dataDir, file);
      const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected regular data file: " + file);
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(fullPath));
      bundle[file] = journalOptions.applyRetention ? archiveContent(file, raw, Date.now()) : raw;
    }
    const journalSnapshot = prepareDeletionJournal(journalOptions);
    const after = readSnapshotRevision(dataDir);
    if (before && !after) throw new Error("Missing snapshot revision");
    if (before !== after || pending !== needsBotReconciliation(dataDir)) continue;
    const { users } = validateAndCollectBundleEntries(bundle, path.resolve(dataDir), "backup");
    // В архиве хранится только признак сверки. Рабочий users.json не меняем.
    if (pending) {
      bundle["users.json"] = JSON.stringify({ ...users, botReconciliationRequired: true });
    } else if (Object.hasOwn(users, "botReconciliationRequired")) {
      delete users.botReconciliationRequired;
      bundle["users.json"] = JSON.stringify(users);
    }
    return { bundle, journalSnapshot };
  }
  throw new Error("Snapshot revision changed during both attempts");
}

// Основной файл завершает комплект. Общий суффикс резервируем для всех
// потоков, даже если предыдущая попытка успела записать только журнал.
function allocateSnapshotSet(backupDir, timestamp) {
  for (let attempt = 0; attempt < 33; attempt++) {
    const id = attempt ? timestamp + "-" + crypto.randomBytes(2).toString("hex") : timestamp;
    const files = {
      main: path.join(backupDir, "anipulse-backup-" + id + ".json.gz.enc"),
      journal: path.join(backupDir, "anipulse-deletions-" + id + ".jsonl.gz.enc"),
      images: path.join(backupDir, "anipulse-avatars-" + id + ".tar.gz.enc"),
    };
    if (Object.values(files).every(file => !fs.lstatSync(file, { throwIfNoEntry: false }))) return files;
  }
  throw new Error("Cannot allocate snapshot set");
}

function imageRevisions(db) {
  return db.users.filter(u => u.customAvatar || u.customBanner).map(u => [
    u.id, !!u.customAvatar, u.avatarRev, !!u.customBanner, u.bannerRev,
  ]);
}

// И опись, и tar получают одни и те же байты. Не переносим оставшиеся
// на диске старые аватары и посторонние файлы. На диске их не меняем.
function* captureImages(dataDir, db, hashes) {
  const folder = path.join(dataDir, "avatars");
  const names = requiredImages(db);
  if (names.size > MAX_AVATAR_ARCHIVE_ENTRIES) throw new Error("Too many images");
  if (names.size && !fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("avatar_review_required: missing directory");
  }
  for (const name of names) {
    const file = path.join(folder, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > MAX_AVATAR_ENTRY_BYTES) {
      throw new Error("avatar_review_required: missing or invalid image");
    }
    const data = fs.readFileSync(file);
    hashes[name] = imageHash(data);
    yield { name, data, mtimeSec: Math.floor(stat.mtimeMs / 1000) };
  }
}

// Не держим одновременно все исходники, полный tar и его сжатую копию.
// Заголовок тот же, что в encryptBackup. Лимит задаёт off-site приёмник.
async function encryptImages(entries, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const chunks = [];
  let size = 28;
  await pipeline(Readable.from(tarChunks(entries)), zlib.createGzip(), cipher, async source => {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > MAX_DELIVERY_BYTES) throw new Error("Images exceed delivery limit");
      chunks.push(chunk);
    }
  });
  return Buffer.concat([iv, cipher.getAuthTag(), ...chunks]);
}

async function captureSnapshotSet(dataDir, options) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const snapshot = collectSnapshot(dataDir, options);
    if (!snapshot.journalSnapshot) throw new Error("Missing deletion journal");
    requireCoreStores(snapshot.bundle, true);
    const db = validateUsers(snapshot.bundle["users.json"]);
    const hashes = {};
    let images, failure;
    try {
      images = await encryptImages(captureImages(dataDir, db, hashes), options.key);
    } catch (error) {
      failure = error;
    }
    // Между чтением базы и последним файлом могла смениться картинка
    // или исчезнуть сам аккаунт. Повторяем весь снимок, включая журнал.
    const current = validateUsers(fs.readFileSync(path.join(dataDir, "users.json"), "utf8"));
    const { journalFile, tip } = snapshot.journalSnapshot;
    if (!isDeepStrictEqual(imageRevisions(db), imageRevisions(current)) ||
        readAndVerifyDeletionJournal(journalFile).tip !== tip) continue;
    if (failure) throw failure;
    db.backupImageHashes = hashes;
    snapshot.bundle["users.json"] = JSON.stringify(db);
    return { ...snapshot, images };
  }
  throw new Error("Image revision changed during both attempts");
}

async function createBackup(options = {}) {
  if (options.snapshotSet && (!options.requireCore || options.allowUnencrypted)) {
    throw new Error("Snapshot set requires encrypted core stores");
  }
  const dataDir = options.dataDir || process.env.ANIPULSE_DATA_DIR || DEFAULT_DATA_DIR;
  const backupDir = options.backupDir || process.env.ANIPULSE_BACKUP_DIR || DEFAULT_BACKUP_DIR;
  const keyFile = options.keyFile !== undefined ? options.keyFile : process.env.ANIPULSE_BACKUP_KEY_FILE;
  const allowUnencrypted = Boolean(options.allowUnencrypted);

  const retentionMode = options.retentionMode ?? process.env.ANIPULSE_RETENTION_MODE ?? "preview";
  if (!["preview", "apply"].includes(retentionMode)) throw new Error("invalid_retention_mode");
  const useEncryption = Boolean(keyFile);
  if (!useEncryption && !allowUnencrypted) {
    throw new Error("ANIPULSE_BACKUP_KEY_FILE is required (pass allowUnencrypted or --allow-unencrypted to create plaintext backup)");
  }

  ensureBackupDir(backupDir);
  if (!fs.existsSync(dataDir)) {
    throw new Error("Missing data directory for users.json");
  }

  // Перед чтением снимка просим живой шлюз сбросить RAM-буферы на диск.
  assertRestoreComplete(dataDir);
  const flush = await triggerPreBackupFlush(dataDir);
  if (!flush.ok && fs.existsSync(path.join(dataDir, "sync.pending.json"))) {
    throw new Error("Uncheckpointed sync changes: gateway flush required");
  }

  const key = useEncryption ? loadEncryptionKey(keyFile) : null;
  const timestamp = formatDate();
  const ext = useEncryption ? ".json.gz.enc" : ".json.gz";
  const set = options.snapshotSet ? allocateSnapshotSet(backupDir, timestamp) : null;
  const backupFile = set?.main ?? allocateUniqueBackupPath(backupDir, "anipulse-backup", timestamp, ext);

  console.log(`[Backup] Starting backup from ${dataDir} to ${backupFile}...`);

  const journalOptions = {
    applyRetention: retentionMode === "apply",
    dataDir, backupDir, deletionJournalFile: options.deletionJournalFile, key, useEncryption, timestamp,
  };
  const { bundle, journalSnapshot, images } = set
    ? await captureSnapshotSet(dataDir, journalOptions)
    : collectSnapshot(dataDir, journalOptions);

  if (options.requireCore) {
    if (!set) {
      requireCoreStores(bundle, useEncryption);
      const db = validateUsers(bundle["users.json"]);
      const hashes = {};
      for (const entry of captureImages(dataDir, db, hashes)) { /* нужна только опись */ }
      if (Object.keys(hashes).length) {
        db.backupImageHashes = hashes;
        bundle["users.json"] = JSON.stringify(db);
      }
    }
    // При preview сохраняем исходный снимок, но до публикации и ротации
    // проверяем те же даты, которые потребуются при восстановлении.
    if (retentionMode === "preview") {
      const now = Date.now();
      for (const [file, raw] of Object.entries(bundle)) archiveContent(file, raw, now);
    }
  }
  const jsonStr = JSON.stringify(bundle);
  const compressed = zlib.gzipSync(Buffer.from(jsonStr, "utf8"));
  const output = useEncryption ? encryptBackup(compressed, key) : compressed;
  if (set) {
    if (Math.max(output.length, journalSnapshot.output.length) > MAX_DELIVERY_BYTES) {
      throw new Error("Snapshot exceeds delivery limit");
    }
    assertRestoreComplete(dataDir);
    journalSnapshot.outFile = set.journal;
  }
  // Готовый журнал публикуем первым. Не ротируем ни один поток при частичной записи.
  if (journalSnapshot) writeFileAtomicSync(journalSnapshot.outFile, journalSnapshot.output, { fsync: true, exclusive: true });
  if (set) writeFileAtomicSync(set.images, images, { fsync: true, exclusive: true });
  writeFileAtomicSync(backupFile, output, { fsync: true, exclusive: true });
  if (set) {
    rotateSnapshotSet(backupDir, set);
  } else {
    if (journalSnapshot) {
      rotateBackupStream(
        backupDir,
        f => f.startsWith("anipulse-deletions-") && (f.endsWith(".jsonl.gz") || f.endsWith(".jsonl.gz.enc")),
        journalSnapshot.outFile,
      );
    }
    rotateBackupStream(
      backupDir,
      f => f.startsWith("anipulse-backup-") && (f.endsWith(".json.gz") || f.endsWith(".json.gz.enc")),
      backupFile,
    );
  }
  console.log("[Backup] Saved " + backupFile + " (files=" + Object.keys(bundle).length + ")");
  return backupFile;
}

// ===== Чистый POSIX ustar tar для отдельного зашифрованного потока аватаров/баннеров (Q2-B6) =====

function writeTarOctal(buf, offset, length, value) {
  const oct = Math.max(0, Math.trunc(value)).toString(8);
  const width = length - 1;
  if (oct.length > width) {
    throw new Error(`Tar octal overflow for value ${value}`);
  }
  const padded = oct.padStart(width, "0");
  buf.write(padded, offset, width, "ascii");
  buf[offset + width] = 0;
}

function createTarBuffer(entries) {
  return Buffer.concat([...tarChunks(entries)]);
}

function* tarChunks(entries) {
  for (const { name, data, mtimeSec = Math.floor(Date.now() / 1000) } of entries) {
    if (!AVATAR_ENTRY_RE.test(name)) {
      throw new Error(`Refusing to archive invalid avatar entry name: ${name}`);
    }
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (payload.length > MAX_AVATAR_ENTRY_BYTES) {
      throw new Error(`Avatar entry ${name} exceeds max size (${payload.length} bytes)`);
    }
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(name.length, 100), "ascii");
    writeTarOctal(header, 100, 8, 0o600);
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, payload.length);
    writeTarOctal(header, 136, 12, mtimeSec);
    header.fill(0x20, 148, 156); // placeholder spaces for checksum
    header[156] = 0x30; // '0' regular file
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");

    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    const sumStr = sum.toString(8).padStart(6, "0");
    header.write(sumStr, 148, 6, "ascii");
    header[154] = 0;
    header[155] = 0x20;

    yield header;
    if (payload.length > 0) {
      yield payload;
      const rem = payload.length % 512;
      if (rem !== 0) yield Buffer.alloc(512 - rem, 0);
    }
  }
  yield Buffer.alloc(1024, 0);
}

function isZeroBlock(buf, offset) {
  for (let i = 0; i < 512; i++) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

function readTarString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end++;
  return buf.toString("utf8", offset, end);
}

function parseTarBuffer(tarBuf, { copy = true } = {}) {
  if (!Buffer.isBuffer(tarBuf) || tarBuf.length < 1024 || tarBuf.length % 512 !== 0) {
    throw new Error("Invalid tar archive size");
  }
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tarBuf.length) {
    if (isZeroBlock(tarBuf, offset)) {
      break;
    }
    const header = tarBuf.subarray(offset, offset + 512);
    const storedChecksumStr = readTarString(header, 148, 8).trim();
    if (!/^[0-7]+$/.test(storedChecksumStr)) {
      throw new Error("Corrupt tar header checksum");
    }
    const storedChecksum = parseInt(storedChecksumStr, 8);
    let computedChecksum = 0;
    for (let i = 0; i < 512; i++) {
      computedChecksum += (i >= 148 && i < 156) ? 0x20 : header[i];
    }
    if (computedChecksum !== storedChecksum) {
      throw new Error("Tar header checksum mismatch");
    }

    const typeflag = header[156];
    if (typeflag !== 0x30 && typeflag !== 0) {
      throw new Error(`Unsupported tar entry typeflag: ${typeflag}`);
    }

    const prefix = readTarString(header, 345, 155);
    const baseName = readTarString(header, 0, 100);
    const fullName = prefix ? `${prefix}/${baseName}` : baseName;
    if (
      !fullName
      || fullName.includes("/")
      || fullName.includes("\\")
      || fullName.includes("..")
      || fullName.includes("\0")
      || !AVATAR_ENTRY_RE.test(fullName)
    ) {
      throw new Error(`Unsafe or disallowed avatar entry in archive: ${fullName}`);
    }

    const sizeStr = readTarString(header, 124, 12).trim();
    if (!/^[0-7]+$/.test(sizeStr)) {
      throw new Error(`Invalid tar entry size for ${fullName}`);
    }
    const size = parseInt(sizeStr, 8);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_AVATAR_ENTRY_BYTES) {
      throw new Error(`Avatar entry ${fullName} has invalid size: ${size}`);
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBuf.length) {
      throw new Error(`Truncated tar entry data for ${fullName}`);
    }

    const view = tarBuf.subarray(dataStart, dataEnd);
    entries.push({
      name: fullName,
      data: copy ? Buffer.from(view) : view,
    });
    if (entries.length > MAX_AVATAR_ARCHIVE_ENTRIES) {
      throw new Error("Avatar archive exceeds maximum allowed entry count");
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }
  return entries;
}

// Восстановление файлов идёт отдельным шагом. Список задаёт основная база
// после применения удалений, а не случайный набор картинок из другого снимка.
function requiredImages(db) {
  const names = new Set();
  for (const user of db.users) {
    if (user.customAvatar) names.add(user.id + ".img");
    if (user.customBanner) names.add("banner_" + user.id + ".img");
  }
  return names;
}

function existingImages(dir) {
  const folder = path.join(dir, "avatars");
  const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) throw new Error("restore_target_conflict: avatars");
  const names = fs.readdirSync(folder).filter(name => AVATAR_ENTRY_RE.test(name));
  for (const name of names) {
    const file = fs.lstatSync(path.join(folder, name));
    if (!file.isFile() || file.nlink !== 1 || file.size > MAX_AVATAR_ENTRY_BYTES) {
      throw new Error("restore_target_conflict: avatar file");
    }
  }
  return names;
}

function imageHash(bytes) {
  if (!bytes?.length) throw new Error("avatar_review_required: отсутствуют аватары или баннеры");
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function imageReceipt(names, hash) {
  const sums = [...names].sort().map(name => [name, hash(name)]);
  return crypto.createHash("sha256").update(JSON.stringify(sums)).digest("hex");
}

function checkRestoredImages(dir, flag, db) {
  const files = existingImages(dir);
  const required = requiredImages(db);
  if (!files.length && !required.size && !flag.avatarReceipt) return;
  if (files.length !== required.size || files.some(name => !required.has(name)) ||
      (flag.expectedImages && flag.expectedImages !== flag.avatarReceipt) ||
      flag.avatarReceipt !== imageReceipt(files, name => imageHash(fs.readFileSync(path.join(dir, "avatars", name))))) {
    throw new Error("avatar_review_required");
  }
}

function avatarEntryUserId(name) {
  const m = String(name).match(/^(?:banner_)?(\d+)\.img$/);
  return m ? Number(m[1]) : null;
}

/**
 * Создаёт отдельный зашифрованный архив аватаров и баннеров `anipulse-avatars-*.tar.gz.enc`
 * (строго ВНЕ основного JSON-бандла) с независимой ротацией MAX_BACKUPS=14.
 */
async function backupAvatars(options = {}) {
  const dataDir = options.dataDir || process.env.ANIPULSE_DATA_DIR || DEFAULT_DATA_DIR;
  const backupDir = options.backupDir || process.env.ANIPULSE_BACKUP_DIR || DEFAULT_BACKUP_DIR;
  const keyFile = options.keyFile !== undefined ? options.keyFile : process.env.ANIPULSE_BACKUP_KEY_FILE;
  const allowUnencrypted = Boolean(options.allowUnencrypted);

  const useEncryption = Boolean(keyFile);
  if (!useEncryption && !allowUnencrypted) {
    throw new Error("ANIPULSE_BACKUP_KEY_FILE is required (pass allowUnencrypted or --allow-unencrypted to create plaintext avatar backup)");
  }

  ensureBackupDir(backupDir);
  assertRestoreComplete(dataDir);
  const avatarsDir = path.join(dataDir, "avatars");
  if (!fs.lstatSync(avatarsDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Missing or invalid avatars directory");
  }

  const key = useEncryption ? loadEncryptionKey(keyFile) : null;
  const names = fs.readdirSync(avatarsDir).sort();
  const entries = [];
  for (const name of names) {
    if (!AVATAR_ENTRY_RE.test(name)) continue;
    const fullPath = path.join(avatarsDir, name);
    const stat = fs.lstatSync(fullPath);
    if (!stat.isFile() || stat.size > MAX_AVATAR_ENTRY_BYTES) throw new Error("Invalid avatar file: " + name);
    entries.push({ name, data: fs.readFileSync(fullPath), mtimeSec: Math.floor(stat.mtimeMs / 1000) });
  }

  const tarBuf = createTarBuffer(entries);
  const compressed = zlib.gzipSync(tarBuf);
  const output = useEncryption ? encryptBackup(compressed, key) : compressed;

  const timestamp = formatDate();
  const ext = useEncryption ? ".tar.gz.enc" : ".tar.gz";
  const archiveFile = allocateUniqueBackupPath(backupDir, "anipulse-avatars", timestamp, ext);
  writeFileAtomicSync(archiveFile, output, { fsync: true, exclusive: true });

  rotateBackupStream(
    backupDir,
    (f) => f.startsWith("anipulse-avatars-") && (f.endsWith(".tar.gz") || f.endsWith(".tar.gz.enc")),
    archiveFile,
  );
  console.log(`[Backup] Saved avatars archive ${archiveFile} (${(output.length / 1024).toFixed(1)} KB, files=${entries.length})`);
  return archiveFile;
}

function readAvatarPayload(archiveFile, keyFile) {
  const raw = fs.readFileSync(archiveFile);
  if (!archiveFile.endsWith(".enc")) return raw;
  return decryptBackup(raw, loadEncryptionKey(keyFile === undefined ? process.env.ANIPULSE_BACKUP_KEY_FILE : keyFile));
}

/**
 * Восстанавливает отдельный архив аватаров в `<outDir>/avatars/` с правами 0600.
 * Требует `deletionJournalFile`, проверяет цепочку журнала и требует
 * якорь полноты `--expected-deletion-tip` или валидный `--confirm-deletions-complete-as-of`
 * ДО создания `outDir`, НЕ восстанавливает файлы удалённых `userId` и удаляет уже существующие.
 */
function restoreAvatars(archiveFile, options = {}) {
  const outDir = options.outDir;
  if (!outDir) throw new Error("restoreAvatars requires outDir");
  const resolvedOut = path.resolve(String(outDir));

  const { journal, target } = verifiedRestoreJournal(resolvedOut, options, "avatar");
  const deletedIds = new Set(journal.entries.map(entry => entry.userId));
  const flag = readPauseFlag(resolvedOut);
  const strict = Boolean(flag.withdrawalReviewId || flag.restoreReceipt);
  if (flag.restoring) throw new Error("RESTORE_NOT_READY: incomplete restore");
  if (flag.journalTip && journal.tip !== flag.journalTip) throw new Error("Deletion journal mismatch for images");
  const usersFile = path.join(resolvedOut, "users.json");
  const db = fs.existsSync(usersFile) ? validateUsers(fs.readFileSync(usersFile, "utf8")) : null;
  if (db && ((db.lastDeletionEventSeq ?? 0) > journal.tipSeq || db.users.some(u => deletedIds.has(u.id)))) {
    throw new Error("Deletion journal inconsistent with restored users");
  }
  if (options.requireCore && !strict) throw new Error("restore_target_conflict: no pending restore");
  if (strict) {
    if (!db || !flag.withdrawalReviewId || !archiveFile.endsWith(".enc")) throw new Error("avatar_review_required");
    if (!fs.existsSync(target) || readAndVerifyDeletionJournal(target).tip !== journal.tip ||
        db.lastDeletionEventSeq !== journal.tipSeq) throw new Error("Restored deletion journal missing or inconsistent");
    if (withdrawalChecksum(resolvedOut, db)() !== (flag.withdrawalCorrection?.state ?? flag.withdrawalState)) {
      throw new Error("withdrawal_review_required");
    }
  }

  const encrypted = archiveFile.endsWith(".enc");
  const entries = parseTarBuffer(zlib.gunzipSync(readAvatarPayload(archiveFile, options.keyFile)), { copy: false });

  const avatarsOutDir = path.join(resolvedOut, "avatars");
  const required = strict ? requiredImages(db) : null;
  const skippedDeleted = [];
  const selected = new Map();
  for (const { name, data } of entries) {
    if (deletedIds.has(avatarEntryUserId(name))) {
      skippedDeleted.push(name);
      continue;
    }
    if (required && !required.has(name)) continue;
    if (selected.has(name)) throw new Error("avatar_review_required: duplicate image");
    selected.set(name, data);
  }

  // Проверить весь комплект до первой записи. Повтор после обрыва может
  // дополнить файлы, но не подменить уже существующее изображение.
  const receipt = required && imageReceipt(required, name => imageHash(selected.get(name)));
  if (strict && flag.avatarReceipt && flag.avatarReceipt !== receipt) {
    throw new Error("restore_target_conflict: avatar archive changed");
  }
  if (strict && flag.expectedImages && flag.expectedImages !== receipt) {
    throw new Error("avatar_review_required: image archive does not match main snapshot");
  }
  const existing = new Set(existingImages(resolvedOut));
  for (const name of existing) {
    if (deletedIds.has(avatarEntryUserId(name))) continue;
    if (!strict && !selected.has(name)) continue;
    if (!selected.get(name)?.equals(fs.readFileSync(path.join(avatarsOutDir, name)))) {
      throw new Error("restore_target_conflict: avatar already exists");
    }
  }
  if (strict && !flag.expectedImages) {
    // Старый снимок без описи. Фиксируем выбранный комплект до первой записи.
    flag.expectedImages = receipt;
    writeFileAtomicSync(path.join(resolvedOut, "registration-paused.flag"), JSON.stringify(flag), { fsync: true });
  }
  ensureDir(resolvedOut);
  ensureDir(avatarsOutDir);
  const restoredFiles = [];
  for (const [name, data] of selected) {
    if (!existing.has(name)) {
      writeFileAtomicSync(path.join(avatarsOutDir, name), data, { fsync: true, exclusive: true });
    }
    restoredFiles.push(name);
  }

  const removedDeleted = [];
  for (const uid of deletedIds) {
    for (const fname of [`${uid}.img`, `banner_${uid}.img`]) {
      const fp = path.join(avatarsOutDir, fname);
      try {
        fs.unlinkSync(fp);
        removedDeleted.push(fname);
      } catch (err) {
        if (!err || err.code !== "ENOENT") throw err;
      }
    }
  }

  if (strict) {
    flag.avatarReceipt = receipt;
    checkRestoredImages(resolvedOut, flag, db);
    writeFileAtomicSync(path.join(resolvedOut, "registration-paused.flag"), JSON.stringify(flag), { fsync: true });
  }
  return {
    ok: true,
    outDir: resolvedOut,
    avatarsDir: avatarsOutDir,
    restoredFiles,
    skippedDeleted,
    removedDeleted,
    encrypted,
  };
}

// Исключения JSON, файловой системы и архиватора могут содержать фрагменты
// данных, пути и пользовательский ввод. В журнал выводим только категорию.
function backupErrorCategory(err) {
  if (err instanceof SyntaxError) return "invalid_json";
  if (["ENOENT", "EACCES", "EPERM", "ENOSPC", "EROFS", "EIO"].includes(err?.code)) return err.code;
  const message = String(err?.message || "");
  if (message === "restore_replay_mismatch") return "restore_replay_mismatch";
  if (message.includes("avatar_review_required")) return "avatar_review_required";
  if (message.includes("withdrawal_review_required")) return "withdrawal_review_required";
  if (message.startsWith("restore_target_conflict:")) return "restore_target_conflict";
  if (/retention_timestamp|report retention|invalid_timestamp/i.test(message)) return "retention_review_required";
  if (/journal|deletion.tip|deletions.complete/i.test(message)) return "check_deletion_journal";
  if (/seq|pause|incomplete restore/i.test(message)) return "check_registration_state";
  if (/key|encrypt|authenticate|decrypt/i.test(message)) return "check_key_and_archive";
  if (/users\.json|sync\.json|donations\.json|обязательные данные/i.test(message)) return "invalid_core";
  return "backup_failed";
}

function requireArgValue(args, index, flag) {
  const next = args[index + 1];
  if (!next || next.startsWith("--")) {
    throw new Error(`Usage error: ${flag} requires a value`);
  }
  return next;
}

if (require.main === module) {
  const USAGE = [
    "Usage:",
    "  --snapshot-set: create journal, active images and main archive together (requires --require-core)",
    "  --require-core: require encrypted users, sync and donations for snapshot or --verify (always enforced on --restore)",
    "  --restore invalidates sessions and requires a separate --confirm-seq with --withdrawal-register, --withdrawal-review and --withdrawal-count",
    "  node backup.js [--allow-unencrypted] [--key-file <path>] [--data-dir <dir>] [--backup-dir <dir>] [--deletion-journal <path>]",
    "  node backup.js --backup-avatars [--allow-unencrypted] [--key-file <path>] [--data-dir <dir>] [--backup-dir <dir>]",
    "  node backup.js --verify <archive> [--key-file <path>]",
    "  node backup.js --inspect <archive> --out-dir <tmpDir> [--key-file <path>]",
    "  node backup.js --restore <archive> --out-dir <dir> [--key-file <path>] --deletion-journal <path> (--expected-deletion-tip <seq:hash> | --confirm-deletions-complete-as-of <ts>) [--out-deletion-journal <path>] [--min-seq <N>] [--invalidate-sessions]",
    "  node backup.js --restore-avatars <archive> --out-dir <dir> [--key-file <path>] --deletion-journal <path> (--expected-deletion-tip <seq:hash> | --confirm-deletions-complete-as-of <ts>) [--out-deletion-journal <path>]",
    "  node backup.js (--plan-withdrawals <N> | --apply-withdrawals <N> | --check-withdrawals <N> | --confirm-seq <N>) [--data-dir <dir>] [--out-deletion-journal <path>] [--withdrawal-register <absolute-file> --withdrawal-review <absolute-file> --withdrawal-count <N>] [--withdrawal-plan-id <digest>]",
  ].join("\n");

  const args = process.argv.slice(2);
  let allowUnencrypted = false;
  let requireCore = false;
  let snapshotSet = false;
  let backupAvatarsFlag = false;
  let verifyTarget = "";
  let inspectTarget = "";
  let restoreTarget = "";
  let restoreAvatarsTarget = "";
  let outDir = "";
  let dataDir;
  let backupDir;
  let keyFile;
  let deletionJournalFile = "";
  let outDeletionJournalFile;
  let expectedDeletionTip = "";
  let confirmDeletionsCompleteAsOf = "";
  let minSeq;
  let confirmSeq;
  let reviewOnly = false;
  let correction, planId;
  let withdrawalRegister;
  let withdrawalReview;
  let withdrawalCount;
  let invalidateSessions = true;

  try {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--allow-unencrypted") {
        allowUnencrypted = true;
      } else if (arg === "--require-core") {
        requireCore = true;
      } else if (arg === "--snapshot-set") {
        snapshotSet = true;
      } else if (arg === "--backup-avatars") {
        backupAvatarsFlag = true;
      } else if (arg === "--verify") {
        verifyTarget = requireArgValue(args, i, "--verify");
        i++;
      } else if (arg === "--inspect") {
        inspectTarget = requireArgValue(args, i, "--inspect");
        i++;
      } else if (arg === "--restore") {
        restoreTarget = requireArgValue(args, i, "--restore");
        i++;
      } else if (arg === "--restore-avatars") {
        restoreAvatarsTarget = requireArgValue(args, i, "--restore-avatars");
        i++;
      } else if (arg === "--out-dir") {
        outDir = requireArgValue(args, i, "--out-dir");
        i++;
      } else if (arg === "--data-dir") {
        dataDir = requireArgValue(args, i, "--data-dir");
        i++;
      } else if (arg === "--backup-dir") {
        backupDir = requireArgValue(args, i, "--backup-dir");
        i++;
      } else if (arg === "--key-file") {
        keyFile = requireArgValue(args, i, "--key-file");
        i++;
      } else if (arg === "--deletion-journal") {
        deletionJournalFile = requireArgValue(args, i, "--deletion-journal");
        i++;
      } else if (arg === "--out-deletion-journal") {
        outDeletionJournalFile = requireArgValue(args, i, "--out-deletion-journal");
        i++;
      } else if (arg === "--expected-deletion-tip") {
        expectedDeletionTip = requireArgValue(args, i, "--expected-deletion-tip");
        i++;
      } else if (arg === "--confirm-deletions-complete-as-of") {
        confirmDeletionsCompleteAsOf = requireArgValue(args, i, "--confirm-deletions-complete-as-of");
        i++;
      } else if (arg === "--min-seq") {
        minSeq = requireArgValue(args, i, "--min-seq");
        i++;
      } else if (arg === "--withdrawal-register") {
        if (withdrawalRegister !== undefined) throw new Error("Invalid register");
        withdrawalRegister = requireArgValue(args, i++, arg);
      } else if (arg === "--withdrawal-review") {
        if (withdrawalReview !== undefined) throw new Error("Invalid review");
        withdrawalReview = requireArgValue(args, i++, arg);
      } else if (arg === "--withdrawal-plan-id") {
        if (planId !== undefined) throw new Error("Invalid plan");
        planId = requireArgValue(args, i++, arg);
        if (!/^[a-f0-9]{64}$/.test(planId)) throw new Error("Invalid plan");
      } else if (arg === "--withdrawal-count") {
        if (withdrawalCount !== undefined) throw new Error("Invalid count");
        const count = requireArgValue(args, i++, arg);
        if (!/^(0|[1-9][0-9]*)$/.test(count)) throw new Error("Invalid count");
        withdrawalCount = Number(count);
      } else if (["--confirm-seq", "--check-withdrawals", "--plan-withdrawals", "--apply-withdrawals"].includes(arg)) {
        if (confirmSeq !== undefined) throw new Error("Invalid mode");
        reviewOnly = arg === "--check-withdrawals";
        if (arg === "--plan-withdrawals") correction = "plan";
        if (arg === "--apply-withdrawals") correction = "apply";
        confirmSeq = requireArgValue(args, i, arg);
        i++;
      } else if (arg === "--invalidate-sessions") {
        invalidateSessions = true;
      } else if (arg === "--no-invalidate-sessions") {
        invalidateSessions = false;
      } else {
        throw new Error(`Usage error: unknown argument ${arg}`);
      }
    }

    const standaloneConfirmSeq = Boolean(confirmSeq && !restoreTarget && !verifyTarget && !inspectTarget && !restoreAvatarsTarget && !backupAvatarsFlag);
    if (outDeletionJournalFile && !standaloneConfirmSeq && !restoreTarget && !restoreAvatarsTarget) {
      throw new Error("Usage error: --out-deletion-journal requires --restore, --restore-avatars or --confirm-seq");
    }
    const activeModes = [
      Boolean(verifyTarget),
      Boolean(inspectTarget),
      Boolean(restoreTarget),
      Boolean(restoreAvatarsTarget),
      Boolean(backupAvatarsFlag),
      standaloneConfirmSeq,
    ].filter(Boolean).length;
    if ((correction === "apply") !== (planId !== undefined)) throw new Error("Invalid plan");
    if (correction && (!dataDir || !path.isAbsolute(dataDir))) throw new Error("Invalid correction destination");
    if ((correction || reviewOnly || withdrawalRegister !== undefined || withdrawalReview !== undefined || withdrawalCount !== undefined) &&
        (!standaloneConfirmSeq || !withdrawalRegister || !withdrawalReview || !Number.isSafeInteger(withdrawalCount))) throw new Error("Invalid review");
    if (snapshotSet && (!requireCore || activeModes)) throw new Error("Invalid snapshot set mode");
    if (activeModes > 1) {
      throw new Error("Usage error: cannot combine multiple action flags");
    }
    if (requireCore && (inspectTarget || restoreAvatarsTarget || backupAvatarsFlag || standaloneConfirmSeq || allowUnencrypted)) {
      throw new Error("Usage error: --require-core is only for encrypted main snapshots");
    }
    const needsOutDir = Boolean(inspectTarget || restoreTarget || restoreAvatarsTarget);
    if (outDir && !needsOutDir) {
      throw new Error("Usage error: --out-dir requires --inspect, --restore, or --restore-avatars");
    }
    if (needsOutDir && !outDir) {
      throw new Error("Usage error: --inspect, --restore, and --restore-avatars require --out-dir <dir>");
    }
  } catch (err) {
    console.error("[Backup] Usage error\n" + USAGE);
    process.exit(1);
  }

  (async () => {
    if (verifyTarget) {
      const res = verifyBackup(verifyTarget, { keyFile, requireCore });
      const skipNote = res.skipped.length ? `; skipped legacy: ${res.skipped.join(", ")}` : "";
      console.log(`[Backup] VERIFY OK: ${res.files.length} files (${res.files.join(", ")})${skipNote}`);
      return;
    }
    if (inspectTarget) {
      const res = inspectBackup(inspectTarget, { keyFile, outDir });
      const skipNote = res.skipped.length ? `; skipped legacy: ${res.skipped.join(", ")}` : "";
      console.log(`[Backup] INSPECT OK: ${res.restoredFiles.length} files -> ${res.outDir}${skipNote}`);
      return;
    }
    if (restoreTarget) {
      const res = restoreBackup(restoreTarget, {
        keyFile, requireCore: true,
        outDir,
        deletionJournalFile,
        outDeletionJournalFile,
        expectedDeletionTip,
        confirmDeletionsCompleteAsOf,
        minSeq,
        confirmSeq,
        invalidateSessions,
      });
      const skipNote = res.skipped.length ? `; skipped legacy: ${res.skipped.join(", ")}` : "";
      console.log(
        `[Backup] RESTORE OK: ${res.restoredFiles.length} files -> ${res.outDir}; replayed=${res.replayedUserIds.length}; seqFloor=${res.seqFloor}; registrationPaused=${res.registrationPaused}; withdrawalReviewRequired=${res.withdrawalReviewRequired}; botReconciliationRequired=${res.botReconciliationRequired}${skipNote}`,
      );
      return;
    }
    if (restoreAvatarsTarget) {
      const res = restoreAvatars(restoreAvatarsTarget, {
        keyFile, requireCore: true,
        outDir,
        deletionJournalFile,
        outDeletionJournalFile,
        expectedDeletionTip,
        confirmDeletionsCompleteAsOf,
      });
      console.log(
        `[Backup] RESTORE AVATARS OK: ${res.restoredFiles.length} files -> ${res.avatarsDir}; skippedDeleted=${res.skippedDeleted.length}; removedDeleted=${res.removedDeleted.length}`,
      );
      return;
    }
    if (backupAvatarsFlag) {
      await backupAvatars({ allowUnencrypted, keyFile, dataDir, backupDir });
      return;
    }
    if (confirmSeq !== undefined) {
      const targetDataDir = dataDir || process.env.ANIPULSE_DATA_DIR || DEFAULT_DATA_DIR;
      const res = confirmSeqFloor(targetDataDir, confirmSeq, {
        outDeletionJournalFile, withdrawalRegister, withdrawalReview, withdrawalCount, reviewOnly, correction, planId,
      });
      if (correction) {
        if (correction === "plan") console.log(`[Backup] planId=${res.planId}`);
        console.log(`[Backup] WITHDRAWALS ${correction.toUpperCase()}: changes=${res.changes} botCheck=${res.botCheck} registration remains paused`);
        return;
      }
      console.log(reviewOnly ? "[Backup] WITHDRAWALS OK: registration remains paused" :
        `[Backup] CONFIRM SEQ OK: seq=${res.seq} flagRemoved=${res.flagRemoved}`);
      return;
    }
    await createBackup({ snapshotSet, requireCore, allowUnencrypted, keyFile, dataDir, backupDir, deletionJournalFile: deletionJournalFile || undefined });
  })().catch((err) => {
    console.error("[Backup] Fatal error:", backupErrorCategory(err));
    process.exit(1);
  });
}

module.exports = {
  backupErrorCategory,
  assertRestoreComplete,
  createBackup,
  backupAvatars,
  restoreAvatars,
  encryptBackup,
  decryptBackup,
  validateUsers,
  verifyBackup,
  inspectBackup,
  restoreBackup,
  confirmSeqFloor,
  loadEncryptionKey,
  formatDate,
  createTarBuffer,
  parseTarBuffer,
  AVATAR_ENTRY_RE,
  INCLUDED_DATA_FILES,
  LEGACY_SKIPPABLE_FILES,
  EXCLUDED_FILES,
};
