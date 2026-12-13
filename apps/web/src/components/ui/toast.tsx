import { create } from "zustand";
import { cn } from "@/lib/utils";
import type { Tone } from "@/lib/types";

interface ToastItem {
  id: number;
  text: string;
  tone: Tone;
}
let n = 0;
const useToasts = create<{ items: ToastItem[] }>(() => ({ items: [] }));

export function toast(text: string, tone: Tone = "mute") {
  const id = ++n;
  useToasts.setState((s) => ({ items: [{ id, text, tone }, ...s.items].slice(0, 4) }));
  setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), 4200);
}

const bar: Record<Tone, string> = { ok: "border-l-ok", warn: "border-l-warn", crit: "border-l-crit", info: "border-l-info", mute: "border-l-fg-3" };

export function Toaster() {
  const items = useToasts((s) => s.items);
  return (
    <div aria-live="polite" className="fixed right-4 bottom-4 z-[60] flex w-[min(360px,calc(100vw-32px))] flex-col gap-2">
      {items.map((t) => (
        <div key={t.id} className={cn("rounded-md border border-l-[3px] border-line-2 bg-surface px-3.5 py-2.5 text-[13.5px] shadow-float", bar[t.tone])}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
