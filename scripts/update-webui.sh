#!/bin/sh
set -eu

CONF="${ROUTER_CONF:-/etc/bypassproxy/router.conf}"
APP_DIR="${APP_DIR:-/opt/bypassproxy}"
WEBUI_DIR="${WEBUI_DIR:-$APP_DIR/webui}"
WEBUI_RELEASE_API="${WEBUI_RELEASE_API:-https://api.github.com/repos/MetaCubeX/metacubexd/releases/latest}"
WEBUI_DOWNLOAD_URL="${WEBUI_DOWNLOAD_URL:-https://github.com/MetaCubeX/metacubexd/releases/latest/download/compressed-dist.tgz}"
DOWNLOAD_PROXY="${DOWNLOAD_PROXY:-}"
GITHUB_DOWNLOAD_PREFIX="${GITHUB_DOWNLOAD_PREFIX:-}"
GITHUB_DOWNLOAD_PREFIXES="${GITHUB_DOWNLOAD_PREFIXES:-https://gh-proxy.com/ https://ghproxy.net/ https://gh.llkk.cc/}"

if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  . "$CONF"
fi

DOWNLOAD_PROXY="${DOWNLOAD_PROXY:-}"
GITHUB_DOWNLOAD_PREFIX="${GITHUB_DOWNLOAD_PREFIX:-}"
GITHUB_DOWNLOAD_PREFIXES="${GITHUB_DOWNLOAD_PREFIXES:-https://gh-proxy.com/ https://ghproxy.net/ https://gh.llkk.cc/}"

download_urls() {
  url="$1"
  case "$url" in
    https://github.com/*|https://raw.githubusercontent.com/*|https://gist.githubusercontent.com/*)
      seen=" "
      if [ -n "$GITHUB_DOWNLOAD_PREFIX" ]; then
        printf "%s%s\n" "$GITHUB_DOWNLOAD_PREFIX" "$url"
        seen="${seen}${GITHUB_DOWNLOAD_PREFIX} "
      fi
      for prefix in $GITHUB_DOWNLOAD_PREFIXES; do
        case "$seen" in
          *" $prefix "*) continue ;;
        esac
        printf "%s%s\n" "$prefix" "$url"
        seen="${seen}${prefix} "
      done
      ;;
  esac
  printf "%s\n" "$url"
}

fetch_url() {
  real_url="$1"
  out="$2"
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$DOWNLOAD_PROXY" ]; then
      curl -fsSL --retry 3 --retry-all-errors --retry-delay 1 --connect-timeout 10 --max-time 60 -x "$DOWNLOAD_PROXY" -o "$out" "$real_url"
    else
      curl -fsSL --retry 3 --retry-all-errors --retry-delay 1 --connect-timeout 10 --max-time 60 -o "$out" "$real_url"
    fi
  elif command -v wget >/dev/null 2>&1; then
    if [ -n "$DOWNLOAD_PROXY" ]; then
      HTTPS_PROXY="$DOWNLOAD_PROXY" HTTP_PROXY="$DOWNLOAD_PROXY" wget -q -T 15 -O "$out" "$real_url"
    else
      wget -q -T 15 -O "$out" "$real_url"
    fi
  else
    echo "缺少 curl 或 wget，无法下载。" >&2
    exit 1
  fi
}

download() {
  url="$1"
  out="$2"
  for candidate in $(download_urls "$url"); do
    if fetch_url "$candidate" "$out" 2>/dev/null && [ -s "$out" ]; then
      return 0
    fi
    rm -f "$out"
  done
  echo "下载失败：$url" >&2
  return 1
}

effective_url() {
  url="$1"
  if ! command -v curl >/dev/null 2>&1; then
    return 1
  fi
  for candidate in $(download_urls "$url"); do
    if [ -n "$DOWNLOAD_PROXY" ]; then
      resolved="$(curl -fsSLI --connect-timeout 10 --max-time 20 -x "$DOWNLOAD_PROXY" -o /dev/null -w "%{url_effective}" "$candidate" 2>/dev/null || true)"
    else
      resolved="$(curl -fsSLI --connect-timeout 10 --max-time 20 -o /dev/null -w "%{url_effective}" "$candidate" 2>/dev/null || true)"
    fi
    case "$resolved" in
      */tag/*)
        printf "%s" "$resolved"
        return 0
        ;;
    esac
  done
  return 1
}

json_value() {
  key="$1"
  file="$2"
  python3 - "$key" "$file" <<'PY'
import json
import sys

key, path = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as fh:
    data = json.load(fh)
value = data.get(key, "")
if value is None:
    value = ""
print(value)
PY
}

asset_url() {
  file="$1"
  python3 - "$file" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as fh:
    data = json.load(fh)
for asset in data.get("assets", []):
    if asset.get("name") == "compressed-dist.tgz":
        print(asset.get("browser_download_url", ""))
        break
PY
}

tmp="$(mktemp -d /tmp/bypassproxy-webui.XXXXXX)"
cleanup() {
  rm -rf "$tmp"
}
trap cleanup EXIT INT TERM

latest_tag=""
api_json="$tmp/latest.json"
if command -v python3 >/dev/null 2>&1 && download "$WEBUI_RELEASE_API" "$api_json" 2>/dev/null; then
  latest_tag="$(json_value tag_name "$api_json" 2>/dev/null || true)"
  release_asset="$(asset_url "$api_json" 2>/dev/null || true)"
  if [ -n "$release_asset" ]; then
    WEBUI_DOWNLOAD_URL="$release_asset"
  fi
fi

if [ -z "$latest_tag" ]; then
  resolved="$(effective_url "https://github.com/MetaCubeX/metacubexd/releases/latest" 2>/dev/null || true)"
  latest_tag="$(printf "%s" "$resolved" | sed -n 's#.*/tag/\([^/?#]*\).*#\1#p')"
fi

current_tag=""
if [ -f "$WEBUI_DIR/.bypassproxy-webui-version" ]; then
  current_tag="$(cat "$WEBUI_DIR/.bypassproxy-webui-version" 2>/dev/null || true)"
fi

if [ -n "$latest_tag" ] && [ "$latest_tag" = "$current_tag" ] && [ "${FORCE_WEBUI_UPDATE:-0}" != "1" ]; then
  echo "MetaCubeXD Web 面板已是最新版本：$latest_tag"
  exit 0
fi

if [ -n "$latest_tag" ] && [ -n "$current_tag" ]; then
  echo "发现 MetaCubeXD Web 面板新版本：$current_tag -> $latest_tag"
elif [ -n "$latest_tag" ]; then
  echo "发现 MetaCubeXD Web 面板版本：$latest_tag"
else
  echo "未能判断 Web 面板版本，将下载覆盖更新。"
fi

archive="$tmp/compressed-dist.tgz"
extract_dir="$tmp/extract"
install_dir="$tmp/install"
mkdir -p "$extract_dir" "$install_dir"

echo "正在下载 MetaCubeXD Web 面板..."
download "$WEBUI_DOWNLOAD_URL" "$archive"
tar -xzf "$archive" -C "$extract_dir"

if [ -f "$extract_dir/dist/index.html" ]; then
  src="$extract_dir/dist"
elif [ -f "$extract_dir/index.html" ]; then
  src="$extract_dir"
else
  src="$(find "$extract_dir" -mindepth 1 -maxdepth 2 -type f -name index.html -exec dirname {} \; | head -n 1)"
  if [ -z "$src" ]; then
    echo "下载的 Web 面板压缩包里没有 index.html。" >&2
    exit 1
  fi
fi

cp -R "$src/." "$install_dir/"
if [ -n "$latest_tag" ]; then
  printf "%s\n" "$latest_tag" > "$install_dir/.bypassproxy-webui-version"
fi
chmod -R a+rX "$install_dir"

backup=""
if [ -d "$WEBUI_DIR" ] && [ "$(find "$WEBUI_DIR" -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ]; then
  stamp="$(date +%Y%m%d-%H%M%S)"
  backup="${WEBUI_DIR}.backup-${stamp}"
  mv "$WEBUI_DIR" "$backup"
fi

mkdir -p "$WEBUI_DIR"
cp -R "$install_dir/." "$WEBUI_DIR/"
chown -R root:root "$WEBUI_DIR" 2>/dev/null || true
chmod -R a+rX "$WEBUI_DIR"

if [ -n "$backup" ]; then
  rm -rf "$backup"
fi

if [ -n "$latest_tag" ]; then
  echo "MetaCubeXD Web 面板已更新到 $latest_tag。"
else
  echo "MetaCubeXD Web 面板已更新。"
fi
