// Ежемесячное учение без рабочих данных и без зависимостей соседних репозиториев.
import { spawnSync } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildQ1Plan, checkTestEvents, replayCases, serverTestLimits, snapshotCases } from './q1-verify.mjs';

export function drillFiles(plan = buildQ1Plan()) {
  const files = [];
  for (const name of ['r1-backup-restore', 'q2-deletion-replay', 'q2-retention-and-notices']) {
    const step = plan.find(s => s.name === name);
    // Рендер текстов требует соседнего сайта. В CI есть только серверный репозиторий.
    const tests = step?.cmd.slice(2).filter(s => s !== 'scripts/q2-legal.test.mjs');
    if (!tests?.length || step.skip || step.cmd[1] !== '--test' ||
        tests.some(s => !/^server\/tests\/[\w.-]+\.test\.js$/.test(s))) {
      throw new Error('Неполная группа ' + name);
    }
    files.push(...tests);
  }
  // Минимум учения проверяем и в автономном CI, где тесты самого конвейера не запускаются.
  const unique = new Set(files);
  for (const name of ['q1-backup-restore-r1', 'backup', 'backup-integrity', 'ops-backup-drill',
    'q2-deletion-replay', 'q2-data-retention', 'q2-report-retention', 'q2-backup-retention',
    'q2-recovery-delivery', 'q2-restore-startup', 'q2-reconciliation-restore',
    'family-profile-conflict', 'moderation']) {
    if (!unique.has('server/tests/' + name + '.test.js')) throw new Error('Нет обязательного файла ' + name);
  }
  return [...unique];
}

export function checkDrill(events, files) {
  const { counts, ok, missing: absent } = checkTestEvents(events, [], [...snapshotCases, ...replayCases]);
  const passed = new Set(events.filter(e => !e.fileOnly && e.depth === 0 && e.state === 'pass')
    .map(e => e.location?.split(':')[0]));
  const missing = files.filter(f => !passed.has(basename(f))).length;
  return { ...counts, missing, absent: absent.length, ok: ok && missing === 0 };
}

function run() {
  const all = process.argv[2] === '--all-server';
  if (process.argv.length !== (all ? 3 : 2)) throw new Error('Неизвестный режим проверки');
  const files = drillFiles();
  const child = spawnSync(process.execPath, [
    '--require', './scripts/q1-local.cjs', '--test', ...(all ? serverTestLimits() : ['--test-concurrency=1']),
    '--test-reporter=' + new URL('./q1-events.mjs', import.meta.url).href,
    ...(all ? ['server/tests/*.test.js'] : files),
  ], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, QA_OFFLINE: '1' },
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const events = child.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const result = checkDrill(events, files);
  console.log(`Обязательных файлов ${files.length}, без подтверждения ${result.missing}, расхождений по обязательным сценариям ${result.absent}, пройдено ${result.pass}, ошибок ${result.fail}, пропущено ${result.skip}`);
  if (!result.ok || child.status !== 0) {
    const failed = events.filter(e => e.state !== 'pass' && /^[\w.-]+\.test\.js:\d+$/.test(e.location));
    for (const { location } of failed.slice(0, 12)) console.error(location);
  }
  return child.status === 0 && result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run();
  } catch {
    console.error('Нет полного отчёта об учебном восстановлении');
    process.exitCode = 1;
  }
}
