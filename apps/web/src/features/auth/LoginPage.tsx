import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Chip, Dot } from "@/components/ui/chip";
import { Panel } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { api, API_BASE_URL } from "@/lib/api";
import { useAuth } from "@/lib/stores/auth";
import type { Tone, UserRole } from "@/lib/types";
import { cn } from "@/lib/utils";

const REDUCED = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const ROLE_HINT: Record<UserRole, string> = {
  admin: "policy, overrides, cluster explorer",
  approver: "approve or reject escalations",
  viewer: "read-only security review",
};

type Line = { tone: Tone | "dim"; text: string };
const lineClass = (t: Line["tone"]) =>
  ({ dim: "text-term-dim", mute: "text-term-dim", ok: "text-[#3dd68c]", warn: "text-[#f5a524]", crit: "text-[#ff6369]", info: "text-[#5eb1ff]" })[t];

/** Replayed examples from the demo dataset, one per gate outcome. */
const REPLAY = [
  { title: "inc-001 · payment-service", steps: ["confidence 0.92, 3 steps", "rollback_deployment", "confirmed · v2.14.3 → v2.14.2", "TFS 0.87 ≥ τ 0.80", "applied to prod-eu-1"], states: ["done", "done", "done", "done", "done"], result: ["Auto-promoted", "ok"] },
  { title: "inc-002 · order-gateway", steps: ["confidence 0.78, 3 steps", "patch_config", "confirmed · p99 recovered", "TFS 0.72 < τ 0.80", "waiting for an approver"], states: ["done", "done", "done", "hold", "hold"], result: ["Escalated to a human", "warn"] },
  { title: "inc-006 · billing-service", steps: ["confidence 0.65, 2 steps", "rollback_deployment", "no effect · errors unchanged", "dry-run did not fix it", "not applied"], states: ["done", "done", "fail", "fail", "fail"], result: ["Rejected", "crit"] },
] as const;
const STAGES = ["Diagnose", "Propose", "Twin dry-run", "Gate", "Production"];
const stateIcon: Record<string, [string, string]> = {
  done: ["✓", "text-ok"],
  hold: ["!", "text-warn"],
  fail: ["✕", "text-crit"],
  act: ["", "text-info animate-pulse-soft"],
  wait: ["", "text-fg-3"],
};

function PipelineReplay() {
  const [sc, setSc] = useState(0);
  const [step, setStep] = useState(REDUCED ? 5 : 0);
  useEffect(() => {
    if (REDUCED) return;
    const id = setInterval(() => {
      setStep((s) => {
        if (s >= 7) {
          setSc((x) => (x + 1) % REPLAY.length);
          return 0;
        }
        return s + 1;
      });
    }, 850);
    return () => clearInterval(id);
  }, []);
  const ex = REPLAY[sc];
  const shown = Math.min(step, 5);
  return (
    <Panel className="max-w-[580px]">
      <div className="flex min-h-12 items-center gap-2 border-b border-line px-4 py-2.5">
        <span className="font-mono text-[13px]">{ex.title}</span>
        <span className="ml-auto">{shown >= 5 ? <Chip tone={ex.result[1] as Tone}>{ex.result[0]}</Chip> : <Chip tone="info">Running</Chip>}</span>
      </div>
      <div className="p-4">
        {STAGES.map((g, n) => {
          const st = n < shown ? ex.states[n] : n === shown ? "act" : "wait";
          return (
            <div key={g} className={cn("grid grid-cols-[18px_112px_minmax(0,1fr)] items-center gap-3 border-t border-line py-2.5 text-[13.5px] first:border-t-0 first:pt-0 max-sm:grid-cols-[18px_96px_minmax(0,1fr)]", st === "wait" && "opacity-40")}>
              <span className={cn("grid size-[18px] place-items-center rounded-full border-[1.5px] border-current text-[10px]", stateIcon[st][1])}>{stateIcon[st][0]}</span>
              <b className="font-semibold">{g}</b>
              <span className={cn("truncate font-mono text-[13px] text-fg-2", st === "hold" && "text-warn", st === "fail" && "text-crit")}>
                {n < shown ? ex.steps[n] : n === shown ? "running…" : ""}
              </span>
            </div>
          );
        })}
        <div className="mt-3.5 flex gap-1.5">
          {REPLAY.map((_, i) => (
            <i key={i} className={cn("h-[3px] flex-1 rounded-full bg-line-2", i === sc && "bg-fg")} />
          ))}
        </div>
      </div>
    </Panel>
  );
}

export function LoginPage() {
  const { status, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [role, setRole] = useState<UserRole>("approver");
  const [username, setUsername] = useState("approver");
  const [password, setPassword] = useState("demo-password");
  const [lines, setLines] = useState<Line[]>([]);
  const [booting, setBooting] = useState(true);
  const [progress, setProgress] = useState<{ pct: number; label: string } | null>(null);
  const out = useRef<HTMLDivElement>(null);

  const push = (l: Line) => setLines((ls) => [...ls, l]);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, REDUCED ? 0 : ms));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const add = async (l: Line, ms = 260) => {
        await wait(ms);
        if (!cancelled) push(l);
      };
      await add({ tone: "dim", text: "twyn control plane 1.0 · operator login" }, 120);
      try {
        const h = await api.health();
        await add({ tone: "ok", text: `✓ ${new URL(API_BASE_URL).host} reachable · ${h.latencyMs}ms` });
        await add({ tone: "ok", text: "✓ cluster prod-eu-1 paired with twin-eu-1" });
      } catch {
        await add({ tone: "crit", text: "✕ control plane unreachable: start the API on port 8000" });
      }
      await add({ tone: "dim", text: "awaiting credentials" });
      if (!cancelled) setBooting(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    out.current?.scrollTo({ top: out.current.scrollHeight });
  }, [lines]);

  if (status === "signed-in" && !progress) return <Navigate to="/" replace />;

  const pick = (r: UserRole) => {
    setRole(r);
    setUsername(r);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (progress) return;
    const steps: [number, Line["tone"], string, string][] = [
      [18, "info", `› authenticating ${username}…`, "authenticating…"],
      [42, "ok", "", "checking role…"],
      [66, "ok", "✓ session token issued · expires in 60m", "issuing session…"],
      [88, "dim", "› loading workspace prod-eu-1…", "loading workspace…"],
      [100, "ok", "✓ ready", "opening mission control…"],
    ];
    setProgress({ pct: 0, label: "authenticating…" });
    push({ tone: "info", text: steps[0][2] });
    setProgress({ pct: steps[0][0], label: steps[0][3] });
    try {
      const [user] = await Promise.all([login(username.trim().toLowerCase(), password), wait(360)]);
      push({ tone: "ok", text: `✓ credentials accepted · ${user.displayName} (${user.role})` });
      setProgress({ pct: steps[1][0], label: steps[1][3] });
      for (const [pct, tone, text, label] of steps.slice(2)) {
        await wait(360);
        push({ tone, text });
        setProgress({ pct, label });
      }
      await wait(300);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== "/login" ? from : "/", { replace: true });
      toast(`Signed in as ${user.displayName}`, "ok");
    } catch (err) {
      push({ tone: "crit", text: `✕ ${err instanceof Error ? err.message : "sign-in failed"}` });
      setProgress(null);
    }
  };

  return (
    <div className="grid min-h-screen grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] max-[820px]:grid-cols-1">
      <div className="flex flex-col justify-center gap-5 border-r border-line bg-surface px-[max(5vw,24px)] py-12 max-[820px]:border-r-0 max-[820px]:border-b">
        <div className="flex items-center gap-2.5 text-[15px] font-semibold tracking-wide">
          <span className="relative size-[18px] rounded border-2 border-fg after:absolute after:inset-[3px] after:rounded-[1px] after:bg-fg" />
          TWYN
        </div>
        <h1 className="max-w-[16ch] text-[40px] leading-[1.05] font-semibold tracking-tight max-[820px]:text-[32px]">
          Trust by proof, not by permission.
        </h1>
        <p className="max-w-[52ch] text-base text-fg-2">
          Twyn diagnoses Kubernetes incidents, tests every proposed fix on a digital twin of production, and only promotes what the twin
          verifies while it can be trusted.
        </p>
        <PipelineReplay />
        <p className="text-[13px] text-fg-3">Replaying examples from the demo dataset.</p>
      </div>

      <div className="flex items-center justify-center px-[max(5vw,24px)] py-12">
        <div className="flex w-[min(460px,100%)] flex-col gap-2.5">
          <form onSubmit={submit} className="overflow-hidden rounded-lg border border-term-line bg-term text-term-fg" aria-label="Sign in">
            <div className="flex min-h-12 items-center gap-2.5 border-b border-term-line px-4">
              <Dot tone="ok" pulse />
              <h2 className="font-mono text-[13px] font-medium">twyn://prod-eu-1</h2>
              <span className="ml-auto font-mono text-[12.5px] text-term-dim">secure session</span>
            </div>
            <div ref={out} className="min-h-[150px] overflow-auto px-4 py-3.5 font-mono text-[13px] leading-relaxed whitespace-pre-wrap" aria-live="polite">
              {lines.map((l, i) => (
                <div key={i} className={lineClass(l.tone)}>
                  {l.text}
                  {i === lines.length - 1 && !booting && !progress && (
                    <span className="ml-1 inline-block h-[15px] w-2 animate-pulse-soft bg-term-fg align-[-2px]" />
                  )}
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-2.5 border-t border-term-line p-4">
              {progress ? (
                <div role="status" className="flex flex-col gap-2.5 py-1">
                  <div className="flex justify-between text-[13.5px]">
                    <span>Signing in as {username}</span>
                    <span className="font-mono">{progress.pct}%</span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-term-line">
                    <div className="h-full rounded-full bg-term-fg transition-[width] duration-300" style={{ width: `${progress.pct}%` }} />
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[12.5px] text-term-dim">
                    <span className="inline-block size-2.5 animate-spin rounded-full border-[1.5px] border-term-dim border-t-term-fg" />
                    {progress.label}
                  </div>
                </div>
              ) : (
                <>
                  <label className="grid grid-cols-[52px_minmax(0,1fr)] items-center gap-2.5 font-mono text-[13px] text-term-dim">
                    user ›
                    <input
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="username"
                      className="rounded-md border border-[#3a3a40] bg-[#111113] px-2.5 py-2 font-mono text-base text-term-fg focus:border-term-fg focus:outline-none"
                    />
                  </label>
                  <label className="grid grid-cols-[52px_minmax(0,1fr)] items-center gap-2.5 font-mono text-[13px] text-term-dim">
                    pass ›
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      className="rounded-md border border-[#3a3a40] bg-[#111113] px-2.5 py-2 font-mono text-base text-term-fg focus:border-term-fg focus:outline-none"
                    />
                  </label>
                  <div className="grid grid-cols-[52px_minmax(0,1fr)] items-center gap-2.5 font-mono text-[13px] text-term-dim">
                    role ›
                    <div className="grid grid-cols-3 overflow-hidden rounded-md border border-[#3a3a40]" role="group" aria-label="Demo role">
                      {(["admin", "approver", "viewer"] as UserRole[]).map((r) => (
                        <button
                          type="button"
                          key={r}
                          onClick={() => pick(r)}
                          aria-pressed={role === r}
                          className={cn("py-2 font-mono text-[13px] text-[#a1a1aa] [&+&]:border-l [&+&]:border-[#3a3a40]", role === r && "bg-term-fg text-term")}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="min-h-[18px] pl-[62px] font-mono text-[12.5px] text-term-dim max-sm:pl-0">{ROLE_HINT[role]}</div>
                  <div className="grid grid-cols-2 gap-2 pl-[62px] max-sm:pl-0">
                    <Button type="submit" className="h-10 border-term-fg bg-term-fg text-term hover:opacity-90">
                      Sign in
                    </Button>
                    <Button
                      className="h-10 border-[#3a3a40] bg-transparent text-term-fg hover:bg-[#18181b]"
                      onClick={() => toast("SSO isn't configured yet; sign in with a demo user", "warn")}
                    >
                      Continue with SSO
                    </Button>
                  </div>
                </>
              )}
            </div>
          </form>
          <p className="text-[13px] text-fg-3">Demo users: admin, approver and viewer, with the demo password (TWYN_DEMO_PASSWORD, prefilled).</p>
        </div>
      </div>
    </div>
  );
}
