import { Loader2, MonitorSmartphone } from "lucide-react";
import { cn } from "@/lib";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatNodeLabel, formatRate } from "@/api";
import type { ProxyMode, SystemStatus } from "@/types";

export function HomeHeader({
  proxyMode,
  modeBusy,
  onModeChange,
  status,
}: {
  proxyMode: ProxyMode;
  modeBusy: boolean;
  onModeChange: (mode: ProxyMode) => void;
  status: SystemStatus | null;
}) {
  const modes: Array<{ value: ProxyMode; label: string }> = [
    { value: "rule", label: "规则" },
    { value: "global", label: "全局" },
    { value: "direct", label: "直连" },
  ];
  const failOpen = Boolean(status?.failOpen);
  const tunOn = status?.tunEnabled !== false;
  const kernel = status?.kernel || "mihomo";
  const kv = status?.kernelVersion || "";

  return (
    <header className="bp-hero-header flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 pt-5 pb-3 sm:px-6 sm:pt-6">
      <div className="min-w-0">
        <h1 className="bp-hero-mobile-brand text-2xl font-bold leading-none tracking-tight text-primary">
          BypassProxy
        </h1>
        <div className="bp-hero-desktop-status">
          <span className={cn("bp-live-dot", failOpen && "is-warn")} />
          <span className="text-sm font-semibold text-white">
            {failOpen
              ? "应急直连保护中 (Fail-Open)"
              : tunOn
                ? "旁路由透明代理运行中"
                : "代理服务运行中（仅端口代理）"}
          </span>
          <span className="bp-row-badge">
            {kernel}
            {kv ? ` ${kv}` : ""}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {modeBusy ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
        <ToggleGroup
          type="single"
          value={proxyMode}
          disabled={modeBusy}
          size="sm"
          aria-label="代理模式"
          className="rounded-full border border-white/10 bg-black/50 p-1"
          onValueChange={(val) => val && onModeChange(val as ProxyMode)}
        >
          {modes.map((m) => (
            <ToggleGroupItem
              key={m.value}
              value={m.value}
              aria-label={m.label}
              className="h-8 min-w-12 rounded-full px-3 text-xs font-medium text-white/80 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground sm:h-9 sm:min-w-16 sm:px-4 sm:text-sm"
            >
              {m.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </header>
  );
}

export function FlowTopology({
  status,
  openDevices,
  openConnections,
  openSubscriptions,
  openRules,
}: {
  status: SystemStatus | null;
  openDevices: () => void;
  openConnections: () => void;
  openSubscriptions: () => void;
  openRules: () => void;
}) {
  const pm = status?.proxyMode || "rule";
  const failOpen = Boolean(status?.failOpen);
  const tunOn = status?.tunEnabled !== false;
  const kernel = status?.kernel || "mihomo";
  const kv = status?.kernelVersion || "";
  const devs = status?.lanDevices || [];
  const aliases = status?.deviceAliases || {};
  const ts = status?.trafficSummary;
  const ex = status?.activeExit;

  const pBytes = ts?.todayProxyBytes || 0;
  const dBytes = ts?.todayDirectBytes || 0;
  const total = pBytes + dBytes || 1;
  const pPct = pBytes + dBytes > 0 ? Math.round((pBytes / total) * 100) : 0;
  const dPct = pBytes + dBytes > 0 ? 100 - pPct : 0;

  const proxyActive = !failOpen && pm !== "direct";
  const directActive = failOpen || pm !== "global";
  const modeTag =
    ex?.activeMode === "global-auto"
      ? "全局自动"
      : ex?.activeMode === "region-auto"
        ? "地区择优"
        : "手动固定";

  const topDevs = devs.slice(0, 3).map((ip) => aliases[ip] || ip.split(".").slice(-2).join("."));

  return (
    <div className="bp-flow-shell">
      <button type="button" className="bp-flow-card bp-flow-lan" onClick={openDevices}>
        <div className="bp-flow-head">
          <span className="bp-flow-icon">
            <MonitorSmartphone className="size-4" />
          </span>
          <span className="bp-flow-title">局域网终端</span>
          <span className="bp-row-badge">{devs.length} 台</span>
        </div>
        <div className="bp-flow-chips">
          {topDevs.length ? (
            <>
              {topDevs.map((name) => (
                <span key={name} className="bp-dev-chip">
                  {name}
                </span>
              ))}
              {devs.length > 3 ? <span className="bp-dev-chip is-more">+{devs.length - 3}</span> : null}
            </>
          ) : (
            <span className="text-xs text-white/40">自动探测局域网设备</span>
          )}
        </div>
        <div className="bp-flow-foot">
          {ts ? `活跃连接 ${ts.activeConnections ?? 0} 条 · 点击管理设备` : "点击管理设备与策略"}
        </div>
      </button>

      <div className="bp-flow-link" aria-hidden="true">
        <svg viewBox="0 0 64 24" preserveAspectRatio="none" className="bp-flow-svg-line">
          <path d="M2 12 H62" className="bp-beam-bg" />
          <path d="M2 12 H62" className={cn("bp-beam-fg", failOpen ? "is-warn" : "is-live")} />
        </svg>
      </div>

      <button
        type="button"
        className={cn("bp-flow-card bp-flow-core", failOpen && "is-warn")}
        onClick={openConnections}
      >
        <div className="bp-flow-head">
          <span className={cn("bp-live-dot", failOpen && "is-warn")} />
          <span className="bp-flow-title">BypassProxy</span>
          <span className="bp-row-badge">{tunOn ? "TUN" : "PORT"}</span>
        </div>
        <div className="bp-flow-rates">
          <div>
            <span>上行</span>
            <strong>{ts ? formatRate(ts.totalUpBps) : "0 B/s"}</strong>
          </div>
          <div>
            <span>下行</span>
            <strong className="text-primary">{ts ? formatRate(ts.totalDownBps) : "0 B/s"}</strong>
          </div>
        </div>
        <div className="bp-flow-foot">
          {kernel}
          {kv ? ` ${kv}` : ""} · 点击查看活动连接
        </div>
      </button>

      <div className="bp-flow-split" aria-hidden="true">
        <svg viewBox="0 0 64 120" preserveAspectRatio="none" className="bp-flow-svg-split">
          <path d="M2 60 C28 60, 34 28, 62 28" className="bp-beam-bg" />
          <path
            d="M2 60 C28 60, 34 28, 62 28"
            className={cn("bp-beam-fg", proxyActive ? "is-live" : "is-idle")}
          />
          <path d="M2 60 C28 60, 34 92, 62 92" className="bp-beam-bg" />
          <path
            d="M2 60 C28 60, 34 92, 62 92"
            className={cn("bp-beam-fg", directActive ? "is-direct" : "is-idle")}
          />
        </svg>
      </div>

      <div className="bp-flow-outlets">
        <button
          type="button"
          className={cn("bp-flow-outlet", proxyActive ? "is-proxy-on" : "is-idle")}
          onClick={openSubscriptions}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">海外代理 · PROXY</span>
            <span className="bp-row-badge">
              {proxyActive ? (pBytes + dBytes > 0 ? `${pPct}%` : modeTag) : "已旁路"}
            </span>
          </div>
          <p className="bp-node-name mt-1 truncate text-xs text-primary">
            {proxyActive
              ? ex?.activeNode
                ? formatNodeLabel(ex.activeNode)
                : "选择代理节点"
              : failOpen
                ? "应急直连已停用代理"
                : "直连模式已停用代理"}
          </p>
        </button>

        <button
          type="button"
          className={cn("bp-flow-outlet", directActive ? "is-direct-on" : "is-idle")}
          onClick={openRules}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">国内直连 · DIRECT</span>
            <span className="bp-row-badge">
              {directActive ? (pBytes + dBytes > 0 ? `${dPct}%` : "生效中") : "全局停用"}
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-white/55">
            {failOpen ? "全流量直连上游 DNS" : "GEOSITE/GEOIP CN · 局域网直连"}
          </p>
        </button>
      </div>
    </div>
  );
}
