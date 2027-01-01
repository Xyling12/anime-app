'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const store = require('../bug-report-store');
const { stopChildAndCleanup } = require('./_cleanup');

const projectRoot = path.resolve(__dirname, '..', '..');
const gatewayPath = path.join(projectRoot, 'server', 'gateway.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startSandboxGateway(dataDir, { captureMail = false } = {}) {
  fs.writeFileSync(path.join(dataDir, 'auth-secret'), 'b'.repeat(64));
  fs.writeFileSync(path.join(dataDir, 'bugreport.json'), JSON.stringify({ emailEnabled: captureMail }));
  const args = [gatewayPath];
  if (captureMail) {
    // Подмена действует только в дочернем процессе. Реальный SMTP-транспорт не создаётся.
    const stub = path.join(dataDir, 'capture-mail.cjs');
    fs.writeFileSync(path.join(dataDir, 'smtp.json'), JSON.stringify({ host: 'localhost', user: 'qa@example.invalid' }));
    fs.writeFileSync(stub, `
      const fs = require('node:fs');
      const path = require('node:path');
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function (id, ...rest) {
        if (id !== 'nodemailer') return load.call(this, id, ...rest);
        return { createTransport: () => ({
          sendMail(message, callback) {
            fs.appendFileSync(path.join(__dirname, 'outbox.jsonl'), JSON.stringify(message) + '\\n');
            callback(null);
          },
        }) };
      };
    `);
    args.unshift('--require', stub);
  }
  const port = await freePort();
  const child = spawn(process.execPath, args, {
    cwd: projectRoot,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: dataDir,
      ANIPULSE_PORT: String(port),
      KODIK_TOKEN: 'test-token',
      ANIPULSE_SKIP_MX_CHECK: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('gateway start timeout')), 10_000);
    child.once('error', reject);
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('AniPulse gateway')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.stderr.on('data', chunk => {
      const msg = String(chunk).trim();
      if (msg) {
        clearTimeout(timeout);
        reject(new Error(msg));
      }
    });
  });
  return { child, baseUrl: `http://127.0.0.1:${port}` };
}

test('старые однострочные стеки и новые отчёты объединяются без изменения журнала', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-legacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bug-reports.jsonl');
  const make = time => '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-21T' + time +
    ':03.551Z | ABI: armeabi-v7a\nПоток: main\njava.lang.IllegalStateException: Placement happened before lookahead.\n' +
    ' at d3.i.t(SourceFile:123)\n at B3.M.o1(SourceFile:45)';
  const old = store.buildBugReportRecord({ text: make('10:05').replace(/\s+/g, ' ') });
  store.recordBugReport(file, { ...old, appVersion: '1.2.2 (38)', fingerprint: 'crash:legacy' });
  store.recordBugReport(file, store.buildBugReportRecord({ text: make('11:06') }));
  const before = fs.readFileSync(file, 'utf8');
  const summary = store.summarizeBugReports(file);
  assert.deepEqual(summary.byVersion, { '1.2.1 (37)': 2 });
  assert.deepEqual(summary.topCrashes.map(g => g.count), [2]);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(store.normalizeReportText('  Обычная\n  жалоба  '), 'Обычная жалоба');
  assert.equal(store.extractAppVersion('1.2.13', 'Раньше AniPulse v1.2.1 работал'), '1.2.13');
});

test('bug-report-store classifies crashes vs user reports and groups identical stack traces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-bugs-'));
  const file = path.join(dir, 'bug-reports.jsonl');
  const now = Date.parse('2026-12-13T18:00:00Z');

  const crash1 = store.buildBugReportRecord({
    text: '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-13T17:10:00Z\njava.lang.IllegalStateException: Focus lost at 0x1234\n  at com.anipulse.app.ui.home.HomeScreenKt.Hero(HomeScreen.kt:120)\n  at androidx.compose.ui.focus.FocusOwner.move(FocusOwner.kt:44)',
    device: 'TECNO KL6',
    osVersion: 'Android 14',
    nowMs: now - 3600_000,
  });
  const crash2 = store.buildBugReportRecord({
    text: '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-13T17:45:00Z\njava.lang.IllegalStateException: Focus lost at 0x9999\n  at com.anipulse.app.ui.home.HomeScreenKt.Hero(HomeScreen.kt:125)\n  at androidx.compose.ui.focus.FocusOwner.move(FocusOwner.kt:44)',
    device: 'M2101K6G',
    osVersion: 'Android 13',
    nowMs: now - 900_000,
  });
  const userMsg = store.buildBugReportRecord({
    text: 'я немогу создать акк на телике',
    device: 'YandexModule2-00001',
    osVersion: 'Android 9',
    appVersion: '1.2.1 (37)',
    userId: 42,
    nowMs: now - 60_000,
  });

  assert.equal(crash1.kind, 'crash');
  assert.equal(crash1.appVersion, '1.2.1 (37)');
  assert.equal(crash1.fingerprint, crash2.fingerprint);
  assert.equal(userMsg.kind, 'user');
  assert.equal(userMsg.appVersion, '1.2.1 (37)');

  store.recordBugReport(file, crash1);
  store.recordBugReport(file, crash2);
  store.recordBugReport(file, userMsg);

  const summary = store.summarizeBugReports(file, { sinceDays: 30, nowMs: now });
  assert.equal(summary.total, 3);
  assert.equal(summary.crashes, 2);
  assert.equal(summary.userReportsCount, 1);
  assert.equal(summary.topCrashes.length, 1);
  assert.equal(summary.topCrashes[0].count, 2);
  assert.equal(summary.topCrashes[0].cause, 'IllegalStateException');
  assert.equal(summary.topCrashes[0].area, 'Compose');
  assert.equal(store.loadBugReports(file, { nowMs: now }).find(r => r.kind === 'user').text, userMsg.text);

  const formatted = store.formatSummaryText(summary);
  assert.doesNotMatch(formatted, /YandexModule2-00001|TECNO KL6|M2101K6G|создать акк/);
  assert.match(formatted, /IllegalStateException \/ Compose/);
  assert.match(formatted, /x2/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('группировка EGL, Compose (SourceFile/Unknown Source), OOM, duplicate-key и Caused by', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-groups-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bug-reports.jsonl');
  const now = Date.parse('2026-12-28T18:00:00Z');

  // 1. EGL: старая однострочная и новая многострочная записи с разными номерами строк и потоков
  const eglLegacy = '[CRASH] AniPulse v1.2.1 (37) Время: 2026-12-20T08:10:13Z | ABI: armeabi-v7a Поток: GLThread 152 ' +
    'java.lang.IllegalArgumentException: No config chosen ' +
    'at android.opengl.GLSurfaceView$BaseConfigChooser.chooseConfig(GLSurfaceView.java:900) ' +
    'at android.opengl.GLSurfaceView$EglHelper.start(GLSurfaceView.java:1054) ' +
    'at android.opengl.GLSurfaceView$GLThread.guardedRun(GLSurfaceView.java:1431)';
  const eglNew = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-24T12:01:22Z | ABI: armeabi-v7a\nПоток: GLThread 401\n' +
    'java.lang.IllegalArgumentException: No config chosen\n' +
    ' at android.opengl.GLSurfaceView$BaseConfigChooser.chooseConfig(GLSurfaceView.java:912)\n' +
    ' at android.opengl.GLSurfaceView$EglHelper.start(GLSurfaceView.java:1060)\n' +
    ' at android.opengl.GLSurfaceView$GLThread.guardedRun(GLSurfaceView.java:1440)';

  // 2. Compose lookahead: одинаковый стек с SourceFile и Unknown Source объединяется, другой путь — отдельно
  const composeSf = '[CRASH] AniPulse v1.2.1 (37) Время: 2026-12-23T18:28:57Z | ABI: arm64-v8a Поток: main ' +
    'java.lang.IllegalStateException: Error: Placement happened before lookahead. ' +
    'at d3.i.t(SourceFile:2) at B0.M.o0(SourceFile:115) at z0.Q.j(SourceFile:17) at v.o.a(SourceFile:107)';
  const composeUs = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-27T08:10:13Z | ABI: armeabi-v7a\nПоток: main\n' +
    'java.lang.IllegalStateException: Error: Placement happened before lookahead.\n' +
    ' at d3.i.t(Unknown Source:2)\n at B0.M.o0(Unknown Source:115)\n at z0.Q.j(Unknown Source:17)\n at v.o.a(Unknown Source:107)';
  const composeOtherPath = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-28T17:31:36Z | ABI: arm64-v8a\nПоток: main\n' +
    'java.lang.IllegalStateException: Error: Placement happened before lookahead.\n' +
    ' at d3.i.t(SourceFile:2)\n at B0.M.o0(SourceFile:115)\n at z0.Q.f(SourceFile:14)\n at u.q.b(SourceFile:39)';

  // 3. OOM: одинаковый стек с разными KB/MB объединяется, OOM без стека объединяется, другой стек — отдельно
  const oomCodec1 = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-26T07:05:36Z | ABI: armeabi-v7a\nПоток: ExoPlayer\n' +
    'java.lang.OutOfMemoryError: Failed to allocate a 64 byte allocation with 152496 free bytes and 148KB until OOM, target footprint 134217728\n' +
    ' at android.media.MediaCodec.getBuffer(Native Method)\n at android.media.MediaCodec.getOutputBuffer(MediaCodec.java:4318)\n at B0.Y.v(Unknown Source:4)';
  const oomCodec2 = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-26T08:05:36Z | ABI: armeabi-v7a\nПоток: ExoPlayer\n' +
    'java.lang.OutOfMemoryError: Failed to allocate a 128 byte allocation with 2097152 free bytes and 2MB until OOM, target footprint 268435456\n' +
    ' at android.media.MediaCodec.getBuffer(Native Method)\n at android.media.MediaCodec.getOutputBuffer(MediaCodec.java:4685)\n at B0.Y.v(SourceFile:4)';
  const oomNoTrace1 = '[CRASH] AniPulse v1.1.0 (33) Время: 2026-12-20T10:00:00Z | ABI: armeabi-v7a Поток: main ' +
    'java.lang.OutOfMemoryError: OutOfMemoryError thrown while trying to throw an exception; no stack trace available';
  const oomNoTrace2 = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-24T19:06:49Z | ABI: armeabi-v7a\nПоток: main\n' +
    'java.lang.OutOfMemoryError: OutOfMemoryError thrown while trying to throw an exception; no stack trace available';
  const oomSsl = '[CRASH] AniPulse v1.1.0 (33)\nВремя: 2026-12-24T15:06:36Z | ABI: armeabi-v7a\nПоток: OkHttp\n' +
    'java.lang.OutOfMemoryError: Failed to allocate a 24 byte allocation with 281936 free bytes and 275KB until OOM, target footprint 134217728\n' +
    ' at com.android.org.conscrypt.ConscryptEngine.newResult(ConscryptEngine.java:1366)';

  // 4. Duplicate key в LazyColumn/Row с разными ID ключей
  const dupKey1 = '[CRASH] AniPulse v1.0.0 (32) Время: 2026-12-15T14:10:33Z | ABI: arm64-v8a Поток: main ' +
    'java.lang.IllegalArgumentException: Key "2559" was already used. If you are using LazyColumn/Row please make sure you provide a unique key ' +
    'at z0.w.O(SourceFile:154) at x.x.a(SourceFile:33)';
  const dupKey2 = '[CRASH] AniPulse v1.0.0 (32)\nВремя: 2026-12-16T14:10:33Z | ABI: arm64-v8a\nПоток: main\n' +
    'java.lang.IllegalArgumentException: Key "9001" was already used. If you are using LazyColumn/Row please make sure you provide a unique key\n' +
    ' at z0.w.O(Unknown Source:154)\n at x.x.a(Unknown Source:33)';

  for (const text of [
    eglLegacy, eglNew, composeSf, composeUs, composeOtherPath,
    oomCodec1, oomCodec2, oomNoTrace1, oomNoTrace2, oomSsl, dupKey1, dupKey2,
  ]) {
    store.recordBugReport(file, store.buildBugReportRecord({ text, nowMs: now - 1000 }));
  }

  const summary = store.summarizeBugReports(file, { sinceDays: 30, nowMs: now });
  assert.equal(summary.crashes, 12);
  assert.equal(summary.topCrashes.length, 7);
  assert.deepEqual(summary.topCrashes.map(g => g.count), [2, 2, 2, 2, 2, 1, 1]);

  // Старая однострочная запись с Caused by и "... N more" даёт тот же отпечаток, что и многострочная
  const causedMulti = '[CRASH] AniPulse v1.2.12 (48)\nВремя: 2026-12-27T10:00:00Z | ABI: arm64-v8a\nПоток: main\n' +
    'java.lang.RuntimeException: outer\n at com.anipulse.A.b(A.kt:10)\nCaused by: java.lang.IllegalStateException: root 0x1234\n' +
    ' at com.anipulse.C.d(C.kt:20)\n ... 12 more';
  const causedSingle = causedMulti.replace(/\s+/g, ' ');
  assert.equal(
    store.computeFingerprint('crash', causedMulti),
    store.computeFingerprint('crash', causedSingle),
  );
});

test('ошибки чтения: отсутствующий файл, каталог, битые и неполные строки JSONL', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-read-errors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.parse('2026-12-28T18:00:00Z');

  // 1. Отсутствующий файл
  const missingFile = path.join(dir, 'does-not-exist.jsonl');
  assert.deepEqual(store.loadBugReports(missingFile, { nowMs: now }), []);
  const emptySummary = store.summarizeBugReports(missingFile, { nowMs: now });
  assert.equal(emptySummary.total, 0);
  assert.match(store.formatSummaryText(emptySummary), /Всего: 0/);

  // 2. Нечитаемый путь (каталог вместо файла → EISDIR)
  assert.deepEqual(store.loadBugReports(dir, { nowMs: now }), []);
  assert.equal(store.summarizeBugReports(dir, { nowMs: now }).total, 0);

  // 3. Смешанный файл: BOM, пустые строки, обрезанный JSON, примитивы/массивы, пустые объекты, частичные и валидные записи
  const file = path.join(dir, 'bug-reports.jsonl');
  const validCrash = store.buildBugReportRecord({
    text: '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-27T10:00:00Z\njava.lang.IllegalArgumentException: No config chosen\n at android.opengl.GLSurfaceView$BaseConfigChooser.chooseConfig(GLSurfaceView.java:900)',
    device: 'TVBox',
    nowMs: now - 60_000,
  });
  const validUser = store.buildBugReportRecord({
    text: 'Не открывается серия',
    appVersion: '1.2.12 (48)',
    userId: 77,
    contact: 'test@example.invalid',
    nowMs: now - 30_000,
  });
  const lines = [
    '\uFEFF' + JSON.stringify(validCrash),
    '',
    '   ',
    '{"id":"trunc","kind":"crash","text":"[CRASH] AniPulse',
    'not valid json at all',
    'null',
    '42',
    '"plain string"',
    'true',
    '[1, 2, 3]',
    '{}',
    '{"foo":"bar"}',
    // Частичная запись краша без ts, kind и appVersion
    JSON.stringify({
      text: '[CRASH] AniPulse v1.2.1 (37)\njava.lang.IllegalArgumentException: No config chosen\n at android.opengl.GLSurfaceView$BaseConfigChooser.chooseConfig(GLSurfaceView.java:905)',
    }),
    // Частичная запись краша только с fingerprint без text и ts
    JSON.stringify({ kind: 'crash', fingerprint: 'crash:partial001' }),
    // Частичная запись пользователя без ts и с нестроковым text
    JSON.stringify({ kind: 'user', text: 12345 }),
    JSON.stringify(validUser),
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');

  const loaded = store.loadBugReports(file, { sinceDays: 30, nowMs: now });
  assert.equal(loaded.length, 5);

  const summary = store.summarizeBugReports(file, { sinceDays: 30, nowMs: now });
  assert.equal(summary.total, 5);
  assert.equal(summary.crashes, 3);
  assert.equal(summary.userReportsCount, 2);
  assert.equal(summary.topCrashes.length, 2);
  assert.equal(summary.topCrashes[0].count, 2);
  assert.deepEqual(summary.topCrashes[0].versions, ['1.2.1 (37)']);
  assert.equal(summary.topCrashes[0].latestDay, validCrash.ts.slice(0, 10));
  assert.equal(summary.topCrashes[0].area, 'OpenGL');
  assert.equal(summary.byVersion['1.2.1 (37)'], 2);
  assert.equal(summary.byVersion['1.2.12 (48)'], 1);

  const formatted = store.formatSummaryText(summary);
  assert.match(formatted, /Всего: 5 \(крашей: 3, жалоб пользователей: 2\)/);
  assert.match(formatted, /x2/);
  assert.doesNotMatch(formatted, /Не открывается серия/);

  // anonymizeUser не падает на битых и необъектных строках JSONL
  const anonymized = store.anonymizeUser(file, 77);
  assert.equal(anonymized, 1);
  const afterAnon = store.loadBugReports(file, { sinceDays: 30, nowMs: now });
  const anonUser = afterAnon.find(r => r.text === 'Не открывается серия');
  assert.equal(anonUser.userId, null);
  assert.equal(anonUser.contact, '');
});

test('диагностика CLI оставляет только агрегаты и известные причины в тексте и JSON', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-summary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'reports.jsonl');
  const marker = 'PrivateFixture';
  const fields = {
    id: marker, contact: marker + '@example.invalid', device: marker, osVersion: marker,
    userId: 937146285, appVersion: '1.2.3 ' + marker, fingerprint: marker, ts: marker,
  };
  const crash = {
    ...fields, kind: 'crash', ts: '2022-01-03T01:02:03.456Z',
    text: '[CRASH] AniPulse v1.2.7 (39)\njava.lang.RuntimeException: ' + marker +
      '\nCaused by: java.lang.OutOfMemoryError: ' + marker + '\n at test.' + marker + '.x(Test.kt:7)',
  };
  const rows = [
    { ...fields, kind: 'user', text: marker },
    { ...fields, kind: 'crash' },
    { ...fields, kind: 'crash', text: '[CRASH] ' + marker + 'Exception: ' + marker },
    crash, crash,
  ];
  const original = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  fs.writeFileSync(file, original);
  const run = (...args) => {
    const result = spawnSync(process.execPath, [require.resolve('../bug-report-store'), '--file', file, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.doesNotMatch(result.stdout, /PrivateFixture|937146285|01:02:03|@example\.invalid/);
    return result.stdout;
  };
  const text = run('--all');
  assert.match(text, /x2 OutOfMemoryError/);
  assert.match(text, /1\.2\.7 \(39\)/);
  const result = JSON.parse(run('--json', '--all'));
  assert.deepEqual(Object.keys(result).sort(), ['byVersion', 'crashes', 'topCrashes', 'total', 'userReportsCount']);
  assert.equal(result.total, 5);
  assert.equal(result.userReportsCount, 1);
  assert.deepEqual(result.byVersion, { unknown: 3, '1.2.7 (39)': 2 });
  assert.equal(result.topCrashes.length, 3);
  assert.equal(result.topCrashes[0].count, 2);
  assert.equal(result.topCrashes[0].cause, 'OutOfMemoryError');
  assert.equal(result.topCrashes[0].latestDay, '2022-01-03');
  for (const group of result.topCrashes) {
    assert.deepEqual(Object.keys(group).sort(), ['area', 'cause', 'count', 'fingerprint', 'latestDay', 'versions']);
    assert.match(group.fingerprint, /^crash:(?:[a-f0-9]{12}|unknown)$/);
  }
  assert.equal(JSON.parse(run('--days', '30', '--json')).total, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('версия при обновлении приложения атрибутируется по заголовку краша при записи и чтении', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-upgrade-ver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bug-reports.jsonl');
  const now = Date.parse('2026-12-28T18:00:00Z');

  const crashText = '  [CRASH] AniPulse v1.2.12 (48)\nВремя: 2026-12-27T21:00:00Z | ABI: armeabi-v7a\nПоток: main\n' +
    'java.lang.IllegalStateException: Error: Placement happened before lookahead.\n' +
    ' at d3.i.t(SourceFile:2)\n at B0.M.o0(SourceFile:115)';

  // Запись нового краша с appVersion от новой версии APK (1.2.13)
  const written = store.buildBugReportRecord({
    text: crashText,
    appVersion: '1.2.13 (49)',
    nowMs: now - 10_000,
  });
  assert.equal(written.kind, 'crash');
  assert.equal(written.appVersion, '1.2.12 (48)');
  store.recordBugReport(file, written);

  // Чтение старой однострочной записи, где ранее была сохранена версия 1.2.13 (49)
  const legacyUpgraded = {
    id: 'legacy-upg',
    ts: new Date(now - 20_000).toISOString(),
    kind: 'crash',
    appVersion: '1.2.13 (49)',
    userId: null,
    device: 'TVBox',
    osVersion: 'Android 9',
    contact: '',
    fingerprint: 'crash:oldbroken',
    text: crashText.trim().replace(/\s+/g, ' '),
  };
  store.recordBugReport(file, legacyUpgraded);

  // Пользовательское сообщение с упоминанием старой версии остаётся за новой версией из payload
  const userReport = store.buildBugReportRecord({
    text: 'После обновления с AniPulse v1.2.12 (48) стал медленнее поиск',
    appVersion: '1.2.13 (49)',
    nowMs: now - 5_000,
  });
  assert.equal(userReport.kind, 'user');
  assert.equal(userReport.appVersion, '1.2.13 (49)');
  store.recordBugReport(file, userReport);

  const summary = store.summarizeBugReports(file, { sinceDays: 30, nowMs: now });
  assert.deepEqual(summary.byVersion, {
    '1.2.12 (48)': 2,
    '1.2.13 (49)': 1,
  });
  assert.equal(summary.topCrashes.length, 1);
  assert.equal(summary.topCrashes[0].count, 2);
  assert.deepEqual(summary.topCrashes[0].versions, ['1.2.12 (48)']);
});

test('POST /alapi/bugreport возвращает 503 без письма при отказе записи и отправляет обезличенный сигнал после восстановления', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-report-mail-'));
  let gateway;
  t.after(() => stopChildAndCleanup(gateway?.child, dir));
  gateway = await startSandboxGateway(dir, { captureMail: true });
  const log = path.join(dir, 'bug-reports.jsonl');
  const outbox = path.join(dir, 'outbox.jsonl');
  const payload = {
    text: 'qa-private-description', contact: 'qa-private-contact', device: 'qa-private-device',
    osVersion: 'qa-private-system', appVersion: '1.2.13 (49)',
  };
  const post = () => fetch(gateway.baseUrl + '/alapi/bugreport', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  // Каталог на месте файла воспроизводит отказ записи и под root, и в Windows.
  fs.mkdirSync(log);
  const failed = await post();
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'Отправка отчётов временно недоступна' });
  assert.equal(fs.existsSync(outbox), false);
  fs.rmdirSync(log);
  const accepted = await post();
  assert.equal(accepted.status, 200);
  const saved = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.ok(saved.id);
  assert.deepEqual(await accepted.json(), { ok: true, id: saved.id });
  assert.equal(saved.text, payload.text);
  assert.equal(saved.contact, payload.contact);
  const raw = fs.readFileSync(outbox, 'utf8');
  const mail = JSON.parse(raw);
  assert.equal(mail.subject, 'Новое обращение в AniPulse');
  assert.equal(mail.text, 'Подробности доступны в журнале обращений на основном сервере.');
  for (const field of [...Object.values(payload), saved.id]) assert.equal(raw.includes(field), false);
});

test('POST /alapi/bugreport через реальный gateway сохраняет строки стека, версию до обновления и объединяет со старыми записями', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-gw-bugreport-'));
  const { child, baseUrl } = await startSandboxGateway(dataDir);
  t.after(async () => {
    await stopChildAndCleanup(child, dataDir);
  });

  const logFile = path.join(dataDir, 'bug-reports.jsonl');
  const legacyText = '[CRASH] AniPulse v1.2.12 (48) Время: 2026-12-26T09:00:00Z | ABI: armeabi-v7a Поток: GLThread 10 ' +
    'java.lang.IllegalArgumentException: No config chosen ' +
    'at android.opengl.GLSurfaceView$BaseConfigChooser.chooseConfig(GLSurfaceView.java:900) ' +
    'at android.opengl.GLSurfaceView$EglHelper.start(GLSurfaceView.java:1054)';
  const legacyLine = JSON.stringify({
    id: 'legacy-egl',
    ts: new Date(Date.now() - 3600_000).toISOString(),
    kind: 'crash',
    appVersion: '1.2.13 (49)',
    userId: null,
    device: 'OldTV',
    osVersion: 'Android 9',
    contact: '',
    fingerprint: 'crash:legacywrong',
    text: legacyText,
  });
  fs.writeFileSync(logFile, legacyLine + '\n', 'utf8');

  const sendReport = async payload => {
    const res = await fetch(`${baseUrl}/alapi/bugreport`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    return { status: res.status, json };
  };

  const makeMultilineCrash = (iso, thread) =>
    `[CRASH] AniPulse v1.2.12 (48)\r\nВремя: ${iso} | ABI: armeabi-v7a\r\nПоток: ${thread}\r\n` +
    'java.lang.IllegalArgumentException: No config chosen\r\n' +
    '\tat android.opengl.GLSurfaceView$BaseConfigChooser.chooseConfig(GLSurfaceView.java:910)\r\n' +
    '\tat android.opengl.GLSurfaceView$EglHelper.start(GLSurfaceView.java:1058)';

  const r1 = await sendReport({
    text: makeMultilineCrash('2026-12-28T10:00:00Z', 'GLThread 101'),
    device: 'TVBox-A',
    osVersion: 'Android 9',
    appVersion: '1.2.13 (49)',
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.ok, true);

  const r2 = await sendReport({
    text: makeMultilineCrash('2026-12-28T11:30:00Z', 'GLThread 202'),
    device: 'TVBox-B',
    osVersion: 'Android 10',
    appVersion: '1.2.13 (49)',
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.ok, true);

  const rUser = await sendReport({
    text: '  Не работает\r\n  перемотка   на пульте  ',
    device: 'TVBox-C',
    osVersion: 'Android 11',
    appVersion: '1.2.13 (49)',
  });
  assert.equal(rUser.status, 200);
  assert.equal(rUser.json.ok, true);

  const rawLines = fs.readFileSync(logFile, 'utf8').trim().split('\n');
  assert.equal(rawLines.length, 4);
  assert.equal(rawLines[0], legacyLine);

  const savedCrash1 = JSON.parse(rawLines[1]);
  const savedCrash2 = JSON.parse(rawLines[2]);
  const savedUser = JSON.parse(rawLines[3]);

  assert.equal(savedCrash1.kind, 'crash');
  assert.equal(savedCrash1.appVersion, '1.2.12 (48)');
  assert.equal(savedCrash2.appVersion, '1.2.12 (48)');
  assert.equal(savedCrash1.text.includes('\n'), true);
  assert.equal(savedCrash1.text.includes('\r'), false);
  assert.equal(savedCrash1.fingerprint, savedCrash2.fingerprint);

  assert.equal(savedUser.kind, 'user');
  assert.equal(savedUser.appVersion, '1.2.13 (49)');
  assert.equal(savedUser.text, 'Не работает перемотка на пульте');

  const summary = store.summarizeBugReports(logFile, { sinceDays: 30 });
  assert.equal(summary.total, 4);
  assert.equal(summary.crashes, 3);
  assert.equal(summary.userReportsCount, 1);
  assert.deepEqual(summary.byVersion, {
    '1.2.12 (48)': 3,
    '1.2.13 (49)': 1,
  });
  assert.equal(summary.topCrashes.length, 1);
  assert.equal(summary.topCrashes[0].count, 3);
  assert.deepEqual(summary.topCrashes[0].versions, ['1.2.12 (48)']);
});


test('Q3: полные сутки UTC, повторы доставки, пропуски и разные первые кадры приложения', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q3-window-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'events.jsonl');
  const end = Date.UTC(2027, 0, 1);
  const day = 86400000;
  const nowMs = end + 123456;
  const row = (age, frame, userId = 8426743) => store.buildBugReportRecord({
    text: '[CRASH] AniPulse v1.2.1 (37)\nВремя: fixture | ABI: arm64-v8a\nПоток: main\n' +
      'java.lang.IllegalStateException: PrivateFixture\n' +
      [1,2,3,4].map(n => ' at androidx.media3.Player.start(Player.java:' + n + ')').join('\n') +
      '\n at com.anipulse.app.ui.player.' + frame + '(Player.kt:34)',
    osVersion: 'Android 14', appVersion: '1.2.13', device: 'PrivateFixture', userId, nowMs: end - age,
  });
  const a = row(7*day, 'first');
  const rows = [a, a, row(day, 'first'), row(day, 'second', null), row(7*day+1, 'first'),
    row(14*day, 'first'), row(30*day, 'first'), row(30*day+1, 'first'), row(0, 'first'),
    row(-day, 'first'), { ...a, ts:'2026-02-31T00:00:00Z' },
    { text:'PrivateFixture', kind:'user', ts: new Date(end-day).toISOString() }];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n{');
  const summary = store.triageBugReports(file, { nowMs });
  assert.equal(summary.untilExclusive, '2027-01-01');
  assert.equal(summary.excluded.invalid, 3);
  assert.equal(summary.excluded.outside, 2);
  assert.equal(summary.last30.reports, 7);
  assert.equal(summary.previous7.crashes, 2);
  assert.equal(summary.last7.reports, 4);
  assert.equal(summary.last7.crashes, 3);
  assert.equal(summary.last7.duplicateRows, 1);
  assert.equal(summary.last7.knownCrashAccounts, 1);
  assert.equal(summary.last7.unattributedCrashes, 1);
  assert.equal(summary.last7.groups.length, 2);
  assert.deepEqual(summary.last7.groups.map(g => g.count), [2,1]);
  assert.equal(summary.last7.groups[0].version, '1.2.1 (37)');
  assert.equal(summary.last7.groups[0].area, 'Media3');
  assert.equal(summary.last7.groups[0].platform, 'Android 14');
  assert.equal(summary.last7.groups[0].firstSupportedAbi, 'arm64-v8a');
  assert.doesNotMatch(JSON.stringify(summary), /PrivateFixture|8426743|Player\.kt|\.first\b/);
});

test('Q3: новая отправка того же стека — наблюдение, но не второй известный аккаунт', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q3-resend-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'events.jsonl');
  const end = Math.floor(Date.now() / 86400000) * 86400000;
  const text = '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-29T11:00:00Z | ABI: arm64-v8a,armeabi-v7a\n' +
    'Поток: main\njava.lang.IllegalStateException\n at com.anipulse.app.ui.player.PlayerScreen.play(Player.kt:120)';
  const rows = [51, 51, 52, null, null].map((userId, index) =>
    store.buildBugReportRecord({ text, userId, nowMs: end - (index+1)*2000 }));
  rows.push(store.buildBugReportRecord({ device: 'web', appVersion:'1.2.13',
    text:'Отсутствует видео для тайтла #123 «PrivateFixture»', nowMs:end-1000 }));
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n'));
  const child = spawnSync(process.execPath, [require.resolve('../bug-report-store'), '--triage', '--file', file],
    { encoding: 'utf8' });
  assert.equal(child.status, 0);
  assert.doesNotMatch(child.stdout + child.stderr, /PrivateFixture|PlayerScreen|11:00:00/);
  const result = JSON.parse(child.stdout);
  assert.equal(result.last7.reports, 6);
  assert.equal(result.last7.duplicateRows, 0);
  assert.equal(result.last7.possibleResends, 1);
  assert.equal(result.last7.knownCrashAccounts, 2);
  assert.equal(result.last7.unattributedCrashes, 2);
  assert.equal(result.last7.groups[0].scenario, 'player');
  assert.equal(result.last7.groups[0].thread, 'main');
  assert.equal(result.last7.groups[0].count, 5);
  assert.equal(result.last7.missingVideo.web, 1);
  assert.equal(result.previous7.observed, false);
  assert.equal(result.previous7.knownCrashAccounts, null);
});

test('Q3: недоступный журнал не выдаёт нулевую оценку и не раскрывает путь', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q3-empty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'PrivateFixture.jsonl');
  for (const data of [null, '', 'not json']) {
    if (data !== null) fs.writeFileSync(file, data);
    const child = spawnSync(process.execPath, [require.resolve('../bug-report-store'), '--triage', '--file', file],
      { encoding: 'utf8' });
    assert.equal(child.status, 1);
    assert.doesNotMatch(child.stdout + child.stderr, /PrivateFixture/);
    assert.match(child.stderr, /нет данных/i);
  }
});
