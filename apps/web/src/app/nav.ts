import { AlertTriangle, BarChart3, Box, CheckSquare, Columns2, Home, List, SlidersHorizontal, type LucideIcon } from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  adminOnly?: boolean;
}

export const NAV: NavItem[] = [
  { to: "/", label: "Overview", icon: Home },
  { to: "/incidents", label: "Incidents", icon: AlertTriangle },
  { to: "/twin", label: "Twin health", icon: Columns2 },
  { to: "/cluster", label: "Cluster", icon: Box, adminOnly: true },
  { to: "/approvals", label: "Approvals", icon: CheckSquare },
  { to: "/audit", label: "Audit trail", icon: List },
  { to: "/policy", label: "Policy", icon: SlidersHorizontal },
  { to: "/metrics", label: "Metrics", icon: BarChart3 },
];
