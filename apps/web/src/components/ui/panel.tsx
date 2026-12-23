import { cn } from "@/lib/utils";

export function Panel({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <section className={cn("rounded-xl border border-line bg-surface shadow-card", className)} {...props} />;
}

export function PanelHeader({
  title,
  children,
  className,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-12 flex-wrap items-center gap-2.5 border-b border-line px-4 py-2.5", className)}>
      <h3 className="text-[14.5px] font-semibold tracking-[-0.005em]">{title}</h3>
      {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function PanelBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-4", className)} {...props} />;
}

export function Kpi({ label, value, detail, valueClass }: { label: string; value: React.ReactNode; detail?: React.ReactNode; valueClass?: string }) {
  return (
    <Panel className="p-4">
      <div className="text-[13px] font-medium text-fg-3">{label}</div>
      <div className={cn("mt-1.5 text-[34px] leading-tight font-semibold tracking-[-0.02em] max-sm:text-[26px]", valueClass)}>{value}</div>
      {detail && <div className="mt-1 text-[13px] text-fg-3">{detail}</div>}
    </Panel>
  );
}

export function Empty({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("px-4 py-10 text-center text-[13.5px] text-fg-3", className)}>{children}</div>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("relative overflow-hidden rounded-md bg-raised after:absolute after:inset-0 after:animate-[sweep_1.4s_ease-in-out_infinite] after:bg-gradient-to-r after:from-transparent after:via-surface/60 after:to-transparent", className)} />;
}
