import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { SeverityTag } from "@/components/ui/chip";
import { Empty, Kpi, Panel, PanelBody, PanelHeader, Skeleton } from "@/components/ui/panel";
import { EventStream } from "@/components/EventStream";
import { IncidentTable } from "@/components/IncidentTable";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { Pipeline } from "@/components/Pipeline";
import { Sla } from "@/components/Sla";
import { OPEN_STATUSES, StatusChip } from "@/components/status";
import { TfsPanel } from "@/components/TfsPanel";
import { useEscalations } from "@/lib/escalations";
import { deriveStages } from "@/lib/pipeline";
import { useDecisions, useIncidentBundle, useIncidents, usePromotions, useTfsHistory, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import type { Incident } from "@/lib/types";
import { ago, f3 } from "@/lib/utils";

const LIVE_PRIORITY = ["dry_running", "diagnosing", "proposal_ready", "awaiting_approval"];

function pickLive(incidents: Incident[]) {
  for (const s of LIVE_PRIORITY) {
    const hit = incidents.filter((i) => i.status === s).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (hit) return hit;
  }
  return [...incidents].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

function LivePipeline({ incident }: { incident: Incident }) {
  const { user } = useAuth();
  const { data: bundle } = useIncidentBundle(incident.id);
  const { data: twin } = useTwinStatus();
  return (
    <Panel className="mt-3.5">
      <PanelHeader
        title={
          <>
            Fix in progress <span className="ml-2 font-normal text-fg-2">{incident.service}</span>
            <span className="ml-2 font-mono text-[12.5px] font-normal text-fg-3">{incident.id}</span>
          </>
        }
      >
        <StatusChip status={incident.status} />
        {can.admin(user) && (
          <Button size="sm" asChild>
            <Link to={`/cluster?deploy=${incident.service}`}>Inspect pods</Link>
          </Button>
        )}
        <Button size="sm" asChild>
          <Link to={`/incidents/${incident.id}`}>Open incident</Link>
        </Button>
      </PanelHeader>
      <PanelBody>{bundle ? <Pipeline stages={deriveStages(bundle, twin?.threshold ?? 0.8)} /> : <Skeleton className="h-20 w-full" />}</PanelBody>
    </Panel>
  );
}

export function OverviewPage() {
  const incidents = useIncidents();
  const { data: twin } = useTwinStatus();
  const { data: history } = useTfsHistory();
  const { data: auto } = useDecisions("auto_promoted");
  const { data: promotions } = usePromotions();
  const esc = useEscalations();

  const items = incidents.data?.items ?? [];
  const open = items.filter((i) => OPEN_STATUSES.includes(i.status));
  const sevs = (["P1", "P2", "P3", "P4"] as const)
    .map((s) => [s, open.filter((i) => i.severity === s).length] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`)
    .join(", ");
  const hourAgo = history?.find((h) => Date.now() - new Date(h.timestamp).getTime() <= 3600_000);
  const delta = twin && hourAgo ? twin.tfs - hourAgo.tfs : null;
  const autoCount = auto?.items.filter((d) => typeof d.decidedBy === "string").length;
  const rolledBack = promotions?.filter((p) => p.status === "rolled_back").length ?? 0;
  const live = items.length ? pickLive(items) : undefined;

  return (
    <>
      <PageHeader
        title="Overview"
        description="What needs attention right now. Every fix is tested on the twin first, and only verified fixes on a trusted twin reach production on their own."
        actions={
          <Button asChild variant="twin">
            <Link to="/twin">Open twin view</Link>
          </Button>
        }
      />
      {incidents.error && <QueryError error={incidents.error} />}
      <div className="grid grid-cols-4 gap-3.5 max-[1100px]:grid-cols-2">
        <Kpi
          label="Twin fidelity"
          value={f3(twin?.tfs)}
          valueClass="text-twin"
          detail={
            <>
              Threshold {twin?.threshold.toFixed(2) ?? "—"}
              {delta != null && Math.abs(delta) >= 0.001 && (
                <>
                  {", "}
                  <span className={delta >= 0 ? "text-ok" : "text-crit"}>
                    {delta >= 0 ? "up" : "down"} {f3(Math.abs(delta))}
                  </span>{" "}
                  this hour
                </>
              )}
            </>
          }
        />
        <Kpi label="Open incidents" value={incidents.data ? open.length : "—"} detail={sevs || "Nothing open"} />
        <Kpi
          label="Waiting for approval"
          value={esc.items.length}
          valueClass={esc.items.length ? "text-warn" : undefined}
          detail={esc.items.length ? `Oldest waiting ${ago(esc.items[0].decision.decidedAt)}, target ${esc.slaMinutes}m` : "Nothing waiting"}
        />
        <Kpi label="Promoted automatically" value={autoCount ?? "—"} detail={rolledBack ? `${rolledBack} later rolled back` : "None rolled back"} />
      </div>

      {live ? <LivePipeline incident={live} /> : incidents.isLoading && <Skeleton className="mt-3.5 h-32 w-full" />}

      <div className="mt-3.5 grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Latest incidents">
            <Button size="sm" variant="ghost" asChild>
              <Link to="/incidents">All incidents</Link>
            </Button>
          </PanelHeader>
          {incidents.isLoading ? (
            <PanelBody><Skeleton className="h-48 w-full" /></PanelBody>
          ) : (
            <IncidentTable showCause={false} incidents={[...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6)} />
          )}
        </Panel>
        <TfsPanel />
      </div>

      <div className="mt-3.5 grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-3.5 max-[1100px]:grid-cols-1">
        <EventStream />
        <Panel>
          <PanelHeader title="Waiting for a human decision">
            <Button size="sm" variant="ghost" asChild>
              <Link to="/approvals">Open approvals</Link>
            </Button>
          </PanelHeader>
          {esc.items.length === 0 ? (
            <Empty>Nothing is waiting. Fixes that the gate can't promote on its own appear here.</Empty>
          ) : (
            esc.items.map(({ incident: i, decision: d }) => (
              <Link key={d.id} to={`/incidents/${i.id}`} className="flex items-center gap-3 border-b border-line px-4 py-3.5 transition-colors last:border-b-0 hover:bg-raised/60">
                <SeverityTag severity={i.severity} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{i.service}</div>
                  <div className="truncate text-[13px] text-fg-3">{d.reason}</div>
                </div>
                <Sla decidedAt={d.decidedAt} slaMinutes={esc.slaMinutes} />
              </Link>
            ))
          )}
        </Panel>
      </div>
    </>
  );
}
