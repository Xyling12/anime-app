'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION_RE = /AniPulse\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:\s*\(\d+\))?)/i;

function extractAppVersion(explicitVersion, text) {
  const raw = String(text || '').trim();
  // Отправить сохранённое падение можно уже после обновления APK.
  const header = raw.match(/^\[CRASH\]\s+AniPulse\s+v?(\d+\.\d+\.\d+(?:[ \t]*\(\d+\))?)(?=\s|$)/i);
  if (header) return header[1].replace(/\s+/g, ' ').trim().slice(0, 40);
  const clean = String(explicitVersion || '').trim().slice(0, 40);
  if (clean) return clean;
  const m = raw.match(VERSION_RE);
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 40) : '';
}

function detectKind(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (s.startsWith('[CRASH]')) return 'crash';
  if (/(?:Exception|Error|Throwable|Fatal|ANR)\b/.test(s) && /\n\s*at\s+[a-zA-Z0-9_.$]+/.test(s)) return 'crash';
  return 'user';
}

function normalizeReportText(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
  // Строки стека нужны для группировки, обычные обращения остаются однострочными.
  return (detectKind(raw) === 'crash'
    ? raw.replace(/[^\S\n]+/g, ' ')
    : raw.replace(/\s+/g, ' ')).slice(0, 2000);
}

function crashLines(text) {
  // Старый шлюз объединял заголовок, исключение и все кадры в одну строку.
  const trace = String(text || '').trim()
    .replace(/^\[CRASH\].*?\s(?=[\w.$]+(?:Exception|Error|Throwable)\b)/s, '')
    .replace(/\s+(?=at [\w.$<>/-]+\()/g, '\n')
    .replace(/\s+(?=Caused by:\s)/g, '\n')
    .replace(/\s+(?=\.\.\.\s+\d+\s+more\b)/g, '\n');
  return trace.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

function computeFingerprint(kind, text) {
  const s = String(text || '').trim();
  if (kind !== 'crash') {
    const norm = s.toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
    return 'user:' + crypto.createHash('sha256').update(norm).digest('hex').slice(0, 10);
  }
  const lines = crashLines(s);
  const excLine = lines.find(l => /(?:Exception|Error|Throwable)/.test(l) && !l.startsWith('[CRASH]')) || lines[0] || '';
  const frames = lines
    .filter(l => l.startsWith('at '))
    .slice(0, 4)
    .map(l => l
      .replace(/\((?:SourceFile|Unknown Source)(?::\d+)?\)/g, '()')
      .replace(/:\d+\)/g, ')'));
  const normExc = excLine
    .replace(/\b0x[0-9a-f]+\b/gi, '0x?')
    .replace(/\b\d+(?:[KMGT]?i?B|ms)?\b/gi, '#');
  const basis = [normExc, ...frames].join('\n');
  return 'crash:' + crypto.createHash('sha256').update(basis).digest('hex').slice(0, 12);
}

function buildBugReportRecord({ text, contact = '', device = '', osVersion = '', appVersion = '', userId = null, nowMs = Date.now() }) {
  const cleanText = String(text || '').trim();
  const kind = detectKind(cleanText);
  const version = extractAppVersion(appVersion, cleanText);
  const fingerprint = computeFingerprint(kind, cleanText);
  return {
    id: crypto.randomBytes(6).toString('hex'),
    ts: new Date(nowMs).toISOString(),
    kind,
    appVersion: version,
    userId: userId ? Number(userId) : null,
    device: String(device || '').trim(),
    osVersion: String(osVersion || '').trim(),
    contact: String(contact || '').trim(),
    fingerprint,
    text: cleanText,
  };
}

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const DAY_MS = 86400_000;
const REPORT_CATEGORIES = new Set(['user', 'OpenGL', 'Compose', 'Media3', 'SQLite', 'Network', 'unknown']);

function statsPath(filePath) {
  return filePath.replace(/\.jsonl$/, '') + '-stats.json';
}

function requireValid(value) {
  if (!value) throw new Error('Invalid report retention data');
}

function readRegular(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  requireValid(stat.isFile() && stat.nlink === 1);
  return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
}

function parseStrict(raw) {
  // Сообщение JSON.parse может содержать фрагмент обращения.
  try { return JSON.parse(raw); } catch { throw new Error('Invalid report retention data'); }
}

function writePrivate(file, content) {
  const temp = file + '.tmp.' + crypto.randomUUID();
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

function isObject(obj) {
  return obj !== null && typeof obj === 'object' && !Array.isArray(obj);
}

function validateStats(raw, today) {
  if (raw === null) return { days: {}, archived: {} };
  const data = parseStrict(raw);
  requireValid(isObject(data) && Object.keys(data).length === 4 &&
    Number.isSafeInteger(data.scanned) && Number.isSafeInteger(data.kept) &&
    data.scanned >= data.kept && data.kept >= 0);
  let live = 0;
  for (const table of [data.days, data.archived]) {
    requireValid(isObject(table));
    for (const [day, counts] of Object.entries(table)) {
      requireValid(/^\d{4}-\d\d-\d\d$/.test(day) && day <= today &&
        reportDay(day + 'T00:00:00Z') === day && isObject(counts) && Object.keys(counts).length);
      for (const [category, count] of Object.entries(counts)) {
        requireValid(REPORT_CATEGORIES.has(category) && Number.isSafeInteger(count) && count > 0 &&
          count <= data.days[day]?.[category]);
        live += table === data.days ? count : -count;
        requireValid(Number.isSafeInteger(live));
      }
    }
  }
  // При ротации только по объёму журнал может ещё содержать обращения
  // за пределами календарного окна. В статистику они не попадают.
  requireValid(live <= data.kept);
  return data;
}

function countReport(table, day, category) {
  const bin = table[day] ??= {};
  bin[category] = (bin[category] || 0) + 1;
  requireValid(Number.isSafeInteger(bin[category]));
}

function orderedCounts(table) {
  return Object.fromEntries(Object.keys(table).sort().map(day => [
    day, Object.fromEntries(Object.keys(table[day]).sort().map(category => [category, table[day][category]])),
  ]));
}

function validateClock(nowMs) {
  requireValid(Number.isSafeInteger(nowMs) && nowMs > 0 && nowMs < 253402300800000);
}

function parseReportLine(line, nowMs, enforceAge = true) {
  const entry = parseStrict(line);
  requireValid(isObject(entry) && typeof entry.ts === 'string' && reportDay(entry.ts) &&
    typeof entry.text === 'string' && (entry.kind === undefined || ['crash', 'user'].includes(entry.kind)) &&
    (entry.contact == null || typeof entry.contact === 'string') &&
    (entry.userId == null || (Number.isSafeInteger(entry.userId) && entry.userId > 0)));
  const timestamp = Date.parse(entry.ts);
  requireValid(new Date(timestamp).toISOString() === entry.ts.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z') &&
    timestamp <= nowMs);
  const age = nowMs - timestamp;
  const redact = enforceAge && age >= 30 * DAY_MS && (entry.userId != null || Boolean(entry.contact));
  if (redact) {
    entry.userId = null;
    entry.contact = '';
  }
  return { entry, redact, expired: enforceAge && age >= 90 * DAY_MS };
}

// Снимок не зависит от того, успела ли пройти ежедневная очистка журнала.
function filteredReportLog(rawString, nowMs = Date.now()) {
  validateClock(nowMs);
  requireValid(typeof rawString === 'string');
  const output = [];
  for (const line of rawString.replace(/^\uFEFF/, '').split('\n')) {
    if (!line.trim()) continue;
    const { entry, expired } = parseReportLine(line, nowMs);
    if (!expired) output.push(JSON.stringify(entry) + '\n');
  }
  return output.join('');
}

// Единственный писатель — шлюз. При восстановлении он остановлен.
// В archived учтены только уже выбывшие строки. Остальную часть days
// пересчитываем из журнала, поэтому повторная проверка не увеличивает итог.
function planReports(filePath, raw, nowMs, maxEntries, maxBytes, apply, enforceAge = true) {
  validateClock(nowMs);
  const now = new Date(nowMs);
  const today = now.toISOString().slice(0, 10);
  const oldest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10);
  const target = statsPath(filePath);
  const stage = target + '.next';
  const current = readRegular(target);
  const next = readRegular(stage);
  const lines = (raw || '').split('\n').filter(line => line.trim());
  const scanned = lines.length;
  let previous = validateStats(current, today);
  // После прерывания между двумя rename длина журнала однозначно различает
  // состояния. Стадия появляется только при строгом уменьшении числа строк.
  let commitStage = false;
  if (next !== null) {
    const staged = validateStats(next, today);
    requireValid(raw !== null && staged.scanned > staged.kept &&
      (scanned === staged.scanned || scanned === staged.kept));
    commitStage = scanned === staged.kept;
    if (commitStage) previous = staged;
  }
  const archived = previous.archived;
  let statsPurgedDays = 0;
  for (const day of Object.keys(previous.days)) {
    if (day < oldest) {
      delete archived[day];
      statsPurgedDays++;
    }
  }
  const days = structuredClone(archived);
  let removed = 0, rotated = 0, anonymized = 0, size = 0;
  const kept = [];
  // Отбираем последние принятые обращения в пределах обоих лимитов.
  for (let i = lines.length - 1; i >= 0; i--) {
    const { entry, redact, expired } = parseReportLine(lines[i], nowMs, enforceAge);
    const day = entry.ts.slice(0, 10);
    if (day < oldest && expired) { removed++; continue; }
    const category = (entry.kind || detectKind(entry.text)) === 'crash' ? crashCategory(entry.text).area : 'user';
    if (day >= oldest) countReport(days, day, category);
    if (expired) {
      countReport(archived, day, category);
      removed++;
      continue;
    }
    const line = JSON.stringify(entry) + '\n';
    size += Buffer.byteLength(line);
    if (size > maxBytes || kept.length >= maxEntries) {
      if (day >= oldest) countReport(archived, day, category);
      rotated++;
      continue;
    }
    kept.push(line);
    if (redact) anonymized++;
  }
  const statsReports = Object.values(days).reduce((sum, bin) =>
    sum + Object.values(bin).reduce((subtotal, n) => subtotal + n, 0), 0);
  requireValid(Number.isSafeInteger(statsReports));
  const statsDays = Object.keys(days).length;
  if (apply) {
    if (commitStage) fs.renameSync(stage, target);
    else if (next !== null) fs.unlinkSync(stage);
    const dropped = removed + rotated;
    const inputCount = dropped || statsPurgedDays ? scanned : Math.max(scanned, previous.scanned || 0);
    const output = JSON.stringify({
      days: orderedCounts(days), archived: orderedCounts(archived), scanned: inputCount, kept: kept.length,
    }) + '\n';
    if (dropped) writePrivate(stage, output);
    if (dropped || anonymized || (raw && Buffer.byteLength(raw) > maxBytes)) writePrivate(filePath, kept.reverse().join(''));
    if (dropped) fs.renameSync(stage, target);
    else if ((statsDays || current !== null || commitStage) && output !== (commitStage ? next : current)) writePrivate(target, output);
  }
  return { scanned, removed, anonymized, rotated, statsDays, statsPurgedDays, statsReports };
}

function maintainReports(filePath, { nowMs = Date.now(), apply = false } = {}) {
  requireValid(typeof apply === 'boolean');
  return planReports(filePath, readRegular(filePath), nowMs, MAX_ENTRIES, MAX_FILE_BYTES, apply);
}

// Метаданные одного рабочего журнала без текстов и контактов. После замены
// файла очисткой или отзывом аккаунта проверяем число строк заново.
let appendIndex;

function reportFileStat(filePath) {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat) return null;
  requireValid(stat.isFile() && stat.nlink === 1);
  return stat;
}

function recordBugReport(filePath, entry, { maxEntries = MAX_ENTRIES } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const line = JSON.stringify(entry) + '\n';
  const bytes = Buffer.byteLength(line);
  requireValid(Number.isSafeInteger(maxEntries) && maxEntries > 0 && bytes <= MAX_FILE_BYTES);
  const stat = reportFileStat(filePath);
  const pending = fs.lstatSync(statsPath(filePath) + '.next', { throwIfNoEntry: false });
  let count = 0, separator = '', raw;
  if (stat && appendIndex?.filePath === filePath && stat.ino === appendIndex.stat.ino &&
      stat.size === appendIndex.stat.size && stat.mtimeMs === appendIndex.stat.mtimeMs) {
    count = appendIndex.count;
  } else if (stat) {
    raw = readRegular(filePath);
    count = raw.split('\n').filter(Boolean).length;
    if (raw && !raw.endsWith('\n')) separator = '\n';
  }
  // Как раньше, для штатного лимита оставляем запас между ротациями.
  const threshold = maxEntries === MAX_ENTRIES ? MAX_ENTRIES + 200 : maxEntries;
  if (pending || count >= threshold || (stat?.size || 0) + bytes + separator.length > MAX_FILE_BYTES) {
    const payload = raw ?? readRegular(filePath);
    const contentLimit = MAX_FILE_BYTES - bytes - separator.length;
    const result = planReports(filePath, payload, Date.now(), maxEntries - 1, contentLimit, true, false);
    count = result.scanned - result.rotated;
    if (result.rotated || (payload && Buffer.byteLength(payload) > contentLimit)) separator = '';
  }
  fs.appendFileSync(filePath, separator + line, { encoding: 'utf8', mode: 0o600 });
  appendIndex = { filePath, stat: reportFileStat(filePath), count: count + 1 };
  return entry;
}

function anonymizeUser(filePath, userId) {
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0 || !fs.existsSync(filePath)) return 0;
  const raw = fs.readFileSync(filePath, 'utf8');
  let changed = 0;
  const outLines = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj) && Number(obj.userId) === uid) {
        obj.userId = null;
        obj.contact = '';
        changed += 1;
        outLines.push(JSON.stringify(obj));
      } else {
        outLines.push(trimmed);
      }
    } catch (_) {
      outLines.push(trimmed);
    }
  }
  if (changed > 0) {
    writePrivate(filePath, outLines.join('\n') + '\n');
  }
  return changed;
}

function loadBugReports(filePath, { sinceDays = 30, nowMs = Date.now() } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    return [];
  }
  const cutoff = sinceDays > 0 ? nowMs - sinceDays * 24 * 60 * 60 * 1000 : 0;
  const out = [];
  for (const line of raw.replace(/^\uFEFF/, '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      if (typeof obj.text !== 'string' && typeof obj.kind !== 'string' && typeof obj.fingerprint !== 'string') continue;
      const ts = typeof obj.ts === 'string' ? obj.ts : '';
      const t = Date.parse(ts);
      if (cutoff && Number.isFinite(t) && t < cutoff) continue;
      out.push(obj);
    } catch (_) {}
  }
  return out;
}

// Сводка доступна дежурным и попадает в отчёты. Никаких свободных полей из журнала,
// даже для старых записей, где идентификатор группы и версия могли быть произвольными.
function reportVersion(value) {
  const match = /^(\d{1,3}\.\d{1,3}\.\d{1,3})(?: *\((\d{1,5})\))?$/.exec(value);
  if (!match) return 'unknown';
  return match[1] + (match[2] ? ' (' + match[2] + ')' : '');
}

function reportDay(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return '';
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
}

const KNOWN_CAUSES = new Set([
  'IllegalStateException', 'IllegalArgumentException', 'NullPointerException',
  'IndexOutOfBoundsException', 'ArrayIndexOutOfBoundsException', 'ClassCastException',
  'OutOfMemoryError', 'StackOverflowError', 'UnsatisfiedLinkError', 'NoSuchMethodError',
  'NoClassDefFoundError', 'SecurityException', 'IOException', 'SocketTimeoutException',
  'UnknownHostException', 'SSLHandshakeException', 'SQLiteException', 'SQLiteFullException',
  'SQLiteDatabaseCorruptException', 'PlaybackException', 'ExoPlaybackException',
  'DecoderInitializationException', 'DecoderException', 'CodecException', 'RuntimeException',
  'ConcurrentModificationException', 'ActivityNotFoundException', 'TransactionTooLargeException',
]);

function crashCategory(text) {
  const lines = crashLines(text);
  // При вложенных исключениях берём последнюю известную причину.
  let cause = /\bANR\b/.test(text) ? 'ANR' : 'unknown';
  for (const line of lines) {
    const name = /^(?:Caused by:\s*)?(?:[\w.$]+[.$])?(\w+(?:Exception|Error))\b/.exec(line)?.[1];
    if (KNOWN_CAUSES.has(name)) cause = name;
  }
  let area = 'unknown';
  if (/android\.opengl\.|GLSurfaceView|\bEGL\b|No config chosen/i.test(text)) area = 'OpenGL';
  else if (/androidx\.compose\.|Placement happened before lookahead|Key .* was already used/i.test(text)) area = 'Compose';
  else if (/androidx\.media3\.|exoplayer|MediaCodec/i.test(text)) area = 'Media3';
  else if (/androidx\.room\.|sqlite/i.test(text)) area = 'SQLite';
  else if (/okhttp|java\.net\.|javax\.net\./i.test(text)) area = 'Network';
  return { cause, area };
}

function summarizeBugReports(filePath, { sinceDays = 30, maxCrashes = 15, nowMs = Date.now() } = {}) {
  const items = loadBugReports(filePath, { sinceDays, nowMs });
  const byVersionMap = new Map();
  const crashGroups = new Map();
  let crashesCount = 0;
  for (const it of items) {
    const text = typeof it.text === 'string' ? it.text : '';
    const kind = it.kind === 'crash' || it.kind === 'user' ? it.kind : detectKind(text);
    const raw = typeof it.appVersion === 'string' ? it.appVersion : '';
    const version = reportVersion(kind === 'crash' ? extractAppVersion(raw, text) : raw);
    byVersionMap.set(version, (byVersionMap.get(version) || 0) + 1);
    if (kind !== 'crash') continue;

    crashesCount++;
    const day = typeof it.ts === 'string' ? reportDay(it.ts) : '';
    const key = text ? computeFingerprint('crash', text) : 'crash:unknown';
    let group = crashGroups.get(key);
    if (!group) {
      group = { fingerprint: key, ...crashCategory(text), count: 0, versions: new Set(), latestDay: '' };
      crashGroups.set(key, group);
    }
    group.count++;
    group.versions.add(version);
    if (day > group.latestDay) group.latestDay = day;
  }

  const topCrashes = Array.from(crashGroups.values())
    .sort((a, b) => b.count - a.count || b.latestDay.localeCompare(a.latestDay))
    .slice(0, maxCrashes)
    .map(g => ({ ...g, versions: Array.from(g.versions) }));
  return {
    total: items.length,
    crashes: crashesCount,
    userReportsCount: items.length - crashesCount,
    byVersion: Object.fromEntries(byVersionMap),
    topCrashes,
  };
}

// Q3. Окна по времени получения, только завершённые сутки UTC. Старая
// сводка сохраняет совместимость, в том числе с записями без даты.
function triageBugReports(filePath, { nowMs = Date.now() } = {}) {
  validateClock(nowMs);
  const end = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const excluded = { invalid: 0, outside: 0 };
  const rows = [];
  const seen = new Set();
  for (const line of (readRegular(filePath) || '').split('\n')) {
    if (!line.trim()) continue;
    let item;
    try {
      item = parseStrict(line);
      requireValid(typeof item?.ts === 'string' && reportDay(item.ts) &&
        new Date(item.ts).toISOString() === item.ts.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z') &&
        Date.parse(item.ts) <= nowMs && typeof item.text === 'string' && item.text.trim());
    } catch {
      excluded.invalid++;
      continue;
    }
    const age = end - Date.parse(item.ts);
    if (age <= 0 || age > 30 * DAY_MS) {
      excluded.outside++;
      continue;
    }
    // Один и тот же стек ещё не означает повторную доставку записи.
    const identified = typeof item.id === 'string' && /^[a-f0-9]{12}$/.test(item.id);
    const duplicate = identified && seen.has(line);
    if (identified) seen.add(line);
    const kind = ['user', 'crash'].includes(item.kind) ? item.kind : detectKind(item.text);
    const crash = kind === 'crash';
    const raw = typeof item.appVersion === 'string' ? item.appVersion : '';
    const version = reportVersion(crash ? extractAppVersion(raw, item.text) : raw);
    const account = Number.isSafeInteger(item.userId) && item.userId > 0 ? item.userId : null;
    const platform = typeof item.osVersion === 'string'
      ? /^Android \d{1,2}(?=\.|$)/.exec(item.osVersion)?.[0] || 'unknown' : 'unknown';
    const firstSupportedAbi = /(?:^|\s)ABI: (arm64-v8a|armeabi-v7a|x86_64|x86)(?=,|\s|$)/.exec(item.text)?.[1] || 'unknown';
    const frames = crash ? crashLines(item.text).filter(l => /^at com\.anipulse\.app\./.test(l))
      .slice(0, 3).map(l => l.split('(')[0]) : [];
    // Только метка группы. Из произвольного текста не выводим названия методов и устройства.
    const appFrames = frames.length ? crypto.createHash('sha256').update(frames.join('\n'))
      .digest('hex').slice(0, 12) : 'unknown';
    const scenario = /\bui\.(player|catalog|profile|home|details|library|tv)\./.exec(frames.join('\n'))?.[1] || 'unknown';
    const thread = /(?:^|\n)Поток: (main|background)(?=\s|$)/.exec(item.text)?.[1] || 'unknown';
    const key = crash ? JSON.stringify({
      ...crashCategory(item.text), appFrames, version, platform, firstSupportedAbi, scenario, thread,
    }) : null;
    const missing = !crash && /^(?:Нет|Отсутствует) видео для тайтла #\d+\b/.test(item.text)
      ? (item.device === 'web' ? 'web' : platform.startsWith('Android ') ? 'android' : 'unknown') : null;
    // Повторная отправка с устройства получает новый id. Точность времени в шапке —
    // одна секунда, поэтому это только оценка. Не вычитаем её из числа сообщений.
    const stamp = crash && account && item.text.startsWith('[CRASH] AniPulse ')
      ? /\nВремя: (\S+) \| ABI: /.exec(item.text)?.[1] : null;
    const resendKey = stamp && reportDay(stamp) ? account + ':' + item.text : null;
    rows.push({ age, duplicate, account, key, version, missing, resendKey });
  }
  if (!rows.length) throw new Error('Нет данных за период');

  function window(from, to) {
    const groups = new Map(), accounts = new Set(), byVersion = new Map();
    const sent = new Set(), missingVideo = { web: 0, android: 0, unknown: 0 };
    let reports = 0, crashes = 0, duplicateRows = 0, unattributedCrashes = 0, possibleResends = 0;
    for (const row of rows) {
      if (row.age <= from * DAY_MS || row.age > to * DAY_MS) continue;
      if (row.duplicate) { duplicateRows++; continue; }
      reports++;
      byVersion.set(row.version, (byVersion.get(row.version) || 0) + 1);
      if (row.missing) missingVideo[row.missing]++;
      if (!row.key) continue;
      if (row.resendKey) {
        if (sent.has(row.resendKey)) possibleResends++;
        sent.add(row.resendKey);
      }
      crashes++;
      if (row.account) accounts.add(row.account);
      else unattributedCrashes++;
      const g = groups.get(row.key) || { count: 0, accounts: new Set() };
      g.count++;
      if (row.account) g.accounts.add(row.account);
      groups.set(row.key, g);
    }
    return {
      observed: reports > 0, reports, crashes, userReports: reports - crashes, duplicateRows, possibleResends, missingVideo,
      knownCrashAccounts: accounts.size || null, unattributedCrashes,
      byVersion: Object.fromEntries(byVersion),
      groups: Array.from(groups, ([key, g]) => ({
        ...JSON.parse(key), count: g.count, knownCrashAccounts: g.accounts.size || null,
      })).sort((a,b) => b.count - a.count),
    };
  }
  return {
    untilExclusive: new Date(end).toISOString().slice(0, 10), excluded,
    last30: window(0, 30), last7: window(0, 7), previous7: window(7, 14),
  };
}

function formatSummaryText(summary) {
  const lines = [
    '=== AniPulse · сводка сбоев ===',
    'Всего: ' + summary.total + ' (крашей: ' + summary.crashes + ', жалоб пользователей: ' + summary.userReportsCount + ')',
    'По версиям: ' + (Object.entries(summary.byVersion).map(([v, n]) => v + ': ' + n).join(', ') || 'нет данных'),
  ];
  if (summary.topCrashes.length) {
    lines.push('', '--- Частые сбои ---');
    for (const c of summary.topCrashes) {
      lines.push('• x' + c.count + ' ' + c.cause + ' / ' + c.area + ' [' + c.fingerprint + '] ' +
        c.versions.join(', ') + ' · ' + (c.latestDay || 'дата неизвестна'));
    }
  }
  return lines.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let days = 30;
  let file = process.env.ANIPULSE_BUG_REPORTS_FILE || path.join(__dirname, 'bug-reports.jsonl');
  let asJson = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--days' && args[i + 1]) { days = Number(args[++i]) || 0; }
    else if (args[i] === '--all') { days = 0; }
    else if (args[i] === '--file' && args[i + 1]) { file = args[++i]; }
    else if (args[i] === '--json') { asJson = true; }
  }
  if (args.includes('--triage')) {
    try { console.log(JSON.stringify(triageBugReports(file), null, 2)); }
    catch {
      console.error('Нет данных для сравнения или журнал недоступен');
      process.exitCode = 1;
    }
  } else {
    const summary = summarizeBugReports(file, { sinceDays: days });
    console.log(asJson ? JSON.stringify(summary, null, 2) : formatSummaryText(summary));
  }
}

/** Не копируем поля обращения в почтовый ящик или Telegram. */
function reportAdminNotice({ kind, isPlus }) {
  const subject = kind === 'crash' ? 'Отчёт о сбое AniPulse' : 'Новое обращение в AniPulse';
  const message = 'Подробности доступны в журнале обращений на основном сервере.';
  return { subject, message, telegram: isPlus && kind !== 'crash' ? subject + '. ' + message : null };
}

module.exports = {
  reportAdminNotice,
  MAX_FILE_BYTES,
  extractAppVersion,
  detectKind,
  normalizeReportText,
  computeFingerprint,
  buildBugReportRecord,
  filteredReportLog,
  maintainReports,
  recordBugReport,
  anonymizeUser,
  loadBugReports,
  summarizeBugReports,
  triageBugReports,
  formatSummaryText,
};
