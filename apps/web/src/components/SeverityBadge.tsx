import React from "react";
import { Severity } from "@/lib/types";

interface Props {
  severity: Severity;
}

export const SeverityBadge: React.FC<Props> = ({ severity }) => {
  const cls = `badge badge-${severity.toLowerCase()}`;
  return <span className={cls}>{severity}</span>;
};
