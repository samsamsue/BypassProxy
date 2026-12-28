import * as React from "react";
import {
  AlertCircle,
  ArrowLeft,
  ChevronRight,
  GitBranch,
  Home,
  Layers,
  Loader2,
  Settings,
} from "lucide-react";
import { cn } from "@/lib";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import type { ActionDialogState, MainTab, SystemStatus } from "@/types";

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0" />
      <span className="min-w-0">{message}</span>
    </div>
  );
}

export function PageOrDialog({
  page = false,
  title,
  description,
  onClose,
  wide,
  footer,
  children,
}: {
  page?: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  wide?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  if (page) {
    return (
      <section
        className={cn("bp-page-shell bp-route-page", wide && "bp-page-shell-wide")}
        role="dialog"
        aria-modal="true"
      >
        <header className="bp-page-header">
          <Button size="icon" variant="ghost" aria-label="返回" title="返回" onClick={onClose}>
            <ArrowLeft className="size-5" />
          </Button>
          <div className="min-w-0 flex-1">
            <h1>{title}</h1>
            {description ? <p>{description}</p> : null}
          </div>
        </header>
        <div className="bp-page-body">{children}</div>
        {footer ? <div className="bp-page-footer">{footer}</div> : null}
      </section>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent wide={wide}>
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          {description ? (
            <DialogDescription className="mt-1 text-sm text-muted-foreground">
              {description}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
        <DialogFooter>{footer || <Button variant="secondary" onClick={onClose}>关闭</Button>}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const FunctionTile = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    title: string;
    icon: React.ComponentType<{ className?: string; "data-icon"?: string }>;
  }
>(({ title, icon: Icon, className, ...props }, ref) => (
  <Button
    ref={ref}
    variant="ghost"
    className={cn(
      "group h-auto min-w-0 flex-col gap-2.5 p-0 text-foreground hover:bg-transparent",
      className,
    )}
    title={title}
    aria-label={title}
    {...props}
  >
    <span className="grid size-14 place-items-center rounded-[18px] bg-[#2a2e36] border border-white/[0.06] text-white transition-all group-hover:bg-[#333842] group-hover:border-primary/30 min-[430px]:size-16 min-[430px]:rounded-[20px]">
      <Icon data-icon="tile" className="size-5" />
    </span>
    <span className="max-w-full truncate text-xs font-normal text-white/90 sm:text-sm">
      {title}
    </span>
  </Button>
));
FunctionTile.displayName = "FunctionTile";

export interface SheetActionItem {
  label: string;
  icon: React.ComponentType<{ className?: string; "data-icon"?: string }>;
  onSelect: () => void;
  destructive?: boolean;
}

export function ActionMenuSheet({
  title,
  items,
  children,
}: {
  title: string;
  items: SheetActionItem[];
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent onOverlayClick={() => setOpen(false)}>
        <SheetHeader>
          <SheetTitle className="text-xl font-medium">{title}</SheetTitle>
          <SheetDescription className="text-sm text-muted-foreground">选择要执行的操作</SheetDescription>
        </SheetHeader>
        <div className="grid gap-2">
          {items.map(({ label, icon: Icon, onSelect, destructive }) => (
            <Button
              key={label}
              variant="ghost"
              className={cn(
                "h-12 justify-start rounded-xl bg-[#343841] px-4 text-base hover:bg-accent",
                destructive && "text-destructive hover:text-destructive",
              )}
              onClick={() => {
                setOpen(false);
                onSelect();
              }}
            >
              <Icon data-icon="inline-start" className="size-4" />
              {label}
            </Button>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export const SettingsListItem = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    title: string;
    description: string;
    icon: React.ComponentType<{ className?: string }>;
    kind?: "page" | "menu" | "action";
    badge?: string;
  }
>(({ title, description, icon: Icon, className, kind, badge, ...props }, ref) => (
  <button ref={ref} type="button" className={cn("bp-settings-row", className)} {...props}>
    <span className="bp-settings-row-icon">
      <Icon className="size-5" />
    </span>
    <span className="min-w-0 flex-1 text-left">
      <span className="block text-sm font-medium text-white">{title}</span>
      <span className="mt-1 block truncate text-xs text-white/45">{description}</span>
    </span>
    {badge ? <span className="bp-row-badge">{badge}</span> : null}
    {kind === "menu" ? (
      <span className="bp-menu-tag">选项 ▾</span>
    ) : kind === "action" ? (
      <span className="bp-action-tag">执行</span>
    ) : (
      <ChevronRight className="size-5 shrink-0 text-white/40" />
    )}
  </button>
));
SettingsListItem.displayName = "SettingsListItem";

export function SettingsToggleItem({
  title,
  description,
  icon: Icon,
  checked,
  disabled,
  onCheckedChange,
}: {
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="bp-settings-row">
      <span className="bp-settings-row-icon">
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block text-sm font-medium text-white">{title}</span>
        <span className="mt-1 block truncate text-xs text-white/45">{description}</span>
      </span>
      <Switch pressed={checked} onPressedChange={onCheckedChange} disabled={disabled} aria-label={title} />
    </div>
  );
}

export function ActionDialog({
  dialog,
  setDialog,
  running,
  output,
  error,
  onConfirm,
}: {
  dialog: ActionDialogState;
  setDialog: React.Dispatch<React.SetStateAction<ActionDialogState>>;
  running: boolean;
  output: string;
  error: string;
  onConfirm: () => void;
}) {
  const preRef = React.useRef<HTMLPreElement | null>(null);
  React.useEffect(() => {
    if (preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [output]);

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open && !running) {
          setDialog((prev) => ({ ...prev, open: false }));
        }
      }}
    >
      <DialogContent wide topLayer>
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{dialog.title || "执行操作"}</DialogTitle>
          {dialog.description ? (
            <DialogDescription className="mt-1 text-sm text-muted-foreground">
              {dialog.description}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogBody className="grid gap-3">
          {error ? <ErrorBanner message={error} /> : null}
          {output ? (
            <pre
              ref={preRef}
              className="max-h-[360px] overflow-auto whitespace-pre-wrap break-all rounded-xl border border-white/10 bg-black/50 p-3.5 font-mono text-xs leading-relaxed text-white/85"
            >
              {output}
            </pre>
          ) : (
            <div className="rounded-xl border border-white/10 bg-muted/30 p-4 text-sm text-muted-foreground">
              确认后将在服务器端实时执行并回显完整输出。
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={running}
            onClick={() => setDialog((prev) => ({ ...prev, open: false }))}
          >
            关闭
          </Button>
          <Button
            variant={dialog.dangerous ? "destructive" : "default"}
            busy={running}
            disabled={running}
            onClick={onConfirm}
          >
            {running ? "执行中..." : dialog.confirmText || "确认执行"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecentResultDialog({
  title,
  content,
  onClose,
}: {
  title: string;
  content: string;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>最近一次操作或检测的摘要输出</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <pre className="max-h-[400px] overflow-auto whitespace-pre-wrap break-all rounded-xl border border-white/10 bg-black/50 p-4 font-mono text-xs text-white/85">
            {content || "暂无最近结果"}
          </pre>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Tabbar({
  activeTab,
  onChange,
  status,
}: {
  activeTab: MainTab;
  onChange: (tab: MainTab) => void;
  status: SystemStatus | null;
}) {
  const items: Array<{ value: MainTab; label: string; icon: React.ComponentType<{ className?: string; strokeWidth?: number }> }> = [
    { value: "home", label: "主页", icon: Home },
    { value: "subscriptions", label: "节点", icon: Layers },
    { value: "routing", label: "分流", icon: GitBranch },
    { value: "settings", label: "设置", icon: Settings },
  ];
  return (
    <nav className="bp-tabbar" aria-label="主导航">
      <div className="bp-sidebar-brand">
        <span className="bp-brand-dot" />
        <div className="min-w-0">
          <strong className="block truncate text-sm font-semibold text-white">BypassProxy</strong>
          <span className="block truncate text-[11px] text-white/45">
            {status?.kernel ? `${status.kernel} ${(status.kernelVersion || "").trim()}` : "旁路由控制中心"}
          </span>
        </div>
      </div>
      <div className="bp-tabbar-inner" role="tablist">
        {items.map(({ value, label, icon: Icon }) => (
          <Button
            key={value}
            type="button"
            variant="ghost"
            role="tab"
            aria-selected={activeTab === value}
            className={cn("bp-tabbar-item", activeTab === value && "is-active")}
            onClick={() => onChange(value)}
          >
            <Icon className="size-4" strokeWidth={activeTab === value ? 2.4 : 1.8} />
            <span>{label}</span>
          </Button>
        ))}
      </div>
      <div className="bp-sidebar-hint">快捷键：1-4 切页 · / 搜节点</div>
    </nav>
  );
}

export function LoadingInline({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
      <Loader2 className="size-5 animate-spin" />
      <span>{text}</span>
    </div>
  );
}
