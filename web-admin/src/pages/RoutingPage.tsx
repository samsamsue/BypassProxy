import * as React from "react";
import { Activity, GitBranch, Globe, MonitorSmartphone, Search, Zap } from "lucide-react";
import { cn } from "@/lib";
import { Input } from "@/components/ui/input";
import { apiFetch, formatBytes, formatNodeLabel, formatRate } from "@/api";
import type { ActionDialogState, RoutingLogItem, SystemStatus } from "@/types";

function LiveLogsPanel({
  deviceAliases,
  onApplied,
}: {
  deviceAliases?: Record<string, string>;
  onApplied?: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<RoutingLogItem[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [autoRefresh, setAutoRefresh] = React.useState(true);
  const [msg, setMsg] = React.useState("");
  const [busy, setBusy] = React.useState("");

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items?: RoutingLogItem[] }>("/api/mihomo-logs?limit=80");
      setItems(res.items || []);
    } catch {
      // ignore transient log fetch failures
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (!open) return;
    void load();
    if (!autoRefresh) return;
    const id = window.setInterval(() => void load(), 3500);
    return () => window.clearInterval(id);
  }, [open, autoRefresh, load]);

  async function quickAdd(dst: string, mode: "direct" | "proxy") {
    if (!dst || busy) return;
    setBusy(`${dst}:${mode}`);
    setMsg("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/custom-rules/quick-add", {
        method: "POST",
        body: JSON.stringify({ target: dst, mode, apply: true }),
      });
      setMsg(res.message || "规则已生效");
      onApplied?.();
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "添加失败");
    } finally {
      setBusy("");
    }
  }

  const filtered = items.filter((x) => {
    if (!query.trim()) return true;
    const k = query.trim().toLowerCase();
    const alias = deviceAliases?.[x.src] || "";
    return (
      x.dst.toLowerCase().includes(k) ||
      x.src.toLowerCase().includes(k) ||
      alias.toLowerCase().includes(k) ||
      x.rule.toLowerCase().includes(k) ||
      x.proxy.toLowerCase().includes(k)
    );
  });

  return (
    <div className="bp-live-logs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-2 text-left text-sm font-semibold text-white"
          onClick={() => setOpen((v) => !v)}
        >
          <span className="bp-brand-dot" />
          <span>实时分流日志</span>
          <span className="text-xs font-normal text-white/45">
            {open ? `(${filtered.length} 条)` : "点击展开查看命中规则并一键加直连/代理"}
          </span>
        </button>
        {open ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={cn("bp-avail-toggle h-7 px-2.5 text-[11px]", autoRefresh && "is-active")}
              onClick={() => setAutoRefresh((v) => !v)}
            >
              {autoRefresh ? "自动刷新中" : "已暂停"}
            </button>
            <button
              type="button"
              className="bp-avail-toggle h-7 px-2.5 text-[11px]"
              disabled={loading}
              onClick={() => void load()}
            >
              刷新
            </button>
          </div>
        ) : null}
      </div>

      {open ? (
        <div className="mt-3 grid gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤域名、设备 IP、规则或出口..."
            className="h-8 text-xs"
          />
          {msg ? (
            <div className="rounded-lg border border-primary/35 bg-primary/10 px-3 py-1.5 text-xs text-primary">
              {msg}
            </div>
          ) : null}
          <div className="bp-log-list">
            {filtered.length ? (
              filtered.map((x, idx) => {
                const dev = deviceAliases?.[x.src] || x.src;
                const isDirect = x.proxy.toUpperCase().includes("DIRECT");
                return (
                  <div key={`${x.time}-${x.dst}-${idx}`} className="bp-log-row">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="font-mono text-white/40">{x.time}</span>
                        <span className="truncate font-medium text-white">{x.dst}</span>
                        {x.port ? <span className="font-mono text-white/35">:{x.port}</span> : null}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-white/45">
                        <span>{dev}</span>
                        <span>·</span>
                        <span>{x.rule}</span>
                        <span>→</span>
                        <span className={cn("bp-node-name", isDirect ? "text-white/75" : "text-primary")}>
                          {formatNodeLabel(x.proxy)}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className="bp-log-btn"
                        disabled={Boolean(busy)}
                        title={`将 ${x.dst} 加入直连`}
                        onClick={() => void quickAdd(x.dst, "direct")}
                      >
                        {busy === `${x.dst}:direct` ? "..." : "直连"}
                      </button>
                      <button
                        type="button"
                        className="bp-log-btn is-proxy"
                        disabled={Boolean(busy)}
                        title={`将 ${x.dst} 加入强制代理`}
                        onClick={() => void quickAdd(x.dst, "proxy")}
                      >
                        {busy === `${x.dst}:proxy` ? "..." : "代理"}
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="p-6 text-center text-xs text-white/45">
                {loading ? "正在读取日志..." : "暂无匹配的分流日志"}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RoutingPage({
  status,
  openConnections,
  openDevices,
  openRules,
  openDiagnose,
  openEgress,
  openAction,
  reload,
}: {
  status: SystemStatus | null;
  openConnections: () => void;
  openDevices: () => void;
  openRules: () => void;
  openDiagnose: () => void;
  openEgress: () => void;
  openAction: (action: ActionDialogState) => void;
  reload: () => void;
}) {
  const ts = status?.trafficSummary;
  const ex = status?.activeExit;
  const devCnt = (status?.lanDevices || []).length;
  const pBytes = ts?.todayProxyBytes || 0;
  const dBytes = ts?.todayDirectBytes || 0;
  const tot = pBytes + dBytes || 1;
  const pPct = Math.round((pBytes / tot) * 100);

  const cards = [
    {
      title: "活动连接与流量",
      desc: "实时连接监控、单设备今日代理/直连排行及断开连接。",
      icon: Activity,
      meta: ts ? `${ts.activeConnections || 0} 条连接` : "实时监控",
      onClick: openConnections,
    },
    {
      title: "设备管理与策略",
      desc: "配置局域网设备备注，为单台设备指定直连、强制代理或专属分组。",
      icon: MonitorSmartphone,
      meta: `${devCnt} 台设备`,
      onClick: openDevices,
    },
    {
      title: "自定义分流规则",
      desc: "管理直连与强制代理域名/IP，自动识别并归类 IP 与 CIDR。",
      icon: GitBranch,
      meta: "优先于默认规则",
      onClick: openRules,
    },
    {
      title: "域名分流测试",
      desc: "输入域名或 IP，实时对比 1053 与上游 DNS 并推演命中路径。",
      icon: Search,
      meta: "DNS 透视",
      onClick: openDiagnose,
    },
  ];

  return (
    <section className="bp-routing-page">
      <header className="bp-app-topbar bp-settings-heading">
        <h1>分流与监控</h1>
      </header>

      <div className="bp-routing-summary">
        <div className="grid grid-cols-3 gap-3">
          <div className="bp-mini-kpi">
            <span>今日总流量</span>
            <strong>{ts ? formatBytes(ts.todayBytes) : "-"}</strong>
          </div>
          <div className="bp-mini-kpi">
            <span>实时速率</span>
            <strong>{ts ? `↓ ${formatRate(ts.totalDownBps)}` : "-"}</strong>
          </div>
          <div className="bp-mini-kpi">
            <span>活跃连接</span>
            <strong>{ts ? `${ts.activeConnections ?? 0}` : "-"}</strong>
          </div>
        </div>

        {pBytes + dBytes > 0 ? (
          <div className="bp-ratio-wrap mt-3">
            <div className="flex items-center justify-between text-[11px] text-white/55">
              <span>
                代理 {formatBytes(pBytes)} ({pPct}%)
              </span>
              <span>
                直连 {formatBytes(dBytes)} ({100 - pPct}%)
              </span>
            </div>
            <div className="bp-ratio-track">
              <div className="bp-ratio-fill" style={{ width: `${pPct}%` }} />
            </div>
          </div>
        ) : null}

        {ex?.activeNode ? (
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-xs text-white/60">
            <span>当前主出口</span>
            <span className="bp-node-name truncate text-primary">{formatNodeLabel(ex.activeNode)}</span>
          </div>
        ) : null}
      </div>

      <div className="bp-routing-grid">
        {cards.map((k) => (
          <button key={k.title} type="button" className="bp-routing-card" onClick={k.onClick}>
            <div className="flex items-center justify-between gap-2">
              <span className="bp-settings-row-icon">
                <k.icon className="size-5" />
              </span>
              <span className="bp-row-badge">{k.meta}</span>
            </div>
            <h3 className="mt-3 text-sm font-semibold text-white">{k.title}</h3>
            <p className="mt-1 text-xs leading-relaxed text-white/50">{k.desc}</p>
          </button>
        ))}
      </div>

      <div className="bp-routing-tools">
        <button type="button" className="bp-tool-chip" onClick={openEgress}>
          <Globe className="size-4 text-primary" />
          <span>出口与解锁体检</span>
        </button>
        <button
          type="button"
          className="bp-tool-chip"
          onClick={() =>
            openAction({
              open: true,
              action: "speed-test",
              title: "节点下载测速",
              description: "经本机专用代理入口下载约 50 MB 测试当前选中节点的速度。",
              confirmText: "开始测速",
            })
          }
        >
          <Zap className="size-4 text-primary" />
          <span>节点下载测速</span>
        </button>
      </div>

      <LiveLogsPanel deviceAliases={status?.deviceAliases} onApplied={reload} />
    </section>
  );
}
