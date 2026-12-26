import type { Tone, WebSocketEvent } from "./types";
import { f2, f3 } from "./utils";

/** Turn a live-feed event into a one-line, human-readable message with a status tone. */
export function describeEvent(e: WebSocketEvent): { tone: Tone; text: string } {
  const p = e.payload ?? {};
  switch (e.type) {
    case "twin.tfs_updated":
      return { tone: "mute", text: `TFS → ${f3(p.tfs)}` };
    case "incident.created":
      return { tone: "info", text: `${p.id} ${p.severity} ${p.service}` };
    case "incident.updated":
      return { tone: "info", text: `${p.incidentId} → ${String(p.status).replace(/_/g, " ")}` };
    case "diagnosis.step":
      return { tone: "info", text: `${p.incidentId} ${p.step?.action ?? "diagnosis step"}` };
    case "decision.made": {
      const tone: Tone = p.verdict === "auto_promoted" ? "ok" : p.verdict === "rejected" ? "crit" : "warn";
      return { tone, text: `${p.id} ${String(p.verdict).replace(/_/g, " ")} · TFS ${f2(p.tfsAtDecision)}` };
    }
    case "dry_run.completed": {
      const tone: Tone = p.outcome === "confirmed_fix" ? "ok" : p.outcome === "made_worse" ? "crit" : "warn";
      return { tone, text: `${p.proposalId} dry-run: ${String(p.outcome).replace(/_/g, " ")}` };
    }
    case "escalation.sla_breached":
      return { tone: "crit", text: `${p.decisionId} past its SLA · on-call ${p.paged ? "paged" : "page failed"}` };
    case "escalation.created":
      return { tone: "warn", text: `${p.incidentId ?? p.decisionId ?? ""} escalated: needs a human` };
    case "promotion.applied":
      return { tone: p.rollbackOf ? "crit" : "ok", text: p.rollbackOf ? `rollback of ${p.rollbackOf}` : `${p.id} applied` };
    case "promotion.verified":
      return { tone: "ok", text: `${p.incidentId ?? p.promotionId} fixed: production recovered` };
    case "promotion.not_recovered":
      return {
        tone: "crit",
        text: `${p.incidentId ?? p.promotionId} did not recover · ${p.rolledBack ? "fix rolled back" : "rollback failed"}: ${p.reason}`,
      };
    case "policy.updated":
      return { tone: "mute", text: "policy changed" };
    case "connection.established":
      return { tone: "mute", text: "connected to live feed" };
    default:
      return { tone: "mute", text: JSON.stringify(p).slice(0, 80) };
  }
}
