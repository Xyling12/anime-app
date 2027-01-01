'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');
const telemetry = require('../playback-telemetry');

const root = path.resolve(__dirname, '..', '..');
const BASE_TS = Date.UTC(2026, 11, 28, 12, 0, 0);

function makeEvent(overrides = {}) {
  return {
    attemptId: 'at_111122223333444455556666',
    animeId: 52991,
    episode: 1,
    source: 'anilibria',
    quality: '1080',
    playerType: 'hls',
    deviceType: 'web_desktop',
    action: 'attempt_start',
    stallCount: 0,
    recoveredCount: 0,
    ts: BASE_TS,
    ...overrides,
  };
}

test('sanitizeEvent соблюдает белый список, вырезает URL/PII и отклоняет инъекции в разрешённых полях', () => {
  const clean = telemetry.sanitizeEvent(
    makeEvent({
      quality: '720p',
      action: 'first_frame',
      ttffMs: 1234.4,
      outcome: 'playing',
      streamUrl: 'https://cache.libria.fun/1080/master.m3u8?token=abc',
      url: 'https://cdn.example/video.mp4?sig=1',
      email: 'secret@example.ru',
      username: 'user_login',
      userId: 99,
      token: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjF9.sig', // gitleaks:allow
      cookie: 'anipulse_session=secret',
      dub: 'AniLibria',
    }),
    BASE_TS,
  );
  assert.ok(clean);
  assert.equal(clean.quality, '720');
  assert.equal(clean.ttffMs, 1234);
  assert.equal('streamUrl' in clean, false);
  assert.equal('url' in clean, false);
  assert.equal('email' in clean, false);
  assert.equal('username' in clean, false);
  assert.equal('userId' in clean, false);
  assert.equal('token' in clean, false);
  assert.equal('cookie' in clean, false);
  assert.equal('dub' in clean, false);

  assert.equal(telemetry.sanitizeEvent(makeEvent({ attemptId: 'https://cdn.example/a.m3u8' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ attemptId: 'viewer@example.com' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ attemptId: '__proto__' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ source: 'https://kodik.info/a.m3u8' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ quality: '1080.m3u8?s=1' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ deviceType: 'alice@mail.ru' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ action: 'evil_action' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ outcome: 'hacked' }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ animeId: 0 }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ episode: -1 }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ stallSeq: 1 }), BASE_TS)?.stallSeq, 1);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ stallSeq: 0 }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ stallSeq: -2 }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ stallSeq: 1.5 }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ stallSeq: 1001 }), BASE_TS), null);
  assert.equal(telemetry.sanitizeEvent(makeEvent({ stallSeq: '1.m3u8' }), BASE_TS), null);
});

test('агрегация знаменателя, исходов, TTFF p50/p95, зависаний на 1 000 стартов, восстановления и разрезов', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-'));
  const file = path.join(dir, 'playback-telemetry.json');
  try {
    // 1. Чистый старт (quality unknown -> 1080 при first_frame) -> completed (TTFF = 500ms)
    telemetry.record(file, makeEvent({ attemptId: 'at_aaaaaaaaaaaaaaaaaaaaaaaa', quality: 'unknown', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(file, makeEvent({ attemptId: 'at_aaaaaaaaaaaaaaaaaaaaaaaa', quality: '1080', action: 'first_frame', ttffMs: 500, outcome: 'playing', ts: BASE_TS + 500 }), BASE_TS + 500);
    // Дубликат first_frame не удваивает счётчик.
    telemetry.record(file, makeEvent({ attemptId: 'at_aaaaaaaaaaaaaaaaaaaaaaaa', quality: '1080', action: 'first_frame', ttffMs: 9999, outcome: 'playing', ts: BASE_TS + 600 }), BASE_TS + 600);
    telemetry.record(file, makeEvent({ attemptId: 'at_aaaaaaaaaaaaaaaaaaaaaaaa', quality: '1080', action: 'completed', outcome: 'completed', ts: BASE_TS + 60_000 }), BASE_TS + 60_000);
    // Поздний exit после completed не перетирает completed.
    telemetry.record(file, makeEvent({ attemptId: 'at_aaaaaaaaaaaaaaaaaaaaaaaa', quality: '1080', action: 'exit', outcome: 'playing', ts: BASE_TS + 61_000 }), BASE_TS + 61_000);

    // 2. Старт -> stall_12s -> retry -> quality_downgrade -> recovered (+5s/30s) -> exit(playing) (TTFF = 1000ms)
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '1080', deviceType: 'web_mobile', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '1080', deviceType: 'web_mobile', action: 'first_frame', ttffMs: 1000, outcome: 'playing', ts: BASE_TS + 1000 }), BASE_TS + 1000);
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '1080', deviceType: 'web_mobile', action: 'stall_12s', ttffMs: 1000, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 20_000 }), BASE_TS + 20_000);
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '1080', deviceType: 'web_mobile', action: 'retry', ttffMs: 1000, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 20_100 }), BASE_TS + 20_100);
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'quality_downgrade', ttffMs: 1000, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 21_000 }), BASE_TS + 21_000);
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'recovered', ttffMs: 1000, stallCount: 1, recoveredCount: 1, outcome: 'playing', ts: BASE_TS + 30_000 }), BASE_TS + 30_000);
    telemetry.record(file, makeEvent({ attemptId: 'at_bbbbbbbbbbbbbbbbbbbbbbbb', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'exit', ttffMs: 1000, stallCount: 1, recoveredCount: 1, outcome: 'playing', ts: BASE_TS + 45_000 }), BASE_TS + 45_000);

    // 3. Старт -> stall_12s -> 30с без восстановления -> exit(unrecovered_stall) (TTFF = 1500ms)
    telemetry.record(file, makeEvent({ attemptId: 'at_cccccccccccccccccccccccc', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(file, makeEvent({ attemptId: 'at_cccccccccccccccccccccccc', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'first_frame', ttffMs: 1500, outcome: 'playing', ts: BASE_TS + 1500 }), BASE_TS + 1500);
    telemetry.record(file, makeEvent({ attemptId: 'at_cccccccccccccccccccccccc', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'stall_12s', ttffMs: 1500, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 25_000 }), BASE_TS + 25_000);
    telemetry.record(file, makeEvent({ attemptId: 'at_cccccccccccccccccccccccc', source: 'kodik', quality: '720', deviceType: 'web_mobile', action: 'exit', ttffMs: 1500, stallCount: 1, recoveredCount: 0, outcome: 'unrecovered_stall', ts: BASE_TS + 60_000 }), BASE_TS + 60_000);

    // 4. Старт -> stall_12s -> ранний выход -> exit(exited_after_stall) (TTFF = 3000ms)
    telemetry.record(file, makeEvent({ attemptId: 'at_dddddddddddddddddddddddd', source: 'kodik', quality: '480', deviceType: 'web_desktop', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(file, makeEvent({ attemptId: 'at_dddddddddddddddddddddddd', source: 'kodik', quality: '480', deviceType: 'web_desktop', action: 'first_frame', ttffMs: 3000, outcome: 'playing', ts: BASE_TS + 3000 }), BASE_TS + 3000);
    telemetry.record(file, makeEvent({ attemptId: 'at_dddddddddddddddddddddddd', source: 'kodik', quality: '480', deviceType: 'web_desktop', action: 'stall_12s', ttffMs: 3000, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 18_000 }), BASE_TS + 18_000);
    telemetry.record(file, makeEvent({ attemptId: 'at_dddddddddddddddddddddddd', source: 'kodik', quality: '480', deviceType: 'web_desktop', action: 'exit', ttffMs: 3000, stallCount: 1, recoveredCount: 0, outcome: 'exited_after_stall', ts: BASE_TS + 22_000 }), BASE_TS + 22_000);

    // 5. Выход до первого кадра + предстартовое зависание
    telemetry.record(file, makeEvent({ attemptId: 'at_eeeeeeeeeeeeeeeeeeeeeeee', source: 'anilibria', quality: '1080', deviceType: 'web_desktop', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(file, makeEvent({ attemptId: 'at_eeeeeeeeeeeeeeeeeeeeeeee', source: 'anilibria', quality: '1080', deviceType: 'web_desktop', action: 'stall_12s', stallCount: 1, recoveredCount: 0, ts: BASE_TS + 12_000 }), BASE_TS + 12_000);
    telemetry.record(file, makeEvent({ attemptId: 'at_eeeeeeeeeeeeeeeeeeeeeeee', source: 'anilibria', quality: '1080', deviceType: 'web_desktop', action: 'exit', stallCount: 1, recoveredCount: 0, outcome: 'exited_before_first_frame', ts: BASE_TS + 15_000 }), BASE_TS + 15_000);

    // 6. Ошибка загрузки (error)
    telemetry.record(file, makeEvent({ attemptId: 'at_ffffffffffffffffffffffff', source: 'kodik', quality: 'unknown', deviceType: 'web_mobile', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(file, makeEvent({ attemptId: 'at_ffffffffffffffffffffffff', source: 'kodik', quality: 'unknown', deviceType: 'web_mobile', action: 'exit', outcome: 'error', ts: BASE_TS + 300 }), BASE_TS + 300);

    const s = telemetry.summary(file, BASE_TS + 70_000);
    const today = s.today;

    assert.equal(today.attempts, 6);
    assert.equal(today.firstFrames, 4);
    assert.equal(today.startRate, Number((4 / 6).toFixed(4)));
    // TTFF выборки: [500, 1000, 1500, 3000] -> p50 = 1000, p95 = 3000.
    assert.equal(today.ttffSamples, 4);
    assert.equal(today.ttffP50Ms, 1000);
    assert.equal(today.ttffP95Ms, 3000);

    assert.equal(today.stalls, 4);
    assert.equal(today.preFirstFrameStalls, 1);
    assert.equal(today.midPlaybackStalls, 3);
    assert.equal(today.stalledAttempts, 4);
    assert.equal(today.recovered, 1);
    assert.equal(today.unrecoveredStalls, 3);
    assert.equal(today.recoveryRate, 0.25);
    assert.equal(today.stallRatePer1kStarts, 1000);
    assert.equal(today.unrecoveredStallRatePer1kStarts, 750);
    assert.equal(today.retries, 1);
    assert.equal(today.qualityDowngrades, 1);

    assert.deepEqual(today.outcomes, {
      playing: 1,
      completed: 1,
      exited_before_first_frame: 1,
      exited_after_stall: 1,
      unrecovered_stall: 1,
      error: 1,
      in_progress: 0,
    });
    const outcomeSum = Object.values(today.outcomes).reduce((acc, n) => acc + n, 0);
    assert.equal(outcomeSum, today.attempts);

    // Разрезы bySource / byQuality / byDevice
    assert.equal(today.bySource.anilibria.attempts, 2);
    assert.equal(today.bySource.anilibria.firstFrames, 1);
    assert.equal(today.bySource.kodik.attempts, 4);
    assert.equal(today.bySource.kodik.firstFrames, 3);
    assert.equal(today.byQuality['1080'].attempts, 3); // включая миграцию unknown -> 1080 для 1-й попытки
    assert.equal(today.byQuality.unknown.attempts, 1);
    assert.equal(today.byDevice.web_desktop.attempts, 3);
    assert.equal(today.byDevice.web_mobile.attempts, 3);

    // Атомарная запись на диск и отсутствие URL/PII в файле.
    assert.equal(telemetry.flush(file), true);
    const rawDisk = fs.readFileSync(file, 'utf8');
    assert.equal(rawDisk.includes('m3u8'), false);
    assert.equal(rawDisk.includes('http'), false);
    assert.equal(rawDisk.includes('@'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prune ограничивает число активных попыток и удаляет старые дни', () => {
  const store = {
    version: 1,
    days: {
      '2025-01-01': { attempts: 10 },
      [telemetry.dayKey(BASE_TS)]: { attempts: 1 },
    },
    attempts: {
      at_old_1111111111111111: { lastSeen: BASE_TS - 10_000 },
      at_mid_2222222222222222: { lastSeen: BASE_TS - 5_000 },
      at_new_3333333333333333: { lastSeen: BASE_TS - 1_000 },
    },
  };
  telemetry.prune(store, BASE_TS, 2);
  assert.equal('2025-01-01' in store.days, false);
  assert.equal(telemetry.dayKey(BASE_TS) in store.days, true);
  assert.deepEqual(Object.keys(store.attempts).sort(), ['at_mid_2222222222222222', 'at_new_3333333333333333']);
});

function assertBreakdownsMatchTotal(period) {
  for (const name of ['bySource', 'byQuality', 'byDevice', 'byPlayerType']) {
    const entries = Object.values(period[name]);
    const sum = (field) => entries.reduce((acc, item) => acc + item[field], 0);
    assert.equal(sum('attempts'), period.attempts, `${name}.attempts != total.attempts`);
    assert.equal(sum('firstFrames'), period.firstFrames, `${name}.firstFrames != total.firstFrames`);
    assert.equal(sum('stalls'), period.stalls, `${name}.stalls != total.stalls`);
    assert.equal(sum('recovered'), period.recovered, `${name}.recovered != total.recovered`);
    assert.equal(sum('unrecoveredStalls'), period.unrecoveredStalls, `${name}.unrecoveredStalls != total.unrecoveredStalls`);
    assert.equal(sum('retries'), period.retries, `${name}.retries != total.retries`);
    assert.equal(sum('qualityDowngrades'), period.qualityDowngrades, `${name}.qualityDowngrades != total.qualityDowngrades`);
    for (const outcomeKey of [...telemetry.ALLOWED_OUTCOMES, 'in_progress']) {
      const outcomeSum = entries.reduce((acc, item) => acc + (item.outcomes[outcomeKey] || 0), 0);
      assert.equal(outcomeSum, period.outcomes[outcomeKey], `${name}.outcomes.${outcomeKey} != total`);
    }
  }
}

test('дедупликация и перестановка stall_12s/recovered/exit (с stallSeq и без него) сходятся глобально и во всех разрезах', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-dedup-'));
  try {
    const runSequence = (name, seqEvents) => {
      const file = path.join(dir, `${name}.json`);
      for (const e of seqEvents) {
        telemetry.record(file, e, BASE_TS + 60_000);
      }
      const period = telemetry.summary(file, BASE_TS + 60_000).last7Days;
      assertBreakdownsMatchTotal(period);
      return period;
    };

    for (const withSeq of [false, true]) {
      const suffix = withSeq ? 'seq' : 'legacy';
      const aid = `at_dedup_${suffix}_11111111`;
      const base = {
        attemptId: aid,
        animeId: 100,
        episode: 1,
        source: 'kodik',
        quality: '720',
        playerType: 'hls',
        deviceType: 'web_desktop',
      };
      const start = makeEvent({ ...base, action: 'attempt_start', ts: BASE_TS });
      const first = makeEvent({ ...base, action: 'first_frame', ttffMs: 200, outcome: 'playing', ts: BASE_TS + 200 });
      const stall = makeEvent({
        ...base,
        action: 'stall_12s',
        ttffMs: 200,
        ...(withSeq ? { stallSeq: 1 } : {}),
        stallCount: 1,
        recoveredCount: 0,
        outcome: 'playing',
        ts: BASE_TS + 13_000,
      });
      const recovery = makeEvent({
        ...base,
        action: 'recovered',
        ttffMs: 200,
        ...(withSeq ? { stallSeq: 1 } : {}),
        stallCount: 1,
        recoveredCount: 1,
        outcome: 'playing',
        ts: BASE_TS + 19_000,
      });

      for (const [label, tail] of [
        ['regular', [stall, recovery]],
        ['duplicate_stall', [stall, stall, recovery]],
        ['duplicate_recovery', [stall, recovery, recovery]],
        ['reordered', [recovery, stall]],
        ['reordered_and_duplicated', [recovery, stall, stall, recovery]],
      ]) {
        const res = runSequence(`${suffix}_${label}`, [start, first, ...tail]);
        assert.equal(res.stalls, 1, `${suffix}/${label} stalls`);
        assert.equal(res.recovered, 1, `${suffix}/${label} recovered`);
        assert.equal(res.unrecoveredStalls, 0, `${suffix}/${label} unrecoveredStalls`);
        assert.equal(res.stalledAttempts, 1, `${suffix}/${label} stalledAttempts`);
        assert.equal(res.midPlaybackStalls, 1, `${suffix}/${label} midPlaybackStalls`);
        assert.equal(res.preFirstFrameStalls, 0, `${suffix}/${label} preFirstFrameStalls`);
        assert.equal(res.byPlayerType.hls.stalls, 1);
        assert.equal(res.byPlayerType.hls.unrecoveredStalls, 0);
        assert.equal(res.bySource.kodik.stalls, 1);
        assert.equal(res.bySource.kodik.unrecoveredStalls, 0);
        assert.equal(res.byQuality['720'].stalls, 1);
        assert.equal(res.byQuality['720'].unrecoveredStalls, 0);
        assert.equal(res.byDevice.web_desktop.stalls, 1);
        assert.equal(res.byDevice.web_desktop.unrecoveredStalls, 0);
      }
    }

    // Многократные зависания (#1 восстановлено, #2 не восстановлено, #3 восстановлено) в перемешанном порядке с дублями.
    const multiBase = {
      attemptId: 'at_multistall_0123456789',
      source: 'anilibria',
      quality: '1080',
      playerType: 'native',
      deviceType: 'web_mobile',
    };
    const mStart = makeEvent({ ...multiBase, action: 'attempt_start', ts: BASE_TS });
    const mFirst = makeEvent({ ...multiBase, action: 'first_frame', ttffMs: 350, outcome: 'playing', ts: BASE_TS + 350 });
    const s1 = makeEvent({ ...multiBase, action: 'stall_12s', ttffMs: 350, stallSeq: 1, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 15_000 });
    const r1 = makeEvent({ ...multiBase, action: 'recovered', ttffMs: 350, stallSeq: 1, stallCount: 1, recoveredCount: 1, outcome: 'playing', ts: BASE_TS + 22_000 });
    const s2 = makeEvent({ ...multiBase, action: 'stall_12s', ttffMs: 350, stallSeq: 2, stallCount: 2, recoveredCount: 1, ts: BASE_TS + 45_000 });
    const s3 = makeEvent({ ...multiBase, action: 'stall_12s', ttffMs: 350, stallSeq: 3, stallCount: 3, recoveredCount: 1, ts: BASE_TS + 95_000 });
    const r3 = makeEvent({ ...multiBase, action: 'recovered', ttffMs: 350, stallSeq: 3, stallCount: 3, recoveredCount: 2, outcome: 'playing', ts: BASE_TS + 102_000 });

    const scrambled = runSequence('multi_scrambled', [mStart, mFirst, r3, s2, r3, s1, r1, s3, s1, r1]);
    assert.equal(scrambled.stalls, 3);
    assert.equal(scrambled.recovered, 2);
    assert.equal(scrambled.unrecoveredStalls, 1);
    assert.equal(scrambled.byPlayerType.native.stalls, 3);
    assert.equal(scrambled.byPlayerType.native.unrecoveredStalls, 1);

    // Запоздалый stall_12s и дубль exit после exited_after_stall не портят счётчики и исход.
    const abandonBase = {
      attemptId: 'at_late_exit_0123456789a',
      source: 'kodik',
      quality: '480',
      playerType: 'hls',
      deviceType: 'web_mobile',
    };
    const abandon = runSequence('late_exit_abandon', [
      makeEvent({ ...abandonBase, action: 'attempt_start', ts: BASE_TS }),
      makeEvent({ ...abandonBase, action: 'first_frame', ttffMs: 500, outcome: 'playing', ts: BASE_TS + 500 }),
      makeEvent({ ...abandonBase, action: 'exit', ttffMs: 500, stallCount: 1, recoveredCount: 0, outcome: 'exited_after_stall', ts: BASE_TS + 16_000 }),
      makeEvent({ ...abandonBase, action: 'stall_12s', ttffMs: 500, stallSeq: 1, stallCount: 1, recoveredCount: 0, outcome: 'playing', ts: BASE_TS + 13_000 }),
      makeEvent({ ...abandonBase, action: 'exit', ttffMs: 500, stallCount: 1, recoveredCount: 0, outcome: 'playing', ts: BASE_TS + 17_000 }),
    ]);
    assert.equal(abandon.stalls, 1);
    assert.equal(abandon.recovered, 0);
    assert.equal(abandon.unrecoveredStalls, 1);
    assert.equal(abandon.outcomes.exited_after_stall, 1);
    assert.equal(abandon.outcomes.playing, 0);

    // Запоздалые stall_12s и recovered после completed не удваивают и не меняют completed.
    const lateAfterComplete = runSequence('late_after_completed', [
      makeEvent({ ...abandonBase, attemptId: 'at_late_comp_0123456789a', action: 'attempt_start', ts: BASE_TS }),
      makeEvent({ ...abandonBase, attemptId: 'at_late_comp_0123456789a', action: 'first_frame', ttffMs: 400, outcome: 'playing', ts: BASE_TS + 400 }),
      makeEvent({ ...abandonBase, attemptId: 'at_late_comp_0123456789a', action: 'completed', ttffMs: 400, stallCount: 1, recoveredCount: 1, outcome: 'completed', ts: BASE_TS + 60_000 }),
      makeEvent({ ...abandonBase, attemptId: 'at_late_comp_0123456789a', action: 'stall_12s', ttffMs: 400, stallSeq: 1, stallCount: 1, recoveredCount: 0, outcome: 'playing', ts: BASE_TS + 13_000 }),
      makeEvent({ ...abandonBase, attemptId: 'at_late_comp_0123456789a', action: 'recovered', ttffMs: 400, stallSeq: 1, stallCount: 1, recoveredCount: 1, outcome: 'playing', ts: BASE_TS + 19_000 }),
    ]);
    assert.equal(lateAfterComplete.stalls, 1);
    assert.equal(lateAfterComplete.recovered, 1);
    assert.equal(lateAfterComplete.unrecoveredStalls, 0);
    assert.equal(lateAfterComplete.outcomes.completed, 1);

    // Совместимость со старым форматом попытки на диске (без seenStallSeqs/recoveredStallSeqs).
    const legacyDiskFile = path.join(dir, 'legacy-disk.json');
    const dk = telemetry.dayKey(BASE_TS);
    fs.writeFileSync(
      legacyDiskFile,
      JSON.stringify({
        version: 1,
        days: {
          [dk]: {
            attempts: 1,
            firstFrames: 1,
            stalls: 1,
            preFirstFrameStalls: 0,
            midPlaybackStalls: 1,
            stalledAttempts: 1,
            recovered: 0,
            retries: 0,
            qualityDowngrades: 0,
            ttff: [250],
            ttffSeen: 1,
            outcomes: { playing: 1, completed: 0, exited_before_first_frame: 0, exited_after_stall: 0, unrecovered_stall: 0, error: 0 },
            bySource: { kodik: { attempts: 1, firstFrames: 1, stalls: 1, recovered: 0, retries: 0, qualityDowngrades: 0, ttff: [250], ttffSeen: 1, outcomes: { playing: 1, completed: 0, exited_before_first_frame: 0, exited_after_stall: 0, unrecovered_stall: 0, error: 0 } } },
            byQuality: { '720': { attempts: 1, firstFrames: 1, stalls: 1, recovered: 0, retries: 0, qualityDowngrades: 0, ttff: [250], ttffSeen: 1, outcomes: { playing: 1, completed: 0, exited_before_first_frame: 0, exited_after_stall: 0, unrecovered_stall: 0, error: 0 } } },
            byDevice: { web_desktop: { attempts: 1, firstFrames: 1, stalls: 1, recovered: 0, retries: 0, qualityDowngrades: 0, ttff: [250], ttffSeen: 1, outcomes: { playing: 1, completed: 0, exited_before_first_frame: 0, exited_after_stall: 0, unrecovered_stall: 0, error: 0 } } },
            byPlayerType: { hls: { attempts: 1, firstFrames: 1, stalls: 1, recovered: 0, retries: 0, qualityDowngrades: 0, ttff: [250], ttffSeen: 1, outcomes: { playing: 1, completed: 0, exited_before_first_frame: 0, exited_after_stall: 0, unrecovered_stall: 0, error: 0 } } },
          },
        },
        attempts: {
          at_legacy_disk_0123456789: {
            day: dk,
            firstSeen: BASE_TS,
            lastSeen: BASE_TS + 13_000,
            source: 'kodik',
            quality: '720',
            currentQuality: '720',
            playerType: 'hls',
            deviceType: 'web_desktop',
            firstFrame: true,
            ttffMs: 250,
            stalls: 1,
            recovered: 0,
            retries: 0,
            qualityDowngrades: 0,
            outcome: 'playing',
            finalized: false,
          },
        },
      }),
    );
    telemetry.record(
      legacyDiskFile,
      makeEvent({
        attemptId: 'at_legacy_disk_0123456789',
        source: 'kodik',
        quality: '720',
        playerType: 'hls',
        deviceType: 'web_desktop',
        action: 'stall_12s',
        ttffMs: 250,
        stallSeq: 1,
        stallCount: 1,
        recoveredCount: 0,
        ts: BASE_TS + 13_100,
      }),
      BASE_TS + 14_000,
    );
    telemetry.record(
      legacyDiskFile,
      makeEvent({
        attemptId: 'at_legacy_disk_0123456789',
        source: 'kodik',
        quality: '720',
        playerType: 'hls',
        deviceType: 'web_desktop',
        action: 'recovered',
        ttffMs: 250,
        stallSeq: 1,
        stallCount: 1,
        recoveredCount: 1,
        outcome: 'playing',
        ts: BASE_TS + 19_000,
      }),
      BASE_TS + 20_000,
    );
    const legacyRes = telemetry.summary(legacyDiskFile, BASE_TS + 20_000).last7Days;
    assert.equal(legacyRes.stalls, 1);
    assert.equal(legacyRes.recovered, 1);
    assert.equal(legacyRes.unrecoveredStalls, 0);
    assertBreakdownsMatchTotal(legacyRes);
  } finally {
    telemetry.flushAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('запоздалый first_frame отделяет задержку старта от зависания в середине даже после exit и перезапуска', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-order-'));
  try {
    const start = makeEvent();
    const waiting = makeEvent({ action: 'stall_12s', stallCount: 1, stallSeq: 1, ts: BASE_TS + 12_000 });
    const frame = makeEvent({ action: 'first_frame', stallCount: 1, ttffMs: 14_000, ts: BASE_TS + 14_000 });
    const recovery = makeEvent({ action: 'recovered', stallCount: 1, recoveredCount: 1, stallSeq: 1, ttffMs: 14_000, ts: BASE_TS + 19_000 });
    const mid = makeEvent({ action: 'stall_12s', stallCount: 2, recoveredCount: 1, stallSeq: 2, ttffMs: 14_000, ts: BASE_TS + 40_000 });
    const exit = makeEvent({ action: 'exit', stallCount: 2, recoveredCount: 1, ttffMs: 14_000, outcome: 'exited_after_stall', ts: BASE_TS + 42_000 });
    for (const [label, early, late] of [
      ['normal', [start, waiting, frame], [recovery, mid, exit]],
      ['exit-first', [start, exit], [mid, recovery, waiting, frame, frame, exit]],
      ['recovery-first', [start, recovery], [frame, frame, waiting, mid, exit]],
      ['missing-stall', [start, mid], [exit, frame, recovery]],
    ]) {
      const file = path.join(dir, label + '.json');
      const restored = path.join(dir, label + '-restored.json');
      const now = BASE_TS + 60_000;
      for (const event of early) telemetry.record(file, event, now);
      telemetry.flush(file, now);
      fs.copyFileSync(file, restored);
      for (const event of late) telemetry.record(restored, event, now);
      const result = telemetry.summary(restored, now).today;
      assert.equal(result.preFirstFrameStalls, 1, label);
      assert.equal(result.midPlaybackStalls, 1, label);
      assert.equal(result.stalls, 2, label);
      assert.equal(result.recovered, 1, label);
      assert.equal(result.unrecoveredStalls, 1, label);
      assert.equal(result.outcomes.exited_after_stall, 1, label);
      assert.equal(result.ttffSamples, 1, label);
      assertBreakdownsMatchTotal(result);
    }
  } finally {
    telemetry.flushAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Между пачками имитируем рестарт загрузкой сохранённой копии по новому пути.
function playBatches(...batches) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-batches-'));
  const now = BASE_TS + 90_000;
  let file = path.join(dir, '0.json');
  try {
    for (const [i, batch] of batches.entries()) {
      if (i > 0) {
        telemetry.flush(file, now);
        const copy = path.join(dir, i + '.json');
        fs.copyFileSync(file, copy);
        file = copy;
      }
      for (const event of batch) assert.ok(telemetry.record(file, makeEvent(event), now));
    }
    const result = telemetry.summary(file, now).today;
    assertBreakdownsMatchTotal(result);
    return result;
  } finally {
    telemetry.flush(file, now);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('после retry унаследованная ошибка в stall_12s не становится конечным исходом', () => {
  const retry = { action: 'retry', outcome: 'error', ts: BASE_TS + 1_000 };
  const stall = { action: 'stall_12s', outcome: 'error', stallCount: 1, stallSeq: 1, ts: BASE_TS + 13_000 };
  const frame = { action: 'first_frame', outcome: 'playing', stallCount: 1, ttffMs: 14_000, ts: BASE_TS + 14_000 };
  const failure = { ...frame, action: 'exit', outcome: 'error', ts: BASE_TS + 15_000 };
  assert.equal(playBatches([{}, retry, stall]).outcomes.in_progress, 1);
  for (const events of [[retry, stall, frame], [frame, stall, retry], [stall, retry, frame, stall]]) {
    const res = playBatches([{}], events);
    assert.equal(res.firstFrames, 1);
    assert.equal(res.outcomes.error, 0);
    assert.equal(res.outcomes.playing, 1);
    assert.equal(playBatches(events, [failure]).outcomes.error, 1);
    assert.equal(playBatches([failure], events).outcomes.error, 1);
  }
});

test('запоздавший кадр и переданный TTFF исключают ошибочный выход до первого кадра', () => {
  const frame = { action: 'first_frame', ttffMs: 430, ts: BASE_TS + 430 };
  const exit = { action: 'exit', ts: BASE_TS + 500 };
  for (const events of [[frame, exit], [exit, frame, exit]]) {
    const res = playBatches([events[0]], events.slice(1));
    assert.equal(res.outcomes.exited_before_first_frame, 0);
    assert.equal(res.outcomes.playing, 1);
    assert.equal(res.ttffSamples, 1);
  }
  // Старый клиент мог явно прислать ранний выход без полей VID-02.
  const legacy = { ...exit, outcome: 'exited_before_first_frame' };
  for (const events of [[legacy, frame], [frame, legacy]]) {
    const result = playBatches(events);
    assert.equal(result.outcomes.exited_before_first_frame, 0);
    assert.equal(result.outcomes.playing, 1);
    assert.deepEqual(result.exitDetails, {});
  }
  const lost = playBatches([{ ...exit, ttffMs: 0 }]);
  assert.equal(lost.outcomes.exited_before_first_frame, 0);
  assert.equal(lost.ttffSamples, 0);
  assert.equal(lost.firstFrames, 0);
  assert.equal(playBatches([exit]).outcomes.exited_before_first_frame, 1);
});

test('дубли retry и quality_downgrade после рестарта не удваивают счётчики и сохраняют разные действия', () => {
  const retry = { action: 'retry', ts: BASE_TS + 900 };
  const down = { ...retry, action: 'quality_downgrade', quality: '720' };
  const next = { ...retry, quality: '720' };
  const other = { ...next, ts: BASE_TS + 901 };
  const result = playBatches([{}, retry, down, next], [next, down, other, retry, other]);
  assert.equal(result.retries, 3);
  assert.equal(result.qualityDowngrades, 1);
  const old = { ...retry, ts: undefined };
  assert.equal(playBatches([old, old]).retries, 2);
  assert.equal(playBatches([{ ...retry, reason: 'user' }, { ...retry, reason: 'auto' }]).retries, 2);
});

test('после снижения качества и exit раньше кадра исход относится к качеству первого кадра', () => {
  const start = { quality: 'unknown' };
  const frame = { action: 'first_frame', ttffMs: 300, ts: BASE_TS + 300 };
  const down = { action: 'quality_downgrade', quality: '720', ttffMs: 300, ts: BASE_TS + 4_000 };
  const exit = { ...down, action: 'exit', outcome: 'error', ts: BASE_TS + 5_000 };
  const ordered = playBatches([start, frame, down, exit]);
  assert.equal(ordered.byQuality['1080'].outcomes.error, 1);
  assert.deepEqual(playBatches([exit, down], [frame, start]), ordered);
});

test('VID-02 принимает только согласованные с исходом коды причин и интервалы', () => {
  const error = { action: 'exit', outcome: 'error' };
  const early = { action: 'exit', outcome: 'exited_before_first_frame' };
  const clean = fields => telemetry.sanitizeEvent(makeEvent(fields), BASE_TS);
  for (const exitReason of ['dubs_unavailable', 'episode_missing', 'rate_limited', 'stream_timeout',
    'stream_unavailable', 'source_unreachable', 'media_failed', 'player_failed', 'unknown']) {
    assert.equal(clean({ ...error, exitReason })?.exitReason, exitReason);
  }
  for (const exitReason of ['pagehide', 'player_unmount', 'dub_change', 'episode_change', 'autoplay_blocked', 'unknown']) {
    for (const waitBand of ['lt1', '1to3', '3to12', 'ge12']) {
      const event = clean({ ...early, exitReason, waitBand });
      assert.equal(event?.exitReason, exitReason);
      assert.equal(event.waitBand, waitBand);
    }
  }
  for (const invalid of [
    { ...error, exitReason: 'pagehide' }, { ...error, waitBand: 'ge12' },
    { ...early, exitReason: 'stream_timeout' }, { ...early, waitBand: 1 },
    { ...early, waitBand: '0to3' }, { ...early, waitBand: 'lt1', ttffMs: 0 },
    { ...error, exitReason: ['unknown'] }, { ...early, exitReason: '__proto__' },
    { ...early, exitReason: 'https://example.test/' }, { ...early, waitBand: 'person@example.test' },
    { action: 'exit', outcome: 'playing', exitReason: 'unknown' },
    { ...error, action: 'retry', exitReason: 'media_failed' },
    { ...early, action: 'attempt_start', waitBand: 'lt1' },
  ]) assert.equal(clean(invalid), null);
});

test('VID-02 учитывает только размеченные выходы и уточняет фазу после перезапуска', () => {
  const error = { action: 'exit', outcome: 'error', exitReason: 'media_failed', ts: BASE_TS + 1_000 };
  const early = { ...error, outcome: 'exited_before_first_frame', exitReason: 'pagehide', waitBand: '1to3' };
  const frame = { action: 'first_frame', ttffMs: 0, ts: BASE_TS + 500 };
  const done = { action: 'completed', ts: BASE_TS + 2_000 };
  assert.deepEqual(playBatches([error], [error]).exitDetails, { 'error:media_failed:before_frame': 1 });
  assert.deepEqual(playBatches([early], [early]).exitDetails, { 'early:pagehide:1to3': 1 });
  assert.deepEqual(playBatches([{ ...error, exitReason: undefined }], [error]).exitDetails, {});
  assert.deepEqual(playBatches([{ ...early, waitBand: undefined }]).exitDetails, {});
  assert.deepEqual(playBatches([{ ...early, exitReason: undefined }]).exitDetails, {});
  for (const batch of [[error, frame], [frame, error], [{ ...error, ttffMs: 0 }, error],
    [error, { ...frame, action: 'retry' }], [{ ...frame, action: 'retry' }, error]]) {
    const result = playBatches([batch[0]], [batch[1], error]);
    assert.deepEqual(result.exitDetails, { 'error:media_failed:after_frame': 1 });
    assert.equal(result.outcomes.error, 1);
    assert.equal(result.firstFrames, batch.includes(frame) ? 1 : 0);
  }
  for (const [first, second] of [[early, frame], [frame, early]]) {
    const result = playBatches([first], [second, early]);
    assert.deepEqual(result.exitDetails, {});
    assert.equal(result.outcomes.exited_before_first_frame, 0);
    assert.equal(result.outcomes.playing, 1);
  }
  for (const event of [error, early]) {
    for (const [first, second] of [[event, done], [done, event]]) {
      const result = playBatches([first], [second, second]);
      assert.deepEqual(result.exitDetails, {});
      assert.equal(result.outcomes.completed, 1);
    }
  }
});

test('VID-02 сводка суммирует только разрешённые счётчики за выбранный период без пересчёта старых дней', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-period-'));
  try {
    const file = path.join(dir, 'days.json');
    const date = age => telemetry.dayKey(BASE_TS - age * 86_400_000);
    const key = 'early:player_unmount:lt1';
    const days = {
      [date(0)]: { attempts: 1, exitDetails: { [key]: 1, 'error:any:after_frame': 999, 'early:dub_change:lt1': -1 } },
      [date(1)]: { attempts: 9, outcomes: { exited_before_first_frame: 9 } },
      [date(6)]: { attempts: 2, exitDetails: { [key]: 2 } },
      [date(7)]: { attempts: 3, exitDetails: { [key]: 3 } },
      [date(30)]: { attempts: 4, exitDetails: { [key]: 4 } },
    };
    fs.writeFileSync(file, JSON.stringify({ days }));
    const report = telemetry.summary(file, BASE_TS);
    assert.deepEqual(report.today.exitDetails, { [key]: 1 });
    assert.deepEqual(report.last7Days.exitDetails, { [key]: 3 });
    assert.deepEqual(report.last30Days.exitDetails, { [key]: 6 });
    assert.equal(report.last30Days.attempts, 15);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { days });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('уточнение playerType (hls -> native) до и включая first_frame переносит попытку без двойного учёта', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-ptype-'));
  try {
    // 1. Базовый сценарий: attempt_start(hls) -> first_frame(native).
    const f1 = path.join(dir, 'basic-native.json');
    telemetry.record(f1, makeEvent({ attemptId: 'at_native_basic_01234567', playerType: 'hls', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(f1, makeEvent({ attemptId: 'at_native_basic_01234567', playerType: 'native', action: 'first_frame', ttffMs: 200, outcome: 'playing', ts: BASE_TS + 200 }), BASE_TS + 1_000);
    const s1 = telemetry.summary(f1, BASE_TS + 1_000).last7Days;
    assert.equal(s1.attempts, 1);
    assert.equal(s1.firstFrames, 1);
    assert.equal(s1.byPlayerType.native?.attempts, 1);
    assert.equal(s1.byPlayerType.native?.firstFrames, 1);
    assert.equal(s1.byPlayerType.native?.ttffP50Ms, 200);
    assert.equal(s1.byPlayerType.hls, undefined);
    assertBreakdownsMatchTotal(s1);

    // 2. Предстартовое зависание и retry в hls -> уточнение native на first_frame -> recovered.
    const f2 = path.join(dir, 'pre-stall-native.json');
    const aid2 = 'at_native_prestall_01234';
    telemetry.record(f2, makeEvent({ attemptId: aid2, source: 'unknown', quality: 'unknown', playerType: 'hls', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(f2, makeEvent({ attemptId: aid2, source: 'unknown', quality: 'unknown', playerType: 'hls', action: 'stall_12s', stallSeq: 1, stallCount: 1, recoveredCount: 0, ts: BASE_TS + 12_000 }), BASE_TS + 12_000);
    telemetry.record(f2, makeEvent({ attemptId: aid2, source: 'kodik', quality: '720', playerType: 'hls', action: 'retry', stallCount: 1, recoveredCount: 0, ts: BASE_TS + 12_500 }), BASE_TS + 12_500);
    telemetry.record(f2, makeEvent({ attemptId: aid2, source: 'kodik', quality: '720', playerType: 'native', action: 'first_frame', ttffMs: 15_000, stallCount: 1, recoveredCount: 0, outcome: 'playing', ts: BASE_TS + 15_000 }), BASE_TS + 15_000);
    telemetry.record(f2, makeEvent({ attemptId: aid2, source: 'kodik', quality: '720', playerType: 'native', action: 'recovered', ttffMs: 15_000, stallSeq: 1, stallCount: 1, recoveredCount: 1, outcome: 'playing', ts: BASE_TS + 21_000 }), BASE_TS + 21_000);
    const s2 = telemetry.summary(f2, BASE_TS + 22_000).last7Days;
    assert.equal(s2.attempts, 1);
    assert.equal(s2.firstFrames, 1);
    assert.equal(s2.stalls, 1);
    assert.equal(s2.recovered, 1);
    assert.equal(s2.unrecoveredStalls, 0);
    assert.equal(s2.retries, 1);
    assert.equal(s2.byPlayerType.hls, undefined);
    assert.equal(s2.byPlayerType.native?.attempts, 1);
    assert.equal(s2.byPlayerType.native?.firstFrames, 1);
    assert.equal(s2.byPlayerType.native?.stalls, 1);
    assert.equal(s2.byPlayerType.native?.recovered, 1);
    assert.equal(s2.byPlayerType.native?.retries, 1);
    assert.equal(s2.bySource.unknown, undefined);
    assert.equal(s2.bySource.kodik?.stalls, 1);
    assert.equal(s2.byQuality.unknown, undefined);
    assert.equal(s2.byQuality['720']?.retries, 1);
    assertBreakdownsMatchTotal(s2);

    // 3. После first_frame тип плеера фиксируется, а запоздалый attempt_start(hls) не откатывает native.
    const f3 = path.join(dir, 'locked-and-reordered.json');
    // Попытка A: закрепила hls на first_frame — последующий stall_12s с native не меняет срез.
    telemetry.record(f3, makeEvent({ attemptId: 'at_lock_hls_012345678901', playerType: 'hls', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(f3, makeEvent({ attemptId: 'at_lock_hls_012345678901', playerType: 'hls', action: 'first_frame', ttffMs: 300, outcome: 'playing', ts: BASE_TS + 300 }), BASE_TS + 300);
    telemetry.record(f3, makeEvent({ attemptId: 'at_lock_hls_012345678901', playerType: 'native', action: 'stall_12s', ttffMs: 300, stallSeq: 1, stallCount: 1, ts: BASE_TS + 15_000 }), BASE_TS + 15_000);
    // Попытка B: first_frame(native) пришёл раньше запоздалого attempt_start(hls).
    telemetry.record(f3, makeEvent({ attemptId: 'at_reorder_nat_012345678', playerType: 'native', action: 'first_frame', ttffMs: 220, outcome: 'playing', ts: BASE_TS + 220 }), BASE_TS + 220);
    telemetry.record(f3, makeEvent({ attemptId: 'at_reorder_nat_012345678', playerType: 'hls', action: 'attempt_start', ts: BASE_TS }), BASE_TS + 400);
    // Попытка C: уточнение до выхода без первого кадра.
    telemetry.record(f3, makeEvent({ attemptId: 'at_exit_native_012345678', playerType: 'hls', action: 'attempt_start', ts: BASE_TS }), BASE_TS);
    telemetry.record(f3, makeEvent({ attemptId: 'at_exit_native_012345678', playerType: 'native', action: 'exit', outcome: 'exited_before_first_frame', ts: BASE_TS + 800 }), BASE_TS + 800);

    const s3 = telemetry.summary(f3, BASE_TS + 20_000).last7Days;
    assert.equal(s3.attempts, 3);
    assert.equal(s3.firstFrames, 2);
    assert.equal(s3.byPlayerType.hls?.attempts, 1);
    assert.equal(s3.byPlayerType.hls?.firstFrames, 1);
    assert.equal(s3.byPlayerType.hls?.stalls, 1);
    assert.equal(s3.byPlayerType.native?.attempts, 2);
    assert.equal(s3.byPlayerType.native?.firstFrames, 1);
    assert.equal(s3.byPlayerType.native?.outcomes.exited_before_first_frame, 1);
    assertBreakdownsMatchTotal(s3);
  } finally {
    telemetry.flushAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Интеграционный тест с реальным HTTP-шлюзом в изолированной песочнице ANIPULSE_DATA_DIR.
const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-playback-gw-'));
let gateway;
let baseUrl;
let adminToken;

function hashPass(value) {
  const salt = 'playback-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const selected = server.address().port;
      server.close(() => resolve(selected));
    });
  });
}

before(async () => {
  fs.writeFileSync(
    path.join(sandboxDir, 'users.json'),
    JSON.stringify({
      seq: 1,
      users: [
        {
          id: 1,
          nick: 'AdminUser',
          email: 'admin@example.test',
          pass: hashPass('Admin-Pass-2026!'),
          emailVerified: true,
          admin: true,
        },
      ],
    }),
  );
  fs.writeFileSync(path.join(sandboxDir, 'auth-secret'), 'f'.repeat(64));
  const p = await freePort();
  baseUrl = `http://127.0.0.1:${p}`;
  gateway = spawn(process.execPath, [path.join(root, 'server', 'gateway.js')], {
    cwd: root,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: sandboxDir,
      ANIPULSE_PORT: String(p),
      ANIPULSE_PLAYBACK_WRITE_DELAY_MS: '0',
      KODIK_TOKEN: 'test',
    },
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('gateway start timeout')), 10_000);
    gateway.stdout.on('data', (chunk) => {
      if (String(chunk).includes('AniPulse gateway')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    gateway.once('error', reject);
  });

  const loginRes = await fetch(baseUrl + '/alapi/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.10' },
    body: JSON.stringify({ login: 'AdminUser', password: 'Admin-Pass-2026!' }), // gitleaks:allow
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  adminToken = loginBody.token;
  assert.ok(adminToken);
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, sandboxDir);
});

test('HTTP POST /alapi/analytics/playback: валидация, размер тела, бот-UA, агрегаты в /alapi/admin/analytics и rate-limit', async () => {
  const now = Date.now();
  const postTelemetry = (payload, headers = {}) =>
    fetch(baseUrl + '/alapi/analytics/playback', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '198.51.100.21',
        ...headers,
      },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

  // 1. Метод GET запрещён (405).
  const getRes = await fetch(baseUrl + '/alapi/analytics/playback');
  assert.equal(getRes.status, 405);

  // 2. Бот UA молча игнорируется (204).
  const botRes = await postTelemetry(makeEvent({ ts: now }), { 'user-agent': 'Googlebot/2.1' });
  assert.equal(botRes.status, 204);

  // 3. Превышение лимита размера тела (>2048 байт) -> 413.
  const hugeRes = await postTelemetry(JSON.stringify({ ...makeEvent({ ts: now }), junk: 'x'.repeat(3000) }));
  assert.equal(hugeRes.status, 413);

  // 4. URL потока в разрешённом поле -> 400.
  const badUrlRes = await postTelemetry(makeEvent({ attemptId: 'https://cdn.test/video.m3u8', ts: now }));
  assert.equal(badUrlRes.status, 400);

  // 5. Корректный цикл попытки с лишними PII/URL-ключами (лишние ключи вырезаются).
  const aid = 'at_sandbox0123456789abcdef';
  const r1 = await postTelemetry(
    makeEvent({
      attemptId: aid,
      source: 'kodik',
      quality: '720',
      deviceType: 'web_mobile',
      action: 'attempt_start',
      ts: now,
      streamUrl: 'https://secret.cdn/stream.m3u8?sig=999',
      email: 'leak@example.test',
      userId: 42,
    }),
  );
  assert.equal(r1.status, 200);

  const r2 = await postTelemetry(
    makeEvent({
      attemptId: aid,
      source: 'kodik',
      quality: '720',
      deviceType: 'web_mobile',
      action: 'first_frame',
      ttffMs: 740,
      outcome: 'playing',
      ts: now + 740,
    }),
  );
  assert.equal(r2.status, 200);

  const r3 = await postTelemetry(
    makeEvent({
      attemptId: aid,
      source: 'kodik',
      quality: '720',
      deviceType: 'web_mobile',
      action: 'stall_12s',
      ttffMs: 740,
      stallCount: 1,
      recoveredCount: 0,
      ts: now + 15_000,
    }),
  );
  assert.equal(r3.status, 200);

  const r4 = await postTelemetry(
    makeEvent({
      attemptId: aid,
      source: 'kodik',
      quality: '480',
      deviceType: 'web_mobile',
      action: 'quality_downgrade',
      ttffMs: 740,
      stallCount: 1,
      recoveredCount: 0,
      ts: now + 16_000,
    }),
  );
  assert.equal(r4.status, 200);

  const r5 = await postTelemetry(
    makeEvent({
      attemptId: aid,
      source: 'kodik',
      quality: '480',
      deviceType: 'web_mobile',
      action: 'recovered',
      ttffMs: 740,
      stallCount: 1,
      recoveredCount: 1,
      outcome: 'playing',
      ts: now + 24_000,
    }),
  );
  assert.equal(r5.status, 200);

  const r6 = await postTelemetry(
    makeEvent({
      attemptId: aid,
      source: 'kodik',
      quality: '480',
      deviceType: 'web_mobile',
      action: 'completed',
      ttffMs: 740,
      stallCount: 1,
      recoveredCount: 1,
      outcome: 'completed',
      ts: now + 60_000,
    }),
  );
  assert.equal(r6.status, 200);

  // 6. Проверяем /alapi/admin/analytics: старые поля сохранены, добавлена сводка playback.
  const adminRes = await fetch(baseUrl + '/alapi/admin/analytics', {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminRes.status, 200);
  const adminData = await adminRes.json();
  assert.equal(typeof adminData.online, 'number');
  assert.equal(typeof adminData.registeredUsers, 'number');
  assert.ok(adminData.today && typeof adminData.today.active === 'number');
  assert.ok(adminData.playback && adminData.playback.today);
  assert.equal(adminData.playback.today.attempts, 1);
  assert.equal(adminData.playback.today.firstFrames, 1);
  assert.equal(adminData.playback.today.startRate, 1);
  assert.equal(adminData.playback.today.ttffP50Ms, 740);
  assert.equal(adminData.playback.today.ttffP95Ms, 740);
  assert.equal(adminData.playback.today.stalls, 1);
  assert.equal(adminData.playback.today.recovered, 1);
  assert.equal(adminData.playback.today.recoveryRate, 1);
  assert.equal(adminData.playback.today.qualityDowngrades, 1);
  assert.equal(adminData.playback.today.outcomes.completed, 1);
  assert.equal(adminData.playback.today.bySource.kodik.attempts, 1);
  assert.equal(adminData.playback.today.byDevice.web_mobile.attempts, 1);

  // Отправляем новые поля через тот же маршрут, который использует веб.
  const failure = makeEvent({ attemptId: 'at_vid_media_0123456789', action: 'exit', ts: now,
    outcome: 'error', exitReason: 'stream_timeout', message: 'detail_not_allowed' });
  const early = { ...failure, attemptId: 'at_vid_early_0123456789',
    outcome: 'exited_before_first_frame', exitReason: 'autoplay_blocked', waitBand: '3to12' };
  for (const event of [failure, early, early]) assert.equal((await postTelemetry(event)).status, 200);
  assert.equal((await postTelemetry({ ...failure, exitReason: 'detail_not_allowed' })).status, 400);
  assert.equal((await postTelemetry({ ...early, waitBand: 'detail_not_allowed' })).status, 400);
  const detailed = await fetch(baseUrl + '/alapi/admin/analytics', {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(detailed.status, 200);
  const expected = { 'error:stream_timeout:before_frame': 1, 'early:autoplay_blocked:3to12': 1 };
  const body = await detailed.json();
  for (const period of ['today', 'last7Days', 'last30Days']) {
    assert.deepEqual(body.playback[period].exitDetails, expected);
  }

  // Проверяем файл на диске в ANIPULSE_DATA_DIR: никаких URL/PII.
  const diskFile = path.join(sandboxDir, 'playback-telemetry.json');
  assert.equal(fs.existsSync(diskFile), true);
  const diskContent = fs.readFileSync(diskFile, 'utf8');
  assert.equal(diskContent.includes('secret.cdn'), false);
  assert.equal(diskContent.includes('m3u8'), false);
  assert.equal(diskContent.includes('leak@example.test'), false);
  assert.equal(diskContent.includes('detail_not_allowed'), false);
  assert.deepEqual(JSON.parse(diskContent).days[telemetry.dayKey(now)].exitDetails, expected);

  // 7. Rate-limit по IP: 120 запросов за окно проходят, 121-й получает 429.
  const rlIp = '198.51.100.77';
  const statuses = [];
  for (let batch = 0; batch < 120; batch += 20) {
    const resList = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        postTelemetry(
          makeEvent({ attemptId: `at_rl_${String(batch + i).padStart(16, '0')}`, ts: now }),
          { 'x-forwarded-for': rlIp },
        ).then((r) => r.status),
      ),
    );
    statuses.push(...resList);
  }
  assert.ok(statuses.every((s) => s === 200), 'Первые 120 запросов должны проходить с 200');
  const blocked = await postTelemetry(
    makeEvent({ attemptId: 'at_rl_overflow_121_000000', ts: now }),
    { 'x-forwarded-for': rlIp },
  );
  assert.equal(blocked.status, 429);
});
