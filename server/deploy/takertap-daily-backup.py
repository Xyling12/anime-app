#!/usr/bin/python3
"""Проверенная ежедневная копия TakerTap с ротацией только штатных снимков."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile

ROOT = Path("/opt/takertap/server")
DAILY = 7
WEEKLY = 4


def fingerprint(path):
    s = path.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
        raise ValueError("Ожидался обычный файл без ссылок")
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns


def verify(db):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("Нарушена целостность SQLite")
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchone():
        raise ValueError("Пустая база")


def inspect_copy(path):
    before = fingerprint(path)
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        verify(db)
    if before != fingerprint(path):
        raise ValueError("Снимок изменён во время проверки")
    return before


def inventory(folder, today):
    result = {}
    for path in folder.iterdir():
        match = re.fullmatch(r"takertap_([0-9]{8})\.db", path.name)
        if not match:
            continue
        day = datetime.strptime(match[1], "%Y%m%d").date()
        if day > today:
            raise ValueError("Нарушена хронология снимков")
        if any(Path(str(path) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
            raise ValueError("У снимка есть служебные файлы SQLite")
        result[day] = (path, fingerprint(path))
    return result


def retain(days):
    # Семь последних успешных дней. По одному более старому снимку
    # на каждую из четырёх предыдущих недель, даже при пропуске запуска.
    ordered = sorted(days, reverse=True)
    keep = set(ordered[:DAILY])
    if len(ordered) > DAILY:
        edge = ordered[DAILY - 1]
        for week in range(WEEKLY):
            older = next((d for d in ordered[DAILY:]
                          if 7 * week < (edge - d).days <= 7 * (week + 1)), None)
            if older:
                keep.add(older)
    return keep


def backup(root, today, apply):
    folder, source = root / "backups", root / "takertap.db"
    if folder.resolve() != folder or source.resolve() != source or not source.is_file():
        raise ValueError("Некорректные пути")
    old = inventory(folder, today)
    if sum(f.lstat().st_size for f in folder.rglob("*") if not f.is_symlink()) >= 512 * 2**20:
        print("Внимание, копии TakerTap заняли более 512 МиБ. Проверьте ручные архивы.")
    final = folder / f"takertap_{today:%Y%m%d}.db"
    if not apply:
        print(f"Снимков {len(old)}, к ротации после успеха {len(old.keys() - retain(set(old) | {today}))}")
        return
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".daily-", delete=False) as tmp:
        stage = Path(tmp.name)
    try:
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True, timeout=30)) as src:
            with closing(sqlite3.connect(stage)) as dest:
                src.backup(dest, pages=512, sleep=0.1)
                dest.execute("PRAGMA journal_mode=DELETE")
        inspect_copy(stage)
        with stage.open("rb") as f:
            os.fsync(f.fileno())
        if old != inventory(folder, today):
            raise ValueError("Состав копий изменился")
        os.replace(stage, final)
    finally:
        stage.unlink(missing_ok=True)
    fd = os.open(folder, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    copies = inventory(folder, today)
    if today not in copies:
        raise ValueError("Новый снимок отсутствует")
    keep = retain(copies)
    doomed = copies.keys() - keep
    # При любой ошибке проверки пропускаем удаление всей партии.
    if doomed:
        for path, state in copies.values():
            if inspect_copy(path) != state:
                raise ValueError("Снимок изменён")
        if inventory(folder, today) != copies:
            raise ValueError("Каталог изменён")
        for day in sorted(doomed):
            path, state = copies[day]
            if fingerprint(path) != state:
                raise ValueError("Снимок заменён")
            path.unlink()
    print(f"Проверка SQLite пройдена. Удалено {len(doomed)}, осталось {len(keep)} снимков")


if __name__ == "__main__":
    import fcntl
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with open("/run/takertap-daily-backup.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        backup(ROOT, datetime.now(timezone.utc).date(), args.apply)
