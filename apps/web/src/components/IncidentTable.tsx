import { useNavigate } from "react-router-dom";
import { SeverityTag } from "@/components/ui/chip";
import { Empty } from "@/components/ui/panel";
import { StatusChip } from "@/components/status";
import type { Incident } from "@/lib/types";
import { agoText } from "@/lib/utils";

/** Incident rows; on narrow screens each row stacks into labelled lines. */
export function IncidentTable({ incidents, showCause = true }: { incidents: Incident[]; showCause?: boolean }) {
  const navigate = useNavigate();
  if (!incidents.length) return <Empty>No incidents match.</Empty>;
  const cols = ["Incident", "Severity", "Service", ...(showCause ? ["Root cause"] : []), "Status", "Opened"];
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead className="max-sm:hidden">
          <tr>
            {cols.map((c) => (
              <th key={c} className="border-b border-line bg-bg/60 px-4 py-2.5 text-left text-[12.5px] font-medium whitespace-nowrap text-fg-3">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {incidents.map((i) => {
            const go = () => navigate(`/incidents/${i.id}`);
            const cell = "border-b border-line px-4 py-2.5 align-middle max-sm:flex max-sm:gap-3 max-sm:border-0 max-sm:py-0.5 max-sm:before:w-20 max-sm:before:shrink-0 max-sm:before:text-fg-3 max-sm:before:content-[attr(data-label)]";
            return (
              <tr
                key={i.id}
                tabIndex={0}
                onClick={go}
                onKeyDown={(e) => e.key === "Enter" && go()}
                className="cursor-pointer transition-colors hover:bg-raised/60 max-sm:flex max-sm:flex-col max-sm:border-b max-sm:border-line max-sm:py-2.5 [&:last-child>td]:border-b-0"
              >
                <td data-label="Incident" className={`${cell} font-mono text-[13px] whitespace-nowrap text-fg-2`}>{i.id}</td>
                <td data-label="Severity" className={cell}><SeverityTag severity={i.severity} /></td>
                <td data-label="Service" className={`${cell} font-medium`}>{i.service}</td>
                {showCause && (
                  <td data-label="Cause" className={cell}>
                    <div className="max-w-[46ch] truncate text-[13px] text-fg-2">{i.diagnosis?.rootCause ?? <span className="text-fg-3">Still diagnosing…</span>}</div>
                  </td>
                )}
                <td data-label="Status" className={cell}><StatusChip status={i.status} /></td>
                <td data-label="Opened" className={`${cell} whitespace-nowrap text-fg-2`}>{agoText(i.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
