import React, { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuthStore } from "@/lib/stores/authStore";
import { PolicyWeights } from "@/lib/types";
import { Shield, Save, History, Check, X, Plus } from "lucide-react";

export const PolicySettings: React.FC = () => {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const isAdmin = user?.role === "admin";

  const { data: policy, isLoading } = useQuery({
    queryKey: ["policy"],
    queryFn: () => api.policies.get(),
  });

  const { data: history } = useQuery({
    queryKey: ["policyHistory"],
    queryFn: () => api.policies.getHistory(),
  });

  // Local form state
  const [threshold, setThreshold] = useState<number>(0.80);
  const [slaMinutes, setSlaMinutes] = useState<number>(15);
  const [weights, setWeights] = useState<PolicyWeights>({
    traffic: 0.3,
    configParity: 0.3,
    dataFreshness: 0.2,
    stability: 0.2,
  });
  const [nonTwinnable, setNonTwinnable] = useState<string[]>([]);
  const [newActionInput, setNewActionInput] = useState("");
  const [saveSuccess, setSaveSuccess] = useState(false);

  useEffect(() => {
    if (policy) {
      setThreshold(policy.tfsThreshold);
      setSlaMinutes(policy.escalationSlaMinutes);
      setWeights(policy.weights);
      setNonTwinnable(policy.nonTwinnableActionTypes || []);
    }
  }, [policy]);

  // Mutations
  const updateThresholdMutation = useMutation({
    mutationFn: () => api.policies.updateThreshold(threshold, "Adjusted threshold via dashboard"),
  });

  const updateRulesMutation = useMutation({
    mutationFn: () =>
      api.policies.updateEscalationRules(slaMinutes, nonTwinnable, "Updated SLA and non-twinnable types"),
  });

  const updateWeightsMutation = useMutation({
    mutationFn: () => api.policies.updateWeights(weights, "Rebalanced component weights"),
  });

  const handleSaveAll = async () => {
    try {
      await updateThresholdMutation.mutateAsync();
      await updateRulesMutation.mutateAsync();
      await updateWeightsMutation.mutateAsync();
      queryClient.invalidateQueries({ queryKey: ["policy"] });
      queryClient.invalidateQueries({ queryKey: ["policyHistory"] });
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    } catch (err: any) {
      alert(`Failed to save policy: ${err.message}`);
    }
  };

  const handleAddNonTwinnable = () => {
    if (newActionInput.trim() && !nonTwinnable.includes(newActionInput.trim())) {
      setNonTwinnable([...nonTwinnable, newActionInput.trim()]);
      setNewActionInput("");
    }
  };

  const handleRemoveNonTwinnable = (action: string) => {
    setNonTwinnable(nonTwinnable.filter((a) => a !== action));
  };

  if (isLoading) {
    return <div className="glass-panel" style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>Loading policy configuration...</div>;
  }

  const weightSum = Number((weights.traffic + weights.configParity + weights.dataFreshness + weights.stability).toFixed(2));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: "1.6rem", fontWeight: 700 }}>Remediation Policy & Safety Gates</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "4px" }}>
            Configure Twin Fidelity Score threshold (τ), drift weighting vectors, and escalation SLA bounds.
          </p>
        </div>

        <button
          className="btn btn-primary"
          disabled={!isAdmin || weightSum !== 1.0}
          onClick={handleSaveAll}
          title={!isAdmin ? "Administrator role required to modify policy" : "Save and version policy"}
        >
          {saveSuccess ? <Check size={16} /> : <Save size={16} />}
          {saveSuccess ? "Saved Successfully!" : "Save Policy (Admin)"}
        </button>
      </div>

      {!isAdmin && (
        <div style={{ padding: "10px 16px", background: "rgba(245, 158, 11, 0.12)", border: "1px solid rgba(245, 158, 11, 0.3)", borderRadius: "var(--radius-md)", fontSize: "0.8rem", color: "#fcd34d", display: "flex", alignItems: "center", gap: "8px" }}>
          <Shield size={16} />
          <span>You are viewing policy settings with <strong>{user?.role}</strong> role. Only <strong>Admin</strong> users can persist modifications. Switch roles in the top bar to test.</span>
        </div>
      )}

      {/* Grid: 2 Columns */}
      <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: "20px" }}>
        {/* Left: Threshold & Weights */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {/* TFS Threshold (τ) */}
          <div className="glass-panel" style={{ padding: "22px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
              <h3 style={{ fontSize: "1.05rem" }}>Auto-Promotion Threshold (τ)</h3>
              <span style={{ fontSize: "1.4rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: "var(--cyan)" }}>
                {(threshold * 100).toFixed(0)}%
              </span>
            </div>
            <p style={{ fontSize: "0.825rem", color: "var(--text-secondary)", marginBottom: "16px" }}>
              Remediations dry-run in the digital twin are auto-promoted to production only when TFS is greater than or equal to τ.
            </p>

            <input
              type="range"
              min="0.50"
              max="0.99"
              step="0.01"
              value={threshold}
              disabled={!isAdmin}
              onChange={(e) => setThreshold(parseFloat(e.target.value))}
              style={{ width: "100%", height: "6px" }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "6px" }}>
              <span>50% (Permissive)</span>
              <span>80% (Default Safe)</span>
              <span>99% (Strict Proof)</span>
            </div>
          </div>

          {/* Component Weights */}
          <div className="glass-panel" style={{ padding: "22px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
              <h3 style={{ fontSize: "1.05rem" }}>TFS Component Weights</h3>
              <span style={{ fontSize: "0.8rem", color: weightSum === 1.0 ? "var(--emerald)" : "var(--rose)", fontWeight: 600 }}>
                Sum: {weightSum} / 1.0
              </span>
            </div>
            <p style={{ fontSize: "0.825rem", color: "var(--text-secondary)", marginBottom: "18px" }}>
              Relative contribution of each drift vector to the overall Twin Fidelity Score formula.
            </p>

            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "4px" }}>
                  <span>Traffic Similarity (w₁)</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{(weights.traffic * 100).toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min="0.0"
                  max="0.6"
                  step="0.05"
                  value={weights.traffic}
                  disabled={!isAdmin}
                  onChange={(e) => setWeights({ ...weights, traffic: parseFloat(e.target.value) })}
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "4px" }}>
                  <span>Config Parity (w₂)</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{(weights.configParity * 100).toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min="0.0"
                  max="0.6"
                  step="0.05"
                  value={weights.configParity}
                  disabled={!isAdmin}
                  onChange={(e) => setWeights({ ...weights, configParity: parseFloat(e.target.value) })}
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "4px" }}>
                  <span>Data Freshness (w₃)</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{(weights.dataFreshness * 100).toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min="0.0"
                  max="0.6"
                  step="0.05"
                  value={weights.dataFreshness}
                  disabled={!isAdmin}
                  onChange={(e) => setWeights({ ...weights, dataFreshness: parseFloat(e.target.value) })}
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "4px" }}>
                  <span>Twin Stability (w₄)</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{(weights.stability * 100).toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min="0.0"
                  max="0.6"
                  step="0.05"
                  value={weights.stability}
                  disabled={!isAdmin}
                  onChange={(e) => setWeights({ ...weights, stability: parseFloat(e.target.value) })}
                  style={{ width: "100%" }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right: Escalation SLA, Non-twinnable, History */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {/* Escalation SLA */}
          <div className="glass-panel" style={{ padding: "20px" }}>
            <h3 style={{ fontSize: "1rem", marginBottom: "6px" }}>Escalation On-Call SLA</h3>
            <p style={{ fontSize: "0.825rem", color: "var(--text-secondary)", marginBottom: "14px" }}>
              Maximum window before paging secondary on-call engineer when an escalated decision is pending.
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <input
                type="number"
                min="5"
                max="120"
                value={slaMinutes}
                disabled={!isAdmin}
                onChange={(e) => setSlaMinutes(parseInt(e.target.value) || 15)}
                style={{ width: "90px" }}
              />
              <span style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>minutes</span>
            </div>
          </div>

          {/* Non-twinnable Action Types */}
          <div className="glass-panel" style={{ padding: "20px" }}>
            <h3 style={{ fontSize: "1rem", marginBottom: "6px" }}>Non-Twinnable Action Types</h3>
            <p style={{ fontSize: "0.825rem", color: "var(--text-secondary)", marginBottom: "14px" }}>
              Actions with external side effects or high blast radius are never auto-promoted regardless of TFS.
            </p>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "14px" }}>
              {nonTwinnable.map((act) => (
                <span
                  key={act}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "4px 10px",
                    background: "rgba(244, 63, 94, 0.15)",
                    border: "1px solid rgba(244, 63, 94, 0.3)",
                    color: "#fca5a5",
                    borderRadius: "var(--radius-pill)",
                    fontSize: "0.8rem",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {act}
                  {isAdmin && (
                    <button
                      onClick={() => handleRemoveNonTwinnable(act)}
                      style={{ background: "none", border: "none", color: "#fca5a5", cursor: "pointer", display: "flex" }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </span>
              ))}
            </div>

            {isAdmin && (
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  placeholder="e.g. database_drop, payment_refund"
                  value={newActionInput}
                  onChange={(e) => setNewActionInput(e.target.value)}
                  style={{ flex: 1, fontSize: "0.8rem" }}
                  onKeyDown={(e) => e.key === "Enter" && handleAddNonTwinnable()}
                />
                <button className="btn btn-secondary btn-sm" onClick={handleAddNonTwinnable}>
                  <Plus size={14} /> Add
                </button>
              </div>
            )}
          </div>

          {/* Version History Log */}
          <div className="glass-panel" style={{ padding: "20px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
              <History size={16} color="var(--cyan)" />
              <h3 style={{ fontSize: "1rem" }}>Policy Version History</h3>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "180px", overflowY: "auto" }}>
              {(history || []).map((v) => (
                <div
                  key={v.version}
                  style={{
                    background: "rgba(0, 0, 0, 0.2)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-sm)",
                    padding: "8px 10px",
                    fontSize: "0.775rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                    <span>Version v{v.version}</span>
                    <span style={{ color: "var(--text-muted)" }}>{new Date(v.changedAt).toLocaleDateString()}</span>
                  </div>
                  <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>{v.changeDescription}</div>
                  <div style={{ color: "var(--text-muted)", fontSize: "0.7rem", marginTop: "2px" }}>By {v.changedBy}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
