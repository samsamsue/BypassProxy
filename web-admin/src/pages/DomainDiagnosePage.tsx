import * as React from "react";
import { Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorBanner, PageOrDialog } from "@/components/AppShell";
import { apiFetch } from "@/api";
import type { DomainDiagnoseResponse } from "@/types";

export function DomainDiagnosePage({
  page = false,
  onClose,
  detectedDevices,
  deviceAliases,
  setResult,
}: {
  page?: boolean;
  onClose: () => void;
  detectedDevices: string[];
  deviceAliases?: Record<string, string>;
  setResult: (text: string) => void;
}) {
  const [target, setTarget] = React.useState("");
  const [sourceIp, setSourceIp] = React.useState("none");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [data, setData] = React.useState<DomainDiagnoseResponse | null>(null);

  async function runTest(e?: React.FormEvent) {
    e?.preventDefault();
    if (!target.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch<DomainDiagnoseResponse>("/api/diagnose/domain", {
        method: "POST",
        body: JSON.stringify({
          domain: target.trim(),
          sourceIp: sourceIp === "none" ? "" : sourceIp,
        }),
      });
      setData(res);
      setResult(`域名诊断 ${res.target} → ${res.evaluation.target}（${res.evaluation.rule}）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "诊断失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageOrDialog
      page={page}
      wide
      title="域名分流测试 & DNS 透视"
      description="实时对比路由内置 DNS (1053) 与上游直连 DNS 的解析结果，并推演命中规则与最终出口。"
      onClose={onClose}
    >
      <div className="grid gap-4">
        <form onSubmit={runTest} className="grid gap-2 sm:grid-cols-[1fr_180px_auto]">
          <Input
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="输入域名或 IP（如 gemini.google.com）"
          />
          <Select value={sourceIp} onValueChange={setSourceIp}>
            <SelectTrigger>
              <SelectValue placeholder="模拟来源设备" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">不指定设备</SelectItem>
              {detectedDevices.map((ip) => (
                <SelectItem key={ip} value={ip}>
                  {deviceAliases?.[ip] ? `${deviceAliases[ip]} (${ip})` : ip}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" busy={busy} disabled={!target.trim() || busy}>
            <Search className="size-4" />
            诊断
          </Button>
        </form>

        {error ? <ErrorBanner message={error} /> : null}

        {data ? (
          <div className="grid gap-3">
            <div className="rounded-xl border border-white/10 bg-card/80 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-muted-foreground">最终命中规则</div>
                  <div className="mt-1 text-base font-semibold text-white">{data.evaluation.rule}</div>
                </div>
                <Badge variant={data.evaluation.target === "DIRECT" ? "secondary" : "success"}>
                  {data.evaluation.target}
                </Badge>
              </div>
              <p className="mt-2 text-xs text-white/60">{data.evaluation.reason}</p>
            </div>

            {!data.isIp ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-card/60 p-3.5 text-xs">
                  <div className="font-semibold text-white">内置 DNS ({data.routerDns.server})</div>
                  <div className="mt-1 font-mono text-primary">
                    {data.routerDns.ips.length ? data.routerDns.ips.join(", ") : data.routerDns.error || "无记录"}
                  </div>
                  <div className="mt-1 text-white/45">耗时 {data.routerDns.latencyMs} ms</div>
                </div>
                <div className="rounded-xl border border-white/10 bg-card/60 p-3.5 text-xs">
                  <div className="font-semibold text-white">上游直连 DNS ({data.upstreamDns.server})</div>
                  <div className="mt-1 font-mono text-white/80">
                    {data.upstreamDns.ips.length ? data.upstreamDns.ips.join(", ") : data.upstreamDns.error || "无记录"}
                  </div>
                  <div className="mt-1 text-white/45">耗时 {data.upstreamDns.latencyMs} ms</div>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </PageOrDialog>
  );
}
