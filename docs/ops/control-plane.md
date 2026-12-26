# Control plane: how it runs and what it guarantees

This is the Person 3 track of the [work split](../team/work-split.md): the API's storage,
event bus, sign-in, the Promotion Service and the PRD edge cases.

## Running it

| Setting | Unset (default) | Set |
|---|---|---|
| `TWYN_DATABASE_URL` | In-memory store, nothing persists | Postgres (`postgresql://user:pass@host:5432/db`). Alembic migrations run at startup unless `TWYN_DB_AUTO_MIGRATE=false` |
| `TWYN_REDIS_URL` | In-process event bus: one API replica only | Redis pub/sub: any number of replicas share the live feed |
| `TWYN_PAGER_WEBHOOK_URL` | Overdue escalations are logged, audited and sent to the live feed | Also POSTed to this URL (a Slack incoming webhook, or anything that accepts JSON) |
| `TWYN_AGENT_TOKEN` | The agent must sign in as an approver or admin | The agent sends it as `X-Twyn-Agent-Token` |

`docker-compose up` sets the first two. To run migrations by hand:
`cd apps/api && TWYN_DATABASE_URL=... alembic upgrade head`.

In production (`TWYN_ENV=production`) the API refuses to start with the development
secret key or with demo seeding on, and refuses to reset the store.

## Guarantees

**The audit log is append-only.** The store has no update or delete for audit entries,
and in Postgres a trigger refuses `UPDATE` and `DELETE` on `audit_entries`. For defence in
depth, run the API as a database role that has only `INSERT` and `SELECT` on that table.

**Nothing reaches production without a valid decision.** Every change goes through
`app/services/promotion.py`: automatic promotion after a dry-run, human approval, admin
override and rollback. Before it changes anything it:

1. Re-checks the decision. A system decision must point at the proposal's latest dry-run,
   that dry-run must have confirmed the fix, and the decision gate must still pass on that
   evidence. A human decision (approval or override) is the human gate. A decision can
   only be promoted once.
2. Takes the deployment lock (`cluster/namespace/deployment`). A dry-run takes it when it
   starts and keeps it until the gate's promotion has finished, so two fixes can't change
   the same deployment at once. A busy deployment answers `409` and names the holder.
   Locks expire after `TWYN_DEPLOYMENT_LOCK_SECONDS` (600) if a replica dies holding one.
3. Writes the `promotion.started` audit entry. If that write fails, the promotion is
   refused with `503` and production is not touched.
4. Hands the change to the `ProductionApplier`. By default `RecordOnlyApplier` records the
   promotion without changing a cluster. With `TWYN_TWIN_BACKEND=kube`, the API installs
   `KubeProductionApplier` at startup, which changes the production cluster (its rules are in
   [infra/README.md](../../infra/README.md#how-a-fix-reaches-production)). If it fails or
   refuses, the promotion is stored as `failed`.

If an approval's promotion is refused, the decision goes back to `escalated`.

With real clusters, production is watched after each fix. If it doesn't recover, the fix is
rolled back through the Promotion Service, the incident becomes `failed` and on-call is paged;
if it does, the incident becomes `resolved`. See
[infra/README.md](../../infra/README.md#watching-production-after-a-fix).

**The gate fails closed.** A twin whose fidelity was never measured scores 0 and escalates.
The policy's blocked action types are read when the gate decides, so they also cover proposals
already waiting. Weights must add up to 1. Cancelling an incident stops its dry-run from
promoting, and rejects a fix that is waiting for approval.

**Escalations past their SLA page on-call once.** The SLA worker checks every
`TWYN_SLA_CHECK_SECONDS` (30) for escalated decisions older than the policy's
`escalationSlaMinutes`. Each is paged exactly once, even with several replicas.

## Sign-in

- Passwords are hashed with scrypt. Demo users get `TWYN_DEMO_PASSWORD` (`demo-password`).
- Every token has an id. `POST /auth/logout` revokes it on every replica and closes that
  session's live-feed sockets; `POST /auth/refresh` retires the old token.
- The WebSocket feed needs a token, sent as the subprotocol pair
  `new WebSocket(url, ["twyn.bearer", token])` (or `?token=` for simple clients). Without
  one it closes with code `4401`.
- Users only see incidents, proposals, decisions, promotions, clusters and live events
  for their own clusters (`User.clusters`; `"*"` means all). Others answer `404`.
- Twin resync and dry-runs need the approver or admin role.
- Opening an incident (`POST /incidents`) needs the `X-Twyn-Agent-Token` header (alert
  webhooks and the agent) or a signed-in approver or admin, on one of their clusters.
- A deactivated user is refused at once, on every token they hold. Resetting a password,
  changing your own, or deactivating someone ends all of that user's sessions.

## Users and the first admin

Production seeds no users. Create the first admin from a shell that can reach the database
(the same `TWYN_DATABASE_URL` as the API), then add everyone else on the **Users** page:

```bash
cd apps/api
python -m app.cli create-user --username ops@example.com --display-name "Ops" \
    --role admin --clusters '*' --generate-password    # prints the password once
python -m app.cli set-password --username ops@example.com --password-stdin < pw.txt
python -m app.cli list-users
```

`--sso-only` creates an account with no password, for someone who signs in through SSO.
On the Users page an admin adds users (with a generated password shown once), changes
roles and clusters, resets passwords and deactivates accounts. Every change is in the audit
log under `user`. An admin cannot remove their own admin role, and the last active admin
cannot be deactivated or demoted. Anyone can change their own password (the key button
beside their name). Passwords need at least 12 characters.

## Single sign-on (OpenID Connect)

Any OpenID Connect provider works (Okta, Entra ID, Google Workspace, Keycloak, Auth0...).
Register Twyn as a web application with the redirect URI
`https://<api-host>/api/v1/auth/sso/callback`, then set:

| Variable | Meaning |
|---|---|
| `TWYN_OIDC_ISSUER` | The provider's issuer URL. Its `/.well-known/openid-configuration` must name the same issuer. |
| `TWYN_OIDC_CLIENT_ID`, `TWYN_OIDC_CLIENT_SECRET` | From the provider (the secret may be empty for a public client). |
| `TWYN_OIDC_REDIRECT_URI` | The callback above (default `http://localhost:8000/api/v1/auth/sso/callback`). |
| `TWYN_WEB_URL` | Where the dashboard is served; the callback sends the browser back there (default: the first CORS origin). |
| `TWYN_OIDC_PROVIDER_NAME` | Shown on the button, as "Continue with ...". |
| `TWYN_OIDC_ROLE_CLAIM` | The claim that lists the person's groups (default `groups`). |
| `TWYN_OIDC_ADMIN_GROUPS`, `TWYN_OIDC_APPROVER_GROUPS` | Comma-separated groups that map to admin or approver. Anyone else is a viewer. |
| `TWYN_OIDC_DEFAULT_CLUSTERS` | Clusters a new SSO user sees (comma-separated, or `*`). |
| `TWYN_OIDC_ALLOWED_DOMAINS` | Only these email domains may sign in (comma-separated). The email must be verified. |
| `TWYN_OIDC_AUTO_CREATE` | `true` (default) adds people on first sign-in; `false` admits only accounts an admin made. |
| `TWYN_OIDC_SYNC_ROLES` | `true` (default) updates role and clusters from the groups at every sign-in. |

How it works: the API runs the authorization-code flow with PKCE. State, nonce and the PKCE
verifier travel in a signed, HttpOnly cookie scoped to `/api/v1/auth/sso` for ten minutes.
The ID token is checked against the provider's published keys (RS/ES/PS algorithms only),
for issuer, audience, expiry, nonce and `at_hash`. The browser then comes back to
`/login#sso_code=...`, and the dashboard trades that one-time code (valid 60 seconds, usable
once) for a normal Twyn session token. Accounts are linked by `issuer|sub`; an existing
account with the same username (the email) is linked on first sign-in. A deactivated
account cannot sign in through SSO either.

## Metrics

- Bad-promotion rate and human interruptions come from live decisions and promotions.
- MTTR is measured from live incidents: from the incident opening to its fix being
  applied, split into fixes the gate promoted on its own and fixes a person approved.
- The no-gate MTTR and the attack catch rate can only come from the benchmark harness
  (Person 1). The API reads its results file, `benchmarks/results/latest.json` (or
  `TWYN_BENCHMARK_RESULTS`); its format is documented in `app/services/benchmarks.py`.
  Until that file exists the Metrics page says "not measured" instead of showing numbers.

## Dry-runs are background jobs

`POST /api/v1/proposals/{id}/dry-run` answers `202` with
`{proposalId, incidentId, status: "running", startedAt}`. The result arrives as
`dry_run.completed` and `decision.made` events and from
`GET /proposals/{id}/dry-run-result`. `?wait=true` runs it inline and returns the result.

## The agent interface (Person 1)

Both need `X-Twyn-Agent-Token` (or an approver or admin token), and the incident must be
`diagnosing`.

```http
POST /api/v1/incidents/{id}/diagnosis/steps
{"action": "Read pod logs", "observation": "OOMKilled x3", "reasoning": "Memory limit too low"}

POST /api/v1/incidents/{id}/proposals
{"rootCause": "...", "confidence": 0.86, "actionType": "rollback_deployment",
 "actionPayload": {"deployment": "payment-service"}, "twinnable": true}
```

Each step is broadcast as `diagnosis.step` and appears live on the incident page. The
proposal moves the incident to `proposal_ready`. Policy can only make a proposal less
twinnable: an action type in `nonTwinnableActionTypes` is never twinnable.

## Known limits

- The SQL store uses synchronous SQLAlchemy calls inside async handlers. That is fine at
  this scale; move to the async engine if request latency shows it.
- A dry-run job lives in the replica that started it. If that replica restarts mid-run,
  the incident goes back to `proposal_ready` once the deployment lock expires
  (`TWYN_DEPLOYMENT_LOCK_SECONDS`): the API checks at startup and on every SLA-worker
  tick, and writes `dry_run.abandoned` to the audit log. Someone then runs it again.
- Failed sign-ins are throttled per API replica (10 per username in 15 minutes), not across replicas.
