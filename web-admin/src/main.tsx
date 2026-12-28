import * as React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { cn } from "@/lib";
import { TOKEN_KEY, apiFetch, authHeaders, getStoredToken } from "@/api";
import {
  ActionDialog,
  ErrorBanner,
  RecentResultDialog,
  Tabbar,
} from "@/components/AppShell";
import { FlowTopology, HomeHeader } from "@/components/FlowTopology";
import { LoginPage } from "@/pages/LoginPage";
import { HomePage } from "@/pages/HomePage";
import { NodesPage, SubscriptionFormDialog } from "@/pages/NodesPage";
import { RoutingPage } from "@/pages/RoutingPage";
import { ConnectionsPage } from "@/pages/ConnectionsPage";
import { DevicesPage } from "@/pages/DevicesPage";
import { CustomRulesPage } from "@/pages/CustomRulesPage";
import { DomainDiagnosePage } from "@/pages/DomainDiagnosePage";
import { EgressCheckPage } from "@/pages/EgressCheckPage";
import { SettingsPage } from "@/pages/SettingsPage";
import {
  BasicSettingsPage,
  ClientGuidePage,
  NotificationsPage,
  PasswordPage,
  SyncPage,
} from "@/pages/SystemSubPages";
import type { ActionDialogState, AppRoute, MainTab, ProxyMode, SubscriptionItem, SystemStatus } from "@/types";

const VALID_ROUTES: AppRoute[] = [
  "home",
  "subscriptions",
  "routing",
  "connections",
  "settings",
  "basic-settings",
  "password",
  "custom-rules",
  "device-aliases",
  "domain-diagnose",
  "egress-check",
  "notifications",
  "client-guide",
  "sync",
];

function readRoute(): AppRoute {
  const r = new URLSearchParams(window.location.search).get("route") as AppRoute | null;
  return r && VALID_ROUTES.includes(r) ? r : "home";
}

function routeUrl(r: AppRoute): string {
  const url = new URL(window.location.href);
  if (r === "home") url.searchParams.delete("route");
  else url.searchParams.set("route", r);
  return `${url.pathname}${url.search}${url.hash}`;
}

function App() {
  const [authed, setAuthed] = React.useState(() => Boolean(getStoredToken()));
  const [status, setStatus] = React.useState<SystemStatus | null>(null);
  const [subscriptions, setSubscriptions] = React.useState<SubscriptionItem[]>([]);
  const [dialog, setDialog] = React.useState<ActionDialogState>({
    open: false,
    action: "",
    title: "",
    description: "",
  });
  const [addOpen, setAddOpen] = React.useState(false);
  const [recentOpen, setRecentOpen] = React.useState(false);
  const [route, setRoute] = React.useState<AppRoute>(() => readRoute());
  const [returnTab, setReturnTab] = React.useState<MainTab>("home");
  const [runningAction, setRunningAction] = React.useState("");
  const [actionOutput, setActionOutput] = React.useState("");
  const [actionError, setActionError] = React.useState("");
  const [recentText, setRecentText] = React.useState("");
  const [activeSubId, setActiveSubId] = React.useState("");
  const [globalError, setGlobalError] = React.useState("");
  const [modeBusy, setModeBusy] = React.useState(false);
  const [pendingCount, setPendingCount] = React.useState(0);
  const [hotApplying, setHotApplying] = React.useState(false);

  const navigate = React.useCallback(
    (next: AppRoute, replace = false) => {
      if (next === route) return;
      const href = routeUrl(next);
      window.history[replace ? "replaceState" : "pushState"]({ bypassproxyRoute: next }, "", href);
      setRoute(next);
    },
    [route],
  );

  function openSubPage(target: AppRoute, from: MainTab) {
    setReturnTab(from);
    navigate(target);
  }

  const reload = React.useCallback(async () => {
    if (!authed) return;
    try {
      const [st, sub] = await Promise.all([
        apiFetch<SystemStatus>("/api/status"),
        apiFetch<{ items: SubscriptionItem[] }>("/api/subscriptions"),
      ]);
      setStatus(st);
      setSubscriptions(sub.items || []);
      setGlobalError("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "读取失败";
      setGlobalError(msg);
      if (msg.includes("密钥")) setAuthed(false);
    }
  }, [authed]);

  function openAction(cfg: ActionDialogState) {
    setDialog(cfg);
    setActionOutput("");
    setActionError("");
  }

  async function switchMode(mode: ProxyMode) {
    if (modeBusy || mode === status?.proxyMode) return;
    setModeBusy(true);
    setGlobalError("");
    try {
      const res = await apiFetch<{ proxyMode: ProxyMode }>("/api/proxy-mode", {
        method: "POST",
        body: JSON.stringify({ mode }),
      });
      setStatus((prev) => (prev ? { ...prev, proxyMode: res.proxyMode } : prev));
      await reload();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "模式切换失败");
    } finally {
      setModeBusy(false);
    }
  }

  function cycleMode() {
    const cur = status?.proxyMode || "rule";
    const next: ProxyMode = cur === "rule" ? "global" : cur === "global" ? "direct" : "rule";
    void switchMode(next);
  }

  async function runStreamAction() {
    const cfg = dialog;
    setRunningAction(cfg.action);
    setActionOutput("");
    setActionError("");
    let acc = "";
    try {
      const payload: Record<string, unknown> = { ...(cfg.body || {}) };
      if (cfg.directChoice !== undefined) payload.direct = cfg.directChoice;
      const res = await fetch(`/api/actions-stream/${cfg.action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || "操作失败");
      }
      if (!res.body) throw new Error("浏览器不支持实时输出");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        acc += chunk;
        setActionOutput((prev) => prev + chunk);
      }
      setRecentText(acc.trim().slice(-1200) || "完成");
      if (!acc.includes("DONE code=0")) {
        setActionError("执行没有完整成功，请查看上面的输出。");
      }
      await reload();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "操作失败";
      setActionError(msg);
      setRecentText(acc.trim() || msg);
    } finally {
      setRunningAction("");
    }
  }

  async function toggleSetting(key: string, checked: boolean) {
    setGlobalError("");
    try {
      await apiFetch("/api/settings/basic", {
        method: "POST",
        body: JSON.stringify({ [key]: checked ? "1" : "0" }),
      });
      await reload();
      if (key === "AUTO_FAILOPEN") {
        setRecentText(checked ? "已开启核心异常自动 Fail-Open 保护" : "已关闭核心异常自动 Fail-Open 保护");
        return;
      }
      if ((status?.kernel || status?.services.kernel) === "mihomo") {
        setPendingCount((c) => c + 1);
        return;
      }
      openAction({
        open: true,
        action: checked ? "apply-rules-and-config" : "apply-config",
        title: "应用策略配置",
        description: checked
          ? "先同步所需规则集，再重新生成 sing-box 配置并重启生效。"
          : "重新生成内核配置并重启代理服务使其生效。",
        confirmText: "立即应用",
      });
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "保存开关失败");
    }
  }

  async function doHotApply() {
    if (hotApplying) return;
    setHotApplying(true);
    setGlobalError("");
    try {
      const res = await apiFetch<{ message?: string }>("/api/apply-hot", { method: "POST", body: "{}" });
      setPendingCount(0);
      setRecentText(res.message || "配置已生效");
      await reload();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "热重载失败");
    } finally {
      setHotApplying(false);
    }
  }

  React.useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  React.useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (!authed || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const tg = ev.target as HTMLElement | null;
      if (
        tg &&
        (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.tagName === "SELECT" || tg.isContentEditable)
      ) {
        return;
      }
      const map: Record<string, MainTab> = { "1": "home", "2": "subscriptions", "3": "routing", "4": "settings" };
      if (map[ev.key]) {
        ev.preventDefault();
        navigate(map[ev.key]);
        return;
      }
      if (ev.key === "/") {
        ev.preventDefault();
        navigate("subscriptions");
        window.setTimeout(() => {
          const el = document.querySelector<HTMLInputElement>('[data-node-search="1"]');
          el?.focus();
        }, 60);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authed, navigate]);

  React.useEffect(() => {
    void reload();
    const id = window.setInterval(() => void reload(), 12000);
    return () => window.clearInterval(id);
  }, [reload]);

  if (!authed) {
    return <LoginPage onLogin={() => setAuthed(true)} />;
  }

  const activeTab: MainTab = ["connections", "egress-check", "custom-rules", "device-aliases", "domain-diagnose"].includes(
    route,
  )
    ? returnTab
    : route === "subscriptions"
      ? "subscriptions"
      : route === "routing"
        ? "routing"
        : route === "settings" || ["basic-settings", "password", "notifications", "client-guide", "sync"].includes(route)
          ? "settings"
          : "home";

  return (
    <main className="bp-app-main min-h-screen bg-background pb-[calc(104px+env(safe-area-inset-bottom))]">
      <div
        className={cn(
          activeTab === "subscriptions"
            ? "mx-auto grid w-full max-w-[1120px] gap-10 px-0 sm:gap-12"
            : "mx-auto grid w-full max-w-[1120px] gap-10 px-4 sm:gap-12 sm:px-6 lg:px-8",
        )}
      >
        <div className={cn("min-w-0", activeTab !== "home" && "hidden")}>
          <section className="bp-home-hero -mx-4 flex min-h-0 flex-col overflow-hidden rounded-b-[20px] sm:-mx-6 lg:-mx-8">
            <HomeHeader
              proxyMode={status?.proxyMode || "rule"}
              modeBusy={modeBusy}
              onModeChange={(m) => void switchMode(m)}
              status={status}
            />
            <FlowTopology
              status={status}
              openDevices={() => openSubPage("device-aliases", "home")}
              openConnections={() => openSubPage("connections", "home")}
              openSubscriptions={() => navigate("subscriptions")}
              openRules={() => openSubPage("custom-rules", "home")}
            />
          </section>
          <HomePage
            status={status}
            subscriptions={subscriptions}
            openConnections={() => openSubPage("connections", "home")}
            openSubscriptions={() => navigate("subscriptions")}
            openDevices={() => openSubPage("device-aliases", "home")}
            openSettings={() => navigate("settings")}
            openAction={openAction}
            onCycleMode={cycleMode}
          />
        </div>

        {globalError ? <ErrorBanner message={globalError} /> : null}

        <div className={cn("min-w-0", activeTab !== "subscriptions" && "hidden")}>
          <NodesPage
            items={subscriptions}
            reload={() => void reload()}
            setResult={setRecentText}
            openAction={openAction}
            openAdd={() => setAddOpen(true)}
            openEgressCheck={() => openSubPage("egress-check", "subscriptions")}
            activeSubscriptionId={activeSubId}
            isVisible={route === "subscriptions"}
            onCurrentSubscriptionChange={route === "subscriptions" ? setActiveSubId : () => {}}
          />
        </div>

        <div className={cn("min-w-0", activeTab !== "routing" && "hidden")}>
          <RoutingPage
            status={status}
            openConnections={() => openSubPage("connections", "routing")}
            openDevices={() => openSubPage("device-aliases", "routing")}
            openRules={() => openSubPage("custom-rules", "routing")}
            openDiagnose={() => openSubPage("domain-diagnose", "routing")}
            openEgress={() => openSubPage("egress-check", "routing")}
            openAction={openAction}
            reload={() => void reload()}
          />
        </div>

        <div className={cn("min-w-0", activeTab !== "settings" && "hidden")}>
          <SettingsPage
            status={status}
            openAction={openAction}
            openPassword={() => navigate("password")}
            openBasicSettings={() => navigate("basic-settings")}
            openDomainDiagnose={() => openSubPage("domain-diagnose", "settings")}
            openEgressCheck={() => openSubPage("egress-check", "settings")}
            openNotifications={() => navigate("notifications")}
            openClientGuide={() => navigate("client-guide")}
            openSync={() => navigate("sync")}
            showRecent={() => setRecentOpen(true)}
            onToggleSetting={(k, c) => void toggleSetting(k, c)}
            pendingCount={pendingCount}
            hotApplying={hotApplying}
            onHotApply={() => void doHotApply()}
            onDismissPending={() => setPendingCount(0)}
          />
        </div>

        {route === "connections" ? (
          <ConnectionsPage
            onClose={() => navigate(returnTab, true)}
            deviceAliases={status?.deviceAliases}
            onRulesApplied={() => void reload()}
          />
        ) : null}
        {route === "basic-settings" ? (
          <BasicSettingsPage page onClose={() => navigate("settings", true)} setResult={setRecentText} />
        ) : null}
        {route === "password" ? (
          <PasswordPage page onClose={() => navigate("settings", true)} onPasswordChanged={() => setAuthed(false)} />
        ) : null}
        {route === "custom-rules" ? (
          <CustomRulesPage
            page
            onClose={() => navigate(returnTab || "routing", true)}
            setResult={setRecentText}
            openAction={openAction}
          />
        ) : null}
        {route === "device-aliases" ? (
          <DevicesPage
            page
            onClose={() => navigate(returnTab || "routing", true)}
            detectedDevices={status?.lanDevices || []}
            onSaved={() => void reload()}
            setResult={setRecentText}
            openAction={openAction}
          />
        ) : null}
        {route === "domain-diagnose" ? (
          <DomainDiagnosePage
            page
            onClose={() => navigate(returnTab || "routing", true)}
            detectedDevices={status?.lanDevices || []}
            deviceAliases={status?.deviceAliases}
            setResult={setRecentText}
          />
        ) : null}
        {route === "egress-check" ? (
          <EgressCheckPage page onClose={() => navigate(returnTab, true)} />
        ) : null}
        {route === "notifications" ? (
          <NotificationsPage page onClose={() => navigate("settings", true)} setResult={setRecentText} />
        ) : null}
        {route === "client-guide" ? (
          <ClientGuidePage page status={status} onClose={() => navigate("settings", true)} />
        ) : null}
        {route === "sync" ? (
          <SyncPage
            page
            onClose={() => navigate("settings", true)}
            openAction={openAction}
            setResult={setRecentText}
          />
        ) : null}
      </div>

      <Tabbar activeTab={activeTab} onChange={(tab) => navigate(tab)} status={status} />

      {addOpen ? (
        <SubscriptionFormDialog
          onClose={() => setAddOpen(false)}
          reload={() => void reload()}
          setResult={setRecentText}
          openAction={openAction}
        />
      ) : null}

      {recentOpen ? (
        <RecentResultDialog title="最近结果" content={recentText} onClose={() => setRecentOpen(false)} />
      ) : null}

      <ActionDialog
        dialog={dialog}
        setDialog={setDialog}
        running={Boolean(runningAction)}
        output={actionOutput}
        error={actionError}
        onConfirm={() => void runStreamAction()}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
