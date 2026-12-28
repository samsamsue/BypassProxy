import { ChevronRight } from "lucide-react";
import { formatBytes } from "@/api";
import { cn } from "@/lib";

export function TrafficSplitCard({
  proxyBytes,
  directBytes,
  onClick,
  compact = false,
  className,
}: {
  proxyBytes: number;
  directBytes: number;
  onClick?: () => void;
  compact?: boolean;
  className?: string;
}) {
  const tot = proxyBytes + directBytes;
  if (tot <= 0) return null;

  const pPct = Math.round((proxyBytes / tot) * 100);
  const dPct = 100 - pPct;
  const ringR = 23;
  const ringC = 2 * Math.PI * ringR;
  const ringGap = 8.5;
  const ringUsable = ringC - 2 * ringGap;
  const hasBoth = proxyBytes > 0 && directBytes > 0;
  const proxyArc = hasBoth
    ? Math.max(4, Math.min(ringUsable - 4, (proxyBytes / tot) * ringUsable))
    : proxyBytes > 0
      ? ringC
      : 0;
  const directArc = hasBoth
    ? Math.max(4, ringUsable - proxyArc)
    : directBytes > 0
      ? ringC
      : 0;

  const inner = (
    <>
      <div
        className={cn(
          "relative flex shrink-0 items-center justify-center",
          compact ? "size-[52px]" : "size-[62px]",
        )}
      >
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
              strokeLinecap={hasBoth ? "round" : "butt"}
              strokeDasharray={`${directArc} ${ringC}`}
              strokeDashoffset={hasBoth ? -(proxyArc + ringGap) : 0}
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
              strokeLinecap={hasBoth ? "round" : "butt"}
              strokeDasharray={`${proxyArc} ${ringC}`}
              strokeDashoffset={0}
            />
          ) : null}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center leading-none">
          <span className={cn("font-semibold text-white", compact ? "text-[11px]" : "text-[12px]")}>
            {pPct}%
          </span>
          <span className="mt-0.5 text-[9px] text-white/45">代理</span>
        </div>
      </div>

      <div className="grid min-w-0 flex-1 grid-cols-2 gap-3 text-left">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] text-white/55">
            <span className="size-2 shrink-0 rounded-full bg-[#40ff00] shadow-[0_0_8px_rgba(64,255,0,0.6)]" />
            <span>代理流量</span>
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-1.5">
            <strong
              className={cn(
                "truncate font-semibold text-white",
                compact ? "text-[13px]" : "text-[15px]",
              )}
            >
              {formatBytes(proxyBytes)}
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
          <div className="mt-1 flex flex-wrap items-baseline gap-1.5">
            <strong
              className={cn(
                "truncate font-semibold text-white",
                compact ? "text-[13px]" : "text-[15px]",
              )}
            >
              {formatBytes(directBytes)}
            </strong>
            <span className="rounded bg-sky-400/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              {dPct}%
            </span>
          </div>
        </div>
      </div>

      {onClick ? <ChevronRight className="size-4 shrink-0 text-white/30" /> : null}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={cn("bp-traffic-split-card", compact && "is-compact", className)}
        onClick={onClick}
        title="点击查看活动连接与设备流量"
      >
        {inner}
      </button>
    );
  }

  return (
    <div className={cn("bp-traffic-split-card is-static", compact && "is-compact", className)}>
      {inner}
    </div>
  );
}
