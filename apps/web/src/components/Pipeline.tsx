import { Check, Pause, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Stage, StageState } from "@/lib/pipeline";

const bar: Record<StageState, string> = {
  done: "bg-ok",
  active: "bg-info",
  hold: "bg-warn",
  fail: "bg-crit",
  wait: "bg-line-2",
  skip: "bg-[repeating-linear-gradient(90deg,var(--line-2)_0_6px,transparent_6px_10px)]",
};
const STATE_TEXT: Record<StageState, string> = {
  done: "done",
  active: "in progress",
  hold: "on hold",
  fail: "failed",
  wait: "not started",
  skip: "skipped",
};

function Mark({ state, twin }: { state: StageState; twin: boolean }) {
  const base = "grid size-5 shrink-0 place-items-center rounded-full";
  if (state === "done") return <span className={cn(base, "bg-ok text-white dark:text-bg")}><Check className="size-3" strokeWidth={3} /></span>;
  if (state === "fail") return <span className={cn(base, "bg-crit text-white dark:text-bg")}><X className="size-3" strokeWidth={3} /></span>;
  if (state === "hold") return <span className={cn(base, "bg-warn text-white dark:text-bg")}><Pause className="size-2.5" strokeWidth={3} /></span>;
  if (state === "active")
    return (
      <span className={cn(base, "relative border-2", twin ? "border-twin" : "border-info")}>
        <span className={cn("size-2 animate-pulse-soft rounded-full", twin ? "bg-twin" : "bg-info")} />
      </span>
    );
  return <span className={cn(base, "border-2 border-dashed border-line-2")} />;
}

/** Five-stage strip: diagnose → propose → twin dry-run → gate → production. */
export function Pipeline({ stages }: { stages: Stage[] }) {
  return (
    <ol className="grid grid-cols-5 gap-2 max-md:grid-cols-1" aria-label="Remediation pipeline">
      {stages.map((s, n) => {
        const twin = n === 2;
        const muted = s.state === "wait" || s.state === "skip";
        return (
          <li
            key={s.label}
            className={cn(
              "relative overflow-hidden rounded-lg border border-line px-3.5 pt-3.5 pb-3 transition-colors duration-300",
              s.state === "active" && (twin ? "border-twin/40 bg-twin-soft/60" : "border-info/30 bg-info/5"),
              s.state === "hold" && "border-warn/35 bg-warn/5",
            )}
            aria-current={s.state === "active" ? "step" : undefined}
          >
            <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]", s.state === "active" && twin ? "bg-twin" : bar[s.state])}>
              {s.state === "active" && <span className="absolute inset-0 animate-[sweep_1.6s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-white/70 to-transparent" />}
            </span>
            <div className={cn("flex items-center gap-2 font-semibold", muted && "text-fg-3")}>
              <Mark state={s.state} twin={twin} />
              {s.label}
              <span className="sr-only">
                step {n + 1}: {STATE_TEXT[s.state]}
              </span>
            </div>
            <div className={cn("mt-1.5 min-h-5 text-[13px] text-fg-2", n === 1 && "font-mono text-[12.5px]", s.state === "fail" && "text-crit", s.state === "hold" && "text-warn")}>
              {s.detail || <span className="text-fg-3">Waiting</span>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
