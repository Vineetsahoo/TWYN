import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Panel } from "@/components/ui/panel";
import { Field, Input } from "@/components/ui/input";
import { TwynMark } from "@/app/AppShell";
import { AlertCircle, KeyRound, Loader2 } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { api, API_BASE_URL } from "@/lib/api";
import { useAuth } from "@/lib/stores/auth";
import type { SsoConfig, Tone, UserRole } from "@/lib/types";
import { cn } from "@/lib/utils";

const REDUCED = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const ROLE_HINT: Record<UserRole, string> = {
  admin: "Policy, overrides and the cluster explorer",
  approver: "Approves or rejects fixes the gate escalates",
  viewer: "Read-only access for security and audit review",
};

/** Replayed examples from the demo dataset, one per gate outcome. */
const REPLAY = [
  { title: "inc-001 · payment-service", steps: ["confidence 0.92, 3 steps", "rollback_deployment", "confirmed · v2.14.3 → v2.14.2", "fidelity 0.87, above 0.80", "applied to prod-eu-1"], states: ["done", "done", "done", "done", "done"], result: ["Auto-promoted", "ok"] },
  { title: "inc-002 · order-gateway", steps: ["confidence 0.78, 3 steps", "patch_config", "confirmed · p99 recovered", "fidelity 0.72, below 0.80", "waiting for an approver"], states: ["done", "done", "done", "hold", "hold"], result: ["Escalated to a human", "warn"] },
  { title: "inc-006 · billing-service", steps: ["confidence 0.65, 2 steps", "rollback_deployment", "no effect · errors unchanged", "dry-run did not fix it", "not applied"], states: ["done", "done", "fail", "fail", "fail"], result: ["Rejected", "crit"] },
] as const;
const STAGES = ["Diagnose", "Propose", "Twin dry-run", "Gate", "Production"];
const stateIcon: Record<string, [string, string]> = {
  done: ["✓", "text-ok"],
  hold: ["!", "text-warn"],
  fail: ["✕", "text-crit"],
  act: ["", "text-twin animate-pulse-soft"],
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
    <Panel className="max-w-[560px] shadow-float">
      <div className="flex min-h-12 items-center gap-2 border-b border-line px-4 py-2.5">
        <span className="font-medium">{ex.title}</span>
        <span className="ml-auto">{shown >= 5 ? <Chip tone={ex.result[1] as Tone}>{ex.result[0]}</Chip> : <Chip tone="info">In progress</Chip>}</span>
      </div>
      <div className="p-4">
        {STAGES.map((g, n) => {
          const st = n < shown ? ex.states[n] : n === shown ? "act" : "wait";
          return (
            <div key={g} className={cn("grid grid-cols-[18px_112px_minmax(0,1fr)] items-center gap-3 border-t border-line py-2.5 text-[13.5px] transition-opacity duration-300 first:border-t-0 first:pt-0 max-sm:grid-cols-[18px_96px_minmax(0,1fr)]", st === "wait" && "opacity-40")}>
              <span className={cn("grid size-[18px] place-items-center rounded-full border-[1.5px] border-current text-[10px]", stateIcon[st][1])}>{stateIcon[st][0]}</span>
              <b className="font-semibold">{g}</b>
              <span className={cn("truncate text-[13px] text-fg-2", st === "hold" && "text-warn", st === "fail" && "text-crit")}>
                {n < shown ? ex.steps[n] : n === shown ? "Working…" : ""}
              </span>
            </div>
          );
        })}
        <div className="mt-3.5 flex gap-1.5">
          {REPLAY.map((_, i) => (
            <i key={i} className={cn("h-[3px] flex-1 rounded-full bg-line-2 transition-colors duration-500", i === sc && "bg-twin")} />
          ))}
        </div>
      </div>
    </Panel>
  );
}

type SsoResult = { code?: string; error?: string; returnTo?: string };
let pendingSso: SsoResult | null = null;

/**
 * Reads the result the SSO callback left in the address (#sso_code=… or #sso_error=…) and clears it
 * from the address bar. Kept until used, since React may render the page more than once.
 */
function readSsoResult(): SsoResult | null {
  if (import.meta.env.VITE_DEMO !== "1" && location.hash.includes("sso_")) {
    const h = new URLSearchParams(location.hash.slice(1));
    history.replaceState(history.state, "", location.pathname + location.search);
    pendingSso = { code: h.get("sso_code") ?? undefined, error: h.get("sso_error") ?? undefined, returnTo: h.get("returnTo") ?? undefined };
  }
  return pendingSso;
}

const safePath = (p?: string | null) => (p && p.startsWith("/") && !p.startsWith("//") && p !== "/login" ? p : "/");

export function LoginPage() {
  const { status, login, adoptToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [role, setRole] = useState<UserRole>("approver");
  const [username, setUsername] = useState("approver");
  const [password, setPassword] = useState("demo-password");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<{ ok: boolean; ms?: number } | null>(null);
  const userField = useRef<HTMLInputElement>(null);
  const [sso, setSso] = useState<SsoConfig | null>(null);
  const [ssoBusy, setSsoBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.auth
      .ssoConfig()
      .then((c) => !cancelled && setSso(c))
      .catch(() => !cancelled && setSso({ enabled: false, providerName: "" }));
    const r = readSsoResult();
    pendingSso = null;
    if (r?.error) setError(r.error);
    else if (r?.code) {
      setBusy(true);
      setSsoBusy(true);
      api.auth
        .ssoExchange(r.code)
        .then(({ accessToken }) => adoptToken(accessToken))
        .then((user) => {
          if (cancelled) return;
          navigate(safePath(r.returnTo), { replace: true });
          toast(`Welcome, ${user.displayName.split(" ")[0]}`, "ok");
        })
        .catch((e) => {
          if (cancelled) return;
          setError(e instanceof Error ? e.message : "Single sign-on failed. Try again.");
          setBusy(false);
          setSsoBusy(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [adoptToken, navigate]);

  const startSso = () => {
    if (!sso?.enabled) return;
    setSsoBusy(true);
    const from = (location.state as { from?: string } | null)?.from;
    window.location.assign(api.auth.ssoLoginUrl(safePath(from)));
  };

  useEffect(() => {
    let cancelled = false;
    api
      .health()
      .then((h) => !cancelled && setHealth({ ok: true, ms: h.latencyMs }))
      .catch(() => !cancelled && setHealth({ ok: false }));
    return () => {
      cancelled = true;
    };
  }, []);

  if (status === "signed-in" && !busy) return <Navigate to="/" replace />;

  const pick = (r: UserRole) => {
    setRole(r);
    setUsername(r);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const user = await login(username.trim().toLowerCase(), password);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== "/login" ? from : "/", { replace: true });
      toast(`Welcome back, ${user.displayName.split(" ")[0]}`, "ok");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed. Check your username and password.");
      setBusy(false);
      userField.current?.focus();
    }
  };

  return (
    <div className="grid min-h-screen grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] max-[880px]:grid-cols-1">
      <div className="relative flex flex-col justify-center gap-6 overflow-hidden border-r border-line bg-bg px-[max(6vw,24px)] py-12 max-[880px]:order-2 max-[880px]:border-t max-[880px]:border-r-0">
        <h1 className="max-w-[17ch] text-[44px] leading-[1.04] font-semibold tracking-[-0.03em] max-[880px]:text-[32px]">
          Prove every fix on a twin of production before it ships.
        </h1>
        <p className="max-w-[52ch] text-[15.5px] leading-relaxed text-fg-2">
          Twyn diagnoses Kubernetes incidents, tests each proposed fix on an isolated digital twin, and promotes only what the twin
          confirms while its fidelity can be trusted. Everything else goes to a person, with the evidence attached.
        </p>
        <PipelineReplay />
        <p className="text-[13px] text-fg-3">Replaying three real outcomes from the demo dataset.</p>
      </div>

      <div className="flex flex-col bg-surface px-[max(5vw,24px)] py-8 max-[880px]:order-1">
        <div className="flex items-center gap-2.5">
          <TwynMark />
          <span className="text-[17px] font-semibold tracking-[-0.01em]">Twyn</span>
        </div>

        <div className="mx-auto flex w-[min(400px,100%)] flex-1 flex-col justify-center py-10">
          <h2 className="text-[26px] font-semibold tracking-[-0.02em]">Sign in</h2>
          <p className="mt-1 text-fg-2">Use your organisation account, or a demo account below.</p>

          <Button className="mt-6 h-11 w-full" onClick={startSso} disabled={!sso?.enabled || ssoBusy} aria-describedby="sso-hint">
            {ssoBusy ? <Loader2 className="animate-spin" /> : <KeyRound />}
            {sso?.enabled ? `Continue with ${sso.providerName}` : "Continue with single sign-on"}
          </Button>
          {sso && !sso.enabled && (
            <p id="sso-hint" className="mt-2 text-[12.5px] text-fg-3">
              Single sign-on isn't set up for this workspace. An admin can connect any OpenID Connect provider.
            </p>
          )}

          <div className="my-5 flex items-center gap-3 text-[12.5px] text-fg-3">
            <span className="h-px flex-1 bg-line" />
            or with a username
            <span className="h-px flex-1 bg-line" />
          </div>

          <form onSubmit={submit} className="flex flex-col gap-3.5" aria-label="Sign in">
            <Field label="Username">
              <Input
                ref={userField}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                className="h-11"
                aria-invalid={!!error}
                required
              />
            </Field>
            <Field label="Password">
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="h-11"
                aria-invalid={!!error}
                required
              />
            </Field>
            {error && (
              <div role="alert" className="flex animate-reveal items-start gap-2 rounded-lg border border-crit/30 bg-crit/6 px-3 py-2.5 text-[13.5px] text-crit">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            <Button type="submit" variant="primary" className="mt-1 h-11 w-full" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? "Signing in…" : "Sign in"}
            </Button>
          </form>

          <fieldset className="mt-7">
            <legend className="mb-2 text-[13px] font-medium text-fg-2">Demo accounts</legend>
            <div className="grid gap-1.5" role="group" aria-label="Demo role">
              {(["admin", "approver", "viewer"] as UserRole[]).map((r) => (
                <button
                  type="button"
                  key={r}
                  onClick={() => pick(r)}
                  aria-pressed={role === r}
                  className={cn(
                    "flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-left transition-[border-color,background-color] duration-150 hover:border-line-2 hover:bg-raised/60",
                    role === r && "border-twin/60 bg-twin-soft/60 hover:border-twin/60 hover:bg-twin-soft/60",
                  )}
                >
                  <span className={cn("grid size-4 shrink-0 place-items-center rounded-full border-2 border-line-2 transition-colors", role === r && "border-twin")}>
                    <span className={cn("size-1.5 scale-0 rounded-full bg-twin transition-transform duration-200", role === r && "scale-100")} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-medium capitalize">{r}</span>
                    <span className="block truncate text-[12.5px] text-fg-3">{ROLE_HINT[r]}</span>
                  </span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[12.5px] text-fg-3">The demo password is prefilled. Change it with TWYN_DEMO_PASSWORD on the server.</p>
          </fieldset>
        </div>

        <div className="flex items-center gap-2 text-[12.5px] text-fg-3" role="status">
          <span className={cn("size-1.5 rounded-full", health == null ? "bg-fg-3" : health.ok ? "bg-ok" : "bg-crit")} />
          {import.meta.env.VITE_DEMO === "1"
            ? "Demo with sample data. Nothing here connects to a real cluster."
            : health == null
            ? "Checking the control plane…"
            : health.ok
              ? `Control plane at ${new URL(API_BASE_URL).host} is reachable (${health.ms} ms)`
              : `Can't reach the control plane at ${new URL(API_BASE_URL).host}. Start the API, then reload.`}
        </div>
      </div>
    </div>
  );
}
