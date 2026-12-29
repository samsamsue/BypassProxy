#!/usr/bin/env python3
import ipaddress
import json
import os
import re
import shlex
from pathlib import Path
from urllib.parse import urlsplit

from routing_rules import (
    AI_DOMAINS,
    AI_GROUP_NAME,
    AI_PREFERRED_REGIONS,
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


ROOT = Path(__file__).resolve().parents[1]
INTERNAL_OUTBOUND_KEYS = {"_subscription", "_subscription_id"}


def load_conf(path: Path) -> dict:
    values = {}
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = parse_conf_value(value.strip())
    return values


def parse_conf_value(value: str) -> str:
    try:
        parts = shlex.split(value, comments=False, posix=True)
    except ValueError:
        return value
    if len(parts) == 1:
        return parts[0]
    return value


def unique_reserved_tag(base: str, used: set[str]) -> str:
    tag = base
    index = 2
    while tag in used:
        tag = f"{base} {index}"
        index += 1
    used.add(tag)
    return tag


INFORMATION_TAG_PATTERNS = (
    r"^(?:剩余流量|流量剩余|套餐到期|距离下次重置|下次重置|到期时间|有效期)",
    r"^(?:建议|公告|通知|使用说明|使用须知)[：:]",
    r"官网.*https?://",
)


def is_information_outbound(raw: dict) -> bool:
    tag = str(raw.get("tag") or "").strip()
    return bool(tag and any(re.search(pattern, tag, re.IGNORECASE) for pattern in INFORMATION_TAG_PATTERNS))


def is_valid_sing_box_outbound(raw: dict) -> bool:
    transport = raw.get("transport")
    if isinstance(transport, dict) and str(transport.get("type") or "").strip().lower() == "xhttp":
        return False
    tls = raw.get("tls")
    if not isinstance(tls, dict):
        return True
    reality = tls.get("reality")
    if not isinstance(reality, dict) or not reality.get("enabled"):
        return True
    public_key = str(reality.get("public_key") or "").strip()
    return bool(re.fullmatch(r"[A-Za-z0-9_-]{43}", public_key))


def prepare_proxy_outbounds(data: list[dict]) -> list[tuple[dict, dict]]:
    reserved = {
        "auto",
        "proxy",
        "direct",
        "block",
        AI_GROUP_NAME,
        STREAM_GROUP_NAME,
        *(label for label, _pat in REGION_DEFINITIONS),
    }
    used = set(reserved)
    prepared = []
    for raw in data:
        if raw.get("type") in {"direct", "block"} or is_information_outbound(raw):
            continue
        if not is_valid_sing_box_outbound(raw):
            continue
        item = {key: value for key, value in raw.items() if key not in INTERNAL_OUTBOUND_KEYS}
        tag = str(item.get("tag") or item.get("server") or item.get("type") or "proxy").strip()
        item["tag"] = unique_reserved_tag(tag, used)
        prepared.append((raw, item))
    return prepared



CUSTOM_RULE_KEYS = {
    "proxy_domains": "proxy",
    "proxy_ips": "proxy",
    "direct_domains": "direct",
    "direct_ips": "direct",
}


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


def normalize_ip_cidr(value: str) -> str:
    value = str(value or "").strip()
    if not value:
        return ""
    try:
        return str(ipaddress.ip_network(value, strict=False))
    except ValueError:
        return ""


def clean_rule_values(values, kind: str) -> list[str]:
    result = []
    seen = set()
    normalizer = normalize_ip_cidr if kind == "ip" else normalize_domain
    if not isinstance(values, list):
        return result
    for raw in values:
        value = normalizer(str(raw))
        if value and value not in seen:
            seen.add(value)
            result.append(value)
    return result


def load_custom_rules(path: Path) -> dict[str, list[str]]:
    if not path.exists():
        return {
            "proxy_domains": [],
            "proxy_ips": [],
            "direct_domains": [],
            "direct_ips": [],
        }
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        raise SystemExit(f"自定义分流规则读取失败：{exc}") from exc
    if not isinstance(data, dict):
        raise SystemExit("自定义分流规则必须是 JSON 对象")

    proxy_domains = clean_rule_values(data.get("proxyDomains") or data.get("proxy_domains"), "domain")
    proxy_ips = clean_rule_values(data.get("proxyIps") or data.get("proxy_ips"), "ip")
    direct_domains = clean_rule_values(data.get("directDomains") or data.get("direct_domains"), "domain")
    direct_ips = clean_rule_values(data.get("directIps") or data.get("direct_ips"), "ip")

    return {
        "proxy_domains": proxy_domains,
        "proxy_ips": proxy_ips,
        "direct_domains": direct_domains,
        "direct_ips": direct_ips,
    }


def build_custom_route_rules(custom_rules: dict[str, list[str]]) -> list[dict]:
    rules = []
    if custom_rules["proxy_domains"]:
        rules.append({"domain_suffix": custom_rules["proxy_domains"], "outbound": "proxy"})
    if custom_rules["proxy_ips"]:
        rules.append({"ip_cidr": custom_rules["proxy_ips"], "outbound": "proxy"})
    if custom_rules["direct_domains"]:
        rules.append({"domain_suffix": custom_rules["direct_domains"], "outbound": "direct"})
    if custom_rules["direct_ips"]:
        rules.append({"ip_cidr": custom_rules["direct_ips"], "outbound": "direct"})
    return rules


def insert_custom_route_rules(config: dict, custom_rules: list[dict]) -> None:
    if not custom_rules:
        return
    route = config.get("route")
    if not isinstance(route, dict):
        raise SystemExit("配置模板缺少 route 对象")
    rules = route.get("rules")
    if not isinstance(rules, list):
        raise SystemExit("配置模板缺少 route.rules 列表")
    insert_at = 0
    while insert_at < len(rules) and isinstance(rules[insert_at], dict):
        rule = rules[insert_at]
        is_priority_rule = (
            rule.get("action") in {"hijack-dns", "sniff"}
            or rule.get("inbound") == ["speed-test-in"]
            or "clash_mode" in rule
            or (rule.get("outbound") == "direct" and "ip_cidr" in rule)
        )
        if not is_priority_rule:
            break
        insert_at += 1
    rules[insert_at:insert_at] = custom_rules


def insert_custom_dns_rules(config: dict, custom_rules: dict[str, list[str]]) -> None:
    dns = config.get("dns")
    if not isinstance(dns, dict):
        raise SystemExit("配置模板缺少 dns 对象")
    rules = dns.get("rules")
    if not isinstance(rules, list):
        raise SystemExit("配置模板缺少 dns.rules 列表")

    additions = []
    if custom_rules["proxy_domains"]:
        additions.append({"domain_suffix": custom_rules["proxy_domains"], "server": "remote"})
    if custom_rules["direct_domains"]:
        additions.append({"domain_suffix": custom_rules["direct_domains"], "server": "cn"})
    if not additions:
        return

    insert_at = 0
    while insert_at < len(rules) and isinstance(rules[insert_at], dict) and "clash_mode" in rules[insert_at]:
        insert_at += 1
    rules[insert_at:insert_at] = additions


def is_enabled(value: str) -> bool:
    return str(value).strip().lower() not in {"0", "false", "off", "no", "disable", "disabled", "关", "关闭"}


def apply_tun_switch(config: dict, enabled: bool) -> None:
    if enabled:
        return
    inbounds = config.get("inbounds")
    if not isinstance(inbounds, list):
        raise SystemExit("配置模板缺少 inbounds 列表")
    config["inbounds"] = [item for item in inbounds if not (isinstance(item, dict) and item.get("type") == "tun")]


def subscription_display_name(name: str, sub_id: str) -> str:
    name = name.strip()
    if "://" in name:
        parsed = urlsplit(name)
        name = parsed.hostname or parsed.path.strip("/")
    return name or f"订阅 {sub_id}"


def group_tags(prepared: list[tuple[dict, dict]]) -> list[tuple[str, str, list[str]]]:
    groups = []
    by_key = {}
    for raw, item in prepared:
        name = str(raw.get("_subscription") or "").strip()
        sub_id = str(raw.get("_subscription_id") or name).strip()
        if not name:
            continue
        key = sub_id or name
        if key not in by_key:
            by_key[key] = {"name": subscription_display_name(name, sub_id), "tags": []}
            groups.append(key)
        by_key[key]["tags"].append(item["tag"])
    return [(key, by_key[key]["name"], by_key[key]["tags"]) for key in groups]


def load_outbounds(path: Path, values: dict[str, str]) -> tuple[str, set[str]]:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if isinstance(data, dict):
        data = data.get("outbounds", [])
    if not isinstance(data, list):
        raise SystemExit("outbounds.json 必须是 JSON 列表，或包含 outbounds 字段的对象")
    prepared = prepare_proxy_outbounds(data)
    proxies = [item for _raw, item in prepared]
    tags = [item["tag"] for item in proxies]
    if not tags:
        raise SystemExit("outbounds.json has no proxy outbounds")
    generated = []
    generated_used = set(tags)
    auto_tag = unique_reserved_tag("auto", generated_used)
    generated.append(
        {
            "type": "urltest",
            "tag": auto_tag,
            "outbounds": tags,
            "url": "https://www.gstatic.com/generate_204",
            "interval": "1m",
            "tolerance": 50,
            "interrupt_exist_connections": True,
        }
    )
    region_tags: list[str] = []
    if is_flag_enabled(values, "REGION_GROUPS_ENABLE", True):
        for label, matched in classify_region_nodes(tags):
            region_tag = unique_reserved_tag(label, generated_used)
            generated.append(
                {
                    "type": "urltest",
                    "tag": region_tag,
                    "outbounds": matched,
                    "url": "https://www.gstatic.com/generate_204",
                    "interval": "2m",
                    "tolerance": 50,
                }
            )
            region_tags.append(region_tag)

    subscription_selectors = []
    for _sub_id, name, sub_tags in group_tags(prepared):
        group_selector_tag = unique_reserved_tag(f"订阅 - {name}", generated_used)
        generated.append(
            {
                "type": "selector",
                "tag": group_selector_tag,
                "outbounds": sub_tags,
                "default": sub_tags[0],
            }
        )
        subscription_selectors.append(group_selector_tag)

    scene_selectors = []
    if is_flag_enabled(values, "SCENE_ROUTING_ENABLE", True):
        ai_candidates = preferred_group_candidates(AI_PREFERRED_REGIONS, region_tags, ["proxy", auto_tag, *subscription_selectors, *tags])
        stream_candidates = preferred_group_candidates(STREAM_PREFERRED_REGIONS, region_tags, ["proxy", auto_tag, *subscription_selectors, *tags])
        generated.append({"type": "selector", "tag": AI_GROUP_NAME, "outbounds": ai_candidates, "default": ai_candidates[0]})
        generated.append({"type": "selector", "tag": STREAM_GROUP_NAME, "outbounds": stream_candidates, "default": stream_candidates[0]})
        scene_selectors.extend([AI_GROUP_NAME, STREAM_GROUP_NAME])

    generated = [
        *generated,
        {"type": "selector", "tag": "proxy", "outbounds": [auto_tag, *region_tags, *subscription_selectors], "default": auto_tag},
        {"type": "direct", "tag": "direct"},
        {"type": "block", "tag": "block"},
    ] + proxies
    valid_groups = {auto_tag, "proxy", *region_tags, *subscription_selectors, *scene_selectors}
    return ",\n    ".join(json.dumps(item, ensure_ascii=False, indent=4) for item in generated), valid_groups


def apply_extra_rules(
    config: dict,
    values: dict[str, str],
    custom_rules: dict[str, list[str]],
    device_policies: dict[str, str],
    valid_groups: set[str],
    rule_dir: Path,
) -> None:
    route = config.get("route")
    dns = config.get("dns")
    if not isinstance(route, dict) or not isinstance(dns, dict):
        return
    rule_sets = route.setdefault("rule_set", [])
    existing_tags = {item.get("tag") for item in rule_sets if isinstance(item, dict)}

    def ensure_local_ruleset(tag: str) -> bool:
        path = rule_dir / f"{tag}.srs"
        if not path.is_file():
            return False
        if tag not in existing_tags:
            rule_sets.append({"type": "local", "tag": tag, "format": "binary", "path": str(path)})
            existing_tags.add(tag)
        return True

    route_additions: list[dict] = []
    for device_key, policy in device_policies.items():
        tgt = resolve_device_target(policy, valid_groups, "proxy", "direct")
        route_additions.append({"source_ip_cidr": [key_as_cidr(device_key)], "outbound": tgt})

    route_additions.extend(build_custom_route_rules(custom_rules))

    if is_flag_enabled(values, "ADBLOCK_ENABLE", False) and ensure_local_ruleset("geosite-category-ads-all"):
        route_additions.append({"rule_set": "geosite-category-ads-all", "outbound": "block"})

    dns_additions: list[dict] = []
    if GOOGLE_PLAY_PROXY_DOMAINS:
        route_additions.append({"domain": list(GOOGLE_PLAY_PROXY_DOMAINS), "outbound": "proxy"})
        dns_additions.append({"domain": list(GOOGLE_PLAY_PROXY_DOMAINS), "server": "remote"})
    if is_flag_enabled(values, "SCENE_ROUTING_ENABLE", True):
        ai_sets = [tag for tag in ("geosite-openai",) if ensure_local_ruleset(tag)]
        stream_sets = [tag for tag in ("geosite-youtube", "geosite-netflix") if ensure_local_ruleset(tag)]
        if ai_sets:
            route_additions.append({"rule_set": ai_sets, "outbound": AI_GROUP_NAME})
            dns_additions.append({"rule_set": ai_sets, "server": "remote"})
        route_additions.append({"domain_suffix": list(AI_DOMAINS), "outbound": AI_GROUP_NAME})
        if stream_sets:
            route_additions.append({"rule_set": stream_sets, "outbound": STREAM_GROUP_NAME})
            dns_additions.append({"rule_set": stream_sets, "server": "remote"})
        route_additions.append({"domain_suffix": list(STREAM_DOMAINS), "outbound": STREAM_GROUP_NAME})
        dns_additions.append({"domain_suffix": [*AI_DOMAINS, *STREAM_DOMAINS], "server": "remote"})

    if dns_additions:
        dns_rules = dns.setdefault("rules", [])
        insert_at = 0
        while insert_at < len(dns_rules) and isinstance(dns_rules[insert_at], dict) and "clash_mode" in dns_rules[insert_at]:
            insert_at += 1
        dns_rules[insert_at:insert_at] = dns_additions

    insert_custom_route_rules(config, route_additions)


def main() -> None:
    conf_path = Path(os.environ.get("ROUTER_CONF", ROOT / "router.conf"))
    outbounds_path = Path(os.environ.get("OUTBOUNDS_JSON", ROOT / "secrets" / "outbounds.json"))
    out_path = Path(os.environ.get("OUTPUT", ROOT / "build" / "config.json"))

    if not conf_path.exists():
        raise SystemExit(f"缺少 {conf_path}；请先创建 router.conf")
    if not outbounds_path.exists():
        raise SystemExit(f"缺少 {outbounds_path}；请先配置订阅或节点")

    values = {
        "LAN_IF": "enp3s0",
        "LAN_NET": "192.168.3.0/24",
        "LAN_IP": "192.168.3.88",
        "PROXY_PORT": "7890",
        "SPEED_TEST_PORT": "7891",
        "PANEL_PORT": "9091",
        "PANEL_SECRET": "abc123",
        "TUN_ENABLE": "1",
        "TUN_NAME": "sbtun0",
        "TUN_ADDRESS": "28.0.0.1/30",
        "DNS1": "223.5.5.5",
        "DNS2": "119.29.29.29",
    }
    values.update(load_conf(conf_path))
    template = (ROOT / "templates" / "sing-box.template.json").read_text(encoding="utf-8")
    outbounds_text, valid_groups = load_outbounds(outbounds_path, values)
    values["OUTBOUNDS"] = outbounds_text

    for key, value in values.items():
        template = template.replace("{{" + key + "}}", value)

    unresolved = [part.split("}}", 1)[0] for part in template.split("{{")[1:]]
    if unresolved:
        raise SystemExit(f"模板里还有未解析的配置项：{', '.join(sorted(set(unresolved)))}")

    config = json.loads(template)
    apply_tun_switch(config, is_enabled(values.get("TUN_ENABLE", "1")))
    custom_rules_path = Path(os.environ.get("CUSTOM_RULES_JSON", values.get("CUSTOM_RULES_JSON", "/etc/bypassproxy/custom-rules.json")))
    device_policies_path = Path(os.environ.get("DEVICE_POLICIES_JSON", values.get("DEVICE_POLICIES_JSON", "/etc/bypassproxy/device-policies.json")))
    custom_rules = load_custom_rules(custom_rules_path)
    device_policies = load_device_policies(device_policies_path)
    insert_custom_dns_rules(config, custom_rules)
    apply_extra_rules(config, values, custom_rules, device_policies, valid_groups, Path(os.environ.get("RULE_DIR", "/etc/bypassproxy/rules")))
    rendered = json.dumps(config, ensure_ascii=False, indent=2) + "\n"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_path.with_name(f".{out_path.name}.tmp.{os.getpid()}")
    tmp_out.write_text(rendered, encoding="utf-8")
    try:
        tmp_out.chmod(0o600)
    except OSError:
        pass
    os.replace(tmp_out, out_path)
    print(out_path)


if __name__ == "__main__":
    main()
