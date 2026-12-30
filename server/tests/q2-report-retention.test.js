'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  MAX_FILE_BYTES, buildBugReportRecord, filteredReportLog, maintainReports, recordBugReport,
} = require('../bug-report-store');

const DAY = 86400_000;
const NOW = Date.UTC(2028, 1, 29, 13);
const make = (nowMs, text = 'fixture-private') => buildBugReportRecord({
  nowMs, text, contact: 'fixture-contact', userId: 41007, device: 'fixture-model', appVersion: 'fixture-version',
});
const lines = values => values.map(value => JSON.stringify(value) + '\n').join('');
const read = file => fs.readFileSync(file, 'utf8');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-reports-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    file: path.join(dir, 'bug-reports.jsonl'),
    stats: path.join(dir, 'bug-reports-stats.json'),
  };
}

test('Для снимка применяются только сроки от приёма, даже когда текст содержит другую дату', () => {
  const recent = make(NOW - 30 * DAY + 1, '[CRASH] AniPulse v1.2.3\nВремя: 2020-03-04');
  const clear = make(NOW - 30 * DAY);
  const before = make(NOW - 90 * DAY + 1);
  const expire = make(NOW - 90 * DAY);
  const original = '\uFEFF' + lines([recent, clear, before, expire]).trim().replaceAll('\n', '\r\n');
  const filtered = filteredReportLog(original, NOW);
  assert.equal(filtered, lines([recent, ...[clear, before].map(item => ({ ...item, userId: null, contact: '' }))]));
  assert.equal(filteredReportLog(filtered, NOW), filtered);
  assert.equal(filteredReportLog(lines([expire]), NOW), '');
  assert.throws(() => filteredReportLog(original + '\n{', NOW), /Invalid report retention data/);
});

test('Сухая проверка не пишет на диск, статистика обезличена и учитывает каждое событие один раз', t => {
  const { dir, file, stats } = sandbox(t);
  const entries = [
    make(NOW - 30 * DAY + 1),
    make(NOW - 30 * DAY),
    { ...make(NOW - 45 * DAY), userId: null },
    { ...make(NOW - 65 * DAY), contact: '' },
    make(NOW - 90 * DAY, '[CRASH] AniPulse v2.1.3\nMediaCodec error'),
    make(Date.UTC(2027, 2, 1), '[CRASH] AniPulse v2.1.3\nfixture-private'),
    make(Date.UTC(2027, 2, 1) - 1),
  ];
  const raw = lines(entries);
  fs.writeFileSync(file, raw);
  const expected = maintainReports(file, { nowMs: NOW });
  assert.deepEqual(expected, {
    scanned: 7, removed: 3, rotated: 0, anonymized: 3, statsReports: 6, statsDays: 5, statsPurgedDays: 0,
  });
  assert.deepEqual(fs.readdirSync(dir), ['bug-reports.jsonl']);
  assert.equal(read(file), raw);
  assert.deepEqual(maintainReports(file, { nowMs: NOW, apply: true }), expected);
  assert.equal(read(file), filteredReportLog(raw, NOW));
  const summary = read(stats);
  assert.doesNotMatch(summary, /fixture|41007|crash:|user:|contact|fingerprint|userId|device|appVersion/);
  const { days } = JSON.parse(summary);
  assert.deepEqual(days['2027-03-01'], { unknown: 1 });
  assert.deepEqual(days[entries[4].ts.slice(0, 10)], { Media3: 1 });
  assert.equal(days['2027-02-28'], undefined);
  for (const entry of entries) assert.equal(summary.includes(entry.id), false);
  const again = maintainReports(file, { nowMs: NOW, apply: true });
  assert.equal(again.removed + again.anonymized + again.rotated, 0);
  assert.equal(again.statsReports, 6);
  assert.equal(read(stats), summary);
  const next = maintainReports(file, { nowMs: Date.UTC(2028, 2, 1), apply: true });
  assert.equal(next.statsPurgedDays, 1);
  assert.equal(next.statsReports, 5);
  assert.equal(read(stats).includes('2027-03-01'), false);
  if (process.platform !== 'win32') {
    for (const name of [file, stats]) assert.equal(fs.statSync(name).mode & 0o777, 0o600);
  }
});

test('Отказ без перезаписи повреждённых входных данных и без утечки строки в ошибку', t => {
  const { file, stats } = sandbox(t);
  const good = lines([make(NOW - 90 * DAY)]);
  const assertBlocked = () => {
    const original = fs.readFileSync(file);
    const snapshot = fs.existsSync(stats) ? read(stats) : null;
    for (const apply of [false, true]) {
      assert.throws(() => maintainReports(file, { nowMs: NOW, apply }), err => !/fixture/.test(err.message));
      assert.deepEqual(fs.readFileSync(file), original);
      assert.equal(fs.existsSync(stats) ? read(stats) : null, snapshot);
    }
  };
  for (const invalid of [
    'fixture-private', 'null', '[]', '{}', JSON.stringify(make(NOW + 1)),
    JSON.stringify({ ...make(NOW), ts: '2027-02-29T00:00:00Z' }),
    JSON.stringify({ ...make(NOW), kind: 'fixture-invalid-kind' }),
    JSON.stringify({ ...make(NOW), contact: {} }),
  ]) {
    fs.writeFileSync(file, good + invalid);
    assertBlocked();
  }
  fs.writeFileSync(file, Buffer.concat([Buffer.from(good), Buffer.from([0xff])]));
  assertBlocked();
  fs.writeFileSync(file, good);
  for (const invalid of ['{', '{}', JSON.stringify({
    days: { '2028-01-03': { 'fixture-invalid-category': 1 } }, archived: {}, scanned: 1, kept: 1,
  })]) {
    fs.writeFileSync(stats, invalid);
    assertBlocked();
  }
  assert.throws(() => maintainReports(file, { nowMs: NOW, apply: 'false' }));
});

test('Обычная ротация не применяет возрастную политику, текущая статистика всегда ограничена', t => {
  const { file, stats } = sandbox(t);
  const nowMs = Date.now() - 10_000;
  const rows = [500, 400, 91, 31, 0].map(age => make(nowMs - age * DAY));
  fs.writeFileSync(file, lines(rows.slice(0, -1)));
  recordBugReport(file, rows.at(-1), { maxEntries: 4 });
  assert.equal(read(file), lines(rows.slice(1)));
  const before = read(stats);
  assert.equal(before.includes(rows[1].ts.slice(0, 10)), false);
  const review = maintainReports(file, { nowMs });
  assert.equal(review.removed, 2);
  assert.equal(review.anonymized, 1);
  assert.equal(review.statsReports, 3);
  assert.equal(read(file), lines(rows.slice(1)));
  assert.equal(read(stats), before);
});

test('Повторная запись не загружает весь журнал, замена файла инвалидирует индекс', t => {
  const { file } = sandbox(t);
  const nowMs = Date.now() - 10_000;
  const first = make(nowMs);
  recordBugReport(file, first);
  const readFile = fs.readFileSync;
  try {
    fs.readFileSync = (name, ...args) => {
      assert.notEqual(name, file);
      return readFile(name, ...args);
    };
    for (let i = 0; i < 10; i++) recordBugReport(file, make(nowMs + i));
  } finally { fs.readFileSync = readFile; }
  const replacement = file + '.replace';
  fs.writeFileSync(replacement, lines([first]).trimEnd());
  fs.renameSync(replacement, file);
  const last = make(nowMs + 30);
  recordBugReport(file, last);
  assert.equal(read(file), lines([first, last]));
});

test('Лимит объёма действует даже при избытке пробелов и без завершающего перевода строки', t => {
  const { file } = sandbox(t);
  const first = make(Date.now() - 10_000);
  const second = make(Date.now() - 5000);
  fs.writeFileSync(file, ' '.repeat(MAX_FILE_BYTES) + JSON.stringify(first));
  recordBugReport(file, second);
  assert.equal(read(file), lines([first, second]));
});

test('Неупорядоченные записи в журнале не меняют статистику при повторной обработке', t => {
  const { file, stats } = sandbox(t);
  fs.writeFileSync(file, lines([make(NOW - 90 * DAY), make(NOW - DAY), make(NOW - 2 * DAY)]));
  maintainReports(file, { nowMs: NOW, apply: true });
  const snapshot = read(stats);
  maintainReports(file, { nowMs: NOW, apply: true });
  assert.equal(read(stats), snapshot);
});

test('При ротации по числу строк и новых сообщениях категории не теряются и не удваиваются', t => {
  const { file, stats } = sandbox(t);
  const nowMs = Date.now() - 10_000;
  const rows = Array.from({ length: 5 }, (_, i) => make(nowMs + i));
  fs.writeFileSync(file, lines(rows.slice(0, 2)).trimEnd());
  for (const row of rows.slice(2)) recordBugReport(file, row, { maxEntries: 2 });
  assert.equal(read(file), lines(rows.slice(-2)));
  for (const day of [1, 30, 90, 92]) {
    const result = maintainReports(file, { nowMs: nowMs + day * DAY, apply: true });
    assert.equal(result.statsReports, 5);
    assert.equal(Object.values(JSON.parse(read(stats)).days).reduce((sum, item) => sum + item.user, 0), 5);
  }
  assert.equal(read(file), '');
  fs.unlinkSync(file);
  assert.equal(maintainReports(file, { nowMs: nowMs + 400 * DAY, apply: true }).statsDays, 0);
  assert.equal(fs.existsSync(file), false);
});

for (const failTarget of ['bug-reports.jsonl', 'bug-reports-stats.json']) {
  test('Прерывание перед заменой ' + failTarget + ' допускает повтор без двойного учёта', t => {
    const { file, dir, stats } = sandbox(t);
    const nowMs = Date.now() - 1000;
    const kept = make(nowMs);
    const raw = lines([make(nowMs - 90 * DAY), kept]);
    fs.writeFileSync(file, raw);
    const rename = fs.renameSync;
    try {
      fs.renameSync = (src, dest) => {
        if (path.basename(dest) === failTarget) throw new Error('test interruption');
        return rename(src, dest);
      };
      assert.throws(() => maintainReports(file, { nowMs, apply: true }), /test interruption/);
    } finally { fs.renameSync = rename; }
    assert.equal(read(file), failTarget.endsWith('.jsonl') ? raw : lines([kept]));
    assert.equal(maintainReports(file, { nowMs }).statsReports, 2);
    assert.equal(fs.existsSync(stats + '.next'), true);
    recordBugReport(file, make(nowMs + 1));
    assert.equal(maintainReports(file, { nowMs: nowMs + 2, apply: true }).statsReports, 3);
    assert.equal(maintainReports(file, { nowMs: nowMs + 2, apply: true }).statsReports, 3);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['bug-reports-stats.json', 'bug-reports.jsonl']);
  });
}
