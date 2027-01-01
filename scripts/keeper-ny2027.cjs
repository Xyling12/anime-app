'use strict';

// Однократная операция с базой остановленного шлюза. Без --apply только расчёт в памяти.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const WEEK = 7 * 86400000;
const START = Date.parse('2026-12-31T00:00:00+03:00');
const MARK = 'keeperNewYear2027At';

function prepare(db, now, supporterPublicInfo) {
  if (!Array.isArray(db.users) || !db.users.length || !Number.isSafeInteger(db.seq)
      || !Number.isSafeInteger(now) || db.botReconciliationRequired) throw Error('База не готова');
  if (Object.hasOwn(db, MARK)) throw Error('Акция уже проведена');
  const ids = new Set();
  const counts = { total: db.users.length, gifts: 0, trials: 0, paid: 0, paidNoTg: 0, excluded: 0 };
  const users = db.users.map(u => {
    if (!Number.isSafeInteger(u?.id) || u.id < 1 || u.id > db.seq || ids.has(u.id)) throw Error('Некорректный ID');
    ids.add(u.id);
    if (u.patronRevoked || Number(u.bannedUntil) > now) {
      counts.excluded++;
      return u;
    }
    if ([u.plusUntil, u.supporterUntil, u.bannedUntil].some(v => v != null && !Number.isSafeInteger(Number(v)))) {
      throw Error('Некорректная дата в профиле');
    }
    const before = supporterPublicInfo(u, now);
    const end = (before.plusUntil || now) + WEEK;
    if (!Number.isSafeInteger(end)) throw Error('Некорректный срок');
    const next = { ...u, plusUntil: end };
    if (before.patronActive) {
      if (!(before.patronTotalRub > 0) || before.tgTag !== 'Хранитель') throw Error('Нужно проверить основание действующего статуса');
      counts.paid++;
      if (!before.tgLinked) counts.paidNoTg++;
    } else {
      // Бывший Хранитель может сохранить paidKeeper, сумму и стаж. Не возвращаем тег.
      next.lastGrantIsTrial = true;
      if (!before.plusActive) next.plusSince = now;
      if (before.plusActive) counts.trials++;
      else counts.gifts++;
    }
    const after = supporterPublicInfo(next, now);
    if (after.plusUntil !== end || !after.plusActive || after.patronActive !== before.patronActive
        || after.tgTag !== before.tgTag || (!before.patronActive && after.tgTag) || after.plusTrialUsed !== before.plusTrialUsed
        || after.patronTotalRub !== before.patronTotalRub || supporterPublicInfo(next, end).plusActive) {
      throw Error('Нарушена проверка срока или прав');
    }
    return next;
  });
  return { data: { ...db, users, [MARK]: now }, counts };
}

function checkOffline() {
  const state = execFileSync('systemctl', ['show', 'anipulse-gateway.service',
    '-p', 'LoadState', '-p', 'ActiveState', '-p', 'MainPID'], { encoding: 'utf8' }).split('\n');
  if (!['LoadState=loaded', 'ActiveState=inactive', 'MainPID=0'].every(s => state.includes(s))) {
    throw Error('Для записи необходим остановленный шлюз');
  }
}

function run(dir, now, apply, offline = checkOffline, codeDir = dir) {
  const fromGateway = createRequire(path.join(codeDir, 'gateway.js'));
  const { supporterPublicInfo } = fromGateway('./donate.js');
  const file = path.join(dir, 'users.json');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || fs.existsSync(path.join(dir, 'bot-reconciliation-required.flag'))) {
    throw Error('Проверьте хранилище и сверку ботов');
  }
  const revisionFile = path.join(dir, 'snapshot-revision.json');
  if (fs.existsSync(revisionFile)) {
    const revision = JSON.parse(fs.readFileSync(revisionFile, 'utf8'));
    if (revision.pending !== false || !revision.revision) throw Error('Платежи требуют сверки');
  }
  fromGateway('./backup.js').assertRestoreComplete(dir);
  if (apply) {
    if (now < START || now >= START + 86400000) throw Error('Запись разрешена только 31 декабря 2026 по Москве');
    offline();
    if (process.getuid && process.getuid() !== stat.uid) throw Error('Запустите от владельца базы');
  }
  const raw = fs.readFileSync(file, 'utf8');
  const { data, counts } = prepare(JSON.parse(raw), now, supporterPublicInfo);
  if (apply) {
    const tmp = file + '.ny2027.tmp';
    const output = JSON.stringify(data);
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, output);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      if (fs.readFileSync(tmp, 'utf8') !== output) throw Error('Не удалось проверить запись');
      offline();
      if (fs.readFileSync(file, 'utf8') !== raw) throw Error('Данные изменились во время расчёта');
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  return counts;
}

module.exports = { prepare, run };
if (require.main === module || (!require.main && process.argv[1] === '-')) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || !['--preview', '--apply'].includes(args[0] || '--preview')) throw Error();
    const apply = args[0] === '--apply';
    const now = Math.max(apply ? 0 : START, Date.now());
    const counts = run(process.cwd(), now, apply);
    console.log(JSON.stringify({ apply, at: new Date(now), ...counts }));
  } catch {
    // Ошибки разбора JSON могут содержать фрагменты базы.
    console.error('Операция прервана. Проверьте дату, состояние базы, шлюза и наличие отметки акции.');
    process.exitCode = 1;
  }
}
