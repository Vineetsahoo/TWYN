import type { IncidentBundle } from "./queries";
import { f2, plural } from "./utils";

export type StageState = "done" | "active" | "hold" | "fail" | "wait" | "skip";
export interface Stage {
  label: string;
  state: StageState;
  detail: string;
}

export const STAGE_LABELS = ["Diagnose", "Propose", "Twin dry-run", "Gate", "Production"] as const;

const OUTCOME_LABEL: Record<string, string> = {
  confirmed_fix: "Confirmed fix",
  no_effect: "No effect",
  made_worse: "Made worse",
  inconclusive: "Inconclusive",
  timed_out: "Timed out",
  twin_unavailable: "Twin unavailable",
};

export const isHumanDecision = (d: { decidedBy: unknown }) => typeof d.decidedBy === "object" && d.decidedBy !== null;

/** Derive the five pipeline stages (diagnose → production) for one incident. */
export function deriveStages(b: IncidentBundle, tau: number): Stage[] {
  const { incident: i, proposal: p, dryRun: dr, decision: d, promotions } = b;
  const s = i.status;
  const wait = (detail = ""): Stage => ({ label: "", state: "wait", detail });

  const diagnose: Stage = i.diagnosis
    ? { label: "", state: "done", detail: `${Math.round(i.diagnosis.confidence * 100)}% confident, ${plural(i.diagnosis.reasoningTrace.length, "step")}` }
    : { label: "", state: "active", detail: "Reading telemetry…" };

  const propose: Stage = p ? { label: "", state: "done", detail: p.actionType } : s === "diagnosing" ? wait() : wait("No proposal yet");

  let dry: Stage;
  if (p && !p.twinnable) dry = { label: "", state: "skip", detail: "Skipped: this action can't be tested in a twin" };
  else if (s === "dry_running") dry = { label: "", state: "active", detail: "Testing in the twin…" };
  else if (dr)
    dry = { label: "", state: dr.outcome === "confirmed_fix" ? "done" : "fail", detail: OUTCOME_LABEL[dr.outcome] ?? dr.outcome };
  else dry = p ? wait("Queued") : wait();

  let gate: Stage;
  if (!d) gate = wait(p ? `Needs fidelity ≥ ${f2(tau)} and a confirmed fix` : "");
  else if (d.verdict === "escalated")
    gate = { label: "", state: "hold", detail: p && !p.twinnable ? "Needs a human: action can't be twin-tested" : `Fidelity ${f2(d.tfsAtDecision)} is below ${f2(d.thresholdAtDecision || tau)}` };
  else if (d.verdict === "rejected") gate = { label: "", state: "fail", detail: isHumanDecision(d) ? "rejected by a human" : "rejected" };
  else gate = { label: "", state: "done", detail: isHumanDecision(d) ? "approved by a human" : "auto-promoted" };

  let prod: Stage;
  const rolledBack = promotions.some((x) => x.status === "rolled_back") || s === "failed";
  if (rolledBack) prod = { label: "", state: "fail", detail: "Applied, then rolled back" };
  else if (s === "awaiting_approval") prod = { label: "", state: "hold", detail: "waiting for an approver" };
  else if (s === "rejected") prod = { label: "", state: "fail", detail: "Not applied" };
  else if (s === "promoted" || s === "resolved") prod = { label: "", state: "done", detail: s === "resolved" ? "Applied and recovered" : "Applied" };
  else prod = wait();

  return [diagnose, propose, dry, gate, prod].map((st, n) => ({ ...st, label: STAGE_LABELS[n] }));
}

export { OUTCOME_LABEL };
