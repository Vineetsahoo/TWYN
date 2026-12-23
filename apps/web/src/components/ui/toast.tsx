import { create } from "zustand";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Tone } from "@/lib/types";

interface ToastItem {
  id: number;
  text: string;
  tone: Tone;
}
let n = 0;
const useToasts = create<{ items: ToastItem[] }>(() => ({ items: [] }));

const dismiss = (id: number) => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) }));

export function toast(text: string, tone: Tone = "mute") {
  const id = ++n;
  useToasts.setState((s) => ({ items: [{ id, text, tone }, ...s.items].slice(0, 4) }));
  setTimeout(() => dismiss(id), tone === "crit" ? 7000 : 4200);
}

const ICON: Record<Tone, [typeof Info, string]> = {
  ok: [CheckCircle2, "text-ok"],
  warn: [AlertTriangle, "text-warn"],
  crit: [XCircle, "text-crit"],
  info: [Info, "text-info"],
  mute: [Info, "text-fg-3"],
};

export function Toaster() {
  const items = useToasts((s) => s.items);
  return (
    <div aria-live="polite" className="fixed right-4 bottom-4 z-[60] flex w-[min(380px,calc(100vw-32px))] flex-col gap-2">
      {items.map((t) => {
        const [Icon, cls] = ICON[t.tone];
        return (
          <div
            key={t.id}
            role={t.tone === "crit" ? "alert" : "status"}
            className="flex animate-toast-in items-start gap-2.5 rounded-xl border border-line-2 bg-surface py-3 pr-2.5 pl-3.5 text-[13.5px] shadow-float"
          >
            <Icon className={cn("mt-px size-4 shrink-0", cls)} />
            <span className="flex-1">{t.text}</span>
            <button onClick={() => dismiss(t.id)} aria-label="Dismiss" className="-mt-0.5 rounded p-0.5 text-fg-3 hover:bg-raised hover:text-fg">
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
