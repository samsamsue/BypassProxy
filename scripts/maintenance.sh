#!/bin/sh
set -eu

APP_DIR="${APP_DIR:-/opt/bypassproxy}"
CONF="${ROUTER_CONF:-/etc/bypassproxy/router.conf}"
OUTBOUNDS_JSON="${OUTBOUNDS_JSON:-/etc/bypassproxy/outbounds.json}"
SING_BOX_CONFIG="${SING_BOX_CONFIG:-/etc/sing-box/config.json}"

if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  . "$CONF"
fi

KERNEL="${KERNEL:-sing-box}"
AUTO_UPDATE_SUBSCRIPTION="${AUTO_UPDATE_SUBSCRIPTION:-1}"
kernel_svc="sing-box"
[ "$KERNEL" = "mihomo" ] && kernel_svc="mihomo"

if [ -x /usr/local/sbin/bypassproxy-update-rulesets.sh ]; then
  ROUTER_CONF="$CONF" RULE_DIR=/etc/bypassproxy/rules /usr/local/sbin/bypassproxy-update-rulesets.sh || echo "WARN 定时更新分流规则失败，将继续执行其余维护步骤。" >&2
fi

if [ "$AUTO_UPDATE_SUBSCRIPTION" != "0" ] && [ -x /usr/local/sbin/bypassproxy-update-subscription.sh ]; then
  if ! ROUTER_CONF="$CONF" OUTBOUNDS_JSON="$OUTBOUNDS_JSON" /usr/local/sbin/bypassproxy-update-subscription.sh; then
    echo "WARN 定时更新订阅失败，将保留现有节点配置。" >&2
    ROUTER_CONF="$CONF" python3 "$APP_DIR/scripts/notify.py" --send "BypassProxy 订阅更新失败" "定时更新订阅失败，已保留当前可用节点配置。" --level warn >/dev/null 2>&1 || true
  fi
fi

if [ -s "$OUTBOUNDS_JSON" ]; then
  if [ "$kernel_svc" = "mihomo" ]; then
    if ROUTER_CONF="$CONF" APP_DIR="$APP_DIR" OUTBOUNDS_JSON="$OUTBOUNDS_JSON" /usr/local/sbin/bypassproxy-kernel.sh render \
      && /usr/local/sbin/bypassproxy-kernel.sh check; then
      if systemctl is-active --quiet mihomo; then
        _panel_port="${PANEL_PORT:-9091}"
        _panel_secret="${PANEL_SECRET:-}"
        _reload_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 -X PUT "http://127.0.0.1:${_panel_port}/configs?force=true" \
          -H 'Content-Type: application/json' \
          ${_panel_secret:+-H "Authorization: Bearer ${_panel_secret}"} \
          -d '{"path":"/etc/mihomo/config.yaml"}' 2>/dev/null || echo 000)"
        if [ "$_reload_code" = "204" ] || [ "$_reload_code" = "200" ]; then
          echo "INFO mihomo 配置已热重载（无断网，HTTP ${_reload_code}）。"
        else
          echo "WARN mihomo 热重载返回 HTTP ${_reload_code}，回退为重启服务。" >&2
          systemctl restart mihomo || true
        fi
      fi
    fi
  else
    if ROUTER_CONF="$CONF" OUTBOUNDS_JSON="$OUTBOUNDS_JSON" OUTPUT="$SING_BOX_CONFIG" python3 "$APP_DIR/scripts/render-config.py" \
      && sing-box check -C /etc/sing-box; then
      systemctl is-active --quiet sing-box && systemctl restart sing-box || true
    fi
  fi
fi

ROUTER_CONF="$CONF" python3 "$APP_DIR/scripts/notify.py" --check-thresholds >/dev/null 2>&1 || true
