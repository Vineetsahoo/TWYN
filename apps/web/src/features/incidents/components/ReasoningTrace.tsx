import React, { useState } from "react";
import { ReasoningStep } from "@/lib/types";
import { ChevronDown, ChevronRight, BrainCircuit, Activity, CheckCircle2 } from "lucide-react";

interface Props {
  steps: ReasoningStep[];
  confidence: number;
}

export const ReasoningTrace: React.FC<Props> = ({ steps, confidence }) => {
  const [expanded, setExpanded] = useState(true);

  return (
    <div className="glass-panel" style={{ padding: "18px", overflow: "hidden" }}>
      <div
        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
        onClick={() => setExpanded(!expanded)}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <BrainCircuit size={20} color="var(--purple)" />
          <h3 style={{ fontSize: "1rem", fontWeight: 600 }}>Agent Diagnostic Reasoning Trace</h3>
          <span style={{ fontSize: "0.75rem", padding: "2px 8px", background: "rgba(168, 85, 247, 0.15)", color: "#d8b4fe", borderRadius: "var(--radius-pill)" }}>
            {steps.length} {steps.length === 1 ? "step" : "steps"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px" }}>
            <span>Self-Reported Confidence:</span>
            <span style={{ color: "var(--cyan)", fontWeight: 600, fontFamily: "var(--font-mono)" }}>
              {(confidence * 100).toFixed(0)}%
            </span>
          </div>
          {expanded ? <ChevronDown size={18} color="var(--text-muted)" /> : <ChevronRight size={18} color="var(--text-muted)" />}
        </div>
      </div>

      {expanded && (
        <div style={{ marginTop: "18px", display: "flex", flexDirection: "column", gap: "14px", borderLeft: "2px solid rgba(168, 85, 247, 0.25)", paddingLeft: "16px", marginLeft: "8px" }}>
          {steps.map((step) => (
            <div key={step.step} style={{ position: "relative" }}>
              {/* Step indicator circle */}
              <div
                style={{
                  position: "absolute",
                  left: "-23px",
                  top: "2px",
                  width: "12px",
                  height: "12px",
                  borderRadius: "50%",
                  background: "var(--purple)",
                  border: "2px solid var(--bg-primary)",
                }}
              />

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "4px" }}>
                <span style={{ fontWeight: 600, fontSize: "0.875rem", color: "var(--text-primary)" }}>
                  Step {step.step}: {step.action}
                </span>
                <span style={{ fontSize: "0.725rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                  {new Date(step.timestamp).toLocaleTimeString()}
                </span>
              </div>

              <div style={{ background: "rgba(0, 0, 0, 0.25)", borderRadius: "var(--radius-sm)", padding: "10px 12px", display: "flex", flexDirection: "column", gap: "6px", fontSize: "0.825rem" }}>
                <div style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
                  <Activity size={14} color="var(--cyan)" style={{ marginTop: "2px", flexShrink: 0 }} />
                  <span style={{ color: "var(--text-secondary)" }}>
                    <strong style={{ color: "var(--text-muted)" }}>Observation:</strong> {step.observation}
                  </span>
                </div>
                <div style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
                  <CheckCircle2 size={14} color="var(--emerald)" style={{ marginTop: "2px", flexShrink: 0 }} />
                  <span style={{ color: "#cbd5e1" }}>
                    <strong style={{ color: "var(--text-muted)" }}>Reasoning:</strong> {step.reasoning}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
