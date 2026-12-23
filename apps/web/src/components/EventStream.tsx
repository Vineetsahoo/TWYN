import { Dot, toneClass } from "@/components/ui/chip";
import { Empty, Panel, PanelHeader } from "@/components/ui/panel";
import { describeEvent } from "@/lib/events";
import { useEvents } from "@/lib/stores/events";
import { clock, cn } from "@/lib/utils";

/** "dry_run.completed" → "Dry-run completed". */
const eventLabel = (t: string) => {
  const s = t.replace("dry_run", "dry-run").replace(/[._]/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function EventStream() {
  const { events, connected } = useEvents();
  return (
    <Panel>
      <PanelHeader title="Live activity">
        <span className="flex items-center gap-1.5 text-[13px] text-fg-2">
          <Dot tone={connected ? "ok" : "warn"} pulse={connected} />
          {connected ? "Streaming" : "Paused"}
        </span>
      </PanelHeader>
      <div className="max-h-[292px] overflow-auto py-1.5 text-[13px] leading-[1.9]" aria-live="polite">
        {events.length === 0 ? (
          <Empty>{connected ? "Listening. New events appear here as they happen." : "Live updates are paused. Reconnecting…"}</Empty>
        ) : (
          events.slice(0, 40).map((e) => {
            const d = describeEvent(e);
            return (
              <div key={e.id} className="flex animate-reveal gap-3 px-4 whitespace-nowrap">
                <span className="text-fg-3">{clock(e.at)}</span>
                <span className={cn("font-medium", d.tone === "mute" ? "text-fg-2" : toneClass(d.tone))}>{eventLabel(e.type)}</span>
                <span className={cn("truncate")}>{d.text}</span>
              </div>
            );
          })
        )}
      </div>
    </Panel>
  );
}
