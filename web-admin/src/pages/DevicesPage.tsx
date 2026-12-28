import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorBanner, LoadingInline, PageOrDialog } from "@/components/AppShell";
import { apiFetch } from "@/api";
import type { ActionDialogState } from "@/types";

interface DeviceRow {
  ip: string;
  alias: string;
  policy: string;
}

export function DevicesPage({
  page = false,
  onClose,
  detectedDevices,
  onSaved,
  setResult,
}: {
  page?: boolean;
  onClose: () => void;
  detectedDevices: string[];
  onSaved: () => void;
  setResult: (text: string) => void;
  openAction?: (action: ActionDialogState) => void;
}) {
  const [rows, setRows] = React.useState<DeviceRow[]>([]);
  const [groups, setGroups] = React.useState<string[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let alive = true;
    Promise.all([
      apiFetch<{ aliases?: Record<string, string> }>("/api/device-aliases"),
      apiFetch<{ policies?: Record<string, string>; availableGroups?: string[] }>("/api/device-policies"),
    ])
      .then(([aRes, pRes]) => {
        if (!alive) return;
        const aliases = aRes.aliases || {};
        const policies = pRes.policies || {};
        setGroups(pRes.availableGroups || []);
        const allIps = Array.from(new Set([...detectedDevices, ...Object.keys(aliases), ...Object.keys(policies)]));
        setRows(
          allIps.map((ip) => ({
            ip,
            alias: aliases[ip] || "",
            policy: policies[ip] || "default",
          })),
        );
      })
      .catch((err) => alive && setError(err instanceof Error ? err.message : "读取失败"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [detectedDevices]);

  function updateRow(idx: number, patch: Partial<DeviceRow>) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  async function save(apply: boolean) {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const aliases: Record<string, string> = {};
      const policies: Record<string, string> = {};
      for (const r of rows) {
        const ip = r.ip.trim();
        if (!ip) continue;
        if (r.alias.trim()) aliases[ip] = r.alias.trim();
        if (r.policy && r.policy !== "default") policies[ip] = r.policy;
      }
      await apiFetch("/api/device-aliases", {
        method: "POST",
        body: JSON.stringify({ aliases }),
      });
      const res = await apiFetch<{ message?: string }>("/api/device-policies", {
        method: "POST",
        body: JSON.stringify({ policies, apply }),
      });
      const text = res.message || "设备配置已保存";
      setMsg(text);
      setResult(text);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageOrDialog
      page={page}
      wide
      title="设备管理"
      description="配置终端备注名与专属分流策略（默认规则、整机直连、整机代理或定向到指定策略组）。"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" busy={busy} disabled={busy} onClick={() => void save(false)}>
            仅保存
          </Button>
          <Button busy={busy} disabled={busy} onClick={() => void save(true)}>
            保存并热重载生效
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {error ? <ErrorBanner message={error} /> : null}
        {msg ? (
          <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
            {msg}
          </div>
        ) : null}
        {loading ? (
          <LoadingInline text="正在读取局域网设备..." />
        ) : (
          <>
            {rows.map((row, idx) => (
              <div
                key={`${idx}-${row.ip}`}
                className="grid gap-2 rounded-xl border border-white/10 bg-card/80 p-3 sm:grid-cols-[150px_1fr_170px_auto]"
              >
                <Input
                  value={row.ip}
                  onChange={(e) => updateRow(idx, { ip: e.target.value })}
                  placeholder="192.168.3.x"
                  className="font-mono text-xs"
                />
                <Input
                  value={row.alias}
                  onChange={(e) => updateRow(idx, { alias: e.target.value })}
                  placeholder="设备备注（如：客厅电视 / iPhone）"
                  className="text-xs"
                />
                <Select value={row.policy} onValueChange={(v) => updateRow(idx, { policy: v })}>
                  <SelectTrigger className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">默认分流规则</SelectItem>
                    <SelectItem value="direct">整机直连 (DIRECT)</SelectItem>
                    <SelectItem value="proxy">整机强制代理 (PROXY)</SelectItem>
                    {groups.map((g) => (
                      <SelectItem key={g} value={g}>
                        定向：{g}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-4 text-white/50" />
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              onClick={() => setRows((prev) => [...prev, { ip: "", alias: "", policy: "default" }])}
            >
              <Plus className="size-4" />
              手动添加设备 IP / 网段
            </Button>
          </>
        )}
      </div>
    </PageOrDialog>
  );
}
