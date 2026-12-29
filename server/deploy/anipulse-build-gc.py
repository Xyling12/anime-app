#!/usr/bin/python3
"""Очистка только помеченных промежуточных образов AniPulse на общем VPS."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import shutil
import subprocess

LABEL = "ru.anipulsetv.build-cache"
VALUE = "web-v1"
WEB = "anipulse-web-web-1"
GRACE = 6 * 3600
LIMIT = 40


def docker(*args):
    return subprocess.check_output(
        ["/usr/bin/docker", *args], text=True, timeout=120, stderr=subprocess.PIPE
    ).strip()


def leaves():
    return set(docker("image", "ls", "--no-trunc", "--quiet",
                      "--filter", "dangling=true",
                      "--filter", f"label={LABEL}={VALUE}").splitlines())


def eligible(image, used, now):
    if image.get("RepoTags") or image.get("RepoDigests") or image["Id"] in used:
        return False
    if (image["Config"].get("Labels") or {}).get(LABEL) != VALUE:
        return False
    created = datetime.fromisoformat(image["Created"].replace("Z", "+00:00"))
    return (now - created).total_seconds() >= GRACE


def safe_to_run():
    # Также исключаем стороннюю сборку, даже если она не берёт общий lock.
    for proc in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            args = proc.read_bytes().split(b"\0")
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        if args[0].split(b"/")[-1] in (b"docker", b"docker-buildx", b"buildctl", b"docker-compose"):
            if set(args) & {b"build", b"buildx", b"compose", b"prune", b"pull", b"push", b"load"}:
                return False
    return docker("container", "inspect", "--format",
                  "{{.State.Status}} {{.State.Health.Status}}", WEB) == "running healthy"


def free_bytes():
    return shutil.disk_usage("/").free


def collect(apply):
    before = free_bytes()
    removed = 0
    candidates = 0
    seen = set()
    now = datetime.now(timezone.utc)
    while len(seen) < LIMIT:
        if not safe_to_run():
            print("Пропуск, идёт сборка или сайт не готов")
            break
        pool = leaves() - seen
        if not pool:
            break
        ident = sorted(pool)[0]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", ident):
            raise ValueError("Некорректный ID Docker")
        seen.add(ident)
        image, = json.loads(docker("image", "inspect", ident))
        containers = docker("container", "ls", "-aq", "--no-trunc").splitlines()
        if not containers:
            raise RuntimeError("Не удалось подтвердить контейнеры")
        used = set(docker("container", "inspect", "--format", "{{.Image}}", *containers).splitlines())
        if image["Id"] != ident or not eligible(image, used, now):
            continue
        candidates += 1
        if apply and safe_to_run() and ident in leaves():
            # Без каскадного удаления. Для каждого родителя все проверки повторяются.
            docker("image", "rm", "--no-prune", ident)
            removed += 1
    free = free_bytes()
    print(f"Проверено {len(seen)}, кандидатов {candidates}, удалено {removed}, "
          f"изменение {round((free-before)/2**20, 1)} МиБ, доступно {free/2**30:.2f} ГиБ")
    if free < 8 * 2**30:
        print("Внимание, на основном разделе осталось меньше 8 ГиБ")


def main():
    import fcntl
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="удалить проверенные стадии")
    args = parser.parse_args()
    with open("/run/app-deploy.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Пропуск, занята блокировка выкладки")
            return
        collect(args.apply)


if __name__ == "__main__":
    main()
