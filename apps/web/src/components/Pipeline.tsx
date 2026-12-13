import { cn } from "@/lib/utils";
import type { Stage, StageState } from "@/lib/pipeline";

const top: Record<StageState, string> = {
  done: "border-t-ok",
  active: "border-t-info bg-raised",
  hold: "border-t-warn bg-raised",
  fail: "border-t-crit",
  wait: "border-t-line-2",
  skip: "border-t-line-2 border-t-dashed",
};
const icon: Record<StageState, [string, string]> = {
  done: ["✓", "text-ok"],
  active: ["", "text-info animate-pulse-soft"],
  hold: ["!", "text-warn"],
  fail: ["✕", "text-crit"],
  wait: ["", "text-fg-3"],
  skip: ["–", "text-fg-3"],
};

/** Five-stage strip: diagnose → propose → twin dry-run → gate → production. */
export function Pipeline({ stages }: { stages: Stage[] }) {
  return (
    <ol className="grid grid-cols-5 max-md:grid-cols-1" aria-label="Remediation pipeline">
      {stages.map((s, n) => (
        <li
          key={s.label}
          className={cn(
            "-ml-px border border-t-2 border-line px-3.5 pt-3 pb-3.5 first:ml-0 first:rounded-l-lg last:rounded-r-lg",
            "max-md:-mt-px max-md:ml-0 max-md:first:rounded-l-none max-md:first:rounded-t-lg max-md:last:rounded-r-none max-md:last:rounded-b-lg",
            top[s.state],
          )}
          aria-current={s.state === "active" ? "step" : undefined}
        >
          <div className={cn("flex items-center gap-2 font-semibold", (s.state === "wait" || s.state === "skip") && "text-fg-3")}>
            <span className={cn("grid size-4 shrink-0 place-items-center rounded-full border-[1.5px] border-current text-[10px]", icon[s.state][1])}>
              {icon[s.state][0]}
            </span>
            {s.label}
            <span className="sr-only">step {n + 1}: {s.state}</span>
          </div>
          <div className={cn("mt-1.5 min-h-5 text-[13px] text-fg-2", n === 1 && "font-mono")}>{s.detail}</div>
        </li>
      ))}
    </ol>
  );
}
