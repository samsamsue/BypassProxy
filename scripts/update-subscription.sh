#!/bin/sh
set -eu

APP_DIR="${APP_DIR:-/opt/bypassproxy}"
CONF="${ROUTER_CONF:-/etc/bypassproxy/router.conf}"
OUTBOUNDS_JSON="${OUTBOUNDS_JSON:-/etc/bypassproxy/outbounds.json}"
SUBSCRIPTION_CACHE="${SUBSCRIPTION_CACHE:-/etc/bypassproxy/subscription.yaml}"
SUBSCRIPTION_DIR="${SUBSCRIPTION_DIR:-/etc/bypassproxy/subscriptions.d}"
SUBSCRIPTION_CACHE_DIR="${SUBSCRIPTION_CACHE_DIR:-/etc/bypassproxy/subscription-cache.d}"
SUBSCRIPTION_LAST_DIR="${SUBSCRIPTION_LAST_DIR:-$SUBSCRIPTION_CACHE_DIR/last}"
SUBSCRIPTION_MANIFEST="${SUBSCRIPTION_MANIFEST:-$SUBSCRIPTION_CACHE_DIR/manifest.json}"
SUBSCRIPTION_INFO="${SUBSCRIPTION_INFO:-$SUBSCRIPTION_CACHE_DIR/subscription-info.json}"
ONLY_SUBSCRIPTION_ID="${BYPASSPROXY_SUBSCRIPTION_ID:-}"

if [ -n "$ONLY_SUBSCRIPTION_ID" ]; then
  case "$ONLY_SUBSCRIPTION_ID" in
    *[!0-9]*) echo "订阅编号无效：$ONLY_SUBSCRIPTION_ID" >&2; exit 2 ;;
  esac
  normalized_id="$(printf '%s' "$ONLY_SUBSCRIPTION_ID" | sed 's/^0*//')"
  [ -n "$normalized_id" ] || normalized_id=0
  ONLY_SUBSCRIPTION_ID="$(printf '%03d' "$normalized_id")"
fi

if [ ! -f "$CONF" ]; then
  echo "缺少配置文件：$CONF" >&2
  exit 1
fi

# shellcheck disable=SC1090
. "$CONF"

SUBSCRIBE_URL="${SUBSCRIBE_URL:-}"
SUBSCRIBE_URLS="${SUBSCRIBE_URLS:-}"
SUBSCRIBE_USER_AGENT="${SUBSCRIBE_USER_AGENT:-clash.meta}"
DOWNLOAD_PROXY="${DOWNLOAD_PROXY:-}"
if [ "${BYPASSPROXY_DIRECT_DOWNLOAD:-0}" = "1" ]; then
  DOWNLOAD_PROXY=""
fi

has_managed=0
if [ -d "$SUBSCRIPTION_DIR" ] && find "$SUBSCRIPTION_DIR" -maxdepth 1 -type f -name '*.conf' | grep -q .; then
  has_managed=1
fi

if [ -n "$ONLY_SUBSCRIPTION_ID" ] && [ ! -f "$SUBSCRIPTION_DIR/$ONLY_SUBSCRIPTION_ID.conf" ]; then
  echo "订阅不存在：$ONLY_SUBSCRIPTION_ID" >&2
  exit 1
fi

if [ "$has_managed" = "0" ] && [ -z "$SUBSCRIBE_URL" ] && [ -z "$SUBSCRIBE_URLS" ]; then
  echo "订阅/节点地址为空。请运行 sudo bp 修改配置，或编辑 router.conf。" >&2
  exit 1
fi

mkdir -p "$(dirname "$OUTBOUNDS_JSON")" "$(dirname "$SUBSCRIPTION_CACHE")" "$SUBSCRIPTION_CACHE_DIR" "$SUBSCRIPTION_LAST_DIR"
if [ -z "$ONLY_SUBSCRIPTION_ID" ]; then
  find "$SUBSCRIPTION_CACHE_DIR" -maxdepth 1 -type f -name 'source-*.txt' -delete
  printf "[]" > "$SUBSCRIPTION_MANIFEST"
fi

download() {
  url="$1"
  out="$2"
  headers="$3"
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$DOWNLOAD_PROXY" ]; then
      curl -fsSL --retry 2 --retry-all-errors --retry-delay 2 --connect-timeout 15 -A "$SUBSCRIBE_USER_AGENT" -x "$DOWNLOAD_PROXY" -D "$headers" -o "$out" "$url"
    else
      curl -fsSL --retry 2 --retry-all-errors --retry-delay 2 --connect-timeout 15 -A "$SUBSCRIBE_USER_AGENT" -D "$headers" -o "$out" "$url"
    fi
  else
    wget -q -t 3 -T 15 -U "$SUBSCRIBE_USER_AGENT" -O "$out" "$url"
  fi
}

append_manifest() {
  cache="$1"
  key="$2"
  label="$3"
  headers="${4:-}"
  refreshed="${5:-0}"
  python3 - "$SUBSCRIPTION_MANIFEST" "$SUBSCRIPTION_INFO" "$cache" "$key" "$label" "$headers" "$refreshed" <<'PY'
import json
import sys
import time
from pathlib import Path

manifest = Path(sys.argv[1])
info_path = Path(sys.argv[2])
cache = Path(sys.argv[3])
key = sys.argv[4]
label = sys.argv[5]
headers = Path(sys.argv[6]) if sys.argv[6] else None
refreshed = sys.argv[7] if len(sys.argv) > 7 else "0"

def read_userinfo(path):
    result = {}
    if not path or not path.exists():
        return result
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not raw.lower().startswith("subscription-userinfo:"):
            continue
        for part in raw.split(":", 1)[1].split(";"):
            if "=" not in part:
                continue
            name, number = part.strip().split("=", 1)
            name = name.strip()
            if name in {"upload", "download", "total", "expire"}:
                try:
                    result[name] = int(number.strip())
                except ValueError:
                    pass
    return result

try:
    data = json.loads(manifest.read_text(encoding="utf-8-sig"))
except Exception:
    data = []
if not isinstance(data, list):
    data = []
data = [entry for entry in data if isinstance(entry, dict) and str(entry.get("id") or "") != key]
try:
    info = json.loads(info_path.read_text(encoding="utf-8-sig"))
except Exception:
    info = {}
if not isinstance(info, dict):
    info = {}
userinfo = read_userinfo(headers)
existing = info.get(key) if isinstance(info.get(key), dict) else {}
merged = {**existing, **userinfo} if userinfo else dict(existing)
if refreshed == "1":
    merged["updatedAt"] = int(time.time())
if merged:
    info[key] = merged
entry = {
    "file": cache.name,
    "id": key,
    "name": label or key,
}
if info.get(key):
    entry["userinfo"] = info[key]
data.append({
    **entry,
})
manifest.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
info_path.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
PY
}

save_source() {
  source="$1"
  label="$2"
  key="${3:-}"
  requested_cache="${4:-}"
  attempts=$((attempts + 1))
  if [ -n "$requested_cache" ]; then
    cache="$requested_cache"
    headers="$SUBSCRIPTION_CACHE_DIR/headers-single-${key}.txt"
  else
    cache="$SUBSCRIPTION_CACHE_DIR/source-$(printf "%03d" "$attempts").txt"
    headers="$SUBSCRIPTION_CACHE_DIR/headers-$(printf "%03d" "$attempts").txt"
  fi
  if [ -z "$key" ]; then
    key="$(printf "%03d" "$attempts")"
  fi
  last_cache="$SUBSCRIPTION_LAST_DIR/${key}.txt"
  case "$source" in
    vmess://*|vless://*|trojan://*|ss://*|hysteria2://*|hy2://*)
      printf "%s\n" "$source" > "$cache"
      : > "$headers"
      cp "$cache" "$last_cache"
      append_manifest "$cache" "$key" "$label" "$headers" "1"
      count=$((count + 1))
      ;;
    *)
      echo "正在更新：$label" >&2
      if download "$source" "$cache" "$headers"; then
        cp "$cache" "$last_cache"
        append_manifest "$cache" "$key" "$label" "$headers" "1"
        count=$((count + 1))
      elif [ -s "$last_cache" ]; then
        failed=$((failed + 1))
        cp "$last_cache" "$cache"
        append_manifest "$cache" "$key" "$label" "" "0"
        count=$((count + 1))
        echo "WARN 订阅更新失败，已使用上次成功缓存：$label" >&2
      else
        failed=$((failed + 1))
        rm -f "$cache"
        echo "WARN 订阅更新失败，且没有上次成功缓存，已跳过：$label" >&2
      fi
      ;;
  esac
}

count=0
attempts=0
failed=0
if [ -n "$ONLY_SUBSCRIPTION_ID" ]; then
  item="$SUBSCRIPTION_DIR/$ONLY_SUBSCRIPTION_ID.conf"
  NAME=""
  URL=""
  ENABLED=1
  # shellcheck disable=SC1090
  . "$item"
  ENABLED="${ENABLED:-1}"
  URL="${URL:-}"
  NAME="${NAME:-$ONLY_SUBSCRIPTION_ID}"
  if [ "$ENABLED" = "0" ]; then
    echo "订阅已停用：$ONLY_SUBSCRIPTION_ID" >&2
    exit 1
  fi
  if [ -z "$URL" ]; then
    echo "订阅地址为空：$ONLY_SUBSCRIPTION_ID" >&2
    exit 1
  fi
  existing_cache="$(python3 - "$SUBSCRIPTION_MANIFEST" "$ONLY_SUBSCRIPTION_ID" <<'PY'
import json
import sys
from pathlib import Path

manifest = Path(sys.argv[1])
wanted = sys.argv[2]
try:
    entries = json.loads(manifest.read_text(encoding="utf-8-sig"))
except Exception:
    entries = []
for entry in entries if isinstance(entries, list) else []:
    if str(entry.get("id") or "") == wanted and entry.get("file"):
        print(entry["file"])
        break
PY
)"
  if [ -n "$existing_cache" ]; then
    existing_cache="$SUBSCRIPTION_CACHE_DIR/$existing_cache"
  else
    existing_cache="$SUBSCRIPTION_CACHE_DIR/source-single-$ONLY_SUBSCRIPTION_ID.txt"
  fi
  save_source "$URL" "$NAME" "$ONLY_SUBSCRIPTION_ID" "$existing_cache"
elif [ "$has_managed" = "1" ]; then
  for item in "$SUBSCRIPTION_DIR"/*.conf; do
    [ -f "$item" ] || continue
    NAME=""
    URL=""
    ENABLED=1
    # shellcheck disable=SC1090
    . "$item"
    ENABLED="${ENABLED:-1}"
    URL="${URL:-}"
    NAME="${NAME:-$(basename "$item" .conf)}"
    if [ "$ENABLED" = "0" ] || [ -z "$URL" ]; then
      continue
    fi
    key="$(basename "$item" .conf)"
    save_source "$URL" "$NAME" "$key"
  done
fi

for source in $SUBSCRIBE_URL $SUBSCRIBE_URLS; do
  save_source "$source" "$source" "legacy-${attempts}"
done

if [ "$count" -eq 0 ]; then
  if [ "$attempts" -eq 0 ]; then
    echo "没有启用的订阅/节点。" >&2
  else
    echo "所有订阅/节点都更新失败。" >&2
  fi
  exit 1
fi

if [ -z "$ONLY_SUBSCRIPTION_ID" ]; then
  first_cache="$(find "$SUBSCRIPTION_CACHE_DIR" -maxdepth 1 -type f -name 'source-*.txt' | sort | head -n 1)"
  if [ "$count" -eq 1 ] && [ -n "$first_cache" ]; then
    cp "$first_cache" "$SUBSCRIPTION_CACHE"
  fi
fi

python3 "$APP_DIR/scripts/extract-outbounds.py" "$SUBSCRIPTION_CACHE_DIR" "$OUTBOUNDS_JSON"
if [ "$failed" -gt 0 ]; then
  echo "有 $failed 个订阅更新失败，已忽略。" >&2
fi
echo "订阅已更新：$OUTBOUNDS_JSON"
