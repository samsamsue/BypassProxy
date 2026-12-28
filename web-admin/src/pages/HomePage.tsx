import { Activity, ChevronRight, MonitorSmartphone, ShieldAlert, Stethoscope, Wrench } from "lucide-react";
import { cn } from "@/lib";
import { Button } from "@/components/ui/button";
import { FunctionTile } from "@/components/AppShell";
import { formatBytes, formatNodeLabel, formatRate } from "@/api";
import type { ActionDialogState, SubscriptionItem, SystemStatus } from "@/types";

export function HomePage({
  status,
  subscriptions,
  openConnections,
  openSubscriptions,
  openDevices,
  openSettings,
  openAction,
  onCycleMode,
}: {
  status: SystemStatus | null;
  subscriptions: SubscriptionItem[];
  openConnections: () => void;
  openSubscriptions: () => void;
  openDevices: () => void;
  openSettings: () => void;
  openAction: (action: ActionDialogState) => void;
  onCycleMode: () => void;
}) {
  const kv = status?.kernelVersion || "";
  const kn = status?.kernel || status?.services.kernel || "读取中";
  const pm = status?.failOpen
    ? "应急直连"
    : status?.proxyMode === "global"
      ? "全局"
      : status?.proxyMode === "direct"
        ? "直连"
        : "规则";

  const stats = [
    { label: "代理内核", value: kn, sub: kv || "点击管理", onClick: openSettings },
    { label: "代理模式", value: pm, sub: "点击切换模式", onClick: onCycleMode },
    { label: "可用节点", value: `${status?.nodeCount ?? 0}`, sub: "切换与测速", onClick: openSubscriptions },
    { label: "订阅源", value: `${subscriptions.length}`, sub: "管理订阅", onClick: openSubscriptions },
  ];

  const d = status?.trafficSummary;
  const ex = status?.activeExit;
  const mLabel =
    ex?.activeMode === "global-auto"
      ? "全局自动"
      : ex?.activeMode === "region-auto"
        ? "地区择优"
        : "手动固定";
  const mCls =
    ex?.activeMode === "global-auto"
      ? "is-global-auto"
      : ex?.activeMode === "region-auto"
        ? "is-region-auto"
        : "is-manual";

  const pBytes = d?.todayProxyBytes || 0;
  const dBytes = d?.todayDirectBytes || 0;
  const tot = pBytes + dBytes || 1;
  const pPct = Math.round((pBytes / tot) * 100);
  const dPct = 100 - pPct;
  const ringR = 23;
  const ringC = 2 * Math.PI * ringR;
  const ringGap = 8.5;
  const ringUsable = ringC - 2 * ringGap;
  const hasBothTraffic = pBytes > 0 && dBytes > 0;
  const proxyArc = hasBothTraffic
    ? Math.max(4, Math.min(ringUsable - 4, (pBytes / tot) * ringUsable))
    : pBytes > 0
      ? ringC
      : 0;
  const directArc = hasBothTraffic
    ? Math.max(4, ringUsable - proxyArc)
    : dBytes > 0
      ? ringC
      : 0;

  return (
    <section className="bp-home-summary">
      {status?.failOpen ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-sm text-amber-200">
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 shrink-0 text-amber-400" />
            <span>当前处于应急直连模式（Fail-Open），代理转发已旁路以保障正常上网。</span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              openAction({
                open: true,
                action: "recover-failopen",
                title: "恢复旁路由接管",
                description: "退出应急直连模式并恢复 TUN 代理转发。",
                confirmText: "立即恢复",
              })
            }
          >
            恢复接管
          </Button>
        </div>
      ) : null}

      {ex?.activeNode ? (
        <button type="button" className="bp-home-exit-bar" onClick={openSubscriptions}>
          <div className="min-w-0 flex-1 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn("bp-mode-badge", mCls)}>{mLabel}</span>
              {ex.activeGroup ? <span className="text-xs text-white/55">{ex.activeGroup}</span> : null}
            </div>
            <p className="bp-node-name mt-1.5 truncate text-sm font-medium text-white">
              {formatNodeLabel(ex.activeNode)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-xs text-white/55">
            <span>切换节点</span>
            <ChevronRight className="size-4 text-primary" />
          </div>
        </button>
      ) : null}

      <div className="bp-home-summary-heading">
        <h2>运行概览</h2>
        <span>
          {d
            ? `今日 ${formatBytes(d.todayBytes)} · ↑ ${formatRate(d.totalUpBps)} ↓ ${formatRate(d.totalDownBps)}`
            : "状态自动刷新"}
        </span>
      </div>

      {d && pBytes + dBytes > 0 ? (
        <button
          type="button"
          className="bp-traffic-split-card"
          onClick={openConnections}
          title="点击查看活动连接与设备流量"
        >
          <div className="relative flex size-[62px] shrink-0 items-center justify-center">
            <svg viewBox="0 0 64 64" className="size-full -rotate-90" aria-hidden="true">
              <circle
                cx="32"
                cy="32"
                r={ringR}
                fill="none"
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="5.5"
              />
              {directArc > 0 ? (
                <circle
                  cx="32"
                  cy="32"
                  r={ringR}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="5.5"
                  strokeLinecap={hasBothTraffic ? "round" : "butt"}
                  strokeDasharray={`${directArc} ${ringC}`}
                  strokeDashoffset={hasBothTraffic ? -(proxyArc + ringGap) : 0}
                />
              ) : null}
              {proxyArc > 0 ? (
                <circle
                  cx="32"
                  cy="32"
                  r={ringR}
                  fill="none"
                  stroke="#40ff00"
                  strokeWidth="5.5"
                  strokeLinecap={hasBothTraffic ? "round" : "butt"}
                  strokeDasharray={`${proxyArc} ${ringC}`}
                  strokeDashoffset={0}
                />
              ) : null}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center leading-none">
              <span className="text-[12px] font-semibold text-white">{pPct}%</span>
              <span className="mt-0.5 text-[9px] text-white/45">代理</span>
            </div>
          </div>

          <div className="grid min-w-0 flex-1 grid-cols-2 gap-3 text-left">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] text-white/55">
                <span className="size-2 shrink-0 rounded-full bg-[#40ff00] shadow-[0_0_8px_rgba(64,255,0,0.6)]" />
                <span>代理流量</span>
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <strong className="truncate text-[15px] font-semibold text-white">
                  {formatBytes(pBytes)}
                </strong>
                <span className="rounded bg-[#40ff00]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#8bff5c]">
                  {pPct}%
                </span>
              </div>
            </div>

            <div className="min-w-0 border-l border-white/[0.08] pl-3">
              <div className="flex items-center gap-1.5 text-[11px] text-white/55">
                <span className="size-2 shrink-0 rounded-full bg-[#38bdf8] shadow-[0_0_8px_rgba(56,189,248,0.55)]" />
                <span>直连流量</span>
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <strong className="truncate text-[15px] font-semibold text-white">
                  {formatBytes(dBytes)}
                </strong>
                <span className="rounded bg-sky-400/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                  {dPct}%
                </span>
              </div>
            </div>
          </div>

          <ChevronRight className="size-4 shrink-0 text-white/30" />
        </button>
      ) : null}

      <div className="bp-home-stats">
        {stats.map((u) => (
          <button
            key={u.label}
            type="button"
            className="bp-home-stat bp-home-stat-btn"
            onClick={u.onClick}
          >
            <span>{u.label}</span>
            <strong>{u.value}</strong>
            <em>{u.sub}</em>
          </button>
        ))}
      </div>

      <div className="bp-home-actions" aria-label="常用操作">
        <FunctionTile title="活动连接" icon={Activity} onClick={openConnections} />
        <FunctionTile title="设备管理" icon={MonitorSmartphone} onClick={openDevices} />
        <FunctionTile
          title="网络诊断"
          icon={Stethoscope}
          onClick={() =>
            openAction({
              open: true,
              action: "diagnose-network",
              title: "网络诊断",
              description: "检查服务、DNS、转发、订阅节点等常见问题。",
              confirmText: "开始诊断",
            })
          }
        />
        <FunctionTile
          title="一键修复"
          icon={Wrench}
          onClick={() =>
            openAction({
              open: true,
              action: "repair",
              title: "一键修复",
              description: "修复配置、服务和转发状态。",
              confirmText: "开始修复",
            })
          }
        />
      </div>
    </section>
  );
}
