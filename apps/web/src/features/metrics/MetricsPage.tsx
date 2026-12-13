import { useQuery } from "@tanstack/react-query";
import { Kpi, Panel, PanelBody, PanelHeader, Skeleton } from "@/components/ui/panel";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

function Bar({ label, value, max, text, strong }: { label: string; value: number; max: number; text: string; strong?: boolean }) {
  return (
    <div className="mt-3 grid grid-cols-[150px_minmax(0,1fr)_80px] items-center gap-3 text-[13.5px] max-sm:grid-cols-[110px_minmax(0,1fr)_64px]">
      <span>{label}</span>
      <div className="h-[22px] overflow-hidden rounded-[3px] bg-raised">
        <div className={cn("h-full", strong ? "bg-fg" : "bg-fg-3")} style={{ width: `${Math.min(100, (value / (max || 1)) * 100)}%` }} />
      </div>
      <span className="text-right font-mono">{text}</span>
    </div>
  );
}

export function MetricsPage() {
  const mttr = useQuery({ queryKey: ["metrics", "mttr"], queryFn: api.metrics.mttr });
  const bad = useQuery({ queryKey: ["metrics", "bad"], queryFn: api.metrics.badPromotionRate });
  const attack = useQuery({ queryKey: ["metrics", "attack"], queryFn: api.metrics.attackCatchRate });
  const human = useQuery({ queryKey: ["metrics", "human"], queryFn: api.metrics.humanInterruptionRate });
  const error = mttr.error ?? bad.error ?? attack.error ?? human.error;
  const m = mttr.data;

  return (
    <>
      <PageHeader title="Metrics" description="How the Twyn gate compares with no gate and with a human approval gate." />
      {error && <QueryError error={error} />}
      <div className="grid grid-cols-4 gap-3.5 max-[1100px]:grid-cols-2">
        <Kpi label="MTTR, Twyn gate" value={m ? `${m.twynGateMinutes}m` : "—"} detail={m && `vs ${m.approvalGateMinutes}m with approvals`} />
        <Kpi
          label="Bad promotion rate"
          value={bad.data ? `${Math.round(bad.data.ratePercentage)}%` : "—"}
          valueClass={bad.data?.badPromotions ? "text-crit" : undefined}
          detail={bad.data && `${bad.data.badPromotions} of ${bad.data.totalPromotions} promotions`}
        />
        <Kpi label="Attack catch rate" value={attack.data ? `${attack.data.catchRatePercentage.toFixed(1)}%` : "—"} detail={attack.data && `${attack.data.caughtByTwin} of ${attack.data.totalAttacksSimulated} injected`} />
        <Kpi
          label="Human interruptions"
          value={human.data ? `${Math.round(human.data.interruptionRatePercentage)}%` : "—"}
          detail={human.data && `${human.data.escalations} of ${human.data.totalIncidents} incidents`}
        />
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Mean time to resolution" />
          <PanelBody>
            {m ? (
              <>
                {(
                  [
                    ["No gate", m.noGateMinutes],
                    ["Human approval gate", m.approvalGateMinutes],
                    ["Twyn gate", m.twynGateMinutes],
                  ] as const
                ).map(([l, v]) => (
                  <Bar key={l} label={l} value={v} max={Math.max(m.noGateMinutes, m.approvalGateMinutes, m.twynGateMinutes)} text={`${v}m`} strong={l === "Twyn gate"} />
                ))}
                <p className="mt-2.5 text-[13px] text-fg-3">No gate is fast but promotes bad fixes; the approval gate is safe but waits on people.</p>
              </>
            ) : (
              <Skeleton className="h-28 w-full" />
            )}
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Gate outcomes" />
          <PanelBody>
            {human.data && attack.data ? (
              <>
                <Bar label="Auto-promoted" value={human.data.autoPromotions} max={human.data.totalIncidents} text={`${human.data.autoPromotions}`} strong />
                <Bar label="Escalated" value={human.data.escalations} max={human.data.totalIncidents} text={`${human.data.escalations}`} />
                <Bar label="Attacks caught" value={attack.data.caughtByTwin} max={attack.data.totalAttacksSimulated} text={`${attack.data.caughtByTwin}/${attack.data.totalAttacksSimulated}`} strong />
                <p className="mt-2.5 text-[13px] text-fg-3">Caught means the malicious fix never reached production.</p>
              </>
            ) : (
              <Skeleton className="h-28 w-full" />
            )}
          </PanelBody>
        </Panel>
      </div>
      <p className="mt-3.5 text-[13px] text-fg-3">
        MTTR and attack-catch figures are sample values from the API: the benchmark harness that will measure them isn't built yet. Promotion and
        interruption rates are computed from live data.
      </p>
    </>
  );
}
