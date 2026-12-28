import * as React from "react";
import {
  Activity,
  Bell,
  BookOpen,
  CheckCircle2,
  CloudUpload,
  Cpu,
  Download,
  FileCheck2,
  Globe,
  History,
  KeyRound,
  Layers,
  Network,
  Power,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Stethoscope,
  Wrench,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionMenuSheet, SettingsListItem, SettingsToggleItem } from "@/components/AppShell";
import type { ActionDialogState, SystemStatus } from "@/types";

export function SettingsPage({
  status,
  openAction,
  openPassword,
  openBasicSettings,
  openDomainDiagnose,
  openEgressCheck,
  openNotifications,
  openClientGuide,
  openSync,
  showRecent,
  onToggleSetting,
  pendingCount,
  hotApplying,
  onHotApply,
  onDismissPending,
}: {
  status: SystemStatus | null;
  openAction: (action: ActionDialogState) => void;
  openPassword: () => void;
  openBasicSettings: () => void;
  openDomainDiagnose: () => void;
  openEgressCheck: () => void;
  openNotifications: () => void;
  openClientGuide: () => void;
  openSync: () => void;
  showRecent: () => void;
  onToggleSetting: (key: string, checked: boolean) => void;
  pendingCount: number;
  hotApplying: boolean;
  onHotApply: () => void;
  onDismissPending: () => void;
}) {
  const [showAdv, setShowAdv] = React.useState(false);
  const kernel = status?.kernel === "mihomo" || status?.services.kernel === "mihomo" ? "mihomo" : "sing-box";
  const kv = status?.kernelVersion || "";
  const checkCmd = kernel === "mihomo" ? "mihomo -t" : "sing-box check";

  const coreDiag = [
    {
      title: "网络诊断",
      description: "检查服务、DNS、转发和节点连通性，排查常见断网问题。",
      icon: Stethoscope,
      kind: "action" as const,
      onClick: () =>
        openAction({
          open: true,
          action: "diagnose-network",
          title: "网络诊断",
          description: "检查服务、DNS、转发、订阅节点等常见问题。",
          confirmText: "开始诊断",
        }),
    },
    {
      title: "域名分流测试",
      description: "输入域名或 IP，对比 1053 与上游 DNS 解析并推演命中规则。",
      icon: Search,
      kind: "page" as const,
      onClick: openDomainDiagnose,
    },
    {
      title: "一键修复",
      description: "修复脚本入口、重新生成并校验配置、重启服务与应用转发。",
      icon: Wrench,
      kind: "action" as const,
      onClick: () =>
        openAction({
          open: true,
          action: "repair",
          title: "一键修复",
          description: "适合服务异常、配置丢失、端口或转发规则不正常时使用。",
          confirmText: "开始修复",
        }),
    },
  ];

  const advDiag = [
    {
      title: "旁路由可用性测试",
      description: "模拟家用终端以旁路由为网关/DNS，验证国内直连与海外代理。",
      icon: Network,
      kind: "action" as const,
      onClick: () =>
        openAction({
          open: true,
          action: "test-lan-client",
          title: "旁路由可用性测试",
          description: "创建临时隔离终端，模拟设备经过旁路由访问国内和海外网站；结束后自动清理测试环境。",
          confirmText: "开始测试",
        }),
    },
    {
      title: "节点下载测速",
      description: "经本机专用代理入口下载约 50 MB 测试当前节点速度。",
      icon: Activity,
      kind: "action" as const,
      onClick: () =>
        openAction({
          open: true,
          action: "speed-test",
          title: "节点下载测速",
          description: `测速使用仅监听本机的专用代理入口，下载约 50 MB；只有 ${kernel} 确认连接经过当前节点后才显示结果，不会影响其他设备。`,
          confirmText: "开始测速",
        }),
    },
    {
      title: "出口与解锁体检",
      description: "探测当前节点真实落地 IP 及 Gemini / AGY / ChatGPT / Claude / Netflix 解锁。",
      icon: Globe,
      kind: "page" as const,
      onClick: openEgressCheck,
    },
    {
      title: "检查内核配置",
      description: `运行 ${checkCmd}，验证当前配置语法和规则集引用。`,
      icon: CheckCircle2,
      kind: "action" as const,
      onClick: () =>
        openAction({
          open: true,
          action: "check-config",
          title: "检查配置",
          description: `运行 ${checkCmd}，确认当前配置是否可用。`,
          confirmText: "检查",
        }),
    },
    {
      title: "重新应用转发 / NAT",
      description: "终端设旁路由网关无法上网时，优先重新应用转发规则。",
      icon: Activity,
      kind: "action" as const,
      onClick: () =>
        openAction({
          open: true,
          action: "apply-forwarding",
          title: "应用转发/NAT",
          description: "重新写入旁路由转发规则，手机设网关不能上网时常用。",
          confirmText: "应用",
        }),
    },
  ];

  return (
    <section className="bp-settings-page">
      <header className="bp-app-topbar bp-settings-heading">
        <h1>设置</h1>
      </header>

      {pendingCount > 0 ? (
        <div className="bp-pending-bar">
          <div className="min-w-0 flex-1">
            <strong className="block text-sm text-white">有 {pendingCount} 项策略开关已修改，尚未应用</strong>
            <span className="block text-xs text-white/60">
              {kernel === "mihomo" ? "点击右侧按钮将零断网热重载 mihomo 配置" : "点击右侧按钮重新生成配置并重启内核"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="ghost" disabled={hotApplying} onClick={onDismissPending}>
              稍后
            </Button>
            <Button size="sm" busy={hotApplying} disabled={hotApplying} onClick={onHotApply}>
              {kernel === "mihomo" ? "一键热重载" : "立即应用"}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="grid gap-7">
        <section className="bp-settings-group">
          <h2>运行控制</h2>
          <div className="bp-settings-list">
            <ActionMenuSheet
              title="代理服务"
              items={[
                {
                  label: "重启代理",
                  icon: Power,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "restart-sing-box",
                      title: `重启 ${kernel}`,
                      description: "重启代理服务",
                      confirmText: "重启",
                    }),
                },
                {
                  label: "暂停代理",
                  icon: Power,
                  destructive: true,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "pause-proxy",
                      title: "暂停代理",
                      description: `停止 ${kernel} 代理服务`,
                      confirmText: "暂停代理",
                      dangerous: true,
                    }),
                },
                {
                  label: "恢复代理",
                  icon: RefreshCw,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "resume-proxy",
                      title: "恢复代理",
                      description: "启动代理并应用转发规则",
                      confirmText: "恢复代理",
                    }),
                },
              ]}
            >
              <SettingsListItem
                title="代理服务"
                description="重启、暂停或恢复当前代理服务。"
                icon={Power}
                kind="menu"
              />
            </ActionMenuSheet>

            <ActionMenuSheet
              title="代理内核"
              items={[
                {
                  label: "使用 sing-box",
                  icon: Shield,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "switch-kernel-sing-box",
                      title: "切换到 sing-box",
                      description: "停止 mihomo，恢复 sing-box，并重新应用旁路由转发。",
                      confirmText: "切换",
                    }),
                },
                {
                  label: "使用 mihomo",
                  icon: Activity,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "switch-kernel-mihomo",
                      title: "切换到 mihomo",
                      description: "安装并检查 mihomo，停止 sing-box 后启动 mihomo。",
                      confirmText: "切换",
                    }),
                },
                {
                  label: "检查 mihomo",
                  icon: CheckCircle2,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "check-mihomo",
                      title: "检查 mihomo",
                      description: "下载并检查 mihomo 配置，不会切换当前运行内核。",
                      confirmText: "检查",
                    }),
                },
              ]}
            >
              <SettingsListItem
                title="代理内核"
                description={`当前：${kernel}${kv ? ` (${kv})` : ""}`}
                icon={Cpu}
                kind="menu"
              />
            </ActionMenuSheet>

            <SettingsToggleItem
              title="TUN 透明代理"
              description="切换透明代理入口。"
              icon={Shield}
              checked={status?.tunEnabled !== false}
              disabled={!status}
              onCheckedChange={(checked) =>
                openAction(
                  checked
                    ? {
                        open: true,
                        action: "enable-tun",
                        title: "开启 TUN",
                        description: "开启 TUN 透明代理",
                        confirmText: "开启 TUN",
                      }
                    : {
                        open: true,
                        action: "disable-tun",
                        title: "关闭 TUN",
                        description: "关闭 TUN 透明代理",
                        confirmText: "关闭 TUN",
                        dangerous: true,
                      },
                )
              }
            />

            <SettingsToggleItem
              title="应急直连保护 (Fail-Open)"
              description="开启后将终端 DNS 转发至上游主 DNS 并旁路代理，维护核心期间不断网。"
              icon={ShieldAlert}
              checked={Boolean(status?.failOpen)}
              disabled={!status}
              onCheckedChange={(checked) =>
                openAction(
                  checked
                    ? {
                        open: true,
                        action: "fail-open",
                        title: "开启应急直连",
                        description: "旁路 TUN 透明代理并将局域网 DNS 请求直接转发给上游 DNS，保障设备不断网。",
                        confirmText: "开启应急直连",
                        dangerous: true,
                      }
                    : {
                        open: true,
                        action: "recover-failopen",
                        title: "恢复旁路由接管",
                        description: "退出应急直连模式，恢复 TUN 与代理 DNS 接管。",
                        confirmText: "恢复接管",
                      },
                )
              }
            />

            <SettingsToggleItem
              title="核心异常自动直连"
              description="代理内核连续无响应时自动切为应急直连，内核恢复后自动还原。"
              icon={Zap}
              checked={Boolean(status?.routingFlags?.autoFailOpen)}
              disabled={!status}
              onCheckedChange={(checked) => onToggleSetting("AUTO_FAILOPEN", checked)}
            />
          </div>
        </section>

        <section className="bp-settings-group">
          <h2>策略与内核开关</h2>
          <div className="bp-settings-list">
            <SettingsToggleItem
              title="AI 与流媒体场景分流"
              description="自动划分地区分组，并将 ChatGPT/Claude/Gemini/AGY/YouTube/Netflix 定向至专属分组。"
              icon={Layers}
              checked={status?.routingFlags?.sceneRouting !== false}
              disabled={!status}
              onCheckedChange={(checked) => onToggleSetting("SCENE_ROUTING_ENABLE", checked)}
            />
            <SettingsToggleItem
              title="广告与追踪拦截"
              description="启用 category-ads-all 规则集拦截常见广告域名（点击上方一键热重载生效）。"
              icon={Shield}
              checked={Boolean(status?.routingFlags?.adblock)}
              disabled={!status}
              onCheckedChange={(checked) => onToggleSetting("ADBLOCK_ENABLE", checked)}
            />
            <SettingsToggleItem
              title="DNS Fake-IP 加速模式"
              description="mihomo 使用 fake-ip 减少二次 DNS 解析延迟；关闭则使用 redir-host。"
              icon={Search}
              checked={Boolean(status?.routingFlags?.fakeIp)}
              disabled={!status || kernel !== "mihomo"}
              onCheckedChange={(checked) => onToggleSetting("FAKE_IP_ENABLE", checked)}
            />
            <SettingsToggleItem
              title="拦截海外 QUIC (UDP 443)"
              description="阻止非国内 UDP 443 促使 YouTube 等回退 TCP，提升代理稳定性。"
              icon={ShieldAlert}
              checked={status?.routingFlags?.blockQuic !== false}
              disabled={!status || kernel !== "mihomo"}
              onCheckedChange={(checked) => onToggleSetting("BLOCK_QUIC_ENABLE", checked)}
            />
          </div>
        </section>

        <section className="bp-settings-group">
          <h2>诊断与修复</h2>
          <div className="bp-settings-list">
            {coreDiag.map((item) => (
              <SettingsListItem
                key={item.title}
                title={item.title}
                description={item.description}
                icon={item.icon}
                kind={item.kind}
                onClick={item.onClick}
              />
            ))}
            <button
              type="button"
              className="bp-collapse-toggle"
              onClick={() => setShowAdv((v) => !v)}
              aria-expanded={showAdv}
            >
              <span>{showAdv ? "收起更多排障工具" : `更多排障工具（${advDiag.length} 项）`}</span>
              <span className="text-xs text-white/45">{showAdv ? "▴" : "▾"}</span>
            </button>
            {showAdv
              ? advDiag.map((item) => (
                  <SettingsListItem
                    key={item.title}
                    title={item.title}
                    description={item.description}
                    icon={item.icon}
                    kind={item.kind}
                    onClick={item.onClick}
                  />
                ))
              : null}
          </div>
        </section>

        <section className="bp-settings-group">
          <h2>系统与维护</h2>
          <div className="bp-settings-list">
            <SettingsListItem
              title="接入向导"
              description="一键复制手机/电脑静态网关、DNS 与 HTTP/SOCKS5 代理地址。"
              icon={BookOpen}
              onClick={openClientGuide}
            />
            <SettingsListItem
              title="基础设置"
              description="选择网卡并管理端口、DNS、分组策略与订阅下载设置。"
              icon={SlidersHorizontal}
              onClick={openBasicSettings}
            />
            <SettingsListItem
              title="通知告警"
              description="配置 Webhook / Telegram / 飞书 / 企微 / Bark 推送与订阅配额阈值告警。"
              icon={Bell}
              onClick={openNotifications}
            />
            <SettingsListItem
              title="备份同步"
              description="配置 WebDAV 或 S3，并执行备份与恢复。"
              icon={CloudUpload}
              onClick={openSync}
            />
            <SettingsListItem
              title="修改密钥"
              description="修改管理后台和节点面板共用的登录密钥。"
              icon={KeyRound}
              onClick={openPassword}
            />
            <ActionMenuSheet
              title="更新"
              items={[
                {
                  label: "更新程序",
                  icon: RefreshCw,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "update-core",
                      title: "更新 BypassProxy 脚本",
                      description: "检查并更新项目脚本",
                      confirmText: "更新脚本",
                    }),
                },
                {
                  label: "更新节点面板",
                  icon: Download,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "update-webui",
                      title: "更新节点面板",
                      description: "检查并更新 MetaCubeXD 面板",
                      confirmText: "更新",
                    }),
                },
                {
                  label: "更新分流规则",
                  icon: FileCheck2,
                  onSelect: () =>
                    openAction({
                      open: true,
                      action: "update-rulesets",
                      title: "更新分流规则",
                      description: "检查并更新 geosite/geoip 规则集",
                      confirmText: "更新规则",
                    }),
                },
              ]}
            >
              <SettingsListItem
                title="更新组件"
                description="更新脚本、节点面板或分流规则。"
                icon={RefreshCw}
                kind="menu"
              />
            </ActionMenuSheet>
            <SettingsListItem
              title="最近结果"
              description="查看上一次操作的摘要结果。"
              icon={History}
              onClick={showRecent}
            />
          </div>
        </section>
      </div>
    </section>
  );
}
