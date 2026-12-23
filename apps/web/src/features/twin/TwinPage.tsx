import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Kpi, Panel, PanelBody, PanelHeader, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { TfsPanel } from "@/components/TfsPanel";
import { api } from "@/lib/api";
import { usePolicy, useTfsHistory, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import { agoText, f2, f3, freshnessScore } from "@/lib/utils";

const SEVERITY_TONE = { low: "mute", medium: "warn", high: "crit" } as const;

function TfsChart({ tau }: { tau: number }) {
  const { data, isLoading, error } = useTfsHistory();
  if (error) return <QueryError error={error} />;
  if (isLoading || !data) return <Skeleton className="h-[260px] w-full" />;
  const rows = data.map((s) => ({ t: new Date(s.timestamp).getTime(), tfs: s.tfs }));
  const fmt = (t: number) => {
    const h = Math.round((Date.now() - t) / 3600000);
    return h <= 0 ? "now" : `-${h}h`;
  };
  return (
    <div className="h-[260px]" role="img" aria-label={`Twin fidelity score over time; threshold ${f2(tau)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmt} tick={{ fill: "var(--fg-3)", fontSize: 12, fontFamily: "var(--font-mono)" }} stroke="var(--line)" tickCount={5} />
          <YAxis domain={[0.6, 1]} tickCount={5} tick={{ fill: "var(--fg-3)", fontSize: 12, fontFamily: "var(--font-mono)" }} stroke="var(--line)" tickFormatter={(v: number) => v.toFixed(1)} />
          <Tooltip
            contentStyle={{ background: "var(--surface)", border: "1px solid var(--line-2)", borderRadius: 6, fontFamily: "var(--font-mono)", fontSize: 12 }}
            labelFormatter={(t: number) => new Date(t).toLocaleString()}
            formatter={(v: number) => [f3(v), "Fidelity"]}
          />
          <ReferenceLine y={tau} stroke="var(--fg-2)" strokeDasharray="4 4" label={{ value: `Threshold ${f2(tau)}`, fill: "var(--fg-2)", fontSize: 12, position: "insideBottomLeft" }} />
          <Area type="monotone" dataKey="tfs" stroke="var(--twin)" strokeWidth={2} fill="var(--twin)" fillOpacity={0.1} animationDuration={700} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TwinPage() {
  const { data: twin } = useTwinStatus();
  const { data: policy } = usePolicy();
  const drift = useQuery({ queryKey: ["twin", "drift"], queryFn: api.twin.drift });
  const { user } = useAuth();
  const qc = useQueryClient();
  const resync = useMutation({
    mutationFn: api.twin.resync,
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["twin"] });
      toast(`Twin resynced with production. Fidelity is now ${r.newTfs}.`, "ok");
    },
    onError: (e) => toast(e.message, "crit"),
  });

  const w = policy?.weights;
  const c = twin?.components;
  const parts: [string, number | undefined, number | undefined, string, string][] = c
    ? [
        ["Traffic similarity", c.trafficSimilarity, w?.traffic, f2(c.trafficSimilarity), "Mirror traffic distribution vs production load"],
        ["Config parity", c.configParity, w?.configParity, f2(c.configParity), "ConfigMaps, env vars, Secrets and manifests"],
        ["Data freshness", freshnessScore(c.dataFreshnessSeconds), w?.dataFreshness, `${Math.round(c.dataFreshnessSeconds)}s`, "Lag of the sanitised replica database"],
        ["Twin stability", c.twinStability, w?.stability, f2(c.twinStability), "Node and pod churn inside the twin"],
      ]
    : [];

  return (
    <>
      <PageHeader
        title="Twin fidelity"
        description="How closely the twin matches production right now, and so how far its verdict on a fix can be trusted. The score is a weighted sum of four signals."
        actions={
          can.act(user) && (
            <Button onClick={() => resync.mutate()} disabled={resync.isPending}>
              <RefreshCw className={resync.isPending ? "animate-spin" : undefined} />
              Resync now
            </Button>
          )
        }
      />
      <div className="grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Fidelity over the last 24 hours">
            <span className="text-[13px] text-fg-3">Threshold {f2(twin?.threshold)}</span>
          </PanelHeader>
          <PanelBody>
            <TfsChart tau={twin?.threshold ?? 0.8} />
          </PanelBody>
        </Panel>
        <TfsPanel title="Live score" />
      </div>
      <div className="mt-3.5 grid grid-cols-4 gap-3.5 max-[1100px]:grid-cols-2">
        {parts.length
          ? parts.map(([name, score, weight, label, desc]) => (
              <Kpi
                key={name}
                label={name}
                value={label}
                detail={
                  <>
                    Weight {f2(weight)}, adds {weight != null && score != null ? f3(weight * score) : "—"} to the score
                    <span className="mt-2 block font-sans text-[13px] text-fg-3">{desc}</span>
                  </>
                }
              />
            ))
          : Array.from({ length: 4 }, (_, k) => <Skeleton key={k} className="h-32" />)}
      </div>
      <Panel className="mt-3.5">
        <PanelHeader title="Where the twin differs from production">
          {drift.data && <span className="text-[13px] text-fg-3">Checked {agoText(drift.data.generatedAt)}</span>}
        </PanelHeader>
        {drift.error && <PanelBody><QueryError error={drift.error} /></PanelBody>}
        {drift.data?.driftSources.map((s) => (
          <div key={s.component} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
            <Chip tone={SEVERITY_TONE[s.severity]}>{s.component}</Chip>
            <span className="text-fg-2">{s.description}</span>
          </div>
        ))}
        {drift.data && <p className="px-4 pt-2 pb-3.5 text-[13px] text-fg-3">{drift.data.summary} The twin has no network path to production databases, payment gateways or email providers.</p>}
      </Panel>
    </>
  );
}
