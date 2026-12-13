import { useDecisions, useIncidents, usePolicy } from "./queries";
import type { Decision, Incident } from "./types";

export interface Escalation {
  incident: Incident;
  decision: Decision;
}

/** Escalated decisions joined to their incidents (through the diagnosis's proposalId), oldest first. */
export function useEscalations() {
  const incidents = useIncidents();
  const decisions = useDecisions("escalated");
  const policy = usePolicy();
  const byProposal = new Map((incidents.data?.items ?? []).map((i) => [i.diagnosis?.proposalId, i]));
  const items: Escalation[] = (decisions.data?.items ?? [])
    .map((d) => ({ decision: d, incident: byProposal.get(d.proposalId)! }))
    .filter((e) => e.incident)
    .sort((a, b) => a.decision.decidedAt.localeCompare(b.decision.decidedAt));
  return {
    items,
    slaMinutes: policy.data?.escalationSlaMinutes ?? 15,
    isLoading: incidents.isLoading || decisions.isLoading,
    error: incidents.error ?? decisions.error,
  };
}

/** Remaining SLA in minutes (negative when overdue). */
export const slaLeft = (decidedAt: string, slaMinutes: number, now = Date.now()) =>
  slaMinutes - (now - new Date(decidedAt).getTime()) / 60000;
