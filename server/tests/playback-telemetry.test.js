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

  // Проверяем файл на диске в ANIPULSE_DATA_DIR: никаких URL/PII.
  const diskFile = path.join(sandboxDir, 'playback-telemetry.json');
  assert.equal(fs.existsSync(diskFile), true);
  const diskContent = fs.readFileSync(diskFile, 'utf8');
  assert.equal(diskContent.includes('secret.cdn'), false);
  assert.equal(diskContent.includes('m3u8'), false);
  assert.equal(diskContent.includes('leak@example.test'), false);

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
