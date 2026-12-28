#!/usr/bin/env python3
import hashlib
import hmac
import ipaddress
import json
import os
import random
import re
import secrets
import selectors
import shlex
import signal
import socket
import struct
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlparse
from urllib.request import ProxyHandler, Request, build_opener, urlopen

import notify
from routing_rules import (
    AI_GROUP_NAME,
    STREAM_GROUP_NAME,
    evaluate_domain_route,
    is_flag_enabled,
    load_device_policies as read_device_policies_file,
    normalize_device_policies,
)


CONF = Path(os.environ.get("ROUTER_CONF", "/etc/bypassproxy/router.conf"))
APP_DIR = Path(os.environ.get("APP_DIR", "/opt/bypassproxy"))
SUBSCRIPTION_DIR = Path(os.environ.get("SUBSCRIPTION_DIR", "/etc/bypassproxy/subscriptions.d"))
SUBSCRIPTION_INFO = Path(os.environ.get("SUBSCRIPTION_INFO", "/etc/bypassproxy/subscription-cache.d/subscription-info.json"))
SUBSCRIPTION_LAST_DIR = Path(os.environ.get("SUBSCRIPTION_LAST_DIR", str(SUBSCRIPTION_INFO.parent / "last")))
OUTBOUNDS_JSON = Path(os.environ.get("OUTBOUNDS_JSON", "/etc/bypassproxy/outbounds.json"))
SING_BOX_CONFIG = Path(os.environ.get("SING_BOX_CONFIG", "/etc/sing-box/config.json"))
MIHOMO_CONFIG = Path(os.environ.get("MIHOMO_CONFIG", "/etc/mihomo/config.yaml"))
CUSTOM_RULES_JSON = Path(os.environ.get("CUSTOM_RULES_JSON", "/etc/bypassproxy/custom-rules.json"))
DEVICE_ALIASES_JSON = Path(os.environ.get("DEVICE_ALIASES_JSON", "/etc/bypassproxy/device-aliases.json"))
DEVICE_POLICIES_JSON = Path(os.environ.get("DEVICE_POLICIES_JSON", "/etc/bypassproxy/device-policies.json"))
TRAFFIC_STATS_JSON = Path(os.environ.get("TRAFFIC_STATS_JSON", "/etc/bypassproxy/traffic-stats.json"))
FAILOPEN_FLAG = Path(os.environ.get("FAILOPEN_FLAG", "/run/bypassproxy-failopen"))
SESSION_KEY_FILE = Path(os.environ.get("SESSION_KEY_FILE", "/etc/bypassproxy/.session-key"))
SESSION_TTL_SECONDS = 30 * 24 * 3600
STATIC_DIR = Path(os.environ.get("ADMIN_UI_DIR", "/usr/local/share/bypassproxy-admin"))
MAX_JSON_BODY_BYTES = 2 * 1024 * 1024
_CONF_LOCK = threading.Lock()
_AUTH_LOCK = threading.Lock()
_LOGIN_FAILURES: dict[str, tuple[int, float]] = {}


def parse_conf_value(value: str) -> str:
    try:
        parts = shlex.split(value, comments=False, posix=True)
    except ValueError:
        return value
    if len(parts) == 1:
        return parts[0]
    return value


def read_conf() -> dict[str, str]:
    values = {}
    if CONF.exists():
        for raw in CONF.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = parse_conf_value(value.strip())
    defaults = {
        "LAN_IP": "192.168.3.88",
        "PROXY_PORT": "7890",
        "PANEL_PORT": "9091",
        "PANEL_SECRET": "abc123",
        "ADMIN_PORT": "8088",
    }
    defaults.update(values)
    return defaults


def current_kernel() -> str:
    return "mihomo" if read_conf().get("KERNEL", "sing-box").strip().lower() == "mihomo" else "sing-box"


def kernel_service() -> str:
    return "mihomo" if current_kernel() == "mihomo" else "sing-box"


def kernel_config_command() -> list[str]:
    return ["mihomo", "-t", "-f", str(MIHOMO_CONFIG)] if current_kernel() == "mihomo" else ["sing-box", "check", "-C", "/etc/sing-box"]


def kernel_render_command() -> tuple[list[str], dict[str, str]]:
    if current_kernel() == "mihomo":
        return (
            ["/usr/local/sbin/bypassproxy-kernel.sh", "render"],
            {
                "ROUTER_CONF": str(CONF),
                "APP_DIR": str(APP_DIR),
                "OUTBOUNDS_JSON": str(OUTBOUNDS_JSON),
                "DEVICE_POLICIES_JSON": str(device_policies_path()),
            },
        )
    return (
        ["python3", str(APP_DIR / "scripts/render-config.py")],
        {
            "ROUTER_CONF": str(CONF),
            "OUTBOUNDS_JSON": str(OUTBOUNDS_JSON),
            "OUTPUT": str(SING_BOX_CONFIG),
            "CUSTOM_RULES_JSON": str(custom_rules_path()),
            "DEVICE_POLICIES_JSON": str(device_policies_path()),
        },
    )


def quote_value(value: str) -> str:
    return "'" + value.replace("'", "'\\''") + "'"


def custom_rules_path() -> Path:
    configured = os.environ.get("CUSTOM_RULES_JSON") or read_conf().get("CUSTOM_RULES_JSON") or str(CUSTOM_RULES_JSON)
    return Path(configured)


def device_aliases_path() -> Path:
    configured = os.environ.get("DEVICE_ALIASES_JSON") or read_conf().get("DEVICE_ALIASES_JSON") or str(DEVICE_ALIASES_JSON)
    return Path(configured)


def write_private_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        tmp_path.chmod(0o600)
    except OSError:
        pass
    os.replace(tmp_path, path)


def normalize_device_aliases(raw: object) -> dict[str, str]:
    if not isinstance(raw, dict):
        raise ValueError("设备备注必须是 JSON 对象")
    result: dict[str, str] = {}
    for key, val in raw.items():
        ip_str = str(ipaddress.ip_address(str(key).strip()))
        alias = str(val or "").strip()
        if alias:
            result[ip_str] = alias[:32]
    return result


def load_device_aliases() -> dict[str, str]:
    path = device_aliases_path()
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
        return normalize_device_aliases(raw)
    except Exception:
        return {}


def save_device_aliases(data: dict) -> dict[str, str]:
    with _CONF_LOCK:
        if "aliases" in data and isinstance(data["aliases"], dict):
            aliases = normalize_device_aliases(data["aliases"])
        elif "ip" in data:
            aliases = load_device_aliases()
            ip_str = str(ipaddress.ip_address(str(data.get("ip") or "").strip()))
            name = str(data.get("name") or "").strip()[:32]
            if name:
                aliases[ip_str] = name
            else:
                aliases.pop(ip_str, None)
        else:
            aliases = normalize_device_aliases(data)
        write_private_json(device_aliases_path(), aliases)
        return aliases


def device_policies_path() -> Path:
    configured = os.environ.get("DEVICE_POLICIES_JSON") or read_conf().get("DEVICE_POLICIES_JSON") or str(DEVICE_POLICIES_JSON)
    return Path(configured)


def load_device_policies() -> dict[str, str]:
    return read_device_policies_file(device_policies_path())


def save_device_policies(data: dict) -> dict[str, str]:
    raw = data.get("policies") if isinstance(data.get("policies"), dict) else data
    if not isinstance(raw, dict):
        raise ValueError("设备分流策略必须是 JSON 对象")
    cleaned = normalize_device_policies(raw)
    with _CONF_LOCK:
        write_private_json(device_policies_path(), cleaned)
    return cleaned


def available_proxy_groups() -> list[str]:
    groups: list[str] = []
    try:
        proxies = clash_api_request("GET", "/proxies").get("proxies", {})
        if isinstance(proxies, dict):
            for name, entry in proxies.items():
                if not isinstance(entry, dict) or not isinstance(entry.get("all"), list):
                    continue
                upper = str(name).strip().upper()
                if upper in {"DIRECT", "REJECT", "GLOBAL"}:
                    continue
                if str(name) not in groups:
                    groups.append(str(name))
    except Exception:
        pass
    return groups


def notification_settings(conf: dict[str, str] | None = None) -> dict:
    cfg = conf if conf is not None else read_conf()
    return {
        "enabled": is_flag_enabled(cfg, "NOTIFY_ENABLE", False),
        "type": (cfg.get("NOTIFY_TYPE") or "webhook").strip().lower(),
        "url": cfg.get("NOTIFY_URL", ""),
        "tgToken": cfg.get("NOTIFY_TG_TOKEN", ""),
        "tgChatId": cfg.get("NOTIFY_TG_CHAT_ID", ""),
        "quotaPct": cfg.get("NOTIFY_QUOTA_PCT", "85") or "85",
        "expireDays": cfg.get("NOTIFY_EXPIRE_DAYS", "3") or "3",
    }


def _skip_dns_name(buf: bytes, offset: int) -> int:
    while offset < len(buf):
        length = buf[offset]
        if length == 0:
            return offset + 1
        if (length & 0xC0) == 0xC0:
            return offset + 2
        offset += 1 + length
    return offset


def _dns_query_a(domain: str, server: str, port: int, timeout: float = 2.5) -> dict:
    txid = random.randint(0, 65535)
    header = struct.pack("!HHHHHH", txid, 0x0100, 1, 0, 0, 0)
    qname = b"".join(bytes([len(part)]) + part.encode("idna") for part in domain.strip(".").split(".") if part) + b"\x00"
    packet = header + qname + struct.pack("!HH", 1, 1)
    started = time.monotonic()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        sock.sendto(packet, (server, port))
        data, _ = sock.recvfrom(2048)
    except Exception as exc:
        return {"ok": False, "ips": [], "latencyMs": int((time.monotonic() - started) * 1000), "error": str(exc)}
    finally:
        sock.close()
    latency_ms = max(1, int((time.monotonic() - started) * 1000))
    if len(data) < 12 or struct.unpack("!H", data[:2])[0] != txid:
        return {"ok": False, "ips": [], "latencyMs": latency_ms, "error": "DNS 响应无效"}
    qdcount, ancount = struct.unpack("!HH", data[4:8])
    offset = 12
    for _ in range(qdcount):
        offset = _skip_dns_name(data, offset) + 4
    ips: list[str] = []
    for _ in range(ancount):
        if offset >= len(data):
            break
        offset = _skip_dns_name(data, offset)
        if offset + 10 > len(data):
            break
        rtype, _rclass, _ttl, rdlen = struct.unpack("!HHIH", data[offset:offset + 10])
        offset += 10
        if rtype == 1 and rdlen == 4 and offset + 4 <= len(data):
            ips.append(socket.inet_ntoa(data[offset:offset + 4]))
        offset += rdlen
    return {"ok": bool(ips), "ips": ips, "latencyMs": latency_ms}


def _match_srs_ruleset(srs_name: str, target: str) -> bool:
    rule_path = Path("/etc/bypassproxy/rules") / f"{srs_name}.srs"
    if not rule_path.is_file():
        return False
    res = run_command(["sing-box", "rule-set", "match", "-f", "binary", str(rule_path), target], timeout=5)
    return bool(res["ok"] and "match " in (res.get("output") or ""))


def diagnose_domain(target: str, source_ip: str = "") -> dict:
    raw = str(target or "").strip()
    if not raw:
        raise ValueError("请输入要诊断的域名或 IP")
    conf = read_conf()
    dns1 = (conf.get("DNS1") or "223.5.5.5").strip()
    tun_dns_port = int(conf.get("TUN_DNS_PORT") or "1053")

    is_ip = False
    try:
        normalized = str(ipaddress.ip_address(raw))
        is_ip = True
    except ValueError:
        normalized = normalize_custom_domain(raw)

    router_dns = {"ok": True, "ips": [normalized], "latencyMs": 0}
    upstream_dns = {"ok": True, "ips": [normalized], "latencyMs": 0}
    if not is_ip:
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_router = pool.submit(_dns_query_a, normalized, "127.0.0.1", tun_dns_port)
            f_cn = pool.submit(_dns_query_a, normalized, dns1, 53)
            router_dns = f_router.result()
            upstream_dns = f_cn.result()

    resolved_ips = list(router_dns.get("ips") or [])
    ip_checks = [normalized] if is_ip else resolved_ips
    cn_matched_ips: set[str] = set()
    cn_domain_matched = False
    adblock_matched = False
    with ThreadPoolExecutor(max_workers=4) as pool:
        f_cn_dom = None if is_ip else pool.submit(_match_srs_ruleset, "geosite-cn", normalized)
        f_ads = None if (is_ip or not is_flag_enabled(conf, "ADBLOCK_ENABLE", False)) else pool.submit(_match_srs_ruleset, "geosite-category-ads-all", normalized)
        f_ips = {ip: pool.submit(_match_srs_ruleset, "geoip-cn", ip) for ip in ip_checks[:6]}
        if f_cn_dom:
            cn_domain_matched = f_cn_dom.result()
        if f_ads:
            adblock_matched = f_ads.result()
        for ip, fut in f_ips.items():
            if fut.result():
                cn_matched_ips.add(ip)

    custom_rules = load_custom_rules()
    device_policies = load_device_policies()
    proxy_mode = current_proxy_mode()
    evaluation = evaluate_domain_route(
        normalized,
        proxy_mode=proxy_mode,
        custom_rules=custom_rules,
        device_policies=device_policies,
        values=conf,
        source_ip=source_ip,
        resolved_ips=resolved_ips,
        cn_matched_ips=cn_matched_ips,
        cn_domain_matched=cn_domain_matched,
        adblock_matched=adblock_matched,
    )
    dns_differs = bool(
        not is_ip
        and router_dns.get("ips")
        and upstream_dns.get("ips")
        and set(router_dns["ips"]) != set(upstream_dns["ips"])
    )
    return {
        "ok": True,
        "target": normalized,
        "isIp": is_ip,
        "sourceIp": source_ip.strip(),
        "proxyMode": proxy_mode,
        "routerDns": {"server": f"127.0.0.1:{tun_dns_port}", **router_dns},
        "upstreamDns": {"server": f"{dns1}:53", **upstream_dns},
        "dnsDiffers": dns_differs,
        "evaluation": evaluation,
    }


def _probe_via_proxy(opener, url: str, headers: dict[str, str] | None = None, timeout: float = 8.0) -> tuple[int, str, int, str]:
    req = Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            **(headers or {}),
        },
    )
    started = time.monotonic()
    try:
        with opener.open(req, timeout=timeout) as resp:
            body = resp.read(16384).decode("utf-8", errors="replace")
            final_url = resp.geturl() or url
            return resp.status, body, max(1, int((time.monotonic() - started) * 1000)), final_url
    except HTTPError as exc:
        body = exc.read(4096).decode("utf-8", errors="replace")
        final_url = exc.geturl() or url
        return exc.code, body, max(1, int((time.monotonic() - started) * 1000)), final_url


def egress_check(scope: str = "rule") -> dict:
    conf = read_conf()
    use_rule = str(scope or "rule").strip().lower() != "proxy"
    port = (conf.get("PROXY_PORT") or "7890") if use_rule else (conf.get("SPEED_TEST_PORT") or "7891")
    proxy_url = f"http://127.0.0.1:{port}"
    opener = build_opener(ProxyHandler({"http": proxy_url, "https": proxy_url}))

    def _resolve_chain(proxies: dict, group_name: str) -> str:
        cur = str((proxies.get(group_name) or {}).get("now") or "").strip()
        if not cur:
            return ""
        if cur in proxies and proxies[cur].get("now"):
            leaf = str(proxies[cur].get("now") or "").strip()
            if leaf in proxies and proxies[leaf].get("now"):
                return f"{cur} → {proxies[leaf].get('now')}"
            return f"{cur} ({leaf})"
        return cur

    active_node = ""
    ai_node = ""
    stream_node = ""
    try:
        proxies = clash_api_request("GET", "/proxies").get("proxies", {})
        if isinstance(proxies, dict):
            pk = "PROXY" if "PROXY" in proxies else ("proxy" if "proxy" in proxies else "")
            if pk:
                active_node = _resolve_chain(proxies, pk)
            if "🤖 AI 服务" in proxies:
                ai_node = _resolve_chain(proxies, "🤖 AI 服务")
            if "🎬 海外流媒体" in proxies:
                stream_node = _resolve_chain(proxies, "🎬 海外流媒体")
    except Exception:
        pass

    RESTRICTED_AI = {"CN", "HK", "MO", "RU", "BY", "KP", "IR", "SY", "CU"}

    def probe_ip() -> dict:
        for url in ("https://ipinfo.io/json", "http://ip-api.com/json/?lang=zh-CN"):
            try:
                status, body, ms, _final = _probe_via_proxy(opener, url, timeout=8.0)
                if status == 200 and body.strip().startswith("{"):
                    data = json.loads(body)
                    return {
                        "ip": data.get("ip") or data.get("query") or "",
                        "country": str(data.get("country") or data.get("countryCode") or "").upper(),
                        "city": data.get("city") or "",
                        "org": data.get("org") or data.get("isp") or "",
                        "latencyMs": ms,
                    }
            except Exception:
                continue
        return {"ip": "", "country": "", "city": "", "org": "", "latencyMs": 0}

    def check_simple(name: str, url: str, expect: tuple[int, ...]) -> dict:
        try:
            status, _body, ms, _final = _probe_via_proxy(opener, url, timeout=7.0)
            ok = status in expect
            return {"name": name, "status": "ok" if ok else "blocked", "detail": f"HTTP {status}" if not ok else "可访问", "latencyMs": ms}
        except Exception as exc:
            return {"name": name, "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    def check_cf_trace(name: str, url: str) -> dict:
        try:
            status, body, ms, _final = _probe_via_proxy(opener, url, timeout=7.0)
            loc_match = re.search(r"loc=([A-Z]+)", body)
            loc = loc_match.group(1) if loc_match else ""
            if status in (200, 403) and loc and loc not in RESTRICTED_AI:
                return {"name": name, "status": "ok", "detail": f"可用 (CF {loc})", "latencyMs": ms}
            if loc in RESTRICTED_AI:
                return {"name": name, "status": "blocked", "detail": f"地区受限 ({loc})", "latencyMs": ms}
            return {"name": name, "status": "limited" if status < 500 else "blocked", "detail": f"HTTP {status}", "latencyMs": ms}
        except Exception as exc:
            return {"name": name, "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    def _ai_region_hint(ai_loc: str, fallback_country: str) -> str:
        return (ai_loc or fallback_country or "").upper()

    def check_gemini(region_code: str) -> dict:
        try:
            status, body, ms, final_url = _probe_via_proxy(opener, "https://gemini.google.com/app", timeout=8.0)
            low_url = final_url.lower()
            low_body = body.lower()
            if "/faq" in low_url or "unsupported" in low_url or "regionnotsupported" in low_body or "gemini isn't currently supported" in low_body:
                return {"name": "Gemini", "status": "blocked", "detail": f"地区不支持 ({region_code or '受限'})", "latencyMs": ms}
            if status == 200:
                if region_code in RESTRICTED_AI:
                    return {"name": "Gemini", "status": "blocked", "detail": f"地区受限 ({region_code})", "latencyMs": ms}
                return {"name": "Gemini", "status": "ok", "detail": f"可用{f' ({region_code})' if region_code else ''}", "latencyMs": ms}
            if status == 403:
                return {"name": "Gemini", "status": "blocked", "detail": "拒绝访问 (HTTP 403)", "latencyMs": ms}
            return {"name": "Gemini", "status": "limited" if status < 500 else "blocked", "detail": f"HTTP {status}", "latencyMs": ms}
        except Exception as exc:
            return {"name": "Gemini", "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    def check_agy(region_code: str) -> dict:
        try:
            web_st, web_body, ms1, final_url = _probe_via_proxy(opener, "https://antigravity.google/", timeout=8.0)
            api_st, _api_body, ms2, _api_url = _probe_via_proxy(opener, "https://aisandbox-pa.googleapis.com/", timeout=7.0)
            ms = max(ms1, ms2)
            low_url = final_url.lower()
            if "unsupported" in low_url or "not available in your country" in web_body.lower():
                return {"name": "Antigravity (AGY)", "status": "blocked", "detail": f"地区不支持 ({region_code or '受限'})", "latencyMs": ms}
            api_reachable = api_st in (200, 400, 401, 404)
            if web_st == 200 and api_reachable:
                if region_code in RESTRICTED_AI:
                    return {"name": "Antigravity (AGY)", "status": "blocked", "detail": f"地区受限 ({region_code})", "latencyMs": ms}
                return {"name": "Antigravity (AGY)", "status": "ok", "detail": f"官网与 API 可达{f' ({region_code})' if region_code else ''}", "latencyMs": ms}
            if web_st == 403 or api_st == 403:
                return {"name": "Antigravity (AGY)", "status": "blocked", "detail": f"受限 (Web {web_st}/API {api_st})", "latencyMs": ms}
            return {"name": "Antigravity (AGY)", "status": "limited", "detail": f"Web {web_st} / API {api_st}", "latencyMs": ms}
        except Exception as exc:
            return {"name": "Antigravity (AGY)", "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    def check_aistudio(region_code: str) -> dict:
        try:
            status, body, ms, final_url = _probe_via_proxy(opener, "https://aistudio.google.com/", timeout=8.0)
            if "unavailable" in final_url.lower() or "not available in your region" in body.lower():
                return {"name": "AI Studio", "status": "blocked", "detail": f"地区不支持 ({region_code or '受限'})", "latencyMs": ms}
            if status in (200, 302):
                if region_code in RESTRICTED_AI:
                    return {"name": "AI Studio", "status": "blocked", "detail": f"地区受限 ({region_code})", "latencyMs": ms}
                return {"name": "AI Studio", "status": "ok", "detail": f"可用{f' ({region_code})' if region_code else ''}", "latencyMs": ms}
            return {"name": "AI Studio", "status": "blocked" if status >= 400 else "limited", "detail": f"HTTP {status}", "latencyMs": ms}
        except Exception as exc:
            return {"name": "AI Studio", "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    def check_netflix() -> dict:
        try:
            full_status, _, ms, _ = _probe_via_proxy(opener, "https://www.netflix.com/title/81280792", timeout=7.0)
            if full_status == 200:
                return {"name": "Netflix", "status": "ok", "detail": "全解锁非自制剧", "latencyMs": ms}
            orig_status, _, ms2, _ = _probe_via_proxy(opener, "https://www.netflix.com/title/70143836", timeout=7.0)
            if orig_status == 200:
                return {"name": "Netflix", "status": "limited", "detail": "仅解锁自制剧", "latencyMs": ms2}
            return {"name": "Netflix", "status": "blocked", "detail": f"受限 (HTTP {full_status})", "latencyMs": ms}
        except Exception as exc:
            return {"name": "Netflix", "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    def check_disney() -> dict:
        try:
            status, _body, ms, final_url = _probe_via_proxy(opener, "https://www.disneyplus.com/", timeout=7.0)
            if "unavailable" in final_url.lower():
                return {"name": "Disney+", "status": "blocked", "detail": "地区不支持", "latencyMs": ms}
            if status in (200, 301, 302):
                return {"name": "Disney+", "status": "ok", "detail": "可访问", "latencyMs": ms}
            return {"name": "Disney+", "status": "blocked" if status >= 400 else "limited", "detail": f"HTTP {status}", "latencyMs": ms}
        except Exception as exc:
            return {"name": "Disney+", "status": "blocked", "detail": str(exc)[:60], "latencyMs": 0}

    with ThreadPoolExecutor(max_workers=9) as pool:
        f_ip = pool.submit(probe_ip)
        f_chatgpt = pool.submit(check_cf_trace, "ChatGPT", "https://chatgpt.com/cdn-cgi/trace")
        f_claude = pool.submit(check_cf_trace, "Claude", "https://claude.ai/cdn-cgi/trace")
        f_grok = pool.submit(check_cf_trace, "Grok", "https://grok.com/cdn-cgi/trace")
        f_google = pool.submit(check_simple, "Google", "https://www.google.com/generate_204", (200, 204))
        f_yt = pool.submit(check_simple, "YouTube", "https://www.youtube.com/generate_204", (200, 204))
        f_nf = pool.submit(check_netflix)
        f_dp = pool.submit(check_disney)

        exit_info = f_ip.result()
        chatgpt_res = f_chatgpt.result()
        claude_res = f_claude.result()
        # Extract CF region of the AI egress route (accurate even when 🤖 AI 服务 uses a separate node from PROXY)
        ai_loc_match = re.search(r"\((?:CF )?([A-Z]{2})\)", f"{chatgpt_res.get('detail','')} {claude_res.get('detail','')}")
        ai_region = _ai_region_hint(ai_loc_match.group(1) if ai_loc_match else "", exit_info.get("country", ""))

        f_gemini = pool.submit(check_gemini, ai_region)
        f_agy = pool.submit(check_agy, ai_region)
        f_aistudio = pool.submit(check_aistudio, ai_region)

        services = [
            f_gemini.result(),
            f_agy.result(),
            f_aistudio.result(),
            chatgpt_res,
            claude_res,
            f_grok.result(),
            f_google.result(),
            f_yt.result(),
            f_nf.result(),
            f_dp.result(),
        ]

    return {
        "ok": True,
        "scope": "rule" if use_rule else "proxy",
        "activeNode": active_node,
        "aiNode": ai_node,
        "streamNode": stream_node,
        "exit": exit_info,
        "services": services,
    }

class DeviceTrafficTracker:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seen: dict[str, tuple[int, int, bool, str]] = {}
        self._rates: dict[str, tuple[float, float, int]] = {}
        self._daily: dict[str, dict[str, dict[str, int]]] = {}
        self._last_poll = 0.0
        self._last_flush = 0.0
        self._kernel_fail_streak = 0
        self._load_stats()

    def _today(self) -> str:
        return time.strftime("%Y-%m-%d")

    def _load_stats(self) -> None:
        try:
            raw = json.loads(TRAFFIC_STATS_JSON.read_text(encoding="utf-8-sig"))
            if isinstance(raw, dict):
                self._daily = {
                    str(day): {
                        str(ip): {
                            "directUp": int(v.get("directUp", 0)),
                            "directDown": int(v.get("directDown", 0)),
                            "proxyUp": int(v.get("proxyUp", 0)),
                            "proxyDown": int(v.get("proxyDown", 0)),
                        }
                        for ip, v in entries.items()
                        if isinstance(v, dict)
                    }
                    for day, entries in raw.items()
                    if isinstance(entries, dict)
                }
        except Exception:
            self._daily = {}

    def _flush(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_flush < 30.0:
            return
        with self._lock:
            keys = sorted(self._daily.keys())
            while len(keys) > 7:
                self._daily.pop(keys.pop(0), None)
            snapshot = json.loads(json.dumps(self._daily))
            self._last_flush = now
        try:
            write_private_json(TRAFFIC_STATS_JSON, snapshot)
        except OSError:
            pass

    def poll_once(self) -> None:
        try:
            payload = clash_api_request("GET", "/connections")
        except Exception:
            with self._lock:
                self._rates = {}
            self._check_watchdog(healthy=False)
            return
        self._check_watchdog(healthy=True)

        conns = payload.get("connections") or []
        now = time.monotonic()
        dt = max(1.0, now - self._last_poll) if self._last_poll else 5.0
        today = self._today()

        with self._lock:
            day_bucket = self._daily.setdefault(today, {})
            active_ids: set[str] = set()
            rate_acc: dict[str, list[float]] = {}

            for conn in conns:
                if not isinstance(conn, dict):
                    continue
                cid = str(conn.get("id") or "")
                meta = conn.get("metadata") or {}
                src_ip = str(meta.get("sourceIP") or "").strip()
                if not cid or not src_ip or src_ip == "127.0.0.1":
                    continue
                active_ids.add(cid)
                up = int(conn.get("upload") or 0)
                down = int(conn.get("download") or 0)
                chains = [str(item).upper() for item in (conn.get("chains") or [])]
                is_direct = any(ch == "DIRECT" for ch in chains)
                prev = self._seen.get(cid)
                if prev and prev[0] <= up and prev[1] <= down:
                    du = up - prev[0]
                    dd = down - prev[1]
                else:
                    du = up if not prev else 0
                    dd = down if not prev else 0
                self._seen[cid] = (up, down, is_direct, src_ip)

                dev = day_bucket.setdefault(src_ip, {"directUp": 0, "directDown": 0, "proxyUp": 0, "proxyDown": 0})
                if is_direct:
                    dev["directUp"] += du
                    dev["directDown"] += dd
                else:
                    dev["proxyUp"] += du
                    dev["proxyDown"] += dd

                acc = rate_acc.setdefault(src_ip, [0.0, 0.0, 0.0])
                acc[0] += du / dt
                acc[1] += dd / dt
                acc[2] += 1.0

            for stale in [k for k in self._seen if k not in active_ids]:
                self._seen.pop(stale, None)
            self._rates = {ip: (vals[0], vals[1], int(vals[2])) for ip, vals in rate_acc.items()}
            self._last_poll = now
        self._flush()

    def _check_watchdog(self, healthy: bool) -> None:
        conf = read_conf()
        if not is_flag_enabled(conf, "AUTO_FAILOPEN", False):
            self._kernel_fail_streak = 0
            return
        if healthy:
            self._kernel_fail_streak = 0
            if FAILOPEN_FLAG.exists():
                try:
                    mode = FAILOPEN_FLAG.read_text(encoding="utf-8").strip()
                except OSError:
                    mode = ""
                if mode == "auto":
                    run_command(["/usr/local/sbin/bypassproxy-forward.sh", "recover"], timeout=30)
                    try:
                        notify.send_notification("BypassProxy 自动恢复接管", "检测到代理内核已恢复响应，已自动解除应急直连状态。", level="info", conf=conf)
                    except Exception:
                        pass
            return
        # Only trigger auto Fail-Open if the active kernel unit is enabled (not manually paused).
        svc = kernel_service()
        if run_command(["systemctl", "is-enabled", svc], timeout=5)["code"] != 0:
            self._kernel_fail_streak = 0
            return
        self._kernel_fail_streak += 1
        if self._kernel_fail_streak >= 4 and not FAILOPEN_FLAG.exists():
            res = run_command(["/usr/local/sbin/bypassproxy-forward.sh", "fail-open"], timeout=30)
            if res["ok"]:
                try:
                    FAILOPEN_FLAG.write_text("auto\n", encoding="utf-8")
                except OSError:
                    pass
                try:
                    notify.send_notification("BypassProxy 触发应急直连", "代理内核连续无响应，已自动切换为 Fail-Open 应急直连以保障局域网联网。", level="warn", conf=conf)
                except Exception:
                    pass

    def summary(self) -> dict:
        today = self._today()
        with self._lock:
            bucket = self._daily.get(today, {})
            today_direct = sum(v["directUp"] + v["directDown"] for v in bucket.values())
            today_proxy = sum(v["proxyUp"] + v["proxyDown"] for v in bucket.values())
            today_bytes = today_direct + today_proxy
            up_bps = sum(val[0] for val in self._rates.values())
            down_bps = sum(val[1] for val in self._rates.values())
            active_conns = sum(val[2] for val in self._rates.values())
        return {
            "totalUpBps": int(up_bps),
            "totalDownBps": int(down_bps),
            "todayBytes": int(today_bytes),
            "todayProxyBytes": int(today_proxy),
            "todayDirectBytes": int(today_direct),
            "activeConnections": int(active_conns),
        }

    def devices_snapshot(self) -> dict:
        today = self._today()
        aliases = load_device_aliases()
        policies = load_device_policies()
        with self._lock:
            bucket = self._daily.get(today, {})
            all_ips = set(bucket.keys()) | set(self._rates.keys())
            devices = []
            for ip in all_ips:
                counters = bucket.get(ip, {"directUp": 0, "directDown": 0, "proxyUp": 0, "proxyDown": 0})
                up_bps, down_bps, active_conns = self._rates.get(ip, (0.0, 0.0, 0))
                direct_bytes = counters["directUp"] + counters["directDown"]
                proxy_bytes = counters["proxyUp"] + counters["proxyDown"]
                total_bytes = direct_bytes + proxy_bytes
                devices.append(
                    {
                        "ip": ip,
                        "alias": aliases.get(ip, ""),
                        "policy": policies.get(ip, "default"),
                        "directUp": counters["directUp"],
                        "directDown": counters["directDown"],
                        "proxyUp": counters["proxyUp"],
                        "proxyDown": counters["proxyDown"],
                        "directBytes": direct_bytes,
                        "proxyBytes": proxy_bytes,
                        "totalBytes": total_bytes,
                        "upBps": int(up_bps),
                        "downBps": int(down_bps),
                        "activeConns": active_conns,
                    }
                )
        devices.sort(key=lambda item: (item["upBps"] + item["downBps"], item["totalBytes"]), reverse=True)
        return {"ok": True, "date": today, "devices": devices}

    def start(self) -> None:
        def loop() -> None:
            while True:
                self.poll_once()
                time.sleep(5.0)
        threading.Thread(target=loop, daemon=True, name="bp-traffic-tracker").start()


_TRAFFIC_TRACKER = DeviceTrafficTracker()


def sync_settings() -> dict:
    conf = read_conf()
    return {
        "provider": conf.get("SYNC_PROVIDER", "webdav") or "webdav",
        "webdavUrl": conf.get("WEBDAV_URL", ""),
        "webdavUsername": conf.get("WEBDAV_USERNAME", ""),
        "webdavPath": conf.get("WEBDAV_PATH", "BypassProxy") or "BypassProxy",
        "hasPassword": bool(conf.get("WEBDAV_PASSWORD", "")),
        "s3Endpoint": conf.get("S3_ENDPOINT", ""),
        "s3Bucket": conf.get("S3_BUCKET", ""),
        "s3Region": conf.get("S3_REGION", "auto") or "auto",
        "s3AccessKey": conf.get("S3_ACCESS_KEY", ""),
        "s3Prefix": conf.get("S3_PREFIX", "BypassProxy") or "BypassProxy",
        "hasS3SecretKey": bool(conf.get("S3_SECRET_KEY", "")),
    }


def save_conf_updates(updates: dict[str, str]) -> None:
    if not updates:
        return
    with _CONF_LOCK:
        CONF.parent.mkdir(parents=True, exist_ok=True)
        lines = CONF.read_text(encoding="utf-8-sig").splitlines() if CONF.exists() else []
        remaining = dict(updates)
        result = []
        for line in lines:
            stripped = line.lstrip()
            matched_key = None
            if "=" in stripped and not stripped.startswith("#"):
                candidate = stripped.split("=", 1)[0].strip()
                if candidate in remaining:
                    matched_key = candidate
            if matched_key is not None:
                result.append(f"{matched_key}={quote_value(remaining.pop(matched_key))}")
            else:
                result.append(line)
        for key, value in remaining.items():
            result.append(f"{key}={quote_value(value)}")
        tmp_path = CONF.with_name(f".{CONF.name}.tmp.{os.getpid()}.{threading.get_ident()}")
        tmp_path.write_text("\n".join(result) + "\n", encoding="utf-8")
        try:
            tmp_path.chmod(0o600)
        except OSError:
            pass
        os.replace(tmp_path, CONF)


def save_conf_key(key: str, value: str) -> None:
    save_conf_updates({key: value})


def cidr_to_network(cidr: str) -> str:
    try:
        return str(ipaddress.ip_interface(cidr).network)
    except ValueError:
        return ""


def is_virtual_or_tunnel_interface(name: str) -> bool:
    prefixes = (
        "br-",
        "docker",
        "dummy",
        "ip6tnl",
        "lo",
        "sit",
        "sbtun",
        "tailscale",
        "tun",
        "veth",
        "virbr",
        "wg",
        "zt",
    )
    return name == "lo" or name.startswith(prefixes)



def empty_custom_rules() -> dict[str, list[str]]:
    return {"directDomains": [], "directIps": [], "proxyDomains": [], "proxyIps": []}


def normalize_custom_domain(value: str) -> str:
    value = str(value or "").strip().lower()
    if "://" in value:
        value = value.split("://", 1)[1]
    value = re.split(r"[/?#]", value, maxsplit=1)[0]
    value = value.split(":", 1)[0]
    value = value.lstrip("*.").strip(".")
    if not value or any(char.isspace() for char in value):
        raise ValueError(f"域名格式无效：{value or '(空)'}")
    return value


def normalize_custom_ip(value: str) -> str:
    value = str(value or "").strip()
    if not value:
        raise ValueError("IP/CIDR 不能为空")
    try:
        return str(ipaddress.ip_network(value, strict=False))
    except ValueError as exc:
        raise ValueError(f"IP/CIDR 格式无效：{value}") from exc


def normalize_custom_rules(data: dict) -> dict[str, list[str]]:
    rules = empty_custom_rules()
    aliases = {
        "directDomains": ["directDomains", "direct_domains"],
        "directIps": ["directIps", "direct_ips"],
        "proxyDomains": ["proxyDomains", "proxy_domains"],
        "proxyIps": ["proxyIps", "proxy_ips"],
    }
    seen_map = {k: set() for k in aliases}
    for key, names in aliases.items():
        raw_values = []
        for name in names:
            value = data.get(name)
            if isinstance(value, list):
                raw_values = value
                break
        for raw in raw_values:
            if key.endswith("Ips"):
                value = normalize_custom_ip(raw)
                target_key = key
            else:
                raw_str = str(raw or "").strip()
                ip_val = None
                try:
                    ip_val = str(ipaddress.ip_network(raw_str, strict=False))
                except ValueError:
                    ip_val = None
                if ip_val is not None:
                    target_key = "directIps" if key == "directDomains" else "proxyIps"
                    value = ip_val
                else:
                    target_key = key
                    value = normalize_custom_domain(raw)
            if value not in seen_map[target_key]:
                seen_map[target_key].add(value)
                rules[target_key].append(value)
    return rules


def load_custom_rules() -> dict[str, list[str]]:
    path = custom_rules_path()
    if not path.exists():
        return empty_custom_rules()
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError("自定义分流规则必须是 JSON 对象")
    return normalize_custom_rules(data)


def save_custom_rules(data: dict) -> dict[str, list[str]]:
    rules = normalize_custom_rules(data)
    with _CONF_LOCK:
        write_private_json(custom_rules_path(), rules)
    return rules


def quick_add_custom_rule(target: str, mode: str) -> tuple[str, dict[str, list[str]]]:
    mode = str(mode or "").strip().lower()
    if mode not in {"direct", "proxy"}:
        raise ValueError("分流模式无效，请使用 direct 或 proxy")
    raw_target = str(target or "").strip()
    if not raw_target:
        raise ValueError("目标域名或 IP 不能为空")
    try:
        norm = str(ipaddress.ip_network(raw_target, strict=False))
        target_key = "directIps" if mode == "direct" else "proxyIps"
        opposite_key = "proxyIps" if mode == "direct" else "directIps"
    except ValueError:
        norm = normalize_custom_domain(raw_target)
        target_key = "directDomains" if mode == "direct" else "proxyDomains"
        opposite_key = "proxyDomains" if mode == "direct" else "directDomains"
    with _CONF_LOCK:
        rules = load_custom_rules()
        rules[opposite_key] = [item for item in rules[opposite_key] if item != norm]
        if norm not in rules[target_key]:
            rules[target_key].append(norm)
        rules = normalize_custom_rules(rules)
        write_private_json(custom_rules_path(), rules)
    return norm, rules


def list_network_interfaces() -> list[dict[str, str]]:
    result = run_command(["ip", "-4", "-o", "addr", "show"], timeout=8)
    if not result["ok"]:
        return []
    items: list[dict[str, str]] = []
    seen: set[str] = set()
    for line in result["stdout"].splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        name = parts[1]
        cidr = parts[3]
        if is_virtual_or_tunnel_interface(name):
            continue
        address = cidr.split("/", 1)[0]
        network = cidr_to_network(cidr)
        key = f"{name}:{cidr}"
        if key in seen:
            continue
        seen.add(key)
        items.append({"name": name, "address": address, "cidr": cidr, "network": network})
    return items


def detect_lan_settings(preferred_if: str = "") -> dict[str, str]:
    interfaces = list_network_interfaces()
    chosen = None
    if preferred_if:
        chosen = next((item for item in interfaces if item["name"] == preferred_if), None)
    if chosen is None:
        route = run_command(["ip", "route", "show", "default"], timeout=8)
        default_if = ""
        if route["ok"]:
            match = re.search(r"\bdev\s+(\S+)", route["stdout"])
            if match:
                default_if = match.group(1)
        if default_if:
            chosen = next((item for item in interfaces if item["name"] == default_if), None)
    if chosen is None and interfaces:
        chosen = interfaces[0]
    return {
        "LAN_IF": chosen["name"] if chosen else "",
        "LAN_IP": chosen["address"] if chosen else "",
        "LAN_NET": chosen["network"] if chosen else "",
    }


def run_command(args: list[str], timeout: int = 120, env: dict[str, str] | None = None) -> dict:
    merged_env = os.environ.copy()
    if env:
        merged_env.update(env)
    try:
        completed = subprocess.run(
            args,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            env=merged_env,
        )
        return {
            "ok": completed.returncode == 0,
            "code": completed.returncode,
            "stdout": completed.stdout,
            "stderr": completed.stderr,
            "output": (completed.stdout + completed.stderr).strip(),
        }
    except FileNotFoundError as exc:
        return {"ok": False, "code": 127, "stdout": "", "stderr": str(exc), "output": str(exc)}
    except subprocess.TimeoutExpired as exc:
        stdout = exc.stdout or ""
        stderr = exc.stderr or ""
        return {"ok": False, "code": 124, "stdout": stdout, "stderr": stderr, "output": f"{stdout}{stderr}\n命令超时".strip()}


def action_steps(action: str, data: dict) -> list[tuple[str, list[str], int, dict[str, str] | None]]:
    router_env = {"ROUTER_CONF": str(CONF)}
    render_cmd, render_env = kernel_render_command()
    svc = kernel_service()
    def sync_env_from_data() -> dict[str, str]:
        env = dict(router_env)
        mapping = {
            "provider": "BYPASSPROXY_SYNC_PROVIDER",
            "webdavUrl": "BYPASSPROXY_WEBDAV_URL",
            "webdavUsername": "BYPASSPROXY_WEBDAV_USERNAME",
            "webdavPassword": "BYPASSPROXY_WEBDAV_PASSWORD",
            "webdavPath": "BYPASSPROXY_WEBDAV_PATH",
            "s3Endpoint": "BYPASSPROXY_S3_ENDPOINT",
            "s3Bucket": "BYPASSPROXY_S3_BUCKET",
            "s3Region": "BYPASSPROXY_S3_REGION",
            "s3AccessKey": "BYPASSPROXY_S3_ACCESS_KEY",
            "s3SecretKey": "BYPASSPROXY_S3_SECRET_KEY",
            "s3Prefix": "BYPASSPROXY_S3_PREFIX",
        }
        for source, target in mapping.items():
            value = str(data.get(source) or "").strip()
            if value:
                env[target] = value
        return env
    if action == "update-subscription":
        sub_env = dict(router_env)
        subscription_id = str(data.get("subscriptionId") or "").strip()
        if subscription_id:
            sub_env["BYPASSPROXY_SUBSCRIPTION_ID"] = subscription_id
        if data.get("direct"):
            sub_env["BYPASSPROXY_DIRECT_DOWNLOAD"] = "1"
        return [
            ("更新订阅", ["/usr/local/sbin/bypassproxy-update-subscription.sh"], 240, sub_env),
            ("生成配置", render_cmd, 60, render_env),
            ("检查配置", kernel_config_command(), 60, None),
            (f"重启 {svc}", ["systemctl", "restart", svc], 40, None),
        ]
    if action == "apply-config":
        return [
            ("生成配置", render_cmd, 60, render_env),
            ("检查配置", kernel_config_command(), 60, None),
            (f"重启 {svc}", ["systemctl", "restart", svc], 40, None),
        ]
    if action == "apply-rules-and-config":
        return [
            ("同步规则集", ["/usr/local/sbin/bypassproxy-update-rulesets.sh"], 180, router_env),
            ("生成配置", render_cmd, 60, render_env),
            ("检查配置", kernel_config_command(), 60, None),
            (f"重启 {svc}", ["systemctl", "restart", svc], 40, None),
        ]
    if action == "check-config":
        return [("检查配置", kernel_config_command(), 60, None)]
    if action == "check-mihomo":
        return [("check mihomo", ["/usr/local/sbin/bypassproxy-kernel.sh", "check"], 120, {"ROUTER_CONF": str(CONF), "APP_DIR": str(APP_DIR), "OUTBOUNDS_JSON": str(OUTBOUNDS_JSON)})]
    if action == "switch-kernel-sing-box":
        return [("switch to sing-box", ["/usr/local/sbin/bypassproxy-kernel.sh", "switch", "sing-box"], 180, {"ROUTER_CONF": str(CONF), "APP_DIR": str(APP_DIR), "OUTBOUNDS_JSON": str(OUTBOUNDS_JSON)})]
    if action == "switch-kernel-mihomo":
        return [("switch to mihomo", ["/usr/local/sbin/bypassproxy-kernel.sh", "switch", "mihomo"], 300, {"ROUTER_CONF": str(CONF), "APP_DIR": str(APP_DIR), "OUTBOUNDS_JSON": str(OUTBOUNDS_JSON)})]
    if action == "restart-sing-box":
        return [(f"重启 {svc}", ["systemctl", "restart", svc], 40, None)]
    if action == "pause-proxy":
        return [("暂停代理服务", ["systemctl", "disable", "--now", svc], 40, None)]
    if action == "resume-proxy":
        return [
            ("生成配置", render_cmd, 60, render_env),
            ("检查配置", kernel_config_command(), 60, None),
            ("恢复代理服务", ["systemctl", "enable", "--now", svc], 40, None),
            ("应用转发/NAT", ["/usr/local/sbin/bypassproxy-forward.sh", "recover"], 60, router_env),
        ]
    if action in {"enable-tun", "disable-tun"}:
        return [
            ("生成配置", render_cmd, 60, render_env),
            ("检查配置", kernel_config_command(), 60, None),
            (f"重启 {svc}", ["systemctl", "restart", svc], 40, None),
            ("更新转发/NAT", ["/usr/local/sbin/bypassproxy-forward.sh"], 60, router_env),
        ]
    if action == "fail-open":
        return [("开启应急直连（Fail-Open）", ["/usr/local/sbin/bypassproxy-forward.sh", "fail-open"], 40, router_env)]
    if action == "recover-failopen":
        return [("恢复旁路由代理接管", ["/usr/local/sbin/bypassproxy-forward.sh", "recover"], 60, router_env)]
    if action == "update-rulesets":
        return [("更新国内分流规则", ["/usr/local/sbin/bypassproxy-update-rulesets.sh"], 180, router_env)]
    if action == "update-webui":
        return [("更新节点面板", ["/usr/local/sbin/bypassproxy-update-webui.sh"], 240, router_env)]
    if action == "update-core":
        return [("更新 BypassProxy 脚本", ["/usr/local/sbin/bypassproxy-update-core.sh"], 360, router_env)]
    if action == "diagnose-network":
        return [("网络诊断", ["/usr/local/sbin/bypassproxy-diagnose-network.sh"], 180, router_env)]
    if action == "test-lan-client":
        return [("旁路由模拟测试", ["/usr/local/sbin/bypassproxy-client-test.sh"], 120, router_env)]
    if action == "speed-test":
        return [("节点下载测速", ["/usr/local/sbin/bypassproxy-speed-test.sh"], 90, router_env)]
    if action == "repair":
        return [("一键修复", ["/usr/local/sbin/bypassproxy-repair.sh"], 300, router_env)]
    if action == "apply-forwarding":
        return [
            ("启用转发定时器", ["systemctl", "enable", "--now", "bypassproxy-forward.timer"], 40, None),
            ("应用转发/NAT", ["/usr/local/sbin/bypassproxy-forward.sh", "recover"], 60, router_env),
        ]
    if action == "disable-forwarding":
        return [
            ("停用转发定时器", ["systemctl", "disable", "--now", "bypassproxy-forward.timer"], 40, None),
            ("清理转发/NAT", ["/usr/local/sbin/bypassproxy-forward.sh", "stop"], 60, router_env),
        ]
    if action == "backup-local":
        return [("创建本地备份", ["/usr/local/sbin/bypassproxy-backup-sync.sh", "backup"], 120, router_env)]
    if action == "sync-test":
        return [("测试远程同步连接", ["/usr/local/sbin/bypassproxy-backup-sync.sh", "test"], 120, sync_env_from_data())]
    if action == "sync-upload":
        return [("上传备份到远程同步", ["/usr/local/sbin/bypassproxy-backup-sync.sh", "upload"], 300, router_env)]
    if action == "sync-restore-latest":
        restore_env = dict(router_env)
        restore_env["BYPASSPROXY_SKIP_ADMIN_RESTART"] = "1"
        return [("从远程同步恢复最新备份", ["/usr/local/sbin/bypassproxy-backup-sync.sh", "restore-latest"], 300, restore_env)]
    raise ValueError("接口不存在")


def stop_process(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        if os.name != "nt" and hasattr(os, "killpg"):
            os.killpg(process.pid, signal.SIGTERM)
        else:
            process.terminate()
        process.wait(timeout=5)
    except Exception:
        try:
            if os.name != "nt" and hasattr(os, "killpg"):
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
        except Exception:
            pass


def systemctl_is_active(name: str) -> str:
    result = run_command(["systemctl", "is-active", name], timeout=8)
    if result["code"] == 127:
        return "unknown"
    return (result["stdout"] or result["stderr"]).strip() or "unknown"


def detect_zt_ip() -> str:
    result = run_command(["ip", "-4", "-o", "addr", "show"], timeout=8)
    if not result["ok"]:
        return ""
    for line in result["stdout"].splitlines():
        parts = line.split()
        if len(parts) >= 4 and parts[1].startswith("zt"):
            return parts[3].split("/", 1)[0]
    return ""


def load_subscription(path: Path) -> dict[str, str]:
    values = {"NAME": path.stem, "URL": "", "ENABLED": "1"}
    if path.exists():
        for raw in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = parse_conf_value(value.strip())
    return {
        "id": path.stem,
        "name": values.get("NAME") or path.stem,
        "url": values.get("URL") or "",
        "enabled": values.get("ENABLED", "1") != "0",
    }


def read_subscription_info() -> dict:
    try:
        info = json.loads(SUBSCRIPTION_INFO.read_text(encoding="utf-8-sig"))
    except Exception:
        return {}
    return info if isinstance(info, dict) else {}


def subscription_updated_at(sub_id: str, info_entry: dict | None) -> int | None:
    if isinstance(info_entry, dict):
        raw = info_entry.get("updatedAt")
        if isinstance(raw, (int, float)) and raw > 0:
            return int(raw)
    cache_file = SUBSCRIPTION_LAST_DIR / f"{sub_id}.txt"
    try:
        stat = cache_file.stat()
        if stat.st_size > 0 and stat.st_mtime > 0:
            return int(stat.st_mtime)
    except OSError:
        pass
    return None


def list_subscriptions() -> list[dict]:
    SUBSCRIPTION_DIR.mkdir(parents=True, exist_ok=True)
    info = read_subscription_info()
    items = []
    for path in sorted(SUBSCRIPTION_DIR.glob("*.conf")):
        item = load_subscription(path)
        entry = info.get(item["id"])
        userinfo_dict = entry if isinstance(entry, dict) else None
        if userinfo_dict:
            traffic = {k: v for k, v in userinfo_dict.items() if k in {"upload", "download", "total", "expire"}}
            if traffic:
                item["userinfo"] = traffic
        updated_at = subscription_updated_at(item["id"], userinfo_dict)
        if updated_at:
            item["updatedAt"] = updated_at
        items.append(item)
    return items


def next_subscription_id() -> str:
    current = []
    for item in SUBSCRIPTION_DIR.glob("*.conf"):
        if re.fullmatch(r"\d{3}", item.stem):
            current.append(int(item.stem))
    return f"{(max(current) if current else 0) + 1:03d}"


def subscription_path(sub_id: str) -> Path:
    if not re.fullmatch(r"\d{1,3}", sub_id):
        raise ValueError("订阅编号无效")
    return SUBSCRIPTION_DIR / f"{int(sub_id):03d}.conf"


def write_subscription(path: Path, name: str, url: str, enabled: bool) -> None:
    SUBSCRIPTION_DIR.mkdir(parents=True, exist_ok=True)
    content = "\n".join(
        [
            f"NAME={quote_value(name)}",
            f"URL={quote_value(url)}",
            f"ENABLED={quote_value('1' if enabled else '0')}",
            "",
        ]
    )
    path.write_text(content, encoding="utf-8")
    try:
        path.chmod(0o600)
    except OSError:
        pass


def node_count() -> int:
    if not OUTBOUNDS_JSON.exists():
        return 0
    try:
        data = json.loads(OUTBOUNDS_JSON.read_text(encoding="utf-8-sig"))
    except Exception:
        return 0
    if isinstance(data, dict):
        data = data.get("outbounds", [])
    if not isinstance(data, list):
        return 0
    return len([item for item in data if isinstance(item, dict) and item.get("type") not in {"direct", "block"}])


PROXY_MODE_API_VALUES = {"rule": "Rule", "global": "Global", "direct": "Direct"}


def normalize_proxy_mode(value: str) -> str:
    normalized = str(value or "").strip().lower()
    return normalized if normalized in PROXY_MODE_API_VALUES else "rule"


def clash_api_request(method: str, path: str, payload: dict | None = None) -> dict:
    conf = read_conf()
    panel_port = conf.get("PANEL_PORT", "9091")
    secret = conf.get("PANEL_SECRET", "abc123")
    headers = {"Accept": "application/json"}
    if secret:
        headers["Authorization"] = f"Bearer {secret}"
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = Request(f"http://127.0.0.1:{panel_port}{path}", data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=3) as response:
            raw = response.read()
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"{current_kernel()} API 请求失败（HTTP {exc.code}）：{detail or exc.reason}") from exc
    except URLError as exc:
        raise RuntimeError(f"无法连接 {current_kernel()} API：{exc.reason}") from exc
    if not raw:
        return {}
    data = json.loads(raw.decode("utf-8"))
    return data if isinstance(data, dict) else {}


def current_proxy_mode() -> str:
    try:
        return normalize_proxy_mode(clash_api_request("GET", "/configs").get("mode", "Rule"))
    except Exception:
        return "rule"


def proxy_delay(name: str) -> int | None:
    query = urlencode({"timeout": 5000, "url": "https://www.gstatic.com/generate_204"})
    try:
        result = clash_api_request("GET", f"/proxies/{quote(name, safe='')}/delay?{query}")
        delay = result.get("delay")
        return int(delay) if isinstance(delay, (int, float)) and delay > 0 else None
    except Exception:
        return None


def proxy_delays(names: list[str]) -> dict[str, int | None]:
    clean_names = list(dict.fromkeys(str(name).strip() for name in names if str(name).strip()))[:100]
    if not clean_names:
        return {}
    delays = {}
    with ThreadPoolExecutor(max_workers=min(8, len(clean_names))) as executor:
        futures = {executor.submit(proxy_delay, name): name for name in clean_names}
        for future in as_completed(futures):
            name = futures[future]
            try:
                delays[name] = future.result()
            except Exception:
                delays[name] = None
    return delays


def close_proxy_connections(group_filter: str | None = None) -> int:
    """Close active proxied connections (optionally scoped to a specific group in chains, never touching DIRECT/REJECT)."""
    try:
        payload = clash_api_request("GET", "/connections")
    except Exception:
        return 0
    conns = payload.get("connections") if isinstance(payload, dict) else None
    if not isinstance(conns, list) or not conns:
        return 0
    wanted = str(group_filter or "").strip()
    target_ids: list[str] = []
    for item in conns:
        if not isinstance(item, dict):
            continue
        cid = str(item.get("id") or "").strip()
        if not cid:
            continue
        chains = [str(c).strip() for c in (item.get("chains") or [])]
        upper_chains = [c.upper() for c in chains]
        if any(c in {"DIRECT", "REJECT", "REJECT-DROP"} for c in upper_chains):
            continue
        if wanted and wanted not in chains:
            continue
        target_ids.append(cid)
    if not target_ids:
        return 0
    closed = 0
    def _close_one(cid: str) -> bool:
        try:
            clash_api_request("DELETE", f"/connections/{quote(cid, safe='')}")
            return True
        except Exception:
            return False
    with ThreadPoolExecutor(max_workers=min(8, len(target_ids))) as executor:
        for ok in executor.map(_close_one, target_ids[:200]):
            if ok:
                closed += 1
    return closed


def detect_tun_ip(tun_name: str, fallback_cidr: str = "") -> str:
    result = run_command(["ip", "-4", "-o", "addr", "show", "dev", tun_name], timeout=4)
    if result["ok"]:
        for line in result["stdout"].splitlines():
            parts = line.split()
            if len(parts) >= 4:
                return parts[3].split("/", 1)[0]
    if fallback_cidr:
        return fallback_cidr.split("/", 1)[0]
    return ""


def _client_networks(lan_net: str) -> list[ipaddress.IPv4Network]:
    nets: list[ipaddress.IPv4Network] = []
    if lan_net:
        try:
            net = ipaddress.ip_network(lan_net, strict=False)
            if isinstance(net, ipaddress.IPv4Network):
                nets.append(net)
        except ValueError:
            pass
    zt_res = run_command(["ip", "-4", "-o", "addr", "show"], timeout=4)
    if zt_res["ok"]:
        for line in zt_res["stdout"].splitlines():
            parts = line.split()
            if len(parts) >= 4 and parts[1].startswith("zt"):
                try:
                    net = ipaddress.ip_interface(parts[3]).network
                    if isinstance(net, ipaddress.IPv4Network):
                        nets.append(net)
                except ValueError:
                    pass
    return nets


def detect_lan_devices() -> list:
    conf = read_conf()
    lan_if = conf.get("LAN_IF", "enp3s0")
    lan_ip = conf.get("LAN_IP", "192.168.3.88")
    lan_net = conf.get("LAN_NET", "")
    tun_name = conf.get("TUN_NAME", "sbtun0")
    zt_ip = detect_zt_ip()
    tun_ip = detect_tun_ip(tun_name)
    excluded = {ip for ip in (lan_ip, zt_ip, tun_ip, "127.0.0.1") if ip}
    allowed_nets = _client_networks(lan_net)
    active_clients = []

    def is_valid_client(ip_str: str) -> bool:
        if not ip_str or ip_str in excluded or ip_str.endswith(".1"):
            return False
        try:
            addr = ipaddress.ip_address(ip_str)
        except ValueError:
            return False
        if addr.version != 4 or addr.is_loopback or addr.is_link_local or addr.is_multicast:
            return False
        if allowed_nets:
            return any(addr in net for net in allowed_nets)
        return addr.is_private

    # 1. Priority 1: Actively routing clients in conntrack
    try:
        if os.path.exists("/proc/net/nf_conntrack"):
            with open("/proc/net/nf_conntrack", "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    m = re.search(r"src=(\d+\.\d+\.\d+\.\d+)", line)
                    if m:
                        ip = m.group(1)
                        if is_valid_client(ip) and ip not in active_clients:
                            active_clients.append(ip)
    except Exception:
        pass

    # 2. Priority 2: REACHABLE neighbors on LAN interface
    try:
        proc = subprocess.run(["ip", "neigh", "show", "dev", lan_if], capture_output=True, text=True, timeout=1.5)
        for line in proc.stdout.splitlines():
            parts = line.split()
            if len(parts) >= 4:
                ip = parts[0]
                if "REACHABLE" in line and is_valid_client(ip) and ip not in active_clients:
                    active_clients.append(ip)
    except Exception:
        pass

    # 3. Fallback: recent neighbors if no active connections
    if not active_clients:
        try:
            proc = subprocess.run(["ip", "neigh", "show", "dev", lan_if], capture_output=True, text=True, timeout=1.5)
            for line in proc.stdout.splitlines():
                parts = line.split()
                if len(parts) >= 4:
                    ip = parts[0]
                    if any(st in line for st in ("STALE", "DELAY")) and is_valid_client(ip) and ip not in active_clients:
                        active_clients.append(ip)
        except Exception:
            pass

    return active_clients


_KERNEL_VERSION_CACHE: dict[str, str] = {}


def detect_kernel_version(kernel: str) -> str:
    if kernel in _KERNEL_VERSION_CACHE:
        return _KERNEL_VERSION_CACHE[kernel]
    ver = ""
    try:
        cmd = ["/usr/local/bin/mihomo", "-v"] if kernel == "mihomo" else ["sing-box", "version"]
        res = run_command(cmd, timeout=4)
        if res.get("ok"):
            first = (res.get("stdout") or "").splitlines()[:1]
            if first:
                m = re.search(r"v?\d+\.\d+\.\d+[A-Za-z0-9._-]*", first[0])
                ver = m.group(0) if m else first[0].strip()[:32]
    except Exception:
        ver = ""
    if ver:
        _KERNEL_VERSION_CACHE[kernel] = ver
    return ver


def active_exit_summary() -> dict:
    info = {"activeGroup": "", "activeNode": "", "activeMode": "manual"}
    try:
        proxies = clash_api_request("GET", "/proxies").get("proxies", {})
        if not isinstance(proxies, dict):
            return info
        pk = next((k for k in proxies if str(k).strip().casefold() == "proxy"), None)
        if not pk:
            return info
        pnow = str(proxies.get(pk, {}).get("now") or "").strip()
        if not pnow:
            return info
        entry = proxies.get(pnow, {}) if isinstance(proxies.get(pnow), dict) else {}
        etype = str(entry.get("type") or "").strip().casefold()
        if pnow.casefold() in {"auto", "自动选择"}:
            info["activeMode"] = "global-auto"
            info["activeGroup"] = pnow
            info["activeNode"] = str(entry.get("now") or pnow).strip()
        elif etype in {"urltest", "fallback", "loadbalance"}:
            info["activeMode"] = "region-auto"
            info["activeGroup"] = pnow
            info["activeNode"] = str(entry.get("now") or pnow).strip()
        elif entry.get("all"):
            info["activeMode"] = "manual"
            info["activeGroup"] = pnow
            info["activeNode"] = str(entry.get("now") or pnow).strip()
        else:
            info["activeMode"] = "manual"
            info["activeNode"] = pnow
            owner = next(
                (
                    k for k, v in proxies.items()
                    if str(k).startswith("订阅 - ")
                    and isinstance(v, dict)
                    and pnow in (v.get("all") or [])
                ),
                "",
            )
            info["activeGroup"] = owner
    except Exception:
        pass
    return info


def read_routing_logs(limit: int = 80) -> list[dict]:
    limit = max(10, min(200, int(limit or 80)))
    svc = kernel_service()
    res = run_command(["journalctl", "-u", svc, "-n", str(max(200, limit * 4)), "--no-pager", "-o", "cat"], timeout=6)
    if not res.get("ok"):
        return []
    pattern = re.compile(
        r'time="[^"]*T(\d{2}:\d{2}:\d{2})[^"]*".*?msg="\[([A-Z0-9]+)\]\s+([^:\s]+)(?::\d+)?\s+-->\s+(\[[^\]]+\]|[^:\s]+)(?::(\d+))?\s+match\s+(.+?)\s+using\s+(.+?)"'
    )
    items: list[dict] = []
    for line in reversed((res.get("stdout") or "").splitlines()):
        m = pattern.search(line)
        if not m:
            continue
        ts, proto, src, dst, port, rule, proxy = m.groups()
        items.append({
            "time": ts,
            "proto": proto,
            "src": src,
            "dst": dst.strip("[]"),
            "port": port or "",
            "rule": rule.strip(),
            "proxy": proxy.strip(),
        })
        if len(items) >= limit:
            break
    return items

def public_status() -> dict:
    conf = read_conf()
    lan_ip = conf.get("LAN_IP", "192.168.3.88")
    panel_port = conf.get("PANEL_PORT", "9091")
    proxy_port = conf.get("PROXY_PORT", "7890")
    admin_port = conf.get("ADMIN_PORT", "8088")
    tun_name = conf.get("TUN_NAME", "sbtun0")
    tun_fallback = conf.get("TUN_ADDRESS", "198.18.0.1/30" if current_kernel() == "mihomo" else "28.0.0.1/30")
    zt_ip = detect_zt_ip()
    admin_active = systemctl_is_active("bypassproxy-admin")
    return {
        "services": {
            # Keep singBox for older clients, but expose the active core explicitly.
            "singBox": systemctl_is_active(kernel_service()),
            "kernel": current_kernel(),
            "kernelStatus": systemctl_is_active(kernel_service()),
            "forwardTimer": systemctl_is_active("bypassproxy-forward.timer"),
            "admin": admin_active,
        },
        "kernel": current_kernel(),
        "addresses": {
            "admin": f"http://{lan_ip}:{admin_port}/",
            "adminZeroTier": f"http://{zt_ip}:{admin_port}/" if zt_ip else "",
            "panel": f"http://{lan_ip}:{panel_port}/ui/",
            "proxy": f"http://{lan_ip}:{proxy_port}",
        },
        "ports": {"admin": admin_port, "panel": panel_port, "proxy": proxy_port},
        "tunEnabled": conf.get("TUN_ENABLE", "1").lower() not in {"0", "false", "off", "no", "disable", "disabled"},
        "tunName": tun_name,
        "tunAddress": detect_tun_ip(tun_name, tun_fallback),
        "proxyMode": current_proxy_mode(),
        "nodeCount": node_count(),
        "subscriptionCount": len(list_subscriptions()),
        "lanDevices": detect_lan_devices(),
        "deviceAliases": load_device_aliases(),
        "devicePolicies": load_device_policies(),
        "failOpen": FAILOPEN_FLAG.exists(),
        "routingFlags": {
            "regionGroups": is_flag_enabled(conf, "REGION_GROUPS_ENABLE", True),
            "sceneRouting": is_flag_enabled(conf, "SCENE_ROUTING_ENABLE", True),
            "adblock": is_flag_enabled(conf, "ADBLOCK_ENABLE", False),
            "autoFailOpen": is_flag_enabled(conf, "AUTO_FAILOPEN", False),
            "fakeIp": is_flag_enabled(conf, "FAKE_IP_ENABLE", False),
            "blockQuic": is_flag_enabled(conf, "BLOCK_QUIC_ENABLE", True),
        },
        "trafficSummary": _TRAFFIC_TRACKER.summary(),
        "kernelVersion": detect_kernel_version(current_kernel()),
        "activeExit": active_exit_summary(),
    }


def session_signing_key() -> bytes:
    with _AUTH_LOCK:
        if SESSION_KEY_FILE.exists():
            try:
                raw = SESSION_KEY_FILE.read_bytes()
                if len(raw) >= 32:
                    return raw[:32]
            except OSError:
                pass
        key = secrets.token_bytes(32)
        SESSION_KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp_key = SESSION_KEY_FILE.with_name(f".{SESSION_KEY_FILE.name}.tmp.{os.getpid()}")
        tmp_key.write_bytes(key)
        try:
            tmp_key.chmod(0o600)
        except OSError:
            pass
        os.replace(tmp_key, SESSION_KEY_FILE)
        return key


def secret_digest(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()[:16]


def issue_session_token(secret: str) -> str:
    exp = int(time.time()) + SESSION_TTL_SECONDS
    payload = f"{exp}.{secret_digest(secret)}"
    sig = hmac.new(session_signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"bp1.{payload}.{sig}"


def verify_session_token(token: str, secret: str) -> bool:
    if not token.startswith("bp1."):
        return False
    parts = token.split(".")
    if len(parts) != 4:
        return False
    _prefix, exp_str, digest, sig = parts
    try:
        if int(exp_str) <= int(time.time()):
            return False
    except ValueError:
        return False
    if not hmac.compare_digest(digest, secret_digest(secret)):
        return False
    expected_sig = hmac.new(session_signing_key(), f"{exp_str}.{digest}".encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected_sig)


def api_auth_ok(headers) -> bool:
    secret = read_conf().get("PANEL_SECRET", "abc123")
    if not secret:
        return False
    auth = headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        return False
    token = auth[7:].strip()
    return verify_session_token(token, secret) or hmac.compare_digest(token, secret)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def log_message(self, fmt, *args):
        return

    def end_headers(self):
        # The admin UI is updated in place; clients must not retain stale bundles.
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def send_json(self, data, status=HTTPStatus.OK):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        raw_len = self.headers.get("Content-Length", "0") or "0"
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Content-Length 无效") from exc
        if length < 0 or length > MAX_JSON_BODY_BYTES:
            raise ValueError("请求体过大或无效")
        if length == 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        try:
            return json.loads(raw or "{}")
        except json.JSONDecodeError as exc:
            raise ValueError("JSON 格式不正确") from exc

    def require_auth(self) -> bool:
        if api_auth_ok(self.headers):
            return True
        self.send_json({"ok": False, "error": "未登录或密钥不正确"}, HTTPStatus.UNAUTHORIZED)
        return False

    def write_stream(self, text: str) -> bool:
        try:
            self.wfile.write(text.encode("utf-8", errors="replace"))
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError):
            return False

    def stream_step(self, title: str, args: list[str], timeout: int, env: dict[str, str] | None) -> int:
        if not self.write_stream(f"\n== {title} ==\n$ {' '.join(shlex.quote(item) for item in args)}\n"):
            return 499
        merged_env = os.environ.copy()
        if env:
            merged_env.update(env)
        try:
            process = subprocess.Popen(
                args,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                env=merged_env,
                bufsize=0,
                start_new_session=(os.name != "nt"),
            )
        except FileNotFoundError as exc:
            self.write_stream(f"{exc}\nFAILED code=127\n")
            return 127

        assert process.stdout is not None
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)
        started = time.monotonic()
        timed_out = False
        try:
            while True:
                if time.monotonic() - started > timeout:
                    timed_out = True
                    self.write_stream(f"\n命令超过 {timeout} 秒，已停止。\n")
                    stop_process(process)
                    break
                events = selector.select(timeout=0.2)
                for key, _ in events:
                    chunk = os.read(key.fileobj.fileno(), 4096)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    if not self.write_stream(chunk.decode("utf-8", errors="replace")):
                        stop_process(process)
                        return 499
                if process.poll() is not None and not selector.get_map():
                    break
                if process.poll() is not None:
                    for key in list(selector.get_map().values()):
                        try:
                            chunk = os.read(key.fileobj.fileno(), 4096)
                        except BlockingIOError:
                            chunk = b""
                        if chunk:
                            if not self.write_stream(chunk.decode("utf-8", errors="replace")):
                                return 499
                        else:
                            selector.unregister(key.fileobj)
        finally:
            selector.close()

        code = 124 if timed_out else int(process.wait() or 0)
        if code == 0:
            self.write_stream("\nOK code=0\n")
        else:
            self.write_stream(f"\nFAILED code={code}\n")
        return code

    def stream_action(self, action: str, data: dict) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        previous_tun = None
        if action in {"enable-tun", "disable-tun"}:
            previous_tun = read_conf().get("TUN_ENABLE", "1")
            save_conf_key("TUN_ENABLE", "1" if action == "enable-tun" else "0")
        try:
            steps = action_steps(action, data)
        except Exception as exc:
            if previous_tun is not None:
                save_conf_key("TUN_ENABLE", previous_tun)
            self.write_stream(f"FAILED: {exc}\n")
            return
        self.write_stream("开始执行，过程会实时显示在这里。\n")
        for title, args, timeout, env in steps:
            code = self.stream_step(title, args, timeout, env)
            if code != 0:
                if previous_tun is not None:
                    save_conf_key("TUN_ENABLE", previous_tun)
                if code != 499:
                    self.write_stream("\n后续步骤已停止，请先处理上面的错误。\n")
                return
        self.write_stream("\nDONE code=0\n")

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/favicon.ico" and not (STATIC_DIR / "favicon.ico").exists():
            self.send_response(HTTPStatus.NO_CONTENT)
            self.end_headers()
            return
        if parsed.path == "/api/session":
            self.send_json({"ok": api_auth_ok(self.headers)})
            return
        if parsed.path == "/api/status":
            if not self.require_auth():
                return
            self.send_json(public_status())
            return
        if parsed.path == "/api/proxies":
            if not self.require_auth():
                return
            try:
                self.send_json(clash_api_request("GET", "/proxies"))
            except Exception as exc:
                self.send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_GATEWAY)
            return
        if parsed.path == "/api/connections":
            if not self.require_auth():
                return
            try:
                self.send_json(clash_api_request("GET", "/connections"))
            except Exception as exc:
                self.send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_GATEWAY)
            return
        if parsed.path == "/api/subscriptions":
            if not self.require_auth():
                return
            self.send_json({"items": list_subscriptions()})
            return
        if parsed.path == "/api/custom-rules":
            if not self.require_auth():
                return
            self.send_json({"rules": load_custom_rules()})
            return
        if parsed.path == "/api/device-aliases":
            if not self.require_auth():
                return
            self.send_json({"aliases": load_device_aliases()})
            return
        if parsed.path == "/api/device-policies":
            if not self.require_auth():
                return
            self.send_json({"policies": load_device_policies(), "availableGroups": available_proxy_groups()})
            return
        if parsed.path == "/api/traffic/devices":
            if not self.require_auth():
                return
            self.send_json(_TRAFFIC_TRACKER.devices_snapshot())
            return
        if parsed.path == "/api/settings/notifications":
            if not self.require_auth():
                return
            self.send_json({"settings": notification_settings()})
            return
        if parsed.path == "/api/settings/basic":
            if not self.require_auth():
                return
            conf = read_conf()
            keys = [
                "LAN_IF", "LAN_NET", "LAN_IP", "PROXY_PORT", "PANEL_PORT", "ADMIN_PORT",
                "TUN_ENABLE", "DNS1", "DNS2", "SUBSCRIBE_USER_AGENT", "DOWNLOAD_PROXY",
                "REGION_GROUPS_ENABLE", "SCENE_ROUTING_ENABLE", "ADBLOCK_ENABLE", "AUTO_FAILOPEN",
                "FAKE_IP_ENABLE", "BLOCK_QUIC_ENABLE",
            ]
            interfaces = list_network_interfaces()
            detected = detect_lan_settings(conf.get("LAN_IF", ""))
            settings = {key: conf.get(key, "") for key in keys}
            for flag_key, default_val in (
                ("REGION_GROUPS_ENABLE", "1"),
                ("SCENE_ROUTING_ENABLE", "1"),
                ("ADBLOCK_ENABLE", "0"),
                ("AUTO_FAILOPEN", "0"),
                ("FAKE_IP_ENABLE", "0"),
                ("BLOCK_QUIC_ENABLE", "1"),
            ):
                if not settings.get(flag_key):
                    settings[flag_key] = default_val
            for key, value in detected.items():
                if not settings.get(key):
                    settings[key] = value
            self.send_json({"settings": settings, "interfaces": interfaces, "detected": detected})
            return
        if parsed.path == "/api/settings/sync":
            if not self.require_auth():
                return
            self.send_json({"settings": sync_settings()})
            return
        if parsed.path == "/api/mihomo-logs":
            if not self.require_auth():
                return
            qs = parse_qs(parsed.query)
            try:
                lim = int((qs.get("limit") or ["80"])[0])
            except ValueError:
                lim = 80
            self.send_json({"ok": True, "kernel": current_kernel(), "items": read_routing_logs(lim)})
            return
        if parsed.path == "/api/logs":
            if not self.require_auth():
                return
            query = parse_qs(parsed.query)
            service = query.get("service", [kernel_service()])[0]
            if service not in {"sing-box", "mihomo", "bypassproxy-admin", "bypassproxy-forward"}:
                service = kernel_service()
            result = run_command(["journalctl", "-u", service, "-n", "160", "--no-pager"], timeout=20)
            self.send_json(result)
            return
        return super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/session":
            client_ip = self.client_address[0] if self.client_address else "unknown"
            now = time.monotonic()
            with _AUTH_LOCK:
                fails, locked_until = _LOGIN_FAILURES.get(client_ip, (0, 0.0))
                if locked_until > now:
                    self.send_json({"ok": False, "error": "失败次数过多，请稍后再试"}, HTTPStatus.TOO_MANY_REQUESTS)
                    return
            try:
                data = self.read_json()
                secret = read_conf().get("PANEL_SECRET", "abc123")
                provided = str(data.get("secret") or "")
                ok = bool(secret) and hmac.compare_digest(provided, secret)
                with _AUTH_LOCK:
                    if ok:
                        _LOGIN_FAILURES.pop(client_ip, None)
                    else:
                        fails += 1
                        lock = now + 60.0 if fails >= 10 else 0.0
                        _LOGIN_FAILURES[client_ip] = (0 if fails >= 10 else fails, lock)
                self.send_json({"ok": ok, "token": issue_session_token(secret) if ok else ""})
            except Exception as exc:
                self.send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return
        if not self.require_auth():
            return
        stream_match = re.fullmatch(r"/api/actions-stream/([a-z0-9-]+)", parsed.path)
        if stream_match:
            try:
                data = self.read_json()
            except Exception as exc:
                self.send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return
            self.stream_action(stream_match.group(1), data)
            return
        try:
            data = self.read_json()
            response = self.handle_post(parsed.path, data)
            self.send_json(response, HTTPStatus.OK if response.get("ok", True) else HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self.send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def do_PUT(self):
        if not self.require_auth():
            return
        parsed = urlparse(self.path)
        try:
            data = self.read_json()
            match = re.fullmatch(r"/api/subscriptions/(\d{1,3})", parsed.path)
            if not match:
                self.send_json({"ok": False, "error": "接口不存在"}, HTTPStatus.NOT_FOUND)
                return
            path = subscription_path(match.group(1))
            if not path.exists():
                self.send_json({"ok": False, "error": "订阅不存在"}, HTTPStatus.NOT_FOUND)
                return
            old = load_subscription(path)
            name = str(data.get("name") or old["name"]).strip()
            url = str(data.get("url") or old["url"]).strip()
            enabled = bool(data.get("enabled", old["enabled"]))
            if not url:
                raise ValueError("地址不能为空")
            write_subscription(path, name or url, url, enabled)
            self.send_json({"ok": True, "item": load_subscription(path)})
        except Exception as exc:
            self.send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def do_DELETE(self):
        if not self.require_auth():
            return
        parsed = urlparse(self.path)
        match = re.fullmatch(r"/api/subscriptions/(\d{1,3})", parsed.path)
        if not match:
            self.send_json({"ok": False, "error": "接口不存在"}, HTTPStatus.NOT_FOUND)
            return
        path = subscription_path(match.group(1))
        if path.exists():
            path.unlink()
        try:
            (SUBSCRIPTION_LAST_DIR / f"{path.stem}.txt").unlink()
        except OSError:
            pass
        info = read_subscription_info()
        if path.stem in info:
            info.pop(path.stem, None)
            try:
                SUBSCRIPTION_INFO.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
            except OSError:
                pass
        self.send_json({"ok": True})

    def handle_post(self, path: str, data: dict) -> dict:
        if path == "/api/subscriptions":
            name = str(data.get("name") or "").strip()
            url = str(data.get("url") or "").strip()
            if not url:
                raise ValueError("地址不能为空")
            sub_id = next_subscription_id()
            item_path = subscription_path(sub_id)
            write_subscription(item_path, name or url, url, bool(data.get("enabled", True)))
            return {"ok": True, "item": load_subscription(item_path)}
        match = re.fullmatch(r"/api/subscriptions/(\d{1,3})/toggle", path)
        if match:
            item_path = subscription_path(match.group(1))
            if not item_path.exists():
                raise ValueError("订阅不存在")
            item = load_subscription(item_path)
            write_subscription(item_path, item["name"], item["url"], not item["enabled"])
            return {"ok": True, "item": load_subscription(item_path)}
        if path == "/api/custom-rules":
            rules = save_custom_rules(data)
            return {"ok": True, "message": "自定义分流规则已保存。应用配置后生效。", "rules": rules}
        if path == "/api/custom-rules/quick-add":
            norm, rules = quick_add_custom_rule(str(data.get("target") or ""), str(data.get("mode") or ""))
            mode_label = "直连" if str(data.get("mode") or "").strip().lower() == "direct" else "强制代理"
            if data.get("apply", True):
                applied = self._apply_config()
                if not applied.get("ok"):
                    return {"ok": False, "error": applied.get("output") or applied.get("error") or "应用配置失败", "rules": rules}
                return {"ok": True, "target": norm, "message": f"已将 {norm} 加入{mode_label}并应用配置", "rules": rules}
            return {"ok": True, "target": norm, "message": f"已将 {norm} 加入{mode_label}（需应用配置生效）", "rules": rules}
        if path == "/api/device-aliases":
            aliases = save_device_aliases(data)
            return {"ok": True, "aliases": aliases, "message": "设备备注已保存"}
        if path == "/api/device-policies":
            policies = save_device_policies(data)
            if data.get("apply", False):
                applied = self._apply_config()
                if not applied.get("ok"):
                    return {"ok": False, "error": applied.get("output") or applied.get("error") or "应用配置失败", "policies": policies}
                return {"ok": True, "policies": policies, "message": "设备分流策略已保存并生效"}
            return {"ok": True, "policies": policies, "message": "设备分流策略已保存（应用配置后生效）"}
        if path == "/api/diagnose/domain":
            return diagnose_domain(str(data.get("domain") or data.get("target") or ""), str(data.get("sourceIp") or ""))
        if path == "/api/proxies/egress-check":
            return egress_check(str(data.get("scope") or "rule"))
        if path == "/api/settings/notifications":
            channel = str(data.get("type") or "webhook").strip().lower()
            if channel not in {"webhook", "telegram", "feishu", "wecom", "bark"}:
                raise ValueError("不支持的通知渠道")
            notify_url = str(data.get("url") or "").strip()
            tg_token = str(data.get("tgToken") or "").strip()
            tg_chat = str(data.get("tgChatId") or "").strip()
            if notify_url and not re.fullmatch(r"https?://.{3,400}", notify_url):
                raise ValueError("通知 Webhook/URL 格式无效")
            try:
                quota_pct = str(max(1, min(100, int(str(data.get("quotaPct") or "85").strip()))))
            except ValueError as exc:
                raise ValueError("流量告警阈值必须是 1~100 的整数") from exc
            try:
                expire_days = str(max(1, min(90, int(str(data.get("expireDays") or "3").strip()))))
            except ValueError as exc:
                raise ValueError("到期提醒天数必须是 1~90 的整数") from exc
            updates = {
                "NOTIFY_ENABLE": "1" if data.get("enabled") else "0",
                "NOTIFY_TYPE": channel,
                "NOTIFY_URL": notify_url,
                "NOTIFY_TG_TOKEN": tg_token,
                "NOTIFY_TG_CHAT_ID": tg_chat,
                "NOTIFY_QUOTA_PCT": quota_pct,
                "NOTIFY_EXPIRE_DAYS": expire_days,
            }
            save_conf_updates(updates)
            return {"ok": True, "message": "通知设置已保存", "settings": notification_settings()}
        if path == "/api/notifications/test":
            cfg = dict(read_conf())
            if data:
                cfg.update(
                    {
                        "NOTIFY_ENABLE": "1",
                        "NOTIFY_TYPE": str(data.get("type") or cfg.get("NOTIFY_TYPE") or "webhook").strip().lower(),
                        "NOTIFY_URL": str(data.get("url") if "url" in data else cfg.get("NOTIFY_URL", "")).strip(),
                        "NOTIFY_TG_TOKEN": str(data.get("tgToken") if "tgToken" in data else cfg.get("NOTIFY_TG_TOKEN", "")).strip(),
                        "NOTIFY_TG_CHAT_ID": str(data.get("tgChatId") if "tgChatId" in data else cfg.get("NOTIFY_TG_CHAT_ID", "")).strip(),
                    }
                )
            res = notify.send_notification("BypassProxy 测试通知", "这是一条来自 BypassProxy 旁路由管理后台的测试消息。", level="info", conf=cfg, force=True)
            return {"ok": True, "message": "测试通知已发送", **res}
        if path == "/api/settings/sync":
            provider = str(data.get("provider") or "webdav").strip().lower()
            if provider not in {"webdav", "s3"}:
                raise ValueError("同步方式无效")
            webdav_url = str(data.get("webdavUrl") or "").strip()
            webdav_username = str(data.get("webdavUsername") or "").strip()
            webdav_password = str(data.get("webdavPassword") or "")
            webdav_path = str(data.get("webdavPath") or "BypassProxy").strip().strip("/")
            s3_endpoint = str(data.get("s3Endpoint") or "").strip().rstrip("/")
            s3_bucket = str(data.get("s3Bucket") or "").strip()
            s3_region = str(data.get("s3Region") or "auto").strip() or "auto"
            s3_access_key = str(data.get("s3AccessKey") or "").strip()
            s3_secret_key = str(data.get("s3SecretKey") or "")
            s3_prefix = str(data.get("s3Prefix") or "BypassProxy").strip().strip("/")
            if webdav_url and not re.fullmatch(r"https?://.{3,300}", webdav_url):
                raise ValueError("WebDAV 地址格式无效")
            if webdav_path and not re.fullmatch(r"[A-Za-z0-9._@+\-/]{1,160}", webdav_path):
                raise ValueError("远端目录只能包含字母、数字、点、横线、下划线和斜杠")
            if s3_endpoint and not re.fullmatch(r"https?://.{3,300}", s3_endpoint):
                raise ValueError("S3 Endpoint 格式无效")
            if s3_bucket and not re.fullmatch(r"[A-Za-z0-9._-]{2,120}", s3_bucket):
                raise ValueError("S3 Bucket 格式无效")
            if s3_region and not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", s3_region):
                raise ValueError("S3 Region 格式无效")
            if s3_prefix and not re.fullmatch(r"[A-Za-z0-9._@+\-/]{1,200}", s3_prefix):
                raise ValueError("S3 Prefix 只能包含字母、数字、点、横线、下划线和斜杠")
            sync_updates = {
                "SYNC_PROVIDER": provider,
                "WEBDAV_URL": webdav_url,
                "WEBDAV_USERNAME": webdav_username,
                "WEBDAV_PATH": webdav_path or "BypassProxy",
                "S3_ENDPOINT": s3_endpoint,
                "S3_BUCKET": s3_bucket,
                "S3_REGION": s3_region,
                "S3_ACCESS_KEY": s3_access_key,
                "S3_PREFIX": s3_prefix or "BypassProxy",
            }
            if webdav_password:
                sync_updates["WEBDAV_PASSWORD"] = webdav_password
            if s3_secret_key:
                sync_updates["S3_SECRET_KEY"] = s3_secret_key
            save_conf_updates(sync_updates)
            return {"ok": True, "message": "同步设置已保存", "settings": sync_settings()}
        if path == "/api/settings/admin-port":
            port = str(data.get("port") or "").strip()
            if not re.fullmatch(r"\d{2,5}", port) or not (1 <= int(port) <= 65535):
                raise ValueError("端口无效")
            save_conf_key("ADMIN_PORT", port)
            return {"ok": True, "message": "端口已保存，重启 Web 管理页后生效"}
        if path == "/api/proxies/apply-group":
            group = str(data.get("group") or "").strip()
            if not group:
                raise ValueError("请选择要应用的订阅组")
            all_proxies = clash_api_request("GET", "/proxies").get("proxies", {})
            candidate_name = next(
                (name for name in all_proxies if str(name).strip().casefold() == group.casefold()),
                None,
            )
            candidate = all_proxies.get(candidate_name, {}) if candidate_name else {}
            members = candidate.get("all") if isinstance(candidate, dict) else None
            if not isinstance(members, list) or not members:
                raise ValueError("所选分组不存在或没有可用节点")

            selected_node = str(candidate.get("now") or members[0]).strip()
            if current_kernel() == "sing-box":
                proxy_group_name = next(
                    (name for name in all_proxies if str(name).strip().casefold() == "proxy"),
                    None,
                )
                if not proxy_group_name:
                    raise RuntimeError("sing-box 主选择器不存在")
                proxy_members = all_proxies.get(proxy_group_name, {}).get("all", [])
                if candidate_name not in proxy_members:
                    raise ValueError("所选订阅组不在 sing-box 主选择器中，请先更新并应用订阅")

                # sing-box uses nested selectors: route the main proxy
                # selector to the selected subscription or auto selector.
                clash_api_request("PUT", f"/proxies/{quote(proxy_group_name, safe='')}", {"name": candidate_name})
                refreshed = clash_api_request("GET", "/proxies").get("proxies", {})
                proxy_now = str(refreshed.get(proxy_group_name, {}).get("now", ""))
                group_now = str(refreshed.get(candidate_name, {}).get("now", ""))
                if proxy_now != candidate_name:
                    raise RuntimeError("sing-box 主选择器未切换到所选分组，请重试")
                return {
                    "ok": True,
                    "selectedGroup": candidate_name,
                    "selectedNode": group_now or selected_node,
                    "groupNow": group_now,
                    "proxyNow": proxy_now,
                }

            proxy_group_name = next(
                (name for name in all_proxies if str(name).strip().casefold() == "proxy"),
                "PROXY",
            )
            global_group_name = next(
                (name for name in all_proxies if str(name).strip().casefold() == "global"),
                "GLOBAL",
            )
            proxy_members = all_proxies.get(proxy_group_name, {}).get("all", [])
            candidate_type = str(candidate.get("type") or "").strip().casefold()
            automatic_group = candidate_type in {"urltest", "fallback"} and candidate_name in proxy_members
            if not automatic_group and selected_node not in proxy_members and candidate_name not in proxy_members:
                raise ValueError("所选分组的当前节点不在主代理组中，请先刷新订阅并应用")

            # Selector groups keep their own selection. URLTest/Fallback groups choose
            # automatically and cannot be changed through the selector PUT.
            selected_proxy = candidate_name if automatic_group else selected_node
            if not automatic_group and candidate_type not in {"urltest", "fallback", "loadbalance"}:
                clash_api_request("PUT", f"/proxies/{quote(candidate_name, safe='')}", {"name": selected_node})
            # Keep automatic/region group selected in PROXY; manual subscription groups use a concrete node.
            clash_api_request("PUT", f"/proxies/{quote(proxy_group_name, safe='')}", {"name": selected_proxy})
            clash_api_request("PUT", f"/proxies/{quote(global_group_name, safe='')}", {"name": proxy_group_name})

            refreshed = clash_api_request("GET", "/proxies").get("proxies", {})
            proxy_now = refreshed.get(proxy_group_name, {}).get("now", "")
            global_now = refreshed.get(global_group_name, {}).get("now", "")
            group_now = refreshed.get(candidate_name, {}).get("now", "")
            if proxy_now != selected_proxy or global_now != proxy_group_name:
                raise RuntimeError("mihomo 未确认主代理组同步，请重试")
            closed_count = close_proxy_connections()
            return {
                "ok": True,
                "selectedGroup": candidate_name,
                "selectedNode": group_now or selected_node,
                "groupNow": group_now,
                "proxyNow": proxy_now,
                "globalNow": global_now,
                "closedConnections": closed_count,
            }
        if path == "/api/proxies/select":
            group = str(data.get("group") or "").strip()
            name = str(data.get("name") or "").strip()
            if not group or not name:
                raise ValueError("节点组和节点名称不能为空")
            selected_name = name
            selected_group = ""
            if current_kernel() == "sing-box":
                all_proxies = clash_api_request("GET", "/proxies").get("proxies", {})
                target_group_name = next(
                    (candidate_name for candidate_name in all_proxies if str(candidate_name).strip().casefold() == group.casefold()),
                    None,
                )
                target_group = all_proxies.get(target_group_name, {}) if target_group_name else {}
                members = target_group.get("all") if isinstance(target_group, dict) else None
                proxy_group_name = next(
                    (candidate_name for candidate_name in all_proxies if str(candidate_name).strip().casefold() == "proxy"),
                    None,
                )
                if target_group_name and isinstance(members, list) and members:
                    if name not in members:
                        raise ValueError("所选节点不属于当前分组")
                    target_type = str(target_group.get("type", "")).strip().casefold()
                    if target_type == "selector":
                        clash_api_request("PUT", f"/proxies/{quote(target_group_name, safe='')}", {"name": name})
                        selected_group = target_group_name
                        selected_name = name
                        if proxy_group_name and target_group_name.startswith("订阅 - "):
                            clash_api_request("PUT", f"/proxies/{quote(proxy_group_name, safe='')}", {"name": target_group_name})
                    else:
                        owner_sub = next(
                            (
                                cand_name
                                for cand_name, cand_val in all_proxies.items()
                                if str(cand_name).startswith("订阅 - ")
                                and isinstance(cand_val, dict)
                                and str(cand_val.get("type", "")).strip().casefold() == "selector"
                                and name in (cand_val.get("all") or [])
                            ),
                            None,
                        )
                        if owner_sub:
                            clash_api_request("PUT", f"/proxies/{quote(owner_sub, safe='')}", {"name": name})
                            selected_group = owner_sub
                            selected_name = name
                            if proxy_group_name:
                                clash_api_request("PUT", f"/proxies/{quote(proxy_group_name, safe='')}", {"name": owner_sub})
                        elif proxy_group_name and name in (all_proxies.get(proxy_group_name, {}).get("all") or []):
                            clash_api_request("PUT", f"/proxies/{quote(proxy_group_name, safe='')}", {"name": name})
                            selected_group = proxy_group_name
                            selected_name = name
                        else:
                            raise ValueError("无法在 sing-box 中将所选节点绑定到手动订阅组")
                elif group.casefold() == "proxy" and proxy_group_name:
                    proxy_members = all_proxies.get(proxy_group_name, {}).get("all", [])
                    if name not in proxy_members:
                        raise ValueError("所选节点不属于主代理组")
                    clash_api_request("PUT", f"/proxies/{quote(proxy_group_name, safe='')}", {"name": name})
                else:
                    raise ValueError("sing-box 无法解析所选订阅组，请刷新节点列表后重试")

                refreshed = clash_api_request("GET", "/proxies").get("proxies", {})
                verify_group = selected_group or target_group_name
                if verify_group and refreshed.get(verify_group, {}).get("now") != selected_name:
                    raise RuntimeError("sing-box 未确认节点切换，请重试")
                if proxy_group_name and verify_group and verify_group.startswith("订阅 - ") and refreshed.get(proxy_group_name, {}).get("now") != verify_group:
                    raise RuntimeError("sing-box 主选择器未同步订阅组，请重试")
                return {"ok": True, "group": verify_group or group, "name": selected_name, "selectedGroup": selected_group or None}

            all_proxies = clash_api_request("GET", "/proxies").get("proxies", {})
            target_group_name = next(
                (candidate_name for candidate_name in all_proxies if str(candidate_name).strip().casefold() == group.casefold()),
                group,
            ) if isinstance(all_proxies, dict) else group
            target_group = all_proxies.get(target_group_name, {}) if isinstance(all_proxies, dict) else {}
            target_type = str(target_group.get("type") or "").strip().casefold() if isinstance(target_group, dict) else ""

            if current_kernel() == "mihomo" and target_group_name.lower() == "proxy":
                # mihomo's REST API accepts a real proxy name for PROXY, not a
                # nested proxy-group name. Resolve a requested subscription group
                # to its current/first node before applying it.
                candidate = all_proxies.get(name, {}) if isinstance(all_proxies, dict) else {}
                if not candidate and isinstance(all_proxies, dict):
                    wanted = name.strip().casefold()
                    for candidate_name, candidate_value in all_proxies.items():
                        if str(candidate_name).strip().casefold() == wanted:
                            candidate = candidate_value
                            break
                members = candidate.get("all") if isinstance(candidate, dict) else None
                if isinstance(members, list) and members:
                    selected_group = name
                    selected_name = str(candidate.get("now") or members[0])
                elif isinstance(all_proxies, dict) and name not in (all_proxies.get("PROXY", {}).get("all") or []):
                    raise ValueError("mihomo 无法解析所选订阅组，请刷新节点列表后重试")

            if current_kernel() == "mihomo" and target_type in {"urltest", "fallback", "loadbalance"}:
                # Non-selector group (e.g. region url-test group like 香港/美国):
                # pin PROXY directly to the chosen concrete node and sync its owning subscription selector.
                group_members = target_group.get("all") if isinstance(target_group, dict) else None
                proxy_members = (all_proxies.get("PROXY", {}).get("all") or []) if isinstance(all_proxies, dict) else []
                if isinstance(group_members, list) and selected_name not in group_members:
                    raise ValueError("所选节点不属于当前分组")
                if proxy_members and selected_name not in proxy_members:
                    raise ValueError("所选节点不在主代理组中，请先刷新订阅并应用")
                owner_sub = next(
                    (
                        cand_name
                        for cand_name, cand_val in all_proxies.items()
                        if str(cand_name).startswith("订阅 - ")
                        and isinstance(cand_val, dict)
                        and str(cand_val.get("type", "")).strip().casefold() == "selector"
                        and selected_name in (cand_val.get("all") or [])
                    ),
                    None,
                )
                if owner_sub:
                    clash_api_request("PUT", f"/proxies/{quote(owner_sub, safe='')}", {"name": selected_name})
                    selected_group = owner_sub
                clash_api_request("PUT", "/proxies/PROXY", {"name": selected_name})
                clash_api_request("PUT", "/proxies/GLOBAL", {"name": "PROXY"})
                refreshed = clash_api_request("GET", "/proxies").get("proxies", {})
                if refreshed.get("PROXY", {}).get("now") != selected_name or refreshed.get("GLOBAL", {}).get("now") != "PROXY":
                    raise RuntimeError("mihomo 未确认节点同步，请重试")
                closed_count = close_proxy_connections()
                return {"ok": True, "group": owner_sub or "PROXY", "name": selected_name, "selectedGroup": selected_group or None, "closedConnections": closed_count}

            clash_api_request("PUT", f"/proxies/{quote(target_group_name, safe='')}", {"name": selected_name})
            # MetaCubeXD usually opens mihomo's GLOBAL selector. GLOBAL cannot
            # select a proxy-group directly, so point it at the main PROXY group;
            # PROXY then carries the selected subscription group or node.
            if current_kernel() == "mihomo":
                is_main_or_sub = target_group_name.lower() == "proxy" or target_group_name.startswith("订阅 - ")
                if is_main_or_sub:
                    if target_group_name.lower() != "proxy" and selected_name:
                        clash_api_request("PUT", "/proxies/PROXY", {"name": selected_name})
                    clash_api_request("PUT", "/proxies/GLOBAL", {"name": "PROXY"})
                    refreshed = clash_api_request("GET", "/proxies").get("proxies", {})
                    if refreshed.get("PROXY", {}).get("now") != selected_name or refreshed.get("GLOBAL", {}).get("now") != "PROXY":
                        raise RuntimeError("mihomo 未确认节点同步，请重试")
                    closed_count = close_proxy_connections()
                    return {"ok": True, "group": target_group_name, "name": selected_name, "selectedGroup": selected_group or None, "closedConnections": closed_count}
                else:
                    refreshed = clash_api_request("GET", "/proxies").get("proxies", {})
                    if refreshed.get(target_group_name, {}).get("now") != selected_name:
                        raise RuntimeError("mihomo 未确认分组节点同步，请重试")
                    closed_count = close_proxy_connections(target_group_name)
                    return {"ok": True, "group": target_group_name, "name": selected_name, "selectedGroup": selected_group or None, "closedConnections": closed_count}
            return {"ok": True, "group": target_group_name, "name": selected_name, "selectedGroup": selected_group or None}
        if path == "/api/proxies/delay":
            names = data.get("names")
            if not isinstance(names, list):
                raise ValueError("节点列表格式无效")
            return {"ok": True, "delays": proxy_delays(names)}
        if path == "/api/connections/close-all":
            clash_api_request("DELETE", "/connections")
            return {"ok": True}
        if path == "/api/connections/close":
            connection_id = str(data.get("id") or "").strip()
            if not connection_id:
                raise ValueError("连接 ID 不能为空")
            clash_api_request("DELETE", f"/connections/{quote(connection_id, safe='')}")
            return {"ok": True}
        if path == "/api/proxy-mode":
            requested = str(data.get("mode") or "").strip().lower()
            if requested not in PROXY_MODE_API_VALUES:
                raise ValueError("代理模式无效")
            clash_api_request("PATCH", "/configs", {"mode": PROXY_MODE_API_VALUES[requested]})
            active = current_proxy_mode()
            if active != requested:
                raise RuntimeError(f"{current_kernel()} 没有切换到所选模式，请先应用最新配置")
            if active == "global" and current_kernel() == "mihomo":
                try:
                    all_proxies = clash_api_request("GET", "/proxies").get("proxies", {})
                    global_now = str(all_proxies.get("GLOBAL", {}).get("now") or "").strip().upper()
                    if "PROXY" in all_proxies and global_now in {"", "DIRECT", "REJECT"}:
                        clash_api_request("PUT", "/proxies/GLOBAL", {"name": "PROXY"})
                except Exception:
                    pass
            try:
                clash_api_request("DELETE", "/connections")
            except Exception:
                pass
            labels = {"rule": "规则", "global": "全局", "direct": "直连"}
            return {"ok": True, "proxyMode": active, "message": f"已切换到{labels[active]}模式，旧连接已清理"}
        if path == "/api/settings/basic":
            selected_if = str(data.get("LAN_IF") or "").strip()
            detected = detect_lan_settings(selected_if)
            if selected_if and detected.get("LAN_IF") == selected_if:
                data["LAN_IP"] = detected.get("LAN_IP") or data.get("LAN_IP", "")
                data["LAN_NET"] = detected.get("LAN_NET") or data.get("LAN_NET", "")
            allowed = {
                "LAN_IF": r"^[A-Za-z0-9_.:-]{1,64}$",
                "LAN_NET": r"^[0-9A-Fa-f:.\/]{3,64}$",
                "LAN_IP": r"^[0-9A-Fa-f:.]{3,64}$",
                "PROXY_PORT": r"^\d{2,5}$",
                "PANEL_PORT": r"^\d{2,5}$",
                "ADMIN_PORT": r"^\d{2,5}$",
                "TUN_ENABLE": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "REGION_GROUPS_ENABLE": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "SCENE_ROUTING_ENABLE": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "ADBLOCK_ENABLE": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "AUTO_FAILOPEN": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "FAKE_IP_ENABLE": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "BLOCK_QUIC_ENABLE": r"^(0|1|true|false|on|off|yes|no|enable|disable|enabled|disabled)$",
                "KERNEL": r"^(sing-box|mihomo)$",
                "DNS1": r"^[0-9A-Fa-f:.]{3,64}$",
                "DNS2": r"^[0-9A-Fa-f:.]{0,64}$",
                "SUBSCRIBE_USER_AGENT": r"^.{0,120}$",
                "DOWNLOAD_PROXY": r"^.{0,300}$",
            }
            basic_updates: dict[str, str] = {}
            bool_keys = {"TUN_ENABLE", "REGION_GROUPS_ENABLE", "SCENE_ROUTING_ENABLE", "ADBLOCK_ENABLE", "AUTO_FAILOPEN", "FAKE_IP_ENABLE", "BLOCK_QUIC_ENABLE"}
            for key, pattern in allowed.items():
                if key not in data:
                    continue
                value = str(data.get(key, "")).strip()
                if key == "KERNEL" and not value:
                    continue
                if value and not re.fullmatch(pattern, value):
                    raise ValueError(f"{key} 格式无效")
                if key.endswith("PORT") and value and not (1 <= int(value) <= 65535):
                    raise ValueError(f"{key} 端口无效")
                if key in bool_keys:
                    value = "0" if value.lower() in {"0", "false", "off", "no", "disable", "disabled"} else "1"
                basic_updates[key] = value
            save_conf_updates(basic_updates)
            return {"ok": True, "message": "基础设置已保存。端口类修改需要应用配置或重启相关服务后生效。"}
        if path == "/api/apply-hot":
            render = self._render_config()
            if not render.get("ok"):
                raise RuntimeError(render.get("output") or "配置校验失败，未应用")
            if current_kernel() == "mihomo":
                try:
                    clash_api_request("PUT", "/configs?force=true", {"path": "/etc/mihomo/config.yaml"})
                    return {"ok": True, "hot": True, "message": "配置已零断网热重载生效", "output": render.get("output", "")}
                except Exception:
                    pass
            restart = run_command(["systemctl", "restart", kernel_service()], timeout=40)
            if not restart.get("ok"):
                raise RuntimeError(restart.get("output") or "重启代理服务失败")
            return {"ok": True, "hot": False, "message": "配置已重新生成并重启生效", "output": (render.get("output", "") + "\n" + restart.get("output", "")).strip()}
        if path == "/api/settings/panel-secret":
            current = str(data.get("current") or "")
            new_secret = str(data.get("newSecret") or "").strip()
            confirm = str(data.get("confirm") or "").strip()
            old_secret = read_conf().get("PANEL_SECRET", "abc123")
            if old_secret and not hmac.compare_digest(current, old_secret):
                raise ValueError("当前密钥不正确")
            if len(new_secret) < 4:
                raise ValueError("新密钥至少 4 位")
            if new_secret != confirm:
                raise ValueError("两次输入的新密钥不一致")
            save_conf_key("PANEL_SECRET", new_secret)
            render = self._render_config()
            if render.get("ok"):
                restart = run_command(["systemctl", "restart", kernel_service()], timeout=40)
                render["restart"] = restart
                render["ok"] = restart["ok"]
                render["output"] = (render.get("output", "") + "\n" + restart.get("output", "")).strip()
            return {"ok": bool(render.get("ok")), "message": "登录密钥已修改，请重新登录", "output": render.get("output", "")}
        return {"ok": False, "error": "接口不存在"}

    def _render_config(self) -> dict:
        render_cmd, render_env = kernel_render_command()
        result = run_command(render_cmd, timeout=60, env=render_env)
        if result["ok"]:
            check = run_command(kernel_config_command(), timeout=60)
            result["check"] = check
            result["ok"] = check["ok"]
            result["output"] = (result["output"] + "\n" + check["output"]).strip()
        return result

    def _apply_config(self) -> dict:
        result = self._render_config()
        if result["ok"]:
            if current_kernel() == "mihomo":
                try:
                    clash_api_request("PUT", "/configs?force=true", {"path": "/etc/mihomo/config.yaml"})
                    result["hot"] = True
                    return result
                except Exception:
                    pass
            restart = run_command(["systemctl", "restart", kernel_service()], timeout=40)
            result["restart"] = restart
            result["ok"] = restart["ok"]
            result["output"] = (result["output"] + "\n" + restart["output"]).strip()
        return result


def main() -> None:
    conf = read_conf()
    host = os.environ.get("ADMIN_HOST", "0.0.0.0")
    port = int(os.environ.get("ADMIN_PORT", conf.get("ADMIN_PORT", "8088")))
    STATIC_DIR.mkdir(parents=True, exist_ok=True)
    _TRAFFIC_TRACKER.start()
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"BypassProxy admin listening on {host}:{port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
