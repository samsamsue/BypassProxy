import * as React from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorBanner } from "@/components/AppShell";
import { TOKEN_KEY, apiFetch } from "@/api";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [secret, setSecret] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!secret.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch<{ ok: boolean; token?: string; error?: string }>("/api/session", {
        method: "POST",
        body: JSON.stringify({ secret }),
      });
      if (!res.ok) {
        throw new Error(res.error || "密钥不正确");
      }
      localStorage.setItem(TOKEN_KEY, res.token || secret.trim());
      onLogin();
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-background px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-[24px] border border-white/10 bg-card p-6 shadow-2xl"
      >
        <div className="flex items-center gap-3">
          <span className="grid size-11 place-items-center rounded-2xl bg-primary/15 text-primary">
            <Lock className="size-5" />
          </span>
          <div>
            <h1 className="text-xl font-bold text-white">BypassProxy</h1>
            <p className="text-xs text-muted-foreground">输入管理密钥进入旁路由控制台</p>
          </div>
        </div>
        <div className="mt-6 grid gap-3">
          <Input
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="登录密钥"
            autoFocus
          />
          {error ? <ErrorBanner message={error} /> : null}
          <Button type="submit" busy={busy} disabled={!secret.trim() || busy} className="w-full">
            登录
          </Button>
        </div>
      </form>
    </main>
  );
}
