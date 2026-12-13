import React from "react";
import { IncidentStatus } from "@/lib/types";

interface Props {
  status: IncidentStatus;
}

const statusLabels: Record<IncidentStatus, string> = {
  diagnosing: "Diagnosing",
  proposal_ready: "Proposal Ready",
  dry_running: "Dry-Running",
  awaiting_approval: "Awaiting Approval",
  promoted: "Promoted",
  rejected: "Rejected",
  resolved: "Resolved",
  failed: "Failed",
};

export const StatusBadge: React.FC<Props> = ({ status }) => {
  const cls = `badge badge-status badge-${status}`;
  return <span className={cls}>{statusLabels[status] || status}</span>;
};
