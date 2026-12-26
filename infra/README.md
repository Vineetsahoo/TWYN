# Twyn infrastructure: production, the digital twin and chaos

Owned by the platform track (Person 2 in [`docs/team/work-split.md`](../docs/team/work-split.md)).

```
infra/
├── kind/                     # Local clusters: twyn-prod and twyn-twin
│   ├── prod.yaml, twin.yaml  #   kind configs (Prometheus on localhost:9091 / :9092)
│   ├── up.sh, down.sh        #   create/delete both clusters and deploy everything
│   └── twin.env              #   env vars to run the API against them
├── k8s/
│   ├── workloads/            # Demo services in the `production` namespace (podinfo)
│   ├── monitoring/           # One Prometheus per cluster
│   ├── traffic/              # Synthetic traffic (users in prod, replay in the twin)
│   └── twin-isolation/       # NetworkPolicies fencing in the twin + check.sh to prove it
├── chaos/inject.sh           # crashloop | oom | cpu | heal
└── tests/
    ├── test_infra.py         # Manifests, isolation rules and scripts; needs no cluster
    ├── e2e_dry_run.py        # Real dry-run against both clusters (runs in CI)
    └── e2e_promotion.py      # Fixes reach production, are watched, and a bad one is rolled back (runs in CI)
```

## Run it locally

Needs Docker, [kind](https://kind.sigs.k8s.io/) v0.24 or later (its kindnet CNI enforces
NetworkPolicy) and kubectl.

```bash
infra/kind/up.sh                                # both clusters, workloads, Prometheus, isolation
infra/k8s/twin-isolation/check.sh               # prove the twin can't reach anything outside
infra/chaos/inject.sh crashloop user-auth-service   # break production

cd apps/api && pip install -e ".[twin]"
set -a && source ../../infra/kind/twin.env && set +a
python ../../infra/tests/e2e_dry_run.py        # or: uvicorn app.main:app --port 8000
python ../../infra/tests/e2e_promotion.py      # after it: repairs production, then undoes it
```

**With `TWYN_TWIN_BACKEND=kube`, approved fixes change the production cluster.** With `fake`
they are only recorded.

`infra/kind/down.sh` deletes both clusters.

Without Docker you can still check the manifests, the isolation rules and the scripts:
`pip install -e "apps/api[dev]" && pytest infra/tests`.

## How the twin plugs into the API

The API talks to the twin only through three contracts in
[`apps/api/app/twin/contracts.py`](../apps/api/app/twin/contracts.py). `TWYN_TWIN_BACKEND`
chooses the implementation: `fake` (default, no cluster needed, the old simulated behaviour)
or `kube` (the real clusters).

| Contract | Used by | Real version (`kube`) |
|---|---|---|
| `DryRunner.run_dry_run(proposal, tfs) → DryRunResult` | `POST /api/v1/proposals/{id}/dry-run` | Copies the deployment and the ConfigMaps it uses from production to the twin so the twin shows the incident, watches it, applies the fix (restart, rollback, scale or patch config), waits for the rollout, watches again and classifies the result (`app/twin/outcome.py`) |
| `FidelitySource.sample() → FidelityInputs`, `resync()` | TFS loop, `POST /api/v1/twin/resync` | Traffic similarity from both Prometheus servers, config parity by comparing deployment specs and the ConfigMaps they use, data freshness from a lag metric or the last resync, stability from twin nodes and system pods |
| `ClusterReader` | `GET /api/v1/clusters/...` (read-only) | Nodes, deployments, pods and events of either cluster |

Rules the real twin follows:

- **Anything unmeasurable counts against trust.** No traffic data gives similarity 0, and no lag metric and no resync gives an hour of staleness, so a blind twin escalates instead of auto-promoting.
- **An unreachable twin never raises.** The dry-run returns `twin_unavailable` and the gate escalates.
- **A twin that never showed the incident can't vouch for a fix.** That's `inconclusive`, not `confirmed_fix`.
- **One dry-run per deployment at a time.**
- **A dry-run only reads production.** It rolls back to *production's* previous release, not the twin's, so both clusters get the same one.

## How a fix reaches production

After the gate passes (or a human approves), the control plane's Promotion Service takes the
deployment lock, writes the audit entry and calls `KubeProductionApplier`
([`app/twin/applier.py`](../apps/api/app/twin/applier.py)). It runs the same four actions as the
twin, with these rules:

- **Only what it manages.** The incident must be on `TWYN_PROD_CLUSTER` and the deployment in `TWYN_WORKLOAD_NAMESPACE`.
- **Only what was tested.** If the pod template, its ConfigMaps or the release to roll back to changed since the dry-run, the fix is refused. Restarts and scaling don't count. The dry-run leaves a fingerprint in the twin's `twyn-dry-runs` ConfigMap for this.
- **Undo first.** How to undo the fix is written to the Deployment (`twyn.dev/undo`) before anything changes, so a rollback works after an API restart and from any replica.
- **All or nothing.** A fix that fails halfway is undone.
- **A rollback never overwrites newer work.** If the deployment or the config changed since the fix, it is refused. Only the latest fix on a deployment can be undone.

A promotion counts as applied once Kubernetes accepts it. Then production is watched.

### Watching production after a fix

[`app/services/promotion_watch.py`](../apps/api/app/services/promotion_watch.py) measures the
deployment in production every 5 seconds for `TWYN_PROMOTION_WATCH_SECONDS` (120; 0 turns it
off), by the same definition of healthy as a dry-run:

| Production, at the end of the window | What happens |
|---|---|
| Steadily healthy | The incident becomes `resolved` (`promotion.verified`) |
| Unhealthy, unreachable or still changing | The fix is rolled back, the incident becomes `failed` and on-call is paged (`promotion.not_recovered`) |

- **Steady** means the last 30 seconds agree. The window is stretched by up to a minute to find out.
- **Set it longer than your slowest rollout.** A fix still rolling out at the end is undone.
- **The deployment stays locked meanwhile**, so another fix on it answers `409`. A person can still roll back.
- **It never overwrites newer work.** If someone deployed since the fix, the rollback is refused and the page says so.
- **It survives restarts.** Any replica picks up a watch that was cut off, for fixes under an hour old.
- **Without an error rate** (no Prometheus, or no traffic to measure) it goes by pods and restarts only, like a dry-run.

### Dry-run outcomes

| Before the fix | After the fix | Outcome |
|---|---|---|
| unhealthy | healthy | `confirmed_fix` |
| unhealthy | unhealthy, fewer ready pods or more errors | `made_worse` |
| unhealthy | unhealthy, no better | `no_effect` (`timed_out` if the rollout never finished) |
| healthy | healthy | `inconclusive` |
| healthy | unhealthy | `made_worse` |

Healthy means every replica ready, no restarts during the observation window and, when
Prometheus is wired, an error rate under 2%.

## Twin isolation

[`k8s/twin-isolation/network-policies.yaml`](k8s/twin-isolation/network-policies.yaml) is
applied to the twin only: default deny in and out, then allow cluster DNS, traffic between twin
workloads, and scraping and replay traffic in. `check.sh` confirms that in-twin calls work and
that the internet (by IP and by name), the production API server and NodePorts, and the cloud metadata address
are all unreachable.

## Not done yet

- Terraform for EKS or GKE (the kind setup is the local stand-in).
- A data-lag metric from a real sanitised database replica (`TWYN_DATA_LAG_QUERY` is ready for it).
- Docker images and a deploy pipeline.
