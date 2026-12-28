#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
CONF="${ROUTER_CONF:-$ROOT/router.conf}"
BUILD="$ROOT/build"
APP_DIR="${APP_DIR:-/opt/bypassproxy}"

if [ "$(id -u)" != "0" ]; then
  echo "请用 root 运行。" >&2
  exit 1
fi

tty_read() {
  if [ -r /dev/tty ]; then
    IFS= read -r "$@" </dev/tty
  else
    IFS= read -r "$@"
  fi
}

prompt_value() {
  label="$1"
  default="$2"
  if [ -n "$default" ]; then
    printf "%s [%s]: " "$label" "$default" >/dev/tty 2>/dev/null || printf "%s [%s]: " "$label" "$default" >&2
  else
    printf "%s: " "$label" >/dev/tty 2>/dev/null || printf "%s: " "$label" >&2
  fi
  tty_read value || value=""
  if [ -n "$value" ]; then
    printf "%s" "$value"
  else
    printf "%s" "$default"
  fi
}

prompt_yes_no() {
  label="$1"
  default="${2:-n}"
  if [ "$default" = "y" ]; then
    suffix="[Y/n]"
  else
    suffix="[y/N]"
  fi
  printf "%s %s: " "$label" "$suffix" >/dev/tty 2>/dev/null || printf "%s %s: " "$label" "$suffix" >&2
  tty_read answer || answer=""
  if [ -z "$answer" ]; then
    answer="$default"
  fi
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

quote_value() {
  printf "%s" "$1" | sed "s/'/'\\\\''/g"
}

default_lan_if() {
  ip route show default 2>/dev/null | awk '{ print $5; exit }'
}

default_lan_ip() {
  iface="$1"
  if [ -n "$iface" ]; then
    ip -4 -o addr show dev "$iface" 2>/dev/null | awk '{ sub(/\/.*/, "", $4); print $4; exit }'
  fi
}

default_lan_cidr() {
  iface="$1"
  if [ -n "$iface" ]; then
    ip -4 -o addr show dev "$iface" 2>/dev/null | awk '{ print $4; exit }'
  fi
}

cidr_network() {
  cidr="$1"
  python3 - "$cidr" <<'PY' 2>/dev/null || true
import ipaddress
import sys

try:
    print(ipaddress.ip_interface(sys.argv[1]).network)
except Exception:
    pass
PY
}

fallback_lan_net() {
  ipaddr="$1"
  printf "%s\n" "$ipaddr" | awk -F. '
    NF == 4 { print $1 "." $2 "." $3 ".0/24"; ok = 1 }
    END { if (!ok) print "192.168.3.0/24" }
  '
}

default_singbox_deb_url() {
  arch="$(dpkg --print-architecture 2>/dev/null || uname -m 2>/dev/null || echo amd64)"
  case "$arch" in
    x86_64|amd64) deb_arch="amd64" ;;
    aarch64|arm64) deb_arch="arm64" ;;
    armv7l|armv7|armhf) deb_arch="armv7" ;;
    *) deb_arch="amd64" ;;
  esac
  printf "https://github.com/SagerNet/sing-box/releases/download/v1.13.14/sing-box_1.13.14_linux_%s.deb" "$deb_arch"
}

write_conf() {
  tmp="${CONF}.tmp"
  mkdir -p "$(dirname "$CONF")"
  cat > "$tmp" <<EOF
LAN_IF='$(quote_value "$LAN_IF")'
LAN_NET='$(quote_value "$LAN_NET")'
LAN_IP='$(quote_value "$LAN_IP")'
PROXY_PORT='$(quote_value "$PROXY_PORT")'
SPEED_TEST_PORT='$(quote_value "$SPEED_TEST_PORT")'
PANEL_PORT='$(quote_value "$PANEL_PORT")'
PANEL_SECRET='$(quote_value "$PANEL_SECRET")'
ADMIN_PORT='$(quote_value "$ADMIN_PORT")'
TUN_ENABLE='$(quote_value "$TUN_ENABLE")'
TUN_NAME='$(quote_value "$TUN_NAME")'
TUN_ADDRESS='$(quote_value "$TUN_ADDRESS")'
DNS1='$(quote_value "$DNS1")'
DNS2='$(quote_value "$DNS2")'
SUBSCRIBE_URL='$(quote_value "$SUBSCRIBE_URL")'
SUBSCRIBE_URLS='$(quote_value "$SUBSCRIBE_URLS")'
SUBSCRIBE_USER_AGENT='$(quote_value "$SUBSCRIBE_USER_AGENT")'
SINGBOX_DEB_URL='$(quote_value "$SINGBOX_DEB_URL")'
DOWNLOAD_PROXY='$(quote_value "$DOWNLOAD_PROXY")'
GITHUB_DOWNLOAD_PREFIX='$(quote_value "$GITHUB_DOWNLOAD_PREFIX")'
WEBUI_RELEASE_API='$(quote_value "$WEBUI_RELEASE_API")'
WEBUI_DOWNLOAD_URL='$(quote_value "$WEBUI_DOWNLOAD_URL")'
SYNC_PROVIDER='$(quote_value "$SYNC_PROVIDER")'
WEBDAV_URL='$(quote_value "$WEBDAV_URL")'
WEBDAV_USERNAME='$(quote_value "$WEBDAV_USERNAME")'
WEBDAV_PASSWORD='$(quote_value "$WEBDAV_PASSWORD")'
WEBDAV_PATH='$(quote_value "$WEBDAV_PATH")'
S3_ENDPOINT='$(quote_value "$S3_ENDPOINT")'
S3_BUCKET='$(quote_value "$S3_BUCKET")'
S3_REGION='$(quote_value "$S3_REGION")'
S3_ACCESS_KEY='$(quote_value "$S3_ACCESS_KEY")'
S3_SECRET_KEY='$(quote_value "$S3_SECRET_KEY")'
S3_PREFIX='$(quote_value "$S3_PREFIX")'
EOF
  mv "$tmp" "$CONF"
}

create_conf_interactively() {
  if [ ! -r /dev/tty ] && [ "${ASSUME_DEFAULTS:-0}" != "1" ]; then
    echo "缺少 router.conf，且当前不是交互终端。" >&2
    echo "请直接运行本脚本，或先从 router.conf.example 创建 router.conf。" >&2
    exit 1
  fi

  echo "没有找到 router.conf，现在开始创建。" >&2
  echo "直接回车表示保留方括号里的默认值。" >&2
  echo >&2

  detected_if="$(default_lan_if || true)"
  detected_cidr="$(default_lan_cidr "$detected_if" || true)"
  detected_ip="$(default_lan_ip "$detected_if" || true)"
  detected_net="$(cidr_network "$detected_cidr")"
  if [ -z "$detected_net" ]; then
    detected_net="$(fallback_lan_net "${detected_ip:-192.168.3.88}")"
  fi
  LAN_IF="${detected_if:-enp3s0}"
  LAN_IP="${detected_ip:-192.168.3.88}"
  LAN_NET="${detected_net:-192.168.3.0/24}"

  echo "已自动检测网络：" >&2
  echo "  LAN 网卡：$LAN_IF" >&2
  echo "  旁路由 LAN IP：$LAN_IP" >&2
  echo "  LAN 网段：$LAN_NET" >&2
  echo >&2
  if prompt_yes_no "是否修改这些网络设置？" "n"; then
    LAN_IF="$(prompt_value "LAN 网卡" "$LAN_IF")"
    LAN_IP="$(prompt_value "旁路由 LAN IP" "$LAN_IP")"
    LAN_NET="$(prompt_value "LAN 网段" "$LAN_NET")"
  fi

  DNS1="223.5.5.5"
  DNS2="119.29.29.29"
  echo "DNS: $DNS1, $DNS2" >&2
  echo >&2

  PROXY_PORT="$(prompt_value "代理端口" "7890")"
  SPEED_TEST_PORT="7891"
  PANEL_PORT="$(prompt_value "面板端口" "9091")"
  PANEL_SECRET="$(prompt_value "面板密钥" "abc123")"
  ADMIN_PORT="8088"

  SUBSCRIBE_URL=""
  while [ -z "$SUBSCRIBE_URL" ] && [ ! -f "$ROOT/secrets/outbounds.json" ]; do
    SUBSCRIBE_URL="$(prompt_value "订阅/节点地址" "")"
    if [ -z "$SUBSCRIBE_URL" ]; then
      echo "需要填写订阅/节点地址；除非已经存在 secrets/outbounds.json。" >&2
    fi
  done

  SUBSCRIBE_URLS=""
  SUBSCRIBE_USER_AGENT="clash.meta"
  DOWNLOAD_PROXY="${DOWNLOAD_PROXY:-}"
  GITHUB_DOWNLOAD_PREFIX="${GITHUB_DOWNLOAD_PREFIX:-}"
  TUN_ENABLE="1"
  TUN_NAME="sbtun0"
  TUN_ADDRESS="28.0.0.1/30"
  KERNEL="${KERNEL:-sing-box}"
  SINGBOX_DEB_URL="$(default_singbox_deb_url)"
  WEBUI_RELEASE_API="https://api.github.com/repos/MetaCubeX/metacubexd/releases/latest"
  WEBUI_DOWNLOAD_URL="https://github.com/MetaCubeX/metacubexd/releases/latest/download/compressed-dist.tgz"
  SYNC_PROVIDER="webdav"
  WEBDAV_URL=""
  WEBDAV_USERNAME=""
  WEBDAV_PASSWORD=""
  WEBDAV_PATH="BypassProxy"
  S3_ENDPOINT=""
  S3_BUCKET=""
  S3_REGION="auto"
  S3_ACCESS_KEY=""
  S3_SECRET_KEY=""
  S3_PREFIX="BypassProxy"

  write_conf
  chmod 0600 "$CONF" 2>/dev/null || true
  echo >&2
  echo "已创建配置：$CONF" >&2
}

if [ ! -f "$CONF" ]; then
  create_conf_interactively
fi

# shellcheck disable=SC1090
. "$CONF"

LAN_IF="${LAN_IF:-enp3s0}"
LAN_NET="${LAN_NET:-192.168.3.0/24}"
TUN_ENABLE="${TUN_ENABLE:-1}"
SPEED_TEST_PORT="${SPEED_TEST_PORT:-7891}"
DNS1="${DNS1:-223.5.5.5}"
DNS2="${DNS2:-119.29.29.29}"
SUBSCRIBE_URL="${SUBSCRIBE_URL:-}"
SUBSCRIBE_URLS="${SUBSCRIBE_URLS:-}"
SUBSCRIBE_USER_AGENT="${SUBSCRIBE_USER_AGENT:-clash.meta}"
SINGBOX_DEB_URL="${SINGBOX_DEB_URL:-$(default_singbox_deb_url)}"
KERNEL="${KERNEL:-sing-box}"
MIHOMO_VERSION="${MIHOMO_VERSION:-1.19.20}"
DOWNLOAD_PROXY="${DOWNLOAD_PROXY:-}"
GITHUB_DOWNLOAD_PREFIX="${GITHUB_DOWNLOAD_PREFIX:-}"
GITHUB_DOWNLOAD_PREFIXES="${GITHUB_DOWNLOAD_PREFIXES:-https://gh-proxy.com/ https://ghproxy.net/ https://gh.llkk.cc/}"
WEBUI_RELEASE_API="${WEBUI_RELEASE_API:-https://api.github.com/repos/MetaCubeX/metacubexd/releases/latest}"
WEBUI_DOWNLOAD_URL="${WEBUI_DOWNLOAD_URL:-https://github.com/MetaCubeX/metacubexd/releases/latest/download/compressed-dist.tgz}"
SYNC_PROVIDER="${SYNC_PROVIDER:-webdav}"
WEBDAV_URL="${WEBDAV_URL:-}"
WEBDAV_USERNAME="${WEBDAV_USERNAME:-}"
WEBDAV_PASSWORD="${WEBDAV_PASSWORD:-}"
WEBDAV_PATH="${WEBDAV_PATH:-BypassProxy}"
S3_ENDPOINT="${S3_ENDPOINT:-}"
S3_BUCKET="${S3_BUCKET:-}"
S3_REGION="${S3_REGION:-auto}"
S3_ACCESS_KEY="${S3_ACCESS_KEY:-}"
S3_SECRET_KEY="${S3_SECRET_KEY:-}"
S3_PREFIX="${S3_PREFIX:-BypassProxy}"
ADMIN_PORT="${ADMIN_PORT:-8088}"
ADMIN_WAS_ACTIVE=0
if systemctl is-active --quiet bypassproxy-admin.service 2>/dev/null; then
  ADMIN_WAS_ACTIVE=1
fi
ADMIN_WAS_ENABLED=0
if systemctl is-enabled --quiet bypassproxy-admin.service 2>/dev/null; then
  ADMIN_WAS_ENABLED=1
fi

download_urls() {
  url="$1"
  case "$url" in
    https://github.com/*|https://raw.githubusercontent.com/*)
      if [ -n "$GITHUB_DOWNLOAD_PREFIX" ]; then
        printf "%s%s" "$GITHUB_DOWNLOAD_PREFIX" "$url"
        return
      fi
      printf "%s" "$url"
      for prefix in $GITHUB_DOWNLOAD_PREFIXES; do
        printf " %s%s" "$prefix" "$url"
      done
      return
      ;;
  esac
  printf "%s" "$url"
}

download() {
  url="$1"
  out="$2"
  echo "正在下载：$url" >&2
  for real_url in $(download_urls "$url"); do
    if download_once "$real_url" "$out"; then
      return 0
    fi
    echo "下载失败，尝试下一个地址：$real_url" >&2
  done
  echo "下载失败：$url" >&2
  return 1
}

download_once() {
  real_url="$1"
  out="$2"
  partial="${out}.part"
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$DOWNLOAD_PROXY" ]; then
      curl -fL --retry 3 --retry-all-errors --retry-delay 2 --connect-timeout 15 --speed-limit 10240 --speed-time 30 -C - -x "$DOWNLOAD_PROXY" -o "$partial" "$real_url"
    else
      curl -fL --retry 3 --retry-all-errors --retry-delay 2 --connect-timeout 15 --speed-limit 10240 --speed-time 30 -C - -o "$partial" "$real_url"
    fi
  else
    wget -c -O "$partial" "$real_url"
  fi
  mv "$partial" "$out"
}

install_singbox() {
  if command -v sing-box >/dev/null 2>&1; then
    return
  fi
  tmp="/tmp/sing-box.deb"
  download "$SINGBOX_DEB_URL" "$tmp"
  dpkg -i "$tmp"
}

ensure_python_yaml() {
  if python3 -c 'import yaml' >/dev/null 2>&1; then
    return
  fi
  apt-get update
  apt-get install -y python3-yaml
}

cleanup_legacy_names() {
  systemctl disable --now home-lan-bypass-forward.timer 2>/dev/null || true
  systemctl disable --now home-lan-bypass-forward.service 2>/dev/null || true
  rm -f \
    /usr/local/bin/sb \
    /usr/local/bin/sc \
    /etc/systemd/system/home-lan-bypass-forward.service \
    /etc/systemd/system/home-lan-bypass-forward.timer \
    /etc/sysctl.d/99-home-lan-bypass-forward.conf \
    /usr/local/sbin/home-lan-bypass-forward.sh \
    /usr/local/sbin/home-router-update-subscription.sh \
    /usr/local/sbin/home-router-update-webui.sh \
    /usr/local/sbin/home-router-update-rulesets.sh \
    /usr/local/sbin/home-router-update-core.sh \
    /usr/local/sbin/home-router-diagnose-network.sh \
    /usr/local/sbin/home-router-uninstall.sh
  rm -rf \
    /etc/home-router-singbox \
    /opt/home-router-singbox \
    /opt/home-router-singbox-installer
}

install_singbox
cleanup_legacy_names
mkdir -p "$BUILD" /etc/bypassproxy /etc/bypassproxy/rules /etc/bypassproxy/subscriptions.d /etc/bypassproxy/subscription-cache.d /etc/sing-box /usr/local/sbin /usr/local/bin /usr/local/share "$APP_DIR"
mkdir -p /etc/mihomo

src_conf="$(readlink -f "$CONF" 2>/dev/null || printf "%s" "$CONF")"
dst_conf="$(readlink -f /etc/bypassproxy/router.conf 2>/dev/null || printf "%s" /etc/bypassproxy/router.conf)"
if [ "$src_conf" != "$dst_conf" ]; then
  cp "$CONF" /etc/bypassproxy/router.conf
fi
rm -rf "$APP_DIR/scripts" "$APP_DIR/templates"
cp -a "$ROOT/scripts" "$ROOT/templates" "$APP_DIR/"
chmod 0755 "$APP_DIR"/scripts/*.sh "$APP_DIR"/scripts/*.py
if [ -f "$ROOT/.bypassproxy-version" ]; then
  cp "$ROOT/.bypassproxy-version" "$APP_DIR/.bypassproxy-version"
fi

ensure_python_yaml
has_managed_subscriptions=0
if find /etc/bypassproxy/subscriptions.d -maxdepth 1 -type f -name '*.conf' 2>/dev/null | grep -q .; then
  has_managed_subscriptions=1
fi
if [ -n "$SUBSCRIBE_URL" ] || [ -n "$SUBSCRIBE_URLS" ] || [ "$has_managed_subscriptions" = "1" ]; then
  ROUTER_CONF=/etc/bypassproxy/router.conf \
  OUTBOUNDS_JSON=/etc/bypassproxy/outbounds.json \
  SUBSCRIPTION_CACHE=/etc/bypassproxy/subscription.yaml \
  SUBSCRIPTION_DIR=/etc/bypassproxy/subscriptions.d \
  SUBSCRIPTION_CACHE_DIR=/etc/bypassproxy/subscription-cache.d \
    "$APP_DIR/scripts/update-subscription.sh"
elif [ -f "$ROOT/secrets/outbounds.json" ]; then
  cp "$ROOT/secrets/outbounds.json" /etc/bypassproxy/outbounds.json
else
  echo "缺少代理节点。请在 Web 管理页或 sudo bp 添加订阅/节点，或在 router.conf 设置 SUBSCRIBE_URL/SUBSCRIBE_URLS。" >&2
  exit 1
fi

ROUTER_CONF=/etc/bypassproxy/router.conf \
RULE_DIR=/etc/bypassproxy/rules \
  "$APP_DIR/scripts/update-rulesets.sh"

ROUTER_CONF=/etc/bypassproxy/router.conf \
OUTBOUNDS_JSON=/etc/bypassproxy/outbounds.json \
OUTPUT="$BUILD/config.json" \
  python3 "$ROOT/scripts/render-config.py"
cp "$BUILD/config.json" /etc/sing-box/config.json

if [ -d "$ROOT/webui" ]; then
  rm -rf "$APP_DIR/webui"
  cp -a "$ROOT/webui" "$APP_DIR/webui"
else
  mkdir -p "$APP_DIR/webui"
  if [ ! -f "$APP_DIR/webui/index.html" ]; then
    ROUTER_CONF=/etc/bypassproxy/router.conf WEBUI_DIR="$APP_DIR/webui" "$APP_DIR/scripts/update-webui.sh" || \
      echo "警告：MetaCubeXD 面板下载失败，可稍后运行 bypassproxy-update-webui.sh。" >&2
  fi
fi

if [ -d "$ROOT/admin-ui" ]; then
  rm -rf "$APP_DIR/admin-ui"
  cp -a "$ROOT/admin-ui" "$APP_DIR/admin-ui"
fi

install_link() {
  source_path="$1"
  target_path="$2"
  rm -rf "$target_path"
  ln -s "$source_path" "$target_path"
}

install_link "$APP_DIR/scripts/bypassproxy-forward.sh" /usr/local/sbin/bypassproxy-forward.sh
install_link "$APP_DIR/scripts/bypassproxy-kernel.sh" /usr/local/sbin/bypassproxy-kernel.sh
install_link "$APP_DIR/scripts/update-subscription.sh" /usr/local/sbin/bypassproxy-update-subscription.sh
install_link "$APP_DIR/scripts/update-webui.sh" /usr/local/sbin/bypassproxy-update-webui.sh
install_link "$APP_DIR/scripts/update-rulesets.sh" /usr/local/sbin/bypassproxy-update-rulesets.sh
install_link "$APP_DIR/scripts/update-core.sh" /usr/local/sbin/bypassproxy-update-core.sh
install_link "$APP_DIR/scripts/backup-sync.sh" /usr/local/sbin/bypassproxy-backup-sync.sh
install_link "$APP_DIR/scripts/repair.sh" /usr/local/sbin/bypassproxy-repair.sh
install_link "$APP_DIR/scripts/diagnose-network.sh" /usr/local/sbin/bypassproxy-diagnose-network.sh
install_link "$APP_DIR/scripts/speed-test.sh" /usr/local/sbin/bypassproxy-speed-test.sh
install_link "$APP_DIR/scripts/client-test.sh" /usr/local/sbin/bypassproxy-client-test.sh
install_link "$APP_DIR/scripts/maintenance.sh" /usr/local/sbin/bypassproxy-maintenance.sh
install_link "$APP_DIR/scripts/uninstall.sh" /usr/local/sbin/bypassproxy-uninstall.sh
install_link "$APP_DIR/scripts/bp-menu.sh" /usr/local/bin/bp

install_link "$APP_DIR/webui" /usr/local/share/metacubexd
if [ -d "$APP_DIR/admin-ui" ]; then
  install_link "$APP_DIR/admin-ui" /usr/local/share/bypassproxy-admin
fi

cat > /etc/sysctl.d/99-bypassproxy-forward.conf <<SYSCTL
net.ipv4.ip_forward=1
net.ipv4.conf.all.send_redirects=0
net.ipv4.conf.default.send_redirects=0
net.ipv4.conf.${LAN_IF}.send_redirects=0
net.ipv4.conf.all.rp_filter=0
net.ipv4.conf.${LAN_IF}.rp_filter=0
SYSCTL

cat > /etc/systemd/system/bypassproxy-forward.service <<SERVICE
[Unit]
Description=BypassProxy 旁路由同网卡转发
After=network-online.target sing-box.service mihomo.service
Wants=network-online.target

[Service]
Type=oneshot
Environment=ROUTER_CONF=/etc/bypassproxy/router.conf
ExecStart=/usr/local/sbin/bypassproxy-forward.sh

[Install]
WantedBy=multi-user.target
SERVICE

cat > /etc/systemd/system/bypassproxy-forward.timer <<TIMER
[Unit]
Description=刷新 BypassProxy 旁路由转发规则

[Timer]
OnBootSec=30s
OnUnitActiveSec=1min
AccuracySec=10s
Unit=bypassproxy-forward.service

[Install]
WantedBy=timers.target
TIMER

cat > /etc/systemd/system/bypassproxy-admin.service <<SERVICE
[Unit]
Description=BypassProxy Web 管理页
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=ROUTER_CONF=/etc/bypassproxy/router.conf
Environment=APP_DIR=/opt/bypassproxy
Environment=ADMIN_UI_DIR=/usr/local/share/bypassproxy-admin
ExecStart=/usr/bin/env python3 /opt/bypassproxy/scripts/admin-server.py
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
SERVICE

cat > /etc/systemd/system/mihomo.service <<SERVICE
[Unit]
Description=BypassProxy mihomo core
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/mihomo -d /etc/mihomo -f /etc/mihomo/config.yaml
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
SERVICE

cat > /etc/systemd/system/bypassproxy-maintenance.service <<SERVICE
[Unit]
Description=BypassProxy 定时规则与订阅维护
After=network-online.target sing-box.service mihomo.service
Wants=network-online.target

[Service]
Type=oneshot
Environment=ROUTER_CONF=/etc/bypassproxy/router.conf
Environment=APP_DIR=/opt/bypassproxy
ExecStart=/usr/local/sbin/bypassproxy-maintenance.sh

[Install]
WantedBy=multi-user.target
SERVICE

cat > /etc/systemd/system/bypassproxy-maintenance.timer <<TIMER
[Unit]
Description=每日维护 BypassProxy 规则与订阅

[Timer]
OnCalendar=*-*-* 04:30:00
RandomizedDelaySec=1800
Persistent=true
Unit=bypassproxy-maintenance.service

[Install]
WantedBy=timers.target
TIMER

systemctl disable --now shellcrash.service 2>/dev/null || true
pkill -f '/tmp/ShellCrash/CrashCore' 2>/dev/null || true

cat > /etc/resolv.conf <<DNS
nameserver ${DNS1}
nameserver ${DNS2}
options timeout:2 attempts:2
DNS

systemctl daemon-reload
if [ "$KERNEL" = "mihomo" ]; then
  systemctl disable --now sing-box 2>/dev/null || true
  ROUTER_CONF=/etc/bypassproxy/router.conf APP_DIR="$APP_DIR" OUTBOUNDS_JSON=/etc/bypassproxy/outbounds.json \
    "$APP_DIR/scripts/bypassproxy-kernel.sh" check
  systemctl enable --now mihomo
  systemctl restart mihomo
else
  systemctl disable --now mihomo 2>/dev/null || true
  sing-box check -C /etc/sing-box
  systemctl enable --now sing-box
  systemctl restart sing-box
fi
systemctl enable --now bypassproxy-forward.timer
systemctl enable --now bypassproxy-maintenance.timer
/usr/local/sbin/bypassproxy-forward.sh
if [ "$ADMIN_WAS_ACTIVE" = "1" ] || [ "$ADMIN_WAS_ENABLED" = "1" ]; then
  systemctl enable bypassproxy-admin.service
  if [ "$ADMIN_WAS_ACTIVE" = "1" ]; then
    nohup sh -c 'sleep 1; systemctl restart bypassproxy-admin.service' >/dev/null 2>&1 &
  else
    systemctl start bypassproxy-admin.service
  fi
else
  systemctl disable --now bypassproxy-admin.service 2>/dev/null || true
fi

echo "安装完成。"
echo "面板地址：http://${LAN_IP}:${PANEL_PORT}/ui/"
echo "Web 管理页默认关闭，可运行 sudo bp 开启。"
echo "显式代理：http://${LAN_IP}:${PROXY_PORT}"
echo "管理菜单：sudo bp"
