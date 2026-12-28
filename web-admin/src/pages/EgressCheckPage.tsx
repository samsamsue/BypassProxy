import * as React from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorBanner, LoadingInline, PageOrDialog } from "@/components/AppShell";
import { apiFetch, formatNodeLabel } from "@/api";
import type { EgressCheckResponse } from "@/types";

export function EgressCheckPage({ page = false, onClose }: { page?: boolean; onClose: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [data, setData] = React.useState<EgressCheckResponse | null>(null);
  const [error, setError] = React.useState("");
  const [scope, setScope] = React.useState<"rule" | "proxy">("rule");

  const runCheck = React.useCallback(async (targetScope: "rule" | "proxy") => {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch<EgressCheckResponse>("/api/proxies/egress-check", {
        method: "POST",
        body: JSON.stringify({ scope: targetScope }),
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "检测失败");
    } finally {
      setBusy(false);
    }
  }, []);

  React.useEffect(() => {
    void runCheck("rule");
  }, [runCheck]);

  function switchScope(next: "rule" | "proxy") {
    setScope(next);
    void runCheck(next);
  }

  return (
    <PageOrDialog
      page={page}
      wide
      title="出口与解锁体检"
      description="探测真实落地 IP、归属地，以及 Gemini / Antigravity (AGY) / AI Studio / ChatGPT / Claude / Grok / 流媒体解锁状态。"
      onClose={onClose}
      footer={
        <Button busy={busy} disabled={busy} onClick={() => void runCheck(scope)}>
          <RefreshCw data-icon="inline-start" className="size-4" />
          重新检测
        </Button>
      }
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            className={cn("bp-region-pill rounded-full px-3 py-1.5 text-xs font-medium", scope === "rule" && "is-active")}
            onClick={() => switchScope("rule")}
          >
            按实际分流测（含 AI/流媒体专属出口）
          </button>
          <button
            type="button"
            disabled={busy}
            className={cn("bp-region-pill rounded-full px-3 py-1.5 text-xs font-medium", scope === "proxy" && "is-active")}
            onClick={() => switchScope("proxy")}
          >
            仅测主出口 (PROXY)
          </button>
        </div>

        {error ? <ErrorBanner message={error} /> : null}
        {busy && !data ? <LoadingInline text="正在探测落地 IP 与 Gemini / AGY / AI / 流媒体解锁..." /> : null}

        {data ? (
          <div className="grid gap-4">
            <div className="rounded-xl border border-white/10 bg-muted/25 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">
                    {data.scope === "proxy" ? "当前主代理出口 (PROXY)" : "当前生效出口概览（按规则分流）"}
                  </div>
                  <div className="bp-node-name mt-1 text-base font-semibold">
                    {data.activeNode ? formatNodeLabel(data.activeNode) : "未知"}
                  </div>
                </div>
                {data.exit.country ? (
                  <Badge variant="success">
                    {data.exit.country}
                    {data.exit.city ? ` · ${data.exit.city}` : ""}
                  </Badge>
                ) : null}
              </div>

              {data.scope === "rule" && (data.aiNode || data.streamNode) ? (
                <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-white/65">
                  {data.aiNode ? (
                    <span>
                      🤖 AI 出口：<strong className="bp-node-name font-medium text-white">{formatNodeLabel(data.aiNode)}</strong>
                    </span>
                  ) : null}
                  {data.streamNode ? (
                    <span>
                      🎬 流媒体出口：<strong className="bp-node-name font-medium text-white">{formatNodeLabel(data.streamNode)}</strong>
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-3 grid gap-2 border-t border-white/10 pt-2.5 text-sm sm:grid-cols-3">
                <div>
                  <span className="text-muted-foreground">主出口 IP：</span>
                  <span className="font-mono">{data.exit.ip || "未获取"}</span>
                </div>
                <div className="truncate sm:col-span-2">
                  <span className="text-muted-foreground">运营商/ASN：</span>
                  <span>{data.exit.org || "-"}</span>
                </div>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.services.map((svc) => (
                <div
                  key={svc.name}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-muted/15 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{svc.name}</div>
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                      {svc.detail}
                      {svc.latencyMs ? ` · ${svc.latencyMs} ms` : ""}
                    </div>
                  </div>
                  <Badge
                    variant={
                      svc.status === "ok" ? "success" : svc.status === "limited" ? "secondary" : "destructive"
                    }
                  >
                    {svc.status === "ok" ? "可用" : svc.status === "limited" ? "受限/仅自制" : "不可用"}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </PageOrDialog>
  );
}
