import React, { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layout } from "@/app/layout/Layout";
import { NavItem } from "@/app/layout/Sidebar";
import { IncidentFeed } from "@/features/incidents/IncidentFeed";
import { IncidentDetail } from "@/features/incidents/IncidentDetail";
import { TwinHealth } from "@/features/twin/TwinHealth";
import { ApprovalQueue } from "@/features/approvals/ApprovalQueue";
import { AuditTrail } from "@/features/audit/AuditTrail";
import { PolicySettings } from "@/features/policy/PolicySettings";
import { MetricsDashboard } from "@/features/metrics/MetricsDashboard";
import { useWebSocket } from "@/lib/hooks/useWebSocket";
import { useAuthStore } from "@/lib/stores/authStore";
import { api } from "@/lib/api";

export const App: React.FC = () => {
  const [currentTab, setCurrentTab] = useState<NavItem>("incidents");
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);

  // Initialize auth
  const { initialize } = useAuthStore();
  useEffect(() => {
    initialize();
  }, [initialize]);

  // Connect live WebSocket event stream
  useWebSocket();

  // Query pending approvals for badge count
  const { data: pendingDecisions } = useQuery({
    queryKey: ["decisions", "escalated"],
    queryFn: () => api.decisions.list({ verdict: "escalated" }),
    refetchInterval: 10000,
  });

  const pendingApprovalsCount = pendingDecisions?.items?.length || 0;

  const handleSelectIncident = (id: string) => {
    setSelectedIncidentId(id);
    setCurrentTab("incidents");
  };

  const handleTabChange = (tab: NavItem) => {
    setCurrentTab(tab);
    if (tab !== "incidents") {
      setSelectedIncidentId(null);
    }
  };

  return (
    <Layout
      currentTab={currentTab}
      onTabChange={handleTabChange}
      pendingApprovalsCount={pendingApprovalsCount}
    >
      {currentTab === "incidents" && (
        selectedIncidentId ? (
          <IncidentDetail
            incidentId={selectedIncidentId}
            onBack={() => setSelectedIncidentId(null)}
          />
        ) : (
          <IncidentFeed onSelectIncident={handleSelectIncident} />
        )
      )}

      {currentTab === "twin" && <TwinHealth />}
      {currentTab === "approvals" && (
        <ApprovalQueue onSelectIncident={handleSelectIncident} />
      )}
      {currentTab === "audit" && <AuditTrail />}
      {currentTab === "policy" && <PolicySettings />}
      {currentTab === "metrics" && <MetricsDashboard />}
    </Layout>
  );
};
