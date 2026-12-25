# Twyn (Verification-Gated Autonomous Remediation Platform)

> **Twyn** replaces *trust-by-permission* with *trust-by-proof*. It diagnoses Kubernetes incidents, proposes fixes, dry-runs remediation actions against an isolated **digital twin** of production, and scores verification certainty with a dynamic **Twin Fidelity Score (TFS)**. Only verified fixes with trustworthy twins are auto-promoted; all others escalate to human approvers with full proof attached.

---

## 🏛️ Architecture Overview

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

---

## 📐 Twin Fidelity Score (TFS)

```
TFS = w1·traffic_similarity + w2·config_parity + w3·data_freshness + w4·twin_stability
```

Auto-promotion requires:
1. `TFS ≥ τ` (configured threshold, e.g. 0.80)
2. `dry_run.outcome == "confirmed_fix"`
3. Fix action is **twinnable** (non-twinnable actions bypass auto-promotion)

If either condition fails, the fix is escalated with full telemetry and twin evidence attached to the Approval Queue.

---

## 📁 Monorepo Structure

```
twyn/
├── apps/
│   ├── api/                          # FastAPI backend
│   │   ├── app/
│   │   │   ├── main.py               # App factory, lifespan, router mounting
│   │   │   ├── core/                 # Config, JWT security, event bus
│   │   │   ├── api/
│   │   │   │   ├── deps.py           # Auth + role (RBAC) dependencies
│   │   │   │   ├── ws.py             # /ws/live real-time feed
│   │   │   │   └── v1/               # REST endpoints under /api/v1 (PRD §7)
│   │   │   ├── models/               # Pydantic schemas (Incident, Proposal, …)
│   │   │   ├── services/             # Decision gate, Promotion Service, dry-run jobs, SLA worker, trust scorer
│   │   │   ├── twin/                 # Digital twin: dry-runs, TFS inputs, cluster reads (fake or kube)
│   │   │   └── db/                   # Store (in-memory or Postgres), Alembic migrations, demo seed
│   │   └── tests/                    # Pytest: one file per area + gate unit tests
│   └── web/                          # React + TypeScript + Vite dashboard
│       └── src/
│           ├── app/                  # Router (auth guard, lazy pages), shell, command palette
│           ├── features/             # One folder per page: auth, overview, incidents, twin,
│           │                         #   cluster (admin), approvals, audit, policy, metrics
│           ├── components/           # Shared UI; components/ui holds the shadcn-style primitives
│           ├── lib/                  # API client, queries, stores, live feed, pipeline logic
│           └── styles/               # Tailwind v4 + design tokens (dark and light)
├── docs/                             # See docs/README.md
│   ├── product/                      # PRD, architecture, API spec
│   ├── ops/                          # On-call runbook
│   ├── team/                         # Work split for the three-person team
│   ├── design/                       # Style preview + clickable prototype
│   └── reports/                      # Project status report (PDF)
├── infra/                            # kind prod + twin clusters, isolation, chaos (infra/README.md)
├── scripts/                          # dev.sh / dev.ps1, report generators
├── turbo.json                        # Monorepo build pipeline
├── docker-compose.yml                # Multi-container local deployment
└── package.json                      # Workspace root
```

Frontend imports use the `@/` alias for `apps/web/src` (e.g. `import { api } from "@/lib/api"`).

The dashboard uses ink on cool grey, where colour only carries meaning: green, amber, red and blue for status, and violet for anything that happens on the digital twin. It ships dark and light themes, self-hosted Instrument Sans and JetBrains Mono (for identifiers only), and a **Twin view** (`/twin`) that shows production and its twin side by side, workload by workload. It is built with Tailwind CSS v4, shadcn-style components on Radix primitives, React Router, TanStack Query and a cmdk command palette (Ctrl+K). The cluster explorer uses preview data until the backend exposes a cluster API.

---

## 🚀 Quick Start

### Prerequisites
- Node.js (>= 20) & npm
- Python (>= 3.12) & `uv` or `pip`
- Docker & Docker Compose (optional for containerized run)

### Running with Docker Compose
```bash
docker-compose up --build
```
This runs the API on Postgres and Redis. Without `TWYN_DATABASE_URL` and `TWYN_REDIS_URL`
(for example with `uvicorn` alone) it falls back to an in-memory store and an in-process
event bus. See [docs/ops/control-plane.md](docs/ops/control-plane.md).

### Running Locally

1. **Backend (`apps/api`):**
   ```bash
   cd apps/api
   pip install -e .
   uvicorn app.main:app --reload --port 8000
   ```
   Interactive Swagger docs available at `http://localhost:8000/docs`.

2. **Frontend (`apps/web`):**
   ```bash
   npm install
   npm run dev:web
   ```
   Web interface available at `http://localhost:5173`.

3. **Both at once:** `./scripts/dev.sh` (macOS/Linux) or `scripts/dev.ps1` (Windows).

### Against a real twin (kind)

`TWYN_TWIN_BACKEND=fake` (the default) simulates the twin. To dry-run fixes against real
clusters, run `infra/kind/up.sh` and see [`infra/README.md`](infra/README.md).

### Tests
```bash
cd apps/api && pip install -e ".[dev,twin]" && pytest
# the same suite on Postgres and Redis
TWYN_TEST_DATABASE_URL=postgresql://twyn@localhost:5432/twyn_test TWYN_TEST_REDIS_URL=redis://localhost:6379/0 pytest
cd apps/web && npm run typecheck && npm test && npm run e2e   # Playwright: starts the API and the dashboard itself
pytest infra/tests   # from the repo root: manifests and scripts, no cluster needed
```

What each suite covers, and the confirmed bugs still open, is in [docs/team/testing.md](docs/team/testing.md).

---

## 🛡️ Default Roles & Credentials

| Username | Role | Description |
|---|---|---|
| `admin` | Admin | Full control, policy management, cluster onboarding |
| `approver` | Approver | On-call engineer, can approve/reject escalated decisions |
| `viewer` | Viewer | Read-only access, security reviewer |

Outside production these demo users are seeded into an empty store with the password
`demo-password` (change it with `TWYN_DEMO_PASSWORD`). In production (`TWYN_ENV=production`)
nothing is seeded and the API refuses to start with the development secret key: create the
first admin with `python -m app.cli create-user --role admin --clusters '*' --generate-password ...`
and add everyone else on the Users page, or connect an OpenID Connect provider for single
sign-on. See [docs/ops/control-plane.md](docs/ops/control-plane.md).

---

## 📄 License
Internal / Proprietary.
