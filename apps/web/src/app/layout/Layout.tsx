import React from "react";
import { Sidebar, NavItem } from "@/app/layout/Sidebar";
import { Header } from "@/app/layout/Header";

interface Props {
  currentTab: NavItem;
  onTabChange: (tab: NavItem) => void;
  pendingApprovalsCount?: number;
  children: React.ReactNode;
}

export const Layout: React.FC<Props> = ({
  currentTab,
  onTabChange,
  pendingApprovalsCount = 0,
  children,
}) => {
  return (
    <div style={{ display: "flex", width: "100%", minHeight: "100vh", background: "var(--bg-primary)" }}>
      {/* Sidebar Navigation */}
      <Sidebar
        currentTab={currentTab}
        onTabChange={onTabChange}
        pendingApprovalsCount={pendingApprovalsCount}
      />

      {/* Main Content Area */}
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, overflowY: "auto" }}>
        <Header />
        <main style={{ padding: "28px 36px", maxWidth: "1440px", width: "100%", margin: "0 auto", flex: 1 }}>
          {children}
        </main>
      </div>
    </div>
  );
};
