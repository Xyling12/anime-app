"""Сохраняем итоговые счётчики только для локального шага проверки ботов."""
import json
import os
from pathlib import Path


def pytest_terminal_summary(terminalreporter):
    stats = terminalreporter.stats
    keys = ("passed", "failed", "error", "skipped", "deselected", "warnings", "xfailed", "xpassed")
    counts = {key: len(stats.get(key, ())) for key in keys}
    Path(os.environ["Q1_PYTEST_REPORT"]).write_text(json.dumps(counts), encoding="utf-8")
