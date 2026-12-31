import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Подменяем обе внешние команды внутри дочернего PowerShell. Тест никогда
// не обращается к реестру пакетов или узлам, даже при регрессии -Offline.
function check(flags, { offline = false, report = '', exit = 1 } = {}) {
  const command = [
    'function pnpm.cmd { Write-Host "MOCK_PNPM"; $global:LASTEXITCODE = ' + exit + '; $env:QA_TEST_REPORT }',
    'function ssh { Write-Host "MOCK_SSH"; throw "network forbidden" }',
    '& ./scripts/security-check.ps1 -Strict ' + flags,
    'exit $LASTEXITCODE',
  ].join('; ');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-Command', command], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...process.env, QA_OFFLINE: offline ? '1' : '0', QA_TEST_REPORT: report },
  });
  assert.ifError(result.error);
  const text = result.stdout + result.stderr;
  assert.equal(text.includes('MOCK_SSH'), false);
  assert.equal(text.includes('PRIVATE_TEST_DETAIL'), false);
  return { code: result.status, audit: text.includes('MOCK_PNPM'), skipped: text.includes('[SKIP] pnpm audit'),
    unavailable: text.includes('audit_unavailable') };
}

const windows = { skip: process.platform !== 'win32' };
test('Q2: -Offline и QA_OFFLINE запрещают сетевые команды, пропуск аудита виден', windows, () => {
  for (const [flags, offline] of [['-Offline', false], ['', true]]) {
    assert.deepEqual(check(flags, { offline }), { code: 0, audit: false, skipped: true, unavailable: false });
    assert.deepEqual(check(flags + ' -RemoteStat', { offline }),
      { code: 2, audit: false, skipped: false, unavailable: false });
  }
});

test('Q2: пустой, неполный или неуспешный ответ pnpm не подтверждает проверку', windows, () => {
  const report = JSON.stringify({ metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0 } } });
  for (const input of ['', 'PRIVATE_TEST_DETAIL', '{"metadata":{"vulnerabilities":{"high":0}}}', report]) {
    assert.deepEqual(check('', { report: input }), { code: 1, audit: true, skipped: false, unavailable: true });
  }
  assert.deepEqual(check('', { report, exit: 0 }), { code: 0, audit: true, skipped: false, unavailable: false });
  assert.deepEqual(check('', { report: report.replace('"high":0', '"high":1') }),
    { code: 1, audit: true, skipped: false, unavailable: false });
});
