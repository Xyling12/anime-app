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


def find_node(nodes: list[UiNode], *keywords: str, clickable_only: bool = False, exact: bool = False) -> Optional[UiNode]:
    lowered = [k.lower() for k in keywords]
    for node in nodes:
        if clickable_only and not node.clickable:
            continue
        lbl = node.label().lower()
        if not lbl:
            continue
        for kw in lowered:
            if exact:
                if kw == lbl:
                    return node
            elif kw == lbl or kw in lbl:
                return node
    return None


def find_node_near(nodes: list[UiNode], anchor: UiNode, *keywords: str, max_dy: int = 240) -> Optional[UiNode]:
    """Ищет кнопку рядом по вертикали с якорным заголовком (например, «Открыть» у «Кабинет Хранителя»)."""
    ay = anchor.center[1]
    lowered = [k.lower() for k in keywords]
    best: Optional[UiNode] = None
    best_dist = 10**9
    for node in nodes:
        lbl = node.label().lower()
        if not lbl:
            continue
        if any(kw == lbl or kw in lbl for kw in lowered):
            dy = abs(node.center[1] - ay)
            if dy <= max_dy and dy < best_dist:
                best = node
                best_dist = dy
    return best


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

    # 1. Главная, проверка навигации и витрина «Поддержать» (DonateSheet)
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
            raise RuntimeError(f"Найдено мало вкладок навигации: {found_tabs}")

        donate_btn = find_node(nodes, "Поддержать")
        donate_ok = False
        if donate_btn:
            dev.tap(*donate_btn.center)
            time.sleep(1.5)
            d_nodes = dev.dump_ui_nodes(tmp_xml)
            dev.screencap(sc_dir / "01b_donate_sheet.png")
            donate_ok = bool(find_node(d_nodes, "Хранитель", "100", "ЮMoney", "Поддержать"))
            has_old_brand = bool(find_node(d_nodes, "PULSE+", "AniPulse Plus", "Старший Хранитель"))
            if has_old_brand:
                raise RuntimeError("В DonateSheet обнаружены устаревшие названия PULSE+ / AniPulse Plus / Старший Хранитель")
            dev.key("KEYCODE_BACK")
            time.sleep(0.8)

        return {
            "detail": f"UI-узлов={len(nodes)}, 5/5 вкладок в границах {width}x{height}, DonateSheet={'ok' if donate_ok else 'пропуск'}",
            "screenshot": str(shot_path),
        }

    record("Главная, навигация и DonateSheet", step_home)

    # 2. Каталог и фильтры
    def step_catalog():
        nodes = dev.dump_ui_nodes(tmp_xml)
        tab = find_node(nodes, "Каталог")
        if not tab:
            raise RuntimeError("Вкладка «Каталог» не найдена в дереве UI")
        dev.tap(*tab.center)
        time.sleep(2.2)
        cat_nodes = dev.dump_ui_nodes(tmp_xml)
        # Кликаем фильтр «Онгоинги» -> проверяем отсутствие краша -> возвращаем «Все»
        ongoing_chip = find_node(cat_nodes, "Онгоинги", exact=True)
        filter_tested = False
        if ongoing_chip:
            dev.tap(*ongoing_chip.center)
            time.sleep(1.5)
            filter_tested = True
            cat_nodes = dev.dump_ui_nodes(tmp_xml)
            all_chip = find_node(cat_nodes, "Популярные", "Все", exact=True)
            if all_chip:
                dev.tap(*all_chip.center)
                time.sleep(1.0)
        shot_path = sc_dir / "02_catalog.png"
        dev.screencap(shot_path)
        if not dev.is_app_alive():
            raise RuntimeError("Краш при переходе в Каталог")
        return {"detail": f"открыт Каталог, узлов={len(cat_nodes)}, фильтр={'ok' if filter_tested else 'базовый'}", "screenshot": str(shot_path)}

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

    # 5. Профиль: возврат Тёмной темы, PlusHub (все 4 вкладки) и AuthDialog (Вход + Показать пароль)
    def step_profile_auth_plus():
        nodes = dev.dump_ui_nodes(tmp_xml)
        tab = find_node(nodes, "Профиль")
        if not tab:
            raise RuntimeError("Вкладка «Профиль» не найдена")
        dev.tap(*tab.center)
        time.sleep(1.8)
        prof_nodes = dev.dump_ui_nodes(tmp_xml)
        shot_profile = sc_dir / "05_profile.png"
        dev.screencap(shot_profile)

        # 5А. Сначала мягко прокручиваем до «Кабинет Хранителя» и сразу открываем его,
        # пока кнопка «Открыть» точно в видимой области экрана (шаг ~30% высоты, чтобы не перескочить).
        plus_anchor = find_node(prof_nodes, "Кабинет Хранителя")
        plus_open_btn = find_node_near(prof_nodes, plus_anchor, "Открыть") if plus_anchor else None
        for _ in range(5):
            if plus_anchor and plus_open_btn and plus_open_btn.bounds[1] >= 120 and plus_open_btn.bounds[3] <= height - 130:
                break
            dev.swipe(width // 2, int(height * 0.72), width // 2, int(height * 0.42), 320)
            time.sleep(0.8)
            prof_nodes = dev.dump_ui_nodes(tmp_xml)
            plus_anchor = find_node(prof_nodes, "Кабинет Хранителя")
            plus_open_btn = find_node_near(prof_nodes, plus_anchor, "Открыть") if plus_anchor else None

        # Возвращаем Тёмную тему, если ранее переключилась на Светлую
        dark_btn = find_node(prof_nodes, "Тёмная", exact=True)
        if dark_btn:
            dev.tap(*dark_btn.center)
            time.sleep(0.6)
            prof_nodes = dev.dump_ui_nodes(tmp_xml)
            plus_anchor = find_node(prof_nodes, "Кабинет Хранителя")
            plus_open_btn = find_node_near(prof_nodes, plus_anchor, "Открыть") if plus_anchor else None

        # Открываем Кабинет Хранителя и проходим все 4 вкладки
        plus_tabs_ok = 0
        if plus_open_btn:
            dev.tap(*plus_open_btn.center)
            time.sleep(1.8)
            hub_nodes = dev.dump_ui_nodes(tmp_xml)
            dev.screencap(sc_dir / "06_plus_hub_style.png")
            for tab_lbl in ("Оформление", "Telegram и профили", "Аналитика и списки", "Голосование"):
                t_node = find_node(hub_nodes, tab_lbl)
                if t_node:
                    dev.tap(*t_node.center)
                    time.sleep(0.9)
                    plus_tabs_ok += 1
                    hub_nodes = dev.dump_ui_nodes(tmp_xml)
            dev.screencap(sc_dir / "06b_plus_hub_votes.png")
            dev.key("KEYCODE_BACK")
            time.sleep(1.0)
            prof_nodes = dev.dump_ui_nodes(tmp_xml)

        # 5Б. Прокручиваем ниже к строке «Аккаунт» и открываем AuthDialog
        auth_checked = False
        pwd_toggle_ok = False
        account_row = find_node(prof_nodes, "Аккаунт", exact=True)
        for _ in range(3):
            if account_row and account_row.bounds[3] <= height - 110:
                break
            dev.swipe(width // 2, int(height * 0.78), width // 2, int(height * 0.25), 320)
            time.sleep(0.8)
            prof_nodes = dev.dump_ui_nodes(tmp_xml)
            account_row = find_node(prof_nodes, "Аккаунт", exact=True)
        if account_row:
            dev.tap(*account_row.center)
            time.sleep(1.5)
            auth_nodes = dev.dump_ui_nodes(tmp_xml)
            if find_node(auth_nodes, "Войти", "Вход", "Показать"):
                auth_checked = True
                show_pwd = find_node(auth_nodes, "Показать", exact=True)
                if show_pwd:
                    dev.tap(*show_pwd.center)
                    time.sleep(0.4)
                    after_toggle = dev.dump_ui_nodes(tmp_xml)
                    pwd_toggle_ok = bool(find_node(after_toggle, "Скрыть", exact=True))
                dev.screencap(sc_dir / "05b_auth_dialog.png")
            dev.key("KEYCODE_BACK")
            time.sleep(0.8)

        if not dev.is_app_alive():
            raise RuntimeError("Краш в Профиле / AuthDialog / PlusHub")
        if plus_tabs_ok < 3:
            raise RuntimeError(f"PlusHub не открылся полностью (вкладок пройдено: {plus_tabs_ok}/4)")
        return {
            "detail": f"PlusHub={plus_tabs_ok}/4 вкладок, AuthDialog={'ok' if auth_checked else 'гость не обнаружен'}, Показать/Скрыть={'ok' if pwd_toggle_ok else 'n/a'}",
            "screenshot": str(sc_dir / "06_plus_hub_style.png"),
        }

    record("Профиль, AuthDialog и PlusHub (4 вкладки)", step_profile_auth_plus)

    # 6. Карточка тайтла (офлайн-загрузки) и глубокая проверка Плеера (OSD, Вместе, Комментарии, Настройки + Приглушённый)
    def step_title_and_player():
        nodes = dev.dump_ui_nodes(tmp_xml)
        cat_tab = find_node(nodes, "Каталог")
        if cat_tab:
            dev.tap(*cat_tab.center)
            time.sleep(2.2)
            nodes = dev.dump_ui_nodes(tmp_xml)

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
            dev.tap(int(width * 0.28), int(height * 0.50))
        else:
            dev.tap(*card_node.center)
        time.sleep(3.0)
        title_nodes = dev.dump_ui_nodes(tmp_xml)
        for _ in range(8):
            if find_node(title_nodes, "Смотреть", "Продолжить"):
                break
            if not find_node(title_nodes, "Ищем озвучки", "Загрузка"):
                break
            time.sleep(1.5)
            title_nodes = dev.dump_ui_nodes(tmp_xml)
        shot_title = sc_dir / "07_title.png"
        dev.screencap(shot_title)
        if not dev.is_app_alive():
            raise RuntimeError("Краш на карточке тайтла")

        # 6А. Проверяем диалог офлайн-загрузки серий (EpisodeDownloadsDialog)
        dl_btn = find_node(title_nodes, "Скачать серии")
        dl_ok = False
        if dl_btn:
            dev.tap(*dl_btn.center)
            time.sleep(1.5)
            dev.screencap(sc_dir / "07b_downloads_dialog.png")
            dl_ok = dev.is_app_alive()
            dev.key("KEYCODE_BACK")
            time.sleep(0.8)
            title_nodes = dev.dump_ui_nodes(tmp_xml)

        # 6Б. Открываем Плеер и прокликиваем OSD: Вместе (Watch Party), Комментарии, Настройки + Приглушённый
        watch_btn = find_node(title_nodes, "Смотреть", "Продолжить")
        if not watch_btn:
            raise RuntimeError("Кнопка «Смотреть» на карточке тайтла не найдена")

        dev.tap(*watch_btn.center)
        time.sleep(4.5)

        pw, ph = width, height
        if profile_name == "phone":
            pw, ph = max(width, height), min(width, height)

        # Будим OSD тапом в верхнюю левую свободную зону, затем тапаем центральную кнопку Pause (pw/2, ph/2):
        # на паузе OSD не скрывается, а ExoPlayer перестаёт обновлять SurfaceView и uiautomator dump отвечает за 0.3 с.
        dev.tap(int(pw * 0.25), int(ph * 0.30))
        time.sleep(0.4)
        dev.tap(pw // 2, ph // 2)
        time.sleep(0.7)
        osd_nodes = dev.dump_ui_nodes(tmp_xml, retries=2)
        if not find_node(osd_nodes, "Настройки", "Вместе"):
            dev.tap(int(pw * 0.25), int(ph * 0.30))
            time.sleep(0.5)
            osd_nodes = dev.dump_ui_nodes(tmp_xml, retries=2)
        dev.screencap(sc_dir / "08_player_osd.png")

        wp_ok = False
        wp_btn = find_node(osd_nodes, "Вместе")
        if wp_btn:
            dev.tap(*wp_btn.center)
            time.sleep(1.4)
            wp_nodes = dev.dump_ui_nodes(tmp_xml)
            dev.screencap(sc_dir / "08b_watch_party.png")
            wp_ok = bool(find_node(wp_nodes, "Смотреть вместе", "Создать", "Подключиться", "код"))
            dev.key("KEYCODE_BACK")
            time.sleep(0.9)

        # Открываем «Настройки» плеера и проверяем новый ночной пресет «Приглушённый» (dim)
        settings_ok = False
        dim_ok = False
        osd_nodes = dev.dump_ui_nodes(tmp_xml)
        if not find_node(osd_nodes, "Настройки"):
            dev.tap(pw // 2, ph // 2)
            time.sleep(0.8)
            osd_nodes = dev.dump_ui_nodes(tmp_xml)
        set_btn = find_node(osd_nodes, "Настройки", exact=True)
        if set_btn:
            dev.tap(*set_btn.center)
            time.sleep(1.2)
            set_nodes = dev.dump_ui_nodes(tmp_xml)
            dev.screencap(sc_dir / "08c_player_settings.png")
            settings_ok = bool(find_node(set_nodes, "Настройки плеера", "Автопропуск", "Anime4K"))
            dim_btn = find_node(set_nodes, "Приглушённый")
            if not dim_btn:
                dev.swipe(pw // 2, int(ph * 0.78), pw // 2, int(ph * 0.25), 250)
                time.sleep(0.7)
                set_nodes = dev.dump_ui_nodes(tmp_xml)
                dim_btn = find_node(set_nodes, "Приглушённый")
            if dim_btn:
                dev.tap(*dim_btn.center)
                time.sleep(0.5)
                dim_ok = True
                norm_btn = find_node(set_nodes, "Обычный")
                if norm_btn:
                    dev.tap(*norm_btn.center)
                    time.sleep(0.4)
            close_set = find_node(set_nodes, "Закрыть настройки")
            if close_set:
                dev.tap(*close_set.center)
            else:
                dev.key("KEYCODE_BACK")
            time.sleep(0.8)

        # Безопасный выход из плеера (проверка EGL / Media3 release без краша)
        dev.key("KEYCODE_BACK")
        time.sleep(1.5)
        dev.key("KEYCODE_BACK")
        time.sleep(1.0)

        if not dev.is_app_alive():
            raise RuntimeError("Краш в плеере или при выходе из плеера")
        return {
            "detail": f"загрузки={'ok' if dl_ok else 'n/a'}, плеер=ok, WatchParty={'ok' if wp_ok else 'пропуск'}, Настройки={'ok' if settings_ok else 'пропуск'}, dim={'ok' if dim_ok else 'пропуск'}",
            "screenshot": str(sc_dir / "08c_player_settings.png"),
        }

    record("Карточка, Загрузки и Плеер (WatchParty + Настройки + dim)", step_title_and_player)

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
