/**
 * Demo mode (VITE_DEMO=1): the dashboard runs with no backend.
 *
 * fetch() calls to the API are answered from fixtures.json, a recording of the real API's
 * responses on its demo dataset, with every timestamp moved forward so ages read as they did
 * when it was recorded. Writes (approve, resync, policy changes…) answer plausibly and update
 * the in-memory data, and a fake live feed nudges the twin's fidelity every few seconds.
 * Nothing here ships in the normal build.
 */
import raw from "./fixtures.json";
import { safeStorage } from "@/lib/api";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Fixtures {
  users: Record<string, Json>;
  responses: Record<string, { status: number; body: Json }>;
  recordedAt: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const shift = Date.now() - new Date((raw as Fixtures).recordedAt).getTime();
const moveTimes = (v: Json): Json => {
  if (typeof v === "string" && ISO.test(v)) {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? v : new Date(t + shift).toISOString();
  }
  if (Array.isArray(v)) return v.map(moveTimes);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, moveTimes(x)]));
  return v;
};

const data: Fixtures = { ...(raw as Fixtures), responses: moveTimes((raw as Fixtures).responses) };
const R = data.responses;
// The recording predates these fields: say where the demo's figures would come from.
if (R["/api/v1/metrics/mttr"]) R["/api/v1/metrics/mttr"].body.source ??= "live+benchmark";
const now = () => new Date().toISOString();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const TOKEN_KEY = "twyn_demo_user";
let user: string | null = safeStorage.get(TOKEN_KEY);

function get(path: string, search: URLSearchParams): Json | undefined {
  if (path === "/api/v1/auth/sso/config") return { enabled: false, providerName: "" };
  if (path === "/api/v1/users") {
    if (!user || data.users[user]?.role !== "admin") throw [403, "Admins only"];
    return demoUsers();
  }
  const key = path + (search.toString() ? `?${search}` : "");
  if (R[key]) return clone(R[key].body);
  // Same path, other query: filter a recorded list.
  const base = Object.keys(R).find((k) => k.split("?")[0] === path);
  if (!base) return undefined;
  const body = clone(R[base].body);
  const items: Json[] | undefined = Array.isArray(body) ? body : body?.items;
  if (!items) return body;
  let out = items;
  for (const f of ["entityType", "verdict", "status", "severity", "decisionId"]) {
    const v = search.get(f);
    if (v) out = out.filter((x) => x[f] === v);
  }
  if (Array.isArray(body)) return out;
  return { ...body, items: out, total: out.length };
}

/** Replace one object inside every recorded response that holds it. */
function update(match: (x: Json) => boolean, patch: (x: Json) => void) {
  const walk = (v: Json) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (match(v)) patch(v);
      Object.values(v).forEach(walk);
    }
  };
  Object.values(R).forEach((r) => walk(r.body));
}

const incidentOf = (proposalId: string) => R[`/api/v1/proposals/${proposalId}`]?.body?.incidentId ??
  Object.values(R).flatMap((r) => (Array.isArray(r.body) ? r.body : [])).find((p: Json) => p?.id === proposalId)?.incidentId;

function decide(id: string, verdict: string, reason: string) {
  let decision: Json;
  update(
    (x) => x.id === id && "verdict" in x,
    (x) => {
      x.verdict = verdict;
      x.reason = reason;
      x.decidedAt = now();
      x.decidedBy = { userId: user ?? "approver" };
      decision = clone(x);
    },
  );
  if (decision) {
    const inc = incidentOf(decision.proposalId);
    update((x) => x.id === inc && "service" in x, (x) => (x.status = verdict === "rejected" ? "rejected" : "promoted"));
    const esc = R["/api/v1/decisions?verdict=escalated&pageSize=100"];
    if (esc) esc.body.items = esc.body.items.filter((d: Json) => d.id !== id);
    if (verdict !== "rejected") R[`/api/v1/promotions?decisionId=${id}`] = { status: 200, body: [{ id: `promo-${id}`, decisionId: id, appliedAt: now(), status: "applied" }] };
    emit("decision.made", { ...decision });
  }
  return decision;
}

/** Accounts added or changed on the Users page; they last one page load, like the rest of the demo. */
const userEdits: Record<string, Json> = {};
const demoUsers = () => [
  ...Object.values(data.users as Record<string, Json>).map((u) => ({ active: true, ...u, ...userEdits[u.id] })),
  ...Object.values(userEdits).filter((u) => u.created),
];
const demoPassword = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");

function post(path: string, body: Json): Json | undefined {
  let m: RegExpMatchArray | null;
  if (path === "/api/v1/users") {
    if (demoUsers().some((u) => u.username === body.username)) throw [409, "That username is taken"];
    const u = { id: `user-${body.username}`, username: body.username, displayName: body.displayName, role: body.role, clusters: body.clusters, active: true, created: true };
    userEdits[u.id] = u;
    return { user: u, password: body.generatePassword ? demoPassword() : null };
  }
  if ((m = path.match(/^\/api\/v1\/users\/([^/]+)\/password$/))) return { password: demoPassword() };
  if ((m = path.match(/^\/api\/v1\/users\/([^/]+)$/))) {
    const u = demoUsers().find((x) => x.id === m![1]);
    if (!u) return undefined;
    userEdits[u.id] = { ...userEdits[u.id], ...body };
    return { ...u, ...body };
  }
  if (path === "/api/v1/auth/login") {
    if (!data.users[body.username] || body.password !== "demo-password") throw [401, "Invalid username or password"];
    user = body.username;
    safeStorage.set(TOKEN_KEY, body.username);
    return { accessToken: `demo.${body.username}`, tokenType: "bearer", expiresIn: 3600 };
  }
  if (path === "/api/v1/auth/logout") {
    user = null;
    safeStorage.set(TOKEN_KEY, null);
    return { message: "Signed out" };
  }
  if (path === "/api/v1/twin/resync") {
    const s = R["/api/v1/twin/status"].body;
    s.components.dataFreshnessSeconds = 4;
    s.components.configParity = Math.min(1, s.components.configParity + 0.03);
    s.tfs = Math.min(0.99, +(s.tfs + 0.02).toFixed(3));
    s.lastResyncAt = now();
    emit("twin.tfs_updated", { tfs: s.tfs });
    return { status: "resynced", newTfs: s.tfs.toFixed(3), timestamp: now() };
  }
  if ((m = path.match(/^\/api\/v1\/decisions\/([^/]+)\/approve$/))) return decide(m[1], "auto_promoted", "Approved by a human after reviewing the twin's evidence");
  if ((m = path.match(/^\/api\/v1\/decisions\/([^/]+)\/reject$/))) return decide(m[1], "rejected", body?.reason ?? "Rejected by a human");
  if ((m = path.match(/^\/api\/v1\/decisions\/([^/]+)\/override$/))) return decide(m[1], body.verdict, body?.reason ?? "Overridden by an admin");
  if ((m = path.match(/^\/api\/v1\/proposals\/([^/]+)\/dry-run$/))) {
    const id = m[1];
    const inc = incidentOf(id);
    update((x) => x.id === inc && "service" in x, (x) => (x.status = "dry_running"));
    emit("incident.updated", { incidentId: inc, status: "dry_running" });
    setTimeout(() => {
      update((x) => x.id === inc && "service" in x, (x) => (x.status = "promoted"));
      emit("dry_run.completed", { proposalId: id, outcome: "confirmed_fix" });
    }, 5000);
    return { proposalId: id, incidentId: inc, status: "running", startedAt: now() };
  }
  if ((m = path.match(/^\/api\/v1\/incidents\/([^/]+)\/cancel$/))) {
    let out: Json;
    update((x) => x.id === m![1] && "service" in x, (x) => ((x.status = "rejected"), (out = clone(x))));
    return out;
  }
  if ((m = path.match(/^\/api\/v1\/promotions\/([^/]+)\/rollback$/))) return { id: `rb-${m[1]}`, decisionId: "", appliedAt: now(), status: "applied", rollbackOf: m[1] };
  if (path.startsWith("/api/v1/policies/")) {
    const p = R["/api/v1/policies"].body;
    if (body.tfsThreshold != null) {
      p.tfsThreshold = body.tfsThreshold;
      R["/api/v1/twin/status"].body.threshold = body.tfsThreshold;
    }
    if (body.weights) p.weights = body.weights;
    if (body.escalationSlaMinutes != null) p.escalationSlaMinutes = body.escalationSlaMinutes;
    if (body.nonTwinnableActionTypes) p.nonTwinnableActionTypes = body.nonTwinnableActionTypes;
    const hist = R["/api/v1/policies/history"]?.body;
    if (Array.isArray(hist)) hist.unshift({ version: (hist[0]?.version ?? 0) + 1, policy: clone(p), changedAt: now(), changedBy: user ?? "admin", changeDescription: body.reason ?? "Policy change" });
    emit("policy.updated", {});
    return clone(p);
  }
  if (path === "/api/v1/incidents") return { id: "inc-010", createdAt: now(), status: "diagnosing", rawTelemetryRefs: [], ...body };
  return undefined;
}

/* ── Live feed ─────────────────────────────────────────────────────── */

const sockets = new Set<FakeSocket>();
function emit(type: string, payload: Json) {
  setTimeout(() => sockets.forEach((s) => s.onmessage?.({ data: JSON.stringify({ type, payload }) } as MessageEvent)), 250);
}

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      sockets.add(this);
      this.onopen?.(new Event("open"));
    }, 300);
  }
  send() {}
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    sockets.delete(this);
    this.onclose?.({ code: 1000 } as CloseEvent);
  }
}

// Fidelity drifts a little, like a live twin.
setInterval(() => {
  const s = R["/api/v1/twin/status"]?.body;
  if (!s || !sockets.size) return;
  const t = Math.max(0.81, Math.min(0.94, s.tfs + (Math.random() - 0.5) * 0.012));
  s.tfs = +t.toFixed(3);
  s.components.dataFreshnessSeconds = Math.max(3, Math.round(s.components.dataFreshnessSeconds + (Math.random() - 0.4) * 12));
  emit("twin.tfs_updated", { tfs: s.tfs });
}, 7000);

/* ── Install ───────────────────────────────────────────────────────── */

const reply = (status: number, body: Json) =>
  new Response(JSON.stringify(body), { status, statusText: status === 200 ? "OK" : "Error", headers: { "Content-Type": "application/json" } });

export function installDemo(base: string) {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!url.href.startsWith(base)) return realFetch(input, init);
    await new Promise((r) => setTimeout(r, 120 + Math.random() * 160));
    const path = url.pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === "/healthz") return reply(200, { status: "ok", service: "twyn-control-plane" });
    if (path === "/api/v1/auth/me") return user && data.users[user] ? reply(200, data.users[user]) : reply(401, { detail: "Not signed in" });
    if (path.startsWith("/api/v1/audit-log/export")) return new Response(JSON.stringify(get("/api/v1/audit-log", new URLSearchParams())), { status: 200 });
    if (path === "/api/v1/auth/sso/config") return reply(200, { enabled: false, providerName: "" });
    if (path !== "/api/v1/auth/login" && !user) return reply(401, { detail: "Not signed in" });
    try {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const out = method === "GET" ? get(path, url.searchParams) : post(path, body);
      if (out === undefined) return reply(404, { detail: "Not found" });
      return reply(200, out);
    } catch (e) {
      if (Array.isArray(e)) return reply(e[0], { detail: e[1] });
      throw e;
    }
  };
  (window as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
}
