import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import {
  Download,
  Filter,
  ChevronDown,
  ChevronRight,
  Shield,
} from "lucide-react";

export const AuditTrail: React.FC = () => {
  const [entityFilter, setEntityFilter] = useState<string>("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["auditLog", entityFilter],
    queryFn: () => api.audit.list({ entityType: entityFilter || undefined, pageSize: 100 }),
  });

  const entries = data?.items || [];

  const handleExport = (format: "json" | "csv") => {
    const url = api.audit.getExportUrl(format, entityFilter || undefined);
    window.open(url, "_blank");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: "1.6rem", fontWeight: 700 }}>Immutable Audit Trail</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "4px" }}>
            Cryptographically verifiable record of every diagnosis, proposal, dry-run, gate verdict, and cluster mutation.
          </p>
        </div>

        <div style={{ display: "flex", gap: "10px" }}>
          <button className="btn btn-secondary btn-sm" onClick={() => handleExport("json")}>
            <Download size={14} /> Export JSON
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => handleExport("csv")}>
            <Download size={14} /> Export CSV
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="glass-panel" style={{ padding: "12px 18px", display: "flex", alignItems: "center", gap: "14px" }}>
        <Filter size={16} color="var(--text-muted)" />
        <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>Filter by Entity Type:</span>
        <select
          value={entityFilter}
          onChange={(e) => setEntityFilter(e.target.value)}
          style={{ minWidth: "180px" }}
        >
          <option value="">All Entity Types</option>
          <option value="incident">Incidents</option>
          <option value="proposal">Proposals</option>
          <option value="dry_run">Dry-Runs</option>
          <option value="decision">Decisions</option>
          <option value="promotion">Promotions</option>
          <option value="policy_change">Policy Changes</option>
        </select>
      </div>

      {/* Audit Log Table */}
      <div className="glass-panel" style={{ overflow: "hidden" }}>
        {isLoading ? (
          <div style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>
            Loading audit records...
          </div>
        ) : entries.length === 0 ? (
          <div style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>
            No audit records found.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="custom-table">
              <thead>
                <tr>
                  <th style={{ width: "30px" }}></th>
                  <th style={{ width: "110px" }}>ID</th>
                  <th style={{ width: "130px" }}>Entity</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th style={{ width: "170px" }}>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const isExpanded = expandedId === entry.id;
                  const actorStr = typeof entry.actor === "string" ? entry.actor : entry.actor.userId;

                  return (
                    <React.Fragment key={entry.id}>
                      <tr
                        onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                        style={{ cursor: "pointer" }}
                      >
                        <td>
                          {entry.before || entry.after ? (
                            isExpanded ? (
                              <ChevronDown size={14} color="var(--cyan)" />
                            ) : (
                              <ChevronRight size={14} color="var(--text-muted)" />
                            )
                          ) : null}
                        </td>
                        <td>
                          <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.8rem", color: "var(--cyan)" }}>
                            {entry.id}
                          </span>
                        </td>
                        <td>
                          <span
                            style={{
                              fontSize: "0.725rem",
                              padding: "2px 8px",
                              borderRadius: "var(--radius-pill)",
                              background: "rgba(255, 255, 255, 0.08)",
                              color: "var(--text-secondary)",
                              textTransform: "uppercase",
                              fontWeight: 600,
                            }}
                          >
                            {entry.entityType}
                          </span>
                        </td>
                        <td style={{ fontWeight: 600 }}>
                          <code>{entry.action}</code>
                        </td>
                        <td>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.825rem", color: actorStr === "system" ? "var(--purple)" : "var(--emerald)" }}>
                            <Shield size={13} /> {actorStr}
                          </span>
                        </td>
                        <td style={{ fontSize: "0.775rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                          {new Date(entry.timestamp).toLocaleString()}
                        </td>
                      </tr>

                      {/* Expandable diff / payload view */}
                      {isExpanded && (entry.before || entry.after) && (
                        <tr>
                          <td colSpan={6} style={{ background: "rgba(0, 0, 0, 0.3)", padding: "16px 24px" }}>
                            <div style={{ display: "grid", gridTemplateColumns: entry.before && entry.after ? "1fr 1fr" : "1fr", gap: "14px" }}>
                              {entry.before && (
                                <div>
                                  <div style={{ fontSize: "0.75rem", color: "var(--rose)", fontWeight: 600, marginBottom: "6px" }}>
                                    STATE BEFORE MUTATION:
                                  </div>
                                  <pre
                                    style={{
                                      background: "rgba(0, 0, 0, 0.4)",
                                      border: "1px solid rgba(244, 63, 94, 0.2)",
                                      borderRadius: "var(--radius-sm)",
                                      padding: "10px",
                                      fontSize: "0.75rem",
                                      color: "#fca5a5",
                                    }}
                                  >
                                    {JSON.stringify(entry.before, null, 2)}
                                  </pre>
                                </div>
                              )}

                              {entry.after && (
                                <div>
                                  <div style={{ fontSize: "0.75rem", color: "var(--emerald)", fontWeight: 600, marginBottom: "6px" }}>
                                    STATE AFTER MUTATION:
                                  </div>
                                  <pre
                                    style={{
                                      background: "rgba(0, 0, 0, 0.4)",
                                      border: "1px solid rgba(16, 185, 129, 0.2)",
                                      borderRadius: "var(--radius-sm)",
                                      padding: "10px",
                                      fontSize: "0.75rem",
                                      color: "#6ee7b7",
                                    }}
                                  >
                                    {JSON.stringify(entry.after, null, 2)}
                                  </pre>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
