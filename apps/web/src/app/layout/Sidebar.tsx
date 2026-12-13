import React from "react";
import {
  AlertOctagon,
  Activity,
  CheckSquare,
  ScrollText,
  Sliders,
  BarChart3,
  Layers,
} from "lucide-react";

export type NavItem =
  | "incidents"
  | "twin"
  | "approvals"
  | "audit"
  | "policy"
  | "metrics";

interface Props {
  currentTab: NavItem;
  onTabChange: (tab: NavItem) => void;
  pendingApprovalsCount?: number;
}

export const Sidebar: React.FC<Props> = ({
  currentTab,
  onTabChange,
  pendingApprovalsCount = 0,
}) => {
  const items = [
    { id: "incidents" as NavItem, label: "Live Incident Feed", icon: AlertOctagon },
    { id: "twin" as NavItem, label: "Twin Health Monitor", icon: Activity },
    {
      id: "approvals" as NavItem,
      label: "Approval Queue",
      icon: CheckSquare,
      badge: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
    },
    { id: "audit" as NavItem, label: "Audit Trail", icon: ScrollText },
    { id: "policy" as NavItem, label: "Policy Settings", icon: Sliders },
    { id: "metrics" as NavItem, label: "Metrics & Evaluation", icon: BarChart3 },
  ];

  return (
    <aside
      style={{
        width: "260px",
        background: "var(--bg-secondary)",
        borderRight: "1px solid var(--border-subtle)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        flexShrink: 0,
      }}
    >
      <div>
        {/* Brand logo & tagline */}
        <div style={{ padding: "24px 20px", display: "flex", alignItems: "center", gap: "12px", borderBottom: "1px solid var(--border-subtle)" }}>
          <div
            style={{
              width: "36px",
              height: "36px",
              borderRadius: "10px",
              background: "linear-gradient(135deg, #00d4ff 0%, #0284c7 100%)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "0 0 15px rgba(0, 212, 255, 0.4)",
            }}
          >
            <Layers size={20} color="#080c14" />
          </div>
          <div>
            <div style={{ fontSize: "1.2rem", fontWeight: 700, letterSpacing: "-0.03em", color: "#fff" }}>
              TWYN
            </div>
            <div style={{ fontSize: "0.68rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
              Verification Gate
            </div>
          </div>
        </div>

        {/* Navigation list */}
        <nav style={{ padding: "16px 12px", display: "flex", flexDirection: "column", gap: "4px" }}>
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = currentTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onTabChange(item.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 14px",
                  borderRadius: "var(--radius-md)",
                  background: isActive ? "rgba(0, 212, 255, 0.12)" : "transparent",
                  border: isActive ? "1px solid rgba(0, 212, 255, 0.3)" : "1px solid transparent",
                  color: isActive ? "#fff" : "var(--text-secondary)",
                  fontWeight: isActive ? 600 : 500,
                  fontSize: "0.875rem",
                  cursor: "pointer",
                  transition: "var(--transition)",
                  textAlign: "left",
                  width: "100%",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <Icon size={18} color={isActive ? "var(--cyan)" : "var(--text-muted)"} />
                  <span>{item.label}</span>
                </div>

                {item.badge !== undefined && (
                  <span
                    style={{
                      background: "var(--rose)",
                      color: "#fff",
                      fontSize: "0.7rem",
                      fontWeight: 700,
                      padding: "1px 7px",
                      borderRadius: "var(--radius-pill)",
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Footer info */}
      <div style={{ padding: "16px 20px", borderTop: "1px solid var(--border-subtle)", fontSize: "0.725rem", color: "var(--text-muted)" }}>
        <div>Twyn Control Plane v1.0</div>
        <div style={{ marginTop: "2px", color: "var(--emerald)", display: "flex", alignItems: "center", gap: "6px" }}>
          <span className="live-dot" /> Autonomous Gate Active
        </div>
      </div>
    </aside>
  );
};
