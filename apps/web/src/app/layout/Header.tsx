import React, { useState } from "react";
import { useAuthStore } from "@/lib/stores/authStore";
import { useEventStore } from "@/lib/stores/eventStore";
import { Bell, Server, Shield, ChevronDown, Check, X } from "lucide-react";
import { UserRole } from "@/lib/types";

export const Header: React.FC = () => {
  const { user, login } = useAuthStore();
  const { isConnected, notifications, latestTfs, dismissNotification, clearNotifications } = useEventStore();
  const [showNotifications, setShowNotifications] = useState(false);
  const [showRoleMenu, setShowRoleMenu] = useState(false);

  const handleRoleChange = async (role: UserRole) => {
    setShowRoleMenu(false);
    await login(role);
  };

  return (
    <header
      style={{
        height: "64px",
        borderBottom: "1px solid var(--border-subtle)",
        background: "rgba(8, 12, 20, 0.8)",
        backdropFilter: "blur(12px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 24px",
        position: "sticky",
        top: 0,
        zIndex: 50,
      }}
    >
      {/* Left: Cluster selection & Live pulse */}
      <div style={{ display: "flex", alignItems: "center", gap: "18px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.825rem", color: "var(--text-secondary)" }}>
          <Server size={16} color="var(--cyan)" />
          <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>prod-eu-1</span>
          <span style={{ fontSize: "0.7rem", padding: "1px 6px", background: "rgba(0, 212, 255, 0.1)", color: "var(--cyan)", borderRadius: "var(--radius-pill)" }}>
            Primary Pair
          </span>
        </div>

        <div style={{ width: "1px", height: "20px", background: "var(--border-subtle)" }} />

        {/* Live indicator */}
        <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.75rem" }}>
          <span
            style={{
              width: "8px",
              height: "8px",
              borderRadius: "50%",
              backgroundColor: isConnected ? "var(--emerald)" : "var(--rose)",
              boxShadow: isConnected ? "0 0 8px var(--emerald)" : "none",
            }}
          />
          <span style={{ color: isConnected ? "var(--emerald)" : "var(--rose)", fontWeight: 600, letterSpacing: "0.04em" }}>
            {isConnected ? "LIVE STREAM" : "OFFLINE"}
          </span>
        </div>

        {latestTfs !== null && (
          <div
            style={{
              padding: "3px 10px",
              background: "rgba(16, 185, 129, 0.12)",
              border: "1px solid rgba(16, 185, 129, 0.3)",
              borderRadius: "var(--radius-pill)",
              fontSize: "0.75rem",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <span style={{ color: "var(--text-muted)" }}>Live TFS:</span>
            <span style={{ color: "var(--emerald)", fontWeight: 700, fontFamily: "var(--font-mono)" }}>
              {(latestTfs * 100).toFixed(0)}%
            </span>
          </div>
        )}
      </div>

      {/* Right: Notifications & Fast Role Switcher */}
      <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
        {/* Notification Bell */}
        <div style={{ position: "relative" }}>
          <button
            onClick={() => setShowNotifications(!showNotifications)}
            style={{
              background: "var(--bg-tertiary)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-md)",
              color: "var(--text-secondary)",
              width: "36px",
              height: "36px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
            title="Real-time notifications"
          >
            <Bell size={18} />
            {notifications.length > 0 && (
              <span
                style={{
                  position: "absolute",
                  top: "-4px",
                  right: "-4px",
                  background: "var(--rose)",
                  color: "#fff",
                  fontSize: "0.65rem",
                  fontWeight: 700,
                  borderRadius: "50%",
                  width: "18px",
                  height: "18px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {notifications.length}
              </span>
            )}
          </button>

          {/* Notifications Dropdown */}
          {showNotifications && (
            <div
              className="glass-panel"
              style={{
                position: "absolute",
                top: "46px",
                right: 0,
                width: "340px",
                padding: "14px",
                zIndex: 100,
                boxShadow: "var(--shadow-lg)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                <span style={{ fontWeight: 600, fontSize: "0.85rem" }}>Live Stream Alerts</span>
                {notifications.length > 0 && (
                  <button
                    onClick={clearNotifications}
                    style={{ background: "none", border: "none", color: "var(--text-muted)", fontSize: "0.75rem", cursor: "pointer" }}
                  >
                    Clear all
                  </button>
                )}
              </div>

              {notifications.length === 0 ? (
                <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", textAlign: "center", padding: "18px 0" }}>
                  No new alerts. Listening for telemetry events...
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "280px", overflowY: "auto" }}>
                  {notifications.map((n) => (
                    <div
                      key={n.id}
                      style={{
                        background: "rgba(0, 0, 0, 0.3)",
                        border: "1px solid var(--border-subtle)",
                        borderRadius: "var(--radius-sm)",
                        padding: "8px 10px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: "8px",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: "0.8rem", color: "var(--text-primary)" }}>{n.message}</div>
                        <div style={{ fontSize: "0.675rem", color: "var(--text-muted)", marginTop: "2px" }}>{n.timestamp}</div>
                      </div>
                      <button
                        onClick={() => dismissNotification(n.id)}
                        style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer" }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Role Switcher */}
        <div style={{ position: "relative" }}>
          <button
            onClick={() => setShowRoleMenu(!showRoleMenu)}
            style={{
              background: "var(--bg-tertiary)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-md)",
              padding: "6px 12px",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              cursor: "pointer",
              color: "var(--text-primary)",
            }}
          >
            <Shield size={16} color="var(--cyan)" />
            <div style={{ textAlign: "left" }}>
              <div style={{ fontSize: "0.8rem", fontWeight: 600 }}>{user?.displayName || "Loading..."}</div>
              <div style={{ fontSize: "0.675rem", color: "var(--text-muted)", textTransform: "uppercase" }}>
                Role: <span style={{ color: "var(--cyan)", fontWeight: 600 }}>{user?.role || "..."}</span>
              </div>
            </div>
            <ChevronDown size={14} color="var(--text-muted)" />
          </button>

          {showRoleMenu && (
            <div
              className="glass-panel"
              style={{
                position: "absolute",
                top: "48px",
                right: 0,
                width: "220px",
                padding: "8px",
                zIndex: 100,
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <div style={{ padding: "6px 10px", fontSize: "0.725rem", color: "var(--text-muted)", textTransform: "uppercase" }}>
                Switch Testing Role
              </div>
              {(["admin", "approver", "viewer"] as UserRole[]).map((r) => {
                const isActive = user?.role === r;
                return (
                  <button
                    key={r}
                    onClick={() => handleRoleChange(r)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "8px 12px",
                      borderRadius: "var(--radius-sm)",
                      background: isActive ? "rgba(0, 212, 255, 0.12)" : "transparent",
                      border: "none",
                      color: isActive ? "var(--cyan)" : "var(--text-primary)",
                      fontWeight: isActive ? 600 : 400,
                      fontSize: "0.825rem",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <span style={{ textTransform: "capitalize" }}>{r}</span>
                    {isActive && <Check size={14} color="var(--cyan)" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
