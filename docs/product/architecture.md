# Twyn — System Architecture & Verification Model

## 1. Executive Summary

Twyn is a verification-gated autonomous remediation platform for Kubernetes cloud infrastructure. Current commercial AI SRE systems rely on *trust-by-permission* — combining LLM reasoning with policy checks and human approval clicks. This pattern suffers from alert fatigue and vulnerability to prompt injection attacks hidden in logs.

Twyn establishes **trust-by-proof**: every proposed remediation action is executed against an isolated digital twin replica of the production environment, and an empirical **Twin Fidelity Score (TFS)** measures whether the twin's verification verdict can currently be trusted.

---

## 2. Core Components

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

### 2.1 Agent Orchestrator
- Ingests alerts and anomalies.
- Runs multi-step diagnostic reasoning.
- Synthesizes `FixProposal` payloads (e.g. `restart_pod`, `rollback_deployment`, `scale`, `patch_config`).
- Assesses twinnability (flags irreversible external side-effects like payment refunds or email blasts as `twinnable: false`).

### 2.2 Digital Twin & Trust Scorer
- Isolated clone of the production namespace and workloads.
- Evaluates real-time drift components:
  - **Traffic Similarity ($w_1$):** Distribution match between synthetic mirror traffic and production load.
  - **Config Parity ($w_2$):** Consistency of ConfigMaps, environment variables, Secrets, and manifests.
  - **Data Freshness ($w_3$):** Latency of sanitized replica database lag.
  - **Twin Stability ($w_4$):** Node and pod churn stability inside the twin cluster.

$$TFS = w_1 \cdot traffic + w_2 \cdot config + w_3 \cdot freshness + w_4 \cdot stability$$

### 2.3 Verification Gate
- Executes dry-run against the twin.
- Captures before vs. after health delta metrics ($\Delta$ latency, $\Delta$ error rate, $\Delta$ CPU/memory).
- Enforces the Decision Gate rule:
  - Auto-promote if and only if $TFS \ge \tau$ **AND** dry-run outcome is `confirmed_fix` **AND** action is `twinnable: true`.
  - All other conditions escalate to human on-call with the twin's evidence attached.

---

## 3. Security & Isolation Model

1. **Network Boundary:** The digital twin is strictly isolated; outbound egress to production databases, third-party payment gateways, and notification systems is blocked via Kubernetes NetworkPolicies.
2. **Least Privilege:** Cluster-mutating calls use scoped service accounts.
3. **Defense-in-Depth:** Malicious prompts injected into log streams cannot manipulate production directly, as their hallucinated or destructive actions fail dry-run validation.
