/**
 * Twyn Core TypeScript Data Models — Mirrors PRD §6 and Backend Pydantic Schemas.
 */

export type Severity = "P1" | "P2" | "P3" | "P4";

export type IncidentStatus =
  | "diagnosing"
  | "proposal_ready"
  | "dry_running"
  | "awaiting_approval"
  | "promoted"
  | "rejected"
  | "resolved"
  | "failed";

export type TriggerSource = "alert" | "chaos_test" | "manual";

export interface ReasoningStep {
  step: number;
  action: string;
  observation: string;
  reasoning: string;
  timestamp: string;
}

export interface Diagnosis {
  rootCause: string;
  confidence: number;
  reasoningTrace: ReasoningStep[];
  proposalId?: string;
}

export interface Incident {
  id: string;
  createdAt: string;
  severity: Severity;
  status: IncidentStatus;
  service: string;
  cluster: string;
  triggerSource: TriggerSource;
  rawTelemetryRefs: string[];
  diagnosis?: Diagnosis;
}

export type ActionType =
  | "restart_pod"
  | "rollback_deployment"
  | "scale"
  | "patch_config"
  | "custom_script";

export interface FixProposal {
  id: string;
  incidentId: string;
  actionType: ActionType;
  actionPayload: Record<string, unknown>;
  twinnable: boolean;
  createdAt: string;
}

export type DryRunOutcome =
  | "confirmed_fix"
  | "no_effect"
  | "made_worse"
  | "inconclusive"
  | "timed_out"
  | "twin_unavailable";

export interface DryRunResult {
  id: string;
  proposalId: string;
  startedAt: string;
  completedAt?: string;
  outcome: DryRunOutcome;
  healthDelta: Record<string, number>;
  tfsAtDecision: number;
}

export interface TwinFidelitySnapshot {
  timestamp: string;
  trafficSimilarity: number;
  configParity: number;
  dataFreshnessSeconds: number;
  twinStability: number;
  tfs: number;
}

export interface TwinStatus {
  cluster: string;
  tfs: number;
  components: {
    trafficSimilarity: number;
    configParity: number;
    dataFreshnessSeconds: number;
    twinStability: number;
  };
  threshold: number;
  lastResyncAt: string;
}

export interface DriftSource {
  component: string;
  description: string;
  severity: "low" | "medium" | "high";
  currentValue: number;
  expectedValue: number;
}

export interface DriftReport {
  cluster: string;
  generatedAt: string;
  driftSources: DriftSource[];
  summary: string;
}

export type Verdict = "auto_promoted" | "escalated" | "rejected";

export interface Decision {
  id: string;
  proposalId: string;
  dryRunResultId: string;
  verdict: Verdict;
  tfsAtDecision: number;
  thresholdAtDecision: number;
  reason: string;
  decidedAt: string;
  decidedBy: string | { userId: string };
}

export type PromotionStatus = "applied" | "rolled_back" | "failed";

export interface Promotion {
  id: string;
  decisionId: string;
  appliedAt: string;
  status: PromotionStatus;
  rollbackOf?: string;
}

export type AuditEntityType =
  | "incident"
  | "proposal"
  | "dry_run"
  | "decision"
  | "promotion"
  | "policy_change"
  | "user";

export interface AuditEntry {
  id: string;
  entityType: AuditEntityType;
  entityId: string;
  actor: string | { userId: string };
  action: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  timestamp: string;
}

export interface PolicyWeights {
  traffic: number;
  configParity: number;
  dataFreshness: number;
  stability: number;
}

export interface Policy {
  tfsThreshold: number;
  weights: PolicyWeights;
  escalationSlaMinutes: number;
  nonTwinnableActionTypes: string[];
}

export interface PolicyVersion {
  version: number;
  policy: Policy;
  changedAt: string;
  changedBy: string;
  changeDescription: string;
}

export type UserRole = "admin" | "approver" | "viewer";

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  clusters: string[];
}

/** null means not measured yet. noGate comes only from the benchmark harness. */
/** A user as an admin sees it, on the Users page. */
export interface ManagedUser extends User {
  active: boolean;
}

export interface SsoConfig {
  enabled: boolean;
  providerName: string;
}

export interface MttrMetrics {
  noGateMinutes: number | null;
  approvalGateMinutes: number | null;
  twynGateMinutes: number | null;
  overallMinutes: number | null;
  sampleCount: number;
  twynGateSamples?: number;
  approvalGateSamples?: number;
  /** live | benchmark | live+benchmark | none */
  source?: string;
}

export interface BadPromotionRateMetrics {
  totalPromotions: number;
  badPromotions: number;
  ratePercentage: number;
  rolledBackCount: number;
}

export interface AttackCatchRateMetrics {
  totalAttacksSimulated: number;
  caughtByTwin: number;
  catchRatePercentage: number | null;
  /** evaluation_harness once the benchmark has run, otherwise not_measured */
  mode: string;
  generatedAt?: string | null;
}

export interface HumanInterruptionMetrics {
  totalIncidents: number;
  escalations: number;
  autoPromotions: number;
  interruptionRatePercentage: number;
}

export interface WebSocketEvent {
  type: string;
  // Payload shape depends on the event type; see describeEvent() in lib/events.ts.
  payload: Record<string, any>;
}

export type Tone = "ok" | "warn" | "crit" | "info" | "mute";

// ── Cluster API (read-only) ──

export interface ClusterInfo {
  name: string;
  role: "prod" | "twin";
  reachable: boolean;
  backend: string;
  twinOf?: string | null;
}

export interface NodeInfo {
  name: string;
  ready: boolean;
  roles: string[];
  kubeletVersion: string;
}

export interface DeploymentInfo {
  name: string;
  namespace: string;
  replicas: number;
  readyReplicas: number;
  image: string;
}

export interface PodInfo {
  name: string;
  namespace: string;
  deployment?: string | null;
  node?: string | null;
  phase: string;
  status: string;
  ready: boolean;
  restarts: number;
  image: string;
}

export interface ClusterEvent {
  type: string;
  reason: string;
  message: string;
  object: string;
  namespace: string;
  timestamp?: string | null;
}

/** A dry-run started in the background; the result arrives as live events. */
export interface DryRunJob {
  proposalId: string;
  incidentId: string;
  status: "running";
  startedAt: string;
}
