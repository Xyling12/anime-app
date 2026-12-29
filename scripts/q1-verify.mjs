#!/usr/bin/env node
/**
 * Единый локальный прогон проверок первого этапа Q1 (без APK, Gradle и рабочих серверов).
 *
 * Последовательно проверяет:
 *  1) тесты и запуск инвентаризации + межрепозиторных ссылок (quality-inventory);
 *  2) двухснимочный тест резервирования и восстановления R1 (q1-backup-restore-r1.test.js);
 *  3) полный набор Web R2 и каждый самостоятельный сценарий отдельно;
 *  4) локальные проверки Web (ESLint + TypeScript);
 *  5) браузерные E2E Playwright в офлайн-режиме (QA_OFFLINE=1, без внешних запросов);
 *  6) чистоту временных каталогов на диске E:.
 *
 * Важно: характеризационные тесты известных дефектов Q1 (W-R2-1, W-R2-2, W-R2-3a, 5.3a)
 * подтверждают воспроизводимость дефекта, а НЕ исправность продукта.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const appRoot = resolve(dirname(script), '..');
const workspaceRoot = dirname(appRoot);
const webRoot = join(workspaceRoot, 'anipulse-web');
const botRoot = join(workspaceRoot, 'AnimuPuls_TG');
const reportsRoot = join(appRoot, 'qa-report', 'q1-runs');

export function parseQ1Args(argv) {
  const opts = { skipBrowser: false, skipBot: false, includeServerAll: false };
  for (const arg of argv) {
    if (arg === '--skip-browser') opts.skipBrowser = true;
    else if (arg === '--skip-bot') opts.skipBot = true;
    else if (arg === '--all-server') opts.includeServerAll = true;
    else throw new Error(`Неизвестный аргумент q1-verify: ${arg}`);
  }
  return opts;
}

// Независимый контракт — изменение заголовка или исчезновение теста требует явного пересмотра.
export const r2Cases = [
  ['1', '^R2-Web 1\\.\\.2 '],
  ['3', '^R2-Web 3\\.\\.4 '],
  ['5', '^R2-Web 5\\.\\.6 '],
  ['7', '^R2-Web 7\\.\\.9 '],
  ['10', '^R2-Web 10\\.\\.11 '],
  ['chain', '^R2-Web \\[сквозной\\]'],
  ['wr21', '^R2-Web \\[характеризация дефекта W-R2-1\\]'],
  ['wr22', '^R2-Web \\[характеризация дефекта W-R2-2\\]'],
  ['static', '^R2-Web \\[статическая проверка\\]'],
];

export function buildQ1Plan(opts = {}) {
  const ps = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass'];
  const steps = [
    {
      name: 'pipeline-tests',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'scripts/q1-verify.test.mjs'],
    },
    {
      name: 'inventory-tests',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'scripts/quality-inventory.test.mjs'],
    },
    {
      name: 'inventory-and-links',
      cwd: appRoot,
      cmd: [process.execPath, 'scripts/quality-inventory.mjs'],
    },
    {
      name: 'r1-backup-restore',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'server/tests/q1-backup-restore-r1.test.js'],
    },
    ...(opts.includeServerAll
      ? [
          {
            name: 'server-tests-all',
            cwd: appRoot,
            cmd: [process.execPath, '--test', 'server/tests/*.test.js'],
          },
        ]
      : []),
    {
      name: 'r2-web-full',
      expected: r2Cases.map(([, pattern]) => pattern),
      cwd: webRoot,
      cmd: [process.execPath, '--experimental-strip-types', '--test', 'scripts/q1-account-lifecycle-r2.test.mjs'],
    },
    ...r2Cases.map(([id, pattern]) => ({
      name: 'r2-web-solo-' + id,
      expected: [pattern],
      cwd: webRoot,
      cmd: [process.execPath, '--experimental-strip-types', '--test', '--test-timeout=20000',
        '--test-name-pattern=' + pattern, 'scripts/q1-account-lifecycle-r2.test.mjs'],
    })),
    {
      name: 'web-lint-typecheck',
      cwd: webRoot,
      cmd: [...ps, '-Command', 'pnpm.cmd run check; exit $LASTEXITCODE'],
    },
    {
      name: 'r2-web-browser-e2e',
      cwd: webRoot,
      skip: Boolean(opts.skipBrowser),
      skipReason: opts.skipBrowser ? 'отключено флагом --skip-browser' : undefined,
      envOverlay: {
        QA_OFFLINE: '1',
        QA_FRONT_PORT: '3105',
        QA_NEXT_PORT: '3106',
        QA_SANDBOX_PORT: '8199',
      },
      cmd: [process.execPath, 'scripts/qa-playwright.mjs', '--reporter=list,json', '--project=laptop', 'e2e/08-q1-r2-lifecycle.spec.ts'],
    },
    {
      name: 'bot-preflight-offline',
      cwd: botRoot,
      skip: Boolean(opts.skipBot),
      skipReason: opts.skipBot ? 'отключено флагом --skip-bot' : undefined,
      cmd: [...ps, '-File', join(botRoot, 'scripts', 'preflight.ps1'), '-StrictUx', '-StrictVk'],
    },
  ];
  return steps;
}

export function executeQ1Plan(steps, runStep, saveReport) {
  const results = steps.map((s) => ({
    name: s.name,
    state: s.skip ? 'SKIP' : 'PENDING',
    ...(s.skipReason ? { reason: s.skipReason } : {}),
  }));
  let failed = false;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const row = results[i];
    if (step.skip) {
      saveReport(results);
      continue;
    }
    row.state = 'RUNNING';
    saveReport(results);
    const startMs = Date.now();
    const outcome = runStep(step);
    const code = typeof outcome === 'number' ? outcome : outcome.code;
    if (typeof outcome === 'object') Object.assign(row, outcome);
    row.durationMs = Date.now() - startMs;
    row.code = code;
    row.state = code === 0 ? 'PASS' : 'FAIL';
    saveReport(results);
    if (code !== 0) {
      failed = true;
      for (let j = i + 1; j < steps.length; j += 1) {
        if (results[j].state === 'PENDING') {
          results[j].state = 'SKIP';
          results[j].reason = `остановлено после сбоя ${step.name}`;
        }
      }
      saveReport(results);
      return { exitCode: 1, results };
    }
  }
  return { exitCode: failed ? 1 : 0, results };
}

function findLeftoverTempDirs(dirs) {
  const leftovers = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (/^(?:\.tmp-q1-|playwright-tmp-)/.test(entry)) {
        leftovers.push(join(dir, entry));
      }
    }
  }
  return leftovers;
}

function gitHead(cwd) {
  const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true });
  return res.status === 0 ? res.stdout.trim() : 'unknown';
}

export function checkTestEvents(events, expected = []) {
  const tests = events.filter(row => !row.fileOnly);
  const names = tests.filter(row => row.depth === 0 && row.state === 'pass').map(row => row.name);
  const counts = {
    pass: tests.filter(row => row.state === 'pass').length,
    fail: tests.filter(row => row.state === 'fail').length,
    skip: tests.filter(row => row.state === 'skip').length,
    topLevel: names.length,
  };
  const missing = expected.filter(pattern => names.filter(n => new RegExp(pattern).test(n)).length !== 1);
  const ok = counts.pass > 0 && !counts.fail && !counts.skip && !missing.length &&
    !(expected.length === 1 && names.length !== 1);
  return { counts, ok, missing };
}

export function networkSummary(lines) {
  const events = lines.split(/\r?\n/).filter(Boolean);
  return {
    blocked: events.filter(e => e.startsWith('blocked-')).length,
    nodes: events.filter(e => e === 'node').length,
    python: events.filter(e => e === 'python').length,
    gateways: events.filter(e => e === 'gateway').length,
    catalogFixtures: events.filter(e => e === 'catalog-fixture').length,
    relayFixtures: events.filter(e => e === 'relay-fixture').length,
  };
}

export function webBuildState(cwd) {
  const marker = join(cwd, '.next', 'BUILD_ID');
  const src = join(cwd, 'src');
  if (!existsSync(marker) || !readFileSync(marker, 'utf8').trim()) return 'missing';
  const builtAt = statSync(marker).mtimeMs;
  const files = readdirSync(src, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  if (!files.length) return 'no-sources';
  return files.some(file => statSync(join(file.parentPath, file.name)).mtimeMs > builtAt) ? 'stale' : 'current';
}

export function readBotCounts(file) {
  const counts = JSON.parse(readFileSync(file, 'utf8'));
  const keys = ['passed', 'failed', 'error', 'skipped', 'deselected', 'warnings', 'xfailed', 'xpassed'];
  if (keys.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0)) {
    throw new Error('Неполная статистика pytest');
  }
  return Object.fromEntries(keys.map(key => [key, counts[key]]));
}

export function runCheckedStep(step, baseEnv, tmpDir) {
  const [bin, ...args] = step.cmd;
  const log = join(tmpDir, step.name + '.network');
  const results = join(tmpDir, step.name + '.events');
  const env = { ...baseEnv, ...step.envOverlay, Q1_NETWORK_LOG: log };
  const nodeTests = args.includes('--test');
  const browser = step.name === 'r2-web-browser-e2e';
  const bot = step.name === 'bot-preflight-offline';
  if (nodeTests) {
    args.unshift('--test-reporter=' + new URL('./q1-events.mjs', import.meta.url).href,
      '--test-reporter-destination=' + results);
  }
  if (bot) {
    env.PYTEST_PLUGINS = 'q1_pytest_counts';
    env.Q1_PYTEST_REPORT = results;
  }
  if (browser) {
    let build;
    try {
      build = webBuildState(step.cwd);
    } catch {
      build = 'unreadable';
    }
    if (build !== 'current') {
      return { code: 1, build, reason: 'нет пригодной сборки Web для текущего src — ' + build };
    }
    env.PLAYWRIGHT_JSON_OUTPUT_FILE = results;
    delete env.QA_NO_WEBSERVER;
    delete env.QA_BASE_URL;
  }

  const child = spawnSync(bin, args, {
    cwd: step.cwd, env, stdio: 'inherit', windowsHide: true,
  });
  const network = networkSummary(existsSync(log) ? readFileSync(log, 'utf8') : '');
  const row = { code: child.status ?? 1, network };
  const fail = reason => ({ ...row, code: 1, reason });
  if (browser) row.build = 'current';
  if (bot && existsSync(results)) {
    try {
      row.tests = readBotCounts(results);
    } catch {
      return fail('неполный отчёт pytest текущего запуска');
    }
  }
  if (network.blocked) return fail('заблокированы внешние обращения — ' + network.blocked);
  if (bot && (!row.tests?.passed || row.tests.failed || row.tests.error)) {
    return fail('нет успешного прогона pytest в текущем шаге');
  }
  if (row.code !== 0) return fail('команда завершилась с ошибкой');
  if (bot ? !network.python : !network.nodes) return fail('не подтверждена загрузка локального сетевого фильтра');
  if ((browser || step.name === 'r1-backup-restore' || step.name === 'r2-web-full') && !network.gateways) {
    return fail('нет подтверждения изоляции шлюза');
  }
  try {
    if (nodeTests) {
      const events = readFileSync(results, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
      const check = checkTestEvents(events, step.expected);
      row.tests = check.counts;
      if (!check.ok) return fail('нет ожидаемого пройденного теста или есть пропуск — ' + check.missing.join(', '));
    }
    if (browser) {
      const { stats } = JSON.parse(readFileSync(results, 'utf8'));
      row.tests = { pass: stats.expected, fail: stats.unexpected, skip: stats.skipped, flaky: stats.flaky };
      if (stats.expected !== 6 || stats.unexpected || stats.skipped || stats.flaky) {
        return fail('ожидаются шесть стабильных браузерных сценариев без пропусков');
      }
    }
  } catch {
    return fail('нет читаемого отчёта текущего запуска');
  }
  return row;
}

function main() {
  const opts = parseQ1Args(process.argv.slice(2));
  const steps = buildQ1Plan(opts);
  const startedAt = new Date().toISOString();
  mkdirSync(reportsRoot, { recursive: true });
  const runDir = mkdtempSync(join(reportsRoot, startedAt.replace(/[:.]/g, '-') + '-'));
  const reportFile = join(runDir, 'result.json');
  const tmpDir = join(runDir, 'tmp');
  mkdirSync(tmpDir, { recursive: true });

  const repos = [
    { name: 'anime-app', head: gitHead(appRoot) },
    { name: 'anipulse-web', head: gitHead(webRoot) },
    { name: 'AnimuPuls_TG', head: gitHead(botRoot) },
  ];

  const baseEnv = {
    ...process.env,
    TEMP: tmpDir,
    TMP: tmpDir,
    TMPDIR: tmpDir,
    NEXT_TELEMETRY_DISABLED: '1',
    npm_config_offline: 'true',
    COREPACK_ENABLE_NETWORK: '0',
    PYTHONUTF8: '1',
    PYTHONPATH: [join(appRoot, 'scripts', 'q1-python'), process.env.PYTHONPATH].filter(Boolean).join(delimiter),
    NODE_OPTIONS: '--require="' + join(appRoot, 'scripts', 'q1-local.cjs').replaceAll('\\', '/') + '"',
    PYTHONPYCACHEPREFIX: join(tmpDir, 'pycache'),
    PYTEST_ADDOPTS: '-p no:cacheprovider',
  };

  let finalReport = null;
  const saveReport = (results, extra = {}) => {
    finalReport = {
      startedAt,
      repos,
      note: 'Характеризационные тесты (W-R2-1, W-R2-2, W-R2-3a, 5.3a) подтверждают воспроизводимость дефектов Q1 и не доказывают исправность продукта.',
      results,
      ...extra,
    };
    writeFileSync(reportFile, JSON.stringify(finalReport, null, 2) + '\n');
  };

  console.log('Отчёт Q1:', reportFile);
  let exitCode = 1;
  let results = [];
  try {
    const execRes = executeQ1Plan(
      steps,
      (step) => {
        console.log(`\n=== [${step.name}] ===`);
        return runCheckedStep(step, baseEnv, tmpDir);
      },
      saveReport,
    );
    exitCode = execRes.exitCode;
    results = execRes.results;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }

  const leftovers = findLeftoverTempDirs([join(appRoot, 'qa-report'), join(webRoot, 'qa-report')]);
  const finishedAt = new Date().toISOString();
  const cleanupOk = leftovers.length === 0 && !existsSync(tmpDir);
  if (!cleanupOk) exitCode = 1;

  saveReport(results, {
    finishedAt,
    cleanupOk,
    leftoverTempDirs: leftovers,
    summary: {
      pass: results.filter((r) => r.state === 'PASS').length,
      fail: results.filter((r) => r.state === 'FAIL').length,
      skip: results.filter((r) => r.state === 'SKIP').length,
    },
  });

  console.log('\n=== Итог q1-verify ===');
  for (const r of results) {
    const dur = typeof r.durationMs === 'number' ? ` (${r.durationMs} ms)` : '';
    const why = r.reason ? ` — ${r.reason}` : '';
    console.log(`  [${r.state}] ${r.name}${dur}${why}`);
  }
  console.log(`  [${cleanupOk ? 'PASS' : 'FAIL'}] cleanup-temp-dirs (leftovers=${leftovers.length})`);
  return exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
