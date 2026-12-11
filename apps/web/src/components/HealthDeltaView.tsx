import React from "react";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";

interface Props {
  healthDelta: Record<string, number>;
}

export const HealthDeltaView: React.FC<Props> = ({ healthDelta }) => {
  const keys = Object.keys(healthDelta);

  if (keys.length === 0) {
    return (
      <div style={{ color: "var(--text-muted)", fontSize: "0.85rem", fontStyle: "italic" }}>
        No telemetry delta captured for this dry-run session.
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
      {keys.map((metric) => {
        const val = healthDelta[metric];
        const isReduction = val < 0;
        const isNeutral = val === 0;

        // Better is usually reduction for errors/latency/memory, but let's visually format cleanly
        const color = isReduction ? "#10b981" : isNeutral ? "var(--text-muted)" : "#f43f5e";

        return (
          <div
            key={metric}
            style={{
              background: "rgba(0, 0, 0, 0.2)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-sm)",
              padding: "10px 14px",
            }}
          >
            <div style={{ fontSize: "0.725rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.03em" }}>
              {metric.replace(/_/g, " ")}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "4px" }}>
              {isReduction ? (
                <ArrowDownRight size={18} color={color} />
              ) : isNeutral ? (
                <Minus size={18} color={color} />
              ) : (
                <ArrowUpRight size={18} color={color} />
              )}
              <span style={{ fontSize: "1.1rem", fontWeight: 700, fontFamily: "var(--font-mono)", color }}>
                {val > 0 ? `+${val}` : `${val}`}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
};
