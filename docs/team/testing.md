# Testing Twyn

What is tested, where, and what is known to be broken. Written before the cluster work
(steps 1 to 7 of the platform track) so those changes start from a tested base.

## The suites

| Suite | Run | Covers |
|---|---|---|
| API and services | `cd apps/api && pytest` | Every route's access rule, the decision gate's full truth table, the Promotion Service, stores, live feed, workers |
| Twin | same command, `tests/test_kube_*.py` | The four fix actions, dry-runs, health, fidelity inputs, resync and the cluster reader, on an in-memory Kubernetes API built on the real client's models (`tests/kube_fakes.py`) |
| Infrastructure | `pytest infra/tests` from the root | Labels, ports and limits in the manifests, what the isolation policies allow, and the scripts run against stub commands |
| Dashboard logic | `cd apps/web && npm test` | Pipeline states, live-feed text, cluster console, API client |
| Dashboard in a browser | `cd apps/web && npm run e2e` | Every page for every role, a phone screen, sessions, approvals, rollback, policy, audit |
| Real clusters | `twin-e2e` job in CI | Isolation, a real dry-run, and a verified fix that repairs production and is rolled back, on two kind clusters |

Two test files guard the interfaces the next steps build on:

- `tests/test_kube_actions.py` covers `apply_action()`, which the twin and production share.
- `tests/test_production_applier.py` covers what the production applier does, undoes and refuses.
- `tests/test_gate_to_production.py` covers what a `ProductionApplier` can rely on: it is called
  once, after the audit entry is written and while the deployment is locked, and a failure
  leaves the right records behind.

A new endpoint fails `tests/test_access_matrix.py` until its access rule is added there.

## Known gaps

Each was reproduced, then written down as a test of the behaviour we want and marked as an
expected failure. When a fix lands its test turns the suite red: remove the marker, and the
test guards the fix.

They are in files the control-plane track owns, so the platform track has not changed them.

### Fix before the production applier

These let an unverified change through the gate. Today that only writes a record; with
`KubeProductionApplier` installed it would change production.

| Gap | Where |
|---|---|
| With no fidelity score yet, the gate assumes 0.85, which is above the 0.80 threshold | `services/remediation.py` |
| Cancelling an incident during its dry-run does not stop the promotion | `services/remediation.py` |
| Marking an action type "never auto-promote" does not affect proposals already waiting | `services/decision_gate.py` |
| Fidelity weights need not add up to 1, so a poor twin can score 1.0 (the dashboard normalises them, the API does not check) | `api/v1/policies.py` |

### Fix before turning on SSO or removing people

| Gap | Where |
|---|---|
| SSO links to a local account that has the same name. Unless `TWYN_OIDC_ALLOWED_DOMAINS` is set, a provider account called `admin` gets linked to the local admin, or demotes them | `core/oidc.py`, `services/users.py` |
| A deactivated user's open live feed keeps receiving incidents until the socket drops | `api/ws.py` |

### Wrong information

| Gap | Where |
|---|---|
| `/readyz` answers 200 when the database is down | `api/v1/metrics.py` |
| "Last resync" is always the current time | `api/v1/twin.py` |
| Each rollback adds to total promotions, lowering the bad-promotion rate | `api/v1/metrics.py` |
| Overriding an applied fix to "rejected" leaves it in production | `api/v1/decisions.py` |
| If the pager webhook is down, the page is never retried | `services/sla_worker.py` |
| An escalation always blames low fidelity, even when the dry-run failed ("0.92 is below 0.80") | `lib/pipeline.ts`, `IncidentDetailPage.tsx` |
| An incident that failed before anything was applied says "Applied, then rolled back" | `lib/pipeline.ts` |

## Secrets

GitGuardian scans **every commit** of a pull request, not just the final code. Removing a flagged
string in a later commit therefore does not turn the check green, so it pays to catch it before
committing.

**In tests**, never write something that looks like a password next to a password function. Make
it up at run time: `uuid.uuid4().hex` in Python, `crypto.randomUUID()` in TypeScript.

**Before committing**, run the same scan locally. Once per clone (needs a free GitGuardian account):

```bash
pip install pre-commit ggshield
ggshield auth login
pre-commit install
```

**When the check fails:**

| It found | Do this |
|---|---|
| A real secret | Revoke it at the provider first; this repository is public, so treat it as leaked. Then remove it from the code |
| A made-up value | On the pull request open the GitGuardian check and choose "Skip: test credential" or "Skip: false positive". That also marks the incident on the dashboard |

Don't rewrite history or turn the check off to get past a made-up value.

## Not covered

- `oom` and `cpu` faults on real clusters (step 4 of the platform plan).
- A twin whose Prometheus is down looks the same as one with no errors, because the error-rate
  query returns nothing in both cases. Dry-runs then judge health from the pods alone.
- Load, and several API replicas running at once (locks are tested with racing threads).
