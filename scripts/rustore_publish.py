"""CLI для автоматической загрузки релизов AniPulse APK в RuStore Public API.

Секреты читаются только из C:\\Users\\user\\.secrets\\ (DPAPI):
  - rustore-private-key.dpapi  (PKCS#8 Base64 приватный RSA-ключ)
  - rustore-config.json        ({"keyId": "...", "packageName": "com.anipulse.app"})

Примеры:
    # Проверка подписи и получения JWE-токена (без создания черновика):
    python scripts/rustore_publish.py --check-auth

    # Создать черновик, загрузить APK (mobile и/или TV) и отправить на модерацию:
    python scripts/rustore_publish.py --apk path/to/AniPulse-rustore.apk --whats-new "Список изменений" --submit
"""
from __future__ import annotations

import argparse
import base64
import ctypes
import json
import re
import sys
import urllib.error
import urllib.request
from ctypes import wintypes
from datetime import datetime, timezone
from pathlib import Path

SECRETS_DIR = Path(r"C:\Users\user\.secrets")
PRIVATE_KEY_DPAPI = SECRETS_DIR / "rustore-private-key.dpapi"
CONFIG_JSON = SECRETS_DIR / "rustore-config.json"
RUSTORE_API = "https://public-api.rustore.ru"

# Защита от повторного отклонения по п. 6.4 Правил модерации RuStore
# (запрещённые/нежелательные сервисы и обход блокировок в описаниях, «Что нового» и ответах).
RUSTORE_RISKY_PATTERNS: tuple[tuple[str, str], ...] = (
    (r"\bvpn\b", "VPN"),
    (r"\bвпн\b", "ВПН"),
    (r"прокси|\bproxy\b", "прокси/proxy"),
    (r"обход[а-я]*\s+блокиров", "обход блокировок"),
    (r"зеркал", "зеркало"),
    (r"\btelegram\b|(?<![a-z0-9])t\.me\b|телеграм", "Telegram"),
    (r"@anipulsetv", "@anipulsetv"),
    (r"\bтг\b|\btg\b", "ТГ/TG"),
    (r"юmoney|yoomoney", "ЮMoney/YooMoney"),
    (r"duckdns", "duckdns"),
    (r"\b4pda\b", "4PDA"),
    (r"\byoutube\b|youtu\.be", "YouTube"),
    (r"\binstagram\b|\bfacebook\b|\bdiscord\b|\btiktok\b|\bwhatsapp\b|\bx\.com\b", "сторонние соцсети"),
)


def validate_rustore_text(field_name: str, text: str, max_len: int, *, allow_risky: bool = False) -> list[str]:
    """Проверяет длину и отсутствие стоп-слов п. 6.4 RuStore перед отправкой в API."""
    errors: list[str] = []
    if len(text) > max_len:
        errors.append(f"{field_name}: длина {len(text)} превышает лимит {max_len} символов")
    if not allow_risky and text:
        for pattern, label in RUSTORE_RISKY_PATTERNS:
            if re.search(pattern, text, flags=re.IGNORECASE):
                errors.append(f"{field_name}: найдено рискованное упоминание «{label}» (п. 6.4 RuStore)")
    return errors


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_unprotect(enc: bytes) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    kernel32.LocalFree.argtypes = [wintypes.HLOCAL]
    kernel32.LocalFree.restype = wintypes.HLOCAL
    buf = ctypes.create_string_buffer(enc, len(enc))
    in_blob = _DATA_BLOB(len(enc), buf)
    out_blob = _DATA_BLOB()
    if not crypt32.CryptUnprotectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
        raise OSError("CryptUnprotectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _load_key_and_config() -> tuple[str, str, bytes]:
    cfg = json.loads(CONFIG_JSON.read_text(encoding="utf-8-sig"))
    key_id = str(cfg["keyId"]).strip()
    package_name = str(cfg.get("packageName") or "com.anipulse.app").strip()
    raw_b64 = _dpapi_unprotect(PRIVATE_KEY_DPAPI.read_bytes()).decode("utf-8").strip()
    # Убираем возможные PEM-заголовки и переносы строк
    lines = [ln.strip() for ln in raw_b64.splitlines() if ln.strip() and not ln.strip().startswith("-----")]
    der = base64.b64decode("".join(lines))
    return key_id, package_name, der


def _sign_rsa_sha512(der_pkcs8: bytes, message: bytes) -> str:
    """Подписывает RSA-SHA512 (PKCS1v15) с помощью cryptography."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    priv = serialization.load_der_private_key(der_pkcs8, password=None)
    sig = priv.sign(message, padding.PKCS1v15(), hashes.SHA512())
    return base64.b64encode(sig).decode("ascii")


def fetch_jwe_token() -> tuple[str, int, str]:
    """Получает JWE-токен RuStore Public API (не печатает токен)."""
    key_id, package_name, der = _load_key_and_config()
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    sig = _sign_rsa_sha512(der, (key_id + ts).encode("utf-8"))
    payload = json.dumps({"keyId": key_id, "timestamp": ts, "signature": sig}).encode("utf-8")
    req = urllib.request.Request(
        f"{RUSTORE_API}/public/auth/",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if data.get("code") != "OK" or not (data.get("body") or {}).get("jwe"):
        raise RuntimeError(f"RuStore auth failed: code={data.get('code')} message={data.get('message')}")
    body = data["body"]
    return body["jwe"], int(body.get("ttl") or 0), package_name


def _api_json(method: str, path: str, jwe: str, body: dict | None = None) -> dict:
    raw = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    headers = {"Public-Token": jwe}
    if raw is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{RUSTORE_API}{path}", data=raw, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"RuStore HTTP {exc.code} on {method} {path}: {err_body}") from exc


def _upload_apk_multipart(path: str, jwe: str, apk_path: Path) -> dict:
    boundary = "----AniPulseRuStoreBoundary7MA4YWxkTrZu0gW"
    apk_bytes = apk_path.read_bytes()
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{apk_path.name}"\r\n'
        f"Content-Type: application/vnd.android.package-archive\r\n\r\n"
    ).encode("utf-8") + apk_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
    req = urllib.request.Request(
        f"{RUSTORE_API}{path}",
        data=body,
        headers={
            "Public-Token": jwe,
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode("utf-8"))


def list_versions(jwe: str, pkg: str, size: int = 5) -> list[dict]:
    resp = _api_json("GET", f"/public/v1/application/{pkg}/version?page=0&size={size}", jwe)
    return list((resp.get("body") or {}).get("content") or [])


def list_reviews(jwe: str, pkg: str, size: int = 50) -> list[dict]:
    resp = _api_json("GET", f"/public/v1/application/{pkg}/comment?page=0&size={size}", jwe)
    return list(resp.get("body") or [])


def main() -> int:
    ap = argparse.ArgumentParser(description="Публикация APK, ASO и ответы на отзывы AniPulse в RuStore API")
    ap.add_argument("--check-auth", action="store_true", help="Проверить ключ и получить токен (без публикации)")
    ap.add_argument("--list", action="store_true", help="Показать последние версии и статусы в RuStore")
    ap.add_argument("--list-reviews", action="store_true", help="Показать отзывы пользователей и отметить неотвеченные")
    ap.add_argument("--reply-comment-id", type=int, help="ID отзыва RuStore для отправки ответа разработчика")
    ap.add_argument("--reply-message", default="", help="Текст ответа на отзыв RuStore")
    ap.add_argument("--replace-draft", action="store_true", help="Удалить существующий DRAFT перед созданием нового")
    ap.add_argument("--apk", type=Path, help="Путь к подписанному rustoreRelease APK")
    ap.add_argument("--app-name", default="", help="Название приложения на витрине RuStore (до 30 символов, должно совпадать с android:label)")
    ap.add_argument("--whats-new", default="", help="Описание изменений для пользователей (до 500 символов)")
    ap.add_argument("--whats-new-file", type=Path, help="Файл UTF-8 с текстом «Что нового» (до 500 символов)")
    ap.add_argument("--short-description", default="", help="Краткое описание приложения для ASO (до 80 символов)")
    ap.add_argument("--short-description-file", type=Path, help="Файл UTF-8 с кратким описанием (до 80 символов)")
    ap.add_argument("--full-description", default="", help="Полное описание приложения для ASO (до 4000 символов)")
    ap.add_argument("--full-description-file", type=Path, help="Файл UTF-8 с полным описанием (до 4000 символов)")
    ap.add_argument("--validate-only", action="store_true", help="Только проверить тексты по п. 6.4 без запросов в API")
    ap.add_argument("--allow-risky-terms", action="store_true", help="Разрешить отправку при срабатывании фильтра п. 6.4")
    ap.add_argument("--publish-type", choices=["MANUAL", "INSTANTLY", "DELAYED"], default="INSTANTLY")
    ap.add_argument("--submit", action="store_true", help="Сразу отправить черновик на модерацию")
    args = ap.parse_args()

    app_name = args.app_name.strip()
    whats_new = args.whats_new_file.read_text(encoding="utf-8").strip() if args.whats_new_file else args.whats_new.strip()
    short_desc = args.short_description_file.read_text(encoding="utf-8").strip() if args.short_description_file else args.short_description.strip()
    full_desc = args.full_description_file.read_text(encoding="utf-8").strip() if args.full_description_file else args.full_description.strip()
    reply_msg = args.reply_message.strip()

    if args.validate_only:
        errs = []
        errs += validate_rustore_text("appName", app_name, 30, allow_risky=args.allow_risky_terms)
        errs += validate_rustore_text("whatsNew", whats_new, 500, allow_risky=args.allow_risky_terms)
        errs += validate_rustore_text("shortDescription", short_desc, 80, allow_risky=args.allow_risky_terms)
        errs += validate_rustore_text("fullDescription", full_desc, 4000, allow_risky=args.allow_risky_terms)
        errs += validate_rustore_text("replyMessage", reply_msg, 1000, allow_risky=args.allow_risky_terms)
        if errs:
            for e in errs:
                print(f"[FAIL] {e}", file=sys.stderr)
            return 2
        print("RUSTORE_TEXT_VALIDATION_OK")
        return 0

    jwe, ttl, pkg = fetch_jwe_token()
    if args.check_auth:
        print(f"RUSTORE_AUTH_OK package={pkg} ttl={ttl}s")
        return 0

    if args.list:
        items = [
            {
                "versionId": x.get("versionId"),
                "appName": x.get("appName"),
                "versionName": x.get("versionName"),
                "versionCode": x.get("versionCode"),
                "status": x.get("versionStatus"),
            }
            for x in list_versions(jwe, pkg, size=10)
        ]
        print(json.dumps(items, ensure_ascii=False, indent=2))
        return 0

    if args.list_reviews:
        reviews = list_reviews(jwe, pkg, size=50)
        items = [
            {
                "commentId": r.get("commentId"),
                "userName": r.get("userName"),
                "rating": r.get("appRating"),
                "version": r.get("appVersionName"),
                "date": r.get("commentDate"),
                "answered": bool(r.get("devResponses")),
                "text": r.get("commentText"),
            }
            for r in reviews
        ]
        unanswered = sum(1 for i in items if not i["answered"])
        print(json.dumps({"total": len(items), "unanswered": unanswered, "reviews": items}, ensure_ascii=False, indent=2))
        return 0

    if args.reply_comment_id:
        if not reply_msg:
            print("Укажи непустой --reply-message", file=sys.stderr)
            return 2
        errs = validate_rustore_text("replyMessage", reply_msg, 1000, allow_risky=args.allow_risky_terms)
        if errs:
            for e in errs:
                print(f"[FAIL] {e}", file=sys.stderr)
            return 2
        res = _api_json(
            "POST",
            f"/public/v1/application/{pkg}/feedback?commentId={args.reply_comment_id}",
            jwe,
            {"message": reply_msg},
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    if not args.apk or not args.apk.exists():
        print("Укажи существующий --apk или используй --check-auth / --list / --list-reviews", file=sys.stderr)
        return 2

    errs = []
    errs += validate_rustore_text("appName", app_name, 30, allow_risky=args.allow_risky_terms)
    errs += validate_rustore_text("whatsNew", whats_new, 500, allow_risky=args.allow_risky_terms)
    errs += validate_rustore_text("shortDescription", short_desc, 80, allow_risky=args.allow_risky_terms)
    errs += validate_rustore_text("fullDescription", full_desc, 4000, allow_risky=args.allow_risky_terms)
    if errs:
        for e in errs:
            print(f"[FAIL] {e}", file=sys.stderr)
        return 2

    if args.replace_draft:
        for v in list_versions(jwe, pkg, size=10):
            if v.get("versionStatus") == "DRAFT" and v.get("versionId"):
                del_resp = _api_json("DELETE", f"/public/v1/application/{pkg}/version/{v['versionId']}", jwe)
                print(f"Удалён старый черновик version_id={v['versionId']} ({v.get('versionName')}): code={del_resp.get('code')}")

    draft_payload: dict[str, object] = {
        "appType": "MAIN",
        "publishType": args.publish_type,
        "whatsNew": whats_new[:500],
    }
    if app_name:
        draft_payload["appName"] = app_name[:30]
    if short_desc:
        draft_payload["shortDescription"] = short_desc[:80]
    if full_desc:
        draft_payload["fullDescription"] = full_desc[:4000]

    draft_resp = _api_json(
        "POST",
        f"/public/v1/application/{pkg}/version",
        jwe,
        draft_payload,
    )
    version_id = draft_resp.get("body")
    if not version_id:
        raise RuntimeError(f"Не удалось создать черновик: {draft_resp}")
    print(f"Создан черновик version_id={version_id}")

    up_resp = _upload_apk_multipart(
        f"/public/v1/application/{pkg}/version/{version_id}/apk?servicesType=Unknown&isMainApk=true",
        jwe,
        args.apk,
    )
    print(f"APK загружен: code={up_resp.get('code')}")

    if args.submit:
        sub_resp = _api_json(
            "POST",
            f"/public/v1/application/{pkg}/version/{version_id}/commit",
            jwe,
            {"priorityUpdate": 0},
        )
        print(f"Отправлено на модерацию: code={sub_resp.get('code')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
