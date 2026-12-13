import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuthStore } from "@/lib/stores/authStore";
import { SeverityBadge } from "@/components/SeverityBadge";
import { StatusBadge } from "@/components/StatusBadge";
import { TFSGauge } from "@/components/TFSGauge";
import { ReasoningTrace } from "@/features/incidents/components/ReasoningTrace";
import { HealthDeltaView } from "@/features/incidents/components/HealthDeltaView";
import {
  ArrowLeft,
  Play,
  Clock,
  Check,
  X,
  Terminal,
  ShieldAlert,
} from "lucide-react";

interface Props {
  incidentId: string;
  onBack: () => void;
}

export const IncidentDetail: React.FC<Props> = ({ incidentId, onBack }) => {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const [rejectReason, setRejectReason] = useState("");
  const [showRejectModal, setShowRejectModal] = useState(false);

  // 1. Fetch incident detail
  const { data: incident, isLoading, error } = useQuery({
    queryKey: ["incident", incidentId],
    queryFn: () => api.incidents.get(incidentId),
  });

  // 2. Fetch linked proposals
  const { data: proposals } = useQuery({
    queryKey: ["proposals", incidentId],
    queryFn: () => api.proposals.listForIncident(incidentId),
    enabled: !!incident,
  });

  const proposal = proposals && proposals.length > 0 ? proposals[0] : null;

  // 3. Fetch linked dry-run result if proposal exists
  const { data: dryRun } = useQuery({
    queryKey: ["dryRun", proposal?.id],
    queryFn: () => api.proposals.getDryRunResult(proposal!.id),
    enabled: !!proposal,
    retry: false,
  });

  // 4. Fetch digital twin current status for TFS comparison
  const { data: twinStatus } = useQuery({
    queryKey: ["twinStatus"],
    queryFn: () => api.twin.getStatus(),
  });

  // 5. Trigger Dry Run Mutation
  const dryRunMutation = useMutation({
    mutationFn: () => api.proposals.triggerDryRun(proposal!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["incident", incidentId] });
      queryClient.invalidateQueries({ queryKey: ["dryRun", proposal?.id] });
      queryClient.invalidateQueries({ queryKey: ["decisions"] });
    },
  });

  // 6. Approve / Reject mutations (role gated)
  const canApprove = user?.role === "admin" || user?.role === "approver";

  const approveMutation = useMutation({
    mutationFn: async () => {
      // Find decision for this proposal
      const decisionsRes = await api.decisions.list({ pageSize: 50 });
      const dec = decisionsRes.items.find((d) => d.proposalId === proposal?.id);
      if (!dec) throw new Error("No decision record found for this proposal");
      return api.decisions.approve(dec.id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["incident", incidentId] });
      queryClient.invalidateQueries({ queryKey: ["decisions"] });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async (reason: string) => {
      const decisionsRes = await api.decisions.list({ pageSize: 50 });
      const dec = decisionsRes.items.find((d) => d.proposalId === proposal?.id);
      if (!dec) throw new Error("No decision record found for this proposal");
      return api.decisions.reject(dec.id, reason);
    },
    onSuccess: () => {
      setShowRejectModal(false);
      queryClient.invalidateQueries({ queryKey: ["incident", incidentId] });
      queryClient.invalidateQueries({ queryKey: ["decisions"] });
    },
  });

  if (isLoading) {
    return (
      <div className="glass-panel" style={{ padding: "48px", textAlign: "center", color: "var(--text-muted)" }}>
        Loading incident details...
      </div>
    );
  }

  if (error || !incident) {
    return (
      <div className="glass-panel" style={{ padding: "36px", textAlign: "center", color: "var(--rose)" }}>
        <h3>Error loading incident</h3>
        <p style={{ marginTop: "8px" }}>{(error as Error)?.message || "Incident not found"}</p>
        <button className="btn btn-secondary" onClick={onBack} style={{ marginTop: "16px" }}>
          <ArrowLeft size={16} /> Back to Feed
        </button>
      </div>
    );
  }

  const currentTfs = dryRun?.tfsAtDecision ?? twinStatus?.tfs ?? 0.85;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Top Bar with Back button & Header Info */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <button onClick={onBack} className="btn btn-secondary" title="Return to feed">
            <ArrowLeft size={16} /> Back
          </button>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <SeverityBadge severity={incident.severity} />
              <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>{incident.service}</h1>
              <StatusBadge status={incident.status} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", marginTop: "4px", fontSize: "0.8rem", color: "var(--text-muted)" }}>
              <span>ID: <strong style={{ color: "var(--cyan)", fontFamily: "var(--font-mono)" }}>{incident.id}</strong></span>
              <span>•</span>
              <span>Cluster: {incident.cluster}</span>
              <span>•</span>
              <span>Trigger: {incident.triggerSource}</span>
              <span>•</span>
              <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Clock size={13} /> {new Date(incident.createdAt).toLocaleString()}
              </span>
            </div>
          </div>
        </div>

        {/* Action Buttons for Awaiting Approval state */}
        {incident.status === "awaiting_approval" && (
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <button
              className="btn btn-danger"
              disabled={!canApprove || rejectMutation.isPending}
              onClick={() => setShowRejectModal(true)}
              title={!canApprove ? "Approver or Admin role required" : "Reject proposed remediation"}
            >
              <X size={16} /> Reject
            </button>
            <button
              className="btn btn-success"
              disabled={!canApprove || approveMutation.isPending}
              onClick={() => approveMutation.mutate()}
              title={!canApprove ? "Approver or Admin role required" : "Approve and promote to production"}
            >
              <Check size={16} /> Approve & Promote
            </button>
          </div>
        )}
      </div>

      {/* Role gate advisory banner if viewer */}
      {incident.status === "awaiting_approval" && !canApprove && (
        <div style={{ padding: "10px 16px", background: "rgba(245, 158, 11, 0.12)", border: "1px solid rgba(245, 158, 11, 0.3)", borderRadius: "var(--radius-md)", fontSize: "0.8rem", color: "#fcd34d", display: "flex", alignItems: "center", gap: "8px" }}>
          <ShieldAlert size={16} />
          <span>You are logged in as <strong>{user?.role}</strong> (read-only). Switch to <strong>Approver</strong> or <strong>Admin</strong> in the top header to take action on this escalated decision.</span>
        </div>
      )}

      {/* Grid Layout: Left Diagnosis & Fix, Right Twin Verification & TFS */}
      <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: "20px" }}>
        {/* Left Column: Root Cause & Proposal */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {/* Root Cause Card */}
          <div className="glass-panel" style={{ padding: "20px" }}>
            <h3 style={{ fontSize: "1rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "8px" }}>
              Diagnosed Root Cause
            </h3>
            <p style={{ fontSize: "1.05rem", fontWeight: 500, color: "var(--text-primary)", lineHeight: 1.6 }}>
              {incident.diagnosis?.rootCause || "Diagnosis in progress. Twyn Agent is correlating cluster logs and telemetry..."}
            </p>
          </div>

          {/* Reasoning Trace Accordion */}
          {incident.diagnosis?.reasoningTrace && incident.diagnosis.reasoningTrace.length > 0 && (
            <ReasoningTrace
              steps={incident.diagnosis.reasoningTrace}
              confidence={incident.diagnosis.confidence}
            />
          )}

          {/* Fix Proposal Card */}
          <div className="glass-panel" style={{ padding: "20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <Terminal size={18} color="var(--cyan)" />
                <h3 style={{ fontSize: "1rem" }}>Autonomous Fix Proposal</h3>
              </div>
              {proposal && (
                <span
                  style={{
                    fontSize: "0.75rem",
                    padding: "2px 8px",
                    borderRadius: "var(--radius-pill)",
                    background: proposal.twinnable ? "rgba(16, 185, 129, 0.15)" : "rgba(244, 63, 94, 0.15)",
                    color: proposal.twinnable ? "var(--emerald)" : "var(--rose)",
                    border: `1px solid ${proposal.twinnable ? "rgba(16, 185, 129, 0.3)" : "rgba(244, 63, 94, 0.3)"}`,
                  }}
                >
                  {proposal.twinnable ? "Twinnable Action" : "Non-Twinnable (Escalate)"}
                </span>
              )}
            </div>

            {proposal ? (
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
                  <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>Action Type:</span>
                  <code style={{ background: "rgba(0, 212, 255, 0.1)", color: "var(--cyan)", padding: "2px 8px", borderRadius: "4px", fontSize: "0.85rem" }}>
                    {proposal.actionType}
                  </code>
                </div>

                <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "6px" }}>
                  Action Payload:
                </div>
                <pre
                  style={{
                    background: "rgba(0, 0, 0, 0.35)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-sm)",
                    padding: "12px",
                    fontSize: "0.8rem",
                    overflowX: "auto",
                    color: "#e2e8f0",
                  }}
                >
                  {JSON.stringify(proposal.actionPayload, null, 2)}
                </pre>

                {/* Dry Run Trigger Button if not yet dry-run */}
                {!dryRun && incident.status === "proposal_ready" && (
                  <div style={{ marginTop: "16px" }}>
                    <button
                      className="btn btn-primary"
                      onClick={() => dryRunMutation.mutate()}
                      disabled={dryRunMutation.isPending}
                    >
                      <Play size={16} /> Execute Dry-Run in Digital Twin
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem", fontStyle: "italic" }}>
                No fix proposal generated yet.
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Twin Fidelity Score & Verification Verdict */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {/* Twin Fidelity Score Gauge */}
          <div className="glass-panel" style={{ padding: "22px" }}>
            <h3 style={{ fontSize: "1rem", textAlign: "center", marginBottom: "16px" }}>
              Twin Fidelity Score (TFS)
            </h3>
            <TFSGauge
              tfs={currentTfs}
              threshold={twinStatus?.threshold || 0.80}
              components={twinStatus?.components}
              size="lg"
            />
          </div>

          {/* Dry Run Verification Result */}
          <div className="glass-panel" style={{ padding: "20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <h3 style={{ fontSize: "1rem" }}>Twin Verification Result</h3>
              {dryRun && (
                <span
                  style={{
                    fontSize: "0.75rem",
                    padding: "3px 9px",
                    borderRadius: "var(--radius-pill)",
                    background: dryRun.outcome === "confirmed_fix" ? "rgba(16, 185, 129, 0.15)" : "rgba(239, 68, 68, 0.15)",
                    color: dryRun.outcome === "confirmed_fix" ? "#6ee7b7" : "#fca5a5",
                    fontWeight: 600,
                  }}
                >
                  {dryRun.outcome.replace("_", " ").toUpperCase()}
                </span>
              )}
            </div>

            {dryRun ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                <div>
                  <div style={{ fontSize: "0.775rem", color: "var(--text-muted)", marginBottom: "8px" }}>
                    Observed Health Delta:
                  </div>
                  <HealthDeltaView healthDelta={dryRun.healthDelta} />
                </div>

                <div style={{ fontSize: "0.775rem", color: "var(--text-muted)", borderTop: "1px solid var(--border-subtle)", paddingTop: "10px" }}>
                  <span>Verified in isolated replica: </span>
                  <strong style={{ color: "var(--text-primary)" }}>twin-eu-1</strong>
                </div>
              </div>
            ) : (
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem", fontStyle: "italic", textAlign: "center", padding: "20px 0" }}>
                Awaiting dry-run execution in digital twin.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Rejection Modal */}
      {showRejectModal && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "rgba(0, 0, 0, 0.75)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
          }}
        >
          <div className="glass-panel" style={{ width: "440px", padding: "24px" }}>
            <h3 style={{ fontSize: "1.1rem", marginBottom: "10px" }}>Reject Proposed Fix</h3>
            <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginBottom: "16px" }}>
              Please state why this remediation proposal is being rejected for the audit record.
            </p>

            <textarea
              rows={3}
              placeholder="e.g., Target revision has unrelated dependency conflicts..."
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              style={{ width: "100%", marginBottom: "16px" }}
            />

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button className="btn btn-secondary" onClick={() => setShowRejectModal(false)}>
                Cancel
              </button>
              <button
                className="btn btn-danger"
                disabled={rejectReason.trim().length < 3 || rejectMutation.isPending}
                onClick={() => rejectMutation.mutate(rejectReason)}
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
