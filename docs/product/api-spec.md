# Twyn REST & WebSocket API Specification

**Base URL:** `/api/v1`  
**WebSocket URL:** `/ws/live`

All endpoints require a Bearer token in the `Authorization: Bearer <token>` header, except `/healthz` and `/readyz`.

---

## 1. Authentication (`/auth`)

| Method | Path | Description |
|---|---|---|
| `POST` | `/auth/login` | Authenticate with credentials and receive JWT session token |
| `POST` | `/auth/refresh` | Refresh an active JWT token before expiration |
| `POST` | `/auth/logout` | Invalidate current session |
| `GET` | `/auth/me` | Return current user info, role, and permitted clusters |

---

## 2. Incidents (`/incidents`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/incidents` | List incidents with filters (`status`, `severity`, `service`, `cluster`, `page`, `pageSize`) |
| `GET` | `/incidents/{id}` | Retrieve incident detail with diagnosis and reasoning trace |
| `POST` | `/incidents` | Ingest upstream alert / anomaly webhook |
| `POST` | `/incidents/{id}/cancel` | Abort remediation workflow (`approver` or `admin` role required) |

---

## 3. Fix Proposals & Dry-Runs (`/proposals`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/incidents/{id}/proposals` | List proposals generated for an incident |
| `GET` | `/proposals/{id}` | Proposal payload detail |
| `POST` | `/proposals/{id}/dry-run` | Trigger execution of proposed fix in digital twin replica |
| `GET` | `/proposals/{id}/dry-run-result`| Get dry-run outcome, health delta, and TFS snapshot |

---

## 4. Digital Twin (`/twin`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/twin/status` | Current twin health, live TFS, component metrics, and threshold |
| `GET` | `/twin/fidelity-history` | Time series of Twin Fidelity Scores (last $N$ hours) |
| `POST` | `/twin/resync` | Trigger forced synchronization from production |
| `GET` | `/twin/drift-report` | Breakdown of active drift sources across mirrored components |

---

## 5. Decisions (`/decisions`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/decisions` | List decision records filterable by verdict (`auto_promoted`, `escalated`, `rejected`) |
| `GET` | `/decisions/{id}` | Full decision detail with twin evidence attached |
| `POST` | `/decisions/{id}/approve` | On-call engineer approves escalated remediation (`approver` or `admin`) |
| `POST` | `/decisions/{id}/reject` | Reject proposed remediation with mandatory reason |
| `POST` | `/decisions/{id}/override` | Admin manual override bypassing verification gate |

---

## 6. Promotions (`/promotions`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/promotions/{id}` | Promotion status (`applied`, `rolled_back`, `failed`) |
| `POST` | `/promotions/{id}/rollback` | Roll back an applied fix and generate linked rollback record |

---

## 7. Audit (`/audit-log`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/audit-log` | Paginated immutable audit entries |
| `GET` | `/audit-log/{id}` | Audit record detail with before/after state diffs |
| `GET` | `/audit-log/export` | Export complete audit log as CSV or JSON |

---

## 8. Policy (`/policies`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/policies` | Active policy configuration |
| `PUT` | `/policies/tfs-threshold` | Update auto-promotion threshold $\tau$ (`admin` only) |
| `PUT` | `/policies/escalation-rules` | Update SLA window and non-twinnable action list (`admin` only) |
| `PUT` | `/policies/weights` | Update TFS formula component weights (`admin` only) |
| `GET` | `/policies/history` | Policy version mutation history |

---

## 9. Metrics & Probes (`/metrics`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/metrics/mttr` | MTTR across gating architectures (No Gate vs Approval vs Twyn) |
| `GET` | `/metrics/bad-promotion-rate` | Frequency of bad fixes requiring rollback |
| `GET` | `/metrics/attack-catch-rate` | Evaluation rate of neutralized prompt injection attacks |
| `GET` | `/metrics/human-interruption-rate`| Escalations per incident count |
| `GET` | `/healthz` | Kubernetes liveness probe (unauthenticated) |
| `GET` | `/readyz` | Kubernetes readiness probe (unauthenticated) |

---

## 10. WebSocket Event Bus (`/ws/live`)

Authenticated WebSocket endpoint streaming live updates:
- `incident.created`
- `diagnosis.step`
- `twin.tfs_updated`
- `decision.made`
- `promotion.applied`
- `promotion.verified`: production recovered after a fix
- `promotion.not_recovered`: it did not; says why, and whether the fix was rolled back
- `escalation.created`
