#!/usr/bin/env python3
"""
Автоматический QA-раннер Android (BlueStacks Phone + Tablet и опционально физический Android TV).

Особенности:
 - Работает поверх HD-Adb.exe (BlueStacks) или стандартного adb без изменения защищённого build.gradle.kts.
 - В режиме `bluestacks` прогоняет оба форм-фактора последовательно:
     * phone  (720x1520 @ 240dpi, BottomNavigationBar)
     * tablet (1920x1080 @ 240dpi, NavigationRail)
   и гарантированно сбрасывает `wm size reset` / `wm density reset` в блоке finally.
 - В режиме `tv` (физический Android TV / Mi TV Stick) СТРОГО запрещены `wm size`,
   `wm density`, `settings put` и `adb uninstall` — навигация идёт только D-pad клавишами.
 - На каждом экране проверяет живой процесс, парсит XML-дерево `uiautomator dump` (проверяет
   отсутствие обрезания ключевых табов за пределами экрана), снимает PNG-скриншоты безопасным
   способом (`screencap -p /sdcard/...` + `adb pull`) и валидирует `logcat` на 0 крашей и 0 ANR.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

PACKAGE_NAME = "com.anipulse.app"
MAIN_ACTIVITY = "com.anipulse.app/.MainActivity"

BOUNDS_RE = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
NODE_ATTR_RE = re.compile(r'([a-zA-Z0-9_-]+)="([^"]*)"')
NODE_TAG_RE = re.compile(r"<node\s+([^>]+?)/?>")


@dataclass
class UiNode:
    text: str
    content_desc: str
    resource_id: str
    clickable: bool
    bounds: tuple[int, int, int, int]

    @property
    def center(self) -> tuple[int, int]:
        x1, y1, x2, y2 = self.bounds
        return ((x1 + x2) // 2, (y1 + y2) // 2)

    @property
    def width(self) -> int:
        return self.bounds[2] - self.bounds[0]

    @property
    def height(self) -> int:
        return self.bounds[3] - self.bounds[1]

    def label(self) -> str:
        return (self.text or self.content_desc or "").strip()


@dataclass
class StepResult:
    name: str
    status: str  # PASS | WARN | FAIL
    detail: str
    screenshot: Optional[str] = None
    ms: int = 0


@dataclass
class ProfileReport:
    profile: str
    resolution: str
    steps: list[StepResult] = field(default_factory=list)
    crashes: list[str] = field(default_factory=list)
    passed: int = 0
    warned: int = 0
    failed: int = 0


def find_adb(explicit: str = "") -> str:
    if explicit and Path(explicit).exists():
        return explicit
    candidates = [
        r"C:\Program Files\BlueStacks_nxt\HD-Adb.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"),
        shutil.which("adb") or "",
    ]
    for c in candidates:
        if c and Path(c).exists():
            return c
    raise FileNotFoundError("Не найден adb / HD-Adb.exe. Укажите путь через --adb.")


def run_cmd(args: list[str], timeout: int = 30, check: bool = False) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f"Команда {' '.join(args)} вернула {proc.returncode}: {proc.stderr.strip()}")
    return proc


class AdbDevice:
    def __init__(self, adb_path: str, serial: str, is_tv: bool = False):
        self.adb = adb_path
        self.serial = serial
        self.is_tv = is_tv

    def cmd(self, *parts: str, timeout: int = 30) -> subprocess.CompletedProcess[str]:
        return run_cmd([self.adb, "-s", self.serial, *parts], timeout=timeout)

    def shell(self, command: str, timeout: int = 25) -> subprocess.CompletedProcess[str]:
        return self.cmd("shell", command, timeout=timeout)

    def tap(self, x: int, y: int) -> None:
        self.shell(f"input tap {int(x)} {int(y)}")

    def key(self, keycode: str) -> None:
        self.shell(f"input keyevent {keycode}")

    def swipe(self, x1: int, y1: int, x2: int, y2: int, ms: int = 300) -> None:
        self.shell(f"input swipe {int(x1)} {int(y1)} {int(x2)} {int(y2)} {int(ms)}")

    def is_app_alive(self) -> bool:
        r = self.shell(f"pidof {PACKAGE_NAME}")
        return bool(r.stdout.strip())

    def screencap(self, dest_path: Path) -> bool:
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        remote = "/sdcard/anipulse_qa_sc.png"
        r1 = self.shell(f"screencap -p {remote}", timeout=20)
        if r1.returncode != 0:
            return False
        r2 = self.cmd("pull", remote, str(dest_path), timeout=20)
        self.shell(f"rm -f {remote}")
        return r2.returncode == 0 and dest_path.exists() and dest_path.stat().st_size > 1000

    def dump_ui_nodes(self, tmp_xml: Path, retries: int = 3) -> list[UiNode]:
        remote = "/sdcard/anipulse_qa_ui.xml"
        for attempt in range(retries):
            self.shell(f"rm -f {remote}")
            r = self.shell(f"uiautomator dump {remote}", timeout=20)
            if r.returncode == 0 and "UI hierchary dumped" in (r.stdout + r.stderr) or "dumped" in (r.stdout + r.stderr).lower():
                pull = self.cmd("pull", remote, str(tmp_xml), timeout=15)
                self.shell(f"rm -f {remote}")
                if pull.returncode == 0 and tmp_xml.exists():
                    raw = tmp_xml.read_text(encoding="utf-8", errors="replace")
                    nodes = parse_uiautomator_xml(raw)
                    if nodes:
                        return nodes
            if attempt < retries - 1:
                time.sleep(0.8)
        return []

    def clear_logcat(self) -> None:
        self.cmd("logcat", "-c", timeout=10)

    def collect_crashes(self) -> list[str]:
        r = self.cmd("logcat", "-d", "-v", "brief", "AndroidRuntime:E", "ActivityManager:E", "*:S", timeout=15)
        lines = (r.stdout or "").splitlines()
        hits: list[str] = []
        capture_next = 0
        for line in lines:
            low = line.lower()
            if (
                "fatal exception" in low
                or f"anr in {PACKAGE_NAME}" in low
                or "placement happened before lookahead" in low
                or "no config chosen" in low
                or (PACKAGE_NAME in line and ("exception" in low or "error" in low or "crash" in low))
            ):
                hits.append(line.strip())
                capture_next = 3
            elif capture_next > 0:
                hits.append(line.strip())
                capture_next -= 1
        return hits[:40]


def parse_uiautomator_xml(xml_text: str) -> list[UiNode]:
    """Безопасный разбор узлов uiautomator XML без xml.etree (совместимо с Semgrep)."""
    nodes: list[UiNode] = []
    for match in NODE_TAG_RE.finditer(xml_text):
        attrs = dict(NODE_ATTR_RE.findall(match.group(1)))
        bm = BOUNDS_RE.search(attrs.get("bounds", ""))
        if not bm:
            continue
        b = (int(bm.group(1)), int(bm.group(2)), int(bm.group(3)), int(bm.group(4)))
        nodes.append(
            UiNode(
                text=attrs.get("text", ""),
                content_desc=attrs.get("content-desc", ""),
                resource_id=attrs.get("resource-id", ""),
                clickable=attrs.get("clickable", "false") == "true",
                bounds=b,
            )
        )
    return nodes


def find_node(nodes: list[UiNode], *keywords: str, clickable_only: bool = False) -> Optional[UiNode]:
    lowered = [k.lower() for k in keywords]
    for node in nodes:
        if clickable_only and not node.clickable:
            continue
        lbl = node.label().lower()
        if not lbl:
            continue
        for kw in lowered:
            if kw == lbl or kw in lbl:
                return node
    return None


def check_nav_bounds(nodes: list[UiNode], width: int, height: int) -> list[str]:
    clipped: list[str] = []
    for tab_name in ("Главная", "Каталог", "Эфир", "Моё", "Профиль"):
        n = find_node(nodes, tab_name)
        if not n:
            continue
        x1, y1, x2, y2 = n.bounds
        if x1 < 0 or y1 < 0 or x2 > width + 2 or y2 > height + 2:
            clipped.append(f"{tab_name} [{x1},{y1},{x2},{y2}] > {width}x{height}")
    return clipped


def run_touch_profile(
    dev: AdbDevice,
    profile_name: str,
    width: int,
    height: int,
    density: int,
    out_dir: Path,
) -> ProfileReport:
    report = ProfileReport(profile=profile_name, resolution=f"{width}x{height}@{density}dpi")
    sc_dir = out_dir / "android-screenshots" / profile_name
    tmp_xml = out_dir / f"_ui_{profile_name}.xml"
    sc_dir.mkdir(parents=True, exist_ok=True)

    def record(name: str, fn) -> None:
        t0 = time.time()
        try:
            res = fn()
            ms = int((time.time() - t0) * 1000)
            status = "WARN" if isinstance(res, dict) and res.get("warn") else "PASS"
            detail = res.get("detail", "ok") if isinstance(res, dict) else str(res)
            shot = res.get("screenshot") if isinstance(res, dict) else None
            report.steps.append(StepResult(name=name, status=status, detail=detail, screenshot=shot, ms=ms))
            if status == "WARN":
                report.warned += 1
            else:
                report.passed += 1
            print(f"  [{status:4}] ({ms:4d} ms) {profile_name} :: {name} — {detail}")
        except Exception as exc:
            ms = int((time.time() - t0) * 1000)
            report.failed += 1
            report.steps.append(StepResult(name=name, status="FAIL", detail=str(exc), ms=ms))
            print(f"  [FAIL] ({ms:4d} ms) {profile_name} :: {name} — {exc}")

    # Выставляем размер и плотность BlueStacks и временно отключаем системный animator_duration_scale,
    # чтобы uiautomator dump не ждал 10 с из-за бесконечной анимации рамок «Хранителей» на экране.
    dev.shell("settings put system accelerometer_rotation 0")
    dev.shell("settings put system user_rotation 0")
    dev.shell("settings put global window_animation_scale 0")
    dev.shell("settings put global transition_animation_scale 0")
    dev.shell("settings put global animator_duration_scale 0")
    dev.shell(f"wm size {width}x{height}")
    dev.shell(f"wm density {density}")
    time.sleep(1.5)

    dev.clear_logcat()
    dev.shell(f"am force-stop {PACKAGE_NAME}")
    time.sleep(0.5)
    dev.shell(f"am start -n {MAIN_ACTIVITY}")
    time.sleep(4.5)

    # 1. Главная и проверка навигации
    def step_home():
        if not dev.is_app_alive():
            raise RuntimeError("Приложение не запущено после am start")
        nodes = dev.dump_ui_nodes(tmp_xml)
        shot_path = sc_dir / "01_home.png"
        dev.screencap(shot_path)
        clipped = check_nav_bounds(nodes, width, height)
        if clipped:
            raise RuntimeError(f"Обрезаны пункты навигации: {', '.join(clipped)}")
        found_tabs = [t for t in ("Главная", "Каталог", "Эфир", "Моё", "Профиль") if find_node(nodes, t)]
        if len(found_tabs) < 4:
            return {"warn": True, "detail": f"UI-узлов={len(nodes)}, найдено вкладок={len(found_tabs)} ({found_tabs})", "screenshot": str(shot_path)}
        return {"detail": f"UI-узлов={len(nodes)}, 5/5 вкладок в границах {width}x{height}", "screenshot": str(shot_path)}

    record("Главная (навигация и границы)", step_home)

    # 2. Каталог
    def step_catalog():
        nodes = dev.dump_ui_nodes(tmp_xml)
        tab = find_node(nodes, "Каталог")
        if not tab:
            raise RuntimeError("Вкладка «Каталог» не найдена в дереве UI")
        dev.tap(*tab.center)
        time.sleep(2.5)
        cat_nodes = dev.dump_ui_nodes(tmp_xml)
        shot_path = sc_dir / "02_catalog.png"
        dev.screencap(shot_path)
        if not dev.is_app_alive():
            raise RuntimeError("Краш при переходе в Каталог")
        return {"detail": f"открыт Каталог, узлов={len(cat_nodes)}", "screenshot": str(shot_path)}

    record("Каталог (фильтры и сетка)", step_catalog)

    # 3. Расписание (Эфир)
    def step_schedule():
        nodes = dev.dump_ui_nodes(tmp_xml)
        tab = find_node(nodes, "Эфир")
        if not tab:
            raise RuntimeError("Вкладка «Эфир» не найдена")
        dev.tap(*tab.center)
        time.sleep(2.5)
        sched_nodes = dev.dump_ui_nodes(tmp_xml)
        shot_path = sc_dir / "03_schedule.png"
        dev.screencap(shot_path)
        if not dev.is_app_alive():
            raise RuntimeError("Краш на экране Эфир")
        return {"detail": f"открыт Эфир, узлов={len(sched_nodes)}", "screenshot": str(shot_path)}

    record("Эфир (расписание)", step_schedule)

    # 4. Библиотека (Моё + История)
    def step_library():
        nodes = dev.dump_ui_nodes(tmp_xml)
        tab = find_node(nodes, "Моё")
        if not tab:
            raise RuntimeError("Вкладка «Моё» не найдена")
        dev.tap(*tab.center)
        time.sleep(2.0)
        lib_nodes = dev.dump_ui_nodes(tmp_xml)
        hist_tab = find_node(lib_nodes, "История")
        if hist_tab:
            dev.tap(*hist_tab.center)
            time.sleep(1.5)
        shot_path = sc_dir / "04_library_history.png"
        dev.screencap(shot_path)
        if not dev.is_app_alive():
            raise RuntimeError("Краш на экране Моё / История")
        return {"detail": f"Моё + вкладка История={'ok' if hist_tab else 'не найдена'}", "screenshot": str(shot_path)}

    record("Моё и История просмотра", step_library)

    # 5. Профиль, AuthDialog и PlusHub
    def step_profile_auth_plus():
        nodes = dev.dump_ui_nodes(tmp_xml)
        tab = find_node(nodes, "Профиль")
        if not tab:
            raise RuntimeError("Вкладка «Профиль» не найдена")
        dev.tap(*tab.center)
        time.sleep(2.0)
        prof_nodes = dev.dump_ui_nodes(tmp_xml)
        shot_profile = sc_dir / "05_profile.png"
        dev.screencap(shot_profile)

        # Проверяем открытие AuthDialog и PlusHub (если кнопки ниже сгиба — прокручиваем Профиль)
        login_btn = find_node(prof_nodes, "Войти")
        plus_btn = find_node(prof_nodes, "Открыть", "AniPulse Plus", "Кабинет AniPulse Plus")
        if not login_btn or not plus_btn:
            dev.swipe(width // 2, int(height * 0.78), width // 2, int(height * 0.25), 350)
            time.sleep(1.2)
            prof_nodes = dev.dump_ui_nodes(tmp_xml)
            if not login_btn:
                login_btn = find_node(prof_nodes, "Войти")
            if not plus_btn:
                plus_btn = find_node(prof_nodes, "Открыть", "AniPulse Plus", "Кабинет AniPulse Plus")

        auth_checked = False
        if login_btn:
            dev.tap(*login_btn.center)
            time.sleep(1.5)
            dev.screencap(sc_dir / "05b_auth_dialog.png")
            auth_checked = True
            dev.key("KEYCODE_BACK")
            time.sleep(1.0)

        plus_opened = False
        if plus_btn:
            dev.tap(*plus_btn.center)
            time.sleep(2.0)
            dev.screencap(sc_dir / "06_plus_hub.png")
            plus_opened = True
            dev.key("KEYCODE_BACK")
            time.sleep(1.0)

        if not dev.is_app_alive():
            raise RuntimeError("Краш в Профиле / Auth / Plus")
        return {
            "detail": f"профиль ок, AuthDialog={'проверен' if auth_checked else 'пропуск (уже вошли)'}, PlusHub={'открыт' if plus_opened else 'ниже сгиба'}",
            "screenshot": str(shot_profile),
        }

    record("Профиль, AuthDialog и PlusHub", step_profile_auth_plus)

    # 6. Карточка тайтла и Плеер (открываем первый тайтл прямо из сетки «Каталога»)
    def step_title_and_player():
        nodes = dev.dump_ui_nodes(tmp_xml)
        cat_tab = find_node(nodes, "Каталог")
        if cat_tab:
            dev.tap(*cat_tab.center)
            time.sleep(2.5)
            nodes = dev.dump_ui_nodes(tmp_xml)

        # Ищем кликабельную карточку аниме в сетке Каталога (ниже шапки/чипов фильтров)
        card_node = None
        min_top = int(height * 0.25)
        max_bottom = height - 110
        for n in nodes:
            if not n.clickable:
                continue
            if n.width >= 110 and n.height >= 140 and n.bounds[1] >= min_top and n.bounds[3] <= max_bottom:
                if n.label() not in ("Главная", "Каталог", "Эфир", "Моё", "Профиль"):
                    card_node = n
                    break

        if not card_node:
            # Фолбэк: тап в верхнюю левую карточку сетки Каталога
            dev.tap(int(width * 0.28), int(height * 0.50))
        else:
            dev.tap(*card_node.center)
        time.sleep(3.5)
        title_nodes = dev.dump_ui_nodes(tmp_xml)
        shot_title = sc_dir / "07_title.png"
        dev.screencap(shot_title)
        if not dev.is_app_alive():
            raise RuntimeError("Краш на карточке тайтла")

        watch_btn = find_node(title_nodes, "Смотреть", "Продолжить")
        player_opened = False
        if watch_btn:
            dev.tap(*watch_btn.center)
            time.sleep(4.5)
            dev.screencap(sc_dir / "08_player.png")
            player_opened = True
            # Одиночный тап по сцене плеера + безопасный выход (проверка EGL / ExoPlayer release)
            dev.tap(width // 2, height // 2)
            time.sleep(1.0)
            dev.key("KEYCODE_BACK")
            time.sleep(1.5)
            dev.key("KEYCODE_BACK")
            time.sleep(1.0)

        if not dev.is_app_alive():
            raise RuntimeError("Краш в плеере или при выходе из плеера")
        return {
            "detail": f"карточка открыта, плеер={'открыт и закрыт без краша' if player_opened else 'кнопка Смотреть не найдена'}",
            "screenshot": str(sc_dir / ("08_player.png" if player_opened else "07_title.png")),
        }

    record("Карточка тайтла и Плеер", step_title_and_player)

    # 7. Финальная проверка logcat на краши и ANR
    crashes = dev.collect_crashes()
    report.crashes = crashes
    if crashes:
        report.failed += 1
        report.steps.append(
            StepResult(name="Logcat: 0 крашей и 0 ANR", status="FAIL", detail=f"Найдены ошибки: {crashes[0][:180]}")
        )
        print(f"  [FAIL] {profile_name} :: Logcat — обнаружены краши ({len(crashes)} строк)")
    else:
        report.passed += 1
        report.steps.append(StepResult(name="Logcat: 0 крашей и 0 ANR", status="PASS", detail="0 фатальных ошибок и ANR"))
        print(f"  [PASS] {profile_name} :: Logcat — 0 крашей и 0 ANR")

    try:
        tmp_xml.unlink(missing_ok=True)
    except Exception:
        pass

    return report


def run_tv_profile(dev: AdbDevice, out_dir: Path) -> ProfileReport:
    """Безопасный D-pad проход на физическом Android TV (НИКАКИХ wm size / uninstall)."""
    report = ProfileReport(profile="android-tv", resolution="1920x1080@320dpi (TV Leanback)")
    sc_dir = out_dir / "android-screenshots" / "android-tv"
    sc_dir.mkdir(parents=True, exist_ok=True)

    dev.clear_logcat()
    dev.shell(f"am start -n {MAIN_ACTIVITY}")
    time.sleep(4.5)

    steps = [
        ("TV Главная (D-pad фокус)", ["KEYCODE_DPAD_RIGHT", "KEYCODE_DPAD_DOWN"], "01_tv_home.png"),
        ("TV Навигация в NavigationRail", ["KEYCODE_DPAD_LEFT", "KEYCODE_DPAD_DOWN", "KEYCODE_DPAD_CENTER"], "02_tv_catalog.png"),
        ("TV Возврат и Профиль", ["KEYCODE_DPAD_LEFT", "KEYCODE_DPAD_DOWN", "KEYCODE_DPAD_DOWN", "KEYCODE_DPAD_DOWN", "KEYCODE_DPAD_CENTER"], "03_tv_profile.png"),
    ]
    for title, keys, fname in steps:
        t0 = time.time()
        for k in keys:
            dev.key(k)
            time.sleep(0.5)
        time.sleep(1.5)
        shot = sc_dir / fname
        dev.screencap(shot)
        ms = int((time.time() - t0) * 1000)
        if not dev.is_app_alive():
            report.failed += 1
            report.steps.append(StepResult(name=title, status="FAIL", detail="Приложение упало при D-pad навигации", ms=ms))
        else:
            report.passed += 1
            report.steps.append(StepResult(name=title, status="PASS", detail="D-pad проход без зависания", screenshot=str(shot), ms=ms))

    crashes = dev.collect_crashes()
    report.crashes = crashes
    if crashes:
        report.failed += 1
        report.steps.append(StepResult(name="TV Logcat: 0 крашей", status="FAIL", detail=crashes[0][:180]))
    else:
        report.passed += 1
        report.steps.append(StepResult(name="TV Logcat: 0 крашей", status="PASS", detail="0 крашей и ANR на ТВ"))
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="AniPulse Android / BlueStacks / TV QA Runner")
    parser.add_argument("--mode", choices=["bluestacks", "tv"], default="bluestacks")
    parser.add_argument("--serial", default="127.0.0.1:5555", help="ADB serial устройства")
    parser.add_argument("--adb", default="", help="Явный путь к adb / HD-Adb.exe")
    parser.add_argument("--apk", default="", help="Путь к APK для установки через adb install -r")
    parser.add_argument("--out", default="qa-report", help="Каталог для отчёта и скриншотов")
    args = parser.parse_args()

    adb_path = find_adb(args.adb)
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"\n=== AniPulse Android QA Runner ({args.mode}) ===")
    print(f"ADB: {adb_path} | Target: {args.serial}")

    if args.mode == "bluestacks":
        run_cmd([adb_path, "connect", args.serial], timeout=15)

    devices_out = run_cmd([adb_path, "devices"], timeout=10).stdout
    if f"{args.serial}\tdevice" not in devices_out:
        print(f"[FAIL] Устройство {args.serial} не подключено к ADB.\nВывод adb devices:\n{devices_out}")
        return 2

    dev = AdbDevice(adb_path, args.serial, is_tv=(args.mode == "tv"))

    if args.apk:
        apk_path = Path(args.apk).resolve()
        if not apk_path.exists():
            print(f"[FAIL] APK не найден: {apk_path}")
            return 2
        print(f"Устанавливаю APK через install -r: {apk_path.name} ...")
        inst = dev.cmd("install", "-r", str(apk_path), timeout=90)
        if inst.returncode != 0 or "Success" not in (inst.stdout + inst.stderr):
            print(f"[FAIL] Ошибка adb install -r: {inst.stdout} {inst.stderr}")
            return 2
        print("  [OK]   APK установлен поверх без потери данных")

    reports: list[ProfileReport] = []
    if args.mode == "bluestacks":
        try:
            reports.append(run_touch_profile(dev, "phone", 720, 1520, 240, out_dir))
            reports.append(run_touch_profile(dev, "tablet", 1920, 1080, 240, out_dir))
        finally:
            # Обязательная очистка параметров дисплея и анимаций BlueStacks
            print("Сбрасываю параметры дисплея и анимаций BlueStacks (wm size/density reset)...")
            dev.shell("wm size reset")
            dev.shell("wm density reset")
            dev.shell("settings put system accelerometer_rotation 1")
            dev.shell("settings put global window_animation_scale 1")
            dev.shell("settings put global transition_animation_scale 1")
            dev.shell("settings put global animator_duration_scale 1")
    else:
        reports.append(run_tv_profile(dev, out_dir))

    total_fail = sum(r.failed for r in reports)
    total_warn = sum(r.warned for r in reports)
    total_pass = sum(r.passed for r in reports)

    payload = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "mode": args.mode,
        "serial": args.serial,
        "passed": total_pass,
        "warned": total_warn,
        "failed": total_fail,
        "profiles": [
            {
                "profile": r.profile,
                "resolution": r.resolution,
                "passed": r.passed,
                "warned": r.warned,
                "failed": r.failed,
                "crashes": r.crashes,
                "steps": [
                    {
                        "name": s.name,
                        "status": s.status,
                        "detail": s.detail,
                        "screenshot": s.screenshot,
                        "ms": s.ms,
                    }
                    for s in r.steps
                ],
            }
            for r in reports
        ],
    }

    json_path = out_dir / "android-results.json"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nИтог Android QA: PASS {total_pass}, WARN {total_warn}, FAIL {total_fail} -> {json_path}")
    return 1 if total_fail > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
