/**
 * Twyn API Client — Strongly-typed REST interface matching PRD §7.
 */

import {
  Incident,
  FixProposal,
  DryRunResult,
  TwinStatus,
  TwinFidelitySnapshot,
  DriftReport,
  Decision,
  Promotion,
  AuditEntry,
  Policy,
  PolicyVersion,
  PolicyWeights,
  User,
  MttrMetrics,
  BadPromotionRateMetrics,
  AttackCatchRateMetrics,
  HumanInterruptionMetrics,
} from "@/lib/types";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

let authToken: string | null = localStorage.getItem("twyn_auth_token") || null;

export function setAuthToken(token: string | null) {
  authToken = token;
  if (token) {
    localStorage.setItem("twyn_auth_token", token);
  } else {
    localStorage.removeItem("twyn_auth_token");
  }
}

export function getAuthToken(): string | null {
  return authToken;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set("Accept", "application/json");

  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }

  const url = `${API_BASE_URL}${path}`;
  const response = await fetch(url, { ...options, headers });

  if (!response.ok) {
    let errorDetail = `Request failed: ${response.status} ${response.statusText}`;
    try {
      const errJson = await response.json();
      if (errJson.detail) {
        errorDetail = typeof errJson.detail === "string" ? errJson.detail : JSON.stringify(errJson.detail);
      }
    } catch {
      // Ignore JSON parse error
    }
    throw new Error(errorDetail);
  }

  return response.json();
}

export const api = {
  // Auth
  auth: {
    login: (username: string) =>
      request<{ accessToken: string; tokenType: string; expiresIn: number }>("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password: "demo-password" }),
      }),
    me: () => request<User>("/api/v1/auth/me"),
  },

  // Incidents
  incidents: {
    list: (params?: { status?: string; severity?: string; service?: string; page?: number; pageSize?: number }) => {
      const q = new URLSearchParams();
      if (params?.status) q.append("status", params.status);
      if (params?.severity) q.append("severity", params.severity);
      if (params?.service) q.append("service", params.service);
      if (params?.page) q.append("page", String(params.page));
      if (params?.pageSize) q.append("pageSize", String(params.pageSize));
      return request<{ items: Incident[]; total: number; page: number; pageSize: number }>(`/api/v1/incidents?${q.toString()}`);
    },
    get: (id: string) => request<Incident>(`/api/v1/incidents/${id}`),
    cancel: (id: string) => request<Incident>(`/api/v1/incidents/${id}/cancel`, { method: "POST" }),
  },

  // Fix Proposals & Dry-runs
  proposals: {
    listForIncident: (incidentId: string) => request<FixProposal[]>(`/api/v1/incidents/${incidentId}/proposals`),
    get: (id: string) => request<FixProposal>(`/api/v1/proposals/${id}`),
    triggerDryRun: (proposalId: string) => request<DryRunResult>(`/api/v1/proposals/${proposalId}/dry-run`, { method: "POST" }),
    getDryRunResult: (proposalId: string) => request<DryRunResult>(`/api/v1/proposals/${proposalId}/dry-run-result`),
  },

  // Twin
  twin: {
    getStatus: (cluster = "prod-eu-1") => request<TwinStatus>(`/api/v1/twin/status?cluster=${cluster}`),
    getFidelityHistory: (limit = 48) => request<TwinFidelitySnapshot[]>(`/api/v1/twin/fidelity-history?limit=${limit}`),
    resync: (cluster = "prod-eu-1") => request<{ status: string; newTfs: string; timestamp: string }>(`/api/v1/twin/resync?cluster=${cluster}`, { method: "POST" }),
    getDriftReport: (cluster = "prod-eu-1") => request<DriftReport>(`/api/v1/twin/drift-report?cluster=${cluster}`),
  },

  // Decisions
  decisions: {
    list: (params?: { verdict?: string; page?: number; pageSize?: number }) => {
      const q = new URLSearchParams();
      if (params?.verdict) q.append("verdict", params.verdict);
      if (params?.page) q.append("page", String(params.page));
      if (params?.pageSize) q.append("pageSize", String(params.pageSize));
      return request<{ items: Decision[]; total: number; page: number; pageSize: number }>(`/api/v1/decisions?${q.toString()}`);
    },
    get: (id: string) => request<Decision>(`/api/v1/decisions/${id}`),
    approve: (id: string) => request<Decision>(`/api/v1/decisions/${id}/approve`, { method: "POST" }),
    reject: (id: string, reason: string) =>
      request<Decision>(`/api/v1/decisions/${id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      }),
    override: (id: string, verdict: "auto_promoted" | "rejected", reason: string) =>
      request<Decision>(`/api/v1/decisions/${id}/override`, {
        method: "POST",
        body: JSON.stringify({ verdict, reason }),
      }),
  },

  // Promotions
  promotions: {
    get: (id: string) => request<Promotion>(`/api/v1/promotions/${id}`),
    rollback: (id: string) => request<Promotion>(`/api/v1/promotions/${id}/rollback`, { method: "POST" }),
  },

  // Audit
  audit: {
    list: (params?: { entityType?: string; page?: number; pageSize?: number }) => {
      const q = new URLSearchParams();
      if (params?.entityType) q.append("entityType", params.entityType);
      if (params?.page) q.append("page", String(params.page));
      if (params?.pageSize) q.append("pageSize", String(params.pageSize));
      return request<{ items: AuditEntry[]; total: number; page: number; pageSize: number }>(`/api/v1/audit-log?${q.toString()}`);
    },
    getExportUrl: (format: "json" | "csv", entityType?: string) => {
      const q = new URLSearchParams();
      q.append("format", format);
      if (entityType) q.append("entityType", entityType);
      return `${API_BASE_URL}/api/v1/audit-log/export?${q.toString()}`;
    },
  },

  // Policies
  policies: {
    get: () => request<Policy>("/api/v1/policies"),
    updateThreshold: (tfsThreshold: number, reason: string) =>
      request<Policy>("/api/v1/policies/tfs-threshold", {
        method: "PUT",
        body: JSON.stringify({ tfsThreshold, reason }),
      }),
    updateEscalationRules: (escalationSlaMinutes: number, nonTwinnableActionTypes: string[], reason: string) =>
      request<Policy>("/api/v1/policies/escalation-rules", {
        method: "PUT",
        body: JSON.stringify({ escalationSlaMinutes, nonTwinnableActionTypes, reason }),
      }),
    updateWeights: (weights: PolicyWeights, reason: string) =>
      request<Policy>("/api/v1/policies/weights", {
        method: "PUT",
        body: JSON.stringify({ weights, reason }),
      }),
    getHistory: () => request<PolicyVersion[]>("/api/v1/policies/history"),
  },

  // Metrics
  metrics: {
    getMttr: () => request<MttrMetrics>("/api/v1/metrics/mttr"),
    getBadPromotionRate: () => request<BadPromotionRateMetrics>("/api/v1/metrics/bad-promotion-rate"),
    getAttackCatchRate: () => request<AttackCatchRateMetrics>("/api/v1/metrics/attack-catch-rate"),
    getHumanInterruptionRate: () => request<HumanInterruptionMetrics>("/api/v1/metrics/human-interruption-rate"),
  },
};
