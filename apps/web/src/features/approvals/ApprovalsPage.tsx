import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Chip, SeverityTag } from "@/components/ui/chip";
import { Empty, Panel, PanelBody, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { Sla } from "@/components/Sla";
import { ConfirmDialog } from "@/features/incidents/ActionDialogs";
import { api } from "@/lib/api";
import { useEscalations, type Escalation } from "@/lib/escalations";
import { OUTCOME_LABEL } from "@/lib/pipeline";
import { can, useAuth } from "@/lib/stores/auth";
import { f2 } from "@/lib/utils";

function Evidence({ e }: { e: Escalation }) {
  const proposal = useQuery({ queryKey: ["proposal", e.decision.proposalId], queryFn: () => api.proposals.get(e.decision.proposalId) });
  const p = proposal.data;
  const dry = useQuery({
    queryKey: ["dryrun", e.decision.proposalId],
    queryFn: () => api.proposals.dryRunResult(e.decision.proposalId),
    enabled: !!p?.twinnable,
  });
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-[18px] gap-y-2 text-[13px]">
      <dt className="text-fg-3">Action</dt>
      <dd className="font-mono">{p?.actionType ?? "…"}</dd>
      <dt className="text-fg-3">Why escalated</dt>
      <dd>{e.decision.reason}</dd>
      <dt className="text-fg-3">Dry-run</dt>
      <dd className="font-mono">{dry.data ? OUTCOME_LABEL[dry.data.outcome] : p && !p.twinnable ? "skipped (non-twinnable)" : dry.isLoading ? "…" : "none"}</dd>
      <dt className="text-fg-3">Twin fidelity</dt>
      <dd className="font-medium">{f2(e.decision.tfsAtDecision)} (threshold {f2(e.decision.thresholdAtDecision)})</dd>
      <dt className="text-fg-3">Agent confidence</dt>
      <dd className="font-mono">{f2(e.incident.diagnosis?.confidence)}</dd>
    </dl>
  );
}

export function ApprovalsPage() {
  const { items, slaMinutes, isLoading, error } = useEscalations();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ kind: "approve" | "reject" | "override"; e: Escalation } | null>(null);
  const actor = can.act(user);

  const act = useMutation({
    mutationFn: ({ kind, e, reason }: { kind: "approve" | "reject" | "override"; e: Escalation; reason?: string }) =>
      kind === "approve"
        ? api.decisions.approve(e.decision.id)
        : kind === "reject"
          ? api.decisions.reject(e.decision.id, reason!)
          : api.decisions.override(e.decision.id, "auto_promoted", reason!),
    onSuccess: (_, { kind, e }) => {
      toast(
        `${e.incident.id}: ${kind === "approve" ? "approved and promoted" : kind === "reject" ? "rejected" : "promoted by admin override"}`,
        kind === "reject" ? "crit" : kind === "override" ? "warn" : "ok",
      );
      setDialog(null);
      for (const k of ["decisions", "incidents", "incident", "promotions", "audit"]) qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (err) => toast(err.message, "crit"),
  });

  return (
    <>
      <PageHeader
        title="Approval queue"
        description="Fixes the gate would not apply on its own. Each one carries the twin's evidence."
        actions={<Chip tone={items.length ? "warn" : "ok"}>{items.length} pending</Chip>}
      />
      {error && <QueryError error={error} />}
      {!actor && (
        <Panel className="mb-3.5">
          <PanelBody>You're signed in as a viewer. Switch "View as" to approver or admin to act on this queue.</PanelBody>
        </Panel>
      )}
      {isLoading ? (
        <Skeleton className="h-44 w-full" />
      ) : items.length === 0 ? (
        <Panel>
          <Empty>Queue clear. Nothing needs a human right now.</Empty>
        </Panel>
      ) : (
        <div className="flex flex-col gap-3.5">
          {items.map((e) => (
            <Panel key={e.decision.id} className="grid grid-cols-[minmax(0,1fr)_300px] max-[1100px]:grid-cols-1">
              <div className="p-4">
                <div className="flex flex-wrap items-center gap-2.5">
                  <SeverityTag severity={e.incident.severity} />
                  <b className="text-base">{e.incident.service}</b>
                  <span className="font-mono text-fg-3">{e.incident.id}</span>
                  <span className="flex-1" />
                  <Sla decidedAt={e.decision.decidedAt} slaMinutes={slaMinutes} />
                </div>
                <p className="mt-2.5 mb-3">{e.incident.diagnosis?.rootCause}</p>
                <Evidence e={e} />
              </div>
              <div className="flex flex-col justify-center gap-2 border-l border-line p-4 max-[1100px]:border-t max-[1100px]:border-l-0">
                <Button variant="primary" disabled={!actor} onClick={() => setDialog({ kind: "approve", e })}>
                  Approve and promote
                </Button>
                <Button variant="danger" disabled={!actor} onClick={() => setDialog({ kind: "reject", e })}>
                  Reject with reason
                </Button>
                {can.admin(user) && <Button onClick={() => setDialog({ kind: "override", e })}>Admin override</Button>}
                <Button asChild>
                  <Link to={`/incidents/${e.incident.id}`}>View evidence</Link>
                </Button>
              </div>
            </Panel>
          ))}
        </div>
      )}
      {dialog && (
        <ConfirmDialog
          open
          onOpenChange={(v) => !v && setDialog(null)}
          title={
            dialog.kind === "approve" ? `Approve ${dialog.e.incident.id}?` : dialog.kind === "reject" ? `Reject ${dialog.e.incident.id}` : `Admin override for ${dialog.e.incident.id}`
          }
          body={
            dialog.kind === "approve"
              ? "This applies the fix to prod-eu-1 now. Your name and the twin's evidence are written to the audit trail."
              : dialog.kind === "reject"
                ? "Nothing will be applied. Say what you saw in the evidence."
                : <span className="text-warn">This bypasses the verification gate and is logged with elevated severity.</span>
          }
          reasonLabel={dialog.kind === "approve" ? undefined : dialog.kind === "reject" ? "Reason" : "Justification"}
          confirmLabel={dialog.kind === "approve" ? "Approve and promote" : dialog.kind === "reject" ? "Reject" : "Override and promote"}
          danger={dialog.kind === "reject"}
          busy={act.isPending}
          onConfirm={(reason) => act.mutate({ kind: dialog.kind, e: dialog.e, reason })}
        />
      )}
    </>
  );
}
