import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Panel, PanelBody, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { IncidentTable } from "@/components/IncidentTable";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { STATUS } from "@/components/status";
import { api } from "@/lib/api";
import { useIncidents } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import type { IncidentStatus, Severity } from "@/lib/types";
import { cn } from "@/lib/utils";

const FILTERS: ("all" | IncidentStatus)[] = ["all", "diagnosing", "dry_running", "awaiting_approval", "promoted", "resolved", "rejected", "failed"];
const SAMPLE_SERVICES = ["checkout-svc", "cart-service", "profile-api", "media-transcoder"];

export function IncidentsPage() {
  const { data, isLoading, error } = useIncidents();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [status, setStatus] = useState<"all" | IncidentStatus>("all");
  const [sev, setSev] = useState<"all" | Severity>("all");
  const [q, setQ] = useState("");

  const items = data?.items ?? [];
  const list = useMemo(
    () =>
      items
        .filter((i) => (status === "all" || i.status === status) && (sev === "all" || i.severity === sev))
        .filter((i) => !q || `${i.id} ${i.service} ${i.diagnosis?.rootCause ?? ""}`.toLowerCase().includes(q.toLowerCase()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [items, status, sev, q],
  );

  const simulate = useMutation({
    mutationFn: () => {
      const n = items.length;
      return api.incidents.create({
        service: SAMPLE_SERVICES[n % SAMPLE_SERVICES.length],
        cluster: "prod-eu-1",
        severity: (["P1", "P2", "P3"] as const)[n % 3],
        triggerSource: "manual",
      });
    },
    onSuccess: (inc) => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast(`New ${inc.severity} incident on ${inc.service}; the agent starts diagnosing it`, "info");
    },
    onError: (e) => toast(e.message, "crit"),
  });

  return (
    <>
      <PageHeader
        title="Incidents"
        description="Everything Twyn has seen on prod-eu-1, newest first."
        actions={
          can.act(user) && (
            <Button onClick={() => simulate.mutate()} disabled={simulate.isPending}>
              <AlertTriangle />
              Simulate alert
            </Button>
          )
        }
      />
      {error && <QueryError error={error} />}
      <Panel>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3" role="toolbar" aria-label="Filters">
          {FILTERS.map((s) => (
            <button
              key={s}
              onClick={() => setStatus(s)}
              aria-pressed={status === s}
              className={cn(
                "h-[30px] rounded-full border border-line px-2.5 text-[13px] text-fg-2 pointer-coarse:h-11",
                status === s && "border-accent bg-accent text-accent-fg",
              )}
            >
              {s === "all" ? "All" : STATUS[s][0]}
              <span className="ml-1 font-mono opacity-70">{s === "all" ? items.length : items.filter((i) => i.status === s).length}</span>
            </button>
          ))}
          <span className="flex-1" />
          <Select value={sev} onChange={(e) => setSev(e.target.value as typeof sev)} aria-label="Severity" className="h-8">
            <option value="all">All severities</option>
            {["P1", "P2", "P3", "P4"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search service or cause" aria-label="Search incidents" className="h-8 max-w-60" />
        </div>
        {isLoading ? (
          <PanelBody>
            <Skeleton className="h-64 w-full" />
          </PanelBody>
        ) : (
          <IncidentTable incidents={list} />
        )}
      </Panel>
    </>
  );
}
