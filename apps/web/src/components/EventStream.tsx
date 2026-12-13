import { Dot, toneClass } from "@/components/ui/chip";
import { Empty, Panel, PanelHeader } from "@/components/ui/panel";
import { describeEvent } from "@/lib/events";
import { useEvents } from "@/lib/stores/events";
import { clock, cn } from "@/lib/utils";

export function EventStream() {
  const { events, connected } = useEvents();
  return (
    <Panel>
      <PanelHeader title="Event stream">
        <span className="flex items-center gap-1.5 font-mono text-[13px] text-fg-2">
          <Dot tone={connected ? "ok" : "crit"} pulse={connected} />
          ws/live
        </span>
      </PanelHeader>
      <div className="max-h-[292px] overflow-auto py-1 font-mono text-[13px] leading-[1.85]" aria-live="polite">
        {events.length === 0 ? (
          <Empty>{connected ? "Waiting for events…" : "Live feed disconnected. Retrying…"}</Empty>
        ) : (
          events.slice(0, 40).map((e) => {
            const d = describeEvent(e);
            return (
              <div key={e.id} className="flex gap-3 px-4 whitespace-nowrap">
                <span className="text-fg-3">{clock(e.at)}</span>
                <span className={d.tone === "mute" ? "text-fg-2" : toneClass(d.tone)}>{e.type}</span>
                <span className={cn("truncate")}>{d.text}</span>
              </div>
            );
          })
        )}
      </div>
    </Panel>
  );
}
