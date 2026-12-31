'use strict';

// Единственный писатель активной базы — сам шлюз. CLI только считает, архивы не изменяет.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const diagnostics = require('./bug-report-store');
const analytics = require('./analytics-store');
const statistics = [
  ['analytics.json', analytics],
  ['playback-telemetry.json', require('./playback-telemetry')],
];
const DAY = 86_400_000;
const AUDIT = ['admin-audit.jsonl', 'admin-audit.jsonl.1'];
const COMPLAINTS = 'reports.json';
const BUGS = 'bug-reports.jsonl';
const PAYMENTS = 'donations.json';

function validTime(value) {
  return Number.isSafeInteger(value) && value >= Date.UTC(2000, 0, 1) && value < Date.UTC(2100, 0, 1);
}

function read(dir, name) {
  const file = path.join(dir, name);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1) throw new Error('invalid_store');
  return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
}

function replace(file, content) {
  const temp = file + '.retention-' + randomUUID();
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

function parse(raw) {
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new Error('invalid_json');
}

function filterByAge(items, field, nowMs, days) {
  let undated = 0;
  const kept = items.filter(item => {
    const ts = item?.[field];
    if (!validTime(ts) || ts > nowMs) {
      // Не угадываем дату. Такие строки нужно проверить до ввода архива в работу.
      undated++;
      return true;
    }
    return nowMs - ts < days * DAY;
  });
  return { kept, counts: { scanned: items.length, removed: items.length - kept.length, undated } };
}

function retainedComplaints(items, nowMs) {
  if (!Array.isArray(items)) throw new Error('invalid_complaints');
  return filterByAge(items, 'createdAt', nowMs, 1095);
}

function readComplaints(dir) {
  const raw = read(dir, COMPLAINTS);
  return raw === null ? { seq: 0, items: [] } : parse(raw);
}

// За время ожидания бана или удаления могут измениться жалобы и связи с профилями.
function pendingComplaint(current, original) {
  const item = current.items.find(row => row.id === original.id);
  if (!item || item.status !== 'open' || item.action?.state !== 'processing' ||
      item.action.name !== original.action.name || item.action.startedAt !== original.action.startedAt) return null;
  return item;
}

function project(name, raw, nowMs) {
  if (name === COMPLAINTS) {
    const db = parse(raw);
    const { kept, counts } = retainedComplaints(db.items, nowMs);
    return { counts, content: counts.removed ? JSON.stringify({ ...db, items: kept }) : raw };
  }
  const lines = raw.split('\n').filter(line => line.trim());
  const { kept, counts } = filterByAge(lines.map(parse), 'ts', nowMs, 30);
  const content = counts.removed ? kept.map(row => JSON.stringify(row) + '\n').join('') : raw;
  return { counts, content };
}

// Отдельная проекция в памяти. Не меняет рабочую базу и не правит прежние снимки.
function archiveContent(name, raw, nowMs) {
  if (!validTime(nowMs)) throw new Error('invalid_clock');
  if (name === BUGS) return diagnostics.filteredReportLog(raw, nowMs);
  if (name === 'analytics.json') {
    // Не загружаем снимок в кеш работающего шлюза. У прежних версий нет daysMsk.
    const store = parse(raw);
    analytics.validateStore(store);
    const counts = analytics.prune(store, nowMs);
    if (counts.undated) throw new Error('retention_timestamp_review_required');
    return counts.days || counts.installs || counts.folded ? JSON.stringify(store) : raw;
  }
  if (!AUDIT.includes(name) && name !== COMPLAINTS) return raw;
  const result = project(name, raw, nowMs);
  if (result.counts.undated) throw new Error('retention_timestamp_review_required');
  return result.content;
}

// Три года — предварительная точка сверки по дате записи, никогда не основание удаления.
// Операции и история перекрываются. Не суммировать эти два счётчика.
function paymentReview(raw, nowMs) {
  const db = raw === null ? {} : parse(raw);
  if ((db.operations !== undefined && (!db.operations || typeof db.operations !== 'object' || Array.isArray(db.operations))) ||
      (db.history !== undefined && !Array.isArray(db.history))) throw new Error('invalid_payments');
  const review = rows => {
    const { counts } = filterByAge(rows, 'at', nowMs, 1095);
    return { scanned: counts.scanned, review: counts.removed, undated: counts.undated };
  };
  return { operations: review(Object.values(db.operations || {})), history: review(db.history || []) };
}

function maintainData(dir, { nowMs = Date.now(), apply = false } = {}) {
  if (!validTime(nowMs) || typeof apply !== 'boolean') throw new Error('invalid_options');
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('invalid_directory');
  const pending = [];
  const result = { mode: apply ? 'apply' : 'preview', undated: 0 };
  for (const name of [...AUDIT, COMPLAINTS]) {
    const raw = read(dir, name);
    if (raw === null) continue;
    const { content, counts } = project(name, raw, nowMs);
    result[name] = counts;
    result.undated += counts.undated;
    if (counts.removed) pending.push([path.join(dir, name), content]);
  }
  result.payments = paymentReview(read(dir, PAYMENTS), nowMs);
  // Эти хранилища буферизуют запись. Обход работает с тем же экземпляром, что и шлюз,
  // и не заменяет свежие события снимком файла. Сначала проверяем обе таблицы без записи.
  const active = [];
  for (const [name, store] of statistics) {
    const file = path.join(dir, name);
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('invalid_store');
    const counts = store.maintainRetention(file, nowMs);
    if (!counts) continue;
    result[name] = counts;
    result.undated += counts.undated;
    active.push([file, store]);
  }
  if (apply && result.undated) throw new Error('retention_timestamp_review_required');
  // При ошибке любой предварительной проверки не трогаем оставшиеся журналы.
  result.diagnostics = diagnostics.maintainReports(path.join(dir, BUGS), { nowMs, apply });
  if (apply) for (const [file, content] of pending) replace(file, content);
  if (apply) for (const [file, store] of active) store.maintainRetention(file, nowMs, true);
  return result;
}

function runDaily(dir, mode, log = console) {
  try {
    if (mode !== 'preview' && mode !== 'apply') throw new Error('invalid_mode');
    const summary = maintainData(dir, { apply: mode === 'apply' });
    log.info('[retention]', JSON.stringify(summary));
    if (summary.undated) log.error('[retention] Требуется проверка дат журналов');
    return summary;
  } catch {
    log.error('[retention] Проверка не завершена. Проверьте формат, даты и доступ к хранилищам.');
    return null;
  }
}

if (require.main === module) {
  const [flag, dir, ...extra] = process.argv.slice(2);
  if (flag !== '--preview' || !dir || extra.length) {
    console.error('node data-retention.js --preview <каталог данных>');
    process.exitCode = 2;
  } else {
    const result = runDaily(dir, 'preview');
    if (!result || result.undated) process.exitCode = 1;
  }
}
module.exports = { maintainData, runDaily, archiveContent, retainedComplaints, readComplaints, pendingComplaint };
