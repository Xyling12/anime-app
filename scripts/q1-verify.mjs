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
 * Важно: все прежние характеризационные тесты Q1 (W-R2-1, W-R2-2, W-R2-3a, 5.3a, 5.5)
 * переведены в строгие регрессионные проверки Q2 и подтверждают исправность продукта.
 */

import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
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
export const snapshotCases = [
  ['q1-backup-restore-r1.test.js', 'R1 [интеграционный]: два синтетических снимка A и B'],
  ['q1-backup-restore-r1.test.js', 'Q2: снимок A с журналом B исключает удалённого'],
];
export const replayCases = [
  ['backup-integrity.test.js', 'Q2: строгий откат сверяет все слоты и владельцев'],
  ['backup-integrity.test.js', 'Q2: личная копия ключа проверяет три потока'],
  ['q2-deletion-replay.test.js', 'КП-1 (Q2-B3): fail-closed --restore'],
  ['q2-deletion-replay.test.js', 'КП-2 (Q2-B4a): DR restore pauses new registrations'],
  ['q2-deletion-replay.test.js', 'КП-2 (Q2-B4a): DR restore epoch u.tv invalidates'],
  ['q2-deletion-replay.test.js', 'Q2: удаление и повторное восстановление сохраняют второго владельца'],
  ['q2-deletion-replay.test.js', 'Q2: старый снимок не возвращает отозванный вход по QR'],
  ['q2-restore-startup.test.js', 'Q2: до сверки письменных отзывов строгий откат'],
  ['q2-restore-startup.test.js', 'Q2: отказ от уведомлений после снимка'],
  ['q2-restore-startup.test.js', 'Q2: письменная отвязка Telegram, VK или Яндекса'],
  ['q2-restore-startup.test.js', 'DR: шлюз не запускается между заменой users и replay'],
  ['q2-reconciliation-restore.test.js', 'Q2: повторное восстановление в чистый каталог сохраняет сверку привязок'],
  ['q2-reconciliation-restore.test.js', 'Q2: повреждённая отметка сверки в архиве останавливает проверку'],
];

export const r2Cases = [
  ['1', '^R2-Web 1\\.\\.2 '],
  ['3', '^R2-Web 3\\.\\.4 '],
  ['5', '^R2-Web 5\\.\\.6 '],
  ['7', '^R2-Web 7\\.\\.9 '],
  ['10', '^R2-Web 10\\.\\.11 '],
  ['chain', '^R2-Web \\[сквозной\\]'],
  ['wr21', '^R2-Web \\[регрессия W-R2-1\\]'],
  ['wr22', '^R2-Web \\[регрессия W-R2-2\\]'],
  ['q2w5', '^R2-Web \\[регрессия Q2-W5\\]'],
  ['q2session', '^R2-Web \\[регрессия Q2-session\\]'],
  ['q2switch', '^R2-Web \\[регрессия Q2-switch\\]'],
  ['q2limits', '^R2-Web \\[регрессия Q2-limits\\]'],
  ['static', '^R2-Web \\[статическая проверка\\]'],
];

export const metrikaUnitCases = [
  '^Q2-M1: opt-in consent blocks reachGoal',
  '^Q2-M1: Метрика считает поиск',
  '^Q2-M1: события поддержки',
  '^Q2: регистрация требует двух явных согласий',
  '^Q2: выход завершает ожидающий OAuth',
  '^Q2-M1: storage failure',
  '^Q2-M1: пропущенный отзыв и повторное согласие',
  '^Q2-M1: сбой записи номера повторного согласия',
  '^Q2: старое действие в Моём',
  '^Q2-M1: отзыв в соседней вкладке',
  '^Q2-M1: отзыв согласия при недоступных cookie',
  '^Q2: запоздалый ответ выхода или удаления',
  '^Q2: выход завершает локальную очистку после одновременного 401',
  '^Q2: операции смены сессии',
  '^Q2: синхронизация закрепляет владельца',
  '^Q2: синхронизация после импорта',
  '^Q2: экспорт коллекции и импорт Shikimori',
  '^Q2-M1: Metrika\\.tsx has no',
  '^Q2-T4: deleteAccount forwards deleteBotSubscriptions',
];

// На Windows несколько одновременных песочниц и Git Bash конкурируют за запуск
// процессов. Не меняем предел времени отдельного теста и состав проверок.
export function serverTestLimits(platform = process.platform, cores = availableParallelism()) {
  return platform === 'win32' ? ['--test-concurrency=' + Math.max(1, Math.min(4, cores - 1))] : [];
}

export function buildQ1Plan(opts = {}) {
  const ps = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass'];
  const matrix = ['mobile-small', 'mobile-ios', 'tablet', 'laptop', 'desktop-fhd'];
  const browserCheck = (name, spec, requiredIds, requiredProjects = matrix, grep) => ({
    name, cwd: webRoot, isBrowser: true, requiredIds, requiredProjects,
    skip: Boolean(opts.skipBrowser),
    skipReason: opts.skipBrowser ? 'отключено флагом --skip-browser' : undefined,
    envOverlay: { QA_OFFLINE: '1', QA_FRONT_PORT: '3105', QA_NEXT_PORT: '3106', QA_SANDBOX_PORT: '8199' },
    cmd: [process.execPath, 'scripts/qa-playwright.mjs', '--reporter=list,json', '--workers=1', '--retries=0',
      ...requiredProjects.map(project => '--project=' + project),
      ...(grep ? ['--grep', grep] : []),
      ...[spec].flat().map(file => 'e2e/' + file + '.spec.ts')],
  });
  const steps = [
    {
      name: 'pipeline-tests',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'scripts/q1-verify.test.mjs', 'scripts/security-check.test.mjs',
        ...(opts.skipBot ? [] : ['scripts/q2-bot-reports.test.mjs'])],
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
      name: 'keeper-contract',
      cwd: appRoot,
      cmd: [process.execPath, '--experimental-strip-types', '--test', 'scripts/qa-keeper-contract.test.mjs'],
    },
    {
      name: 'video-source-checks',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'scripts/qa-video.test.mjs', 'server/tests/qa-video.test.js',
        'server/tests/kodik-dubs.test.js', 'server/tests/kodik-decode.test.js', 'server/tests/q3-anilibria-find.test.js',
        'server/tests/bug-report-store.test.js', 'server/tests/playback-telemetry.test.js'],
    },
    {
      name: 'video-stream-errors',
      cwd: webRoot,
      cmd: [process.execPath, '--experimental-strip-types', '--test', 'scripts/player-stream-errors.test.mjs',
        'scripts/player-hls-recovery.test.mjs', 'scripts/player-source-revision.test.mjs',
        'scripts/player-ssr-availability.test.mjs', 'scripts/player-telemetry.test.mjs'],
    },
    {
      name: 'pre-commit-hooks',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'scripts/pre-commit-hook.test.mjs'],
    },
    {
      name: 'r1-backup-restore',
      requiredCases: snapshotCases,
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'server/tests/q1-backup-restore-r1.test.js',
        'server/tests/backup.test.js', 'server/tests/q2-backup-retention.test.js'],
    },
    {
      name: 'q2-deletion-replay',
      requiredCases: replayCases,
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'server/tests/q2-deletion-replay.test.js',
        'server/tests/backup-integrity.test.js', 'server/tests/q2-reconciliation-restore.test.js',
        'server/tests/q2-restore-startup.test.js', 'server/tests/ops-backup-drill.test.js',
        'server/tests/q2-recovery-delivery.test.js', 'server/tests/family-profile-conflict.test.js',
        'server/tests/moderation.test.js'],
    },
    {
      name: 'q2-retention-and-notices',
      cwd: appRoot,
      cmd: [process.execPath, '--test', 'scripts/q2-legal.test.mjs',
        'server/tests/q2-data-retention.test.js', 'server/tests/q2-report-retention.test.js'],
    },
    ...(opts.includeServerAll
      ? [
          {
            name: 'server-tests-all',
            requiredCases: [...snapshotCases, ...replayCases],
            cwd: appRoot,
            cmd: [process.execPath, '--test', ...serverTestLimits(), 'server/tests/*.test.js'],
          },
        ]
      : []),
    {
      name: 'q2-metrika-consent',
      expected: metrikaUnitCases,
      cwd: webRoot,
      cmd: [process.execPath, '--experimental-strip-types', '--test', 'scripts/q2-metrika-consent.test.mjs'],
    },
    {
      // Собственный loopback-стенд проверяет регистрацию настоящего SW. В общем
      // Playwright-стенде SW выключен, чтобы контролировать запросы к шлюзу.
      name: 'q2-service-worker',
      cwd: webRoot,
      skip: Boolean(opts.skipBrowser),
      skipReason: opts.skipBrowser ? 'отключено флагом --skip-browser' : undefined,
      expected: ['^Q2-SW1:', '^Q2-SW2:', '^Q2-SW3:', '^Q2-SW4:'],
      envOverlay: { QA_OFFLINE: '1' },
      cmd: [process.execPath, '--test', 'scripts/q2-service-worker.browser.mjs'],
    },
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
    browserCheck('r2-web-browser-e2e', '08-q1-r2-lifecycle', REQUIRED_R2_E2E_IDS, ['laptop', 'mobile-ios']),
    browserCheck('q2-metrika-browser-e2e', '09-q2-metrika-consent', ['9.1', '9.2', '9.3']),
    browserCheck('keeper-browser-e2e', '10-support-amount', ['10.1', '10.2']),
    browserCheck('vk-browser-e2e', '11-vk-local', ['11.1', '11.2'], ['laptop']),
    browserCheck('player-browser-e2e', '12-player-hold', ['12.1', '12.2', '12.3', '12.4', '12.5', '12.6'], ['laptop', 'mobile-small']),
    browserCheck('auth-consent-browser-e2e', '13-auth-consent', ['13.1']),
    browserCheck('profile-browser-e2e', ['14-profile-operations', '17-logout-sync'], ['14.1', '17.1', '17.2'], ['laptop', 'mobile-small']),
    browserCheck('collection-browser-e2e', ['05-plus-support-wave3', '15-q2-cross-client-sync'],
      ['14.2', '14.3'], ['laptop', 'mobile-small'], '14[.][23] '),
    browserCheck('kodik-browser-e2e', ['15-kodik-retry', '16-player-start'], ['15.1', '15.2', '15.3', '16.1', '16.2', '16.3', '16.4'], ['laptop', 'mobile-small']),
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
      if (/^(?:\.tmp-q1-|playwright-tmp-|q2-h1-precommit-)/.test(entry)) {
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

export function checkTestEvents(events, expected = [], requiredCases = []) {
  const tests = events.filter(row => !row.fileOnly);
  const names = tests.filter(row => row.depth === 0 && row.state === 'pass').map(row => row.name);
  const counts = {
    pass: tests.filter(row => row.state === 'pass').length,
    fail: tests.filter(row => row.state === 'fail').length,
    skip: tests.filter(row => row.state === 'skip').length,
    topLevel: names.length,
  };
  const missing = expected.filter(pattern => names.filter(n => new RegExp(pattern).test(n)).length !== 1);
  for (const [file, prefix] of requiredCases) {
    const matches = tests.filter(row => row.depth === 0 && row.state === 'pass' &&
      row.location?.startsWith(file + ':') && row.name.startsWith(prefix));
    if (matches.length !== 1) missing.push(file + ' — ' + prefix);
  }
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

export const REQUIRED_R2_E2E_IDS = Object.freeze(['5.1', '5.2', '5.3a', '5.3b', '5.4', '5.5', '5.6', '5.7', '5.8']);

export function checkPlaywrightReport(report, requiredIds = REQUIRED_R2_E2E_IDS, projects = ['laptop']) {
  const stats = report?.stats || {};
  const pending = new Map(requiredIds.map(id => [id, new Set(projects)]));
  let valid = requiredIds.length > 0 && projects.length > 0;
  let passed = 0;
  const walk = (suite) => {
    if (!suite || typeof suite !== 'object') return;
    for (const spec of suite.specs || []) {
      const tests = Array.isArray(spec.tests) ? spec.tests : [];
      const id = String(spec.title || '').trim().split(/\s+/, 1)[0];
      if (!spec.ok || !tests.length) valid = false;
      for (const t of tests) {
        if (t.status !== 'expected' || t.expectedStatus !== 'passed' ||
            t.results?.length !== 1 || t.results[0]?.status !== 'passed' ||
            !pending.get(id)?.delete(t.projectName)) {
          valid = false;
          continue;
        }
        passed++;
      }
    }
    for (const child of suite.suites || []) walk(child);
  };
  for (const suite of report?.suites || []) walk(suite);
  const missingIds = requiredIds.filter(id => pending.get(id).size > 0);
  const ok = valid && stats.expected === passed && passed === requiredIds.length * projects.length &&
    stats.unexpected === 0 && stats.skipped === 0 && stats.flaky === 0 &&
    missingIds.length === 0;
  return {
    tests: { pass: passed, fail: stats.unexpected ?? 0, skip: stats.skipped ?? 0, flaky: stats.flaky ?? 0 },
    missingIds,
    ok,
  };
}

export function readBotCounts(file) {
  const counts = JSON.parse(readFileSync(file, 'utf8'));
  const keys = ['passed', 'failed', 'error', 'skipped', 'deselected', 'warnings', 'xfailed', 'xpassed',
    'q2Passed', 'q2Missing', 'q2Skipped', 'q2Deselected', 'q2Xfailed', 'q2Xpassed',
    'moderationSkipped', 'networkDeselected'];
  if (keys.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0)) {
    throw new Error('Неполная статистика pytest');
  }
  if (counts.q2Passed > counts.passed || counts.q2Skipped + counts.moderationSkipped > counts.skipped ||
      counts.q2Deselected > counts.deselected || counts.networkDeselected > counts.deselected ||
      counts.q2Xfailed > counts.xfailed || counts.q2Xpassed > counts.xpassed) {
    throw new Error('Несогласованные счётчики pytest');
  }
  return Object.fromEntries(keys.map(key => [key, counts[key]]));
}

export function runCheckedStep(step, baseEnv, tmpDir) {
  const [bin, ...args] = step.cmd;
  const log = join(tmpDir, step.name + '.network');
  const results = join(tmpDir, step.name + '.events');
  const env = { ...baseEnv, ...step.envOverlay, Q1_NETWORK_LOG: log };
  const nodeTests = args.includes('--test');
  const browser = Boolean(step.isBrowser) || step.name === 'r2-web-browser-e2e' || step.name === 'q2-metrika-browser-e2e';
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
  if (bot && (!row.tests.q2Passed || row.tests.q2Missing || row.tests.q2Skipped ||
      row.tests.q2Deselected || row.tests.q2Xfailed || row.tests.q2Xpassed)) {
    return fail('не все обязательные проверки данных ботов Q2 выполнены');
  }
  if (row.code !== 0) {
    if (browser && existsSync(results)) {
      try {
        // Отчёт Playwright удаляется после прогона. Сохраняем только метки из плана,
        // без текстов ошибок, параметров страниц, названий и путей на машине.
        const failed = [];
        const visit = suite => {
          for (const spec of suite.specs || []) {
            const id = String(spec.title || '').trim().split(/\s+/, 1)[0];
            if (!step.requiredIds?.includes(id)) continue;
            for (const t of spec.tests || []) {
              if (t.status === 'expected' || !step.requiredProjects?.includes(t.projectName)) continue;
              const line = t.results?.find(r => r.status !== 'passed')?.error?.location?.line;
              failed.push(id + '@' + t.projectName + (Number.isSafeInteger(line) && line > 0 ? ':' + line : ''));
            }
          }
          for (const child of suite.suites || []) visit(child);
        };
        visit(JSON.parse(readFileSync(results, 'utf8')));
        if (failed.length) return fail('ошибка браузера — ' + failed.slice(0, 8).join(', '));
      } catch {
        return fail('команда завершилась с ошибкой, отчёт браузера неполный');
      }
    }
    if (nodeTests && existsSync(results)) {
      try {
        const events = readFileSync(results, 'utf8').trim().split(/\r?\n/).map(s => JSON.parse(s));
        row.tests = checkTestEvents(events).counts;
        const failed = events.filter(e => e.state === 'fail' && /^[\w.-]+\.test\.[cm]?js:\d+$/.test(e.location));
        if (failed.length) return fail('не пройдены тесты — ' + failed.slice(0, 8).map(e => e.location).join(', '));
      } catch {
        return fail('команда завершилась с ошибкой, отчёт тестов неполный');
      }
    }
    return fail('команда завершилась с ошибкой');
  }
  if (bot ? !network.python : !network.nodes) return fail('не подтверждена загрузка локального сетевого фильтра');
  if ((browser || step.name === 'r1-backup-restore' || step.name === 'r2-web-full') && !network.gateways) {
    return fail('нет подтверждения изоляции шлюза');
  }
  try {
    if (nodeTests) {
      const events = readFileSync(results, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
      const check = checkTestEvents(events, step.expected, step.requiredCases);
      row.tests = check.counts;
      if (!check.ok) return fail('нет ожидаемого пройденного теста или есть пропуск — ' + check.missing.join(', '));
    }
    if (browser) {
      const report = JSON.parse(readFileSync(results, 'utf8'));
      const pw = checkPlaywrightReport(report, step.requiredIds || REQUIRED_R2_E2E_IDS, step.requiredProjects);
      row.tests = pw.tests;
      if (!pw.ok) {
        const extra = pw.missingIds.length ? ` (пропущены обязательные ID: ${pw.missingIds.join(', ')})` : '';
        return fail('ожидаются стабильные обязательные браузерные сценарии без пропусков' + extra);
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
      note: 'Все 5 характеризационных тестов Q1 (W-R2-1, W-R2-2, W-R2-3a, 5.3a, 5.5) инвертированы в строгие регрессии Q2.',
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
