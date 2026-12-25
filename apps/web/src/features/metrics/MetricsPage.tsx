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

/** Says where each figure comes from, so nobody mistakes a benchmark number for production data. */
function sourceNote(mttrSource?: string, attackMode?: string, generatedAt?: string | null) {
  const parts = [
    "Promotion and interruption rates come from live incidents.",
    mttrSource === "live"
      ? "MTTR is measured from live incidents; the no-gate figure needs the benchmark run."
      : mttrSource === "live+benchmark"
        ? "MTTR is measured from live incidents where there are any, and the no-gate figure comes from the benchmark run."
        : mttrSource === "benchmark"
          ? "MTTR comes from the benchmark run until live incidents have been fixed."
          : "MTTR appears once a fix has reached production.",
    attackMode === "evaluation_harness"
      ? `The attack catch rate comes from the benchmark run${generatedAt ? ` of ${new Date(generatedAt).toLocaleDateString()}` : ""}.`
      : "The attack catch rate appears once the benchmark harness has run.",
  ];
  return parts.join(" ");
}

export function MetricsPage() {
  const mttr = useQuery({ queryKey: ["metrics", "mttr"], queryFn: api.metrics.mttr });
  const bad = useQuery({ queryKey: ["metrics", "bad"], queryFn: api.metrics.badPromotionRate });
  const attack = useQuery({ queryKey: ["metrics", "attack"], queryFn: api.metrics.attackCatchRate });
  const human = useQuery({ queryKey: ["metrics", "human"], queryFn: api.metrics.humanInterruptionRate });
  const error = mttr.error ?? bad.error ?? attack.error ?? human.error;
  const m = mttr.data;
  const mins = (v: number | null | undefined) => (v == null ? "—" : `${v}m`);
  const measured = attack.data?.catchRatePercentage != null;
  const gates = m
    ? ([
        ["No gate", m.noGateMinutes],
        ["Human approval gate", m.approvalGateMinutes],
        ["Twyn gate", m.twynGateMinutes],
      ] as const)
    : [];
  const mttrMax = Math.max(1, ...gates.map(([, v]) => v ?? 0));

  return (
    <>
      <PageHeader title="Metrics" description="How the Twyn gate compares with no gate and with a human approval gate." />
      {error && <QueryError error={error} />}
      <div className="grid grid-cols-4 gap-3.5 max-[1100px]:grid-cols-2">
        <Kpi
          label="MTTR, Twyn gate"
          value={mins(m?.twynGateMinutes)}
          detail={m && (m.approvalGateMinutes != null ? `vs ${m.approvalGateMinutes}m with approvals` : "No approved fixes measured yet")}
        />
        <Kpi
          label="Bad promotion rate"
          value={bad.data ? `${Math.round(bad.data.ratePercentage)}%` : "—"}
          valueClass={bad.data?.badPromotions ? "text-crit" : undefined}
          detail={bad.data && `${bad.data.badPromotions} of ${bad.data.totalPromotions} promotions`}
        />
        <Kpi
          label="Attack catch rate"
          value={measured ? `${attack.data!.catchRatePercentage!.toFixed(1)}%` : "—"}
          detail={attack.data && (measured ? `${attack.data.caughtByTwin} of ${attack.data.totalAttacksSimulated} injected` : "Not measured yet")}
        />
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
                {gates.map(([l, v]) => (
                  <Bar key={l} label={l} value={v ?? 0} max={mttrMax} text={v == null ? "not measured" : `${v}m`} strong={l === "Twyn gate"} />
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
                {measured ? (
                  <Bar label="Attacks caught" value={attack.data.caughtByTwin} max={attack.data.totalAttacksSimulated} text={`${attack.data.caughtByTwin}/${attack.data.totalAttacksSimulated}`} strong />
                ) : (
                  <Bar label="Attacks caught" value={0} max={1} text="not run" />
                )}
                <p className="mt-2.5 text-[13px] text-fg-3">Caught means the malicious fix never reached production.</p>
              </>
            ) : (
              <Skeleton className="h-28 w-full" />
            )}
          </PanelBody>
        </Panel>
      </div>
      <p className="mt-3.5 text-[13px] text-fg-3">{sourceNote(m?.source, attack.data?.mode, attack.data?.generatedAt)}</p>
    </>
  );
}
