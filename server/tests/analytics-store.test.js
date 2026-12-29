'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const analytics = require('../analytics-store');

test('analytics counts downloads, first opens, active users, online and session time', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const start = Date.UTC(2026, 7, 4, 10, 0, 0);
  analytics.recordDownload(file, start);
  analytics.recordHeartbeat(file, { installId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', platform: 'android', version: '1.0', event: 'start' }, 7, start);
  analytics.recordHeartbeat(file, { installId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', platform: 'android', version: '1.0', event: 'heartbeat' }, 7, start + 60000);
  analytics.recordHeartbeat(file, { installId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', platform: 'web', version: 'web', event: 'start' }, null, start + 120000);
  const value = analytics.summary(file, start + 120000);
  assert.equal(value.totalDownloads, 1);
  assert.equal(value.totalInstalls, 2);
  assert.equal(value.today.firstOpens, 2);
  assert.equal(value.today.active, 2);
  assert.equal(value.today.android, 1);
  assert.equal(value.today.web, 1);
  assert.equal(value.online, 2);
  assert.equal(value.onlineAndroid, 1);
  assert.equal(value.onlineWeb, 1);
  assert.equal(value.today.sessionMinutes, 1);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('weekly report marker can only be claimed once', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const now = Date.UTC(2026, 7, 4);
  assert.equal(analytics.claimWeeklyReport(file, now), true);
  assert.equal(analytics.claimWeeklyReport(file, now), false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('stale installs older than 180 days are pruned while totalInstalls is preserved', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const day0 = Date.UTC(2026, 0, 1, 10, 0, 0);
  const day200 = day0 + 200 * 86400000;
  analytics.recordHeartbeat(file, { installId: '11111111-1111-1111-1111-111111111111', platform: 'android', version: '0.7.0', event: 'start' }, null, day0);
  analytics.recordHeartbeat(file, { installId: '22222222-2222-2222-2222-222222222222', platform: 'android', version: '1.0.0', event: 'start' }, null, day200);
  const s = analytics.summary(file, day200);
  assert.equal(s.totalInstalls, 2);
  assert.equal(analytics.flush(file), true);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.keys(raw.installs).length, 1);
  assert.equal(raw.archivedInstalls, 1);
  assert.ok(raw.installs['22222222-2222-2222-2222-222222222222']);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('steady heartbeats and first opens are buffered and persisted cleanly on flush', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const t0 = Date.UTC(2026, 7, 4, 10, 0, 0);
  analytics.recordHeartbeat(file, { installId: '33333333-3333-3333-3333-333333333333', platform: 'web', version: 'web', event: 'start' }, null, t0);
  analytics.recordHeartbeat(file, { installId: '33333333-3333-3333-3333-333333333333', platform: 'web', version: 'web', event: 'heartbeat' }, null, t0 + 120000);
  const inMemory = analytics.summary(file, t0 + 120000);
  assert.equal(inMemory.today.sessionMinutes, 2);
  assert.equal(fs.existsSync(file), false);
  assert.equal(analytics.flush(file), true);
  const onDiskAfterFlush = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDiskAfterFlush.installs['33333333-3333-3333-3333-333333333333'].totalMs, 120000);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('installs map is capped and evicts oldest lastSeen while keeping totalInstalls accurate', () => {
  assert.equal(analytics.MAX_INSTALLS, 25_000);
  const now = Date.UTC(2026, 7, 4, 10, 0, 0);
  const store = {
    installs: {
      oldest: { firstSeen: now - 5000, lastSeen: now - 3000 },
      middle: { firstSeen: now - 4000, lastSeen: now - 2000 },
      newest: { firstSeen: now - 3000, lastSeen: now - 1000 },
    },
    archivedInstalls: 5,
    days: {},
  };
  analytics.prune(store, now, 2);
  assert.deepEqual(Object.keys(store.installs).sort(), ['middle', 'newest']);
  assert.equal(store.archivedInstalls, 6);
});

test('records first-touch source and deviceType in 30-day summary without overwriting channel with direct', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const t0 = Date.UTC(2026, 11, 14, 10, 0, 0);
  analytics.recordHeartbeat(file, {
    installId: '44444444-4444-4444-4444-444444444444',
    platform: 'android',
    version: '1.2.2',
    event: 'start',
    source: 'rustore',
    deviceType: 'tv',
  }, null, t0);
  analytics.recordHeartbeat(file, {
    installId: '44444444-4444-4444-4444-444444444444',
    platform: 'android',
    version: '1.2.2',
    event: 'heartbeat',
    source: 'direct',
    deviceType: 'tv',
  }, null, t0 + 60000);
  analytics.recordHeartbeat(file, {
    installId: '55555555-5555-5555-5555-555555555555',
    platform: 'web',
    version: 'web',
    event: 'start',
    source: 'yandex',
    deviceType: 'web_mobile',
  }, null, t0 + 60000);
  const s = analytics.summary(file, t0 + 60000);
  assert.deepEqual(s.sources, { rustore: 1, yandex: 1 });
  assert.deepEqual(s.deviceTypes, { tv: 1, web_mobile: 1 });
  fs.rmSync(directory, { recursive: true, force: true });
});

test('DATA-01: two sessions of 5 and 15 minutes yield 10 min per session and 20 min per install (stop & gap)', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const id = '66666666-6666-6666-6666-666666666666';
  const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);

  // Сессия 1: ровно 5 минут (start -> 5 heartbeat по 1 мин -> stop)
  analytics.recordHeartbeat(file, { installId: id, platform: 'web', version: 'web', event: 'start' }, null, t0);
  for (let m = 1; m <= 5; m++) {
    analytics.recordHeartbeat(file, { installId: id, platform: 'web', version: 'web', event: m === 5 ? 'stop' : 'heartbeat' }, null, t0 + m * 60000);
  }

  // Сессия 2 через час: ровно 15 минут без явного stop (закроется по таймауту разрыва > 5 мин)
  const t1 = t0 + 60 * 60000;
  analytics.recordHeartbeat(file, { installId: id, platform: 'web', version: 'web', event: 'start' }, null, t1);
  for (let m = 1; m <= 15; m++) {
    analytics.recordHeartbeat(file, { installId: id, platform: 'web', version: 'web', event: 'heartbeat' }, null, t1 + m * 60000);
  }

  // Срез через 10 минут после последнего heartbeat второй сессии (> SESSION_GAP_MS)
  const s = analytics.summary(file, t1 + 25 * 60000);
  assert.equal(s.today.active, 1);
  assert.equal(s.today.sessionMinutes, 20);
  assert.equal(s.today.minutesPerActiveInstall, 20);
  assert.equal(s.today.averageSessionMinutes, 20);
  assert.equal(s.today.completedSessions, 2);
  assert.equal(s.today.completedSessionMinutes, 20);
  assert.equal(s.today.avgCompletedSessionMinutes, 10);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('DATA-01: reconciles UTC vs Europe/Moscow days and restricts D1/D7 strictly to fully observed cohorts', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');

  // 20 дек 22:30 UTC = 21 дек 01:30 Europe/Moscow
  const lateUtc = Date.UTC(2026, 11, 20, 22, 30, 0);
  assert.equal(analytics.dayKey(lateUtc), '2026-12-20');
  assert.equal(analytics.dayKeyMsk(lateUtc), '2026-12-21');

  const idMature = '77777777-7777-7777-7777-777777777777';
  const idImmatureD7 = '88888888-8888-8888-8888-888888888888';
  const idToday = '99999999-9999-9999-9999-999999999999';

  // Когорта 20 дек UTC (21 дек MSK) — возвращается на D+1 и D+7 по обоим поясам
  analytics.recordHeartbeat(file, { installId: idMature, platform: 'android', version: '1.2.13', event: 'start' }, null, lateUtc);
  analytics.recordHeartbeat(file, { installId: idMature, platform: 'android', version: '1.2.13', event: 'start' }, null, lateUtc + 86400000);
  analytics.recordHeartbeat(file, { installId: idMature, platform: 'android', version: '1.2.13', event: 'start' }, null, lateUtc + 7 * 86400000);

  // Когорта 25 дек UTC (зрелая для D1, но недозревшая для D7 на дату 28 дек)
  const dec25 = Date.UTC(2026, 11, 25, 12, 0, 0);
  analytics.recordHeartbeat(file, { installId: idImmatureD7, platform: 'web', version: 'web', event: 'start' }, null, dec25);

  // Когорта 28 дек (сегодня, недозревшая и для D1, и для D7)
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  analytics.recordHeartbeat(file, { installId: idToday, platform: 'web', version: 'web', event: 'start' }, null, now);

  const s = analytics.summary(file, now);
  // UTC: lastCompleteDay = 2026-12-27 -> D1 max cohort 2026-12-26 (2 eligible: mature + dec25, 1 retained), D7 max cohort 2026-12-20 (1 eligible: mature, 1 retained)
  assert.equal(s.cohorts.utc.lastCompleteDay, '2026-12-27');
  assert.equal(s.cohorts.utc.d1.all.eligible, 2);
  assert.equal(s.cohorts.utc.d1.all.retained, 1);
  assert.equal(s.cohorts.utc.d1.all.ratePct, 50);
  assert.equal(s.cohorts.utc.d1.immatureExcluded, 1);
  assert.equal(s.cohorts.utc.d7.all.eligible, 1);
  assert.equal(s.cohorts.utc.d7.all.retained, 1);
  assert.equal(s.cohorts.utc.d7.all.ratePct, 100);
  assert.equal(s.cohorts.utc.d7.immatureExcluded, 2);

  // MSK: lateUtc попал в 2026-12-21 MSK -> для D7 max cohort = 2026-12-20, поэтому в MSK он недозревший для D7 (0 eligible), но зрелый для D1 (2 eligible, 1 retained)!
  assert.equal(s.cohorts.msk.timezone, 'Europe/Moscow');
  assert.equal(s.cohorts.msk.sourceDayMap, 'daysMsk');
  assert.equal(s.cohorts.msk.d1.all.eligible, 2);
  assert.equal(s.cohorts.msk.d1.all.retained, 1);
  assert.equal(s.cohorts.msk.d7.all.eligible, 0);
  assert.equal(s.cohorts.msk.d7.immatureExcluded, 3);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('DATA-01: duplicate stop without new start does not double-count sessions or minutes, and next start opens a new session', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');
  const installId = 'abababababababababab';
  const t = Date.UTC(2026, 11, 26, 10, 0, 0);

  // start@0 -> stop@2 -> stop@3: строго 1 сессия и 2 минуты
  analytics.recordHeartbeat(file, { installId, event: 'start', platform: 'web' }, null, t);
  analytics.recordHeartbeat(file, { installId, event: 'stop', platform: 'web' }, null, t + 2 * 60000);
  analytics.recordHeartbeat(file, { installId, event: 'stop', platform: 'web' }, null, t + 3 * 60000);

  const afterDup = analytics.summary(file, t + 200000);
  assert.equal(afterDup.today.completedSessions, 1);
  assert.equal(afterDup.today.completedSessionMinutes, 2);
  assert.equal(afterDup.today.sessionMinutes, 2);
  assert.equal(afterDup.todayMsk.completedSessions, 1);
  assert.equal(afterDup.todayMsk.completedSessionMinutes, 2);

  // Новая сессия после stop: start@4 -> stop@7 => итого 2 сессии и 5 минут
  analytics.recordHeartbeat(file, { installId, event: 'start', platform: 'web' }, null, t + 4 * 60000);
  analytics.recordHeartbeat(file, { installId, event: 'stop', platform: 'web' }, null, t + 7 * 60000);
  const afterSecond = analytics.summary(file, t + 8 * 60000);
  assert.equal(afterSecond.today.completedSessions, 2);
  assert.equal(afterSecond.today.completedSessionMinutes, 5);
  assert.equal(afterSecond.today.sessionMinutes, 5);
  assert.equal(afterSecond.todayMsk.completedSessions, 2);
  assert.equal(afterSecond.todayMsk.completedSessionMinutes, 5);

  fs.rmSync(directory, { recursive: true, force: true });
});

test('DATA-01: recordDownload updates both UTC and MSK calendars across midday, 21:00 UTC rollover, and month/year boundary', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-'));
  const file = path.join(directory, 'analytics.json');

  // Дневная загрузка попадает и в today, и в todayMsk
  const midday = Date.UTC(2026, 11, 26, 10, 0, 0);
  analytics.recordDownload(file, midday);
  const midSummary = analytics.summary(file, midday);
  assert.equal(midSummary.today.downloads, 1);
  assert.equal(midSummary.todayMsk.downloads, 1);

  // Граница 21:00 UTC и смена месяца/года: 2026-12-31T21:00:00Z == 2027-01-01 00:00 MSK
  const boundaryFile = path.join(directory, 'boundary.json');
  const rollover = Date.UTC(2026, 11, 31, 21, 0, 0);
  assert.equal(analytics.dayKey(rollover), '2026-12-31');
  assert.equal(analytics.dayKeyMsk(rollover), '2027-01-01');
  analytics.recordDownload(boundaryFile, rollover);

  // В 21:05 UTC: UTC всё ещё 2026-12-31 (1 загрузка), MSK уже 2027-01-01 (1 загрузка)
  const at2105 = analytics.summary(boundaryFile, Date.UTC(2026, 11, 31, 21, 5, 0));
  assert.equal(at2105.today.downloads, 1);
  assert.equal(at2105.todayMsk.downloads, 1);
  assert.equal(at2105.totalDownloads, 1);

  // В 20:59 UTC (до полуночи МСК): UTC 2026-12-31 видит загрузку дня, MSK 2026-12-31 — 0
  const at2059 = analytics.summary(boundaryFile, Date.UTC(2026, 11, 31, 20, 59, 0));
  assert.equal(at2059.today.downloads, 1);
  assert.equal(at2059.todayMsk.downloads, 0);

  // В 00:05 UTC 1 января: UTC 2027-01-01 — 0, MSK 2027-01-01 — 1
  const at0005 = analytics.summary(boundaryFile, Date.UTC(2027, 0, 1, 0, 5, 0));
  assert.equal(at0005.today.downloads, 0);
  assert.equal(at0005.todayMsk.downloads, 1);

  fs.rmSync(directory, { recursive: true, force: true });
});

test('DATA-01: MSK retentionCohorts excludes historical cohorts prior to daysMsk coverage instead of reporting 0% retention', () => {
  const t = Date.UTC(2026, 11, 26, 10, 0, 0);
  const oldInstall = 'abababababababababab';
  const legacy = {
    installs: {
      [oldInstall]: { firstSeen: t - 9 * 86400000, platform: 'web' },
    },
    days: {
      '2026-12-24': { active: { [oldInstall]: 'web' } },
    },
  };

  // До появления daysMsk используется fallback по UTC-календарю -> D7 1/1
  const before = analytics.retentionCohorts(legacy, { now: t, timezone: 'msk' });
  assert.equal(before.sourceDayMap, 'daysUtcFallback');
  assert.equal(before.d7.all.eligible, 1);
  assert.equal(before.d7.all.retained, 1);

  // После появления первой записи daysMsk за 2026-12-26 старая когорта (target 2026-12-24 < 2026-12-26)
  // НЕ должна становиться eligible=1, retained=0 (0%).
  legacy.daysMsk = { '2026-12-26': { active: { [oldInstall]: 'web' } } };
  const after = analytics.retentionCohorts(legacy, { now: t, timezone: 'msk' });
  assert.equal(after.sourceDayMap, 'daysMsk');
  assert.equal(after.coverageStart, '2026-12-26');
  assert.equal(after.d7.all.eligible === 0 || after.d7.all.retained === 1, true);
  assert.equal(after.d7.all.eligible, 0);
  assert.equal(after.d7.uncoveredExcluded, 1);
  assert.equal(after.d7.insufficientCoverage, true);

  // А новая когорта, чей D+1 попадает в покрытый период daysMsk, считается корректно
  const newInstall = 'cdcdcdcdcdcdcdcdcdcd';
  const later = Date.UTC(2026, 11, 28, 10, 0, 0);
  legacy.installs[newInstall] = { firstSeen: Date.UTC(2026, 11, 26, 12, 0, 0), platform: 'android' };
  legacy.daysMsk['2026-12-27'] = { active: { [newInstall]: 'android' } };
  const covered = analytics.retentionCohorts(legacy, { now: later, timezone: 'msk' });
  assert.equal(covered.d1.all.eligible, 1);
  assert.equal(covered.d1.all.retained, 1);
  assert.equal(covered.d1.all.ratePct, 100);
});

test('DATA-01: duplicate/stray stop across MSK & UTC midnights does not create false D1 retention, while genuine midnight-crossing and next-day sessions stay accurate', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-midnight-'));
  try {
    // 1a. Повторный stop после полуночи МСК: 23:57 -> 23:59 -> 00:01 MSK (20:57 -> 20:59 -> 21:01 UTC) => D1 retained === 0
    const mskFile = path.join(directory, 'msk-dup-stop.json');
    const idMsk = 'abababababababababab';
    const tMsk = Date.UTC(2026, 11, 23, 20, 57, 0);
    analytics.recordHeartbeat(mskFile, { installId: idMsk, event: 'start', platform: 'web' }, null, tMsk);
    analytics.recordHeartbeat(mskFile, { installId: idMsk, event: 'stop', platform: 'web' }, null, tMsk + 2 * 60000);
    const dupRes = analytics.recordHeartbeat(mskFile, { installId: idMsk, event: 'stop', platform: 'web' }, null, tMsk + 4 * 60000);
    assert.equal(dupRes.ok, true);
    assert.equal(dupRes.ignored, true);
    analytics.flush(mskFile);
    const mskStore = JSON.parse(fs.readFileSync(mskFile, 'utf8'));
    assert.equal(mskStore.installs[idMsk].lastSeen, tMsk + 2 * 60000);
    assert.equal(mskStore.daysMsk['2026-12-24'], undefined);
    const mskCohort = analytics.retentionCohorts(mskStore, { now: tMsk + 2 * 86400000, timezone: 'msk' }).d1.all;
    assert.equal(mskCohort.eligible, 1);
    assert.equal(mskCohort.retained, 0);

    // 1b. Повторный stop после полуночи UTC: 23:57 -> 23:59 -> 00:01 UTC => D1 retained === 0
    const utcFile = path.join(directory, 'utc-dup-stop.json');
    const idUtc = 'bcbcbbbbbbbbbbbbbbbb';
    const tUtc = Date.UTC(2026, 11, 23, 23, 57, 0);
    analytics.recordHeartbeat(utcFile, { installId: idUtc, event: 'start', platform: 'web' }, null, tUtc);
    analytics.recordHeartbeat(utcFile, { installId: idUtc, event: 'stop', platform: 'web' }, null, tUtc + 2 * 60000);
    analytics.recordHeartbeat(utcFile, { installId: idUtc, event: 'stop', platform: 'web' }, null, tUtc + 4 * 60000);
    analytics.flush(utcFile);
    const utcStore = JSON.parse(fs.readFileSync(utcFile, 'utf8'));
    assert.equal(utcStore.installs[idUtc].lastSeen, tUtc + 2 * 60000);
    assert.equal(utcStore.days['2026-12-24'], undefined);
    const utcCohort = analytics.retentionCohorts(utcStore, { now: tUtc + 2 * 86400000, timezone: 'utc' }).d1.all;
    assert.equal(utcCohort.eligible, 1);
    assert.equal(utcCohort.retained, 0);

    // 2. Первый в истории stop (без предшествующего start) не создаёт установку, сессию или возврат
    const strayFile = path.join(directory, 'stray-stop.json');
    const idStray = 'dededededededededede';
    const tStray = Date.UTC(2026, 11, 23, 21, 1, 0);
    const strayRes = analytics.recordHeartbeat(strayFile, { installId: idStray, event: 'stop', platform: 'web' }, null, tStray);
    assert.equal(strayRes.ok, true);
    assert.equal(strayRes.firstOpen, false);
    assert.equal(strayRes.ignored, true);
    const straySum = analytics.summary(strayFile, tStray + 60000);
    assert.equal(straySum.totalInstalls, 0);
    assert.equal(straySum.today.active, 0);
    assert.equal(straySum.today.firstOpens, 0);
    assert.equal(straySum.today.completedSessions, 0);
    assert.equal(straySum.todayMsk.active, 0);

    // 3. Настоящая сессия, пересёкшая полночь МСК (23:57 -> heartbeat 23:59 -> heartbeat 00:02 -> stop 00:05),
    // не теряет длительность (8 мин) и счётчик завершённых сессий (1).
    const crossFile = path.join(directory, 'cross-midnight.json');
    const idCross = 'efefefefefefefefefef';
    const tCross = Date.UTC(2026, 11, 23, 20, 57, 0); // 23:57 MSK
    analytics.recordHeartbeat(crossFile, { installId: idCross, event: 'start', platform: 'android' }, null, tCross);
    analytics.recordHeartbeat(crossFile, { installId: idCross, event: 'heartbeat', platform: 'android' }, null, tCross + 2 * 60000);
    analytics.recordHeartbeat(crossFile, { installId: idCross, event: 'heartbeat', platform: 'android' }, null, tCross + 5 * 60000);
    analytics.recordHeartbeat(crossFile, { installId: idCross, event: 'stop', platform: 'android' }, null, tCross + 8 * 60000); // 00:05 MSK
    analytics.flush(crossFile);
    const crossStore = JSON.parse(fs.readFileSync(crossFile, 'utf8'));
    assert.equal(crossStore.installs[idCross].totalMs, 8 * 60000);
    assert.equal(crossStore.daysMsk['2026-12-23'].completedSessions, 1);
    assert.equal(crossStore.daysMsk['2026-12-23'].completedSessionMs, 8 * 60000);
    const crossSummary = analytics.summary(crossFile, tCross + 9 * 60000);
    assert.equal(crossSummary.last7Days.completedSessions, 1);
    assert.equal(crossSummary.last7Days.completedSessionMinutes, 8);

    // 3b. Задержанный stop после таймаута (> SESSION_GAP_MS) через полночь: завершает прежнюю сессию (2 мин),
    // но не создаёт ложную активность/возврат на новые сутки.
    const lateStopFile = path.join(directory, 'late-stop-timeout.json');
    const idLate = 'abab0000000000000001';
    const tLate = Date.UTC(2026, 11, 23, 20, 57, 0); // 23:57 MSK
    analytics.recordHeartbeat(lateStopFile, { installId: idLate, event: 'start', platform: 'web' }, null, tLate);
    analytics.recordHeartbeat(lateStopFile, { installId: idLate, event: 'heartbeat', platform: 'web' }, null, tLate + 2 * 60000); // 23:59 MSK
    analytics.recordHeartbeat(lateStopFile, { installId: idLate, event: 'stop', platform: 'web' }, null, tLate + 9 * 60000); // 00:06 MSK (>5m gap)
    analytics.flush(lateStopFile);
    const lateStore = JSON.parse(fs.readFileSync(lateStopFile, 'utf8'));
    assert.equal(lateStore.daysMsk['2026-12-23'].completedSessions, 1);
    assert.equal(lateStore.daysMsk['2026-12-23'].completedSessionMs, 2 * 60000);
    assert.equal(lateStore.daysMsk['2026-12-24'], undefined);
    assert.equal(analytics.retentionCohorts(lateStore, { now: tLate + 2 * 86400000, timezone: 'msk' }).d1.all.retained, 0);

    // 4. Настоящая новая сессия на следующий день МСК (23:57 -> stop 23:59, затем start 00:05) даёт D1 retained === 1.
    const nextDayFile = path.join(directory, 'next-day-start.json');
    const idNext = 'f0f0f0f0f0f0f0f0f0f0';
    const tNext = Date.UTC(2026, 11, 23, 20, 57, 0); // 23:57 MSK
    analytics.recordHeartbeat(nextDayFile, { installId: idNext, event: 'start', platform: 'web' }, null, tNext);
    analytics.recordHeartbeat(nextDayFile, { installId: idNext, event: 'stop', platform: 'web' }, null, tNext + 2 * 60000);
    analytics.recordHeartbeat(nextDayFile, { installId: idNext, event: 'start', platform: 'web' }, null, tNext + 8 * 60000); // 00:05 MSK
    analytics.recordHeartbeat(nextDayFile, { installId: idNext, event: 'stop', platform: 'web' }, null, tNext + 11 * 60000); // 00:08 MSK
    analytics.flush(nextDayFile);
    const nextStore = JSON.parse(fs.readFileSync(nextDayFile, 'utf8'));
    const nextCohort = analytics.retentionCohorts(nextStore, { now: tNext + 2 * 86400000, timezone: 'msk' }).d1.all;
    assert.equal(nextCohort.eligible, 1);
    assert.equal(nextCohort.retained, 1);
    assert.equal(nextStore.daysMsk['2026-12-23'].completedSessions, 1);
    assert.equal(nextStore.daysMsk['2026-12-24'].completedSessions, 1);
    assert.equal(nextStore.daysMsk['2026-12-24'].completedSessionMs, 3 * 60000);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
