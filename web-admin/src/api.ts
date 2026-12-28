import type { ActionDialogState, SubscriptionItem } from "./types";

export const TOKEN_KEY = "bypassproxy-admin-secret";
const LEGACY_TOKEN_KEY = "bypassproxy_admin_secret";
export const DELAY_CACHE_KEY = "bypassproxy-node-delays";
const LEGACY_DELAY_CACHE_KEY = "bypassproxy_node_delays";
export const FAV_NODES_KEY = "bp_fav_nodes_v1";

export function getStoredToken(): string {
  const cur = localStorage.getItem(TOKEN_KEY);
  if (cur) return cur;
  const legacy = localStorage.getItem(LEGACY_TOKEN_KEY) || "";
  if (legacy) {
    localStorage.setItem(TOKEN_KEY, legacy);
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  }
  return legacy;
}

export const PREFERRED_REGION_ORDER = [
  "🇭🇰 香港",
  "🇹🇼 台湾",
  "🇸🇬 新加坡",
  "🇯🇵 日本",
  "🇰🇷 韩国",
  "🇺🇸 美国",
  "🇬🇧 英国",
  "🇩🇪 德国",
  "🇫🇷 法国",
  "🇨🇦 加拿大",
  "🇦🇺 澳大利亚",
];

export const SCENE_GROUP_NAMES = ["🤖 AI 服务", "🎬 海外流媒体"];

export function authHeaders(): Record<string, string> {
  const token = getStoredToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function apiFetch<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
      ...(options.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof data.error === "string" && data.error
        ? data.error
        : typeof data.message === "string" && data.message
          ? data.message
          : `请求失败 (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export function loadDelayCache(): Record<string, number | null> {
  try {
    const raw = JSON.parse(localStorage.getItem(DELAY_CACHE_KEY) || localStorage.getItem(LEGACY_DELAY_CACHE_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

export function loadFavoriteNodes(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_NODES_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function formatBytes(bytes: number | undefined | null): string {
  const val = Number(bytes || 0);
  if (!Number.isFinite(val) || val <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let num = val;
  while (num >= 1024 && idx < units.length - 1) {
    num /= 1024;
    idx += 1;
  }
  return `${num >= 100 || idx === 0 ? num.toFixed(0) : num.toFixed(1)} ${units[idx]}`;
}

export function formatRate(bps: number | undefined | null): string {
  const val = Number(bps || 0);
  if (!Number.isFinite(val) || val <= 0) return "0 B/s";
  return `${formatBytes(val)}/s`;
}

export function formatNodeLabel(name: string): string {
  return String(name || "").trim();
}

export function formatTimeAgo(ts?: number): string {
  if (!ts) return "未更新";
  const sec = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (sec < 60) return "刚刚更新";
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前更新`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前更新`;
  return `${Math.floor(sec / 86400)} 天前更新`;
}

export function formatExactTime(ts?: number): string {
  if (!ts) return "尚未记录更新时间";
  return new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false });
}

export function subscriptionUsage(item: SubscriptionItem): {
  usage: string;
  expiry: string;
  percent: number;
} {
  const info = item.userinfo;
  const used = (info?.upload || 0) + (info?.download || 0);
  const total = info?.total || 0;
  const percent = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const usage =
    total > 0 ? `${formatBytes(used)} / ${formatBytes(total)}` : used > 0 ? `已用 ${formatBytes(used)}` : "流量信息未提供";
  let expiry = "长期有效";
  if (info?.expire && info.expire > 0) {
    const days = Math.ceil((info.expire * 1000 - Date.now()) / 86400000);
    expiry = days < 0 ? "已到期" : days === 0 ? "今日到期" : `剩余 ${days} 天`;
  }
  return { usage, expiry, percent };
}

export function updateSubscriptionAction(name?: string, id?: string): ActionDialogState {
  return {
    open: true,
    action: "update-subscription",
    title: name ? `更新订阅：${name}` : "更新全部订阅",
    description: name
      ? `重新拉取 ${name} 并更新代理节点配置。`
      : "重新拉取所有已启用的订阅并更新代理节点配置。",
    confirmText: "立即更新",
    body: id ? { id } : undefined,
  };
}

export function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return Promise.resolve(ok);
  } catch {
    return Promise.resolve(false);
  }
}
