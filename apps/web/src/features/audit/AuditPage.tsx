import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/chip";
import { Empty, Panel, PanelBody, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { api } from "@/lib/api";
import type { AuditEntityType } from "@/lib/types";
import { cn, downloadBlob } from "@/lib/utils";

const TYPES: ("all" | AuditEntityType)[] = ["all", "incident", "proposal", "dry_run", "decision", "promotion", "policy_change"];
const PAGE = 25;
const actorName = (a: string | { userId: string }) => (typeof a === "string" ? a : a.userId);
const elevated = (action: string) => /override/.test(action);

export function AuditPage() {
  const [type, setType] = useState<(typeof TYPES)[number]>("all");
  const [page, setPage] = useState(1);
  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: ["audit", type, page],
    queryFn: () => api.audit.list({ entityType: type === "all" ? undefined : type, page, pageSize: PAGE }),
    placeholderData: keepPreviousData,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  const exportAs = async (format: "json" | "csv") => {
    try {
      const blob = await api.audit.export(format, type === "all" ? undefined : type);
      downloadBlob(blob, `twyn-audit-${new Date().toISOString().slice(0, 10)}.${format}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Export failed", "crit");
    }
  };

  return (
    <>
      <PageHeader
        title="Audit trail"
        description="Append-only record of every incident, decision, promotion and policy change."
        actions={
          <>
            <Button onClick={() => exportAs("csv")}>
              <Download />
              Export CSV
            </Button>
            <Button onClick={() => exportAs("json")}>
              <Download />
              Export JSON
            </Button>
          </>
        }
      />
      {error && <QueryError error={error} />}
      <Panel>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3" role="toolbar" aria-label="Entity type">
          {TYPES.map((t) => (
            <button
              key={t}
              aria-pressed={type === t}
              onClick={() => {
                setType(t);
                setPage(1);
              }}
              className={cn("h-[30px] rounded-full border border-line px-2.5 text-[13px] text-fg-2 pointer-coarse:h-11", type === t && "border-accent bg-accent text-accent-fg")}
            >
              {t === "all" ? "All" : t.replace("_", " ")}
            </button>
          ))}
          {data && <span className="ml-auto font-mono text-[13px] text-fg-3">{data.total} entries</span>}
        </div>
        {isLoading ? (
          <PanelBody>
            <Skeleton className="h-64 w-full" />
          </PanelBody>
        ) : !data?.items.length ? (
          <Empty>No entries.</Empty>
        ) : (
          <div className={cn(isFetching && "opacity-70")}>
            {data.items.map((a) => (
              <details key={a.id} className="group border-b border-line last:border-b-0">
                <summary className="grid cursor-pointer list-none grid-cols-[18px_120px_minmax(0,1fr)_minmax(0,160px)_auto] items-center gap-3 px-4 py-3 hover:bg-raised max-sm:grid-cols-[18px_minmax(0,1fr)_auto] [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-4 text-fg-3 transition-transform group-open:rotate-90" />
                  <span className="font-mono text-[13px] text-fg-3 max-sm:hidden">{new Date(a.timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                  <span className="min-w-0">
                    <span className={cn("font-mono", elevated(a.action) && "text-warn")}>{a.action}</span>{" "}
                    <span className="font-mono text-[13px] text-fg-3">{a.entityId}</span>
                  </span>
                  <span className="truncate text-[13px] text-fg-2 max-sm:hidden">{actorName(a.actor)}</span>
                  <Tag className="justify-self-end">{a.entityType.replace("_", " ")}</Tag>
                </summary>
                <div className="grid grid-cols-2 gap-2.5 px-4 pb-3.5 max-sm:grid-cols-1">
                  {(["before", "after"] as const).map((k) => (
                    <div key={k}>
                      <div className="mb-1.5 text-[13px] font-medium text-fg-3">{k === "before" ? "Before" : "After"}</div>
                      <pre className="max-h-72 overflow-auto rounded-md border border-line bg-raised px-3.5 py-3 text-[12.5px] leading-relaxed">
                        {a[k] ? JSON.stringify(a[k], null, 2) : "—"}
                      </pre>
                    </div>
                  ))}
                </div>
              </details>
            ))}
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
            <span className="mr-2 font-mono text-[13px] text-fg-3">
              page {page} of {pages}
            </span>
            <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </div>
        )}
      </Panel>
    </>
  );
}
