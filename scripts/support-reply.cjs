'use strict';

// Запуск от anipulse в /opt/anipulse. Без --apply только проверка адресата.
// node support-reply.cjs accepted|resolved "Текст" ISO_UTC [ISO_UTC ...] [--apply]
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

function prepare(reports, users, db, status, text, dates, now = Date.now()) {
  if (!['accepted', 'resolved'].includes(status) || !text?.trim() || text.length > 500 ||
      !dates.length || new Set(dates).size !== dates.length) throw Error('Проверьте параметры');
  const selected = dates.map(ts => {
    const matches = reports.filter(r => r.ts === ts);
    if (!ts || matches.length !== 1 || matches[0].kind !== 'user' || !matches[0].id) {
      throw Error('Нет однозначного обращения');
    }
    return matches[0];
  });
  const uid = selected[0].userId;
  if (!Number.isSafeInteger(uid) || uid < 1 || selected.some(r => r.userId !== uid) ||
      users.filter(u => u.id === uid).length !== 1) throw Error('Нужен один действующий автор');
  if (!Number.isSafeInteger(db.seq + 1) || db.seq < 0 || !db.byUser ||
      typeof db.byUser !== 'object' || Array.isArray(db.byUser)) throw Error('Неверный формат уведомлений');
  const list = db.byUser[uid] ?? [];
  if (!Array.isArray(list)) throw Error('Неверный список уведомлений');
  const group = createHash('sha256').update(JSON.stringify(selected.map(r => r.id).sort())).digest('hex');
  const prior = list.filter(n => n.supportGroup === group);
  if (prior.some(n => n.supportStatus === status || n.supportStatus === 'resolved')) {
    return { reports: selected.length, recipients: 1, duplicate: true };
  }
  const note = { id: ++db.seq, at: now, type: 'system', from: 'AniPulse',
    supportStatus: status, supportGroup: group, text: text.trim() };
  db.byUser[uid] = [...list, note].slice(-100);
  return { reports: selected.length, recipients: 1, duplicate: false };
}

function main(args) {
  const apply = args.at(-1) === '--apply';
  if (apply) args.pop();
  const [status, text, ...dates] = args;
  const read = file => fs.readFileSync(file, 'utf8');
  const file = 'notifications.json';
  const db = JSON.parse(read(file));
  const reports = read('bug-reports.jsonl').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const result = prepare(reports, JSON.parse(read('users.json')).users, db, status, text, dates);
  const write = apply && !result.duplicate;
  if (write) {
    // У шлюза синхронный цикл чтения и записи. Исключаем гонку с живым процессом.
    const state = execFileSync('systemctl', ['show', '-p', 'ActiveState', '--value', 'anipulse-gateway'],
      { encoding: 'utf8' }).trim();
    if (state !== 'inactive' || process.getuid() !== fs.statSync(file).uid) throw Error('Запись запрещена');
    const temp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify(db), { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  console.log(JSON.stringify({ ...result, written: write }));
}

module.exports = { prepare };
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch { console.error('Ответ не записан. Проверьте обращения, файл и состояние шлюза.'); process.exitCode = 1; }
}
