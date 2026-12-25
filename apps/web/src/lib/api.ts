/**
 * Twyn API client: typed REST calls matching PRD section 7.
 */
import type {
  AttackCatchRateMetrics,
  ClusterEvent,
  ClusterInfo,
  DeploymentInfo,
  DryRunJob,
  NodeInfo,
  PodInfo,
  AuditEntry,
  BadPromotionRateMetrics,
  Decision,
  DriftReport,
  DryRunResult,
  FixProposal,
  HumanInterruptionMetrics,
  Incident,
  ManagedUser,
  MttrMetrics,
  Policy,
  PolicyVersion,
  PolicyWeights,
  Promotion,
  SsoConfig,
  TwinFidelitySnapshot,
  TwinStatus,
  User,
} from "./types";

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
export const WS_BASE_URL = import.meta.env.VITE_WS_URL || "ws://localhost:8000";
const TOKEN_KEY = "twyn_auth_token";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** localStorage can be missing or throw (private mode, sandboxed frames); the session then lasts one page load. */
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v) localStorage.setItem(k, v);
      else localStorage.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  },
};
export const safeStorage = store;

let authToken: string | null = store.get(TOKEN_KEY);

export function setAuthToken(token: string | null) {
  authToken = token;
  store.set(TOKEN_KEY, token);
}

export const getAuthToken = () => authToken;

/** Fired when an authenticated request is rejected; the auth store signs the user out. */
export const UNAUTHORIZED_EVENT = "twyn:unauthorized";

async function raw(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (authToken) headers.set("Authorization", `Bearer ${authToken}`);

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  } catch {
    throw new ApiError(0, `Cannot reach the Twyn API at ${API_BASE_URL}`);
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j.detail) detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch {
      /* not JSON */
    }
    if (res.status === 401 && authToken && !path.startsWith("/api/v1/auth/login") && !path.startsWith("/api/v1/auth/password")) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new ApiError(res.status, detail);
  }
  return res;
}

const request = async <T>(path: string, options?: RequestInit) => (await raw(path, options)).json() as Promise<T>;

/** Like request(), but resolves to null on 404 (for optional resources). */
async function optional<T>(path: string): Promise<T | null> {
  try {
    return await request<T>(path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

const qs = (params: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.append(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

type Token = { accessToken: string; tokenType: string; expiresIn: number };
type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const api = {
  health: async () => {
    const t0 = performance.now();
    const res = await request<{ status: string }>("/healthz");
    return { ...res, latencyMs: Math.round(performance.now() - t0) };
  },

  auth: {
    login: (username: string, password: string) =>
      request<Token>("/api/v1/auth/login", {
        method: "POST",
        ...json({ username, password }),
      }),
    me: () => request<User>("/api/v1/auth/me"),
    logout: () => request<{ message: string }>("/api/v1/auth/logout", { method: "POST" }),
    ssoConfig: () => request<SsoConfig>("/api/v1/auth/sso/config"),
    /** Where the browser goes to start single sign-on; the API sends it on to the provider. */
    ssoLoginUrl: (returnTo: string) => `${API_BASE_URL}/api/v1/auth/sso/login${qs({ returnTo })}`,
    /** Trades the one-time code from the SSO callback for a session token. */
    ssoExchange: (code: string) => request<Token>("/api/v1/auth/sso/exchange", { method: "POST", ...json({ code }) }),
    /** Ends every session of yours, so the reply carries a fresh token. */
    changePassword: (currentPassword: string, newPassword: string) =>
      request<Token>("/api/v1/auth/password", { method: "POST", ...json({ currentPassword, newPassword }) }),
  },

  users: {
    list: () => request<ManagedUser[]>("/api/v1/users"),
    create: (body: { username: string; displayName: string; role: string; clusters: string[]; password?: string; generatePassword?: boolean }) =>
      request<{ user: ManagedUser; password: string | null }>("/api/v1/users", { method: "POST", ...json(body) }),
    update: (id: string, body: Partial<{ displayName: string; role: string; clusters: string[]; active: boolean }>) =>
      request<ManagedUser>(`/api/v1/users/${encodeURIComponent(id)}`, { method: "PATCH", ...json(body) }),
    resetPassword: (id: string, body: { password?: string; generate?: boolean }) =>
      request<{ password: string | null }>(`/api/v1/users/${encodeURIComponent(id)}/password`, { method: "POST", ...json(body) }),
  },

  incidents: {
    list: (p: { status?: string; severity?: string; service?: string; page?: number; pageSize?: number } = {}) =>
      request<Page<Incident>>(`/api/v1/incidents${qs(p)}`),
    get: (id: string) => request<Incident>(`/api/v1/incidents/${id}`),
    create: (body: { service: string; cluster: string; severity: string; triggerSource: string }) =>
      request<Incident>("/api/v1/incidents", { method: "POST", ...json(body) }),
    cancel: (id: string) => request<Incident>(`/api/v1/incidents/${id}/cancel`, { method: "POST" }),
  },

  proposals: {
    listForIncident: (incidentId: string) => request<FixProposal[]>(`/api/v1/incidents/${incidentId}/proposals`),
    get: (id: string) => request<FixProposal>(`/api/v1/proposals/${id}`),
    /** Starts the dry-run in the background (202); watch the live feed or poll dryRunResult. */
    triggerDryRun: (id: string) => request<DryRunJob>(`/api/v1/proposals/${id}/dry-run`, { method: "POST" }),
    dryRunResult: (id: string) => optional<DryRunResult>(`/api/v1/proposals/${id}/dry-run-result`),
  },

  clusters: {
    list: () => request<ClusterInfo[]>("/api/v1/clusters"),
    nodes: (c: string) => request<NodeInfo[]>(`/api/v1/clusters/${encodeURIComponent(c)}/nodes`),
    deployments: (c: string) => request<DeploymentInfo[]>(`/api/v1/clusters/${encodeURIComponent(c)}/deployments`),
    pods: (c: string) => request<PodInfo[]>(`/api/v1/clusters/${encodeURIComponent(c)}/pods`),
    events: (c: string, limit = 50) => request<ClusterEvent[]>(`/api/v1/clusters/${encodeURIComponent(c)}/events?limit=${limit}`),
  },

  twin: {
    status: () => request<TwinStatus>("/api/v1/twin/status"),
    history: (limit = 96) => request<TwinFidelitySnapshot[]>(`/api/v1/twin/fidelity-history?limit=${limit}`),
    resync: () => request<{ status: string; newTfs: string; timestamp: string }>("/api/v1/twin/resync", { method: "POST" }),
    drift: () => request<DriftReport>("/api/v1/twin/drift-report"),
  },

  decisions: {
    list: (p: { verdict?: string; page?: number; pageSize?: number } = {}) =>
      request<Page<Decision>>(`/api/v1/decisions${qs(p)}`),
    get: (id: string) => request<Decision>(`/api/v1/decisions/${id}`),
    approve: (id: string) => request<Decision>(`/api/v1/decisions/${id}/approve`, { method: "POST" }),
    reject: (id: string, reason: string) =>
      request<Decision>(`/api/v1/decisions/${id}/reject`, { method: "POST", ...json({ reason }) }),
    override: (id: string, verdict: "auto_promoted" | "rejected", reason: string) =>
      request<Decision>(`/api/v1/decisions/${id}/override`, { method: "POST", ...json({ verdict, reason }) }),
  },

  promotions: {
    list: (decisionId?: string) => request<Promotion[]>(`/api/v1/promotions${qs({ decisionId })}`),
    rollback: (id: string) => request<Promotion>(`/api/v1/promotions/${id}/rollback`, { method: "POST" }),
  },

  audit: {
    list: (p: { entityType?: string; page?: number; pageSize?: number } = {}) =>
      request<Page<AuditEntry>>(`/api/v1/audit-log${qs(p)}`),
    export: async (format: "json" | "csv", entityType?: string) =>
      (await raw(`/api/v1/audit-log/export${qs({ format, entityType })}`)).blob(),
  },

  policies: {
    get: () => request<Policy>("/api/v1/policies"),
    history: () => request<PolicyVersion[]>("/api/v1/policies/history"),
    updateThreshold: (tfsThreshold: number, reason: string) =>
      request<Policy>("/api/v1/policies/tfs-threshold", { method: "PUT", ...json({ tfsThreshold, reason }) }),
    updateWeights: (weights: PolicyWeights, reason: string) =>
      request<Policy>("/api/v1/policies/weights", { method: "PUT", ...json({ weights, reason }) }),
    updateEscalationRules: (escalationSlaMinutes: number, nonTwinnableActionTypes: string[], reason: string) =>
      request<Policy>("/api/v1/policies/escalation-rules", {
        method: "PUT",
        ...json({ escalationSlaMinutes, nonTwinnableActionTypes, reason }),
      }),
  },

  metrics: {
    mttr: () => request<MttrMetrics>("/api/v1/metrics/mttr"),
    badPromotionRate: () => request<BadPromotionRateMetrics>("/api/v1/metrics/bad-promotion-rate"),
    attackCatchRate: () => request<AttackCatchRateMetrics>("/api/v1/metrics/attack-catch-rate"),
    humanInterruptionRate: () => request<HumanInterruptionMetrics>("/api/v1/metrics/human-interruption-rate"),
  },
};
