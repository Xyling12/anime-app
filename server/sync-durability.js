'use strict';

// Один писатель (gateway). Маленький снимок изменений между записями общей
// базы. Атомарная замена защищает от остановки процесса, не от потери питания.
const fs = require('node:fs');
const path = require('node:path');
const { resolveSyncSlotKey } = require('./wave3');
const { pruneProgressWithArchive } = require('./stats-and-ranking');

const MAX_BYTES = 512 * 1024;
const FIELDS = ['progress', 'favorites', 'hiddenContinue'];
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const validGeneration = n => Number.isSafeInteger(n) && n >= 0;
const invalid = () => { throw new Error('Invalid pending sync data'); };

function replaceFile(file, data) {
  const temp = file + '.writing';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function replay(entry, changes) {
  for (const field of FIELDS) {
    if (!record(changes[field])) invalid();
    const target = entry[field] ||= {};
    for (const [key, value] of Object.entries(changes[field])) {
      if (field === 'hiddenContinue') {
        if (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(value)) invalid();
        target[key] = Math.max(target[key] || 0, value);
        continue;
      }
      if (!record(value) || !Number.isSafeInteger(value.animeId) || value.animeId <= 0 ||
          !Number.isSafeInteger(value.updatedAt)) invalid();
      const progress = field === 'progress';
      if (progress && (!Number.isSafeInteger(value.episode) || value.episode <= 0)) invalid();
      if (key !== (progress ? value.animeId + ':' + value.episode : String(value.animeId))) invalid();
      const old = target[key];
      if (!old || old.updatedAt < value.updatedAt || (old.updatedAt === value.updatedAt && !old.deleted)) {
        target[key] = value;
      }
    }
  }
  if (Array.isArray(changes.serverWatchDays)) entry.serverWatchDays = changes.serverWatchDays;
  pruneProgressWithArchive(entry, 5000, Date.now());
  for (const field of ['favorites', 'hiddenContinue']) {
    const rows = entry[field];
    const keys = Object.keys(rows);
    if (keys.length <= 2000) continue;
    const time = k => Number(rows[k]?.updatedAt ?? rows[k]);
    keys.sort((a, b) => time(a) - time(b));
    for (const k of keys.slice(0, -2000)) delete rows[k];
  }
}

function createSyncJournal(dir) {
  const journal = path.join(dir, 'sync.pending.json');
  const main = path.join(dir, 'sync.json');
  const pending = new Map();
  let active = false;
  let retry = false;

  function recover(getUsers) {
    // Только при запуске шлюза, до приёма соединений. Не применяем незавершённую запись.
    for (const file of [journal, main]) fs.rmSync(file + '.writing', { force: true });
    const stat = fs.lstatSync(journal, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) invalid();
    const rows = JSON.parse(fs.readFileSync(journal, 'utf8'));
    if (!Array.isArray(rows) || !rows.length) invalid();
    const db = fs.existsSync(main) ? JSON.parse(fs.readFileSync(main, 'utf8')) : { users: {} };
    const checkpoint = db.syncCheckpoint ?? 0;
    if (!record(db.users) || !validGeneration(checkpoint)) invalid();
    if (!fs.existsSync(path.join(dir, 'users.json'))) invalid();
    const users = getUsers();
    let latest = checkpoint;
    for (const row of rows) {
      if (!record(row) || !validGeneration(row.generation) || typeof row.slot !== 'string') invalid();
      if (row.generation <= checkpoint) continue;
      const match = /^([1-9]\d*)(?:::(p_[a-z0-9]{4,16}))?$/.exec(row.slot);
      if (!match) invalid();
      const user = users.get(Number(match[1]));
      latest = Math.max(latest, row.generation);
      // Профиль или аккаунт могли быть удалены между записями файлов.
      if (!user || resolveSyncSlotKey(user, match[2]).slotKey !== row.slot) continue;
      replay(db.users[row.slot] ||= {}, row);
    }
    if (latest > checkpoint) {
      db.syncCheckpoint = latest;
      replaceFile(main, JSON.stringify(db));
    }
    fs.unlinkSync(journal);
  }

  function publish() {
    if (!pending.size) {
      if (active) fs.rmSync(journal, { force: true });
      active = false;
      retry = false;
      return true;
    }
    const json = JSON.stringify([...pending.values()]);
    if (Buffer.byteLength(json) > MAX_BYTES) return false;
    retry = true;
    replaceFile(journal, json);
    active = true;
    retry = false;
    return true;
  }

  function remember(slot, entry, generation, changes) {
    if (!FIELDS.some(field => changes[field].length)) return !retry || publish();
    // Пока большой снимок ждёт диска, остальным профилям всё ещё нужна
    // предыдущая подтверждённая строка. Обновляем её только целиком.
    const previous = pending.get(slot);
    const row = { slot, generation, serverWatchDays: entry.serverWatchDays };
    for (const field of FIELDS) {
      row[field] = { ...previous?.[field] };
      for (const key of changes[field]) {
        const value = entry[field][key];
        if (value !== undefined) row[field][key] = value;
        else delete row[field][key];
      }
    }
    pending.set(slot, row);
    if (publish()) return true;
    // Крупный импорт подтверждается только после полной записи sync.json.
    if (previous) pending.set(slot, previous);
    else pending.delete(slot);
    return false;
  }

  function checkpoint(generation) {
    for (const [slot, row] of pending) {
      if (row.generation <= generation) pending.delete(slot);
    }
    if (!publish()) throw new Error('Pending sync checkpoint failed');
  }

  return { recover, remember, checkpoint };
}

module.exports = { createSyncJournal };
