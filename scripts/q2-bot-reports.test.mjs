import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCheckedStep } from './q1-verify.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const python = resolve(root, '../AnimuPuls_TG/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

test('Боты Q2 · успешный код pytest не скрывает пропуск доставки, отзыва или проверки журналов', t => {
  const parent = join(root, 'qa-report');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, '.tmp-q2-pytest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tests = join(dir, 'tests');
  mkdirSync(tests);
  const env = {
    ...process.env, PYTHONPATH: join(root, 'scripts', 'q1-python'),
    PYTEST_ADDOPTS: '-p no:cacheprovider', PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1',
    PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1',
  };
  const create = (file, body) => writeFileSync(join(tests, file), 'import pytest\n' + body + '\n');
  create('test_revocation_sync.py', 'def test_pending_revocation_clear_manual_subs_false_vs_true(): pass');
  create('test_q2_queued_delivery.py', 'def test_delivery_transport_posts_only_pair_and_denies_during_restore(): pass');
  const forum = [
    'test_moderation_and_private_search_do_not_log_message_or_query',
    'test_moderation_checks_role_only_for_violations',
    'test_moderation_respects_member_status',
    'test_moderation_requires_confirmed_sender',
    'test_forum_handlers_ignore_unconfigured_or_other_chat',
  ];
  const handler = 'test_forum_scope_with_real_update';
  const createForum = omitted => {
    create('test_cleanup.py', omitted === handler ? '' : 'def ' + handler + '(): pass');
    create('test_tg_revocation_privacy.py',
      '@pytest.mark.parametrize("case", ["private-detail"])\ndef test_invalid_push_state_holds_ack_until_repaired(case): pass\n' +
      forum.filter(name => name !== omitted).map(name => 'def ' + name + '(): pass\n').join(''));
  };
  createForum();
  create('test_vk_log_privacy.py', 'def test_pushes_never_log_raw_errors_or_recipient(): pass');
  create('test_plus_bridge.py', 'def test_sync_plus_state_job_revokes_tag_and_stops_pushes_on_expiry(): pass');
  create('test_moderation.py', 'def test_false_positives_avoided(): pytest.skip("private-detail")');
  create('test_sources.py', '@pytest.mark.network\ndef test_external(): pytest.fail()');

  const step = { name: 'bot-preflight-offline', cwd: dir, cmd: [python, '-m', 'pytest', '-q', '-m', 'not network', 'tests'] };
  const delivery = 'def test_encrypted_delivery_checks_both_files_then_sends_unsub_first(): pass';
  const recovery = [
    'test_offline_bot_check_uses_only_selected_volume',
    'test_offline_bot_check_cli_rehearses_late_unsubscribe',
    'test_offline_bot_check_rejects_unsafe_workspace',
    'test_offline_bot_check_windows_volume_types',
    'test_kp4_full_de_destruction_external_recovery_and_late_unsub_fail_closed',
    'test_replay_applies_post_snapshot_unsubs_and_preserves_resubscribed',
    'test_restore_cli_verifies_floors_and_preserves_journal_across_two_recoveries',
    'test_ttl_boundaries_utc_recovery_and_dedup',
  ];
  for (const [label, body, expected] of [
    ['полный набор', delivery, {}],
    ['удаление обязательного теста', '', { q2Missing: 1 }],
    ['пропуск', '@pytest.mark.skip(reason="private-detail")\n' + delivery, { q2Skipped: 1 }],
    ['сетевой фильтр', '@pytest.mark.network\n' + delivery, { q2Deselected: 1 }],
    ['другой тест той же группы', delivery + '\ndef test_extra(): pytest.skip()', { q2Skipped: 1 }],
    ['ожидаемый сбой', '@pytest.mark.xfail\n' + delivery.replace('pass', 'pytest.fail()'), { q2Xfailed: 1 }],
    ['неожиданный успех', '@pytest.mark.xfail\n' + delivery, { q2Xpassed: 1 }],
  ]) {
    create('test_bot_backup_and_ttl.py', recovery.map(name => 'def ' + name + '(): pass\n').join('') + body);
    const row = runCheckedStep(step, env, dir);
    const report = readFileSync(join(dir, step.name + '.events'), 'utf8');
    assert.ok(!report.includes('private-detail') && !report.includes('.py'), label);
    assert.equal(row.code, Object.keys(expected).length ? 1 : 0, label);
    if (row.code) assert.match(row.reason, /Q2/, label);
    assert.equal(row.tests.moderationSkipped, 1, label);
    assert.equal(row.tests.networkDeselected, 1 + (expected.q2Deselected || 0), label);
    for (const [key, count] of Object.entries(expected)) assert.equal(row.tests[key], count, label);
  }
  // Общий preflight вызывает pytest напрямую, без проверки отчёта в Node.
  for (const omitted of [null, ...recovery, ...forum, handler]) {
    createForum(omitted);
    const body = recovery.filter(name => name !== omitted).map(name => 'def ' + name + '(): pass\n').join('');
    create('test_bot_backup_and_ttl.py', body + delivery);
    const child = spawnSync(python, ['-m', 'pytest', '-p', 'q1_pytest_counts', '-q', '-m', 'not network', 'tests'],
      { cwd: dir, env, windowsHide: true, encoding: 'utf8' });
    assert.equal(child.status, omitted ? 1 : 0);
    assert.ok(child.stdout.includes('missing=' + (omitted ? 1 : 0)));
  }
});
