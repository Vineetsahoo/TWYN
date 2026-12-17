# Twyn: work split for a team of three

The remaining work splits into three tracks that follow the architecture in the [PRD](../product/prd.md). Each person owns their own folders and rarely edits someone else's code. The PRD already names two of the roles (Infrastructure/Platform and Agent/ML); the third is the control plane and dashboard.

Starting point: `main` has the restructured backend, the rebuilt dashboard and the design prototype. Diagnosis, dry-runs and twin fidelity are still simulated.

## Who owns what

| Track | Person | Owns these folders |
|---|---|---|
| Agent and evaluation | Person 1 | `apps/api/agent/`, `apps/api/mcp-servers/`, `benchmarks/` |
| Platform, infrastructure and the twin | Person 2 | `infra/`, twin-manager and trust-scorer inputs, CI/CD |
| Control plane and dashboard | Person 3 | `apps/api/app/` (except twin internals), `apps/web/` |

## Person 1: Agent and evaluation

Replaces the fake diagnosis with a real AI agent, and proves Twyn's security claim.

1. **Agent loop.** A LangGraph agent that diagnoses an incident and proposes a fix. It replaces the scripted `apps/api/app/services/simulator.py`.
2. **Tool servers.**
   - `k8s-tools`: read pods, logs and events, plus the four fix actions (restart, rollback, scale, patch config).
   - `metrics-tools`: Prometheus queries.
   - The agent never runs `kubectl` directly.
3. **Twinnability check.** Marks fixes with outside side effects (emails, payments) as non-twinnable.
4. **Defence against hidden instructions in logs.** Keep log text separate from the agent's instructions.
5. **Benchmark harness.**
   - A set of injected attack payloads in `benchmarks/attack-payloads/`.
   - `benchmarks/evaluation/run-comparison.py` comparing no gate, a human approval gate and the Twyn gate.
   - Its results replace the two hard-coded numbers on the Metrics page (MTTR and attack-catch rate).

## Person 2: Platform, infrastructure and the twin

Makes the digital twin real.

1. **Clusters.** A production cluster and a twin cluster: kind locally, Terraform for EKS or GKE.
2. **Twin isolation.** Network rules so the twin can't reach production databases, payment gateways or email providers.
3. **Real dry-runs.** Apply the proposed fix in the twin and measure health before and after. This replaces the dry-run result that is currently hard-coded to "confirmed fix".
4. **Real TFS inputs.** Traffic similarity, config parity, data lag and stability, measured from Prometheus. This replaces the random numbers the simulator generates.
5. **Production checks.**
   - A read-only cluster API, so the admin Cluster page stops using preview data.
   - Watching production after a promotion, and rolling back automatically if it doesn't recover.
6. **Chaos tests and deployment.** Crash-loop, out-of-memory and CPU-saturation experiments that test the loop end to end; Docker images and the deploy pipeline.

## Person 3: Control plane and dashboard

Makes the backend production-grade, and keeps the UI connected to everything.

1. **Database.** Postgres with Alembic migrations, replacing the in-memory store. The audit log must be append-only.
2. **Event bus.** Redis instead of the in-process bus, so the API can run several copies.
3. **Auth.**
   - Real passwords or SSO, and logout that actually invalidates the session.
   - A login check on the WebSocket feed.
   - Each user limited to their permitted clusters.
   - Twin resync and dry-run triggers restricted to approvers and admins.
4. **A Promotion Service that enforces the gate.** Nothing reaches production without a valid decision.
5. **PRD edge cases.**
   - A lock so two fixes can't change the same deployment at once.
   - An SLA worker that pages on-call through Slack or a webhook.
   - Promotions are refused if the audit entry can't be written first.
6. **Dashboard.** Connect the UI to each new API as it lands (cluster data, real metrics, the agent's live reasoning steps), and own the end-to-end tests.

## Agreements between the three

Fix these early so nobody waits on anyone else:

| Between | Interface to agree in the first week |
|---|---|
| Person 1 and Person 3 | How the agent submits a diagnosis and a fix proposal. The current `Incident` and `FixProposal` models are the starting point. |
| Person 1 and Person 2 | The tool contract: the name, inputs and outputs of each read tool and fix action. |
| Person 2 and Person 3 | `run_dry_run(proposal) → DryRunResult`, the TFS input feed, and the shape of the cluster API. |

Each piece keeps a **fake version behind its interface** until the real one works, the way the simulator does today. That way all three can build and demo in parallel.

## Phases

1. **Contracts and foundations.**
   - All three agree the interfaces above.
   - Person 1 builds the agent against mock tools.
   - Person 2 brings up the two kind clusters and the isolation rules.
   - Person 3 moves the backend onto Postgres and Redis.
2. **The real loop.** One real incident (for example a crash loop injected by a chaos test) goes from diagnosis to a real dry-run in the twin, a real TFS and the gate, then to production or the approval queue. It shows up live in the dashboard.
3. **Proof and hardening.** The benchmark runs give the Metrics page real numbers. Add post-promotion rollback, the remaining edge cases, a security pass and a demo script.

## Working rules

- One branch and one pull request per task.
- Someone outside the author's track reviews every pull request.
- CI must pass before merging.
- Any change to a shared model in `apps/api/app/models/` needs all three to agree, since every track depends on those models.
