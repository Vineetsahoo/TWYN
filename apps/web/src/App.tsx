import React, { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layout } from "./components/Layout";
import { NavItem } from "./components/Sidebar";
import { IncidentFeed } from "./pages/IncidentFeed";
import { IncidentDetail } from "./pages/IncidentDetail";
import { TwinHealth } from "./pages/TwinHealth";
import { ApprovalQueue } from "./pages/ApprovalQueue";
import { AuditTrail } from "./pages/AuditTrail";
import { PolicySettings } from "./pages/PolicySettings";
import { MetricsDashboard } from "./pages/MetricsDashboard";
import { useWebSocket } from "./hooks/useWebSocket";
import { useAuthStore } from "./store/authStore";
import { api } from "./lib/api";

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
