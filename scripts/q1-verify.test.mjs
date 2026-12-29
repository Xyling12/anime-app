import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildQ1Plan, executeQ1Plan, parseQ1Args, runCheckedStep, checkTestEvents, webBuildState, readBotCounts } from './q1-verify.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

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
  assert.ok(steps.some((s) => s.name === 'r1-backup-restore'));
  assert.ok(steps.some((s) => s.name === 'r2-web-solo-10'));
  const browserStep = steps.find((s) => s.name === 'r2-web-browser-e2e');
  assert.equal(browserStep?.envOverlay?.QA_OFFLINE, '1');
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
  assert.equal(ran.includes('bot-preflight-offline'), false);
  assert.equal(results.find((r) => r.name === 'r2-web-browser-e2e')?.state, 'SKIP');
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

test('pytest сохраняет исключённые и пропущенные сценарии и отбрасывает неполный отчёт', t => {
  const { dir } = tempStep(t);
  const file = join(dir, 'pytest.json');
  const counts = { passed: 7, failed: 0, error: 0, skipped: 3, deselected: 5, warnings: 2, xfailed: 0, xpassed: 0 };
  writeFileSync(file, JSON.stringify(counts));
  assert.deepEqual(readBotCounts(file), counts);
  for (const invalid of [{}, { ...counts, passed: -1 }, { ...counts, skipped: '0' }]) {
    writeFileSync(file, JSON.stringify(invalid));
    assert.throws(() => readBotCounts(file), /Неполная статистика/);
  }
});
