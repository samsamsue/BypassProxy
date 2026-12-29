#!/usr/bin/env python3
"""Render a mihomo config from the normalized BypassProxy outbounds file."""
import ipaddress
import json
import os
import re
from pathlib import Path

from routing_rules import (
    AI_DOMAINS,
    AI_GROUP_NAME,
    AI_PREFERRED_REGIONS,
    GOOGLE_PLAY_CN_GGC_PATTERN,
    GOOGLE_PLAY_PROXY_DOMAINS,
    REGION_DEFINITIONS,
    STREAM_DOMAINS,
    STREAM_GROUP_NAME,
    STREAM_PREFERRED_REGIONS,
    classify_region_nodes,
    is_flag_enabled,
    key_as_cidr,
    load_device_policies,
    preferred_group_candidates,
    resolve_device_target,
)


def conf(path: Path) -> dict[str, str]:
    values = {}
    if path.exists():
        for raw in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip("'\"")
    return values


def normalize_domain(value: str) -> str:
    value = str(value or "").strip().lower()
    if "://" in value:
        value = value.split("://", 1)[1]
    value = re.split(r"[/?#]", value, maxsplit=1)[0]
    value = value.split(":", 1)[0]
    value = value.lstrip("*.").strip(".")
    if not value or any(char.isspace() for char in value):
        return ""
    return value


def normalize_ip(value: str) -> str:
    try:
        return str(ipaddress.ip_network(str(value or "").strip(), strict=False))
    except ValueError:
        return ""


def load_custom_rules(path: Path) -> dict[str, list[str]]:
    result = {
        "directDomains": [],
        "directIps": [],
        "proxyDomains": [],
        "proxyIps": [],
    }
    if not path.exists():
        return result
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise SystemExit("自定义分流规则必须是 JSON 对象")
    aliases = {
        "directDomains": ("directDomains", "direct_domains"),
        "directIps": ("directIps", "direct_ips"),
        "proxyDomains": ("proxyDomains", "proxy_domains"),
        "proxyIps": ("proxyIps", "proxy_ips"),
    }
    for key, names in aliases.items():
        values = []
        for name in names:
            if isinstance(data.get(name), list):
                values = data[name]
                break
        seen = set()
        for value in values:
            normalized = normalize_ip(value) if key.endswith("Ips") else normalize_domain(value)
            if normalized and normalized not in seen:
                seen.add(normalized)
                result[key].append(normalized)
    return result


def build_rules(custom_rules: dict[str, list[str]]) -> list[str]:
    rules = []
    for domain in custom_rules["proxyDomains"]:
        rules.append(f"DOMAIN-SUFFIX,{domain},PROXY")
    for cidr in custom_rules["proxyIps"]:
        rules.append(f"IP-CIDR,{cidr},PROXY,no-resolve")
    for domain in custom_rules["directDomains"]:
        rules.append(f"DOMAIN-SUFFIX,{domain},DIRECT")
    for cidr in custom_rules["directIps"]:
        rules.append(f"IP-CIDR,{cidr},DIRECT,no-resolve")
    return rules


def tls_fields(node: dict) -> dict:
    tls = node.get("tls") or {}
    if not tls.get("enabled"):
        return {}
    result = {"tls": True}
    if tls.get("server_name"):
        result["servername"] = tls["server_name"]
    if tls.get("insecure"):
        result["skip-cert-verify"] = True
    utls = tls.get("utls") or {}
    if utls.get("fingerprint"):
        result["client-fingerprint"] = utls["fingerprint"]
    reality = tls.get("reality") or {}
    if reality.get("enabled"):
        result["reality-opts"] = {
            "public-key": reality.get("public_key", ""),
            "short-id": reality.get("short_id", ""),
        }
    return result


def transport_fields(node: dict) -> dict:
    transport = node.get("transport") or {}
    kind = transport.get("type")
    if kind == "ws":
        result = {"network": "ws"}
        if transport.get("path"):
            result["ws-opts"] = {"path": transport["path"]}
            headers = transport.get("headers") or {}
            if headers:
                result["ws-opts"]["headers"] = headers
        return result
    if kind == "grpc":
        return {"network": "grpc", "grpc-opts": {"grpc-service-name": transport.get("service_name", "")}}
    if kind == "http":
        return {"network": "h2", "h2-opts": {"path": transport.get("path", ""), "host": transport.get("host", [])}}
    if kind == "xhttp":
        opts = {}
        if transport.get("path"):
            opts["path"] = transport["path"]
        if transport.get("mode"):
            opts["mode"] = transport["mode"]
        return {"network": "xhttp", "xhttp-opts": opts}
    return {}


INFORMATION_TAG_PATTERNS = (
    r"^(?:剩余流量|流量剩余|套餐到期|距离下次重置|下次重置|到期时间|有效期)",
    r"^(?:建议|公告|通知|使用说明|使用须知)[：:]",
    r"官网.*https?://",
)


def is_information_outbound(raw: dict) -> bool:
    tag = str(raw.get("tag") or "").strip()
    return bool(tag and any(re.search(pattern, tag, re.IGNORECASE) for pattern in INFORMATION_TAG_PATTERNS))


def unique_name(base: str, used: set[str]) -> str:
    name = base
    idx = 2
    while name in used:
        name = f"{base} {idx}"
        idx += 1
    used.add(name)
    return name


def convert(node: dict) -> dict | None:
    typ = node.get("type")
    if typ in {"direct", "block", "selector", "urltest", "dns"}:
        return None
    if is_information_outbound(node):
        return None
    result = {"name": str(node.get("tag") or node.get("server") or typ).strip(), "type": typ}
    result["server"] = node.get("server", "")
    result["port"] = int(node.get("server_port", 443))
    if typ == "vmess":
        result.update({"uuid": node.get("uuid", ""), "alterId": int(node.get("alter_id", 0)), "cipher": node.get("security", "auto"), "udp": True})
    elif typ == "vless":
        result["uuid"] = node.get("uuid", "")
        result["udp"] = True
        if node.get("flow"):
            result["flow"] = node["flow"]
    elif typ == "trojan":
        result.update({"password": node.get("password", ""), "udp": True})
    elif typ == "shadowsocks":
        result.update({"cipher": node.get("method", ""), "password": node.get("password", ""), "udp": True})
    elif typ == "hysteria2":
        result["password"] = node.get("password", "")
        obfs = node.get("obfs")
        if isinstance(obfs, dict) and obfs.get("type"):
            result["obfs"] = str(obfs["type"])
            if obfs.get("password"):
                result["obfs-password"] = str(obfs["password"])
    else:
        return None
    result.update(tls_fields(node))
    result.update(transport_fields(node))
    return result


def main() -> None:
    values = conf(Path(os.environ.get("ROUTER_CONF", "/etc/bypassproxy/router.conf")))
    source = Path(os.environ.get("OUTBOUNDS_JSON", "/etc/bypassproxy/outbounds.json"))
    target = Path(os.environ.get("OUTPUT", "/etc/mihomo/config.yaml"))
    custom_rules_path = Path(
        os.environ.get(
            "CUSTOM_RULES_JSON",
            values.get("CUSTOM_RULES_JSON", "/etc/bypassproxy/custom-rules.json"),
        )
    )
    device_policies_path = Path(
        os.environ.get(
            "DEVICE_POLICIES_JSON",
            values.get("DEVICE_POLICIES_JSON", "/etc/bypassproxy/device-policies.json"),
        )
    )
    raw = json.loads(source.read_text(encoding="utf-8-sig"))
    nodes = raw.get("outbounds", []) if isinstance(raw, dict) else raw
    used_names = {
        "自动选择",
        "故障转移",
        "PROXY",
        "DIRECT",
        "REJECT",
        "GLOBAL",
        AI_GROUP_NAME,
        STREAM_GROUP_NAME,
        *(label for label, _pat in REGION_DEFINITIONS),
    }
    converted = []
    for node in nodes:
        if not isinstance(node, dict):
            continue
        item = convert(node)
        if item:
            item["name"] = unique_name(item["name"], used_names)
            converted.append((item, str(node.get("_subscription") or "").strip()))
    proxies = [item for item, _subscription in converted]
    if not proxies:
        raise SystemExit("没有可转换的 mihomo 节点")
    names = [item["name"] for item in proxies]
    auto_group = "自动选择"
    fallback_group = "故障转移"
    groups = [
        {"name": auto_group, "type": "url-test", "url": "https://www.gstatic.com/generate_204", "interval": 300, "tolerance": 150, "lazy": True, "proxies": names},
        {"name": fallback_group, "type": "fallback", "url": "https://www.gstatic.com/generate_204", "interval": 120, "lazy": True, "proxies": names},
    ]
    region_group_names: list[str] = []
    if is_flag_enabled(values, "REGION_GROUPS_ENABLE", True):
        for label, matched in classify_region_nodes(names):
            groups.append(
                {
                    "name": label,
                    "type": "url-test",
                    "url": "https://www.gstatic.com/generate_204",
                    "interval": 300,
                    "tolerance": 150,
                    "lazy": True,
                    "proxies": matched,
                }
            )
            region_group_names.append(label)

    subscription_groups = []
    grouped: dict[str, list[str]] = {}
    for item, subscription in converted:
        if subscription:
            grouped.setdefault(subscription, []).append(item["name"])
    for subscription, group_names in grouped.items():
        group_name = f"订阅 - {subscription}"
        groups.append({"name": group_name, "type": "select", "proxies": group_names, "default": group_names[0]})
        subscription_groups.append(group_name)
    # Keep subscription groups visible for browsing, and also expose concrete nodes and region groups in PROXY.
    groups.append(
        {
            "name": "PROXY",
            "type": "select",
            "proxies": [auto_group, fallback_group, *region_group_names, *names],
            "default": auto_group,
        }
    )

    scene_enabled = is_flag_enabled(values, "SCENE_ROUTING_ENABLE", True)
    adblock_enabled = is_flag_enabled(values, "ADBLOCK_ENABLE", False)
    fake_ip_enabled = is_flag_enabled(values, "FAKE_IP_ENABLE", False)
    block_quic_enabled = is_flag_enabled(values, "BLOCK_QUIC_ENABLE", True)
    if scene_enabled:
        ai_proxies = preferred_group_candidates(AI_PREFERRED_REGIONS, region_group_names, ["PROXY", auto_group, *names])
        stream_proxies = preferred_group_candidates(STREAM_PREFERRED_REGIONS, region_group_names, ["PROXY", auto_group, *names])
        groups.append({"name": AI_GROUP_NAME, "type": "select", "proxies": ai_proxies, "default": ai_proxies[0]})
        groups.append({"name": STREAM_GROUP_NAME, "type": "select", "proxies": stream_proxies, "default": stream_proxies[0]})

    custom_rules = load_custom_rules(custom_rules_path)
    device_policies = load_device_policies(device_policies_path)
    valid_group_names = {item["name"] for item in groups}
    device_rules = [
        f"SRC-IP-CIDR,{key_as_cidr(device_key)},{resolve_device_target(policy, valid_group_names, 'PROXY', 'DIRECT')}"
        for device_key, policy in device_policies.items()
    ]
    domestic_dns = [
        value for value in (values.get("DNS1", "223.5.5.5"), values.get("DNS2", "119.29.29.29")) if value
    ] or ["223.5.5.5", "119.29.29.29"]
    remote_doh = ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"]
    dns_listen_port = int(values.get("TUN_DNS_PORT", "1053"))
    nameserver_policy: dict[str, list[str]] = {}
    for domain in custom_rules["directDomains"]:
        if domain != "localhost" and not normalize_ip(domain):
            nameserver_policy[f"+.{domain}"] = domestic_dns
    for domain in custom_rules["proxyDomains"]:
        if domain != "localhost" and not normalize_ip(domain):
            nameserver_policy[f"+.{domain}"] = remote_doh
    for domain in GOOGLE_PLAY_PROXY_DOMAINS:
        nameserver_policy[domain] = remote_doh
    nameserver_policy["geosite:cn,private"] = domestic_dns
    nameserver_policy[
        "+.cn,+.qq.com,+.weixin.qq.com,+.servicewechat.com,+.wechat.com,"
        "+.weixinbridge.com,+.alipay.com,+.taobao.com,+.jd.com,+.bilibili.com,"
        "+.douyin.com,+.captive.apple.com,+.msftconnecttest.com"
    ] = domestic_dns
    if scene_enabled:
        nameserver_policy[",".join(f"+.{domain}" for domain in (*AI_DOMAINS, *STREAM_DOMAINS))] = remote_doh
    nameserver_policy["geosite:gfw,geolocation-!cn"] = remote_doh

    scene_rules: list[str] = []
    if scene_enabled:
        scene_rules.extend([
            f"GEOSITE,openai,{AI_GROUP_NAME}",
            f"GEOSITE,anthropic,{AI_GROUP_NAME}",
        ])
        scene_rules.extend(f"DOMAIN-SUFFIX,{domain},{AI_GROUP_NAME}" for domain in AI_DOMAINS)
        scene_rules.extend([
            f"GEOSITE,youtube,{STREAM_GROUP_NAME}",
            f"GEOSITE,netflix,{STREAM_GROUP_NAME}",
        ])
        scene_rules.extend(f"DOMAIN-SUFFIX,{domain},{STREAM_GROUP_NAME}" for domain in STREAM_DOMAINS)
    adblock_rules = ["GEOSITE,category-ads-all,REJECT"] if adblock_enabled else []

    config = {
        "mixed-port": int(values.get("PROXY_PORT", "7890")),
        "listeners": [
            {
                "name": "speed-test-in",
                "type": "mixed",
                "port": int(values.get("SPEED_TEST_PORT", "7891")),
                "listen": "127.0.0.1",
                "udp": True,
                "proxy": "PROXY",
            }
        ],
        "allow-lan": True,
        "bind-address": "*",
        "mode": "Rule",
        "log-level": "info",
        "external-controller": f"0.0.0.0:{values.get('PANEL_PORT', '9091')}",
        "secret": values.get("PANEL_SECRET", "abc123"),
        # Keep the UI below mihomo's -d directory; absolute paths outside it are rejected.
        "external-ui": "ui",
        "ipv6": False,
        "unified-delay": True,
        "tcp-concurrent": True,
        "keep-alive-interval": 15,
        "keep-alive-idle": 600,
        "find-process-mode": "off",
        "geo-auto-update": True,
        "geo-update-interval": 72,
        "profile": {
            "store-selected": True,
            "store-fake-ip": True,
        },
        "sniffer": {
            "enable": True,
            "force-dns-mapping": True,
            "parse-pure-ip": True,
            "override-destination": True,
            "sniff": {
                "HTTP": {"ports": [80, "8080-8880"], "override-destination": True},
                "TLS": {"ports": [443, 8443]},
                "QUIC": {"ports": [443, 8443]},
            },
            "skip-domain": ["Mijia Cloud", "+.push.apple.com"],
            "skip-dst-address": ["127.0.0.0/8", "192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "100.64.0.0/10"],
        },
        "dns": {
            "enable": True,
            "listen": f"0.0.0.0:{dns_listen_port}",
            "ipv6": False,
            "enhanced-mode": "fake-ip" if fake_ip_enabled else "redir-host",
            **(
                {
                    "fake-ip-range": "198.18.0.1/16",
                    "fake-ip-filter": [
                        "*.lan",
                        "*.local",
                        "*.localdomain",
                        "localhost.ptlogin2.qq.com",
                        "+.msftconnecttest.com",
                        "+.msftncsi.com",
                        "time.*.com",
                        "time.*.gov",
                        "time.*.edu.cn",
                        "time.*.apple.com",
                        "ntp.*.com",
                        "*.ntp.org.cn",
                        "+.pool.ntp.org",
                        "+.push.apple.com",
                        "Mijia Cloud",
                        "stun.*.*",
                        "stun.*.*.*",
                        "+.stun.*.*",
                        "+.stun.*.*.*",
                        "geosite:cn",
                        "geosite:private",
                    ],
                }
                if fake_ip_enabled
                else {}
            ),
            "respect-rules": True,
            "default-nameserver": domestic_dns,
            "proxy-server-nameserver": domestic_dns,
            "direct-nameserver": domestic_dns,
            "nameserver-policy": nameserver_policy,
            "nameserver": domestic_dns,
            "fallback": remote_doh,
            "fallback-filter": {
                "geoip": True,
                "geoip-code": "CN",
                "ipcidr": ["240.0.0.0/4", "0.0.0.0/32", "127.0.0.1/32"],
            },
        },
        "tun": {
            "enable": values.get("TUN_ENABLE", "1") not in {"0", "false", "off"},
            "stack": "mixed",
            "strict-route": True,
            "device": values.get("TUN_NAME", "sbtun0"),
            "mtu": int(values.get("TUN_MTU", "1400")),
            "auto-route": True,
            "auto-detect-interface": True,
            "dns-hijack": ["any:53", "tcp://any:53"],
        },
        "proxies": proxies,
        "proxy-groups": groups,
        "rules": [
            "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
            "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
            "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
            "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
            *device_rules,
            *build_rules(custom_rules),
            *adblock_rules,
            *scene_rules,
            *(
                [f"AND,((DOMAIN,{domain}),(NETWORK,udp),(DST-PORT,443)),REJECT" for domain in GOOGLE_PLAY_PROXY_DOMAINS]
                if block_quic_enabled
                else []
            ),
            *(f"DOMAIN,{domain},PROXY" for domain in GOOGLE_PLAY_PROXY_DOMAINS),
            f"DOMAIN-REGEX,{GOOGLE_PLAY_CN_GGC_PATTERN},DIRECT",
            "GEOSITE,CN,DIRECT",
            "GEOIP,CN,DIRECT,no-resolve",
            *(["AND,((NETWORK,udp),(DST-PORT,443)),REJECT"] if block_quic_enabled else []),
            "MATCH,PROXY",
        ],
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_target = target.with_name(f".{target.name}.tmp.{os.getpid()}")
    tmp_target.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        tmp_target.chmod(0o600)
    except OSError:
        pass
    os.replace(tmp_target, target)
    print(target)


if __name__ == "__main__":
    main()
