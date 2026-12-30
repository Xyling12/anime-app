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

function recordBugReport(filePath, entry, { maxEntries = 2000 } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const line = JSON.stringify(entry) + '\n';
  fs.appendFileSync(filePath, line, { encoding: 'utf8', mode: 0o600 });

  // Периодическая авторотация и жёсткий лимит размера файла (4 МБ)
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_FILE_BYTES || stat.size > maxEntries * 1024) {
      const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
      if (stat.size > MAX_FILE_BYTES || lines.length > maxEntries + 200) {
        const keptLines = lines.slice(-maxEntries);
        let kept = keptLines.join('\n') + (keptLines.length ? '\n' : '');
        while (Buffer.byteLength(kept, 'utf8') > MAX_FILE_BYTES && keptLines.length > 1) {
          keptLines.shift();
          kept = keptLines.join('\n') + '\n';
        }
        const tmp = filePath + '.tmp.' + process.pid;
        fs.writeFileSync(tmp, kept, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, filePath);
      }
    }
  } catch (_) {}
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
    const tmp = filePath + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, outLines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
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
  const summary = summarizeBugReports(file, { sinceDays: days });
  console.log(asJson ? JSON.stringify(summary, null, 2) : formatSummaryText(summary));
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
  recordBugReport,
  anonymizeUser,
  loadBugReports,
  summarizeBugReports,
  formatSummaryText,
};
