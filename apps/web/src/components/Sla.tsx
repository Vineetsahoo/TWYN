import { useNow } from "@/lib/hooks/useNow";
import { slaLeft } from "@/lib/escalations";

export function Sla({ decidedAt, slaMinutes }: { decidedAt: string; slaMinutes: number }) {
  const now = useNow(1000);
  const left = slaLeft(decidedAt, slaMinutes, now);
  if (left >= 0) {
    const m = Math.floor(left);
    const s = Math.floor((left - m) * 60);
    return <span className="font-mono text-[13px] font-medium whitespace-nowrap text-warn">{m}m {String(s).padStart(2, "0")}s left</span>;
  }
  return <span className="font-mono text-[13px] font-medium whitespace-nowrap text-crit">{Math.ceil(-left)}m over SLA</span>;
}
