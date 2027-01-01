"""Сохраняем итоговые счётчики только для локального шага проверки ботов."""
import json
import os
from pathlib import Path


# Доставка сама по себе не подтверждает восстановление или применение отписок.
REQUIRED_Q2 = {
    "test_bot_backup_and_ttl.py": {
        "test_offline_bot_check_uses_only_selected_volume",
        "test_offline_bot_check_cli_rehearses_late_unsubscribe",
        "test_offline_bot_check_rejects_unsafe_workspace",
        "test_offline_bot_check_windows_volume_types",
        "test_encrypted_delivery_checks_both_files_then_sends_unsub_first",
        "test_kp4_full_de_destruction_external_recovery_and_late_unsub_fail_closed",
        "test_replay_applies_post_snapshot_unsubs_and_preserves_resubscribed",
        "test_restore_cli_verifies_floors_and_preserves_journal_across_two_recoveries",
        "test_ttl_boundaries_utc_recovery_and_dedup",
    },
    "test_revocation_sync.py": {"test_pending_revocation_clear_manual_subs_false_vs_true"},
    "test_q2_queued_delivery.py": {"test_delivery_transport_posts_only_pair_and_denies_during_restore"},
    "test_cleanup.py": {"test_forum_scope_with_real_update"},
    "test_tg_revocation_privacy.py": {
        "test_invalid_push_state_holds_ack_until_repaired",
        "test_moderation_and_private_search_do_not_log_message_or_query",
        "test_moderation_checks_role_only_for_violations",
        "test_moderation_respects_member_status",
        "test_moderation_requires_confirmed_sender",
        "test_forum_handlers_ignore_unconfigured_or_other_chat",
    },
    "test_vk_log_privacy.py": {"test_pushes_never_log_raw_errors_or_recipient"},
    "test_plus_bridge.py": {"test_sync_plus_state_job_revokes_tag_and_stops_pushes_on_expiry"},
}


def _case(item):
    source, _, name = item.nodeid.replace("\\", "/").partition("::")
    return source.removeprefix("tests/"), name.partition("[")[0]


def pytest_sessionfinish(session):
    reporter = session.config.pluginmanager.getplugin("terminalreporter")
    if reporter is None:
        session.exitstatus = session.exitstatus or 1
        return
    stats = reporter.stats
    keys = ("passed", "failed", "error", "skipped", "deselected", "warnings", "xfailed", "xpassed")
    counts = {key: len(stats.get(key, ())) for key in keys}
    passed = [_case(item) for item in stats.get("passed", ())]
    counts["q2Passed"] = sum(source in REQUIRED_Q2 for source, _ in passed)
    required = {(source, name) for source, names in REQUIRED_Q2.items() for name in names}
    counts["q2Missing"] = len(required - set(passed))
    for key in ("skipped", "deselected", "xfailed", "xpassed"):
        counts["q2" + key.capitalize()] = sum(
            _case(item)[0] in REQUIRED_Q2 for item in stats.get(key, ())
        )
    counts["moderationSkipped"] = sum(
        _case(item) == ("test_moderation.py", "test_false_positives_avoided")
        for item in stats.get("skipped", ())
    )
    counts["networkDeselected"] = sum(
        item.get_closest_marker("network") is not None
        for item in stats.get("deselected", ())
    )
    if report := os.environ.get("Q1_PYTEST_REPORT"):
        Path(report).write_text(json.dumps(counts), encoding="utf-8")
    # Общий preflight вызывает pytest напрямую, без обработчика результатов Node.
    incomplete = any(counts[key] for key in ("q2Missing", "q2Skipped", "q2Deselected", "q2Xfailed", "q2Xpassed"))
    if incomplete:
        session.exitstatus = session.exitstatus or 1
    reporter.write_line(
        f"Q2 bots: passed={counts['q2Passed']} missing={counts['q2Missing']} "
        f"skipped={counts['q2Skipped']} deselected={counts['q2Deselected']} "
        f"xfailed={counts['q2Xfailed']} xpassed={counts['q2Xpassed']}"
    )
