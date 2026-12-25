import type { IncidentBundle } from "@/lib/queries";
import type { Decision, DryRunResult, FixProposal, Incident, Promotion } from "@/lib/types";

export const incident = (over: Partial<Incident> = {}): Incident => ({
  id: "inc-1",
  createdAt: "2026-01-01T00:00:00Z",
  severity: "P2",
  status: "diagnosing",
  service: "payment-service",
  cluster: "prod-eu-1",
  triggerSource: "alert",
  rawTelemetryRefs: [],
  ...over,
});
export const diagnosis = { rootCause: "bad release", confidence: 0.86, reasoningTrace: [], proposalId: "prop-1" };
export const proposal = (over: Partial<FixProposal> = {}): FixProposal => ({
  id: "prop-1",
  incidentId: "inc-1",
  actionType: "rollback_deployment",
  actionPayload: {},
  twinnable: true,
  createdAt: "2026-01-01T00:00:00Z",
  ...over,
});
export const dryRun = (outcome: DryRunResult["outcome"]): DryRunResult => ({
  id: "dr-1",
  proposalId: "prop-1",
  startedAt: "2026-01-01T00:00:00Z",
  outcome,
  healthDelta: {},
  tfsAtDecision: 0.92,
});
export const decision = (over: Partial<Decision> = {}): Decision => ({
  id: "dec-1",
  proposalId: "prop-1",
  dryRunResultId: "dr-1",
  verdict: "auto_promoted",
  tfsAtDecision: 0.92,
  thresholdAtDecision: 0.8,
  reason: "r",
  decidedAt: "2026-01-01T00:00:00Z",
  decidedBy: "system",
  ...over,
});
export const promotion = (over: Partial<Promotion> = {}): Promotion => ({
  id: "prom-1",
  decisionId: "dec-1",
  appliedAt: "2026-01-01T00:00:00Z",
  status: "applied",
  ...over,
});
export const bundle = (over: Partial<IncidentBundle> = {}): IncidentBundle => ({
  incident: incident(),
  proposal: null,
  dryRun: null,
  decision: null,
  promotions: [],
  ...over,
});
