#!/usr/bin/env python3
"""Webhook / Telegram / Feishu / WeCom / Bark notification helper for BypassProxy."""
import argparse
import json
import os
import shlex
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen


DEFAULT_CONF = Path(os.environ.get("ROUTER_CONF", "/etc/bypassproxy/router.conf"))
DEFAULT_SUB_DIR = Path(os.environ.get("SUBSCRIPTION_DIR", "/etc/bypassproxy/subscriptions.d"))
DEFAULT_SUB_INFO = Path(os.environ.get("SUBSCRIPTION_INFO", "/etc/bypassproxy/subscription-cache.d/subscription-info.json"))
ALERT_STATE_FILE = Path(os.environ.get("ALERT_STATE_FILE", "/var/lib/bypassproxy/alert-state.json"))
COOLDOWN_SECONDS = 24 * 3600


def parse_conf_value(raw: str) -> str:
    try:
        parts = shlex.split(raw, comments=False, posix=True)
        if len(parts) == 1:
            return parts[0]
    except ValueError:
        pass
    return raw.strip("'\"")


def read_conf(path: Path = DEFAULT_CONF) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        text = line.strip()
        if text and not text.startswith("#") and "=" in text:
            k, v = text.split("=", 1)
            values[k.strip()] = parse_conf_value(v.strip())
    return values


def is_enabled(raw: str) -> bool:
    return str(raw or "").strip().lower() not in {"", "0", "false", "off", "no", "disable", "disabled"}


def send_notification(
    title: str,
    body: str,
    level: str = "info",
    conf: dict[str, str] | None = None,
    force: bool = False,
) -> dict:
    cfg = conf if conf is not None else read_conf()
    if not force and not is_enabled(cfg.get("NOTIFY_ENABLE", "0")):
        return {"ok": True, "skipped": True, "message": "通知未开启"}

    channel = str(cfg.get("NOTIFY_TYPE") or "webhook").strip().lower()
    url = str(cfg.get("NOTIFY_URL") or "").strip()
    tg_token = str(cfg.get("NOTIFY_TG_TOKEN") or "").strip()
    tg_chat = str(cfg.get("NOTIFY_TG_CHAT_ID") or "").strip()

    req: Request
    if channel == "telegram":
        if not tg_token or not tg_chat:
            raise ValueError("请填写 Telegram Bot Token 与 Chat ID")
        endpoint = f"https://api.telegram.org/bot{quote(tg_token, safe=':')}/sendMessage"
        payload = {"chat_id": tg_chat, "text": f"[{title}]\n{body}"}
        req = Request(endpoint, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
    elif channel == "feishu":
        if not url:
            raise ValueError("请填写飞书机器人 Webhook 地址")
        payload = {"msg_type": "text", "content": {"text": f"[{title}]\n{body}"}}
        req = Request(url, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
    elif channel == "wecom":
        if not url:
            raise ValueError("请填写企业微信机器人 Webhook 地址")
        payload = {"msgtype": "text", "text": {"content": f"[{title}]\n{body}"}}
        req = Request(url, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
    elif channel == "bark":
        if not url:
            raise ValueError("请填写 Bark 推送地址（含 DeviceKey）")
        endpoint = url.rstrip("/") + "/push" if not url.rstrip("/").endswith("/push") and url.count("/") <= 3 else url
        payload = {"title": title, "body": body, "group": "BypassProxy"}
        # Support full https://api.day.app/<key> style URL directly if user gave key URL
        if url.count("/") == 3 and "/push" not in url:
            endpoint = f"{url.rstrip('/')}/{quote(title, safe='')}/{quote(body, safe='')}"
            req = Request(endpoint, method="GET")
        else:
            req = Request(endpoint, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
    elif channel == "webhook":
        if not url:
            raise ValueError("请填写 Webhook 接收地址")
        payload = {"title": title, "message": body, "text": f"[{title}]\n{body}", "level": level, "source": "bypassproxy"}
        req = Request(url, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
    else:
        raise ValueError(f"不支持的通知渠道：{channel}")

    try:
        with urlopen(req, timeout=12) as resp:
            resp_text = resp.read().decode("utf-8", errors="replace")[:200]
            return {"ok": True, "status": resp.status, "response": resp_text}
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:200]
        raise RuntimeError(f"推送失败（HTTP {exc.code}）：{detail or exc.reason}") from exc
    except URLError as exc:
        raise RuntimeError(f"推送网络错误：{exc.reason}") from exc


def load_alert_state() -> dict[str, float]:
    try:
        data = json.loads(ALERT_STATE_FILE.read_text(encoding="utf-8"))
        return {str(k): float(v) for k, v in data.items() if isinstance(v, (int, float))}
    except Exception:
        return {}


def save_alert_state(state: dict[str, float]) -> None:
    ALERT_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    ALERT_STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def check_thresholds(conf: dict[str, str] | None = None) -> list[str]:
    cfg = conf if conf is not None else read_conf()
    if not is_enabled(cfg.get("NOTIFY_ENABLE", "0")):
        return []
    try:
        quota_pct = max(1, min(100, int(cfg.get("NOTIFY_QUOTA_PCT") or "85")))
    except ValueError:
        quota_pct = 85
    try:
        expire_days = max(1, min(90, int(cfg.get("NOTIFY_EXPIRE_DAYS") or "3")))
    except ValueError:
        expire_days = 3

    try:
        info = json.loads(DEFAULT_SUB_INFO.read_text(encoding="utf-8-sig"))
    except Exception:
        info = {}
    if not isinstance(info, dict):
        return []

    now = time.time()
    state = load_alert_state()
    alerts: list[str] = []

    for sub_path in sorted(DEFAULT_SUB_DIR.glob("*.conf")):
        vals = read_conf(sub_path)
        if vals.get("ENABLED", "1") == "0":
            continue
        sub_id = sub_path.stem
        sub_name = vals.get("NAME") or sub_id
        entry = info.get(sub_id)
        if not isinstance(entry, dict):
            continue

        used = int(entry.get("upload") or 0) + int(entry.get("download") or 0)
        total = int(entry.get("total") or 0)
        if total > 0:
            pct = (used / total) * 100.0
            key = f"quota:{sub_id}"
            if pct >= quota_pct and now - state.get(key, 0.0) >= COOLDOWN_SECONDS:
                alerts.append(f"订阅「{sub_name}」流量已使用 {pct:.1f}%（超过阈值 {quota_pct}%）")
                state[key] = now

        expire = int(entry.get("expire") or 0)
        if expire > 0:
            remaining_days = (expire - now) / 86400.0
            key = f"expire:{sub_id}"
            if remaining_days <= expire_days and now - state.get(key, 0.0) >= COOLDOWN_SECONDS:
                if remaining_days <= 0:
                    alerts.append(f"订阅「{sub_name}」已到期，请及时续费或更换节点")
                else:
                    alerts.append(f"订阅「{sub_name}」将在 {remaining_days:.1f} 天后到期")
                state[key] = now

    if alerts:
        send_notification("BypassProxy 订阅预警", "\n".join(alerts), level="warn", conf=cfg)
        save_alert_state(state)
    return alerts


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-thresholds", action="store_true")
    parser.add_argument("--send", nargs=2, metavar=("TITLE", "BODY"))
    parser.add_argument("--level", default="info")
    args = parser.parse_args()
    if args.check_thresholds:
        for msg in check_thresholds():
            print(msg)
        return
    if args.send:
        res = send_notification(args.send[0], args.send[1], level=args.level)
        print(json.dumps(res, ensure_ascii=False))
        return
    parser.print_help()
    sys.exit(2)


if __name__ == "__main__":
    main()
