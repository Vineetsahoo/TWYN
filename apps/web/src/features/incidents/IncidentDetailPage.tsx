import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, Box, ChevronLeft, Minus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip, SeverityTag, Tag, Dot } from "@/components/ui/chip";
import { Panel, PanelBody, PanelHeader, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { QueryError } from "@/components/PageHeader";
import { Pipeline } from "@/components/Pipeline";
import { OPEN_STATUSES, OutcomeChip, StatusChip, verdictLabel, VerdictChip } from "@/components/status";
import { ConfirmDialog } from "@/features/incidents/ActionDialogs";
import { DEPLOYMENTS } from "@/features/cluster/data";
import { api } from "@/lib/api";
import { deriveStages, isHumanDecision, OUTCOME_LABEL } from "@/lib/pipeline";
import { useIncidentBundle, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import type { FixProposal } from "@/lib/types";
import { agoText, cn, f2 } from "@/lib/utils";

/** Render a proposal's payload as a before/after diff when its shape is known. */
function ProposalDiff({ p }: { p: FixProposal }) {
  const x = p.actionPayload as Record<string, string | number | undefined>;
  const diff = (title: string, from: unknown, to: unknown, key: string) => (
    <pre className="overflow-x-auto rounded-md border border-line bg-raised px-3.5 py-3 text-[13px] leading-relaxed">
      <span className="text-fg-3"># {title}</span>
      {"\n"}
      <span className="text-crit">- {key}: {String(from)}</span>
      {"\n"}
      <span className="text-ok">+ {key}: {String(to)}</span>
    </pre>
  );
  if (x.currentRevision !== undefined && x.targetRevision !== undefined)
    return diff(`deployment/${x.deployment}`, x.currentRevision, x.targetRevision, "image tag");
  if (x.targetReplicas !== undefined)
    return diff(`deployment/${x.deployment}`, x.fromReplicas ?? x.currentReplicas ?? "current", x.targetReplicas, "replicas");
  if (x.from !== undefined && x.to !== undefined) return diff(`configmap/${x.configMap ?? x.configmap}`, x.from, x.to, String(x.key));
  const patch = p.actionPayload.patch as Record<string, unknown> | undefined;
  if (patch && typeof patch === "object") {
    const cur = (p.actionPayload.currentValue ?? {}) as Record<string, unknown>;
    return (
      <pre className="overflow-x-auto rounded-md border border-line bg-raised px-3.5 py-3 text-[13px] leading-relaxed">
        <span className="text-fg-3"># configmap/{String(x.configMap ?? x.deployment ?? "target")}</span>
        {Object.entries(patch).map(([k, v]) => (
          <span key={k}>
            {"\n"}
            {k in cur && <span className="text-crit">- {k}: {JSON.stringify(cur[k])}{"\n"}</span>}
            <span className="text-ok">+ {k}: {JSON.stringify(v)}</span>
          </span>
        ))}
      </pre>
    );
  }
  return <pre className="overflow-x-auto rounded-md border border-line bg-raised px-3.5 py-3 text-[13px] leading-relaxed">{JSON.stringify(p.actionPayload, null, 2)}</pre>;
}

/** Lower is better for every metric the twin reports, except these. */
const HIGHER_IS_BETTER = /availability|throughput|success/i;

function HealthDelta({ delta }: { delta: Record<string, number> }) {
  const rows = Object.entries(delta);
  if (!rows.length) return <p className="text-fg-2">The dry-run reported no metric changes.</p>;
  return (
    <div>
      {rows.map(([k, v]) => {
        const good = v === 0 ? null : HIGHER_IS_BETTER.test(k) ? v > 0 : v < 0;
        const Icon = v === 0 ? Minus : v > 0 ? ArrowUpRight : ArrowDownRight;
        return (
          <div key={k} className="flex items-center gap-3 border-t border-line py-2 text-[13.5px] first:border-t-0">
            <span className="flex-1">{k.replace(/_/g, " ")}</span>
            <span className={cn("flex items-center gap-1 font-medium", good === null ? "text-fg-3" : good ? "text-ok" : "text-crit")}>
              <Icon className="size-4" />
              {v > 0 ? "+" : ""}
              {Math.abs(v) < 1 ? v.toFixed(2) : v.toFixed(0)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Check({ ok, label, value }: { ok: boolean | null; label: string; value: string }) {
  const tone = ok === null ? "text-fg-3 border-fg-3/40 bg-fg-3/10" : ok ? "text-ok border-ok/40 bg-ok/10" : "text-crit border-crit/40 bg-crit/10";
  return (
    <div className="flex items-center gap-2.5 text-[13.5px]">
      <span className={cn("grid size-5 shrink-0 place-items-center rounded border font-mono text-xs font-semibold", tone)}>{ok === null ? "–" : ok ? "✓" : "✕"}</span>
      {label}
      <span className="ml-auto font-medium text-fg-2">{value}</span>
    </div>
  );
}

type DialogKind = "approve" | "reject" | "override" | "rollback" | "cancel" | null;

export function IncidentDetailPage() {
  const { id } = useParams();
  const { data: b, isLoading, error } = useIncidentBundle(id);
  const { data: twin } = useTwinStatus();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<DialogKind>(null);

  const refresh = () => {
    for (const k of ["incident", "incidents", "decisions", "promotions", "audit"]) qc.invalidateQueries({ queryKey: [k] });
  };
  const act = useMutation({
    mutationFn: async ({ kind, reason }: { kind: Exclude<DialogKind, null> | "dryrun"; reason?: string }) => {
      if (!b) return;
      const d = b.decision;
      const applied = b.promotions.find((p) => p.status === "applied" && !p.rollbackOf);
      switch (kind) {
        case "approve":
          return api.decisions.approve(d!.id);
        case "reject":
          return api.decisions.reject(d!.id, reason!);
        case "override":
          return api.decisions.override(d!.id, "auto_promoted", reason!);
        case "rollback":
          return api.promotions.rollback(applied!.id);
        case "cancel":
          return api.incidents.cancel(b.incident.id);
        case "dryrun":
          return api.proposals.triggerDryRun(b.proposal!.id);
      }
    },
    onSuccess: (_, { kind }) => {
      const msg: Record<string, [string, "ok" | "crit" | "warn" | "info"]> = {
        approve: ["Approved and promoted to production", "ok"],
        reject: ["Rejected; nothing was applied", "crit"],
        override: ["Promoted by admin override (logged at elevated severity)", "warn"],
        rollback: ["Rolled back", "crit"],
        cancel: ["Remediation cancelled", "warn"],
        dryrun: ["Dry-run started in the twin; the gate decides when it finishes", "info"],
      };
      toast(`${b?.incident.id}: ${msg[kind][0]}`, msg[kind][1]);
      setDialog(null);
      refresh();
    },
    onError: (e) => toast(e.message, "crit"),
  });

  if (error) return <QueryError error={error} />;
  if (isLoading || !b)
    return (
      <div className="space-y-3.5">
        <Skeleton className="h-16 w-1/2" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );

  const { incident: i, proposal: p, dryRun: dr, decision: d, promotions } = b;
  const tau = d?.thresholdAtDecision || twin?.threshold || 0.8;
  const applied = promotions.find((x) => x.status === "applied" && !x.rollbackOf);
  const rolledBack = promotions.some((x) => x.status === "rolled_back");
  const actor = can.act(user);
  const inCluster = DEPLOYMENTS.some((x) => x.name === i.service);

  const verdictText = !d
    ? null
    : d.verdict === "escalated"
      ? p && !p.twinnable
        ? "This action has side effects outside the cluster, so it can't be tested on the twin. A human must approve it."
        : `Twin fidelity ${f2(d.tfsAtDecision)} is below the threshold ${f2(tau)}, so the twin's verdict isn't trusted enough to act alone.`
      : d.reason;

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end gap-4">
        <div>
          <Button size="sm" asChild className="mb-3">
            <Link to="/incidents">
              <ChevronLeft />
              Incidents
            </Link>
          </Button>
          <h1 className="flex flex-wrap items-center gap-3 text-2xl leading-tight font-semibold">
            <SeverityTag severity={i.severity} /> {i.service} <StatusChip status={i.status} />
          </h1>
          <p className="mt-1 text-[13.5px] text-fg-2">
            <span className="font-mono text-[12.5px]">{i.id}</span> on {i.cluster}, raised by {i.triggerSource === "alert" ? "an alert" : i.triggerSource === "chaos_test" ? "a chaos test" : "a person"} {agoText(i.createdAt)}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {i.status === "awaiting_approval" && d?.verdict === "escalated" && (
            <>
              <Button variant="primary" disabled={!actor} title={actor ? undefined : "Approvers and admins only"} onClick={() => setDialog("approve")}>
                Approve and promote
              </Button>
              <Button variant="danger" disabled={!actor} onClick={() => setDialog("reject")}>
                Reject
              </Button>
              {can.admin(user) && <Button onClick={() => setDialog("override")}>Admin override</Button>}
            </>
          )}
          {i.status === "proposal_ready" && p?.twinnable && (
            <Button variant="primary" disabled={!actor || act.isPending} onClick={() => act.mutate({ kind: "dryrun" })}>
              Run dry-run in twin
            </Button>
          )}
          {applied && !rolledBack && (
            <Button variant="danger" disabled={!actor} title={actor ? undefined : "Approvers and admins only"} onClick={() => setDialog("rollback")}>
              Roll back
            </Button>
          )}
          {OPEN_STATUSES.includes(i.status) && actor && (
            <Button variant="ghost" onClick={() => setDialog("cancel")}>
              Cancel remediation
            </Button>
          )}
          {can.admin(user) && inCluster && (
            <Button asChild>
              <Link to={`/cluster?deploy=${i.service}`}>
                <Box />
                Inspect in cluster
              </Link>
            </Button>
          )}
        </div>
      </div>

      <Panel>
        <PanelBody>
          <Pipeline stages={deriveStages(b, tau)} />
        </PanelBody>
      </Panel>

      <div className="mt-3.5 grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Diagnosis">
            {i.status === "diagnosing" ? (
              <span className="flex items-center gap-2 text-[13px] text-info">
                <Dot tone="info" pulse /> agent reasoning live
              </span>
            ) : i.diagnosis && (
              <span className="text-[13px] text-fg-3">
                Agent confidence <span className="ml-1 font-semibold text-fg">{Math.round(i.diagnosis.confidence * 100)}%</span>
              </span>
            )}
          </PanelHeader>
          <PanelBody>
            {i.diagnosis ? (
              <>
                {i.status !== "diagnosing" && <p className="mb-4 text-base font-medium">{i.diagnosis.rootCause}</p>}
                <ol>
                  {i.diagnosis.reasoningTrace.map((s) => (
                    <li key={s.step} className="grid grid-cols-[28px_minmax(0,1fr)] gap-3 border-t border-line py-3 first:border-t-0 first:pt-0">
                      <span className="grid size-6 place-items-center rounded-full border border-line-2 text-xs font-medium text-fg-2">{s.step}</span>
                      <div>
                        <div className="font-medium">{s.action}</div>
                        <div className="mt-0.5 font-mono text-[13px] text-fg-2">{s.observation}</div>
                        <div className="mt-1.5 border-l-2 border-line-2 pl-2.5 text-[13px] text-fg-2">{s.reasoning}</div>
                      </div>
                    </li>
                  ))}
                </ol>
                <p className="mt-2.5 text-[13px] text-fg-3">
                  {i.status === "diagnosing"
                    ? "New steps appear here as the agent reports them."
                    : "Agent confidence is shown but never trusted on its own; only the twin decides."}
                </p>
              </>
            ) : (
              <p className="text-fg-2">The agent is still reading telemetry.</p>
            )}
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader title="Decision gate">{d && <VerdictChip decision={d} />}</PanelHeader>
          <PanelBody className="flex flex-col gap-2.5">
            <Check ok={p ? p.twinnable : null} label="Action is twinnable" value={p ? (p.twinnable ? "yes" : "no") : "—"} />
            <Check
              ok={dr ? dr.outcome === "confirmed_fix" : null}
              label="Dry-run confirmed the fix"
              value={dr ? OUTCOME_LABEL[dr.outcome] : p && !p.twinnable ? "skipped" : "pending"}
            />
            <Check
              ok={d ? (p?.twinnable ? d.tfsAtDecision >= tau : false) : null}
              label={`Twin fidelity at decision ≥ ${f2(tau)}`}
              value={d ? f2(d.tfsAtDecision) : "—"}
            />
            {d && (
              <div
                className={cn(
                  "mt-2 rounded-md border px-3.5 py-3",
                  { ok: "border-ok/35 bg-ok/8", warn: "border-warn/35 bg-warn/8", crit: "border-crit/35 bg-crit/8", info: "", mute: "" }[verdictLabel(d)[1]],
                )}
              >
                <b className={{ ok: "text-ok", warn: "text-warn", crit: "text-crit", info: "", mute: "" }[verdictLabel(d)[1]]}>{verdictLabel(d)[0]}</b>
                <div className="mt-1 text-[13px] text-fg-2">{verdictText}</div>
                <div className="mt-1.5 text-[12.5px] text-fg-3">
                  Decided by {isHumanDecision(d) ? (d.decidedBy as { userId: string }).userId : "the gate"} {agoText(d.decidedAt)}
                </div>
              </div>
            )}
          </PanelBody>
        </Panel>
      </div>

      {p && (
        <div className="mt-3.5 grid grid-cols-2 gap-3.5 max-[1100px]:grid-cols-1">
          <Panel>
            <PanelHeader title="Proposed fix">
              <Tag>{p.actionType}</Tag>
            </PanelHeader>
            <PanelBody>
              <ProposalDiff p={p} />
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="Twin dry-run">
              {dr ? <OutcomeChip outcome={dr.outcome} /> : !p.twinnable ? <Chip>Skipped</Chip> : i.status === "dry_running" ? <Chip tone="info">Running</Chip> : <Chip>Not run</Chip>}
            </PanelHeader>
            <PanelBody>
              {dr ? (
                <>
                  <div className="mb-1 flex text-[12.5px] text-fg-3">
                    <span className="flex-1">Metric</span>
                    <span>change in twin</span>
                  </div>
                  <HealthDelta delta={dr.healthDelta} />
                  <p className="mt-2.5 text-[13px] text-fg-3">Twin fidelity when the dry-run finished: <span className="font-semibold">{f2(dr.tfsAtDecision)}</span></p>
                </>
              ) : (
                <p className="text-fg-2">{!p.twinnable ? "This action has external side effects, so it can't be tested safely in the twin." : "No dry-run yet."}</p>
              )}
            </PanelBody>
          </Panel>
        </div>
      )}

      <ConfirmDialog
        open={dialog === "approve"}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Approve ${i.id}?`}
        body={
          <>
            This applies <span className="font-mono">{p?.actionType}</span> to <b>prod-eu-1</b> now. Your name and the twin's evidence are written to the audit trail.
          </>
        }
        confirmLabel="Approve and promote"
        busy={act.isPending}
        onConfirm={() => act.mutate({ kind: "approve" })}
      />
      <ConfirmDialog
        open={dialog === "reject"}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Reject ${i.id}`}
        body="Nothing will be applied. Say what you saw in the evidence."
        reasonLabel="Reason"
        confirmLabel="Reject"
        danger
        busy={act.isPending}
        onConfirm={(reason) => act.mutate({ kind: "reject", reason })}
      />
      <ConfirmDialog
        open={dialog === "override"}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Admin override for ${i.id}`}
        body={<span className="text-warn">This bypasses the verification gate and is logged with elevated severity.</span>}
        reasonLabel="Justification"
        confirmLabel="Override and promote"
        busy={act.isPending}
        onConfirm={(reason) => act.mutate({ kind: "override", reason })}
      />
      <ConfirmDialog
        open={dialog === "rollback"}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Roll back ${i.id}?`}
        body="Reverts the change on prod-eu-1 and creates a linked rollback record."
        confirmLabel="Roll back"
        danger
        busy={act.isPending}
        onConfirm={() => act.mutate({ kind: "rollback" })}
      />
      <ConfirmDialog
        open={dialog === "cancel"}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Cancel remediation of ${i.id}?`}
        body="Stops Twyn working on this incident. Nothing is applied to production."
        confirmLabel="Cancel remediation"
        danger
        busy={act.isPending}
        onConfirm={() => act.mutate({ kind: "cancel" })}
      />
    </>
  );
}
