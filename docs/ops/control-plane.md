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
4. Hands the change to the `ProductionApplier`. The default `RecordOnlyApplier` records the
   promotion without changing a cluster; the platform track plugs in the real one with
   `promotion.set_applier(...)`. If it fails, the promotion is stored as `failed`.

If an approval's promotion is refused, the decision goes back to `escalated`.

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
  the incident stays `dry_running` until someone re-triggers it (the lock expires).
- SSO is not built; sign-in is username and password.
- Incident creation (`POST /incidents`) is still open, for alert webhooks.
