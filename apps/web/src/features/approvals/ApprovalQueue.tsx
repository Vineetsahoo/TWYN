import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuthStore } from "@/lib/stores/authStore";
import {
  CheckSquare,
  Check,
  X,
  ShieldAlert,
  Clock,
  Sliders,
} from "lucide-react";

interface Props {
  onSelectIncident: (id: string) => void;
}

export const ApprovalQueue: React.FC<Props> = ({ onSelectIncident: _onSelectIncident }) => {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [overrideModalId, setOverrideModalId] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");

  const canApprove = user?.role === "admin" || user?.role === "approver";
  const isAdmin = user?.role === "admin";

  // Fetch escalated decisions
  const { data, isLoading } = useQuery({
    queryKey: ["decisions", "escalated"],
    queryFn: () => api.decisions.list({ verdict: "escalated", pageSize: 50 }),
  });

  // Mutations
  const approveMutation = useMutation({
    mutationFn: (decisionId: string) => api.decisions.approve(decisionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["decisions"] });
      queryClient.invalidateQueries({ queryKey: ["incidents"] });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: ({ decisionId, reason }: { decisionId: string; reason: string }) =>
      api.decisions.reject(decisionId, reason),
    onSuccess: () => {
      setRejectingId(null);
      setRejectReason("");
      queryClient.invalidateQueries({ queryKey: ["decisions"] });
      queryClient.invalidateQueries({ queryKey: ["incidents"] });
    },
  });

  const overrideMutation = useMutation({
    mutationFn: ({ decisionId, reason }: { decisionId: string; reason: string }) =>
      api.decisions.override(decisionId, "auto_promoted", reason),
    onSuccess: () => {
      setOverrideModalId(null);
      setOverrideReason("");
      queryClient.invalidateQueries({ queryKey: ["decisions"] });
      queryClient.invalidateQueries({ queryKey: ["incidents"] });
    },
  });

  const decisions = data?.items || [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <h1 style={{ fontSize: "1.6rem", fontWeight: 700 }}>Human Approval Queue</h1>
            <span
              style={{
                background: "var(--p1-bg)",
                border: "1px solid var(--p1-border)",
                color: "#fca5a5",
                fontSize: "0.75rem",
                fontWeight: 700,
                padding: "2px 8px",
                borderRadius: "var(--radius-pill)",
              }}
            >
              {decisions.length} Awaiting Verification
            </span>
          </div>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "4px" }}>
            Remediations where Twin Fidelity Score (TFS) fell below τ or dry-run was inconclusive.
          </p>
        </div>

        {!canApprove && (
          <div style={{ padding: "8px 14px", background: "rgba(245, 158, 11, 0.12)", border: "1px solid rgba(245, 158, 11, 0.3)", borderRadius: "var(--radius-md)", fontSize: "0.775rem", color: "#fcd34d", display: "flex", alignItems: "center", gap: "6px" }}>
            <ShieldAlert size={14} /> Viewer Role (Read-only)
          </div>
        )}
      </div>

      {/* Decision Cards List */}
      {isLoading ? (
        <div className="glass-panel" style={{ padding: "48px", textAlign: "center", color: "var(--text-muted)" }}>
          Loading approval queue...
        </div>
      ) : decisions.length === 0 ? (
        <div className="glass-panel" style={{ padding: "54px", textAlign: "center" }}>
          <CheckSquare size={36} color="var(--emerald)" style={{ marginBottom: "12px", opacity: 0.8 }} />
          <h3 style={{ fontSize: "1.1rem" }}>Queue is Clear</h3>
          <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", marginTop: "4px" }}>
            No escalated decisions pending human review. Autonomous remediation gate is operational.
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {decisions.map((dec) => {
            const isTfsLow = dec.tfsAtDecision < dec.thresholdAtDecision;
            return (
              <div
                key={dec.id}
                className="glass-panel"
                style={{
                  padding: "20px 24px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "16px",
                  borderLeft: "4px solid var(--amber)",
                }}
              >
                {/* Decision Header */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "10px" }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.8rem", color: "var(--cyan)", fontWeight: 700 }}>
                        {dec.id}
                      </span>
                      <span style={{ fontSize: "0.75rem", padding: "2px 8px", background: "rgba(245, 158, 11, 0.15)", color: "#fcd34d", borderRadius: "var(--radius-pill)", fontWeight: 600 }}>
                        ESCALATED TO HUMAN
                      </span>
                    </div>

                    <div style={{ marginTop: "6px", fontSize: "0.95rem", fontWeight: 600, color: "var(--text-primary)" }}>
                      Reason: <span style={{ color: "#fcd34d" }}>{dec.reason}</span>
                    </div>
                  </div>

                  {/* TFS at decision badge */}
                  <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", textTransform: "uppercase" }}>TFS at Decision</div>
                      <div style={{ fontSize: "1.2rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: isTfsLow ? "var(--amber)" : "var(--emerald)" }}>
                        {(dec.tfsAtDecision * 100).toFixed(0)}%{" "}
                        <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontWeight: 400 }}>
                          (τ = {(dec.thresholdAtDecision * 100).toFixed(0)}%)
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Evidence Summary Banner */}
                <div
                  style={{
                    background: "rgba(0, 0, 0, 0.25)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-sm)",
                    padding: "12px 16px",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "12px",
                    fontSize: "0.825rem",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "18px", color: "var(--text-secondary)" }}>
                    <span>Proposal: <strong style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono)" }}>{dec.proposalId}</strong></span>
                    <span>•</span>
                    <span>Dry-Run ID: <strong style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono)" }}>{dec.dryRunResultId}</strong></span>
                    <span>•</span>
                    <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <Clock size={13} /> {new Date(dec.decidedAt).toLocaleTimeString()}
                    </span>
                  </div>
                </div>

                {/* Bottom Action Row */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid var(--border-subtle)", paddingTop: "14px" }}>
                  <div style={{ fontSize: "0.775rem", color: "var(--text-muted)" }}>
                    Approval routes fix directly to the Production Promotion Service.
                  </div>

                  <div style={{ display: "flex", gap: "10px" }}>
                    {isAdmin && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => setOverrideModalId(dec.id)}
                        title="Admin override to bypass verification gate"
                      >
                        <Sliders size={14} /> Admin Override
                      </button>
                    )}

                    <button
                      className="btn btn-danger btn-sm"
                      disabled={!canApprove || rejectMutation.isPending}
                      onClick={() => setRejectingId(dec.id)}
                    >
                      <X size={14} /> Reject Fix
                    </button>

                    <button
                      className="btn btn-success btn-sm"
                      disabled={!canApprove || approveMutation.isPending}
                      onClick={() => approveMutation.mutate(dec.id)}
                    >
                      <Check size={14} /> Approve & Promote
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Reject Modal */}
      {rejectingId && (
        <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.75)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="glass-panel" style={{ width: "420px", padding: "24px" }}>
            <h3 style={{ fontSize: "1.1rem", marginBottom: "8px" }}>Reject Escalated Decision</h3>
            <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginBottom: "14px" }}>
              A recorded reason is mandatory for the immutable audit log.
            </p>
            <textarea
              rows={3}
              placeholder="State reason for rejecting remediation..."
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              style={{ width: "100%", marginBottom: "16px" }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setRejectingId(null)}>Cancel</button>
              <button
                className="btn btn-danger btn-sm"
                disabled={rejectReason.trim().length < 3 || rejectMutation.isPending}
                onClick={() => rejectMutation.mutate({ decisionId: rejectingId, reason: rejectReason })}
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Override Modal */}
      {overrideModalId && (
        <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.75)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="glass-panel" style={{ width: "420px", padding: "24px" }}>
            <h3 style={{ fontSize: "1.1rem", marginBottom: "8px", color: "var(--amber)" }}>Administrator Manual Override</h3>
            <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginBottom: "14px" }}>
              This will bypass the Twin Fidelity Gate and promote the fix immediately. This action will be logged with elevated audit severity.
            </p>
            <textarea
              rows={3}
              placeholder="Justify this override..."
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              style={{ width: "100%", marginBottom: "16px" }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setOverrideModalId(null)}>Cancel</button>
              <button
                className="btn btn-primary btn-sm"
                disabled={overrideReason.trim().length < 5 || overrideMutation.isPending}
                onClick={() => overrideMutation.mutate({ decisionId: overrideModalId, reason: overrideReason })}
              >
                Execute Override
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
