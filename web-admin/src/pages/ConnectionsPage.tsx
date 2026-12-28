import * as React from "react";
import { RefreshCw, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorBanner, LoadingInline, PageOrDialog } from "@/components/AppShell";
import { apiFetch, formatBytes, formatNodeLabel, formatRate } from "@/api";
import type { ClashConnection, DeviceTrafficItem } from "@/types";

export function ConnectionsPage({
  onClose,
  deviceAliases,
  onRulesApplied,
}: {
  onClose: () => void;
  deviceAliases?: Record<string, string>;
  onRulesApplied?: () => void;
}) {
  const [tab, setTab] = React.useState<"conns" | "devices">("conns");
  const [conns, setConns] = React.useState<ClashConnection[]>([]);
  const [devices, setDevices] = React.useState<DeviceTrafficItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [query, setQuery] = React.useState("");
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const [cRes, dRes] = await Promise.all([
        apiFetch<{ connections?: ClashConnection[] }>("/api/connections"),
        apiFetch<{ devices?: DeviceTrafficItem[] }>("/api/traffic/devices"),
      ]);
      setConns(cRes.connections || []);
      setDevices(dRes.devices || []);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取活动连接失败");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 3500);
    return () => window.clearInterval(id);
  }, [load]);

  async function closeOne(id: string) {
    try {
      await apiFetch("/api/connections/close", { method: "POST", body: JSON.stringify({ id }) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "断开连接失败");
    }
  }

  async function closeAll() {
    if (!window.confirm("断开所有当前活动连接？")) return;
    setBusy(true);
    try {
      await apiFetch("/api/connections/close-all", { method: "POST", body: "{}" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "全部断开失败");
    } finally {
      setBusy(false);
    }
  }

  async function quickRule(target: string, mode: "direct" | "proxy") {
    if (!target) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/custom-rules/quick-add", {
        method: "POST",
        body: JSON.stringify({ target, mode, apply: true }),
      });
      setNotice(res.message || "规则已生效");
      onRulesApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加规则失败");
    } finally {
      setBusy(false);
    }
  }

  const filtered = conns.filter((c) => {
    if (!query.trim()) return true;
    const k = query.trim().toLowerCase();
    const host = c.metadata?.host || c.metadata?.destinationIP || "";
    const src = c.metadata?.sourceIP || "";
    const alias = deviceAliases?.[src] || "";
    const chain = (c.chains || []).join(" ");
    return (
      host.toLowerCase().includes(k) ||
      src.toLowerCase().includes(k) ||
      alias.toLowerCase().includes(k) ||
      chain.toLowerCase().includes(k)
    );
  });

  return (
    <PageOrDialog
      page
      wide
      title="活动连接与流量"
      description="实时查看旁路由连接详情与单设备今日流量排行。"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={() => void load()}>
            <RefreshCw className="size-4" />
            刷新
          </Button>
          <Button variant="destructive" busy={busy} disabled={busy} onClick={() => void closeAll()}>
            <Trash2 className="size-4" />
            断开全部连接
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {error ? <ErrorBanner message={error} /> : null}
        {notice ? (
          <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
            {notice}
          </div>
        ) : null}

        <Tabs>
          <TabsList className="grid-cols-2 sm:grid-cols-2">
            <TabsTrigger active={tab === "conns"} onClick={() => setTab("conns")}>
              实时连接 ({conns.length})
            </TabsTrigger>
            <TabsTrigger active={tab === "devices"} onClick={() => setTab("devices")}>
              设备流量排行 ({devices.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent active={tab === "conns"}>
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选域名、设备 IP/备注或代理链..."
            />
            {loading ? (
              <LoadingInline text="正在读取连接..." />
            ) : filtered.length ? (
              <div className="grid gap-2">
                {filtered.map((c) => {
                  const dst = c.metadata?.host || c.metadata?.destinationIP || "未知目标";
                  const port = c.metadata?.destinationPort ? `:${c.metadata.destinationPort}` : "";
                  const src = c.metadata?.sourceIP || "";
                  const dev = deviceAliases?.[src] || src;
                  const chain = (c.chains || []).slice().reverse().join(" → ");
                  return (
                    <div
                      key={c.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-card/80 px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-sm font-medium text-white">
                          <span className="truncate">
                            {dst}
                            {port}
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            {(c.metadata?.network || "tcp").toUpperCase()}
                          </Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-white/50">
                          <span>{dev || "本机"}</span>
                          <span>·</span>
                          <span className="bp-node-name text-primary">{formatNodeLabel(chain || "-")}</span>
                          <span>·</span>
                          <span>
                            ↑ {formatBytes(c.upload)} / ↓ {formatBytes(c.download)}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className="bp-log-btn"
                          disabled={busy}
                          onClick={() => void quickRule(dst, "direct")}
                        >
                          直连
                        </button>
                        <button
                          type="button"
                          className="bp-log-btn is-proxy"
                          disabled={busy}
                          onClick={() => void quickRule(dst, "proxy")}
                        >
                          代理
                        </button>
                        <Button size="icon" variant="ghost" className="size-7" onClick={() => void closeOne(c.id)}>
                          <X className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl bg-muted/40 p-8 text-center text-sm text-muted-foreground">
                暂无活动连接
              </div>
            )}
          </TabsContent>

          <TabsContent active={tab === "devices"}>
            {devices.length ? (
              <div className="grid gap-2">
                {devices.map((d) => {
                  const pct = d.totalBytes > 0 ? Math.round((d.proxyBytes / d.totalBytes) * 100) : 0;
                  const directPct = d.totalBytes > 0 ? 100 - pct : 0;
                  const conns = d.activeConns ?? d.activeConnections ?? 0;
                  return (
                    <div key={d.ip} className="rounded-xl border border-white/10 bg-card/80 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-white">
                            {d.alias || d.ip}
                            {d.alias ? (
                              <span className="ml-2 font-mono text-xs font-normal text-white/45">{d.ip}</span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-xs text-white/50">
                            活跃 {conns} 连接 · ↑ {formatRate(d.upBps)} ↓ {formatRate(d.downBps)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-sm font-semibold text-white">{formatBytes(d.totalBytes)}</div>
                          <div className="text-[11px] text-white/45">今日总计</div>
                        </div>
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2.5 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#40ff00]/10 px-2 py-1 text-[#8bff5c]">
                          <span className="size-1.5 rounded-full bg-[#40ff00]" />
                          代理 {formatBytes(d.proxyBytes)} ({pct}%)
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-400/10 px-2 py-1 text-sky-300">
                          <span className="size-1.5 rounded-full bg-[#38bdf8]" />
                          直连 {formatBytes(d.directBytes)} ({directPct}%)
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl bg-muted/40 p-8 text-center text-sm text-muted-foreground">
                今日暂无设备流量统计
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </PageOrDialog>
  );
}
