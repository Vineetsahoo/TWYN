# Twyn — Product Requirements Document

| | |
|---|---|
| **Version** | 1.0 (Draft) |
| **Status** | Draft for engineering review |
| **Owners** | [Student 1 — Infrastructure/Platform], [Student 2 — Agent/ML] |
| **Last updated** | September 2026 |

---

## 1. Overview

Twyn is a verification-gated autonomous remediation platform for cloud infrastructure. It watches a Kubernetes-based production environment, diagnoses incidents, proposes fixes, and — instead of gating risky actions behind a policy check plus a human approval click (the pattern used by every current commercial "AI SRE" product) — dry-runs every proposed fix against a live **digital twin** of production and computes a **Twin Fidelity Score (TFS)** for how much that twin's verdict can currently be trusted. A fix is auto-promoted only when the twin confirms it works *and* the twin is judged trustworthy; otherwise the decision is escalated to a human with the twin's evidence attached.

This document specifies the system to a production-engineering level of detail: services, APIs, data models, frontend, folder structure, edge-case handling, and how the platform scales beyond a single-cluster demo.

### 1.1 Problem this solves

Commercial autonomous SRE agents (Azure SRE Agent, Resolve AI, Nova AI Ops) all gate action the same way — policy rules plus human sign-off. This has two failure modes: (1) it trusts the agent's own reasoning, which research shows can be hijacked via instructions hidden in ordinary log content, and (2) it depends on sustained human vigilance, which degrades under alert volume ("approval fatigue"). Twyn replaces *trust-by-permission* with *trust-by-proof*.

---

## 2. Goals and Non-Goals

### 2.1 In scope (v1)

- Single production cluster + single paired digital twin cluster, per tenant
- Diagnose → propose → dry-run → score → decide → promote/escalate loop for Kubernetes workload incidents (crash loops, resource exhaustion, bad deploys, latency regressions)
- Human approval dashboard for escalated decisions
- Immutable audit trail of every decision
- Policy configuration (TFS threshold, weights, escalation SLA)
- Evaluation harness to compare "no gate" / "approval gate" / "Twyn gate" side by side

### 2.2 Explicitly out of scope (v1)

- Multi-cloud workload arbitrage / FinOps optimization
- Full natural-language "describe your infra and we'll provision it" architect agent
- Multi-agent swarm coordination over A2A protocol
- Non-Kubernetes targets (bare VMs, serverless-only stacks) — noted as a v2 candidate
- Actions Twyn deems **non-twinnable** (see §11) are never auto-promoted regardless of TFS

---

## 3. Users and Actors

| Actor | Description |
|---|---|
| **On-call engineer (Approver)** | Reviews and approves/rejects escalated decisions |
| **Platform admin** | Configures policy (threshold, weights, SLA), manages RBAC, onboards new clusters |
| **Security reviewer** | Read-only, audits historical decisions and attack-catch outcomes |
| **Twyn Agent** | System actor; diagnoses incidents and proposes fixes |
| **Twyn Decision Gate** | System actor; the automated approver for high-TFS cases |

---

## 4. System Architecture

```
┌────────────────────────┐   telemetry    ┌──────────────────────────┐
│  Production Cluster     │───────────────►│   Agent Orchestrator      │
│  (K8s + workloads +     │                │  (diagnose + propose)     │
│   observability stack)  │                └────────────┬─────────────┘
└───────────▲─────────────┘                             │ FixProposal
            │ promote                                    ▼
┌───────────┴─────────────┐   dry-run      ┌──────────────────────────┐
│     Decision Gate         │◄──────────────│      Digital Twin         │
│ (auto-promote / escalate) │   result+TFS   │  (replica + Trust Scorer) │
└───────────┬───────────────┘               └──────────────────────────┘
            │ escalate
            ▼
┌────────────────────────┐
│  Approval Dashboard      │  ← human-in-the-loop, web frontend
│  (React + WebSocket)     │
└────────────────────────┘
```

All components communicate through the **Backend API** (§7) and a **WebSocket event bus** for real-time dashboard updates. MCP tool servers abstract all cluster-mutating calls so the agent never talks to `kubectl` directly.

### 4.1 Backend services

| Service | Responsibility |
|---|---|
| **Agent Orchestrator** | Consumes incidents, runs the LLM diagnosis/proposal loop (LangGraph/CrewAI), calls MCP tools |
| **Twin Manager** | Provisions and maintains the twin environment, executes dry-runs, reports health deltas |
| **Trust Scorer** | Computes TFS from drift signals on a rolling schedule and on-demand before each decision |
| **Decision Gate** | Applies policy (`TFS ≥ τ` and dry-run confirms recovery → auto-promote; else → escalate) |
| **Promotion Service** | Applies a verified fix to production, confirms application, triggers re-observation, handles rollback |
| **Notification/Escalation Service** | Routes escalations to the dashboard, Slack/webhook, and pages on-call if unactioned within SLA |
| **Audit Service** | Append-only log of every incident, proposal, dry-run, decision, and promotion |
| **Auth Service** | RBAC (admin / approver / viewer), SSO/OAuth2 |
| **Policy Service** | Stores and versions TFS threshold, weights, escalation rules, non-twinnable action list |

---

## 5. Backend Requirements

- Stateless application services behind a message queue for incident intake (see §12 for scaling)
- Every cluster-mutating action goes through an MCP tool wrapper with a least-privilege service account scoped to that action type only
- Twin and production are network-isolated from each other; the twin cannot reach real third-party/production external endpoints unless explicitly allow-listed as a test double
- Every decision must be reconstructable after the fact: reasoning trace, TFS breakdown, and outcome are retained immutably (§7.7)
- No auto-promotion path may exist that bypasses the Decision Gate — this is enforced at the Promotion Service, which refuses to apply any fix that does not carry a valid Decision record with `verdict = auto_promoted` or a human-approved `verdict = escalated → approved`

---

## 6. Data Models

```typescript
interface Incident {
  id: string;
  createdAt: string;                // ISO 8601
  severity: "P1" | "P2" | "P3" | "P4";
  status: "diagnosing" | "proposal_ready" | "dry_running" | "awaiting_approval"
        | "promoted" | "rejected" | "resolved" | "failed";
  service: string;
  cluster: string;
  triggerSource: "alert" | "chaos_test" | "manual";
  rawTelemetryRefs: string[];       // pointers to log/metric snapshots
  diagnosis?: Diagnosis;
}

interface Diagnosis {
  rootCause: string;
  confidence: number;               // 0–1, agent's self-reported confidence (never trusted alone)
  reasoningTrace: ReasoningStep[];
  proposalId?: string;
}

interface FixProposal {
  id: string;
  incidentId: string;
  actionType: "restart_pod" | "rollback_deployment" | "scale" | "patch_config" | "custom_script";
  actionPayload: Record<string, unknown>;
  twinnable: boolean;                // false → routes straight to human, never scored
  createdAt: string;
}

interface DryRunResult {
  id: string;
  proposalId: string;
  startedAt: string;
  completedAt?: string;
  outcome: "confirmed_fix" | "no_effect" | "made_worse" | "inconclusive"
         | "timed_out" | "twin_unavailable";
  healthDelta: Record<string, number>;
  tfsAtDecision: number;
}

interface TwinFidelitySnapshot {
  timestamp: string;
  trafficSimilarity: number;        // 0–1
  configParity: number;             // 0–1
  dataFreshnessSeconds: number;
  twinStability: number;            // 0–1
  tfs: number;                      // weighted composite, see PRD §Twin Fidelity Score
}

interface Decision {
  id: string;
  proposalId: string;
  dryRunResultId: string;
  verdict: "auto_promoted" | "escalated" | "rejected";
  tfsAtDecision: number;
  thresholdAtDecision: number;
  reason: string;
  decidedAt: string;
  decidedBy: "system" | { userId: string };
}

interface Promotion {
  id: string;
  decisionId: string;
  appliedAt: string;
  status: "applied" | "rolled_back" | "failed";
  rollbackOf?: string;
}

interface AuditEntry {
  id: string;
  entityType: "incident" | "proposal" | "dry_run" | "decision" | "promotion" | "policy_change";
  entityId: string;
  actor: "system" | { userId: string };
  action: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  timestamp: string;
}

interface Policy {
  tfsThreshold: number;                                  // τ
  weights: { traffic: number; configParity: number; dataFreshness: number; stability: number };
  escalationSlaMinutes: number;
  nonTwinnableActionTypes: string[];
}
```

---

## 7. API Specification

Base URL: `/api/v1`. All endpoints require a bearer token except `/healthz` and `/readyz`. All list endpoints support `?page`, `?pageSize`, and relevant filters.

### 7.1 Auth

| Method | Path | Description |
|---|---|---|
| POST | `/auth/login` | Exchange credentials/SSO token for a session token |
| POST | `/auth/refresh` | Refresh an expiring session token |
| POST | `/auth/logout` | Invalidate the current session |
| GET | `/auth/me` | Current user, role, permitted clusters |

### 7.2 Incidents

| Method | Path | Description |
|---|---|---|
| GET | `/incidents` | List incidents; filter by `status`, `severity`, `service`, `cluster`, `from`/`to` |
| GET | `/incidents/{id}` | Full incident detail including diagnosis and linked proposal |
| POST | `/incidents` | *(internal, alert-webhook only)* create an incident from an upstream alert |
| POST | `/incidents/{id}/cancel` | Abort an in-flight remediation; requires `admin` or `approver` role |

### 7.3 Fix proposals & dry-runs

| Method | Path | Description |
|---|---|---|
| GET | `/incidents/{id}/proposals` | Proposals generated for an incident |
| GET | `/proposals/{id}` | Proposal detail |
| POST | `/proposals/{id}/dry-run` | Trigger (or re-trigger) a twin dry-run |
| GET | `/proposals/{id}/dry-run-result` | Latest dry-run outcome and TFS at decision time |

### 7.4 Twin

| Method | Path | Description |
|---|---|---|
| GET | `/twin/status` | Current twin health + live TFS breakdown |
| GET | `/twin/fidelity-history` | Time series of TFS and its components |
| POST | `/twin/resync` | Force a twin resync from production (config + sanitized data) |
| GET | `/twin/drift-report` | Human-readable breakdown of current drift sources |

### 7.5 Decisions

| Method | Path | Description |
|---|---|---|
| GET | `/decisions` | List decisions; filter by `verdict`, `cluster`, `from`/`to` |
| GET | `/decisions/{id}` | Decision detail, including full TFS breakdown and twin evidence |
| POST | `/decisions/{id}/approve` | Human approves an escalated decision (role: `approver`) |
| POST | `/decisions/{id}/reject` | Human rejects, with required `reason` field |
| POST | `/decisions/{id}/override` | Admin manual override in either direction, always logged with elevated audit severity |

### 7.6 Promotions

| Method | Path | Description |
|---|---|---|
| GET | `/promotions/{id}` | Promotion detail and current status |
| POST | `/promotions/{id}/rollback` | Roll back an applied fix; creates a new linked `Promotion` record |

### 7.7 Audit

| Method | Path | Description |
|---|---|---|
| GET | `/audit-log` | Paginated, filterable, immutable log |
| GET | `/audit-log/{id}` | Single entry detail |
| GET | `/audit-log/export` | CSV/JSON export for compliance review |

### 7.8 Policy

| Method | Path | Description |
|---|---|---|
| GET | `/policies` | Current active policy |
| PUT | `/policies/tfs-threshold` | Update τ (admin only, versioned) |
| PUT | `/policies/escalation-rules` | Update SLA and paging rules |
| GET | `/policies/history` | Full version history of policy changes |

### 7.9 Metrics

| Method | Path | Description |
|---|---|---|
| GET | `/metrics/mttr` | Mean time to resolution, filterable by gating mode |
| GET | `/metrics/bad-promotion-rate` | Promotions that made an incident worse |
| GET | `/metrics/attack-catch-rate` | Injected-attack detection rate (evaluation mode) |
| GET | `/metrics/human-interruption-rate` | Escalations per N incidents |
| GET | `/healthz` / `/readyz` | Kubernetes liveness/readiness probes |

### 7.10 WebSocket

`WS /ws/live` — authenticated, streams events for the dashboard's live feed.

---

## 8. Frontend Requirements

React SPA, real-time via WebSocket feed, role-aware rendering (`viewer`, `approver`, `admin`).
Pages: Live Incident Feed, Incident Detail, Twin Health Monitor, Approval Queue, Audit Trail, Policy Settings, Metrics Dashboard.

---

## 9. Twin Fidelity Score (TFS)

```
TFS = w1·traffic_similarity + w2·config_parity + w3·data_freshness + w4·twin_stability
```

Auto-promotion requires `TFS ≥ τ` **and** `dry_run.outcome == "confirmed_fix"`.

---

## 10. Folder Structure

Specified monorepo layout across `apps/`, `infra/`, `benchmarks/`, `docs/`, `scripts/`.

---

## 11. Edge Cases

18 operational and security edge cases specified for verification-gated remediation.

---

## 12. Scaling Strategy

Ephemeral twins, worker autoscaling via KEDA, event-driven drift signal pipeline, tenant-partitioned audit store, blue/green control plane deployment.

---

## 13. Non-Functional Requirements

Bounded latency, control-plane high availability, least-privilege security, immutable auditability.

---

## 14. Rollout Plan

MVP → Beta → v1 (production-level).
