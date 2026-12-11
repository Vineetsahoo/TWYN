import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from "recharts";
import {
  Activity,
  RefreshCw,
  Zap,
  Clock,
  Layers,
} from "lucide-react";

export const TwinHealth: React.FC = () => {
  const queryClient = useQueryClient();
  const [isResyncing, setIsResyncing] = useState(false);

  // 1. Current status
  const { data: status } = useQuery({
    queryKey: ["twinStatus"],
    queryFn: () => api.twin.getStatus(),
  });

  // 2. TFS history time-series
  const { data: history } = useQuery({
    queryKey: ["twinHistory"],
    queryFn: () => api.twin.getFidelityHistory(48),
  });

  // 3. Drift report
  const { data: driftReport } = useQuery({
    queryKey: ["twinDrift"],
    queryFn: () => api.twin.getDriftReport(),
  });

  // Resync mutation
  const resyncMutation = useMutation({
    mutationFn: () => api.twin.resync(),
    onMutate: () => setIsResyncing(true),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["twinStatus"] });
      queryClient.invalidateQueries({ queryKey: ["twinHistory"] });
      queryClient.invalidateQueries({ queryKey: ["twinDrift"] });
      setIsResyncing(false);
    },
    onError: () => setIsResyncing(false),
  });

  const chartData = (history || []).map((h) => ({
    time: new Date(h.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    tfs: Math.round(h.tfs * 100),
    traffic: Math.round(h.trafficSimilarity * 100),
    config: Math.round(h.configParity * 100),
  }));

  const threshold = status?.threshold || 0.80;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: "1.6rem", fontWeight: 700 }}>Digital Twin Health & Fidelity</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "4px" }}>
            Real-time synchronization metrics between production cluster (<strong>prod-eu-1</strong>) and isolated digital twin.
          </p>
        </div>

        <button
          className="btn btn-primary"
          onClick={() => resyncMutation.mutate()}
          disabled={isResyncing}
        >
          <RefreshCw size={16} className={isResyncing ? "spin" : ""} />
          {isResyncing ? "Resyncing..." : "Force Resync from Prod"}
        </button>
      </div>

      {/* 4 Metric Summary Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px" }}>
        <div className="glass-panel" style={{ padding: "18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--text-muted)", fontSize: "0.8rem" }}>
            <Activity size={16} color="var(--cyan)" />
            <span>Overall Fidelity (TFS)</span>
          </div>
          <div style={{ fontSize: "2rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: "var(--cyan)", marginTop: "6px" }}>
            {status ? `${(status.tfs * 100).toFixed(0)}%` : "--"}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginTop: "4px" }}>
            Threshold: {(threshold * 100).toFixed(0)}% (Auto-promote enabled)
          </div>
        </div>

        <div className="glass-panel" style={{ padding: "18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--text-muted)", fontSize: "0.8rem" }}>
            <Zap size={16} color="var(--emerald)" />
            <span>Traffic Similarity</span>
          </div>
          <div style={{ fontSize: "2rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: "var(--emerald)", marginTop: "6px" }}>
            {status ? `${(status.components.trafficSimilarity * 100).toFixed(0)}%` : "--"}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginTop: "4px" }}>
            Synthetic load mirror correlation
          </div>
        </div>

        <div className="glass-panel" style={{ padding: "18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--text-muted)", fontSize: "0.8rem" }}>
            <Layers size={16} color="var(--purple)" />
            <span>Config Parity</span>
          </div>
          <div style={{ fontSize: "2rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: "#d8b4fe", marginTop: "6px" }}>
            {status ? `${(status.components.configParity * 100).toFixed(0)}%` : "--"}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginTop: "4px" }}>
            K8s manifests, env & ConfigMaps
          </div>
        </div>

        <div className="glass-panel" style={{ padding: "18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--text-muted)", fontSize: "0.8rem" }}>
            <Clock size={16} color="var(--amber)" />
            <span>Data Freshness Lag</span>
          </div>
          <div style={{ fontSize: "2rem", fontWeight: 700, fontFamily: "var(--font-mono)", color: "var(--amber)", marginTop: "6px" }}>
            {status ? `${Math.round(status.components.dataFreshnessSeconds)}s` : "--"}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginTop: "4px" }}>
            Sanitized replica sync latency
          </div>
        </div>
      </div>

      {/* TFS Over Time Chart */}
      <div className="glass-panel" style={{ padding: "22px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <div>
            <h3 style={{ fontSize: "1.05rem" }}>Twin Fidelity Score History (Last 24h)</h3>
            <p style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
              Continuous drift evaluation against threshold τ = {(threshold * 100).toFixed(0)}%
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "16px", fontSize: "0.75rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <span style={{ width: "10px", height: "10px", background: "var(--cyan)", borderRadius: "2px" }} />
              <span>Composite TFS</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <span style={{ width: "10px", height: "2px", background: "var(--rose)", borderTop: "2px dashed var(--rose)" }} />
              <span>Threshold (τ)</span>
            </div>
          </div>
        </div>

        <div style={{ width: "100%", height: "280px" }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="tfsGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#00d4ff" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#00d4ff" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="time" stroke="var(--text-muted)" fontSize={11} tickLine={false} />
              <YAxis domain={[50, 100]} stroke="var(--text-muted)" fontSize={11} tickLine={false} tickFormatter={(v) => `${v}%`} />
              <Tooltip
                contentStyle={{
                  backgroundColor: "rgba(15, 23, 42, 0.9)",
                  borderColor: "var(--border-subtle)",
                  borderRadius: "var(--radius-md)",
                  fontSize: "0.8rem",
                  color: "#fff",
                }}
              />
              <ReferenceLine y={threshold * 100} stroke="var(--rose)" strokeDasharray="3 3" />
              <Area type="monotone" dataKey="tfs" stroke="#00d4ff" strokeWidth={2} fillOpacity={1} fill="url(#tfsGradient)" name="TFS" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Drift Report Breakdown */}
      <div className="glass-panel" style={{ padding: "20px" }}>
        <h3 style={{ fontSize: "1.05rem", marginBottom: "12px" }}>Active Drift Source Breakdown</h3>
        <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginBottom: "16px" }}>
          {driftReport?.summary || "Analyzing telemetry drift across cluster components..."}
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {driftReport?.driftSources?.map((src) => (
            <div
              key={src.component}
              style={{
                background: "rgba(0, 0, 0, 0.25)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-sm)",
                padding: "12px 16px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.875rem", color: "var(--text-primary)" }}>
                  {src.component}
                </div>
                <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "2px" }}>
                  {src.description}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                <span
                  style={{
                    fontSize: "0.725rem",
                    padding: "2px 8px",
                    borderRadius: "var(--radius-pill)",
                    background: src.severity === "low" ? "rgba(16, 185, 129, 0.15)" : "rgba(245, 158, 11, 0.15)",
                    color: src.severity === "low" ? "var(--emerald)" : "var(--amber)",
                    textTransform: "uppercase",
                    fontWeight: 600,
                  }}
                >
                  {src.severity} drift
                </span>
                <span style={{ fontSize: "0.85rem", fontFamily: "var(--font-mono)", color: "var(--text-secondary)" }}>
                  {src.currentValue} / {src.expectedValue}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
