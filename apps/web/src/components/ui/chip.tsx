import { cn } from "@/lib/utils";
import type { Severity, Tone } from "@/lib/types";

const toneText: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  crit: "text-crit",
  info: "text-info",
  mute: "text-fg-3",
};
const toneBox: Record<Tone, string> = {
  ok: "bg-ok/12 border-ok/30",
  warn: "bg-warn/12 border-warn/30",
  crit: "bg-crit/12 border-crit/30",
  info: "bg-info/12 border-info/30",
  mute: "bg-fg-3/12 border-fg-3/30",
};
const toneDot: Record<Tone, string> = { ok: "bg-ok", warn: "bg-warn", crit: "bg-crit", info: "bg-info", mute: "bg-fg-3" };

export const toneClass = (t: Tone) => toneText[t];

/** Small status pill: colour always means state. */
export function Chip({ tone = "mute", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[12.5px] font-medium",
        toneText[tone],
        toneBox[tone],
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", toneDot[tone])} />
      {children}
    </span>
  );
}

export function Dot({ tone = "ok", pulse }: { tone?: Tone; pulse?: boolean }) {
  return <span className={cn("inline-block size-[7px] shrink-0 rounded-full", toneDot[tone], pulse && "animate-pulse-soft")} />;
}

const sevClass: Record<Severity, string> = {
  P1: "text-p1 border-p1/45",
  P2: "text-p2 border-p2/45",
  P3: "text-p3 border-p3/45",
  P4: "text-p4 border-p4/45",
};

export function SeverityTag({ severity }: { severity: Severity }) {
  return (
    <span className={cn("inline-block min-w-7 rounded-[3px] border px-1.5 py-0.5 text-center font-mono text-xs font-semibold", sevClass[severity])}>
      {severity}
    </span>
  );
}

export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded border border-line-2 bg-raised px-2 py-0.5 font-mono text-[12.5px]", className)}>
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-line-2 bg-surface px-1.5 text-[11.5px] text-fg-3">{children}</kbd>;
}
