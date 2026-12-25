import { BarChart3, Boxes, CheckSquare, Gauge, LayoutDashboard, ScanEye, ScrollText, ShieldCheck, Siren, Users, type LucideIcon } from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** One line shown in the command palette. */
  hint: string;
  adminOnly?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Operate",
    items: [
      { to: "/", label: "Overview", icon: LayoutDashboard, hint: "What needs attention now" },
      { to: "/incidents", label: "Incidents", icon: Siren, hint: "Every incident and its fix" },
      { to: "/approvals", label: "Approvals", icon: CheckSquare, hint: "Fixes waiting for a human decision" },
    ],
  },
  {
    label: "Digital twin",
    items: [
      { to: "/twin", label: "Twin view", icon: ScanEye, hint: "Production and its twin side by side" },
      { to: "/twin/fidelity", label: "Twin fidelity", icon: Gauge, hint: "How far the twin's verdict can be trusted" },
    ],
  },
  {
    label: "Govern",
    items: [
      { to: "/audit", label: "Audit trail", icon: ScrollText, hint: "Who did what, and when" },
      { to: "/policy", label: "Policy", icon: ShieldCheck, hint: "Thresholds, weights and escalation rules" },
      { to: "/metrics", label: "Metrics", icon: BarChart3, hint: "Recovery time and promotion quality" },
    ],
  },
  {
    label: "Administration",
    items: [
      { to: "/cluster", label: "Cluster explorer", icon: Boxes, hint: "Nodes, pods and a read-only console", adminOnly: true },
      { to: "/users", label: "Users", icon: Users, hint: "Accounts, roles and cluster access", adminOnly: true },
    ],
  },
];

export const NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** The nav item a path belongs to (longest match), for the page title in the header. */
export const navFor = (pathname: string) =>
  [...NAV].sort((a, b) => b.to.length - a.to.length).find((n) => (n.to === "/" ? pathname === "/" : pathname === n.to || pathname.startsWith(n.to + "/")));
