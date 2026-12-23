import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Ban, CircleCheck, Database, Lock, Mail, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dot, SeverityTag } from "@/components/ui/chip";
import { Input, Select } from "@/components/ui/input";
import { Empty, Panel, PanelHeader, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { PageHeader } from "@/components/PageHeader";
import { VerdictChip } from "@/components/status";
import { type Pod } from "@/features/cluster/data";
import { useClusterSnapshot } from "@/features/cluster/useClusterSnapshot";
import { Cluster3D } from "@/features/twin/Cluster3D";
import { ClusterMap, MeshView } from "@/features/twin/Topology";
import { api } from "@/lib/api";
import { useDecisions, useIncidents, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import type { Tone } from "@/lib/types";
import { agoText, cn, f2, plural } from "@/lib/utils";

type Filter = "all" | "differences" | "incidents";

interface Side {
  ready: number;
  replicas: number;
  version: string;
  pods: Pod[];
}

interface Row {
  name: string;
  namespace: string;
  prod?: Side;
  twin?: Side;
  /** Why the two sides differ, if they do. */
  drift?: string;
  testing: boolean;
  incident?: Pod["incident"];
  worst: Tone;
}

const RANK: Record<Tone, number> = { crit: 0, info: 1, warn: 2, mute: 3, ok: 4 };

const podSquare: Record<Tone, string> = {
  ok: "bg-fg-3/25 border-transparent",
  mute: "bg-fg-3/25 border-transparent",
  warn: "bg-warn border-warn",
  crit: "bg-crit border-crit",
  info: "bg-twin border-twin animate-pulse-soft",
};

function side(pods: Pod[], replicas: number, version: string): Side {
  return { pods, replicas, version, ready: pods.filter((p) => p.tone !== "crit").length };
}

function useMirrorRows() {
  const prod = useClusterSnapshot("prod");
  const twin = useClusterSnapshot("twin");
  const rows = useMemo<Row[]>(() => {
    const names = [...new Set([...prod.snap.deployments, ...twin.snap.deployments].map((d) => `${d.namespace}/${d.name}`))];
    return names
      .map((key) => {
        const [namespace, name] = key.split("/");
        const pd = prod.snap.deployments.find((d) => d.name === name && d.namespace === namespace);
        const td = twin.snap.deployments.find((d) => d.name === name && d.namespace === namespace);
        const pp = prod.snap.pods.filter((p) => p.deployment === name && p.namespace === namespace);
        const tp = twin.snap.pods.filter((p) => p.deployment === name && p.namespace === namespace);
        const all = [...pp, ...tp];
        const worst = all.reduce<Tone>((w, p) => (RANK[p.tone] < RANK[w] ? p.tone : w), "ok");
        return {
          name,
          namespace,
          prod: pd && side(pp, pd.replicas, pd.image),
          twin: td && side(tp, td.replicas, td.image),
          drift: prod.snap.drift[name],
          testing: tp.some((p) => p.tone === "info"),
          incident: all.find((p) => p.incident)?.incident,
          worst,
        };
      })
      .sort((a, b) => Number(b.testing) - Number(a.testing) || RANK[a.worst] - RANK[b.worst] || Number(!!b.drift) - Number(!!a.drift) || a.name.localeCompare(b.name));
  }, [prod.snap, twin.snap]);
  return { rows, prod, twin, loading: prod.isLoading || twin.isLoading };
}

/* ── Hero: production | fidelity | twin ───────────────────────────── */

function ClusterFace({
  env,
  name,
  nodes,
  pods,
  unhealthy,
  note,
}: {
  env: "prod" | "twin";
  name: string;
  nodes: string;
  pods: number;
  unhealthy: number;
  note: React.ReactNode;
}) {
  const twin = env === "twin";
  return (
    <div className={cn("flex flex-col gap-3 p-5", twin ? "items-end text-right max-[960px]:items-start max-[960px]:text-left" : "")}>
      <div className={cn("flex items-center gap-2 text-[13px] font-medium", twin ? "text-twin" : "text-fg-2")}>
        {twin ? <span className="inline-block size-2 rounded-full bg-twin" /> : <Dot tone="ok" />}
        {twin ? "Digital twin" : "Production"}
      </div>
      <div className="text-[26px] leading-none font-semibold tracking-[-0.02em]">{name}</div>
      <dl className={cn("flex gap-6 text-[13px]", twin && "flex-row-reverse max-[960px]:flex-row")}>
        <div>
          <dt className="text-fg-3">Nodes ready</dt>
          <dd className="mt-0.5 text-[17px] font-semibold">{nodes}</dd>
        </div>
        <div>
          <dt className="text-fg-3">Pods</dt>
          <dd className="mt-0.5 text-[17px] font-semibold">{pods}</dd>
        </div>
        <div>
          <dt className="text-fg-3">Unhealthy</dt>
          <dd className={cn("mt-0.5 text-[17px] font-semibold", unhealthy > 0 && "text-crit")}>{unhealthy}</dd>
        </div>
      </dl>
      <div className="text-[13px] text-fg-3">{note}</div>
    </div>
  );
}

function Seam() {
  const { data: t } = useTwinStatus();
  const { user } = useAuth();
  const qc = useQueryClient();
  const resync = useMutation({
    mutationFn: api.twin.resync,
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["twin"] });
      qc.invalidateQueries({ queryKey: ["clusters"] });
      toast(`Twin resynced with production. Fidelity is now ${r.newTfs}.`, "ok");
    },
    onError: (e) => toast(`Resync failed: ${e.message}`, "crit"),
  });
  const trusted = t ? t.tfs >= t.threshold : undefined;
  const pct = t ? Math.round(t.tfs * 100) : 0;
  return (
    <div className="relative flex flex-col items-center justify-center gap-2 border-x border-line bg-twin-soft/50 px-6 py-5 text-center max-[960px]:border-x-0 max-[960px]:border-y">
      <div className="text-[13px] font-medium text-fg-2">Twin fidelity</div>
      <div className="relative grid size-[132px] place-items-center" role="meter" aria-valuemin={0} aria-valuemax={1} aria-valuenow={t?.tfs} aria-label="Twin fidelity score">
        <svg viewBox="0 0 120 120" className="absolute inset-0 -rotate-90" aria-hidden>
          <circle cx="60" cy="60" r="52" fill="none" stroke="var(--line)" strokeWidth="8" />
          <circle
            cx="60"
            cy="60"
            r="52"
            fill="none"
            stroke={trusted === false ? "var(--warn)" : "var(--twin)"}
            strokeWidth="8"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${pct} 100`}
            className="transition-[stroke-dasharray] duration-700 ease-[var(--ease-out-soft)]"
          />
          {t && (
            <line
              x1="60"
              y1="2"
              x2="60"
              y2="16"
              stroke="var(--fg)"
              strokeWidth="2"
              transform={`rotate(${t.threshold * 360} 60 60)`}
            />
          )}
        </svg>
        <div>
          <div className="text-[34px] leading-none font-semibold tracking-[-0.03em]">{t ? f2(t.tfs) : "—"}</div>
          <div className="mt-1 text-[12px] text-fg-3">threshold {f2(t?.threshold)}</div>
        </div>
      </div>
      {t && (
        <p className={cn("max-w-[30ch] text-[13px] font-medium", trusted ? "text-fg-2" : "text-warn")}>
          {trusted ? "Trusted. Fixes the twin confirms can go to production on their own." : "Below the threshold. Every fix needs a human approver."}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        {can.act(user) && (
          <Button size="sm" onClick={() => resync.mutate()} disabled={resync.isPending}>
            <RefreshCw className={resync.isPending ? "animate-spin" : undefined} />
            {resync.isPending ? "Resyncing…" : "Resync now"}
          </Button>
        )}
        <Button size="sm" variant="ghost" asChild>
          <Link to="/twin/fidelity">How it's scored</Link>
        </Button>
      </div>
    </div>
  );
}

/* ── Mirror table ──────────────────────────────────────────────────── */

function Pods({ pods, align }: { pods: Pod[]; align: "start" | "end" }) {
  return (
    <span className={cn("flex flex-wrap gap-[3px]", align === "end" && "justify-end")} aria-hidden>
      {pods.slice(0, 8).map((p) => (
        <i key={p.name} className={cn("size-2.5 rounded-[2px] border", podSquare[p.tone])} />
      ))}
    </span>
  );
}

function SeamMark({ row }: { row: Row }) {
  if (row.testing)
    return (
      <span className="relative z-10 inline-flex items-center gap-1.5 rounded-full border border-twin bg-surface px-2 py-0.5 text-[12px] font-semibold text-twin">
        <span className="size-1.5 animate-pulse-soft rounded-full bg-twin" />
        <span className="max-sm:sr-only">Testing fix</span>
      </span>
    );
  if (row.drift || !row.prod || !row.twin)
    return (
      <span className="relative z-10 inline-flex items-center rounded-full border border-twin/45 bg-surface px-2 py-0.5 text-[12px] font-medium text-twin">
        Differs
      </span>
    );
  return (
    <span className="relative z-10 grid size-5 place-items-center rounded-full border border-line-2 bg-surface text-fg-3" title="In sync">
      <CircleCheck className="size-3.5" />
      <span className="sr-only">In sync</span>
    </span>
  );
}

function RowDetail({ row }: { row: Row }) {
  const { user } = useAuth();
  const checks: [string, boolean, string][] = [
    ["Present on both sides", !!row.prod && !!row.twin, row.prod ? (row.twin ? "Yes" : "Missing in the twin") : "Missing in production"],
    ["Same version", row.prod?.version === row.twin?.version, `${row.prod?.version ?? "—"} in production, ${row.twin?.version ?? "—"} in the twin`],
    ["Same replica count", row.prod?.replicas === row.twin?.replicas, `${row.prod?.replicas ?? 0} in production, ${row.twin?.replicas ?? 0} in the twin`],
    ["Configuration matches", !row.drift, row.drift ? `Differs: ${row.drift}` : "No differences found"],
  ];
  return (
    <div className="grid animate-reveal grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-6 border-t border-line bg-bg/60 px-5 py-4 max-[760px]:grid-cols-1">
      <div>
        <h4 className="mb-2 text-[13px] font-semibold">Parity checks</h4>
        <ul className="space-y-1.5 text-[13px]">
          {checks.map(([label, ok, text]) => (
            <li key={label} className="grid grid-cols-[16px_150px_minmax(0,1fr)] items-start gap-2 max-[560px]:grid-cols-[16px_minmax(0,1fr)]">
              {ok ? <CircleCheck className="mt-0.5 size-4 text-ok" /> : <span className="mt-1.5 size-2 justify-self-center rounded-full bg-twin" />}
              <span className="font-medium max-[560px]:hidden">{label}</span>
              <span className="text-fg-2">{text}</span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h4 className="mb-2 text-[13px] font-semibold">Pods</h4>
        <div className="grid grid-cols-2 gap-3 text-[12.5px]">
          {(["prod", "twin"] as const).map((k) => (
            <div key={k}>
              <div className={cn("mb-1 font-medium", k === "twin" ? "text-twin" : "text-fg-2")}>{k === "prod" ? "Production" : "Twin"}</div>
              {(row[k]?.pods ?? []).slice(0, 5).map((p) => (
                <div key={p.name} className="flex items-center gap-1.5 py-0.5">
                  <i className={cn("size-2 shrink-0 rounded-[2px] border", podSquare[p.tone])} />
                  <span className="truncate font-mono text-[11.5px] text-fg-2" title={p.name}>
                    {p.name.split("-").slice(-1)[0]}
                  </span>
                  <span className={cn("ml-auto whitespace-nowrap", p.tone === "ok" ? "text-fg-3" : p.tone === "info" ? "text-twin" : p.tone === "crit" ? "text-crit" : "text-warn")}>
                    {p.status}
                  </span>
                </div>
              ))}
              {(row[k]?.pods.length ?? 0) === 0 && <div className="text-fg-3">No pods</div>}
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {row.incident && (
            <Button size="sm" asChild>
              <Link to={`/incidents/${row.incident.id}`}>
                Open incident {row.incident.id}
                <ArrowRight />
              </Link>
            </Button>
          )}
          {can.admin(user) && (
            <Button size="sm" variant="ghost" asChild>
              <Link to={`/cluster?deploy=${row.name}`}>Inspect pods</Link>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function MirrorRow({ row, index, open, onToggle }: { row: Row; index: number; open: boolean; onToggle: () => void }) {
  const delay = { animationDelay: `${Math.min(index, 14) * 28}ms` };
  const sideCls = "flex items-center gap-3 px-5 py-3 max-[760px]:px-3";
  return (
    <li className={cn("border-b border-line last:border-b-0", open && "bg-surface")}>
      <button
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          "group relative grid w-full grid-cols-[minmax(0,1fr)_120px_minmax(0,1fr)] items-center text-left transition-colors duration-150 hover:bg-raised/60 max-[760px]:grid-cols-[minmax(0,1.3fr)_64px_minmax(0,1fr)]",
          row.testing && "bg-twin-soft/40",
        )}
      >
        {/* Production half */}
        <span className={cn(sideCls, "animate-[mirror-left_420ms_var(--ease-out-soft)_both]")} style={delay}>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate font-semibold">{row.name}</span>
              {row.incident && <SeverityTag severity={row.incident.severity} />}
            </span>
            <span className="mt-0.5 block text-[12.5px] text-fg-3">
              {row.namespace}, {row.prod ? row.prod.version : "not deployed"}
            </span>
          </span>
          {row.prod && (
            <span className="flex flex-col items-end gap-1 max-[560px]:hidden">
              <span className={cn("text-[13px] font-medium", row.prod.ready < row.prod.replicas && "text-crit")}>
                {row.prod.ready}/{row.prod.replicas} ready
              </span>
              <Pods pods={row.prod.pods} align="end" />
            </span>
          )}
        </span>

        {/* Seam */}
        <span className="relative flex h-full items-center justify-center self-stretch">
          <span aria-hidden className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line-2" />
          <span aria-hidden className={cn("absolute top-1/2 h-px w-full", row.drift || row.testing ? "bg-twin/40" : "bg-line")} />
          <SeamMark row={row} />
        </span>

        {/* Twin half */}
        <span className={cn(sideCls, "animate-[mirror-right_420ms_var(--ease-out-soft)_both]")} style={delay}>
          {row.twin ? (
            <>
              <span className="flex flex-col items-start gap-1 max-[560px]:hidden">
                <span className={cn("text-[13px] font-medium", row.twin.ready < row.twin.replicas && "text-crit")}>
                  {row.twin.ready}/{row.twin.replicas} ready
                </span>
                <Pods pods={row.twin.pods} align="start" />
              </span>
              <span className="min-w-0 flex-1 text-right">
                <span className="block truncate text-[13px] font-medium">
                  {row.twin.version}
                  {row.prod && row.prod.version !== row.twin.version && <span className="ml-1.5 text-twin">differs</span>}
                </span>
                <span className="mt-0.5 block truncate text-[12.5px] text-fg-3">{row.testing ? "Fix applied, watching health" : row.drift ? row.drift : "Mirrors production"}</span>
              </span>
            </>
          ) : (
            <span className="text-[13px] text-twin">Not in the twin</span>
          )}
        </span>
      </button>
      {open && <RowDetail row={row} />}
    </li>
  );
}

/* ── Recent tests ──────────────────────────────────────────────────── */

function RecentTests() {
  const { data: decisions } = useDecisions();
  const latest = [...(decisions?.items ?? [])].sort((a, b) => b.decidedAt.localeCompare(a.decidedAt)).slice(0, 5);
  const proposals = useQueries({
    queries: latest.map((d) => ({ queryKey: ["proposal", d.proposalId], queryFn: () => api.proposals.get(d.proposalId), staleTime: 60_000 })),
  });
  const { data: incidents } = useIncidents();
  return (
    <Panel>
      <PanelHeader title="Latest verdicts">
        <Button size="sm" variant="ghost" asChild>
          <Link to="/audit">Full audit trail</Link>
        </Button>
      </PanelHeader>
      {!decisions ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : latest.length === 0 ? (
        <Empty>No fixes have been tested in the twin yet.</Empty>
      ) : (
        <ul>
          {latest.map((d, i) => {
            const p = proposals[i]?.data;
            const inc = incidents?.items.find((x) => x.id === p?.incidentId);
            return (
              <li key={d.id}>
                <Link to={inc ? `/incidents/${inc.id}` : "/audit"} className="block border-b border-line px-4 py-3 transition-colors last:border-b-0 hover:bg-raised/60">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{inc?.service ?? d.proposalId}</span>
                    <span className="ml-auto shrink-0">
                      <VerdictChip decision={d} />
                    </span>
                  </div>
                  <div className="mt-0.5 flex gap-2 text-[12.5px] text-fg-3">
                    {p && <span className="truncate font-mono text-[11.5px] leading-[19px]">{p.actionType}</span>}
                    <span className="ml-auto shrink-0">
                      Fidelity {f2(d.tfsAtDecision)}, {agoText(d.decidedAt)}
                    </span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function Isolation({ lagSeconds, lastResync }: { lagSeconds?: number; lastResync?: string }) {
  const items: [typeof Lock, string, string][] = [
    [Lock, "No route to production", "The twin runs on its own network. It cannot reach production services or nodes."],
    [Database, "Sanitised data copy", `A masked replica of production data, ${lagSeconds == null ? "refreshed continuously" : `${Math.round(lagSeconds)}s behind`}.`],
    [Mail, "No outbound side effects", "Email, payment and third-party calls are stubbed. Nothing leaves the twin."],
    [Ban, "Read-only from this app", "Nobody changes either cluster from here. Changes go through a proposal and the gate."],
  ];
  return (
    <Panel>
      <PanelHeader title="How the twin is kept safe">
        <ShieldCheck className="size-4 text-ok" />
      </PanelHeader>
      <ul className="divide-y divide-line">
        {items.map(([Icon, title, text]) => (
          <li key={title} className="flex gap-3 px-4 py-3">
            <Icon className="mt-0.5 size-4 shrink-0 text-fg-3" strokeWidth={1.75} />
            <div>
              <div className="font-medium">{title}</div>
              <div className="text-[13px] text-fg-2">{text}</div>
            </div>
          </li>
        ))}
      </ul>
      {lastResync && <div className="border-t border-line px-4 py-2.5 text-[12.5px] text-fg-3">Last full resync {agoText(lastResync)}</div>}
    </Panel>
  );
}

/* ── Page ──────────────────────────────────────────────────────────── */

export function TwinViewPage() {
  const { rows, prod, twin, loading } = useMirrorRows();
  const { data: status } = useTwinStatus();
  const { data: incidents } = useIncidents();
  const [filter, setFilter] = useState<Filter>("all");
  const [ns, setNs] = useState("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const view = (["workloads", "mesh", "cluster", "3d"] as const).find((v) => v === params.get("view")) ?? "workloads";
  const env = params.get("side") === "prod" ? "prod" : "twin";
  const setView = (v: string, side = env) => setParams(v === "workloads" ? {} : { view: v, side }, { replace: true });

  const testing = incidents?.items.find((i) => i.status === "dry_running");
  const namespaces = [...new Set(rows.map((r) => r.namespace))];
  const differing = rows.filter((r) => r.drift || !r.prod || !r.twin || r.testing).length;
  const withIncidents = rows.filter((r) => r.incident).length;
  const shown = rows.filter(
    (r) =>
      (ns === "all" || r.namespace === ns) &&
      (!q || r.name.includes(q.trim().toLowerCase())) &&
      (filter === "all" || (filter === "differences" ? r.drift || !r.prod || !r.twin || r.testing : r.incident)),
  );
  const unhealthy = (pods: Pod[]) => pods.filter((p) => p.tone === "crit" || p.tone === "warn").length;
  const preview = !prod.snap.live;

  const FILTERS: [Filter, string, number][] = [
    ["all", "All workloads", rows.length],
    ["differences", "Differences", differing],
    ["incidents", "With incidents", withIncidents],
  ];

  return (
    <>
      <PageHeader
        title="Twin view"
        description="Production and its digital twin, workload by workload. Every fix is tried on the twin side first, and only reaches production if the gate allows it."
      />

      {testing && (
        <div className="mb-4 flex animate-reveal flex-wrap items-center gap-3 rounded-xl border border-twin/35 bg-twin-soft px-4 py-3">
          <span className="relative flex size-2.5">
            <span className="absolute inset-0 animate-ping rounded-full bg-twin opacity-60" />
            <span className="relative size-2.5 rounded-full bg-twin" />
          </span>
          <span>
            <b className="font-semibold">A fix is being tested in the twin.</b>{" "}
            <span className="text-fg-2">
              {testing.service}, incident <span className="font-mono text-[13px]">{testing.id}</span>
            </span>
          </span>
          <span className="flex-1" />
          <Button size="sm" asChild>
            <Link to={`/incidents/${testing.id}`}>Follow the test</Link>
          </Button>
        </div>
      )}

      <section aria-label="Clusters" className="grid grid-cols-[minmax(0,1fr)_minmax(260px,300px)_minmax(0,1fr)] overflow-hidden rounded-xl border border-line bg-surface shadow-card max-[960px]:grid-cols-1">
        <ClusterFace
          env="prod"
          name={prod.snap.name}
          nodes={`${prod.snap.nodes.filter((n) => n.ready).length}/${prod.snap.nodes.length}`}
          pods={prod.snap.pods.length}
          unhealthy={unhealthy(prod.snap.pods)}
          note={prod.snap.reachable ? "Serving customer traffic" : "Not reachable: showing what it last reported"}
        />
        <Seam />
        <ClusterFace
          env="twin"
          name={twin.snap.name}
          nodes={`${twin.snap.nodes.filter((n) => n.ready).length}/${twin.snap.nodes.length}`}
          pods={twin.snap.pods.length}
          unhealthy={unhealthy(twin.snap.pods)}
          note={status ? `Isolated copy, data ${Math.round(status.components.dataFreshnessSeconds)}s behind` : "Isolated copy of production"}
        />
      </section>

      {preview && !loading && (
        <p className="mt-3 text-[13px] text-fg-3">
          The cluster API isn't reachable, so workloads come from a fixed preview inventory. Pod health still follows live incidents.
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg bg-raised p-0.5" role="tablist" aria-label="How to show the clusters">
          {(
            [
              ["workloads", "Side by side"],
              ["mesh", "Service mesh"],
              ["cluster", "Cluster map"],
              ["3d", "3D model"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={view === k}
              onClick={() => setView(k)}
              className={cn(
                "rounded-md px-3.5 py-1.5 text-[13.5px] font-medium text-fg-2 transition-[background-color,color,box-shadow] duration-150 hover:text-fg",
                view === k && "bg-surface text-fg shadow-card ring-1 ring-line",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {view !== "workloads" && (
          <div className="flex rounded-lg border border-line bg-surface p-0.5" role="group" aria-label="Cluster to show">
            {(["twin", "prod"] as const).map((e) => (
              <button
                key={e}
                aria-pressed={env === e}
                onClick={() => setView(view, e)}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium text-fg-2 transition-colors duration-150",
                  env === e && (e === "twin" ? "bg-twin-soft text-twin" : "bg-raised text-fg"),
                )}
              >
                <i className={cn("size-1.5 rounded-full", e === "twin" ? "bg-twin" : "bg-ok")} />
                {e === "twin" ? `Twin (${twin.snap.name})` : `Production (${prod.snap.name})`}
              </button>
            ))}
          </div>
        )}
      </div>

      {view !== "workloads" && (
        <Panel key={`${view}-${env}`} className="mt-3 animate-page-in overflow-hidden">
          {view === "mesh" ? (
            <MeshView snap={(env === "twin" ? twin : prod).snap} />
          ) : view === "3d" ? (
            <Cluster3D snap={(env === "twin" ? twin : prod).snap} incidents={incidents?.items} />
          ) : (
            <ClusterMap snap={(env === "twin" ? twin : prod).snap} />
          )}
        </Panel>
      )}

      {view === "workloads" && (
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_340px] gap-4 max-[1180px]:grid-cols-1">
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-3">
            <div className="flex rounded-lg bg-raised p-0.5" role="tablist" aria-label="Filter workloads">
              {FILTERS.map(([k, label, n]) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={filter === k}
                  onClick={() => setFilter(k)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-[13px] font-medium text-fg-2 transition-[background-color,color,box-shadow] duration-150 hover:text-fg",
                    filter === k && "bg-surface text-fg shadow-card ring-1 ring-line",
                  )}
                >
                  {label} <span className="ml-0.5 text-fg-3">{n}</span>
                </button>
              ))}
            </div>
            <span className="flex-1" />
            <label className="relative max-sm:w-full">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-3" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a workload" aria-label="Find a workload" className="w-[170px] pl-8 max-sm:w-full" />
            </label>
            <Select value={ns} onChange={(e) => setNs(e.target.value)} aria-label="Namespace">
              <option value="all">All namespaces</option>
              {namespaces.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_120px_minmax(0,1fr)] border-b border-line bg-bg/60 text-[12.5px] font-medium text-fg-3 max-[760px]:grid-cols-[minmax(0,1.3fr)_64px_minmax(0,1fr)]">
            <span className="px-5 py-2 max-[760px]:px-3">Production <span className="font-normal max-sm:hidden">({prod.snap.name})</span></span>
            <span className="py-2 text-center">Parity</span>
            <span className="px-5 py-2 text-right text-twin max-[760px]:px-3">Twin <span className="font-normal max-sm:hidden">({twin.snap.name})</span></span>
          </div>

          {loading && !rows.length ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <Empty>
              No workloads match. <button className="font-medium text-fg underline underline-offset-2" onClick={() => { setFilter("all"); setNs("all"); setQ(""); }}>Clear filters</button>
            </Empty>
          ) : (
            <ul key={`${filter}-${ns}`}>
              {shown.map((r, i) => (
                <MirrorRow key={`${r.namespace}/${r.name}`} row={r} index={i} open={open === r.name} onToggle={() => setOpen(open === r.name ? null : r.name)} />
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line px-4 py-2.5 text-[12.5px] text-fg-3">
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-[2px] bg-fg-3/25" /> Healthy pod</span>
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-[2px] bg-warn" /> Degraded</span>
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-[2px] bg-crit" /> Crashing</span>
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-[2px] bg-twin" /> Fix being tested</span>
            <span className="ml-auto">{plural(shown.length, "workload")}. Select a row for details.</span>
          </div>
        </Panel>

        <div className="flex flex-col gap-4">
          <RecentTests />
          <Isolation lagSeconds={status?.components.dataFreshnessSeconds} lastResync={status?.lastResyncAt} />
        </div>
      </div>
      )}
    </>
  );
}
