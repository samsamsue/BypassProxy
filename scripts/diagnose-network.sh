#!/bin/sh
set -u

CONF="${ROUTER_CONF:-/etc/bypassproxy/router.conf}"
CONFIG_JSON="${CONFIG_JSON:-}"
RULE_DIR="${RULE_DIR:-/etc/bypassproxy/rules}"

if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  . "$CONF"
fi

LAN_IF="${LAN_IF:-enp3s0}"
LAN_NET="${LAN_NET:-192.168.3.0/24}"
LAN_IP="${LAN_IP:-192.168.3.88}"
TUN_ENABLE="${TUN_ENABLE:-1}"
TUN_NAME="${TUN_NAME:-sbtun0}"
TUN_DNS="${TUN_DNS:-28.0.0.2}"
TUN_DNS_PORT="${TUN_DNS_PORT:-1053}"
PROXY_PORT="${PROXY_PORT:-7890}"
PANEL_PORT="${PANEL_PORT:-9091}"
DNS1="${DNS1:-223.5.5.5}"
DNS2="${DNS2:-119.29.29.29}"
KERNEL="${KERNEL:-sing-box}"
KERNEL_SERVICE="mihomo"
[ "$KERNEL" = "mihomo" ] || KERNEL_SERVICE="sing-box"
if [ -z "$CONFIG_JSON" ]; then
  if [ "$KERNEL_SERVICE" = "mihomo" ]; then
    CONFIG_JSON="/etc/mihomo/config.yaml"
  else
    CONFIG_JSON="/etc/sing-box/config.json"
  fi
fi

PASS=0
WARN=0
FAIL=0

ok() {
  PASS=$((PASS + 1))
  printf "OK   %s\n" "$1"
}

warn() {
  WARN=$((WARN + 1))
  printf "WARN %s\n" "$1"
}

bad() {
  FAIL=$((FAIL + 1))
  printf "FAIL %s\n" "$1"
}

info() {
  printf "INFO %s\n" "$1"
}

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

check_cmd() {
  if has_cmd "$1"; then
    ok "命令可用：$1"
  else
    bad "缺少命令：$1"
  fi
}

iptables_has() {
  iptables "$@" >/dev/null 2>&1
}

is_enabled() {
  case "$(printf "%s" "$1" | tr 'A-Z' 'a-z')" in
    0|false|off|no|disable|disabled|关|关闭) return 1 ;;
    *) return 0 ;;
  esac
}

show_title() {
  printf "\n== %s ==\n" "$1"
}

show_title "基础信息"
echo "配置文件：$CONF"
echo "$KERNEL_SERVICE 配置：$CONFIG_JSON"
echo "LAN 网卡：$LAN_IF"
echo "LAN IP：$LAN_IP"
echo "LAN 网段：$LAN_NET"
echo "TUN：$(if is_enabled "$TUN_ENABLE"; then printf "开启（%s）" "$TUN_NAME"; else printf "关闭"; fi)"
echo "TUN DNS：$TUN_DNS"
echo "代理端口：$PROXY_PORT"
echo "面板端口：$PANEL_PORT"
echo "DNS：$DNS1 / $DNS2"

show_title "必要命令"
for cmd in ip iptables sysctl ss "$KERNEL_SERVICE"; do
  check_cmd "$cmd"
done

show_title "网卡和地址"
if ip link show "$LAN_IF" >/dev/null 2>&1; then
  ok "LAN 网卡存在：$LAN_IF"
else
  bad "LAN 网卡不存在：$LAN_IF"
fi

if ip -4 addr show dev "$LAN_IF" 2>/dev/null | grep -q "$LAN_IP"; then
  ok "LAN IP 在 $LAN_IF 上：$LAN_IP"
else
  warn "没有在 $LAN_IF 上看到 LAN IP：$LAN_IP"
fi

if ! is_enabled "$TUN_ENABLE"; then
  info "TUN 已关闭，跳过 TUN 网卡检查"
elif ip link show "$TUN_NAME" >/dev/null 2>&1; then
  ok "TUN 网卡存在：$TUN_NAME"
else
  bad "TUN 网卡不存在：$TUN_NAME；$KERNEL_SERVICE TUN 可能没起来"
fi

show_title "系统转发"
if [ "$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null)" = "1" ]; then
  ok "IPv4 转发已开启"
else
  bad "IPv4 转发未开启，手机设网关后无法转发"
fi

if [ "$(cat "/proc/sys/net/ipv4/conf/${LAN_IF}/send_redirects" 2>/dev/null)" = "0" ]; then
  ok "$LAN_IF send_redirects 已关闭"
else
  warn "$LAN_IF send_redirects 未关闭"
fi

if [ "$(cat "/proc/sys/net/ipv4/conf/${LAN_IF}/rp_filter" 2>/dev/null)" = "0" ]; then
  ok "$LAN_IF rp_filter 已关闭"
else
  warn "$LAN_IF rp_filter 未关闭"
fi

show_title "iptables 转发规则"
if [ -f /run/bypassproxy-failopen ]; then
  warn "当前处于应急直连模式（Fail-Open），代理 TUN 转发已旁路，DNS 直连 ${DNS1}:53"
fi

if iptables_has -C FORWARD -i "$LAN_IF" -o "$LAN_IF" -s "$LAN_NET" -j ACCEPT; then
  ok "LAN 同网卡转发已放行"
else
  warn "缺少 LAN 同网卡 FORWARD 放行规则"
fi

if [ -f /run/bypassproxy-failopen ]; then
  info "Fail-Open 模式下跳过 TUN 转发检查"
elif ! is_enabled "$TUN_ENABLE"; then
  info "TUN 已关闭，跳过 LAN -> TUN 放行检查"
elif iptables_has -C FORWARD -i "$LAN_IF" -o "$TUN_NAME" -s "$LAN_NET" -j ACCEPT; then
  ok "LAN -> TUN 已放行"
else
  bad "缺少 LAN -> TUN 放行规则，这是手机设网关不能上网的常见原因"
fi

if [ -f /run/bypassproxy-failopen ]; then
  :
elif ! is_enabled "$TUN_ENABLE"; then
  info "TUN 已关闭，跳过 TUN -> LAN 回包检查"
elif iptables_has -C FORWARD -i "$TUN_NAME" -o "$LAN_IF" -d "$LAN_NET" -j ACCEPT; then
  ok "TUN -> LAN 已放行"
else
  bad "缺少 TUN -> LAN 回包放行规则"
fi

if iptables_has -t nat -C POSTROUTING -s "$LAN_NET" -o "$LAN_IF" -j MASQUERADE; then
  ok "LAN 出口 NAT 已存在"
else
  warn "缺少 LAN 出口 NAT；同网卡旁路由可能需要它"
fi

if [ "$KERNEL_SERVICE" = "mihomo" ]; then
  if [ -f "$CONFIG_JSON" ] && grep -q 'DST-PORT,443.*REJECT' "$CONFIG_JSON"; then
    ok "配置已开启代理 QUIC（UDP 443）回落策略"
  else
    warn "未检测到 QUIC（UDP 443）回落规则；部分浏览器/App 可能因 UDP 443 卡顿"
  fi
elif [ -f "$CONFIG_JSON" ] && python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if any(r.get("network")=="udp" and r.get("port")==443 and r.get("action")=="reject" for r in d.get("route",{}).get("rules",[])) else 1)' "$CONFIG_JSON" 2>/dev/null; then
  ok "配置已开启代理 QUIC（UDP 443）回落策略"
else
  warn "未检测到 QUIC（UDP 443）回落规则；部分浏览器/App 可能因 UDP 443 卡顿"
fi

has_dns_hijack_rule() {
  proto="$1"
  if [ "$KERNEL_SERVICE" = "mihomo" ]; then
    iptables_has -t nat -C PREROUTING -i "$LAN_IF" -s "$LAN_NET" -d "$LAN_IP" -p "$proto" --dport 53 -j REDIRECT --to-ports "$TUN_DNS_PORT"
  else
    iptables_has -t nat -C PREROUTING -i "$LAN_IF" -s "$LAN_NET" -d "$LAN_IP" -p "$proto" --dport 53 -j DNAT --to-destination "$TUN_DNS"
  fi
}

if [ -f /run/bypassproxy-failopen ]; then
  info "Fail-Open 模式下 DNS 直连 ${DNS1}:53"
elif ! is_enabled "$TUN_ENABLE"; then
  info "TUN 已关闭，跳过网关 DNS 劫持检查"
elif has_dns_hijack_rule udp; then
  ok "网关 DNS UDP 劫持已存在"
else
  warn "缺少网关 DNS UDP 劫持；手机 DNS 填 $LAN_IP 时可能无法解析"
fi

if [ -f /run/bypassproxy-failopen ]; then
  :
elif ! is_enabled "$TUN_ENABLE"; then
  info "TUN 已关闭，跳过网关 DNS TCP 劫持检查"
elif has_dns_hijack_rule tcp; then
  ok "网关 DNS TCP 劫持已存在"
else
  warn "缺少网关 DNS TCP 劫持；部分大响应 DNS 查询可能失败"
fi

show_title "$KERNEL_SERVICE 服务和监听"
if systemctl is-active --quiet "$KERNEL_SERVICE" 2>/dev/null; then
  ok "$KERNEL_SERVICE 服务正在运行"
else
  bad "$KERNEL_SERVICE 服务没有运行"
fi

if ss -lnt 2>/dev/null | grep -q ":${PROXY_PORT} "; then
  ok "代理端口正在监听：$PROXY_PORT"
else
  bad "代理端口没有监听：$PROXY_PORT"
fi

if ss -lnt 2>/dev/null | grep -q ":${PANEL_PORT} "; then
  ok "面板端口正在监听：$PANEL_PORT"
else
  warn "面板端口没有监听：$PANEL_PORT"
fi

if [ -f "$CONFIG_JSON" ]; then
  if [ "$KERNEL_SERVICE" = "mihomo" ]; then
    config_check="mihomo -t -f $CONFIG_JSON"
    if mihomo -t -f "$CONFIG_JSON" >/dev/null 2>&1; then
      ok "mihomo 配置检查通过"
    else
      bad "mihomo 配置检查失败"
    fi
  elif sing-box check -C /etc/sing-box >/dev/null 2>&1; then
    ok "sing-box 配置检查通过"
  else
    bad "sing-box 配置检查失败"
  fi
else
  bad "缺少 $KERNEL_SERVICE 配置：$CONFIG_JSON"
fi

show_title "分流规则"
if [ -s "$RULE_DIR/geosite-cn.srs" ]; then
  ok "geosite-cn 规则存在"
else
  warn "缺少 geosite-cn 规则，请在 bp 菜单更新国内分流规则"
fi

if [ -s "$RULE_DIR/geoip-cn.srs" ]; then
  ok "geoip-cn 规则存在"
else
  warn "缺少 geoip-cn 规则，请在 bp 菜单更新国内分流规则"
fi

if [ "$KERNEL_SERVICE" = "mihomo" ]; then
  if [ -f "$CONFIG_JSON" ] && grep -q '"GEOSITE,CN,DIRECT"' "$CONFIG_JSON"; then
    ok "配置里启用了 geosite-cn 直连"
  else
    warn "配置里没有看到 geosite-cn 直连"
  fi
  if [ -f "$CONFIG_JSON" ] && grep -q '"GEOIP,CN,DIRECT' "$CONFIG_JSON"; then
    ok "配置里启用了 geoip-cn 直连"
  else
    warn "配置里没有看到 geoip-cn 直连"
  fi
else
  if [ -f "$CONFIG_JSON" ] && grep -q '"rule_set": "geosite-cn"' "$CONFIG_JSON"; then
    ok "配置里启用了 geosite-cn 直连"
  else
    warn "配置里没有看到 geosite-cn 直连"
  fi
  if [ -f "$CONFIG_JSON" ] && grep -q '"rule_set": "geoip-cn"' "$CONFIG_JSON"; then
    ok "配置里启用了 geoip-cn 直连"
  else
    warn "配置里没有看到 geoip-cn 直连"
  fi
fi

show_title "DNS 和联网测试"
if has_cmd getent && getent hosts baidu.com >/dev/null 2>&1; then
  ok "国内域名解析正常：baidu.com"
else
  warn "国内域名解析失败：baidu.com"
fi

if has_cmd getent && getent hosts google.com >/dev/null 2>&1; then
  ok "国外域名解析有响应：google.com"
else
  warn "国外域名解析失败：google.com"
fi

if has_cmd curl; then
  if [ -n "${PANEL_SECRET:-}" ]; then
    if curl -fsS --connect-timeout 5 --max-time 10 -H "Authorization: Bearer ${PANEL_SECRET}" "http://127.0.0.1:${PANEL_PORT}/configs" >/dev/null 2>&1; then
      ok "面板 API 可访问"
    else
      warn "面板 API 不可访问或密钥不正确"
    fi
  elif curl -fsS --connect-timeout 5 --max-time 10 "http://127.0.0.1:${PANEL_PORT}/configs" >/dev/null 2>&1; then
    ok "面板 API 可访问"
  else
    warn "面板 API 不可访问或需要密钥"
  fi

  if curl -fsS --connect-timeout 8 --max-time 15 --proxy "http://127.0.0.1:${PROXY_PORT}" https://api.ipify.org >/dev/null 2>&1; then
    ok "本机显式代理可访问国外"
  else
    warn "本机显式代理访问国外失败；可能是节点或订阅问题"
  fi

  if curl -fsS --connect-timeout 5 --max-time 10 -I https://www.baidu.com >/dev/null 2>&1; then
    ok "本机直连国内网站正常"
  else
    warn "本机直连国内网站失败"
  fi
else
  warn "缺少 curl，跳过联网测试"
fi

show_title "Docker 容器检查"
if has_cmd docker && docker info >/dev/null 2>&1; then
  running_container="$(docker ps --format '{{.Names}}' 2>/dev/null | head -n 1 || true)"
  if [ -n "$running_container" ]; then
    if docker exec "$running_container" sh -lc 'getent hosts baidu.com >/dev/null 2>&1 || nslookup baidu.com >/dev/null 2>&1' >/dev/null 2>&1; then
      ok "Docker 容器 DNS 正常：$running_container"
    else
      warn "Docker 容器 DNS 可能异常：$running_container"
    fi
  else
    info "没有运行中的 Docker 容器，跳过容器 DNS 检查"
  fi

  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx openlist; then
    if docker exec openlist sh -lc 'getent hosts api.cloud.189.cn >/dev/null 2>&1 || nslookup api.cloud.189.cn >/dev/null 2>&1' >/dev/null 2>&1; then
      ok "检测到 OpenList，天翼云解析正常"
    else
      warn "检测到 OpenList，但天翼云解析失败"
    fi
  else
    info "未检测到 OpenList，跳过 OpenList 专项检查"
  fi
else
  info "Docker 未安装或未运行，跳过容器检查"
fi

show_title "最近 $KERNEL_SERVICE 关键日志"
journalctl -u "$KERNEL_SERVICE" -n 12 --no-pager 2>/dev/null | sed 's/^/  /' || true

show_title "结论"
echo "OK: $PASS  WARN: $WARN  FAIL: $FAIL"
if [ "$FAIL" -gt 0 ]; then
  echo "结论：存在会影响旁路由上网的关键问题。优先运行菜单里的“应用旁路由转发/NAT”，再重启 $KERNEL_SERVICE。"
  exit 1
fi
if [ "$WARN" -gt 0 ]; then
  echo "结论：基础链路可用，但有一些体验或稳定性风险。"
  exit 0
fi
echo "结论：旁路由关键链路看起来正常。"
