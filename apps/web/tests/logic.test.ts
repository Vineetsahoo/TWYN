import { describe, expect, it } from "vitest";
import { NAV, navFor } from "@/app/nav";
import { slaLeft } from "@/lib/escalations";
import { describeEvent } from "@/lib/events";
import { deriveStages } from "@/lib/pipeline";
import { can } from "@/lib/stores/auth";
import type { IncidentStatus, User } from "@/lib/types";
import { ago, agoText, f2, freshnessScore, initials, plural } from "@/lib/utils";
import { bundle, decision, diagnosis, dryRun, incident, promotion, proposal } from "./builders";

const at = (status: IncidentStatus) => incident({ status, diagnosis });
const states = (b: Parameters<typeof deriveStages>[0]) => deriveStages(b, 0.8).map((s) => s.state).join(" ");
const detail = (b: Parameters<typeof deriveStages>[0], n: number) => deriveStages(b, 0.8)[n].detail;

describe("incident pipeline", () => {
  const p = proposal();
  it.each([
    ["a new incident", bundle(), "active wait wait wait wait"],
    ["a proposal", bundle({ incident: at("proposal_ready"), proposal: p }), "done done wait wait wait"],
    ["a running dry-run", bundle({ incident: at("dry_running"), proposal: p }), "done done active wait wait"],
    [
      "an automatic promotion",
      bundle({ incident: at("promoted"), proposal: p, dryRun: dryRun("confirmed_fix"), decision: decision(), promotions: [promotion()] }),
      "done done done done done",
    ],
    [
      "an escalation",
      bundle({ incident: at("awaiting_approval"), proposal: p, dryRun: dryRun("no_effect"), decision: decision({ verdict: "escalated" }) }),
      "done done fail hold hold",
    ],
    [
      "a rejection",
      bundle({ incident: at("rejected"), proposal: p, dryRun: dryRun("made_worse"), decision: decision({ verdict: "rejected", decidedBy: { userId: "u" } }) }),
      "done done fail fail fail",
    ],
    [
      "a rollback",
      bundle({ incident: at("failed"), proposal: p, dryRun: dryRun("confirmed_fix"), decision: decision(), promotions: [promotion({ status: "rolled_back" })] }),
      "done done done done fail",
    ],
    [
      "a fix that can't be twin-tested",
      bundle({ incident: at("awaiting_approval"), proposal: proposal({ twinnable: false }), decision: decision({ verdict: "escalated" }) }),
      "done done skip hold hold",
    ],
  ])("%s", (_, b, expected) => expect(states(b)).toBe(expected));

  it("says who decided", () => {
    const b = bundle({ incident: at("promoted"), proposal: p, decision: decision() });
    expect(detail(b, 3)).toBe("auto-promoted");
    expect(detail({ ...b, decision: decision({ decidedBy: { userId: "u" } }) }, 3)).toBe("approved by a human");
  });

  it("explains a low-fidelity escalation", () => {
    const d = decision({ verdict: "escalated", tfsAtDecision: 0.72 });
    expect(detail(bundle({ incident: at("awaiting_approval"), proposal: p, dryRun: dryRun("confirmed_fix"), decision: d }), 3)).toBe(
      "Fidelity 0.72 is below 0.80",
    );
  });

  // Known gaps. `fails` turns red once the bug is fixed: change it to `it` then.
  it.fails("does not blame fidelity when the dry-run is what failed", () => {
    const d = decision({ verdict: "escalated", tfsAtDecision: 0.92 });
    // Today: "Fidelity 0.92 is below 0.80"
    expect(detail(bundle({ incident: at("awaiting_approval"), proposal: p, dryRun: dryRun("no_effect"), decision: d }), 3)).not.toMatch(/below/);
  });
  it.fails("does not claim a rollback when nothing was ever applied", () => {
    // A dry-run that crashed, or an applier that failed, also ends in `failed`.
    expect(detail(bundle({ incident: at("failed"), proposal: p }), 4)).not.toMatch(/applied, then rolled back/i);
  });
});

describe("live feed messages", () => {
  it.each([
    ["incident.updated", { incidentId: "inc-1", status: "dry_running" }, "info", "inc-1 → dry running"],
    ["decision.made", { id: "d", verdict: "escalated", tfsAtDecision: 0.7 }, "warn", "d escalated · TFS 0.70"],
    ["decision.made", { id: "d", verdict: "rejected", tfsAtDecision: 0.7 }, "crit", "d rejected · TFS 0.70"],
    ["dry_run.completed", { proposalId: "p", outcome: "made_worse" }, "crit", "p dry-run: made worse"],
    ["dry_run.completed", { proposalId: "p", outcome: "twin_unavailable" }, "warn", "p dry-run: twin unavailable"],
    ["promotion.applied", { id: "x" }, "ok", "x applied"],
    ["promotion.applied", { id: "x", rollbackOf: "y" }, "crit", "rollback of y"],
    ["promotion.verified", { promotionId: "x", incidentId: "inc-1" }, "ok", "inc-1 fixed: production recovered"],
    ["promotion.not_recovered", { promotionId: "x", incidentId: "inc-1", rolledBack: true, reason: "2 pods crashing" }, "crit", "inc-1 did not recover · fix rolled back: 2 pods crashing"],
    ["promotion.not_recovered", { promotionId: "x", incidentId: null, rolledBack: false, reason: "why" }, "crit", "x did not recover · rollback failed: why"],
    ["escalation.sla_breached", { decisionId: "d", paged: false }, "crit", "d past its SLA · on-call page failed"],
    ["something.new", { a: 1 }, "mute", '{"a":1}'],
  ])("%s %o", (type, payload, tone, text) => expect(describeEvent({ type, payload })).toEqual({ tone, text }));
});

describe("helpers", () => {
  const now = Date.parse("2026-01-02T00:00:00Z");
  const before = (minutes: number) => new Date(now - minutes * 60000).toISOString();
  it("formats ages", () => {
    expect([0, 11, 180, 2880].map((m) => ago(before(m), now))).toEqual(["now", "11m", "3h", "2d"]);
    expect(agoText(before(0), now)).toBe("just now");
  });
  it("counts the SLA down and past zero", () => {
    expect(slaLeft(before(5), 15, now)).toBe(10);
    expect(slaLeft(before(20), 15, now)).toBe(-5);
  });
  it("matches the backend's freshness score", () => {
    expect([-5, 0, 900, 3600, 9999].map(freshnessScore)).toEqual([1, 1, 0.75, 0, 0]);
  });
  it("formats numbers and names", () => {
    expect([f2(null), f2(0), f2(0.876)]).toEqual(["—", "0.00", "0.88"]);
    expect([plural(1, "step"), plural(0, "step")]).toEqual(["1 step", "0 steps"]);
    expect(initials("Alex Chen (Admin)")).toBe("AC");
  });
  it("finds the page a path belongs to", () => {
    expect(navFor("/")?.label).toBe("Overview");
    expect(navFor("/twin/fidelity")?.label).toBe("Twin fidelity");
    expect(navFor("/incidents/inc-1")?.label).toBe("Incidents");
    expect(navFor("/incidentsX")).toBeUndefined();
    expect(NAV.filter((n) => n.adminOnly).map((n) => n.to)).toEqual(["/cluster", "/users"]);
  });
  it("knows what each role may do", () => {
    const u = (role: string) => ({ role }) as User;
    expect(["admin", "approver", "viewer"].map((r) => [can.act(u(r)), can.admin(u(r))])).toEqual([[true, true], [true, false], [false, false]]);
    expect(can.act(null) || can.admin(null)).toBe(false);
  });
});
