#!/usr/bin/env python3
"""Shared region/scene routing definitions, per-device policy helpers, and route evaluation."""
import ipaddress
import json
import re
from pathlib import Path


REGION_DEFINITIONS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("🇭🇰 香港", re.compile(r"(?:香港|深港|港|\bHK\b|Hong\s*Kong|🇭🇰)", re.IGNORECASE)),
    ("🇹🇼 台湾", re.compile(r"(?:台湾|台灣|台北|台中|高雄|彰化|Hinet|\bTW\b|Taiwan|🇹🇼)", re.IGNORECASE)),
    ("🇲🇴 澳门", re.compile(r"(?:澳门|澳門|\bMO\b|Macau|Macao|🇲🇴)", re.IGNORECASE)),
    ("🇸🇬 新加坡", re.compile(r"(?:新加坡|狮城|坡|\bSG\b|Singapore|🇸🇬)", re.IGNORECASE)),
    ("🇯🇵 日本", re.compile(r"(?:日本|东京|大阪|埼玉|\bJP\b|Japan|🇯🇵)", re.IGNORECASE)),
    ("🇰🇷 韩国", re.compile(r"(?:韩国|韓國|首尔|春川|\bKR\b|Korea|🇰🇷)", re.IGNORECASE)),
    ("🇺🇸 美国", re.compile(r"(?:美国|洛杉矶|圣何塞|西雅图|纽约|达拉斯|芝加哥|硅谷|凤凰城|\bUSA?\b|United\s*States|🇺🇸)", re.IGNORECASE)),
    ("🇻🇳 越南", re.compile(r"(?:越南|河内|胡志明|\bVN\b|Vietnam|🇻🇳)", re.IGNORECASE)),
    ("🇹🇭 泰国", re.compile(r"(?:泰国|曼谷|\bTH\b|Thailand|🇹🇭)", re.IGNORECASE)),
    ("🇲🇾 马来西亚", re.compile(r"(?:马来西亚|马来|吉隆坡|\bMY\b|Malaysia|🇲🇾)", re.IGNORECASE)),
    ("🇵🇭 菲律宾", re.compile(r"(?:菲律宾|马尼拉|\bPH\b|Philippines|🇵🇭)", re.IGNORECASE)),
    ("🇮🇩 印尼", re.compile(r"(?:印尼|印度尼西亚|雅加达|\bID\b|Indonesia|🇮🇩)", re.IGNORECASE)),
    ("🇮🇳 印度", re.compile(r"(?:印度|孟买|新德里|班加罗尔|\bIN\b|India|🇮🇳)", re.IGNORECASE)),
    ("🇬🇧 英国", re.compile(r"(?:英国|伦敦|\bUK\b|\bGB\b|Britain|United\s*Kingdom|🇬🇧)", re.IGNORECASE)),
    ("🇩🇪 德国", re.compile(r"(?:德国|法兰克福|柏林|\bDE\b|Germany|🇩🇪)", re.IGNORECASE)),
    ("🇫🇷 法国", re.compile(r"(?:法国|巴黎|\bFR\b|France|🇫🇷)", re.IGNORECASE)),
    ("🇳🇱 荷兰", re.compile(r"(?:荷兰|阿姆斯特丹|\bNL\b|Netherlands|🇳🇱)", re.IGNORECASE)),
    ("🇨🇭 瑞士", re.compile(r"(?:瑞士|苏黎世|\bCH\b|Switzerland|🇨🇭)", re.IGNORECASE)),
    ("🇸🇪 瑞典", re.compile(r"(?:瑞典|斯德哥尔摩|\bSE\b|Sweden|🇸🇪)", re.IGNORECASE)),
    ("🇮🇹 意大利", re.compile(r"(?:意大利|米兰|罗马|\bIT\b|Italy|🇮🇹)", re.IGNORECASE)),
    ("🇪🇸 西班牙", re.compile(r"(?:西班牙|马德里|\bES\b|Spain|🇪🇸)", re.IGNORECASE)),
    ("🇵🇱 波兰", re.compile(r"(?:波兰|华沙|\bPL\b|Poland|🇵🇱)", re.IGNORECASE)),
    ("🇷🇺 俄罗斯", re.compile(r"(?:俄罗斯|莫斯科|伯力|圣彼得堡|\bRU\b|Russia|🇷🇺)", re.IGNORECASE)),
    ("🇺🇦 乌克兰", re.compile(r"(?:乌克兰|基辅|\bUA\b|Ukraine|🇺🇦)", re.IGNORECASE)),
    ("🇹🇷 土耳其", re.compile(r"(?:土耳其|伊斯坦布尔|\bTR\b|Turkey|Türkiye|🇹🇷)", re.IGNORECASE)),
    ("🇦🇪 阿联酋", re.compile(r"(?:阿联酋|迪拜|\bAE\b|UAE|Dubai|🇦🇪)", re.IGNORECASE)),
    ("🇮🇱 以色列", re.compile(r"(?:以色列|特拉维夫|\bIL\b|Israel|🇮🇱)", re.IGNORECASE)),
    ("🇨🇦 加拿大", re.compile(r"(?:加拿大|多伦多|温哥华|蒙特利尔|\bCA\b|Canada|🇨🇦)", re.IGNORECASE)),
    ("🇦🇺 澳大利亚", re.compile(r"(?:澳大利亚|澳洲|悉尼|墨尔本|\bAU\b|Australia|🇦🇺)", re.IGNORECASE)),
    ("🇳🇿 新西兰", re.compile(r"(?:新西兰|奥克兰|\bNZ\b|New\s*Zealand|🇳🇿)", re.IGNORECASE)),
    ("🇧🇷 巴西", re.compile(r"(?:巴西|圣保罗|\bBR\b|Brazil|🇧🇷)", re.IGNORECASE)),
    ("🇦🇷 阿根廷", re.compile(r"(?:阿根廷|布宜诺斯艾利斯|\bAR\b|Argentina|🇦🇷)", re.IGNORECASE)),
    ("🇲🇽 墨西哥", re.compile(r"(?:墨西哥|\bMX\b|Mexico|🇲🇽)", re.IGNORECASE)),
    ("🇨🇱 智利", re.compile(r"(?:智利|圣地亚哥|\bCL\b|Chile|🇨🇱)", re.IGNORECASE)),
    ("🇿🇦 南非", re.compile(r"(?:南非|约翰内斯堡|\bZA\b|South\s*Africa|🇿🇦)", re.IGNORECASE)),
)

FLAG_EMOJI_RE = re.compile(r"[\U0001F1E6-\U0001F1FF]{2}")
OTHER_REGION_LABEL = "🌐 其他地区"

AI_GROUP_NAME = "🤖 AI 服务"
STREAM_GROUP_NAME = "🎬 海外流媒体"
AI_PREFERRED_REGIONS = ("🇺🇸 美国", "🇸🇬 新加坡", "🇯🇵 日本", "🇹🇼 台湾", "🇰🇷 韩国", "🇬🇧 英国", "🇩🇪 德国")
STREAM_PREFERRED_REGIONS = ("🇭🇰 香港", "🇹🇼 台湾", "🇸🇬 新加坡", "🇯🇵 日本", "🇺🇸 美国", "🇰🇷 韩国", "🇬🇧 英国")

AI_DOMAINS = (
    "openai.com",
    "chatgpt.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "anthropic.com",
    "claude.ai",
    "gemini.google.com",
    "aistudio.google.com",
    "generativelanguage.googleapis.com",
    "aisandbox-pa.googleapis.com",
    "antigravity.google",
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.sandbox.googleapis.com",
    "perplexity.ai",
    "cursor.sh",
    "cursor.com",
    "grok.com",
    "x.ai",
    "copilot.microsoft.com",
)

STREAM_DOMAINS = (
    "youtube.com",
    "googlevideo.com",
    "ytimg.com",
    "youtu.be",
    "netflix.com",
    "nflxvideo.net",
    "nflximg.net",
    "nflxso.net",
    "disneyplus.com",
    "tiktok.com",
    "spotify.com",
)

# Google Play / GMS mainland endpoint: if routed DIRECT via GEOSITE,CN, Google assigns
# China ISP GGC nodes (e.g. Guangdong Telecom sn-j5o*) where several mirror IPs time out,
# causing multi-split APK downloads to stall near completion. Routing it through PROXY lets
# Google assign healthy overseas CDN nodes instead.
GOOGLE_PLAY_PROXY_DOMAINS = ("services.googleapis.cn",)

# Google Play mainland China GGC cache servers (Beijing 2x3 / Shanghai ni5 / Guangzhou j5o).
# Kept as a DIRECT safety net in case any cached download URL still points to a domestic GGC node.
GOOGLE_PLAY_CN_GGC_PATTERN = r"^r+[0-9]+(---|\.)sn-(2x3|ni5|j5o)[a-z0-9-]+\.xn--ngstr-lra8j\.com$"
GOOGLE_PLAY_CN_GGC_RE = re.compile(GOOGLE_PLAY_CN_GGC_PATTERN, re.IGNORECASE)

PRIVATE_CIDRS = (
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("100.64.0.0/10"),
)


def is_flag_enabled(values: dict[str, str], key: str, default: bool = False) -> bool:
    raw = str(values.get(key, "")).strip().lower()
    if not raw:
        return default
    return raw not in {"0", "false", "off", "no", "disable", "disabled", "关", "关闭"}


def _flag_to_iso(flag: str) -> str:
    return "".join(chr(ord(ch) - 0x1F1E6 + ord("A")) for ch in flag)


def classify_region_nodes(node_names: list[str]) -> list[tuple[str, list[str]]]:
    assigned: dict[str, list[str]] = {}
    unmatched: list[str] = []
    for name in node_names:
        hit_label = ""
        for label, pattern in REGION_DEFINITIONS:
            if pattern.search(name):
                hit_label = label
                break
        if not hit_label:
            fm = FLAG_EMOJI_RE.search(name)
            if fm:
                flag = fm.group(0)
                hit_label = f"{flag} {_flag_to_iso(flag)}"
        if hit_label:
            assigned.setdefault(hit_label, []).append(name)
        else:
            unmatched.append(name)

    buckets: list[tuple[str, list[str]]] = []
    known_order = [label for label, _ in REGION_DEFINITIONS]
    for label in known_order:
        if label in assigned:
            buckets.append((label, assigned.pop(label)))
    for label in sorted(assigned.keys()):
        buckets.append((label, assigned[label]))
    if unmatched:
        buckets.append((OTHER_REGION_LABEL, unmatched))
    return buckets


def preferred_group_candidates(
    preferred_order: tuple[str, ...],
    available_regions: list[str],
    fallback_targets: list[str],
) -> list[str]:
    candidates = [region for region in preferred_order if region in available_regions]
    for target in fallback_targets:
        if target not in candidates:
            candidates.append(target)
    return candidates


def normalize_device_key(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        raise ValueError("设备 IP 不能为空")
    net = ipaddress.ip_network(text, strict=False)
    if net.version != 4:
        raise ValueError("仅支持 IPv4 地址或网段")
    if net.prefixlen == 32:
        return str(net.network_address)
    return str(net)


def key_as_cidr(key: str) -> str:
    net = ipaddress.ip_network(key, strict=False)
    return str(net)


def normalize_device_policies(raw: object) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    cleaned: dict[str, str] = {}
    for k, v in raw.items():
        try:
            key = normalize_device_key(str(k))
        except ValueError:
            continue
        val = str(v or "").strip()
        if not val or val.lower() == "default":
            continue
        if val.lower() in {"direct", "proxy"}:
            cleaned[key] = val.lower()
        elif val.startswith("group:") and len(val) > 6:
            group_name = val[6:].strip()
            if group_name and len(group_name) <= 80 and "\n" not in group_name and "," not in group_name:
                cleaned[key] = f"group:{group_name}"
    return cleaned


def load_device_policies(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return {}
    if isinstance(data, dict) and isinstance(data.get("policies"), dict):
        data = data["policies"]
    return normalize_device_policies(data)


def resolve_device_target(policy: str, valid_groups: set[str], proxy_target: str, direct_target: str) -> str:
    if policy == "direct":
        return direct_target
    if policy == "proxy":
        return proxy_target
    if policy.startswith("group:"):
        group_name = policy[6:].strip()
        if group_name in valid_groups:
            return group_name
    return proxy_target


def match_domain_suffix(domain: str, patterns: list[str] | tuple[str, ...]) -> str:
    host = str(domain or "").strip().lower().rstrip(".")
    for pat in patterns:
        norm = str(pat or "").strip().lower().lstrip("*.").rstrip(".")
        if norm and (host == norm or host.endswith(f".{norm}")):
            return norm
    return ""


def is_private_ip(addr_str: str) -> bool:
    try:
        addr = ipaddress.ip_address(addr_str)
    except ValueError:
        return False
    return any(addr in net for net in PRIVATE_CIDRS)


def ip_matches_cidr(addr_str: str, cidrs: list[str]) -> str:
    try:
        addr = ipaddress.ip_address(addr_str)
    except ValueError:
        return ""
    for raw in cidrs:
        try:
            net = ipaddress.ip_network(raw, strict=False)
            if addr in net:
                return str(net)
        except ValueError:
            continue
    return ""


def evaluate_domain_route(
    target: str,
    proxy_mode: str,
    custom_rules: dict[str, list[str]],
    device_policies: dict[str, str],
    values: dict[str, str],
    source_ip: str = "",
    resolved_ips: list[str] | None = None,
    cn_matched_ips: set[str] | None = None,
    cn_domain_matched: bool = False,
    adblock_matched: bool = False,
) -> dict[str, str]:
    ips_to_check = list(resolved_ips or [])
    is_ip_target = False
    try:
        ipaddress.ip_address(target)
        is_ip_target = True
        if target not in ips_to_check:
            ips_to_check.insert(0, target)
    except ValueError:
        pass

    if proxy_mode == "direct":
        return {"rule": "全局运行模式：直连", "target": "DIRECT", "policy": "direct", "reason": "当前内核处于直连模式，所有流量直接放行"}

    for ip in ips_to_check:
        if is_private_ip(ip):
            return {"rule": f"IP-CIDR,{ip} (内网/保留段)", "target": "DIRECT", "policy": "direct", "reason": "私网/保留地址强制直连"}

    if source_ip:
        matched_dev = ""
        matched_pol = ""
        try:
            src_addr = ipaddress.ip_address(source_ip.strip())
            for key, pol in device_policies.items():
                if src_addr in ipaddress.ip_network(key, strict=False):
                    matched_dev = key
                    matched_pol = pol
                    break
        except ValueError:
            pass
        if matched_pol:
            tgt = "DIRECT" if matched_pol == "direct" else ("PROXY" if matched_pol == "proxy" else matched_pol[6:])
            return {
                "rule": f"设备策略 SRC-IP-CIDR ({matched_dev})",
                "target": tgt,
                "policy": "direct" if tgt == "DIRECT" else "proxy",
                "reason": f"源设备 {source_ip} 命中专属策略 -> {tgt}",
            }

    if not is_ip_target:
        hit = match_domain_suffix(target, custom_rules.get("proxyDomains", []))
        if hit:
            return {"rule": f"自定义代理域名 ({hit})", "target": "PROXY", "policy": "proxy", "reason": "命中用户自定义强制代理规则"}
    for ip in ips_to_check:
        hit = ip_matches_cidr(ip, custom_rules.get("proxyIps", []))
        if hit:
            return {"rule": f"自定义代理 IP ({hit})", "target": "PROXY", "policy": "proxy", "reason": "目标 IP 命中强制代理规则"}

    if not is_ip_target:
        hit = match_domain_suffix(target, custom_rules.get("directDomains", []))
        if hit:
            return {"rule": f"自定义直连域名 ({hit})", "target": "DIRECT", "policy": "direct", "reason": "命中用户自定义直连规则"}
    for ip in ips_to_check:
        hit = ip_matches_cidr(ip, custom_rules.get("directIps", []))
        if hit:
            return {"rule": f"自定义直连 IP ({hit})", "target": "DIRECT", "policy": "direct", "reason": "目标 IP 命中自定义直连规则"}

    if proxy_mode == "global":
        return {"rule": "全局运行模式：全局", "target": "PROXY", "policy": "proxy", "reason": "当前内核处于全局代理模式，除内网/自定义规则外全走代理"}

    if not is_ip_target and adblock_matched and is_flag_enabled(values, "ADBLOCK_ENABLE", False):
        return {"rule": "GEOSITE,category-ads-all", "target": "REJECT", "policy": "direct", "reason": "命中广告与追踪拦截规则集，连接将被阻断"}

    if not is_ip_target and is_flag_enabled(values, "SCENE_ROUTING_ENABLE", True):
        hit = match_domain_suffix(target, AI_DOMAINS)
        if hit:
            return {"rule": f"AI 场景规则 ({hit})", "target": AI_GROUP_NAME, "policy": "proxy", "reason": "命中 AI 服务专属分组，优先走美/新/日节点避免风控"}
        hit = match_domain_suffix(target, STREAM_DOMAINS)
        if hit:
            return {"rule": f"流媒体场景规则 ({hit})", "target": STREAM_GROUP_NAME, "policy": "proxy", "reason": "命中海外流媒体分组"}

    if not is_ip_target:
        hit = match_domain_suffix(target, GOOGLE_PLAY_PROXY_DOMAINS)
        if hit:
            return {
                "rule": f"Google Play 调度域名 ({hit})",
                "target": "PROXY",
                "policy": "proxy",
                "reason": "避免 Google Play 调度到存在失联节点的国内运营商 GGC，改走代理分配海外稳定节点",
            }

    if not is_ip_target and GOOGLE_PLAY_CN_GGC_RE.match(target.strip().rstrip(".")):
        return {
            "rule": "Google Play 国内 GGC 缓存节点",
            "target": "DIRECT",
            "policy": "direct",
            "reason": "命中 Google Play 中国大陆运营商 GGC 下载节点（北京/上海/广州），直连下载避免海外代理回连超时",
        }

    if not is_ip_target and (
        cn_domain_matched
        or match_domain_suffix(target, ("cn", "qq.com", "weixin.qq.com", "servicewechat.com", "wechat.com", "weixinbridge.com", "alipay.com", "taobao.com", "jd.com", "bilibili.com", "douyin.com"))
    ):
        return {"rule": "GEOSITE,CN (国内域名库)", "target": "DIRECT", "policy": "direct", "reason": "属于国内直连规则集范围"}

    if cn_matched_ips:
        return {"rule": f"GEOIP,CN ({', '.join(sorted(cn_matched_ips))})", "target": "DIRECT", "policy": "direct", "reason": "解析出的 IP 属于国内段，直连放行"}

    return {"rule": "MATCH (兜底规则)", "target": "PROXY", "policy": "proxy", "reason": "未命中直连规则，由兜底策略走代理出口"}
