import * as React from "react";
import {
  Activity,
  Ellipsis,
  Globe,
  Loader2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import { cn } from "@/lib";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ActionMenuSheet, ErrorBanner, PageOrDialog } from "@/components/AppShell";
import {
  DELAY_CACHE_KEY,
  FAV_NODES_KEY,
  PREFERRED_REGION_ORDER,
  SCENE_GROUP_NAMES,
  apiFetch,
  formatExactTime,
  formatNodeLabel,
  formatTimeAgo,
  loadDelayCache,
  loadFavoriteNodes,
  subscriptionUsage,
  updateSubscriptionAction,
} from "@/api";
import type { ActionDialogState, ProxyEntry, SubscriptionItem } from "@/types";

export function SubscriptionFormDialog({
  item,
  onClose,
  reload,
  setResult,
  openAction,
}: {
  item?: SubscriptionItem | null;
  onClose: () => void;
  reload: () => void;
  setResult: (text: string) => void;
  openAction: (action: ActionDialogState) => void;
}) {
  const isEdit = Boolean(item);
  const [name, setName] = React.useState(item?.name || "");
  const [url, setUrl] = React.useState(item?.url || "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  async function save() {
    if (!name.trim() || !url.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      if (isEdit && item) {
        await apiFetch(`/api/subscriptions/${item.id}`, {
          method: "PUT",
          body: JSON.stringify({ name: name.trim(), url: url.trim(), enabled: item.enabled }),
        });
        setResult(`已更新订阅：${name.trim()}`);
        reload();
        onClose();
        openAction(updateSubscriptionAction(name.trim(), item.id));
      } else {
        const res = await apiFetch<{ item?: SubscriptionItem }>("/api/subscriptions", {
          method: "POST",
          body: JSON.stringify({ name: name.trim(), url: url.trim(), enabled: true }),
        });
        setResult(`已添加订阅：${name.trim()}`);
        reload();
        onClose();
        openAction(updateSubscriptionAction(name.trim(), res.item?.id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageOrDialog
      title={isEdit ? `编辑订阅：${item?.name}` : "添加订阅"}
      description="支持 Clash/Mihomo 订阅链接，也支持单条 vmess、vless、trojan、ss、hysteria2 节点链接。"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button busy={busy} disabled={!name.trim() || !url.trim() || busy} onClick={save}>
            {isEdit ? "保存并更新" : "添加并更新"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {error ? <ErrorBanner message={error} /> : null}
        <div className="grid gap-1.5">
          <Label>订阅名称</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：主力机场 或 自建节点" />
        </div>
        <div className="grid gap-1.5">
          <Label>订阅地址 / 节点链接</Label>
          <Textarea
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://... 或 vless://... / hysteria2://..."
            className="min-h-[110px] font-mono text-xs"
            spellCheck={false}
          />
        </div>
      </div>
    </PageOrDialog>
  );
}

export function NodesPage({
  items,
  reload,
  setResult,
  openAction,
  openAdd,
  openEgressCheck,
  activeSubscriptionId,
  isVisible,
  onCurrentSubscriptionChange,
}: {
  items: SubscriptionItem[];
  reload: () => void;
  setResult: (text: string) => void;
  openAction: (action: ActionDialogState) => void;
  openAdd: () => void;
  openEgressCheck: () => void;
  activeSubscriptionId: string;
  isVisible: boolean;
  onCurrentSubscriptionChange: (id: string) => void;
}) {
  const [proxies, setProxies] = React.useState<Record<string, ProxyEntry>>({});
  const [selectedGroup, setSelectedGroup] = React.useState("");
  const [isAuto, setIsAuto] = React.useState(false);
  const [delays, setDelays] = React.useState<Record<string, number | null>>(loadDelayCache);
  const [loading, setLoading] = React.useState(true);
  const [testingAll, setTestingAll] = React.useState(false);
  const [testingNodes, setTestingNodes] = React.useState<string[]>([]);
  const [applyingGroup, setApplyingGroup] = React.useState("");
  const [switchingNode, setSwitchingNode] = React.useState("");
  const [error, setError] = React.useState("");
  const [editing, setEditing] = React.useState<SubscriptionItem | null>(null);
  const [keyword, setKeyword] = React.useState("");
  const [sortBy, setSortBy] = React.useState<"default" | "delay" | "name">("default");
  const [onlyAvail, setOnlyAvail] = React.useState(false);
  const [favs, setFavs] = React.useState<string[]>(loadFavoriteNodes);

  const autoGroupName =
    Object.keys(proxies).find((k) => {
      const low = k.trim().toLowerCase();
      return low === "auto" || low === "自动选择";
    }) || "auto";

  const subGroupName = (item: SubscriptionItem) => `订阅 - ${item.name}`;

  const regionGroups = Object.keys(proxies)
    .filter((k) => {
      const entry = proxies[k];
      const low = k.trim().toLowerCase();
      return Boolean(
        entry?.all?.length &&
          String(entry.type || "").toLowerCase() === "urltest" &&
          low !== "auto" &&
          low !== "自动选择",
      );
    })
    .sort((a, b) => {
      if (a === "🌐 其他地区") return 1;
      if (b === "🌐 其他地区") return -1;
      const ia = PREFERRED_REGION_ORDER.indexOf(a);
      const ib = PREFERRED_REGION_ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      }
      return a.localeCompare(b, "zh-CN");
    });

  const sceneGroups = SCENE_GROUP_NAMES.filter((k) => Boolean(proxies[k]?.all?.length));
  const currentEntry = isAuto ? proxies[autoGroupName] : proxies[selectedGroup];
  const rawNodes = currentEntry?.all || [];
  const currentNode = currentEntry?.now || "";
  const canClickNode = !isAuto && Boolean(currentEntry && rawNodes.length);
  const isCurrentSelector = String(currentEntry?.type || "").toLowerCase() === "selector";

  const currentSubItem = items.find((i) => subGroupName(i) === selectedGroup);
  const autoOwnerSub =
    isAuto && currentNode
      ? items.find((i) => (proxies[subGroupName(i)]?.all || []).includes(currentNode))
      : undefined;
  const headerGroupTitle = isAuto
    ? autoOwnerSub?.name || "自动选择"
    : currentSubItem?.name || selectedGroup || "未选择订阅";

  React.useEffect(() => {
    onCurrentSubscriptionChange((isAuto ? autoOwnerSub : currentSubItem)?.id || "");
  }, [isAuto, autoOwnerSub?.id, currentSubItem?.id, onCurrentSubscriptionChange]);

  const badCount = rawNodes.filter((n) => delays[n] === null).length;
  const filteredNodes = rawNodes
    .filter((n) => {
      const matchKw = !keyword.trim() || n.toLowerCase().includes(keyword.trim().toLowerCase());
      const matchAvail = !onlyAvail || delays[n] !== null;
      return matchKw && matchAvail;
    })
    .slice()
    .sort((a, b) => {
      const fa = favs.includes(a) ? 0 : 1;
      const fb = favs.includes(b) ? 0 : 1;
      if (fa !== fb) return fa - fb;
      if (sortBy === "name") return a.localeCompare(b, "zh-CN");
      if (sortBy === "delay") {
        const da = delays[a] === undefined ? 999998 : delays[a] === null ? 999999 : (delays[a] as number);
        const db = delays[b] === undefined ? 999998 : delays[b] === null ? 999999 : (delays[b] as number);
        return da - db;
      }
      return 0;
    });

  const fetchProxies = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await apiFetch<{ proxies?: Record<string, ProxyEntry> }>("/api/proxies");
      const map = data.proxies || {};
      const proxyKey = Object.keys(map).find((k) => k.trim().toLowerCase() === "proxy");
      const proxyNow = proxyKey ? String(map[proxyKey]?.now || "").trim() : "";
      const dynamicRegions = Object.keys(map).filter((k) => {
        const entry = map[k];
        const low = k.trim().toLowerCase();
        return Boolean(
          entry?.all?.length &&
            String(entry.type || "").toLowerCase() === "urltest" &&
            low !== "auto" &&
            low !== "自动选择",
        );
      });
      const candidateGroups = [
        ...items.map(subGroupName).filter((k) => Boolean(map[k]?.all?.length)),
        ...dynamicRegions,
      ];
      setProxies(map);
      setSelectedGroup(
        (prev) =>
          candidateGroups.find((g) => g === proxyNow || Boolean(map[g]?.all?.includes(proxyNow))) ||
          (prev && map[prev] ? prev : candidateGroups[0] || ""),
      );
      const autoKey =
        Object.keys(map).find((k) => {
          const low = k.trim().toLowerCase();
          return low === "auto" || low === "自动选择";
        }) || "auto";
      setIsAuto(Boolean(proxyKey && String(map[proxyKey]?.now || "").trim() === autoKey));
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取节点失败");
    } finally {
      setLoading(false);
    }
  }, [items]);

  React.useEffect(() => {
    void fetchProxies();
  }, [fetchProxies]);

  React.useEffect(() => {
    if (activeSubscriptionId || isVisible) {
      void fetchProxies();
    }
  }, [activeSubscriptionId, isVisible, fetchProxies]);

  async function applyGroup(group: string) {
    if (!group || applyingGroup || !proxies[group]) return;
    setSelectedGroup(group);
    setIsAuto(false);
    setApplyingGroup(group);
    setError("");
    try {
      const res = await apiFetch<{
        selectedGroup?: string;
        selectedNode?: string;
        closedConnections?: number;
      }>("/api/proxies/apply-group", {
        method: "POST",
        body: JSON.stringify({ group }),
      });
      setResult(
        `已应用${res.selectedGroup || group}：${res.selectedNode || "当前节点"}${
          res.closedConnections ? `（已刷新 ${res.closedConnections} 条旧连接）` : ""
        }`,
      );
      await fetchProxies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "应用分组失败");
    } finally {
      setApplyingGroup("");
    }
  }

  async function toggleAuto(checked: boolean) {
    setIsAuto(checked);
    if (checked) {
      if (!proxies[autoGroupName]) return;
      setApplyingGroup(autoGroupName);
      setError("");
      try {
        const res = await apiFetch<{ selectedNode?: string }>("/api/proxies/apply-group", {
          method: "POST",
          body: JSON.stringify({ group: autoGroupName }),
        });
        setResult(`已启用自动选择：${res.selectedNode || "节点由内核自动选择"}`);
        await fetchProxies();
      } catch (err) {
        setIsAuto(false);
        setError(err instanceof Error ? err.message : "启用自动选择失败");
      } finally {
        setApplyingGroup("");
      }
      return;
    }

    const subGroups = items.map(subGroupName).filter((k) => Boolean(proxies[k]?.all?.length));
    const curAutoNode = String(proxies[autoGroupName]?.now || "").trim();
    const owner = curAutoNode
      ? subGroups.find((k) => (proxies[k]?.all || []).includes(curAutoNode))
      : "";
    const target = owner || (subGroups.includes(selectedGroup) ? selectedGroup : subGroups[0]) || "";
    if (!target) return;
    if (owner && curAutoNode) {
      setSelectedGroup(owner);
      setApplyingGroup(owner);
      setError("");
      try {
        await apiFetch("/api/proxies/select", {
          method: "POST",
          body: JSON.stringify({ group: owner, name: curAutoNode }),
        });
        setResult(`已关闭自动选择，保持当前节点：${curAutoNode}`);
        await fetchProxies();
      } catch (err) {
        setIsAuto(true);
        setError(err instanceof Error ? err.message : "关闭自动选择失败");
      } finally {
        setApplyingGroup("");
      }
    } else {
      await applyGroup(target);
    }
  }

  async function selectNode(nodeName: string) {
    const proxyKey = Object.keys(proxies).find((k) => k.trim().toLowerCase() === "proxy");
    const proxyNow = proxyKey ? String(proxies[proxyKey]?.now || "").trim() : "";
    const alreadyActive =
      isCurrentSelector && nodeName === currentNode && (proxyNow === nodeName || proxyNow === selectedGroup);
    if (!canClickNode || !selectedGroup || alreadyActive || switchingNode) return;
    setSwitchingNode(nodeName);
    setError("");
    try {
      const res = await apiFetch<{ closedConnections?: number }>("/api/proxies/select", {
        method: "POST",
        body: JSON.stringify({ group: selectedGroup, name: nodeName }),
      });
      setResult(
        `已切换节点：${nodeName}${res.closedConnections ? `（已刷新 ${res.closedConnections} 条旧连接）` : ""}`,
      );
      await fetchProxies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换节点失败");
    } finally {
      setSwitchingNode("");
    }
  }

  async function selectScene(group: string, target: string) {
    if (!group || !target || switchingNode) return;
    setSwitchingNode(`${group}:${target}`);
    setError("");
    try {
      const res = await apiFetch<{ closedConnections?: number }>("/api/proxies/select", {
        method: "POST",
        body: JSON.stringify({ group, name: target }),
      });
      setResult(
        `已切换 ${group} → ${target}${res.closedConnections ? `（已刷新 ${res.closedConnections} 条旧连接）` : ""}`,
      );
      await fetchProxies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换场景分组失败");
    } finally {
      setSwitchingNode("");
    }
  }

  function updateDelay(name: string, val: number | null) {
    setDelays((prev) => {
      const next = { ...prev, [name]: val };
      try {
        localStorage.setItem(DELAY_CACHE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    setTestingNodes((prev) => prev.filter((x) => x !== name));
  }

  async function testAllDelays(names: string[]) {
    if (!names.length || testingAll) return;
    const queue = [...new Set(names)];
    setTestingAll(true);
    setTestingNodes(queue);
    setError("");
    async function worker() {
      while (queue.length) {
        const name = queue.shift();
        if (!name) return;
        try {
          const res = await apiFetch<{ delays: Record<string, number | null> }>("/api/proxies/delay", {
            method: "POST",
            body: JSON.stringify({ names: [name] }),
          });
          updateDelay(name, res.delays?.[name] ?? null);
        } catch {
          updateDelay(name, null);
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(6, queue.length) }, () => worker()));
    } finally {
      setTestingAll(false);
      setTestingNodes([]);
    }
  }

  async function pingOne(name: string, ev: React.SyntheticEvent) {
    ev.stopPropagation();
    if (testingNodes.includes(name)) return;
    setTestingNodes((prev) => [...prev, name]);
    try {
      const res = await apiFetch<{ delays: Record<string, number | null> }>("/api/proxies/delay", {
        method: "POST",
        body: JSON.stringify({ names: [name] }),
      });
      updateDelay(name, res.delays?.[name] ?? null);
    } catch {
      updateDelay(name, null);
    }
  }

  function toggleFav(name: string, ev: React.SyntheticEvent) {
    ev.stopPropagation();
    setFavs((prev) => {
      const next = prev.includes(name) ? prev.filter((x) => x !== name) : [name, ...prev];
      try {
        localStorage.setItem(FAV_NODES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  async function deleteSub(item: SubscriptionItem) {
    if (!window.confirm(`删除 ${item.name}？`)) return;
    try {
      await apiFetch(`/api/subscriptions/${item.id}`, { method: "DELETE" });
      setResult(`已删除订阅：${item.name}`);
      reload();
      openAction(updateSubscriptionAction());
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除订阅失败");
    }
  }

  function delayClass(val: number | null | undefined) {
    if (val === undefined) return "is-muted";
    if (val === null || val > 600) return "is-bad";
    if (val > 300) return "is-warn";
    return "is-good";
  }

  function nodeProto(name: string) {
    const entry = proxies[name];
    return `${entry?.type || "代理节点"}${entry?.udp ? " udp" : ""}`;
  }

  function locateActiveNode() {
    const el = document.querySelector(".bp-node-card.is-active");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("is-flash");
      window.setTimeout(() => el.classList.remove("is-flash"), 1100);
    }
  }

  return (
    <section className="bp-subscription-page bp-subscription-layout">
      <header className="bp-app-topbar bp-subscription-header">
        <h1>节点管理</h1>
        <button
          type="button"
          className="bp-subscription-current bp-current-locator"
          aria-live="polite"
          title="点击定位当前节点"
          onClick={locateActiveNode}
        >
          <strong>{headerGroupTitle}</strong>
          <span>/</span>
          <span className="bp-node-name">{currentNode ? formatNodeLabel(currentNode) : "未选择节点"}</span>
        </button>
        <ActionMenuSheet
          title="订阅操作"
          items={[
            { label: "添加订阅", icon: Plus, onSelect: openAdd },
            { label: "更新全部订阅", icon: RefreshCw, onSelect: () => openAction(updateSubscriptionAction()) },
            { label: "刷新节点列表", icon: Activity, onSelect: () => void fetchProxies() },
          ]}
        >
          <Button size="icon" variant="ghost" aria-label="订阅操作菜单" title="订阅操作菜单">
            <Ellipsis className="size-6" strokeWidth={1.8} />
          </Button>
        </ActionMenuSheet>
      </header>

      {error ? (
        <div className="mt-3">
          <ErrorBanner message={error} />
        </div>
      ) : null}

      <div className="bp-subscription-plans-frame">
        <div className="bp-subscription-plans subscription-scroll flex min-w-0 gap-4 overflow-x-auto pb-2 snap-x snap-mandatory">
          {items.map((item) => {
            const gName = subGroupName(item);
            const active = !isAuto && selectedGroup === gName;
            const usage = subscriptionUsage(item);
            const subNodes = proxies[gName]?.all || [];
            const okCnt = subNodes.filter((n) => typeof delays[n] === "number" && (delays[n] as number) > 0).length;
            const tested = subNodes.some((n) => delays[n] !== undefined);

            return (
              <Card
                key={item.id}
                className={cn(
                  "bp-subscription-plan snap-start",
                  active && "is-active",
                  !item.enabled && "is-disabled",
                  applyingGroup === gName && "is-loading",
                )}
                role="button"
                tabIndex={item.enabled ? 0 : -1}
                aria-disabled={!item.enabled}
                onClick={(ev) => {
                  if ((ev.target as HTMLElement).closest("[data-card-action]")) return;
                  if (item.enabled) void applyGroup(gName);
                }}
                onKeyDown={(ev) => {
                  if ((ev.target as HTMLElement).closest("[data-card-action]")) return;
                  if (item.enabled && (ev.key === "Enter" || ev.key === " ")) {
                    ev.preventDefault();
                    void applyGroup(gName);
                  }
                }}
              >
                <CardContent className="flex min-h-[130px] flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="truncate text-[18px] font-bold leading-none">{item.name}</h2>
                      <p
                        className="mt-1.5 flex items-center gap-1.5 truncate text-[11px] leading-tight opacity-70"
                        title={formatExactTime(item.updatedAt)}
                      >
                        <span>{formatTimeAgo(item.updatedAt)}</span>
                        {subNodes.length ? (
                          <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[10px] font-medium">
                            {tested ? `${okCnt}/${subNodes.length} 可用` : `${subNodes.length} 节点`}
                          </span>
                        ) : null}
                      </p>
                    </div>
                    <div
                      data-card-action
                      className="flex shrink-0 items-center gap-1"
                      onPointerDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => ev.stopPropagation()}
                    >
                      <Button
                        size="icon"
                        variant="ghost"
                        className="bp-subscription-card-action"
                        aria-label={`刷新${item.name}`}
                        title={`刷新${item.name}`}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          openAction(updateSubscriptionAction(item.name, item.id));
                        }}
                      >
                        <RefreshCw className="size-3.5" />
                      </Button>
                      <ActionMenuSheet
                        title={item.name}
                        items={[
                          { label: "编辑", icon: Pencil, onSelect: () => setEditing(item) },
                          {
                            label: item.enabled ? "停用" : "启用",
                            icon: Power,
                            onSelect: () => {
                              void apiFetch(`/api/subscriptions/${item.id}/toggle`, {
                                method: "POST",
                                body: "{}",
                              }).then(() => {
                                reload();
                                openAction(
                                  item.enabled
                                    ? updateSubscriptionAction()
                                    : updateSubscriptionAction(item.name, item.id),
                                );
                              });
                            },
                          },
                          { label: "删除", icon: Trash2, destructive: true, onSelect: () => void deleteSub(item) },
                        ]}
                      >
                        <Button
                          size="icon"
                          variant="ghost"
                          className="bp-subscription-card-action"
                          aria-label={`${item.name}更多操作`}
                          title="更多操作"
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          <Ellipsis className="size-3.5" />
                        </Button>
                      </ActionMenuSheet>
                    </div>
                  </div>
                  <div className="mt-auto grid gap-1.5">
                    <div className="flex items-end justify-between gap-4">
                      <p className="truncate text-xs">{usage.usage}</p>
                      <p className="max-w-[52%] truncate text-right text-xs opacity-55">
                        {item.enabled ? usage.expiry : "不可用"}
                      </p>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-black/20">
                      <div
                        className="h-full rounded-full bg-black/25 transition-all"
                        style={{ width: `${usage.percent}%` }}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}

          <button type="button" className="bp-add-sub-card snap-start" onClick={openAdd}>
            <span className="bp-add-sub-icon">
              <Plus className="size-5" />
            </span>
            <span className="text-sm font-medium">添加订阅</span>
            <span className="text-xs text-white/45">支持机场链接或单节点</span>
          </button>

          {!items.length ? (
            <Card className="min-w-full">
              <CardContent className="p-8 text-center text-sm text-muted-foreground">暂无订阅</CardContent>
            </Card>
          ) : null}
        </div>
      </div>

      <div className="bp-subscription-nodes px-4 sm:px-6">
        <div className="bp-node-toolbar">
          <div className="bp-subscription-auto flex flex-wrap items-center gap-2">
            <span>自动选择</span>
            <Switch
              pressed={isAuto}
              onPressedChange={(val) => void toggleAuto(val)}
              disabled={Boolean(applyingGroup)}
              aria-label="自动选择节点"
            />
            {applyingGroup === autoGroupName ? <Loader2 className="size-4 animate-spin text-primary" /> : null}
            <span
              className={cn(
                "bp-mode-badge",
                isAuto ? "is-global-auto" : isCurrentSelector ? "is-manual" : "is-region-auto",
              )}
            >
              {isAuto
                ? "全局自动择优"
                : isCurrentSelector
                  ? "手动固定节点"
                  : "地区自动择优 · 点节点可手动固定"}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              title="检测当前出口与解锁"
              aria-label="检测当前出口与解锁"
              onClick={openEgressCheck}
            >
              <Globe className="size-5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              title="节点下载测速"
              aria-label="节点下载测速"
              onClick={() =>
                openAction({
                  open: true,
                  action: "speed-test",
                  title: "节点下载测速",
                  description: "经本机专用代理入口下载测试当前选中节点的速度。",
                  confirmText: "开始测速",
                })
              }
            >
              <Zap className="size-5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              busy={testingAll}
              disabled={!rawNodes.length || testingAll}
              title="测试当前节点延迟"
              aria-label="测试当前节点延迟"
              onClick={() => void testAllDelays(rawNodes)}
            >
              {testingAll ? null : <Activity className="size-5" />}
            </Button>
          </div>
        </div>

        {regionGroups.length > 0 || sceneGroups.length > 0 ? (
          <div className="bp-group-bar">
            {regionGroups.length > 0 ? (
              <div className="bp-group-section">
                <span className="bp-group-label">默认出口地区</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {regionGroups.map((g) => {
                    const active = !isAuto && selectedGroup === g;
                    return (
                      <button
                        key={g}
                        type="button"
                        disabled={Boolean(applyingGroup)}
                        onClick={() => void applyGroup(g)}
                        className={cn(
                          "bp-region-pill inline-flex items-center rounded-full px-3 py-1 text-xs font-medium transition-all",
                          active && "is-active",
                        )}
                      >
                        {g}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {sceneGroups.length > 0 ? (
              <div className="bp-group-section">
                <span className="bp-group-label">场景专属出口</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sceneGroups.map((g) => {
                    const opts = proxies[g]?.all || [];
                    const nowVal = proxies[g]?.now || opts[0] || "";
                    return (
                      <div
                        key={g}
                        className="bp-scene-pill flex items-center gap-1.5 rounded-full py-0.5 pl-3 pr-1 text-xs text-white/85"
                      >
                        <span>{g}</span>
                        <Select
                          value={nowVal}
                          disabled={Boolean(switchingNode)}
                          onValueChange={(v) => void selectScene(g, v)}
                        >
                          <SelectTrigger
                            className="h-6 w-auto min-w-[116px] max-w-[220px] border-0 bg-black/35 px-2 text-xs text-white"
                            aria-label={`${g} 出口分组`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {opts.map((opt) => (
                              <SelectItem key={opt} value={opt}>
                                {formatNodeLabel(opt)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="bp-node-filters">
          <Input
            data-node-search="1"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={rawNodes.length ? `筛选节点（共 ${filteredNodes.length}/${rawNodes.length} 个）` : "筛选节点"}
            aria-label="筛选节点"
          />
          <button
            type="button"
            className={cn("bp-avail-toggle", onlyAvail && "is-active")}
            aria-pressed={onlyAvail}
            title="隐藏测速超时的节点"
            onClick={() => setOnlyAvail((v) => !v)}
          >
            {badCount > 0 ? `仅看可用 (-${badCount})` : "仅看可用"}
          </button>
          <Select value={sortBy} onValueChange={(v) => setSortBy(v as "default" | "delay" | "name")}>
            <SelectTrigger className="min-w-0" aria-label="节点排序">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">默认排序</SelectItem>
              <SelectItem value="delay">延迟从低到高</SelectItem>
              <SelectItem value="name">名称排序</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="bp-node-grid grid gap-2.5">
          {filteredNodes.map((node) => {
            const active = node === currentNode;
            const delay = Object.prototype.hasOwnProperty.call(delays, node) ? delays[node] : undefined;
            const pinging = testingNodes.includes(node);
            const isRegionAuto = !isAuto && !isCurrentSelector;
            const isFav = favs.includes(node);

            return (
              <button
                key={node}
                type="button"
                className={cn(
                  "bp-node-card",
                  active && "is-active",
                  !canClickNode && "is-auto",
                  switchingNode === node && "is-switching",
                )}
                disabled={!canClickNode || switchingNode === node}
                title={
                  canClickNode
                    ? isRegionAuto
                      ? "点击手动固定为此节点"
                      : "点击切换到此节点"
                    : "全局自动选择中"
                }
                onClick={() => void selectNode(node)}
              >
                <span className="min-w-0 flex-1 text-left">
                  <span className="bp-node-name block truncate text-[14px] font-medium leading-6">
                    {formatNodeLabel(node)}
                  </span>
                  <span className="mt-0.5 block text-xs text-white/40">{nodeProto(node)}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {switchingNode === node ? (
                    <Loader2 className="size-4 animate-spin text-primary" />
                  ) : active ? (
                    <Badge variant="success" className="border-0 text-xs font-medium">
                      {isRegionAuto ? "当前择优" : "当前"}
                    </Badge>
                  ) : null}
                  <span
                    role="button"
                    tabIndex={0}
                    className={cn("bp-star-btn", isFav && "is-fav")}
                    title={isFav ? "取消收藏置顶" : "收藏并置顶"}
                    onClick={(ev) => toggleFav(node, ev)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        toggleFav(node, ev);
                      }
                    }}
                  >
                    {isFav ? "★" : "☆"}
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    className={cn("bp-node-delay bp-delay-ping text-sm", delayClass(delay))}
                    title="点击单测此节点延迟"
                    onClick={(ev) => void pingOne(node, ev)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        void pingOne(node, ev);
                      }
                    }}
                  >
                    {pinging ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : delay === null ? (
                      "超时"
                    ) : delay === undefined || delay <= 0 ? (
                      "测速"
                    ) : (
                      `${delay} ms`
                    )}
                  </span>
                </span>
              </button>
            );
          })}

          {!loading && !rawNodes.length ? (
            <div className="col-span-full rounded-2xl bg-muted/50 p-8 text-center text-sm text-muted-foreground">
              暂无可用节点
            </div>
          ) : null}
          {loading && !rawNodes.length ? (
            <div className="col-span-full flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              正在读取节点
            </div>
          ) : null}
          {!loading && rawNodes.length > 0 && !filteredNodes.length ? (
            <div className="col-span-full rounded-2xl bg-muted/50 p-8 text-center text-sm text-muted-foreground">
              没有匹配的节点
            </div>
          ) : null}
        </div>
      </div>

      {editing ? (
        <SubscriptionFormDialog
          item={editing}
          onClose={() => setEditing(null)}
          reload={reload}
          setResult={setResult}
          openAction={openAction}
        />
      ) : null}
    </section>
  );
}
