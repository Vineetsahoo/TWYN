import { Chip } from "@/components/ui/chip";
import type { Decision, DryRunOutcome, IncidentStatus, Tone } from "@/lib/types";
import { isHumanDecision, OUTCOME_LABEL } from "@/lib/pipeline";

export const STATUS: Record<IncidentStatus, [string, Tone]> = {
  diagnosing: ["Diagnosing", "info"],
  proposal_ready: ["Proposal ready", "mute"],
  dry_running: ["Dry-running", "info"],
  awaiting_approval: ["Awaiting approval", "warn"],
  promoted: ["Promoted", "ok"],
  resolved: ["Resolved", "ok"],
  rejected: ["Rejected", "crit"],
  failed: ["Rolled back", "crit"],
};

export const OPEN_STATUSES: IncidentStatus[] = ["diagnosing", "proposal_ready", "dry_running", "awaiting_approval"];

export const StatusChip = ({ status }: { status: IncidentStatus }) => <Chip tone={STATUS[status][1]}>{STATUS[status][0]}</Chip>;

const outcomeTone = (o: DryRunOutcome): Tone =>
  o === "confirmed_fix" ? "ok" : o === "made_worse" || o === "twin_unavailable" ? "crit" : o === "inconclusive" ? "mute" : "warn";

export const OutcomeChip = ({ outcome }: { outcome: DryRunOutcome }) => <Chip tone={outcomeTone(outcome)}>{OUTCOME_LABEL[outcome]}</Chip>;

export function verdictLabel(d: Decision): [string, Tone] {
  if (d.verdict === "escalated") return ["Escalated", "warn"];
  if (d.verdict === "rejected") return [isHumanDecision(d) ? "Rejected by a human" : "Rejected", "crit"];
  return [isHumanDecision(d) ? "Approved by a human" : "Auto-promoted", "ok"];
}

export const VerdictChip = ({ decision }: { decision: Decision }) => {
  const [t, tone] = verdictLabel(decision);
  return <Chip tone={tone}>{t}</Chip>;
};
