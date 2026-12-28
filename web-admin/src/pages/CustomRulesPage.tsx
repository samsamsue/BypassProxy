import * as React from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ErrorBanner, PageOrDialog } from "@/components/AppShell";
import { apiFetch } from "@/api";
import type { ActionDialogState, CustomRules } from "@/types";

type RuleKey = keyof CustomRules;

const PRESETS: Record<"proxyDomains" | "directDomains", Array<{ label: string; domains: string[] }>> = {
  proxyDomains: [
    {
      label: "+ 开发工具 (GitHub/Docker/PyPI/HF)",
      domains: [
        "github.com",
        "githubusercontent.com",
        "docker.io",
        "docker.com",
        "pypi.org",
        "files.pythonhosted.org",
        "huggingface.co",
        "npmjs.org",
      ],
    },
    {
      label: "+ AI 补充 (OpenAI/Claude/Gemini/AGY)",
      domains: [
        "openai.com",
        "chatgpt.com",
        "anthropic.com",
        "claude.ai",
        "gemini.google.com",
        "aistudio.google.com",
        "antigravity.google",
        "aisandbox-pa.googleapis.com",
      ],
    },
  ],
  directDomains: [
    {
      label: "+ 国内云与常用直连",
      domains: ["aliyuncs.com", "myqcloud.com", "baidu.com", "bilibili.com", "163.com", "jd.com", "taobao.com"],
    },
  ],
};

export function CustomRulesPage({
  page = false,
  onClose,
  setResult,
}: {
  page?: boolean;
  onClose: () => void;
  setResult: (text: string) => void;
  openAction?: (action: ActionDialogState) => void;
}) {
  const empty: CustomRules = { directDomains: [], directIps: [], proxyDomains: [], proxyIps: [] };
  const [rules, setRules] = React.useState<CustomRules>(empty);
  const [text, setText] = React.useState<Record<RuleKey, string>>({
    directDomains: "",
    directIps: "",
    proxyDomains: "",
    proxyIps: "",
  });
  const [activeTab, setActiveTab] = React.useState<RuleKey>("directDomains");
  const [busy, setBusy] = React.useState(true);
  const [msg, setMsg] = React.useState("");
  const [error, setError] = React.useState("");

  function toText(r: CustomRules): Record<RuleKey, string> {
    return {
      directDomains: r.directDomains.join("\n"),
      directIps: r.directIps.join("\n"),
      proxyDomains: r.proxyDomains.join("\n"),
      proxyIps: r.proxyIps.join("\n"),
    };
  }

  function parsePayload(): CustomRules {
    return (Object.keys(text) as RuleKey[]).reduce((acc, k) => {
      acc[k] = text[k]
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return acc;
    }, { ...empty });
  }

  React.useEffect(() => {
    let alive = true;
    apiFetch<{ rules?: Partial<CustomRules> }>("/api/custom-rules")
      .then((res) => {
        if (!alive) return;
        const merged = { ...empty, ...res.rules };
        setRules(merged);
        setText(toText(merged));
      })
      .catch((err) => alive && setError(err instanceof Error ? err.message : "读取失败"))
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, []);

  async function save(applyNow: boolean) {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await apiFetch<{ rules?: Partial<CustomRules>; message?: string }>("/api/custom-rules", {
        method: "POST",
        body: JSON.stringify(parsePayload()),
      });
      if (res.rules) {
        const merged = { ...empty, ...res.rules };
        setRules(merged);
        setText(toText(merged));
      }
      if (applyNow) {
        const hot = await apiFetch<{ message?: string }>("/api/apply-hot", { method: "POST", body: "{}" });
        const summary = hot.message || "自定义分流规则已保存并热重载生效";
        setMsg(summary);
        setResult(summary);
      } else {
        const summary = res.message || "自定义分流规则已保存";
        setMsg(summary);
        setResult(summary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  function appendPreset(key: "proxyDomains" | "directDomains", label: string, domains: string[]) {
    const cur = text[key]
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const merged = Array.from(new Set([...cur, ...domains]));
    setText((prev) => ({ ...prev, [key]: merged.join("\n") }));
    setMsg(`已追加预设：${label.replace("+ ", "")}（记得点保存并应用）`);
  }

  const tabs: Array<{ key: RuleKey; title: string; hint: string; placeholder: string; count: number }> = [
    {
      key: "directDomains",
      title: "直连域名",
      hint: "这些域名会绕过代理，适合网盘、NAS、国内服务。",
      placeholder: "cloud.189.cn\nexample.com",
      count: rules.directDomains.length,
    },
    {
      key: "directIps",
      title: "直连 IP",
      hint: "支持单个 IP 或 CIDR 网段。",
      placeholder: "1.2.3.4\n1.2.3.0/24",
      count: rules.directIps.length,
    },
    {
      key: "proxyDomains",
      title: "代理域名",
      hint: "强制走代理，优先级高于内置直连规则。",
      placeholder: "github.com\nexample.org",
      count: rules.proxyDomains.length,
    },
    {
      key: "proxyIps",
      title: "代理 IP",
      hint: "支持单个 IP 或 CIDR 网段，适合固定出口目标。",
      placeholder: "8.8.8.8\n8.8.4.0/24",
      count: rules.proxyIps.length,
    },
  ];

  return (
    <PageOrDialog
      page={page}
      wide
      title="自定义分流"
      description="一行一条。强制代理优先级高于直连；误填在域名中的 IP/CIDR 会自动归类到 IP 列表。"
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
      <div className="grid gap-4">
        {error ? <ErrorBanner message={error} /> : null}
        <Tabs>
          <TabsList className="flex min-w-0 max-w-full flex-nowrap justify-start overflow-x-auto">
            {tabs.map((t) => (
              <TabsTrigger
                key={t.key}
                active={activeTab === t.key}
                className="min-w-0 max-w-[160px] shrink-0 gap-1 px-2.5 text-xs whitespace-nowrap"
                onClick={() => setActiveTab(t.key)}
              >
                <span className="truncate">{t.title}</span>
                <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {t.count}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>

          {tabs.map((t) => (
            <TabsContent key={t.key} active={activeTab === t.key}>
              <div className="grid gap-2 rounded-xl border border-white/10 bg-muted/25 p-3 text-sm text-muted-foreground">
                <span>{t.hint}</span>
                {t.key === "proxyDomains" || t.key === "directDomains" ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-white/45">常用预设：</span>
                    {PRESETS[t.key].map((pr) => (
                      <button
                        key={pr.label}
                        type="button"
                        className="bp-avail-toggle h-7 px-2.5 text-[11px]"
                        onClick={() => appendPreset(t.key as "proxyDomains" | "directDomains", pr.label, pr.domains)}
                      >
                        {pr.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label>{t.title}</Label>
                <Textarea
                  value={text[t.key]}
                  onChange={(e) => setText((prev) => ({ ...prev, [t.key]: e.target.value }))}
                  placeholder={t.placeholder}
                  disabled={busy}
                  spellCheck={false}
                  className="min-h-[260px] font-mono text-xs"
                />
              </div>
            </TabsContent>
          ))}
        </Tabs>
        {msg ? (
          <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
            {msg}
          </div>
        ) : null}
      </div>
    </PageOrDialog>
  );
}
