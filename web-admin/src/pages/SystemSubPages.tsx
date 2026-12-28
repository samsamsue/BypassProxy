import * as React from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { ErrorBanner, LoadingInline, PageOrDialog } from "@/components/AppShell";
import { TOKEN_KEY, apiFetch, copyText } from "@/api";
import type { ActionDialogState, NotificationSettings, SyncSettings, SystemStatus } from "@/types";

interface NetInterface {
  name: string;
  address?: string;
  network?: string;
}

export function BasicSettingsPage({
  page = false,
  onClose,
  setResult,
}: {
  page?: boolean;
  onClose: () => void;
  setResult: (text: string) => void;
}) {
  const [form, setForm] = React.useState<Record<string, string>>({
    LAN_IF: "",
    LAN_IP: "",
    LAN_NET: "",
    PROXY_PORT: "7890",
    PANEL_PORT: "9091",
    ADMIN_PORT: "8088",
    DNS1: "223.5.5.5",
    DNS2: "119.29.29.29",
    SUBSCRIBE_USER_AGENT: "clash.meta",
    DOWNLOAD_PROXY: "",
  });
  const [ifaces, setIfaces] = React.useState<NetInterface[]>([]);
  const [busy, setBusy] = React.useState(true);
  const [msg, setMsg] = React.useState("");
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let alive = true;
    apiFetch<{ settings?: Record<string, string>; interfaces?: NetInterface[] }>("/api/settings/basic")
      .then((res) => {
        if (!alive) return;
        setIfaces(res.interfaces || []);
        setForm((prev) => ({ ...prev, ...(res.settings || {}) }));
      })
      .catch((err) => alive && setError(err instanceof Error ? err.message : "读取失败"))
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, []);

  function setField(key: string, val: string) {
    setForm((prev) => ({ ...prev, [key]: val }));
  }

  function pickIface(name: string) {
    const found = ifaces.find((x) => x.name === name);
    setForm((prev) => ({
      ...prev,
      LAN_IF: name,
      LAN_IP: found?.address || prev.LAN_IP,
      LAN_NET: found?.network || prev.LAN_NET,
    }));
  }

  async function save() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/settings/basic", {
        method: "POST",
        body: JSON.stringify(form),
      });
      const text = res.message || "基础设置已保存";
      setMsg(text);
      setResult(text);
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
      title="基础设置"
      description="一般只需要选 LAN 网卡。旁路由 IP 和 LAN 网段会根据网卡自动识别。"
      onClose={onClose}
      footer={
        <Button busy={busy} disabled={busy} onClick={() => void save()}>
          保存设置
        </Button>
      }
    >
      <div className="grid gap-4">
        {error ? <ErrorBanner message={error} /> : null}
        {msg ? (
          <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
            {msg}
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>LAN 网卡</Label>
            {ifaces.length ? (
              <Select value={form.LAN_IF} onValueChange={pickIface}>
                <SelectTrigger>
                  <SelectValue placeholder="选择网卡" />
                </SelectTrigger>
                <SelectContent>
                  {ifaces.map((x) => (
                    <SelectItem key={x.name} value={x.name}>
                      {x.name} {x.address ? `(${x.address})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input value={form.LAN_IF} onChange={(e) => setField("LAN_IF", e.target.value)} />
            )}
          </div>
          <div className="grid gap-1.5">
            <Label>旁路由 IP</Label>
            <Input value={form.LAN_IP} onChange={(e) => setField("LAN_IP", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>LAN 网段</Label>
            <Input value={form.LAN_NET} onChange={(e) => setField("LAN_NET", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>代理端口 (HTTP/SOCKS5)</Label>
            <Input value={form.PROXY_PORT} onChange={(e) => setField("PROXY_PORT", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>节点面板端口 (Clash API)</Label>
            <Input value={form.PANEL_PORT} onChange={(e) => setField("PANEL_PORT", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>管理后台端口</Label>
            <Input value={form.ADMIN_PORT} onChange={(e) => setField("ADMIN_PORT", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>国内主 DNS</Label>
            <Input value={form.DNS1} onChange={(e) => setField("DNS1", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>国内备用 DNS</Label>
            <Input value={form.DNS2} onChange={(e) => setField("DNS2", e.target.value)} className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label>订阅 User-Agent</Label>
            <Input value={form.SUBSCRIBE_USER_AGENT} onChange={(e) => setField("SUBSCRIBE_USER_AGENT", e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>下载代理（可选）</Label>
            <Input
              value={form.DOWNLOAD_PROXY}
              onChange={(e) => setField("DOWNLOAD_PROXY", e.target.value)}
              placeholder="http://127.0.0.1:7890"
            />
          </div>
        </div>
      </div>
    </PageOrDialog>
  );
}

export function PasswordPage({
  page = false,
  onClose,
  onPasswordChanged,
}: {
  page?: boolean;
  onClose: () => void;
  onPasswordChanged: () => void;
}) {
  const [current, setCurrent] = React.useState("");
  const [newSecret, setNewSecret] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [error, setError] = React.useState("");

  async function save() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/settings/panel-secret", {
        method: "POST",
        body: JSON.stringify({ current, newSecret, confirm }),
      });
      setMsg(res.message || "登录密钥已修改");
      localStorage.removeItem(TOKEN_KEY);
      window.setTimeout(onPasswordChanged, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : "修改失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageOrDialog
      page={page}
      title="修改登录密钥"
      description="管理后台和节点面板共用这个密钥。"
      onClose={onClose}
      footer={
        <Button busy={busy} disabled={!current || !newSecret || !confirm || busy} onClick={() => void save()}>
          保存
        </Button>
      }
    >
      <div className="grid gap-4">
        {error ? <ErrorBanner message={error} /> : null}
        {msg ? (
          <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
            {msg}
          </div>
        ) : null}
        <div className="grid gap-1.5">
          <Label>当前密钥</Label>
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label>新密钥（至少 4 位）</Label>
          <Input type="password" value={newSecret} onChange={(e) => setNewSecret(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label>确认新密钥</Label>
          <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </div>
    </PageOrDialog>
  );
}

export function NotificationsPage({
  page = false,
  onClose,
  setResult,
}: {
  page?: boolean;
  onClose: () => void;
  setResult: (text: string) => void;
}) {
  const [form, setForm] = React.useState<NotificationSettings>({
    enabled: false,
    type: "webhook",
    url: "",
    tgToken: "",
    tgChatId: "",
    quotaPct: "85",
    expireDays: "3",
  });
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let alive = true;
    apiFetch<{ settings?: Partial<NotificationSettings> }>("/api/settings/notifications")
      .then((res) => alive && res.settings && setForm((prev) => ({ ...prev, ...res.settings })))
      .catch((err) => alive && setError(err instanceof Error ? err.message : "读取失败"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  async function save() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/settings/notifications", {
        method: "POST",
        body: JSON.stringify(form),
      });
      const text = res.message || "通知设置已保存";
      setMsg(text);
      setResult(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/notifications/test", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setMsg(res.message || "测试通知已发送");
    } catch (err) {
      setError(err instanceof Error ? err.message : "发送测试通知失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageOrDialog
      page={page}
      wide
      title="通知告警推送"
      description="订阅流量超阈值、即将到期、自动更新失败或异常自动 Fail-Open 时主动发送提醒。"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" busy={busy} disabled={busy} onClick={() => void sendTest()}>
            发送测试消息
          </Button>
          <Button busy={busy} disabled={busy} onClick={() => void save()}>
            保存设置
          </Button>
        </>
      }
    >
      {loading ? (
        <LoadingInline text="正在读取通知配置..." />
      ) : (
        <div className="grid gap-4">
          {error ? <ErrorBanner message={error} /> : null}
          {msg ? (
            <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
              {msg}
            </div>
          ) : null}
          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-card/80 p-3.5">
            <div>
              <div className="text-sm font-medium text-white">启用通知推送</div>
              <div className="text-xs text-white/45">满足告警条件时自动推送消息</div>
            </div>
            <Switch pressed={form.enabled} onPressedChange={(v) => setForm((p) => ({ ...p, enabled: v }))} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>推送渠道</Label>
              <Select
                value={form.type}
                onValueChange={(v) => setForm((p) => ({ ...p, type: v as NotificationSettings["type"] }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="webhook">通用 Webhook</SelectItem>
                  <SelectItem value="telegram">Telegram Bot</SelectItem>
                  <SelectItem value="feishu">飞书机器人</SelectItem>
                  <SelectItem value="wecom">企业微信机器人</SelectItem>
                  <SelectItem value="bark">Bark (iOS)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {form.type === "telegram" ? (
              <>
                <div className="grid gap-1.5">
                  <Label>Telegram Bot Token</Label>
                  <Input value={form.tgToken} onChange={(e) => setForm((p) => ({ ...p, tgToken: e.target.value }))} />
                </div>
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label>Telegram Chat ID</Label>
                  <Input value={form.tgChatId} onChange={(e) => setForm((p) => ({ ...p, tgChatId: e.target.value }))} />
                </div>
              </>
            ) : (
              <div className="grid gap-1.5">
                <Label>推送 URL</Label>
                <Input value={form.url} onChange={(e) => setForm((p) => ({ ...p, url: e.target.value }))} placeholder="https://..." />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label>订阅流量告警阈值 (%)</Label>
              <Input value={form.quotaPct} onChange={(e) => setForm((p) => ({ ...p, quotaPct: e.target.value }))} />
            </div>
            <div className="grid gap-1.5">
              <Label>到期提前提醒（天）</Label>
              <Input value={form.expireDays} onChange={(e) => setForm((p) => ({ ...p, expireDays: e.target.value }))} />
            </div>
          </div>
        </div>
      )}
    </PageOrDialog>
  );
}

export function ClientGuidePage({
  page = false,
  status,
  onClose,
}: {
  page?: boolean;
  status: SystemStatus | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = React.useState("");
  const host = (status?.addresses.admin || "").replace(/^https?:\/\//, "").split(":")[0] || "192.168.3.88";
  const proxyPort = status?.ports.proxy || "7890";
  const panelPort = status?.ports.panel || "9091";

  const rows = [
    {
      key: "gateway",
      label: "手机 / 电脑旁路由网关 & DNS（透明接管）",
      value: host,
      hint: "在 Wi-Fi「配置 IP → 手动」中将 路由器(网关) 与 DNS 设为该地址，无需在终端装客户端。",
    },
    {
      key: "http",
      label: "显式 HTTP / SOCKS5 混合代理地址",
      value: `http://${host}:${proxyPort}`,
      hint: "适合仅让单个软件（终端 / 浏览器 / IDE）走代理的场景。",
    },
    {
      key: "panel",
      label: "MetaCubeXD 面板地址",
      value: `http://${host}:${panelPort}/ui/`,
      hint: "支持按策略组查看内核实时日志、连接和规则明细。",
    },
    ...(status?.addresses.adminZeroTier
      ? [
          {
            key: "zt",
            label: "ZeroTier 远程管理地址",
            value: status.addresses.adminZeroTier,
            hint: "在 ZeroTier 虚拟内网中随时访问管理后台。",
          },
        ]
      : []),
  ];

  async function doCopy(key: string, val: string) {
    if (await copyText(val)) {
      setCopied(key);
      window.setTimeout(() => setCopied(""), 1500);
    }
  }

  return (
    <PageOrDialog
      page={page}
      wide
      title="客户端接入向导"
      description="根据当前路由器网卡与端口生成的零配置接入参数，支持透明网关和显式代理两种模式。"
      onClose={onClose}
    >
      <div className="grid gap-3">
        {rows.map((r) => (
          <div key={r.key} className="rounded-xl border border-white/10 bg-card/80 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">{r.label}</div>
                <div className="mt-1 truncate font-mono text-base font-semibold text-primary">{r.value}</div>
              </div>
              <Button size="sm" variant="secondary" onClick={() => void doCopy(r.key, r.value)}>
                {copied === r.key ? <Check className="size-4 text-primary" /> : <Copy className="size-4" />}
                {copied === r.key ? "已复制" : "复制"}
              </Button>
            </div>
            <p className="mt-2 text-xs text-white/50">{r.hint}</p>
          </div>
        ))}
      </div>
    </PageOrDialog>
  );
}

export function SyncPage({
  page = false,
  onClose,
  openAction,
  setResult,
}: {
  page?: boolean;
  onClose: () => void;
  openAction: (action: ActionDialogState) => void;
  setResult: (text: string) => void;
}) {
  const [form, setForm] = React.useState<SyncSettings>({
    provider: "webdav",
    webdavUrl: "",
    webdavUsername: "",
    webdavPassword: "",
    webdavPath: "BypassProxy",
    s3Endpoint: "",
    s3Bucket: "",
    s3Region: "auto",
    s3AccessKey: "",
    s3SecretKey: "",
    s3Prefix: "BypassProxy",
  });
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let alive = true;
    apiFetch<{ settings?: Partial<SyncSettings> }>("/api/settings/sync")
      .then((res) => alive && res.settings && setForm((p) => ({ ...p, ...res.settings })))
      .catch((err) => alive && setError(err instanceof Error ? err.message : "读取失败"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  async function save() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/settings/sync", {
        method: "POST",
        body: JSON.stringify(form),
      });
      const text = res.message || "同步设置已保存";
      setMsg(text);
      setResult(text);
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
      title="备份同步"
      description="备份会包含主配置、订阅、自定义分流、已解析节点和内核配置。支持 WebDAV 和 S3 兼容存储。"
      onClose={onClose}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() =>
              openAction({
                open: true,
                action: "backup-local",
                title: "创建本地备份",
                description: "打包当前配置到本机 /var/backups/bypassproxy。",
                confirmText: "开始备份",
              })
            }
          >
            本地备份
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              openAction({
                open: true,
                action: "sync-upload",
                title: "上传备份至云端",
                description: "打包当前配置并上传到已配置的远端存储。",
                confirmText: "上传",
              })
            }
          >
            上传云端
          </Button>
          <Button busy={busy} disabled={busy} onClick={() => void save()}>
            保存配置
          </Button>
        </>
      }
    >
      {loading ? (
        <LoadingInline text="正在读取备份同步设置..." />
      ) : (
        <div className="grid gap-4">
          {error ? <ErrorBanner message={error} /> : null}
          {msg ? (
            <div className="rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary">
              {msg}
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label>同步存储类型</Label>
            <Select
              value={form.provider}
              onValueChange={(v) => setForm((p) => ({ ...p, provider: v as "webdav" | "s3" }))}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="webdav">WebDAV</SelectItem>
                <SelectItem value="s3">S3 兼容存储</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {form.provider === "webdav" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5 sm:col-span-2">
                <Label>WebDAV 地址</Label>
                <Input value={form.webdavUrl} onChange={(e) => setForm((p) => ({ ...p, webdavUrl: e.target.value }))} />
              </div>
              <div className="grid gap-1.5">
                <Label>用户名</Label>
                <Input value={form.webdavUsername} onChange={(e) => setForm((p) => ({ ...p, webdavUsername: e.target.value }))} />
              </div>
              <div className="grid gap-1.5">
                <Label>密码{form.hasPassword ? "（已保存，留空不改）" : ""}</Label>
                <Input type="password" value={form.webdavPassword || ""} onChange={(e) => setForm((p) => ({ ...p, webdavPassword: e.target.value }))} />
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label>远端目录</Label>
                <Input value={form.webdavPath} onChange={(e) => setForm((p) => ({ ...p, webdavPath: e.target.value }))} />
              </div>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5 sm:col-span-2">
                <Label>S3 Endpoint</Label>
                <Input value={form.s3Endpoint} onChange={(e) => setForm((p) => ({ ...p, s3Endpoint: e.target.value }))} />
              </div>
              <div className="grid gap-1.5">
                <Label>Bucket</Label>
                <Input value={form.s3Bucket} onChange={(e) => setForm((p) => ({ ...p, s3Bucket: e.target.value }))} />
              </div>
              <div className="grid gap-1.5">
                <Label>Region</Label>
                <Input value={form.s3Region} onChange={(e) => setForm((p) => ({ ...p, s3Region: e.target.value }))} />
              </div>
              <div className="grid gap-1.5">
                <Label>Access Key</Label>
                <Input value={form.s3AccessKey} onChange={(e) => setForm((p) => ({ ...p, s3AccessKey: e.target.value }))} />
              </div>
              <div className="grid gap-1.5">
                <Label>Secret Key{form.hasS3SecretKey ? "（已保存，留空不改）" : ""}</Label>
                <Input type="password" value={form.s3SecretKey || ""} onChange={(e) => setForm((p) => ({ ...p, s3SecretKey: e.target.value }))} />
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label>Prefix 目录前缀</Label>
                <Input value={form.s3Prefix} onChange={(e) => setForm((p) => ({ ...p, s3Prefix: e.target.value }))} />
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                openAction({
                  open: true,
                  action: "sync-test",
                  title: "测试远端连通性",
                  description: "验证远端 WebDAV/S3 鉴权与写入权限。",
                  confirmText: "开始测试",
                })
              }
            >
              测试连通性
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() =>
                openAction({
                  open: true,
                  action: "sync-restore-latest",
                  title: "从云端恢复最新备份",
                  description: "下载远端最新备份并覆盖当前配置，请确认后再执行。",
                  confirmText: "确认恢复",
                  dangerous: true,
                })
              }
            >
              从云端恢复最新备份
            </Button>
          </div>
        </div>
      )}
    </PageOrDialog>
  );
}
