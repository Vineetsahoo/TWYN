import { Chip } from "@/components/ui/chip";
import { Panel, PanelBody, PanelHeader, Skeleton } from "@/components/ui/panel";
import { useTwinStatus } from "@/lib/queries";
import { f2, f3, freshnessScore } from "@/lib/utils";

/** Live Twin Fidelity Score with the τ marker and its four components. */
export function TfsPanel({ title = "Twin fidelity" }: { title?: string }) {
  const { data: t } = useTwinStatus();
  if (!t)
    return (
      <Panel>
        <PanelHeader title={title} />
        <PanelBody className="space-y-3">
          <Skeleton className="h-12 w-40" />
          <Skeleton className="h-2.5 w-full" />
          <Skeleton className="h-24 w-full" />
        </PanelBody>
      </Panel>
    );
  const c = t.components;
  const rows: [string, number, string][] = [
    ["Traffic similarity", c.trafficSimilarity, f2(c.trafficSimilarity)],
    ["Config parity", c.configParity, f2(c.configParity)],
    ["Data freshness", freshnessScore(c.dataFreshnessSeconds), `${Math.round(c.dataFreshnessSeconds)}s`],
    ["Twin stability", c.twinStability, f2(c.twinStability)],
  ];
  const above = t.tfs >= t.threshold;
  return (
    <Panel>
      <PanelHeader title={title}>
        <Chip tone={above ? "ok" : "warn"}>{above ? "Trusted" : "Below threshold"}</Chip>
      </PanelHeader>
      <PanelBody>
        <div className="flex items-baseline gap-3">
          <div className="text-[52px] leading-none font-semibold tracking-[-0.03em] text-twin">{f3(t.tfs)}</div>
          <div className="text-[13px] text-fg-3">out of 1.000</div>
        </div>
        <div
          className="relative mt-4 mb-1.5 h-2.5 rounded-sm border border-line bg-raised"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={t.tfs}
          aria-label="Twin fidelity score"
        >
          <div className="absolute inset-y-0 left-0 rounded-[1px] bg-twin transition-[width] duration-700 ease-[var(--ease-out-soft)]" style={{ width: `${t.tfs * 100}%` }} />
          <div className="absolute -inset-y-1.5 w-0.5 bg-fg" style={{ left: `${t.threshold * 100}%` }} />
        </div>
        <div className="relative h-[18px] text-[12.5px] text-fg-3">
          <span className="absolute left-0">0</span>
          <span className="absolute -translate-x-1/2 font-medium whitespace-nowrap text-fg-2" style={{ left: `${t.threshold * 100}%` }}>
            threshold {f2(t.threshold)}
          </span>
          <span className="absolute right-0">1</span>
        </div>
        {rows.map(([name, v, label]) => (
          <div key={name} className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(60px,1.3fr)_58px] items-center gap-3 text-[13px] text-fg-2">
            <span>{name}</span>
            <div className="h-[5px] overflow-hidden rounded-full bg-raised">
              <div className="h-full rounded-full bg-fg-2 transition-[width] duration-700 ease-[var(--ease-out-soft)]" style={{ width: `${v * 100}%` }} />
            </div>
            <span className="text-right font-medium text-fg">{label}</span>
          </div>
        ))}
      </PanelBody>
    </Panel>
  );
}
