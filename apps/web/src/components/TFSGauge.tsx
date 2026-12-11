import React from "react";
import { ShieldCheck, AlertTriangle } from "lucide-react";

interface Props {
  tfs: number;
  threshold?: number;
  components?: {
    trafficSimilarity?: number;
    configParity?: number;
    dataFreshnessSeconds?: number;
    twinStability?: number;
  };
  size?: "sm" | "md" | "lg";
}

export const TFSGauge: React.FC<Props> = ({
  tfs,
  threshold = 0.80,
  components,
  size = "md",
}) => {
  const isPassing = tfs >= threshold;
  const percentage = Math.round(tfs * 100);

  // Color determination
  const strokeColor = isPassing
    ? "#10b981" // emerald
    : tfs >= 0.70
    ? "#f59e0b" // amber
    : "#ef4444"; // red

  const radius = size === "sm" ? 36 : size === "lg" ? 64 : 50;
  const stroke = size === "sm" ? 6 : size === "lg" ? 10 : 8;
  const normalizedRadius = radius - stroke * 2;
  const circumference = normalizedRadius * 2 * Math.PI;
  const strokeDashoffset = circumference - (tfs * circumference);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "12px" }}>
      <div style={{ position: "relative", width: radius * 2, height: radius * 2, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <svg height={radius * 2} width={radius * 2} style={{ transform: "rotate(-90deg)" }}>
          {/* Background circle */}
          <circle
            stroke="rgba(255, 255, 255, 0.08)"
            fill="transparent"
            strokeWidth={stroke}
            r={normalizedRadius}
            cx={radius}
            cy={radius}
          />
          {/* Progress circle */}
          <circle
            stroke={strokeColor}
            fill="transparent"
            strokeWidth={stroke}
            strokeDasharray={`${circumference} ${circumference}`}
            style={{ strokeDashoffset, transition: "stroke-dashoffset 0.8s cubic-bezier(0.16, 1, 0.3, 1)" }}
            strokeLinecap="round"
            r={normalizedRadius}
            cx={radius}
            cy={radius}
          />
        </svg>

        <div style={{ position: "absolute", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
          <span style={{ fontSize: size === "sm" ? "1rem" : size === "lg" ? "1.75rem" : "1.35rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: strokeColor }}>
            {percentage}%
          </span>
          <span style={{ fontSize: "0.65rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            TFS
          </span>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.75rem" }}>
        {isPassing ? (
          <span style={{ color: "#10b981", display: "flex", alignItems: "center", gap: "4px", fontWeight: 500 }}>
            <ShieldCheck size={14} /> Trustworthy (≥ {(threshold * 100).toFixed(0)}%)
          </span>
        ) : (
          <span style={{ color: "#f59e0b", display: "flex", alignItems: "center", gap: "4px", fontWeight: 500 }}>
            <AlertTriangle size={14} /> Below Threshold ({(threshold * 100).toFixed(0)}%)
          </span>
        )}
      </div>

      {components && (
        <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "6px", marginTop: "8px" }}>
          {components.trafficSimilarity !== undefined && (
            <ComponentBar label="Traffic Similarity" value={components.trafficSimilarity} display={`${(components.trafficSimilarity * 100).toFixed(0)}%`} />
          )}
          {components.configParity !== undefined && (
            <ComponentBar label="Config Parity" value={components.configParity} display={`${(components.configParity * 100).toFixed(0)}%`} />
          )}
          {components.dataFreshnessSeconds !== undefined && (
            <ComponentBar
              label="Data Freshness"
              value={Math.max(0, 1 - components.dataFreshnessSeconds / 3600)}
              display={`${Math.round(components.dataFreshnessSeconds)}s lag`}
            />
          )}
          {components.twinStability !== undefined && (
            <ComponentBar label="Twin Stability" value={components.twinStability} display={`${(components.twinStability * 100).toFixed(0)}%`} />
          )}
        </div>
      )}
    </div>
  );
};

const ComponentBar: React.FC<{ label: string; value: number; display: string }> = ({ label, value, display }) => {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div style={{ fontSize: "0.75rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "2px", color: "var(--text-secondary)" }}>
        <span>{label}</span>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-primary)" }}>{display}</span>
      </div>
      <div style={{ width: "100%", height: "4px", background: "rgba(255, 255, 255, 0.08)", borderRadius: "2px", overflow: "hidden" }}>
        <div
          style={{
            width: `${clamped * 100}%`,
            height: "100%",
            background: clamped >= 0.8 ? "var(--emerald)" : clamped >= 0.6 ? "var(--amber)" : "var(--rose)",
            borderRadius: "2px",
            transition: "width 0.5s ease",
          }}
        />
      </div>
    </div>
  );
};
