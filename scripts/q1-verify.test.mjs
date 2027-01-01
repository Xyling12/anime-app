import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDrill, drillFiles } from './q2-restore-drill.mjs';
import { buildQ1Plan, executeQ1Plan, parseQ1Args, runCheckedStep, checkTestEvents, checkPlaywrightReport, webBuildState, readBotCounts, r2Cases, serverTestLimits } from './q1-verify.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('Ежемесячное восстановление включает все серверные проверки возврата и сроков', () => {
  const plan = buildQ1Plan();
  const files = drillFiles(plan);
  assert.ok(files.length >= 13);
  for (const omitted of ['q2-reconciliation-restore', 'family-profile-conflict', 'moderation']) {
    const partial = plan.map(s => ({ ...s, cmd: s.cmd.filter(f => f !== 'server/tests/' + omitted + '.test.js') }));
    assert.throws(() => drillFiles(partial), /Нет обязательного файла/);
  }
  assert.equal(files.length, new Set(files).size);
  assert.ok(files.every(f => f.startsWith('server/tests/')));
  const replay = plan.find(s => s.name === 'q2-deletion-replay');
  replay.cmd.push('server/tests/another-restore.test.js');
  assert.ok(drillFiles(plan).includes('server/tests/another-restore.test.js'));
  replay.cmd.push('server/tests/nested/restore.test.js');
  assert.throws(() => drillFiles(plan));
  replay.cmd.pop();
  replay.skip = true;
  assert.throws(() => drillFiles(plan));
});

test('Ежемесячное восстановление требует успешные тесты из каждого файла', () => {
  const files = drillFiles();
  const plan = buildQ1Plan();
  const pairs = plan.find(s => s.name === 'r1-backup-restore').requiredCases;
  const replays = plan.find(s => s.name === 'q2-deletion-replay').requiredCases;
  assert.ok(pairs.some(([file, title]) => file === 'q1-backup-restore-r1.test.js' && title.startsWith('Q2: снимок A с журналом B')));
  assert.ok(replays.some(([file, title]) => file === 'q2-restore-startup.test.js' && title.startsWith('Q2: письменная отвязка')));
  const cases = [...pairs, ...replays];
  assert.ok(replays.some(([file, title]) => file === 'backup-integrity.test.js' &&
    title.startsWith('Q2: строгий откат сверяет все слоты и владельцев')));
  assert.ok(replays.some(([file, title]) => file === 'backup-integrity.test.js' &&
    title.startsWith('Q2: личная копия ключа проверяет три потока')));
  assert.equal(cases.length, 15);
  for (const prefix of ['pauses new registrations', 'epoch u.tv invalidates']) {
    assert.ok(replays.some(([file, title]) => file === 'q2-deletion-replay.test.js' && title.includes(prefix)));
  }
  const all = buildQ1Plan({ includeServerAll: true }).find(s => s.name === 'server-tests-all');
  assert.deepEqual(serverTestLimits('win32', 1), ['--test-concurrency=1']);
  assert.deepEqual(serverTestLimits('win32', 12), ['--test-concurrency=4']);
  assert.deepEqual(serverTestLimits('linux', 12), []);
  assert.deepEqual(all.cmd, [process.execPath, '--test', ...serverTestLimits(), 'server/tests/*.test.js']);
  assert.deepEqual(all.requiredCases, cases);
  const events = files.filter(file => !cases.some(([name]) => file.endsWith('/' + name))).map(file => ({
    name: 'Проверка', state: 'pass', depth: 0, location: file.split('/').pop() + ':10',
  }));
  for (const [file, name] of cases) events.push({ name, state: 'pass', depth: 0, location: file + ':10' });
  assert.equal(checkDrill(events, files).ok, true);
  for (const required of [pairs, replays]) {
    assert.equal(checkTestEvents(events, [], required).ok, true);
    for (const [, name] of required) {
      const event = events.find(e => e.name === name);
      const other = events.filter(e => e !== event);
      for (const changed of [{ depth: 1 }, { name: 'Посторонняя проверка' }, { location: 'backup.test.js:1' }]) {
        const partial = [...other, { ...event, ...changed }];
        assert.equal(checkDrill(partial, files).ok, false);
        assert.equal(checkTestEvents(partial, [], required).ok, false);
      }
      assert.equal(checkDrill([...events, event], files).ok, false);
    }
  }
  for (const row of events) {
    const rest = events.filter(e => e !== row);
    assert.equal(checkDrill(rest, files).ok, false);
    assert.equal(checkDrill([...rest, { ...row, fileOnly: true }], files).ok, false);
    for (const state of ['skip', 'fail']) {
      assert.equal(checkDrill([...events, { ...row, state }], files).ok, false);
    }
  }
});

function tempStep(t) {
  const parent = join(root, 'qa-report');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, '.tmp-q1-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, NODE_OPTIONS: '--require="' + join(root, 'scripts', 'q1-local.cjs').replaceAll('\\', '/') + '"' };
  delete env.NODE_TEST_CONTEXT;
  return { dir, env };
}

test('q1-verify не включает Gradle, APK, выкладку и внешние канарейки', () => {
  const steps = buildQ1Plan(parseQ1Args([]));
  const flatCmd = steps.map((s) => s.cmd.join(' ')).join('\n');
  assert.doesNotMatch(flatCmd, /gradlew|assemble|adb|deploy|publish|qa-canary|ssh/i);
  assert.ok(steps.some((s) => s.name === 'inventory-and-links'));
  assert.ok(steps.find(s => s.name === 'pipeline-tests').cmd.includes('scripts/security-check.test.mjs'));
  assert.ok(steps.some((s) => s.name === 'pre-commit-hooks'));
  assert.ok(steps.some((s) => s.name === 'r1-backup-restore'));
  assert.ok(steps.find(s => s.name === 'q2-deletion-replay').cmd.includes('server/tests/moderation.test.js'));
  assert.ok(steps.some((s) => s.name === 'q2-retention-and-notices'));
  assert.ok(steps.some((s) => s.name === 'q2-metrika-consent'));
  assert.ok(steps.some((s) => s.name === 'q2-metrika-browser-e2e'));
  const worker = steps.find(s => s.name === 'q2-service-worker');
  assert.equal(worker.envOverlay.QA_OFFLINE, '1');
  assert.deepEqual(worker.cmd.slice(1), ['--test', 'scripts/q2-service-worker.browser.mjs']);
  const cases = [1, 2, 3, 4].map(id => ({ name: 'Q2-SW' + id + ': проверка', depth: 0, state: 'pass' }));
  assert.equal(checkTestEvents(cases, worker.expected).ok, true);
  for (const omitted of cases) {
    assert.equal(checkTestEvents(cases.filter(row => row !== omitted), worker.expected).ok, false);
  }
  assert.ok(steps.some((s) => s.name === 'r2-web-solo-10'));
  const browserStep = steps.find((s) => s.name === 'r2-web-browser-e2e');
  assert.equal(browserStep?.envOverlay?.QA_OFFLINE, '1');
  assert.deepEqual(browserStep.requiredProjects, ['laptop', 'mobile-ios']);
  assert.ok(browserStep.requiredIds.includes('5.7'));
  assert.ok(browserStep.requiredIds.includes('5.8'));
  const player = steps.find(s => s.name === 'player-browser-e2e');
  assert.deepEqual(player.requiredProjects, ['laptop', 'mobile-small']);
  assert.deepEqual(player.requiredIds, ['12.1', '12.2', '12.3', '12.4', '12.5', '12.6']);
  const consent = steps.find(s => s.name === 'auth-consent-browser-e2e');
  assert.deepEqual(consent.requiredIds, ['13.1']);
  assert.equal(consent.requiredProjects.length, 5);
  const profile = steps.find(s => s.name === 'profile-browser-e2e');
  assert.deepEqual(profile.requiredIds, ['14.1', '17.1', '17.2']);
  assert.ok(profile.cmd.includes('e2e/17-logout-sync.spec.ts'));
  assert.deepEqual(profile.requiredProjects, ['laptop', 'mobile-small']);
  const collection = steps.find(s => s.name === 'collection-browser-e2e');
  assert.deepEqual(collection.requiredIds, ['14.2', '14.3']);
  assert.deepEqual(collection.requiredProjects, ['laptop', 'mobile-small']);
  assert.ok(collection.cmd.includes('e2e/05-plus-support-wave3.spec.ts'));
  assert.ok(collection.cmd.includes('e2e/15-q2-cross-client-sync.spec.ts'));
  const kodik = steps.find(s => s.name === 'kodik-browser-e2e');
  assert.deepEqual(kodik.requiredIds, ['15.1', '15.2', '15.3', '16.1', '16.2', '16.3', '16.4']);
  assert.ok(kodik.cmd.includes('e2e/16-player-start.spec.ts'));
  assert.ok(steps.find(s => s.name === 'video-stream-errors').cmd.includes('scripts/player-hls-recovery.test.mjs'));
  assert.ok(steps.find(s => s.name === 'video-stream-errors').cmd.includes('scripts/player-source-revision.test.mjs'));
  const diagnostics = steps.find(s => s.name === 'video-source-checks').cmd;
  assert.ok(diagnostics.includes('server/tests/playback-telemetry.test.js'));
  assert.ok(diagnostics.includes('server/tests/bug-report-store.test.js'));
  assert.deepEqual(kodik.requiredProjects, ['laptop', 'mobile-small']);
  assert.equal(kodik.envOverlay.QA_OFFLINE, '1');
  const metrikaBrowserStep = steps.find((s) => s.name === 'q2-metrika-browser-e2e');
  assert.equal(metrikaBrowserStep?.envOverlay?.QA_OFFLINE, '1');
  assert.deepEqual(metrikaBrowserStep?.requiredIds, ['9.1', '9.2', '9.3']);
  assert.ok(steps.some(s => s.name === 'keeper-contract'));
  const keeper = steps.find(s => s.name === 'keeper-browser-e2e');
  assert.deepEqual(keeper.requiredIds, ['10.1', '10.2']);
  assert.equal(keeper.requiredProjects.length, 5);
  const vk = steps.find(s => s.name === 'vk-browser-e2e');
  assert.deepEqual(vk.requiredIds, ['11.1', '11.2']);
  for (const step of [keeper, vk, player, consent, collection]) {
    assert.equal(step.envOverlay.QA_OFFLINE, '1');
    assert.ok(step.cmd.includes('--retries=0'));
  }
});

test('флаги --skip-browser и --skip-bot явно переводят шаги в SKIP без подмены PASS', () => {
  const steps = buildQ1Plan(parseQ1Args(['--skip-browser', '--skip-bot']));
  const ran = [];
  const { exitCode, results } = executeQ1Plan(
    steps,
    (step) => {
      ran.push(step.name);
      return 0;
    },
    () => {},
  );
  assert.equal(exitCode, 0);
  assert.equal(ran.includes('r2-web-browser-e2e'), false);
  assert.equal(ran.includes('q2-metrika-browser-e2e'), false);
  assert.equal(ran.includes('q2-service-worker'), false);
  assert.equal(results.find(r => r.name === 'q2-service-worker')?.state, 'SKIP');
  assert.equal(ran.includes('bot-preflight-offline'), false);
  assert.equal(results.find((r) => r.name === 'r2-web-browser-e2e')?.state, 'SKIP');
  assert.equal(results.find((r) => r.name === 'q2-metrika-browser-e2e')?.state, 'SKIP');
  assert.equal(results.find((r) => r.name === 'bot-preflight-offline')?.state, 'SKIP');
});

test('при сбое шага последующие шаги помечаются SKIP и возвращается код 1', () => {
  const steps = buildQ1Plan(parseQ1Args([]));
  const { exitCode, results } = executeQ1Plan(
    steps,
    (step) => (step.name === 'r1-backup-restore' ? 2 : 0),
    () => {},
  );
  assert.equal(exitCode, 1);
  assert.equal(results.find((r) => r.name === 'inventory-tests')?.state, 'PASS');
  assert.equal(results.find((r) => r.name === 'r1-backup-restore')?.state, 'FAIL');
  assert.equal(results.find((r) => r.name === 'r2-web-full')?.state, 'SKIP');
});

test('неизвестный флаг отклоняется с ошибкой', () => {
  assert.throws(() => parseQ1Args(['--unknown-flag']));
});

test('отдельный сценарий обязан выполниться ровно один раз верхним уровнем', () => {
  const wanted = ['^R2-Web 10 '];
  const row = { name: 'R2-Web 10 example', depth: 0, state: 'pass' };
  assert.ok(checkTestEvents([row], wanted).ok);
  for (const events of [[], [row, row], [{ ...row, state: 'skip' }], [{ ...row, depth: 1 }],
    [{ ...row, name: 'другое' }], [{ ...row, fileOnly: true }]]) {
    assert.equal(checkTestEvents(events, wanted).ok, false);
  }
});

test('при ошибке теста отчёт указывает файл и строку без содержимого исключения', t => {
  const { dir, env } = tempStep(t);
  const file = join(dir, 'failure.test.mjs');
  writeFileSync(file, "import test from 'node:test'; test('example', () => { throw Error('private-detail'); });");
  const row = runCheckedStep({ name: 'failure', cwd: dir, cmd: [process.execPath, '--test', file] }, env, dir);
  assert.equal(row.code, 1);
  assert.equal(row.tests.fail, 1);
  assert.match(row.reason, /failure\.test\.mjs:1/);
  assert.doesNotMatch(JSON.stringify(row), /private-detail/);
});

test('реальный node --test с пустым фильтром и пропуском не даёт ложный PASS', t => {
  const { dir, env } = tempStep(t);
  const input = join(dir, 'fixture.test.cjs');
  writeFileSync(input, "const test = require('node:test');test('real',()=>{});test.skip('skipped',()=>{});");
  for (const name of ['real', 'missing', 'skipped']) {
    const row = runCheckedStep({ name, cwd: root, expected: ['^' + name + '$'],
      cmd: [process.execPath, '--test', '--test-name-pattern=' + name, input] }, env, dir);
    assert.equal(row.code, name === 'real' ? 0 : 1, JSON.stringify(row));
    if (name === 'missing') assert.equal(row.tests.pass, 0);
    if (name === 'skipped') assert.equal(row.tests.skip, 1);
  }
});

test('перехваченная попытка выхода в сеть проваливает шаг даже при коде процесса 0', t => {
  const { dir, env } = tempStep(t);
  const script = "const {checkHost}=require('./scripts/q1-local.cjs');checkHost('localhost');checkHost('::1');try{checkHost('control.invalid')}catch{}";
  const row = runCheckedStep({ name: 'control', cwd: root, cmd: [process.execPath, '-e', script] }, env, dir);
  assert.equal(row.network.blocked, 1);
  assert.equal(row.code, 1);
  assert.match(row.reason, /заблокированы/);
});

test('дочерние Node с отдельным окружением получают фильтр и журнал при относительном пути', t => {
  const { dir, env } = tempStep(t);
  writeFileSync(join(dir, 'child.cjs'), 'process.exitCode = 0;');
  for (const method of ['spawn', 'spawnSync']) {
    const script = "require('node:child_process')." + method +
      "(process.execPath, ['./child.cjs'], { env: {} });";
    const row = runCheckedStep({ name: 'child-' + method, cwd: dir,
      cmd: [process.execPath, '-e', script] }, env, dir);
    assert.equal(row.code, 0);
    assert.equal(row.network.nodes, 2);
    assert.equal(row.network.blocked, 0);
  }
});

test('ошибка браузера оставляет только ID, платформу и номер строки из отчёта', t => {
  const { dir, env } = tempStep(t);
  mkdirSync(join(dir, '.next'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'page.tsx'), 'test');
  writeFileSync(join(dir, '.next', 'BUILD_ID'), 'test');
  const spec = { title: '16.2 private-detail', tests: [{
    status: 'unexpected', projectName: 'laptop', results: [{
      status: 'failed', error: { message: 'private-detail', location: { file: 'private-detail', line: 103 } },
    }],
  }] };
  const report = { suites: [{ suites: [{ specs: [spec, { ...spec, title: 'private-detail' }] }] }] };
  const script = 'require("node:fs").writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(' +
    JSON.stringify(report) + ')); process.exitCode = 1;';
  const row = runCheckedStep({ name: 'browser-failure', isBrowser: true, cwd: dir,
    requiredIds: ['16.2'], requiredProjects: ['laptop'], cmd: [process.execPath, '-e', script] }, env, dir);
  assert.equal(row.code, 1);
  assert.match(row.reason, /16\.2@laptop:103/);
  assert.doesNotMatch(JSON.stringify(row), /private-detail/);
});

test('перед Chromium проверяем непустой BUILD_ID и файлы во вложенных каталогах src', t => {
  const { dir, env } = tempStep(t);
  const marker = join(dir, '.next', 'BUILD_ID');
  const source = join(dir, 'src', 'app', 'page.tsx');
  mkdirSync(join(dir, '.next'));
  mkdirSync(join(dir, 'src', 'app'), { recursive: true });
  assert.equal(webBuildState(dir), 'missing');
  writeFileSync(marker, '  ');
  assert.equal(webBuildState(dir), 'missing');
  writeFileSync(marker, 'test');
  assert.equal(webBuildState(dir), 'no-sources');
  writeFileSync(source, 'test');
  utimesSync(marker, 100, 100);
  utimesSync(source, 200, 200);
  const row = runCheckedStep({ name: 'r2-web-browser-e2e', cwd: dir,
    cmd: [process.execPath, '-e', 'throw Error()'] }, env, dir);
  assert.equal(row.code, 1);
  assert.equal(row.build, 'stale');
  utimesSync(marker, 300, 300);
  assert.equal(webBuildState(dir), 'current');
});

test('раздельные шаблоны W-R2-1 и W-R2-2 требуют регрессию и отклоняют пропуск одного из сценариев', () => {
  const wr21 = r2Cases.find(([id]) => id === 'wr21')[1];
  const wr22 = r2Cases.find(([id]) => id === 'wr22')[1];
  assert.notEqual(wr21, wr22);
  const both = [
    { name: 'R2-Web [регрессия W-R2-1]: sync vs logout', depth: 0, state: 'pass' },
    { name: 'R2-Web [регрессия W-R2-2]: fail-closed', depth: 0, state: 'pass' },
  ];
  assert.equal(checkTestEvents(both, [wr21, wr22]).ok, true);
  assert.equal(checkTestEvents([both[0]], [wr21, wr22]).ok, false);
  assert.equal(checkTestEvents([both[1]], [wr21, wr22]).ok, false);
  const staleChar = [
    { name: 'R2-Web [характеризация дефекта W-R2-1]: old', depth: 0, state: 'pass' },
    both[1],
  ];
  assert.equal(checkTestEvents(staleChar, [wr21, wr22]).ok, false);
});

test('проверка Playwright требует обязательные ID 5.1..5.8 и не допускает подмену произвольным сценарием', () => {
  const makeReport = (titles, statsOverrides = {}) => ({
    stats: { expected: titles.length, unexpected: 0, skipped: 0, flaky: 0, ...statsOverrides },
    suites: [{ specs: titles.map(title => ({ title, ok: true, tests: [{
      projectName: 'laptop', expectedStatus: 'passed', status: 'expected', results: [{ status: 'passed' }],
    }] })) }],
  });
  const base = ['5.1 tabs', '5.2 restart', '5.3a fresh', '5.3b stale', '5.4 profiles', '5.5 auth', '5.6 delete', '5.7 history', '5.8 search'];
  assert.equal(checkPlaywrightReport(makeReport(base)).ok, true);
  assert.deepEqual(checkPlaywrightReport(makeReport(base.slice(0, -1))).missingIds, ['5.8']);
  assert.equal(checkPlaywrightReport(makeReport([...base, '5.9 extra'])).ok, false);
  const expectedFailure = makeReport(base);
  const failed = expectedFailure.suites[0].specs[0].tests[0];
  failed.expectedStatus = 'failed';
  failed.results = [{ status: 'failed' }];
  assert.equal(checkPlaywrightReport(expectedFailure).ok, false);
  failed.expectedStatus = 'passed';
  assert.equal(checkPlaywrightReport(expectedFailure).ok, false);
  const duplicate = makeReport([...base.slice(0, -1), '5.4 5.5']);
  assert.equal(checkPlaywrightReport(duplicate).ok, false);
  const group = makeReport(['9.1 consent']);
  const projects = ['laptop', 'mobile-ios'];
  assert.equal(checkPlaywrightReport(group, ['9.1'], projects).ok, false);
  const runs = group.suites[0].specs[0].tests;
  group.stats.expected = 2;
  runs.push({ ...runs[0] });
  assert.equal(checkPlaywrightReport(group, ['9.1'], projects).ok, false);
  runs[1].projectName = 'mobile-ios';
  assert.equal(checkPlaywrightReport(group, ['9.1'], projects).ok, true);
  const substituted = ['5.1 tabs', '5.2 restart', '5.3a fresh', '5.3b stale', '5.4 profiles', '5.9 arbitrary', '5.6 delete', '5.7 history', '5.8 search'];
  const badSub = checkPlaywrightReport(makeReport(substituted));
  assert.equal(badSub.ok, false);
  assert.deepEqual(badSub.missingIds, ['5.5']);
  assert.equal(checkPlaywrightReport(makeReport(base, { flaky: 1 })).ok, false);
  assert.equal(checkPlaywrightReport(makeReport(base, { skipped: 1 })).ok, false);
});

test('pytest сохраняет исключённые и пропущенные сценарии и отбрасывает неполный отчёт', t => {
  const { dir } = tempStep(t);
  const file = join(dir, 'pytest.json');
  const counts = { passed: 7, failed: 0, error: 0, skipped: 3, deselected: 5, warnings: 2, xfailed: 0, xpassed: 0,
    q2Passed: 6, q2Missing: 0, q2Skipped: 0, q2Deselected: 0, q2Xfailed: 0, q2Xpassed: 0,
    moderationSkipped: 2, networkDeselected: 5 };
  writeFileSync(file, JSON.stringify(counts));
  assert.deepEqual(readBotCounts(file), counts);
  for (const invalid of [{}, { ...counts, passed: -1 }, { ...counts, skipped: '0' }, { ...counts, q2Missing: undefined }]) {
    writeFileSync(file, JSON.stringify(invalid));
    assert.throws(() => readBotCounts(file), /Неполная статистика/);
  }
  for (const field of ['q2Passed', 'q2Skipped', 'q2Deselected', 'q2Xfailed', 'q2Xpassed', 'networkDeselected']) {
    writeFileSync(file, JSON.stringify({ ...counts, [field]: 100 }));
    assert.throws(() => readBotCounts(file), /Несогласованные/);
  }
});
