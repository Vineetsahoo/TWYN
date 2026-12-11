import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";

import { SeverityBadge } from "../components/SeverityBadge";
import { StatusBadge } from "../components/StatusBadge";
import { Search, Filter, PlusCircle, RefreshCw, AlertCircle, ArrowRight } from "lucide-react";

interface Props {
  onSelectIncident: (id: string) => void;
}

export const IncidentFeed: React.FC<Props> = ({ onSelectIncident }) => {
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [severityFilter, setSeverityFilter] = useState<string>("");

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["incidents", statusFilter, severityFilter],
    queryFn: () =>
      api.incidents.list({
        status: statusFilter || undefined,
        severity: severityFilter || undefined,
        pageSize: 50,
      }),
  });

  const createMutation = useMutation({
    mutationFn: () => {
      const services = ["payment-service", "cart-worker", "auth-gateway", "checkout-api", "inventory-db"];
      const randomService = services[Math.floor(Math.random() * services.length)];
      return fetch("http://localhost:8000/api/v1/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service: randomService,
          cluster: "prod-eu-1",
          severity: "P2",
          triggerSource: "alert",
          rawTelemetryRefs: ["alert:simulated-telemetry-spike"],
        }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["incidents"] });
    },
  });

  const incidents = data?.items || [];
  const filtered = incidents.filter((inc) => {
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      return (
        inc.service.toLowerCase().includes(term) ||
        inc.id.toLowerCase().includes(term) ||
        (inc.diagnosis?.rootCause && inc.diagnosis.rootCause.toLowerCase().includes(term))
      );
    }
    return true;
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Page Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: "1.6rem", fontWeight: 700 }}>Live Incident Feed</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "4px" }}>
            Real-time stream of detected Kubernetes production anomalies and remediation workflows.
          </p>
        </div>

        <div style={{ display: "flex", gap: "10px" }}>
          <button
            onClick={() => refetch()}
            className="btn btn-secondary"
            title="Refresh feed"
          >
            <RefreshCw size={16} className={isFetching ? "spin" : ""} />
            Refresh
          </button>
          <button
            onClick={() => createMutation.mutate()}
            className="btn btn-primary"
            disabled={createMutation.isPending}
          >
            <PlusCircle size={16} />
            Simulate New Alert
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div
        className="glass-panel"
        style={{
          padding: "14px 18px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "14px",
        }}
      >
        <div style={{ position: "relative", flex: "1 1 240px" }}>
          <Search size={16} color="var(--text-muted)" style={{ position: "absolute", left: "12px", top: "11px" }} />
          <input
            type="search"
            placeholder="Search by service name, incident ID, or root cause..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ width: "100%", paddingLeft: "36px" }}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <Filter size={16} color="var(--text-muted)" />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{ minWidth: "160px" }}
          >
            <option value="">All Statuses</option>
            <option value="diagnosing">Diagnosing</option>
            <option value="proposal_ready">Proposal Ready</option>
            <option value="dry_running">Dry-Running</option>
            <option value="awaiting_approval">Awaiting Approval</option>
            <option value="promoted">Promoted</option>
            <option value="resolved">Resolved</option>
            <option value="rejected">Rejected</option>
            <option value="failed">Failed</option>
          </select>

          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            style={{ minWidth: "130px" }}
          >
            <option value="">All Severities</option>
            <option value="P1">P1 — Critical</option>
            <option value="P2">P2 — Major</option>
            <option value="P3">P3 — Minor</option>
            <option value="P4">P4 — Low</option>
          </select>
        </div>
      </div>

      {/* Incidents Table / List */}
      <div className="glass-panel" style={{ overflow: "hidden" }}>
        {isLoading ? (
          <div style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>
            Loading live incidents stream...
          </div>
        ) : error ? (
          <div style={{ padding: "40px", textAlign: "center", color: "var(--rose)" }}>
            <AlertCircle size={24} style={{ marginBottom: "8px" }} />
            <div>Failed to fetch incidents: {(error as Error).message}</div>
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: "48px", textAlign: "center", color: "var(--text-muted)" }}>
            No incidents match the active search or filters.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="custom-table">
              <thead>
                <tr>
                  <th style={{ width: "90px" }}>Severity</th>
                  <th style={{ width: "110px" }}>Incident</th>
                  <th>Service & Cluster</th>
                  <th>Root Cause Diagnosis</th>
                  <th style={{ width: "150px" }}>Status</th>
                  <th style={{ width: "130px" }}>Trigger</th>
                  <th style={{ width: "110px" }}>Created</th>
                  <th style={{ width: "80px", textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((inc) => (
                  <tr
                    key={inc.id}
                    onClick={() => onSelectIncident(inc.id)}
                    style={{ cursor: "pointer" }}
                  >
                    <td>
                      <SeverityBadge severity={inc.severity} />
                    </td>
                    <td>
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.8rem", color: "var(--cyan)", fontWeight: 600 }}>
                        {inc.id}
                      </span>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>{inc.service}</div>
                      <div style={{ fontSize: "0.725rem", color: "var(--text-muted)" }}>{inc.cluster}</div>
                    </td>
                    <td>
                      <div style={{ maxWidth: "340px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: inc.diagnosis?.rootCause ? "var(--text-secondary)" : "var(--text-muted)", fontStyle: inc.diagnosis?.rootCause ? "normal" : "italic" }}>
                        {inc.diagnosis?.rootCause || "Agent diagnosis in progress..."}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={inc.status} />
                    </td>
                    <td>
                      <span style={{ fontSize: "0.75rem", textTransform: "capitalize", color: "var(--text-secondary)" }}>
                        {inc.triggerSource.replace("_", " ")}
                      </span>
                    </td>
                    <td style={{ fontSize: "0.775rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                      {new Date(inc.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <button
                        className="btn btn-secondary btn-sm"
                        style={{ padding: "4px 8px" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectIncident(inc.id);
                        }}
                      >
                        <ArrowRight size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
