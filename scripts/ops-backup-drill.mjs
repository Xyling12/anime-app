#!/usr/bin/env node
/**
 * Изолированное учебное восстановление резервной копии данных AniPulse (OPS-02).
 *
 * Гарантии безопасности и изоляции:
 * - Распаковывает архив (или копирует белый список данных) строго во временный каталог os.tmpdir() с правами 0700.
 * - Не изменяет исходный архив, рабочий /opt/anipulse и не перезапускает боевые сервисы.
 * - Поднимает локальный server/gateway.js на эфемерном порту 127.0.0.1:<freePort> с минимальным белым списком ENV:
 *   все исходящие каналы отключены (нет SMTP, нет ключей Telegram/VK, нет секрета вебхука ЮMoney,
 *   получатель ЮMoney переопределён на заглушку DISABLED_DRILL_SANDBOX, edge-relay переведён на заглушку).
 * - Выполняет только read-only HTTP GET проверки и сверяет обезличенные числовые агрегаты
 *   (без вывода email, ников, токенов, текстов сообщений и IP).
 * - В блоке finally гарантированно останавливает процесс шлюза, удаляет песочницу и проверяет 0 остатков.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SERVER_DIR = path.resolve(__dirname, '..', 'server');

export const DEFAULT_RPO_HOURS = 24;
export const DEFAULT_RTO_SECONDS = 300;
export const DEFAULT_SANDBOX_PREFIX = 'anipulse-backup-drill-';
export const ISOLATED_YOOMONEY_RECEIVER = 'DISABLED_DRILL_SANDBOX';
export const ISOLATED_EDGE_RELAY_ORIGIN = 'http://127.0.0.1:0';

const ALLOWED_BASE_ENV_KEYS = Object.freeze([
  'PATH',
  'Path',
  'PATHEXT',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'TZ',
  'LANG',
  'LC_ALL',
  'NODE_ENV',
]);

const FORBIDDEN_OUTBOUND_ENV_RE = /(?:SMTP|TELEGRAM|TG_BOT_TOKEN|VK_|YOOMONEY_TOKEN|OAUTH|GEMINI|BACKUP_KEY|WEBHOOK|SENDGRID|MAILGUN|RESEND)/i;
const ANNOUNCEMENT_AUDIENCES = new Set(['all', 'keepers', 'keepers_no_tg', 'non_keepers']);
const BACKUP_ARCHIVE_RE = /^anipulse-backup-(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})(?:-(\d{2})(?:-[0-9a-f]{4})?)?\.json\.gz(?:\.enc)?$/;

/** Разбирает UTC-метку времени из стандартного имени архива anipulse-backup-YYYY-MM-DD_HH-MM(-SS(-xxxx)).json.gz(.enc). */
export function parseBackupFilenameTimestamp(filename) {
  const base = path.basename(String(filename || ''));
  const m = base.match(BACKUP_ARCHIVE_RE);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = '0'] = m;
  const ts = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec));
  if (!Number.isFinite(ts)) return null;
  const date = new Date(ts);
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 ||
      date.getUTCDate() !== Number(d) || date.getUTCHours() !== Number(h) ||
      date.getUTCMinutes() !== Number(mi) || date.getUTCSeconds() !== Number(sec)) return null;
  return ts;
}

/** Пересылка меняет mtime. Возраст штатной копии определяет UTC-метка создания. */
export function computeBackupAge({ mtimeMs, filename = '', nowMs = Date.now() }) {
  const numericMtime = Number(mtimeMs);
  if (!Number.isFinite(numericMtime) || numericMtime <= 0) {
    throw new Error('Некорректный mtimeMs резервной копии');
  }
  const numericNow = Number(nowMs);
  if (!Number.isFinite(numericNow) || numericNow <= 0) {
    throw new Error('Некорректный nowMs для расчёта возраста копии');
  }
  const filenameTs = parseBackupFilenameTimestamp(filename);
  const rawAgeMs = numericNow - (filenameTs ?? numericMtime);
  const futureSkewMs = rawAgeMs < 0 ? Math.abs(rawAgeMs) : 0;
  const ageMs = Math.max(0, Math.round(rawAgeMs));

  return {
    mtimeIso: new Date(numericMtime).toISOString(),
    basis: filenameTs === null ? 'mtime' : 'created',
    filenameTimestampIso: filenameTs ? new Date(filenameTs).toISOString() : null,
    ageMs,
    ageMinutes: Math.round((ageMs / 60_000) * 10) / 10,
    ageHours: Math.round((ageMs / 3_600_000) * 100) / 100,
    futureSkewMs,
  };
}

/** Оценивает укладываются ли возраст копии (RPO) и длительность восстановления (RTO) в целевые пороги. */
export function evaluateSla({
  backupAgeMs,
  restoreDurationMs,
  rpoHours = DEFAULT_RPO_HOURS,
  rtoSeconds = DEFAULT_RTO_SECONDS,
}) {
  const safeRpoHours = Number(rpoHours);
  const safeRtoSeconds = Number(rtoSeconds);
  if (!Number.isFinite(safeRpoHours) || safeRpoHours <= 0) {
    throw new Error(`Некорректный порог RPO (часы): ${rpoHours}`);
  }
  if (!Number.isFinite(safeRtoSeconds) || safeRtoSeconds <= 0) {
    throw new Error(`Некорректный порог RTO (секунды): ${rtoSeconds}`);
  }

  const rpoTargetMs = Math.round(safeRpoHours * 3_600_000);
  const rtoTargetMs = Math.round(safeRtoSeconds * 1000);
  const safeAgeMs = Math.max(0, Math.round(Number(backupAgeMs) || 0));
  const safeRestoreMs = Math.max(0, Math.round(Number(restoreDurationMs) || 0));

  const rpoPassed = safeAgeMs <= rpoTargetMs;
  const rtoPassed = safeRestoreMs <= rtoTargetMs;

  return {
    rpoTargetHours: safeRpoHours,
    rpoTargetMs,
    rpoPassed,
    rpoMarginMs: rpoTargetMs - safeAgeMs,
    rtoTargetSeconds: safeRtoSeconds,
    rtoTargetMs,
    rtoPassed,
    rtoMarginMs: rtoTargetMs - safeRestoreMs,
    passed: rpoPassed && rtoPassed,
  };
}

/** Формирует строго изолированный набор переменных окружения для дочернего gateway.js. */
export function buildIsolatedGatewayEnv(sandboxDir, port, baseEnv = process.env) {
  const resolvedSandbox = path.resolve(String(sandboxDir || ''));
  if (!resolvedSandbox) throw new Error('Требуется путь к изолированной песочнице');
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    throw new Error(`Некорректный порт шлюза песочницы: ${port}`);
  }

  const env = {};
  for (const key of ALLOWED_BASE_ENV_KEYS) {
    if (baseEnv && Object.prototype.hasOwnProperty.call(baseEnv, key) && baseEnv[key] !== undefined) {
      env[key] = String(baseEnv[key]);
    }
  }

  // Строгая привязка к изолированному каталогу и полное отключение внешних каналов/платежей.
  env.ANIPULSE_DATA_DIR = resolvedSandbox;
  env.ANIPULSE_DELETION_JOURNAL_FILE = path.join(resolvedSandbox, 'account-deletions.jsonl');
  env.ANIPULSE_PORT = String(numericPort);
  env.ANIPULSE_SYNC_WRITE_DELAY_MS = '0';
  env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS = '0';
  env.ANIPULSE_SKIP_MX_CHECK = '1';
  env.ANIPULSE_DEV_CORS = '0';
  env.ANIPULSE_MIRROR_ORIGINS = '';
  env.ANIPULSE_EDGE_SECRET = '';
  env.ANIPULSE_TG_BRIDGE_SECRET = '';
  env.ANIPULSE_EDGE_RELAY_ORIGIN = ISOLATED_EDGE_RELAY_ORIGIN;
  env.ANIPULSE_TG_BOT_USERNAME = '';
  env.YOOMONEY_SECRET = '';
  env.YOOMONEY_RECEIVER = ISOLATED_YOOMONEY_RECEIVER;
  env.BOOSTY_URL = '';
  env.KODIK_TOKEN = '';
  env.KODIK_PROXY = '';

  return env;
}

/** Проверяет отсутствие секретных файлов в песочнице и отключение всех исходящих каналов в ENV. */
export function verifyOutboundIsolation(sandboxDir, gatewayEnv, excludedFiles = []) {
  const violations = [];
  const resolvedSandbox = path.resolve(String(sandboxDir || ''));
  const excludedList = Array.from(excludedFiles || []);

  for (const secretFile of excludedList) {
    const fullPath = path.join(resolvedSandbox, secretFile);
    if (fs.existsSync(fullPath)) {
      violations.push(`Обнаружен запрещённый секретный файл в песочнице: ${secretFile}`);
    }
  }

  if (!gatewayEnv || typeof gatewayEnv !== 'object') {
    violations.push('Не передан объект переменных окружения шлюза');
  } else {
    if (path.resolve(String(gatewayEnv.ANIPULSE_DATA_DIR || '')) !== resolvedSandbox) {
      violations.push('ANIPULSE_DATA_DIR не указывает на изолированную песочницу');
    }
    if (gatewayEnv.ANIPULSE_EDGE_SECRET !== '') {
      violations.push('ANIPULSE_EDGE_SECRET должен быть пустым');
    }
    if (gatewayEnv.ANIPULSE_TG_BRIDGE_SECRET !== '') {
      violations.push('ANIPULSE_TG_BRIDGE_SECRET должен быть пустым');
    }
    if (gatewayEnv.ANIPULSE_EDGE_RELAY_ORIGIN !== ISOLATED_EDGE_RELAY_ORIGIN) {
      violations.push('ANIPULSE_EDGE_RELAY_ORIGIN должен указывать на неактивную заглушку');
    }
    if (gatewayEnv.YOOMONEY_SECRET !== '') {
      violations.push('YOOMONEY_SECRET должен быть пустым');
    }
    if (gatewayEnv.YOOMONEY_RECEIVER !== ISOLATED_YOOMONEY_RECEIVER) {
      violations.push('YOOMONEY_RECEIVER должен быть переопределён заглушкой');
    }
    if (gatewayEnv.KODIK_TOKEN !== '' || gatewayEnv.KODIK_PROXY !== '') {
      violations.push('KODIK_TOKEN и KODIK_PROXY должны быть пустыми');
    }
    const explicitlyEmptyAllowed = new Set(['YOOMONEY_SECRET', 'YOOMONEY_RECEIVER', 'ANIPULSE_TG_BOT_USERNAME']);
    for (const [k, v] of Object.entries(gatewayEnv)) {
      if (explicitlyEmptyAllowed.has(k)) continue;
      if (FORBIDDEN_OUTBOUND_ENV_RE.test(k) && String(v || '').trim() !== '') {
        violations.push(`В окружение песочницы просочилась внешняя переменная: ${k}`);
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    checkedSecretFilesCount: excludedList.length,
    outboundDisabled: {
      smtp: !fs.existsSync(path.join(resolvedSandbox, 'smtp.json')),
      telegramRelay: gatewayEnv?.ANIPULSE_EDGE_SECRET === '' && gatewayEnv?.ANIPULSE_TG_BRIDGE_SECRET === '',
      yoomoneyWebhook: gatewayEnv?.YOOMONEY_SECRET === '' && !fs.existsSync(path.join(resolvedSandbox, 'yoomoney-secret')),
      yoomoneyReceiverStubbed: gatewayEnv?.YOOMONEY_RECEIVER === ISOLATED_YOOMONEY_RECEIVER,
      oauth: !fs.existsSync(path.join(resolvedSandbox, 'oauth.json')),
      vk: !Object.keys(gatewayEnv || {}).some((k) => /^VK_/i.test(k)),
    },
  };
}

/** Определяет источник копии: конкретный архив, каталог с архивами (берётся свежайший) или каталог данных. */
export function resolveBackupSource(sourcePath, includedDataFiles = []) {
  if (!sourcePath) throw new Error('Не указан путь к резервной копии (--source)');
  const resolved = path.resolve(String(sourcePath));
  if (!fs.existsSync(resolved)) {
    throw new Error(`Источник резервной копии не найден: ${resolved}`);
  }
  const stat = fs.lstatSync(resolved);
  if (stat.isFile()) {
    return {
      mode: 'archive',
      archivePath: resolved,
      archiveName: path.basename(resolved),
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      encrypted: resolved.endsWith('.enc'),
      availableArchivesCount: 1,
    };
  }
  if (!stat.isDirectory()) {
    throw new Error(`Источник должен быть архивом или каталогом: ${resolved}`);
  }

  const entries = fs.readdirSync(resolved);
  const archives = entries
    .filter((f) => f.startsWith('anipulse-backup-') && (f.endsWith('.json.gz.enc') || f.endsWith('.json.gz')))
    .map((f) => {
      const full = path.join(resolved, f);
      const st = fs.lstatSync(full, { bigint: true });
      return { name: f, full, stat: st, created: parseBackupFilenameTimestamp(f) };
    })
    .filter((item) => item.created !== null && item.stat.isFile())
    .sort((a, b) => b.created - a.created || Number(b.stat.mtimeNs - a.stat.mtimeNs));

  if (archives.length > 0) {
    const latest = archives[0];
    if (archives[1]?.created === latest.created && archives[1].stat.mtimeNs === latest.stat.mtimeNs) {
      throw new Error('Неоднозначная дата последнего снимка. Укажите проверенный архив явно');
    }
    return {
      mode: 'archive',
      archivePath: latest.full,
      archiveName: latest.name,
      sizeBytes: Number(latest.stat.size),
      mtimeMs: Number(latest.stat.mtimeNs) / 1e6,
      encrypted: latest.name.endsWith('.enc'),
      availableArchivesCount: archives.length,
    };
  }

  const allowSet = new Set(includedDataFiles);
  const dataFiles = entries.filter((f) => allowSet.has(f));
  if (dataFiles.length > 0) {
    let totalBytes = 0;
    let newestMtime = stat.mtimeMs;
    for (const f of dataFiles) {
      const st = fs.lstatSync(path.join(resolved, f));
      if (!st.isSymbolicLink() && st.isFile()) {
        totalBytes += st.size;
        if (st.mtimeMs > newestMtime) newestMtime = st.mtimeMs;
      }
    }
    return {
      mode: 'directory',
      dirPath: resolved,
      archiveName: path.basename(resolved),
      sizeBytes: totalBytes,
      mtimeMs: newestMtime,
      encrypted: false,
      availableArchivesCount: 0,
    };
  }

  throw new Error(`В каталоге ${resolved} не найдены ни архивы anipulse-backup-*, ни файлы данных`);
}

function recoveryInputs(options, source, nowMs) {
  const { deletionJournalFile, avatarsArchive, expectedDeletionTip } = options;
  if ([deletionJournalFile, avatarsArchive, expectedDeletionTip].every(x => x === undefined)) return null;
  if (!deletionJournalFile || !avatarsArchive || !expectedDeletionTip) {
    throw new Error('Для восстановления нужны --deletion-journal, --avatars-archive и --expected-deletion-tip');
  }
  if (source.mode !== 'archive' || !source.encrypted || parseBackupFilenameTimestamp(source.archiveName) === null) {
    throw new Error('Для полного учения нужен штатный зашифрованный архив данных');
  }
  const streamAge = (file, prefix, suffix) => {
    const name = path.basename(file);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || !name.startsWith(prefix) || !name.endsWith(suffix)) {
      throw new Error('Неверный формат обязательного потока восстановления');
    }
    const timestamp = name.slice(prefix.length, -suffix.length);
    const age = computeBackupAge({
      filename: 'anipulse-backup-' + timestamp + '.json.gz.enc', mtimeMs: stat.mtimeMs, nowMs,
    });
    if (age.basis !== 'created') throw new Error('Нет корректной UTC-метки архива');
    return age;
  };
  return {
    journal: streamAge(deletionJournalFile, 'anipulse-deletions-', '.jsonl.gz.enc'),
    avatars: streamAge(avatarsArchive, 'anipulse-avatars-', '.tar.gz.enc'),
  };
}

function loadServerModules(serverDir) {
  const resolvedServerDir = path.resolve(String(serverDir || DEFAULT_SERVER_DIR));
  const req = createRequire(import.meta.url);
  return {
    serverDir: resolvedServerDir,
    gatewayPath: path.join(resolvedServerDir, 'gateway.js'),
    backup: req(path.join(resolvedServerDir, 'backup.js')),
    donate: req(path.join(resolvedServerDir, 'donate.js')),
    analyticsStore: req(path.join(resolvedServerDir, 'analytics-store.js')),
    bugReportStore: req(path.join(resolvedServerDir, 'bug-report-store.js')),
    wave3: req(path.join(resolvedServerDir, 'wave3.js')),
  };
}

function readJsonIfExists(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function countValidJsonlLines(filePath) {
  if (!fs.existsSync(filePath)) return { valid: 0, invalid: 0 };
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  let valid = 0;
  let invalid = 0;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) valid += 1;
      else invalid += 1;
    } catch {
      invalid += 1;
    }
  }
  return { valid, invalid };
}

function isUserBanned(user, nowMs) {
  return Boolean(user && (user.banned || (Number(user.bannedUntil) > nowMs)));
}

function isPublicAnnouncementVisible(ann, nowMs) {
  if (!ann || typeof ann !== 'object' || !ann.id || !ann.title) return false;
  if (Number(ann.expiresAt) > 0 && Number(ann.expiresAt) <= nowMs) return false;
  const audience = ANNOUNCEMENT_AUDIENCES.has(ann.audience) ? ann.audience : 'all';
  return audience === 'all' || audience === 'non_keepers';
}

/**
 * Собирает строго обезличенные числовые агрегаты по восстановленным файлам песочницы.
 * Внутренние пробы (`probes`) используются только в памяти для read-only сверки с HTTP и не попадают в отчёт.
 */
export function collectRestoredAggregates(sandboxDir, serverDir = DEFAULT_SERVER_DIR, nowMs = Date.now()) {
  const mods = loadServerModules(serverDir);
  const { donate, analyticsStore, bugReportStore, wave3 } = mods;
  const fp = (name) => path.join(sandboxDir, name);

  const usersDb = readJsonIfExists(fp('users.json'), { seq: 0, users: [] });
  const usersList = Array.isArray(usersDb?.users) ? usersDb.users : [];
  let verifiedUsers = 0;
  let adminUsers = 0;
  let bannedUsers = 0;
  let activeKeepers = 0;
  let adminProbe = null;

  for (const u of usersList) {
    if (!u || typeof u !== 'object') continue;
    if (u.emailVerified === true) verifiedUsers += 1;
    if (u.admin === true) {
      adminUsers += 1;
      if (!adminProbe && !isUserBanned(u, nowMs) && Number.isSafeInteger(Number(u.id)) && Number(u.id) > 0) {
        adminProbe = { userId: Number(u.id), tv: Number(u.tv) || 0 };
      }
    }
    if (isUserBanned(u, nowMs)) bannedUsers += 1;
    if (donate.isPaidKeeper(u, nowMs)) activeKeepers += 1;
  }

  const donationsDb = readJsonIfExists(fp('donations.json'), { operations: {}, history: [] });
  const donateSummary = donate.buildDonateSummary(usersList, donationsDb, {
    nowMs,
    isBanned: (u) => isUserBanned(u, nowMs),
  });
  const donationOps = donationsDb && donationsDb.operations && typeof donationsDb.operations === 'object'
    ? donationsDb.operations
    : {};
  const donationHistory = Array.isArray(donationsDb?.history) ? donationsDb.history : [];
  const operationsTotalRub = Math.round(
    Object.values(donationOps).reduce((acc, item) => {
      const v = Number(item?.withdrawAmount || item?.amount || 0);
      return Number.isFinite(v) && v > 0 ? acc + v : acc;
    }, 0) * 100,
  ) / 100;
  const historyTotalRub = Math.round(
    donationHistory.reduce((acc, item) => {
      const v = Number(item?.withdrawAmount || item?.amount || 0);
      return Number.isFinite(v) && v > 0 ? acc + v : acc;
    }, 0) * 100,
  ) / 100;

  const syncDb = readJsonIfExists(fp('sync.json'), { users: {} });
  const syncUsers = syncDb && syncDb.users && typeof syncDb.users === 'object' ? syncDb.users : {};
  let progressEntries = 0;
  let activeProgressEntries = 0;
  let watchedEpisodes = 0;
  let favoritesEntries = 0;
  let activeFavoritesEntries = 0;
  let hiddenContinueEntries = 0;
  let momentsEntries = 0;

  for (const slot of Object.values(syncUsers)) {
    if (!slot || typeof slot !== 'object') continue;
    const progressVals = Object.values(slot.progress || {});
    progressEntries += progressVals.length;
    for (const p of progressVals) {
      if (p && !p.deleted) {
        activeProgressEntries += 1;
        if (p.watched === true) watchedEpisodes += 1;
      }
    }
    const favVals = Object.values(slot.favorites || {});
    favoritesEntries += favVals.length;
    for (const fav of favVals) {
      if (fav && !fav.deleted && fav.status !== 'none') activeFavoritesEntries += 1;
    }
    hiddenContinueEntries += Object.keys(slot.hiddenContinue || {}).length;
    if (Array.isArray(slot.moments)) momentsEntries += slot.moments.length;
  }

  // Выбираем первого незабаненного пользователя с непустым основным слотом sync (до лимита 5000/2000) для точной сверки GET /alapi/sync.
  let syncProbe = null;
  for (const u of usersList) {
    if (!u || isUserBanned(u, nowMs) || !Number.isSafeInteger(Number(u.id)) || Number(u.id) <= 0) continue;
    const slot = syncUsers[String(u.id)];
    if (!slot || typeof slot !== 'object') continue;
    const rawProg = Object.values(slot.progress || {});
    const rawFav = Object.values(slot.favorites || {});
    if (rawProg.length > 5000 || rawFav.length > 2000) continue;
    const activeProg = rawProg.filter((p) => p && !p.deleted).length;
    const activeFav = rawFav.filter((f) => f && !f.deleted).length;
    const hiddenCnt = Object.keys(slot.hiddenContinue || {}).length;
    if (activeProg > 0 || activeFav > 0 || hiddenCnt > 0) {
      syncProbe = {
        userId: Number(u.id),
        tv: Number(u.tv) || 0,
        expectedActiveProgress: activeProg,
        expectedActiveFavorites: activeFav,
        expectedHiddenContinue: hiddenCnt,
      };
      break;
    }
  }

  const analyticsPath = fp('analytics.json');
  const analyticsRaw = readJsonIfExists(analyticsPath, { installs: {}, archivedInstalls: 0, days: {}, totalDownloads: 0 });
  const analyticsSummary = analyticsStore.summary(analyticsPath, nowMs);
  const activeInstalls = analyticsRaw && analyticsRaw.installs && typeof analyticsRaw.installs === 'object'
    ? Object.keys(analyticsRaw.installs).length
    : 0;
  const archivedInstalls = Number(analyticsRaw?.archivedInstalls) || 0;
  const daysCount = analyticsRaw && analyticsRaw.days && typeof analyticsRaw.days === 'object'
    ? Object.keys(analyticsRaw.days).length
    : 0;

  const bugReportsPath = fp('bug-reports.jsonl');
  const bugLineAudit = countValidJsonlLines(bugReportsPath);
  const bugSummaryAll = bugReportStore.summarizeBugReports(bugReportsPath, {
    sinceDays: 0,
    maxCrashes: 10000,
    maxUsers: 0,
    nowMs,
  });
  const bugSummary30d = bugReportStore.summarizeBugReports(bugReportsPath, {
    sinceDays: 30,
    maxCrashes: 0,
    maxUsers: 0,
    nowMs,
  });

  const ratingsDb = readJsonIfExists(fp('ratings.json'), {});
  let ratingsVotes = 0;
  const ratingSamples = [];
  for (const [animeId, votes] of Object.entries(ratingsDb || {})) {
    if (!votes || typeof votes !== 'object') continue;
    const vals = Object.values(votes).map(Number).filter(Number.isFinite);
    ratingsVotes += vals.length;
    if (ratingSamples.length < 5 && /^\d{1,7}$/.test(animeId) && vals.length > 0) {
      const avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
      ratingSamples.push({ animeId, avg, count: vals.length });
    }
  }

  const commentsDb = readJsonIfExists(fp('comments.json'), {});
  let commentsCount = 0;
  let commentSample = null;
  for (const [key, list] of Object.entries(commentsDb || {})) {
    if (!Array.isArray(list)) continue;
    commentsCount += list.length;
    if (!commentSample && /^\d{1,7}(?::\d{1,5})?$/.test(key) && list.length > 0) {
      commentSample = { animeId: key, expectedVisibleCount: Math.min(100, list.length) };
    }
  }

  const featureVotesDb = readJsonIfExists(fp('feature-votes.json'), { byUser: {} });
  const votesView = wave3.buildVotesView(featureVotesDb, null, false);
  const expectedVotesTotalWeight = Array.isArray(votesView?.items)
    ? votesView.items.reduce((acc, item) => acc + (Number(item?.votes) || 0), 0)
    : 0;

  const announcementsDb = readJsonIfExists(fp('announcements.json'), { active: null, history: [] });
  const hasPublicActiveAnnouncement = isPublicAnnouncementVisible(announcementsDb?.active, nowMs);
  const reportsDb = readJsonIfExists(fp('reports.json'), { seq: 0, items: [] });
  const notificationsDb = readJsonIfExists(fp('notifications.json'), { seq: 0, byUser: {} });
  const adminAuditCounts = countValidJsonlLines(fp('admin-audit.jsonl'));
  const adminAuditRotatedCounts = countValidJsonlLines(fp('admin-audit.jsonl.1'));

  return {
    fileAggregates: {
      users: {
        total: usersList.length,
        verified: verifiedUsers,
        admins: adminUsers,
        banned: bannedUsers,
        activeKeepers,
        publicSupporters: donateSummary.supporters.length,
      },
      sync: {
        userSlots: Object.keys(syncUsers).length,
        progressEntries,
        activeProgressEntries,
        watchedEpisodes,
        favoritesEntries,
        activeFavoritesEntries,
        hiddenContinueEntries,
        momentsEntries,
      },
      analytics: {
        activeInstalls,
        archivedInstalls,
        totalInstalls: analyticsSummary.totalInstalls,
        daysCount,
        totalDownloads: analyticsSummary.totalDownloads,
        todayActive: analyticsSummary.today.active,
        last7DaysActive: analyticsSummary.last7Days.active,
        last30DaysActive: analyticsSummary.last30Days.active,
      },
      donations: {
        operationsCount: Object.keys(donationOps).length,
        historyCount: donationHistory.length,
        operationsTotalRub,
        historyTotalRub,
        monthlyCollectedRub: donateSummary.monthlyCollectedRub,
        monthlySupporters: donateSummary.monthlySupporters,
      },
      bugReports: {
        total: bugSummaryAll.total,
        crashes: bugSummaryAll.crashes,
        userReports: bugSummaryAll.userReportsCount,
        crashGroups: bugSummaryAll.topCrashes.length,
        last30DaysTotal: bugSummary30d.total,
        validLines: bugLineAudit.valid,
        invalidLines: bugLineAudit.invalid,
      },
      community: {
        ratingsTitles: Object.keys(ratingsDb || {}).length,
        ratingsVotes,
        commentsKeys: Object.keys(commentsDb || {}).length,
        commentsCount,
        featureVotesUsers: Object.keys(featureVotesDb?.byUser || {}).length,
        featureVotesTotalWeight: expectedVotesTotalWeight,
        announcementsHistory: Array.isArray(announcementsDb?.history) ? announcementsDb.history.length : 0,
        hasPublicActiveAnnouncement,
        reportsCount: Array.isArray(reportsDb?.items) ? reportsDb.items.length : 0,
        notificationsUsers: Object.keys(notificationsDb?.byUser || {}).length,
        adminAuditEntries: adminAuditCounts.valid,
        adminAuditInvalidLines: adminAuditCounts.invalid + adminAuditRotatedCounts.invalid,
        adminAuditRotatedEntries: adminAuditRotatedCounts.valid,
        adminAuditRotatedInvalidLines: adminAuditRotatedCounts.invalid,
      },
    },
    probes: {
      adminProbe,
      syncProbe,
      ratingSamples,
      commentSample,
    },
  };
}

/** Сверяет восстановленные дисковые агрегаты с фактическими HTTP-ответами изолированного gateway.js. */
export function reconcileAggregates({ fileAggregates, gatewaySummary }) {
  const checks = [];
  const addCheck = (name, expected, actual) => {
    checks.push({
      name,
      expected,
      actual,
      ok: JSON.stringify(expected) === JSON.stringify(actual),
    });
  };

  addCheck(
    'outbound.yoomoneyReceiverIsolated',
    ISOLATED_YOOMONEY_RECEIVER,
    gatewaySummary?.donateConfig?.yoomoneyReceiver ?? null,
  );
  addCheck(
    'donations.monthlyCollectedRub',
    fileAggregates.donations.monthlyCollectedRub,
    gatewaySummary?.donateConfig?.monthlyCollectedRub ?? null,
  );
  addCheck(
    'donations.monthlySupporters',
    fileAggregates.donations.monthlySupporters,
    gatewaySummary?.donateConfig?.monthlySupporters ?? null,
  );
  addCheck(
    'donations.publicSupportersCount',
    Math.min(30, fileAggregates.users.publicSupporters),
    gatewaySummary?.donateConfig?.supportersCount ?? null,
  );
  addCheck(
    'announcements.publicActiveMatches',
    fileAggregates.community.hasPublicActiveAnnouncement,
    gatewaySummary?.announcements?.hasPublicActive ?? null,
  );
  addCheck(
    'votes.totalWeightMatches',
    fileAggregates.community.featureVotesTotalWeight,
    gatewaySummary?.votes?.totalWeight ?? null,
  );
  addCheck(
    'leaderboard.endpointHealthy',
    true,
    Boolean(
      gatewaySummary?.leaderboard?.httpStatus === 200
      && typeof gatewaySummary?.leaderboard?.totalParticipants === 'number'
      && gatewaySummary.leaderboard.totalParticipants <= fileAggregates.users.total,
    ),
  );
  addCheck(
    'legal.endpointHealthy',
    true,
    gatewaySummary?.legal?.httpStatus === 200,
  );
  addCheck(
    'bugReports.jsonlZeroCorruptLines',
    0,
    fileAggregates.bugReports.invalidLines,
  );
  addCheck(
    'adminAudit.jsonlZeroCorruptLines',
    0,
    fileAggregates.community.adminAuditInvalidLines,
  );

  if (gatewaySummary?.adminAnalytics?.checked) {
    addCheck(
      'users.registeredUsers',
      fileAggregates.users.total,
      gatewaySummary.adminAnalytics.registeredUsers,
    );
    addCheck(
      'analytics.totalInstalls',
      fileAggregates.analytics.totalInstalls,
      gatewaySummary.adminAnalytics.totalInstalls,
    );
    addCheck(
      'analytics.totalDownloads',
      fileAggregates.analytics.totalDownloads,
      gatewaySummary.adminAnalytics.totalDownloads,
    );
    addCheck(
      'analytics.last30DaysActive',
      fileAggregates.analytics.last30DaysActive,
      gatewaySummary.adminAnalytics.last30DaysActive,
    );
  }

  if (gatewaySummary?.syncSample?.checked) {
    addCheck(
      'sync.sampleActiveProgress',
      gatewaySummary.syncSample.expectedActiveProgress,
      gatewaySummary.syncSample.actualActiveProgress,
    );
    addCheck(
      'sync.sampleActiveFavorites',
      gatewaySummary.syncSample.expectedActiveFavorites,
      gatewaySummary.syncSample.actualActiveFavorites,
    );
    addCheck(
      'sync.sampleHiddenContinue',
      gatewaySummary.syncSample.expectedHiddenContinue,
      gatewaySummary.syncSample.actualHiddenContinue,
    );
  }

  if (gatewaySummary?.ratingsSample?.checked) {
    addCheck(
      'ratings.sampleAllMatched',
      gatewaySummary.ratingsSample.expectedCount,
      gatewaySummary.ratingsSample.matchedCount,
    );
  }

  if (gatewaySummary?.commentsSample?.checked) {
    addCheck(
      'comments.sampleVisibleCount',
      gatewaySummary.commentsSample.expectedVisibleCount,
      gatewaySummary.commentsSample.actualVisibleCount,
    );
  }

  const passedChecks = checks.filter((c) => c.ok).length;
  const failedChecks = checks.length - passedChecks;
  return {
    ok: failedChecks === 0,
    totalChecks: checks.length,
    passedChecks,
    failedChecks,
    checks,
  };
}

/** Проверяет полное удаление временного каталога песочницы и отсутствие хвостов в tmpRoot. */
export function verifyTempCleanup(sandboxDir, tmpRoot = os.tmpdir()) {
  const resolvedSandbox = path.resolve(String(sandboxDir || ''));
  const sandboxRemoved = !fs.existsSync(resolvedSandbox);
  let remainingTempFiles = 0;

  if (!sandboxRemoved) {
    try {
      const stack = [resolvedSandbox];
      while (stack.length > 0) {
        const cur = stack.pop();
        remainingTempFiles += 1;
        try {
          const st = fs.lstatSync(cur);
          if (st.isDirectory()) {
            for (const entry of fs.readdirSync(cur)) {
              stack.push(path.join(cur, entry));
            }
          }
        } catch {}
      }
    } catch {
      remainingTempFiles = 1;
    }
  } else if (tmpRoot && fs.existsSync(tmpRoot)) {
    const baseName = path.basename(resolvedSandbox);
    try {
      const leftovers = fs.readdirSync(tmpRoot).filter((name) => name === baseName || name.startsWith(`${baseName}.`));
      remainingTempFiles = leftovers.length;
    } catch {}
  }

  return {
    ok: sandboxRemoved && remainingTempFiles === 0,
    sandboxRemoved,
    remainingTempFiles,
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function makeSandboxEphemeralToken(userId, tv, sandboxAuthSecret) {
  const exp = Date.now() + 60 * 60 * 1000;
  const payload = `${userId}.${exp}`;
  const sig = crypto
    .createHmac('sha256', sandboxAuthSecret)
    .update(`${payload}.${tv}`)
    .digest('hex');
  return `${payload}.${sig}`;
}

async function stopChildCleanly(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => {
    const softTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, 2500);
    const hardTimer = setTimeout(resolve, 4000);
    if (typeof softTimer.unref === 'function') softTimer.unref();
    if (typeof hardTimer.unref === 'function') hardTimer.unref();
    child.once('exit', () => {
      clearTimeout(softTimer);
      clearTimeout(hardTimer);
      resolve();
    });
  });
  try { child.kill('SIGTERM'); } catch {}
  await exited;
}

async function waitForGatewayReady(child, expectedPort, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Таймаут запуска изолированного gateway.js (${timeoutMs} мс)`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    let stderrTail = '';
    const onStdout = (chunk) => {
      const text = String(chunk);
      if (text.includes(`AniPulse gateway on 127.0.0.1:${expectedPort}`)) {
        clearTimeout(timer);
        resolve();
      }
    };
    const onStderr = (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-1200);
    };
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`gateway.js завершился до готовности (code=${code}, signal=${signal}): ${stderrTail.trim()}`));
    });
  });
}

async function getJsonReadOnly(baseUrl, urlPath, bearerToken = '') {
  const headers = { Accept: 'application/json' };
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method: 'GET',
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await resp.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: resp.status, body };
}

function copyAllowlistedDataDir(sourceDir, sandboxDir, includedFiles) {
  const restoredFiles = [];
  for (const name of includedFiles) {
    const src = path.join(sourceDir, name);
    if (!fs.existsSync(src)) continue;
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const content = fs.readFileSync(src, 'utf8');
    if (name.endsWith('.json')) {
      JSON.parse(content);
    } else if (name.endsWith('.jsonl') || name.endsWith('.jsonl.1')) {
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed) JSON.parse(trimmed);
      }
    }
    const dst = path.join(sandboxDir, name);
    fs.writeFileSync(dst, content, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(dst, 0o600); } catch {}
    restoredFiles.push(name);
  }
  return { restoredFiles, skipped: [] };
}

/**
 * Выполняет полный изолированный цикл учебного восстановления резервной копии.
 * Возвращает полностью обезличенный структурированный отчёт.
 */
export async function runBackupRestoreDrill(options = {}) {
  const {
    source,
    keyFile,
    serverDir = DEFAULT_SERVER_DIR,
    rpoHours = DEFAULT_RPO_HOURS,
    rtoSeconds = DEFAULT_RTO_SECONDS,
    tmpRoot = os.tmpdir(),
    sandboxPrefix = DEFAULT_SANDBOX_PREFIX,
    nowMs = Date.now(),
  } = options;

  const mods = loadServerModules(serverDir);
  const { backup, gatewayPath } = mods;
  if (!fs.existsSync(gatewayPath)) {
    throw new Error(`Не найден файл шлюза: ${gatewayPath}`);
  }

  const resolvedSource = resolveBackupSource(source, backup.INCLUDED_DATA_FILES);
  const mainAge = computeBackupAge({
    mtimeMs: resolvedSource.mtimeMs,
    filename: resolvedSource.archiveName,
    nowMs,
  });
  const extraAges = recoveryInputs(options, resolvedSource, nowMs);
  const ages = { main: mainAge, ...extraAges };
  if (Object.values(ages).some(age => age.basis === 'created' && age.futureSkewMs > 0)) {
    throw new Error('Время создания архива находится в будущем');
  }
  if (extraAges && Object.values(extraAges).some(age => age.ageMs > mainAge.ageMs)) {
    throw new Error('Журнал удалений или архив изображений старше основного снимка');
  }
  const backupAge = Object.values(ages).reduce((a, b) => a.ageMs >= b.ageMs ? a : b);
  let recovery = { mode: 'inspect' };

  const resolvedTmpRoot = path.resolve(String(tmpRoot || os.tmpdir()));
  fs.mkdirSync(resolvedTmpRoot, { recursive: true });
  const sandboxDir = fs.mkdtempSync(path.join(resolvedTmpRoot, sandboxPrefix));
  try { fs.chmodSync(sandboxDir, 0o700); } catch {}

  let child = null;
  let verifyMs = 0;
  let restoreMs = 0;
  let gatewayStartMs = 0;
  let httpCheckMs = 0;
  let cleanupMs = 0;
  let restoredFiles = [];
  let skippedLegacyFiles = [];
  let isolation = null;
  let fileAggregates = null;
  let gatewaySummary = null;
  let reconciliation = null;
  const httpErrors = [];
  let drillError = null;
  let drillCategory = 'drill_failed';

  try {
    if (resolvedSource.mode === 'archive') {
      const tVerify0 = performance.now();
      const verified = backup.verifyBackup(resolvedSource.archivePath, { keyFile });
      if (extraAges) {
        const missing = ['users.json', 'sync.json', 'donations.json'].filter(file => !verified.files.includes(file));
        if (missing.length) throw new Error('Отсутствуют обязательные данные полного учения — ' + missing.join(', '));
      }
      verifyMs = Math.round((performance.now() - tVerify0) * 10) / 10;

      const tRestore0 = performance.now();
      let restored;
      if (extraAges) {
        const workingJournal = path.join(sandboxDir, 'account-deletions.jsonl');
        const restoreOptions = {
          requireCore: true, keyFile, outDir: sandboxDir, outDeletionJournalFile: workingJournal,
          deletionJournalFile: options.deletionJournalFile, expectedDeletionTip: options.expectedDeletionTip,
        };
        restored = backup.restoreBackup(resolvedSource.archivePath, restoreOptions);
        const images = backup.restoreAvatars(options.avatarsArchive, restoreOptions);
        const paused = JSON.parse(fs.readFileSync(path.join(sandboxDir, 'registration-paused.flag'), 'utf8'));
        const { readAndVerifyDeletionJournal } = createRequire(import.meta.url)(path.join(mods.serverDir, 'account-deletion.js'));
        const replay = readAndVerifyDeletionJournal(workingJournal);
        const users = backup.validateUsers(fs.readFileSync(path.join(sandboxDir, 'users.json'), 'utf8'));
        const survivors = new Set(users.users.map(user => user.id));
        const hasImage = name => {
          const stat = fs.lstatSync(path.join(images.avatarsDir, name), { throwIfNoEntry: false });
          return stat?.isFile() && stat.size > 0;
        };
        if (users.users.some(user => (user.customAvatar && !hasImage(user.id + '.img')) ||
            (user.customBanner && !hasImage('banner_' + user.id + '.img')))) {
          throw new Error('В восстановленном наборе отсутствуют аватары или баннеры действующих пользователей');
        }
        if (!restored.registrationPaused || !restored.sessionsInvalidated || paused.restoring ||
            !restored.withdrawalReviewRequired || !paused.withdrawalReviewId ||
            replay.tip !== options.expectedDeletionTip || paused.journalTip !== replay.tip ||
            users.lastDeletionEventSeq !== replay.tipSeq || users.seq < replay.maxSeqFloor ||
            replay.entries.some(({ userId }) => survivors.has(userId) ||
              fs.existsSync(path.join(images.avatarsDir, userId + '.img')) ||
              fs.existsSync(path.join(images.avatarsDir, 'banner_' + userId + '.img')))) {
          throw new Error('Восстановление не прошло контроль журнала удалений и паузы регистрации');
        }
        recovery = {
          mode: 'restore',
          accountsReplayed: restored.replayedUserIds.length,
          avatarsRestored: images.restoredFiles.length,
          avatarsExcluded: images.skippedDeleted.length,
          registrationPaused: restored.registrationPaused,
          withdrawalReviewRequired: restored.withdrawalReviewRequired,
          sessionsInvalidated: restored.sessionsInvalidated,
          botReconciliationRequired: restored.botReconciliationRequired,
          ageHours: Object.fromEntries(Object.entries(ages).map(([stream, age]) => [stream, age.ageHours])),
        };
      } else {
        restored = backup.inspectBackup(resolvedSource.archivePath, { keyFile, outDir: sandboxDir });
      }
      restoreMs = Math.round((performance.now() - tRestore0) * 10) / 10;
      restoredFiles = restored.restoredFiles;
      skippedLegacyFiles = restored.skipped;
    } else {
      const tRestore0 = performance.now();
      const copied = copyAllowlistedDataDir(resolvedSource.dirPath, sandboxDir, backup.INCLUDED_DATA_FILES);
      backup.validateUsers(fs.readFileSync(path.join(sandboxDir, 'users.json'), 'utf8'));
      restoreMs = Math.round((performance.now() - tRestore0) * 10) / 10;
      restoredFiles = copied.restoredFiles;
      skippedLegacyFiles = copied.skipped;
    }

    const freePort = await getFreePort();
    // Состояние после восстановления остаётся закрытым до сверки писем.
    // Для HTTP-проверок поднимаем отдельную разовую копию в той же песочнице.
    let probeDir = sandboxDir;
    if (recovery.mode === 'restore') {
      let blocked = false;
      try { backup.assertRestoreComplete(sandboxDir); }
      catch (err) { blocked = err.message.includes('withdrawal_review_required'); }
      if (!blocked) throw new Error('Восстановление не требует сверки обращений');
      probeDir = fs.mkdtempSync(path.join(sandboxDir, 'http-'));
      for (const name of [...backup.INCLUDED_DATA_FILES, 'account-deletions.jsonl', 'bot-reconciliation-required.flag']) {
        const src = path.join(sandboxDir, name);
        const stat = fs.lstatSync(src, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!stat.isFile()) throw new Error('Неожиданный тип файла в изолированной копии');
        fs.copyFileSync(src, path.join(probeDir, name), fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      }
      const pause = JSON.parse(fs.readFileSync(path.join(sandboxDir, 'registration-paused.flag'), 'utf8'));
      fs.writeFileSync(path.join(probeDir, 'registration-paused.flag'),
        JSON.stringify({ seqFloor: pause.seqFloor, journalTip: pause.journalTip }), { mode: 0o600, flag: 'wx' });
    }
    const gatewayEnv = buildIsolatedGatewayEnv(probeDir, freePort, process.env);
    // Эти два файла не берутся из архива. Их создал restoreBackup в песочнице,
    // а выше отдельно проверены их содержимое, целостность и связь с базой.
    const excluded = new Set(backup.EXCLUDED_FILES);
    if (recovery.mode === 'restore') {
      excluded.delete('account-deletions.jsonl');
      excluded.delete('registration-paused.flag');
    }
    isolation = verifyOutboundIsolation(probeDir, gatewayEnv, excluded);
    if (!isolation.ok) {
      throw new Error(`Нарушена изоляция песочницы: ${isolation.violations.join('; ')}`);
    }

    const collected = collectRestoredAggregates(sandboxDir, mods.serverDir, Date.now());
    fileAggregates = collected.fileAggregates;
    const { probes } = collected;

    const tStart0 = performance.now();
    child = spawn(process.execPath, [gatewayPath], {
      cwd: mods.serverDir,
      env: gatewayEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForGatewayReady(child, freePort, 15_000);
    gatewayStartMs = Math.round((performance.now() - tStart0) * 10) / 10;

    const baseUrl = `http://127.0.0.1:${freePort}`;
    const sandboxAuthSecretPath = path.join(probeDir, 'auth-secret');
    const sandboxAuthSecret = fs.existsSync(sandboxAuthSecretPath)
      ? fs.readFileSync(sandboxAuthSecretPath, 'utf8').trim()
      : '';

    const tHttp0 = performance.now();

    const donateRes = await getJsonReadOnly(baseUrl, '/alapi/donate/config');
    if (donateRes.status !== 200) httpErrors.push(`/alapi/donate/config HTTP ${donateRes.status}`);

    const annRes = await getJsonReadOnly(baseUrl, '/alapi/announcements');
    if (annRes.status !== 200) httpErrors.push(`/alapi/announcements HTTP ${annRes.status}`);

    const votesRes = await getJsonReadOnly(baseUrl, '/alapi/votes');
    if (votesRes.status !== 200) httpErrors.push(`/alapi/votes HTTP ${votesRes.status}`);

    const lbRes = await getJsonReadOnly(baseUrl, '/alapi/leaderboard?period=all');
    if (lbRes.status !== 200) httpErrors.push(`/alapi/leaderboard HTTP ${lbRes.status}`);

    const legalRes = await getJsonReadOnly(baseUrl, '/alapi/legal');
    if (legalRes.status !== 200) httpErrors.push(`/alapi/legal HTTP ${legalRes.status}`);

    const adminAnalytics = { checked: false };
    if (probes.adminProbe && sandboxAuthSecret) {
      const adminToken = makeSandboxEphemeralToken(probes.adminProbe.userId, probes.adminProbe.tv, sandboxAuthSecret);
      const admRes = await getJsonReadOnly(baseUrl, '/alapi/admin/analytics', adminToken);
      if (admRes.status !== 200) httpErrors.push(`/alapi/admin/analytics HTTP ${admRes.status}`);
      adminAnalytics.checked = true;
      adminAnalytics.httpStatus = admRes.status;
      adminAnalytics.registeredUsers = admRes.body?.registeredUsers ?? null;
      adminAnalytics.totalInstalls = admRes.body?.totalInstalls ?? null;
      adminAnalytics.totalDownloads = admRes.body?.totalDownloads ?? null;
      adminAnalytics.last30DaysActive = admRes.body?.last30Days?.active ?? null;
    }

    const syncSample = { checked: false };
    if (probes.syncProbe && sandboxAuthSecret) {
      const userToken = makeSandboxEphemeralToken(probes.syncProbe.userId, probes.syncProbe.tv, sandboxAuthSecret);
      const syncRes = await getJsonReadOnly(baseUrl, '/alapi/sync', userToken);
      if (syncRes.status !== 200) httpErrors.push(`/alapi/sync HTTP ${syncRes.status}`);
      const respProgress = Array.isArray(syncRes.body?.progress) ? syncRes.body.progress : [];
      const respFavorites = Array.isArray(syncRes.body?.favorites) ? syncRes.body.favorites : [];
      const respHidden = syncRes.body?.hiddenContinue && typeof syncRes.body.hiddenContinue === 'object'
        ? Object.keys(syncRes.body.hiddenContinue).length
        : 0;
      syncSample.checked = true;
      syncSample.httpStatus = syncRes.status;
      syncSample.expectedActiveProgress = probes.syncProbe.expectedActiveProgress;
      syncSample.actualActiveProgress = respProgress.filter((p) => p && !p.deleted).length;
      syncSample.expectedActiveFavorites = probes.syncProbe.expectedActiveFavorites;
      syncSample.actualActiveFavorites = respFavorites.filter((f) => f && !f.deleted).length;
      syncSample.expectedHiddenContinue = probes.syncProbe.expectedHiddenContinue;
      syncSample.actualHiddenContinue = respHidden;
    }

    const ratingsSample = { checked: false };
    if (probes.ratingSamples.length > 0) {
      const idsParam = probes.ratingSamples.map((s) => s.animeId).join(',');
      const ratRes = await getJsonReadOnly(baseUrl, `/alapi/ratings?ids=${idsParam}`);
      if (ratRes.status !== 200) httpErrors.push(`/alapi/ratings HTTP ${ratRes.status}`);
      let matched = 0;
      for (const sample of probes.ratingSamples) {
        const got = ratRes.body?.[sample.animeId];
        if (got && got.count === sample.count && got.avg === sample.avg) matched += 1;
      }
      ratingsSample.checked = true;
      ratingsSample.httpStatus = ratRes.status;
      ratingsSample.expectedCount = probes.ratingSamples.length;
      ratingsSample.matchedCount = matched;
    }

    const commentsSample = { checked: false };
    if (probes.commentSample) {
      const cmRes = await getJsonReadOnly(
        baseUrl,
        `/alapi/comments?animeId=${encodeURIComponent(probes.commentSample.animeId)}`,
      );
      if (cmRes.status !== 200) httpErrors.push(`/alapi/comments HTTP ${cmRes.status}`);
      commentsSample.checked = true;
      commentsSample.httpStatus = cmRes.status;
      commentsSample.expectedVisibleCount = probes.commentSample.expectedVisibleCount;
      commentsSample.actualVisibleCount = Array.isArray(cmRes.body) ? cmRes.body.length : -1;
    }

    httpCheckMs = Math.round((performance.now() - tHttp0) * 10) / 10;

    const votesTotalWeight = Array.isArray(votesRes.body?.items)
      ? votesRes.body.items.reduce((acc, item) => acc + (Number(item?.votes) || 0), 0)
      : null;

    gatewaySummary = {
      httpMethodUsed: 'GET_ONLY',
      ephemeralBindHost: '127.0.0.1',
      donateConfig: {
        httpStatus: donateRes.status,
        yoomoneyReceiver: donateRes.body?.yoomoneyReceiver ?? null,
        monthlyCollectedRub: donateRes.body?.monthlyCollectedRub ?? null,
        monthlySupporters: donateRes.body?.monthlySupporters ?? null,
        supportersCount: Array.isArray(donateRes.body?.supporters) ? donateRes.body.supporters.length : null,
      },
      announcements: {
        httpStatus: annRes.status,
        hasPublicActive: Boolean(annRes.body?.announcement),
      },
      votes: {
        httpStatus: votesRes.status,
        ok: Boolean(votesRes.body?.ok),
        totalWeight: votesTotalWeight,
      },
      leaderboard: {
        httpStatus: lbRes.status,
        totalParticipants: typeof lbRes.body?.totalParticipants === 'number' ? lbRes.body.totalParticipants : null,
      },
      legal: {
        httpStatus: legalRes.status,
      },
      adminAnalytics,
      syncSample,
      ratingsSample,
      commentsSample,
    };

    reconciliation = reconcileAggregates({ fileAggregates, gatewaySummary });
  } catch (err) {
    // У старых комплектов шлюза ещё нет классификатора. Даже там исключение
    // JSON не должно переносить содержимое снимка в отчёт.
    drillCategory = err instanceof SyntaxError ? 'invalid_json' :
      (backup.backupErrorCategory?.(err) ?? 'drill_failed');
    drillError = err instanceof SyntaxError ? drillCategory : (err?.message || drillCategory);
  } finally {
    const tCleanup0 = performance.now();
    await stopChildCleanly(child);
    try {
      fs.rmSync(sandboxDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    } catch {}
    cleanupMs = Math.round((performance.now() - tCleanup0) * 10) / 10;
  }

  const cleanup = verifyTempCleanup(sandboxDir, resolvedTmpRoot);
  const totalRestoreDurationMs = Math.round((verifyMs + restoreMs + gatewayStartMs + httpCheckMs) * 10) / 10;
  const sla = evaluateSla({
    backupAgeMs: backupAge.ageMs,
    restoreDurationMs: totalRestoreDurationMs,
    rpoHours,
    rtoSeconds,
  });

  if (drillError) {
    const err = new Error(drillError);
    err.drillCategory = drillCategory;
    err.cleanup = cleanup;
    throw err;
  }

  const ok = Boolean(
    isolation?.ok
    && reconciliation?.ok
    && sla.passed
    && cleanup.ok
    && httpErrors.length === 0,
  );

  return {
    ok,
    executedAt: new Date(nowMs).toISOString(),
    source: {
      mode: resolvedSource.mode,
      archiveName: resolvedSource.archiveName,
      sizeBytes: resolvedSource.sizeBytes,
      encrypted: resolvedSource.encrypted,
      availableArchivesCount: resolvedSource.availableArchivesCount,
      restoredFilesCount: restoredFiles.length,
      restoredFiles: restoredFiles.slice().sort(),
      skippedLegacyFiles: skippedLegacyFiles.slice().sort(),
    },
    backupAge,
    recovery,
    sla,
    timings: {
      verifyMs,
      restoreMs,
      gatewayStartMs,
      httpCheckMs,
      totalRestoreDurationMs,
      cleanupMs,
    },
    isolation,
    fileAggregates,
    gatewaySummary,
    reconciliation,
    httpErrors,
    cleanup,
  };
}

/** Формирует лаконичный отчёт в стиле No-Slop для вывода CLI. */
export function formatDrillReportText(result) {
  const lines = [
    `=== AniPulse Backup-Restore Drill (${result.ok ? 'PASS' : 'FAIL'}) ===`,
    `Дата проверки: ${result.executedAt}`,
    result.recovery.mode === 'restore'
      ? `Восстановлены три потока. До запуска сервиса требуется сверка письменных отзывов. Учтено удалений аккаунтов — ${result.recovery.accountsReplayed}, изображений восстановлено — ${result.recovery.avatarsRestored}, исключено — ${result.recovery.avatarsExcluded}. Требуется сверка ботов — ${result.recovery.botReconciliationRequired ? 'да' : 'нет'}.`
      : 'Только осмотр данных. Журнал удалений и изображения не проверялись.',
    `Копия: ${result.source.archiveName} (${(result.source.sizeBytes / 1024).toFixed(1)} КБ, шифрование=${result.source.encrypted ? 'AES-256-GCM' : 'нет'}, файлов=${result.source.restoredFilesCount})`,
    `Возраст копии (RPO): ${result.backupAge.ageHours} ч (${result.backupAge.ageMinutes} мин) / порог ${result.sla.rpoTargetHours} ч -> ${result.sla.rpoPassed ? 'PASS' : 'FAIL'}`,
    `Время восстановления + проверки (RTO шага): ${result.timings.totalRestoreDurationMs} мс (verify=${result.timings.verifyMs} мс, restore=${result.timings.restoreMs} мс, start=${result.timings.gatewayStartMs} мс, http=${result.timings.httpCheckMs} мс) / порог ${result.sla.rtoTargetSeconds} с -> ${result.sla.rtoPassed ? 'PASS' : 'FAIL'}`,
    `Изоляция: ${result.isolation.ok ? 'PASS' : 'FAIL'} (проверено секретов=${result.isolation.checkedSecretFilesCount}, исходящие каналы отключены)`,
    `Сверка агрегатов: ${result.reconciliation.passedChecks}/${result.reconciliation.totalChecks} -> ${result.reconciliation.ok ? 'PASS' : 'FAIL'}`,
    `Агрегаты: пользователей=${result.fileAggregates.users.total} (хранителей=${result.fileAggregates.users.activeKeepers}), слотов sync=${result.fileAggregates.sync.userSlots} (прогресс=${result.fileAggregates.sync.progressEntries}, избранное=${result.fileAggregates.sync.favoritesEntries}), аналитика=${result.fileAggregates.analytics.totalInstalls} установок / ${result.fileAggregates.analytics.daysCount} дн., донаты=${result.fileAggregates.donations.operationsCount} опер. (${result.fileAggregates.donations.historyTotalRub} ₽, за месяц ${result.fileAggregates.donations.monthlyCollectedRub} ₽), баг-репорты=${result.fileAggregates.bugReports.total} (крашей=${result.fileAggregates.bugReports.crashes})`,
    `Очистка песочницы: ${result.cleanup.ok ? 'PASS' : 'FAIL'} (sandboxRemoved=${result.cleanup.sandboxRemoved}, remainingTempFiles=${result.cleanup.remainingTempFiles}, cleanup=${result.timings.cleanupMs} мс)`,
  ];
  if (!result.reconciliation.ok) {
    const failed = result.reconciliation.checks.filter((c) => !c.ok);
    for (const item of failed) {
      lines.push(`  FAIL ${item.name}: expected=${JSON.stringify(item.expected)} actual=${JSON.stringify(item.actual)}`);
    }
  }
  return lines.join('\n');
}

export function parseCliArgs(argv) {
  const opts = {
    source: '',
    keyFile: undefined,
    serverDir: DEFAULT_SERVER_DIR,
    rpoHours: DEFAULT_RPO_HOURS,
    rtoSeconds: DEFAULT_RTO_SECONDS,
    tmpRoot: os.tmpdir(),
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--source' && argv[i + 1]) {
      opts.source = argv[++i];
    } else if (arg === '--key-file' && argv[i + 1]) {
      opts.keyFile = argv[++i];
    } else if (arg === '--deletion-journal' && argv[i + 1]) {
      opts.deletionJournalFile = argv[++i];
    } else if (arg === '--avatars-archive' && argv[i + 1]) {
      opts.avatarsArchive = argv[++i];
    } else if (arg === '--expected-deletion-tip' && argv[i + 1]) {
      opts.expectedDeletionTip = argv[++i];
    } else if (arg === '--server-dir' && argv[i + 1]) {
      opts.serverDir = argv[++i];
    } else if (arg === '--rpo-hours' && argv[i + 1]) {
      opts.rpoHours = Number(argv[++i]);
    } else if (arg === '--rto-sec' && argv[i + 1]) {
      opts.rtoSeconds = Number(argv[++i]);
    } else if (arg === '--tmp-dir' && argv[i + 1]) {
      opts.tmpRoot = argv[++i];
    } else {
      throw new Error(`Неизвестный или неполный аргумент CLI: ${arg}`);
    }
  }
  return opts;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const USAGE = 'Использование: node scripts/ops-backup-drill.mjs --source <архив-или-каталог> [--key-file <путь>] [--deletion-journal <архив> --avatars-archive <архив> --expected-deletion-tip <seq:hash>] [--server-dir <путь>] [--rpo-hours 24] [--rto-sec 300] [--tmp-dir <путь>] [--json]';
  (async () => {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(USAGE);
      return;
    }
    if (!opts.source) {
      console.error(`Ошибка: требуется --source.\n${USAGE}`);
      process.exitCode = 1;
      return;
    }
    const result = await runBackupRestoreDrill(opts);
    console.log(opts.json ? JSON.stringify(result, null, 2) : formatDrillReportText(result));
    // Дождаться полной записи JSON в канал даже при медленном чтении отчёта.
    process.exitCode = result.ok ? 0 : 1;
  })().catch((err) => {
    console.error('[ops-backup-drill] Ошибка:', err?.drillCategory || 'check_inputs');
    process.exitCode = 1;
  });
}
