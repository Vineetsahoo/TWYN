/**
 * Two pictures of one cluster (production or its twin):
 * - MeshView: services as a connected graph, with traffic between them and the outside systems
 *   they call. In the twin those outside systems are stubs, so the picture shows the boundary.
 * - ClusterMap: the control plane, its worker nodes and the pods on each node.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip, SeverityTag } from "@/components/ui/chip";
import { Empty } from "@/components/ui/panel";
import type { ClusterSnapshot, Env, Pod } from "@/features/cluster/data";
import { can, useAuth } from "@/lib/stores/auth";
import type { Tone } from "@/lib/types";
import { cn, plural } from "@/lib/utils";

/* ── Shared ───────────────────────────────────────────────────────── */

const RANK: Record<Tone, number> = { crit: 0, info: 1, warn: 2, mute: 3, ok: 4 };
const worstOf = (pods: Pod[]) => pods.reduce<Tone>((w, p) => (RANK[p.tone] < RANK[w] ? p.tone : w), "ok");

const STROKE: Record<Tone, string> = { ok: "var(--line-2)", mute: "var(--line-2)", warn: "var(--warn)", crit: "var(--crit)", info: "var(--twin)" };
const FILL: Record<Tone, string> = { ok: "var(--fg-3)", mute: "var(--fg-3)", warn: "var(--warn)", crit: "var(--crit)", info: "var(--twin)" };
const TONE_TEXT: Record<Tone, string> = { ok: "Healthy", mute: "Healthy", warn: "Degraded", crit: "Crashing", info: "Fix being tested" };

/* ── Service mesh ─────────────────────────────────────────────────── */

/** Who calls whom, as the service mesh routes it. Services not listed here still appear, unconnected. */
export const CALLS: Record<string, string[]> = {
  "api-gateway": ["order-gateway", "user-auth-service", "search-indexer", "analytics-collector"],
  "order-gateway": ["payment-service", "inventory-service", "user-auth-service", "notification-worker"],
  "payment-service": ["billing-service", "ext:payments"],
  "billing-service": ["email-dispatcher", "ext:db"],
  "notification-worker": ["email-dispatcher"],
  "search-indexer": ["inventory-service"],
  "inventory-service": ["ext:db"],
  "user-auth-service": ["ext:db"],
  "email-dispatcher": ["ext:email"],
};

/** Outside systems: real in production, replaced by stubs inside the twin. */
const EXTERNAL: Record<string, Record<Env, string>> = {
  "ext:traffic": { prod: "Customer traffic", twin: "Mirrored traffic" },
  "ext:payments": { prod: "Payment provider", twin: "Payment stub" },
  "ext:email": { prod: "Email provider", twin: "Email sink" },
  "ext:db": { prod: "Orders database", twin: "Masked replica" },
};

interface MeshNode {
  id: string;
  label: string;
  external: boolean;
  pods: Pod[];
  tone: Tone;
  layer: number;
  x: number;
  y: number;
}

function buildMesh(snap: ClusterSnapshot) {
  const services = snap.deployments.map((d) => d.name);
  const known = new Set(services);
  const edges: [string, string][] = [["ext:traffic", "api-gateway"]];
  for (const [from, tos] of Object.entries(CALLS)) if (known.has(from)) for (const to of tos) if (known.has(to) || to.startsWith("ext:")) edges.push([from, to]);
  const ids = [...new Set(["ext:traffic", ...services, ...edges.flat()])].filter((id) => id !== "ext:traffic" || known.has("api-gateway"));

  // Layer = longest path from the entry point; external sinks go in the last column.
  const layer = new Map<string, number>(ids.map((id) => [id, id === "ext:traffic" ? 0 : 1]));
  for (let pass = 0; pass < ids.length; pass++)
    for (const [a, b] of edges) if (!b.startsWith("ext:")) layer.set(b, Math.max(layer.get(b)!, layer.get(a)! + 1));
  const last = Math.max(...[...layer.entries()].filter(([id]) => !id.startsWith("ext:")).map(([, l]) => l)) + 1;
  for (const id of ids) if (id.startsWith("ext:") && id !== "ext:traffic") layer.set(id, last);

  const columns = new Map<number, string[]>();
  for (const id of ids) columns.set(layer.get(id)!, [...(columns.get(layer.get(id)!) ?? []), id]);
  // Top to bottom: one row per layer, so the graph keeps its full size in a wide panel.
  const widest = Math.max(...[...columns.values()].map((c) => c.length));
  const W = Math.max(760, widest * 190);
  const rowH = 92;
  const H = (last + 1) * rowH + 24;

  const nodes: MeshNode[] = ids.map((id) => {
    const l = layer.get(id)!;
    const col = columns.get(l)!;
    const i = col.indexOf(id);
    const pods = snap.pods.filter((p) => p.deployment === id);
    const external = id.startsWith("ext:");
    return {
      id,
      label: external ? EXTERNAL[id][snap.env] : id,
      external,
      pods,
      tone: external ? "ok" : worstOf(pods),
      layer: l,
      x: W / 2 + (i - (col.length - 1) / 2) * 190,
      y: 46 + l * rowH,
    };
  });
  return { nodes, edges, W, H };
}

export function MeshView({ snap }: { snap: ClusterSnapshot }) {
  const { nodes, edges, W, H } = useMemo(() => buildMesh(snap), [snap]);
  const [hover, setHover] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const focus = hover ?? picked;
  const linked = (id: string) => !focus || id === focus || edges.some(([a, b]) => (a === focus && b === id) || (b === focus && a === id));
  const twin = snap.env === "twin";
  const sel = picked ? byId.get(picked) : undefined;

  if (!snap.deployments.length) return <Empty>No workloads reported by {snap.name}.</Empty>;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_300px] max-[1100px]:grid-cols-1">
      <div className="relative overflow-x-auto border-r border-line max-[1100px]:border-r-0 max-[1100px]:border-b">
        <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto block h-auto w-full max-w-[1000px] min-w-[640px]" role="img" aria-label={`Service mesh of ${snap.name}: ${plural(nodes.filter((n) => !n.external).length, "service")} and the traffic between them`}>
          <defs>
            <marker id="mesh-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L8 4 L0 8 z" fill="var(--line-2)" />
            </marker>
          </defs>
          {edges.map(([a, b], i) => {
            const s = byId.get(a);
            const t = byId.get(b);
            if (!s || !t) return null;
            const tone = RANK[t.tone] < RANK[s.tone] ? t.tone : s.tone;
            const hot = tone !== "ok" && tone !== "mute";
            const on = !focus || a === focus || b === focus;
            const dy = (t.y - s.y) / 2;
            const d = `M${s.x} ${s.y + 24} C${s.x} ${s.y + 24 + dy}, ${t.x} ${t.y - 26 - dy}, ${t.x} ${t.y - 27}`;
            return (
              <g key={`${a}-${b}`} className="transition-opacity duration-200" opacity={on ? 1 : 0.15}>
                <path d={d} fill="none" stroke={hot ? STROKE[tone] : "var(--line-2)"} strokeWidth={hot ? 1.8 : 1.3} markerEnd="url(#mesh-arrow)" strokeDasharray={t.external && twin ? "5 4" : undefined} />
                {/* Traffic: dashes that flow along the edge */}
                <path
                  d={d}
                  fill="none"
                  stroke={hot ? STROKE[tone] : twin ? "var(--twin)" : "var(--fg-2)"}
                  strokeOpacity={0.65}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeDasharray="2 22"
                  className="animate-[mesh-flow_1.6s_linear_infinite]"
                  style={{ animationDelay: `${(i % 7) * -0.23}s` }}
                />
              </g>
            );
          })}
          {nodes.map((n, i) => {
            const on = linked(n.id);
            const ready = n.pods.filter((p) => p.tone !== "crit").length;
            return (
              <g
                key={n.id}
                transform={`translate(${n.x} ${n.y})`}
                className="cursor-pointer transition-opacity duration-200 outline-none"
                opacity={on ? 1 : 0.3}
                tabIndex={n.external ? -1 : 0}
                role={n.external ? undefined : "button"}
                aria-label={n.external ? undefined : `${n.label}, ${TONE_TEXT[n.tone]}, ${ready} of ${n.pods.length} pods ready`}
                aria-pressed={n.external ? undefined : picked === n.id}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(n.id)}
                onBlur={() => setHover(null)}
                onClick={() => !n.external && setPicked(picked === n.id ? null : n.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !n.external && (e.preventDefault(), setPicked(picked === n.id ? null : n.id))}
              >
                <g className="animate-[node-in_420ms_var(--ease-out-soft)_both]" style={{ animationDelay: `${n.layer * 70 + i * 12}ms` }}>
                  {n.tone === "info" && <rect x={-80} y={-28} width={160} height={56} rx={15} fill="none" stroke="var(--twin)" strokeOpacity={0.5} className="animate-pulse-soft" />}
                  <rect
                    x={-76}
                    y={-24}
                    width={152}
                    height={48}
                    rx={12}
                    fill={n.external ? "var(--bg)" : "var(--surface)"}
                    stroke={picked === n.id ? "var(--fg)" : n.external ? (twin ? "var(--twin)" : "var(--line-2)") : STROKE[n.tone]}
                    strokeWidth={picked === n.id ? 2 : n.tone !== "ok" ? 1.8 : 1.2}
                    strokeDasharray={n.external && twin ? "4 3" : undefined}
                  />
                  <text y={n.external ? 4.5 : -2} textAnchor="middle" fontSize={13} fontWeight={600} fill={n.external && twin ? "var(--twin)" : "var(--fg)"}>
                    {n.label.length > 21 ? n.label.slice(0, 20) + "…" : n.label}
                  </text>
                  {!n.external && (
                    <g transform={`translate(${-((Math.min(10, n.pods.length) - 1) * 9) / 2} 12)`}>
                      {n.pods.slice(0, 10).map((p, k) => (
                        <circle key={p.name} cx={k * 9} cy={0} r={3} fill={FILL[p.tone]} fillOpacity={p.tone === "ok" ? 0.45 : 1} />
                      ))}
                    </g>
                  )}
                </g>
              </g>
            );
          })}
        </svg>
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-4 py-2.5 text-[12.5px] text-fg-3">
          <span>Arrows show which service calls which.</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-crit" /> Crashing</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-warn" /> Degraded</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-twin" /> Fix being tested</span>
          {twin && <span className="flex items-center gap-1.5"><i className="h-0 w-4 border-t border-dashed border-twin" /> Stub: nothing leaves the twin</span>}
        </div>
      </div>
      <Inspector snap={snap} service={sel} onClose={() => setPicked(null)} edges={edges} />
    </div>
  );
}

function Inspector({ snap, service, onClose, edges }: { snap: ClusterSnapshot; service?: MeshNode; onClose: () => void; edges: [string, string][] }) {
  const { user } = useAuth();
  if (!service)
    return (
      <div className="p-5 text-[13.5px] text-fg-2">
        <h4 className="mb-1 font-semibold text-fg">{snap.env === "twin" ? "Inside the twin" : "Inside production"}</h4>
        <p>
          {snap.env === "twin"
            ? "The same services as production, fed with mirrored traffic. Calls that would leave the cluster go to stubs instead."
            : "Live services and the outside systems they depend on."}
        </p>
        <p className="mt-3 text-fg-3">Hover a service to trace its connections. Select one for details.</p>
      </div>
    );
  const incident = service.pods.find((p) => p.incident)?.incident;
  const calls = edges.filter(([a]) => a === service.id).map(([, b]) => (b.startsWith("ext:") ? EXTERNAL[b][snap.env] : b));
  const callers = edges.filter(([, b]) => b === service.id).map(([a]) => (a.startsWith("ext:") ? EXTERNAL[a][snap.env] : a));
  const ready = service.pods.filter((p) => p.tone !== "crit").length;
  return (
    <div key={service.id} className="animate-reveal p-5 text-[13.5px]">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-[15px] font-semibold">{service.label}</h4>
          <div className="mt-0.5 text-fg-3">
            {ready}/{service.pods.length} pods ready
          </div>
        </div>
        <button onClick={onClose} aria-label="Close details" className="rounded p-1 text-fg-3 hover:bg-raised hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Chip tone={service.tone === "ok" ? "ok" : service.tone}>{TONE_TEXT[service.tone]}</Chip>
        {snap.drift[service.id] && <Chip tone="mute">Differs from production</Chip>}
      </div>
      <dl className="mt-4 space-y-2.5">
        <div>
          <dt className="text-[12.5px] text-fg-3">Called by</dt>
          <dd>{callers.join(", ") || "Nothing in the mesh"}</dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-fg-3">Calls</dt>
          <dd>{calls.join(", ") || "Nothing downstream"}</dd>
        </div>
      </dl>
      <div className="mt-4 space-y-1">
        {service.pods.slice(0, 6).map((p) => (
          <div key={p.name} className="flex items-center gap-2 text-[12.5px]">
            <i className="size-2 shrink-0 rounded-full" style={{ background: FILL[p.tone], opacity: p.tone === "ok" ? 0.45 : 1 }} />
            <span className="truncate font-mono text-[11.5px] text-fg-2">{p.name}</span>
            <span className="ml-auto shrink-0 text-fg-3">{p.node}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {incident && (
          <Button size="sm" asChild>
            <Link to={`/incidents/${incident.id}`}>
              <SeverityTag severity={incident.severity} /> Incident {incident.id}
              <ArrowRight />
            </Link>
          </Button>
        )}
        {can.admin(user) && (
          <Button size="sm" variant="ghost" asChild>
            <Link to={`/cluster?${snap.env === "twin" ? "env=twin" : `deploy=${service.id}`}`}>Open in cluster explorer</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Cluster map ──────────────────────────────────────────────────── */

export function ClusterMap({ snap }: { snap: ClusterSnapshot }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [hoverNode, setHoverNode] = useState<string | null>(null);
  const W = 900;
  const H = 600;
  const cx = W / 2;
  const nodes = snap.nodes;
  const R = Math.min(190, 120 + nodes.length * 14);
  // An odd ring has a node on top and none at the bottom: move the centre down to balance it.
  const cy = H / 2 + 16 + (nodes.length % 2 ? R * 0.22 : 0);
  const twin = snap.env === "twin";
  const pod = snap.pods.find((p) => p.name === picked);
  const deployments = [...new Set(snap.pods.map((p) => p.deployment))];

  if (!nodes.length) return <Empty>{snap.name} reports no nodes.</Empty>;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_300px] max-[1100px]:grid-cols-1">
      <div className="overflow-x-auto border-r border-line max-[1100px]:border-r-0 max-[1100px]:border-b">
        <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto block h-auto w-full max-w-[920px] min-w-[600px]" role="img" aria-label={`${snap.name}: control plane, ${plural(nodes.length, "node")} and ${plural(snap.pods.length, "pod")}`}>
          {/* Isolation boundary */}
          <rect x={14} y={14} width={W - 28} height={H - 28} rx={28} fill="none" stroke={twin ? "var(--twin)" : "var(--line)"} strokeDasharray={twin ? "6 6" : undefined} strokeOpacity={twin ? 0.6 : 1} />
          <text x={36} y={44} fontSize={13.5} fontWeight={600} fill={twin ? "var(--twin)" : "var(--fg-3)"}>
            {twin ? `${snap.name}: isolated network, no route to production` : `${snap.name}: production network`}
          </text>

          {nodes.map((n, i) => {
            const a = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
            const x = cx + Math.cos(a) * R * 1.5;
            const y = cy + Math.sin(a) * R;
            const pods = snap.pods.filter((p) => p.node === n.name);
            const tone = n.ready ? worstOf(pods) : "crit";
            const on = !hoverNode || hoverNode === n.name;
            const ring = 42 + Math.min(pods.length, 14) * 2;
            return (
              <g key={n.name} className="transition-opacity duration-200" opacity={on ? 1 : 0.35} onMouseEnter={() => setHoverNode(n.name)} onMouseLeave={() => setHoverNode(null)}>
                <line x1={cx} y1={cy} x2={x} y2={y} stroke={n.ready ? "var(--line-2)" : "var(--crit)"} strokeWidth={1.3} strokeDasharray={n.ready ? undefined : "4 4"} />
                <line x1={cx} y1={cy} x2={x} y2={y} stroke={twin ? "var(--twin)" : "var(--fg-2)"} strokeOpacity={0.5} strokeWidth={2} strokeLinecap="round" strokeDasharray="2 26" className="animate-[mesh-flow_2.4s_linear_infinite]" />
                <g transform={`translate(${x} ${y})`}>
                  <g className="animate-[node-in_480ms_var(--ease-out-soft)_both]" style={{ animationDelay: `${120 + i * 60}ms` }}>
                    <circle r={ring} fill="var(--bg)" stroke="var(--line)" />
                    <rect x={-24} y={-13} width={48} height={26} rx={7} fill="var(--surface)" stroke={STROKE[tone]} strokeWidth={tone === "ok" ? 1.2 : 1.8} />
                    <text y={4} textAnchor="middle" fontSize={10.5} fontWeight={600} fill="var(--fg)">
                      {n.ready ? "Ready" : "Down"}
                    </text>
                    <text y={ring + 18} textAnchor="middle" fontSize={12.5} fill="var(--fg-2)" className="font-mono">
                      {n.name}
                    </text>
                    {pods.map((p, k) => {
                      const pa = (k / Math.max(1, pods.length)) * Math.PI * 2 - Math.PI / 2;
                      const pr = ring - 11;
                      return (
                        <circle
                          key={p.name}
                          cx={Math.cos(pa) * pr}
                          cy={Math.sin(pa) * pr}
                          r={picked === p.name ? 8 : 6.5}
                          fill={FILL[p.tone]}
                          fillOpacity={p.tone === "ok" ? 0.5 : 1}
                          stroke={picked === p.name ? "var(--fg)" : "var(--surface)"}
                          strokeWidth={picked === p.name ? 2 : 1.5}
                          className={cn("cursor-pointer outline-none transition-[r] duration-150", p.tone === "info" && "animate-pulse-soft")}
                          tabIndex={0}
                          role="button"
                          aria-label={`${p.name}, ${p.status}`}
                          onClick={() => setPicked(picked === p.name ? null : p.name)}
                          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setPicked(picked === p.name ? null : p.name))}
                        >
                          <title>{`${p.deployment}: ${p.status}`}</title>
                        </circle>
                      );
                    })}
                  </g>
                </g>
              </g>
            );
          })}

          {/* Control plane */}
          <g transform={`translate(${cx} ${cy})`} className="animate-[node-in_420ms_var(--ease-out-soft)_both]">
            <circle r={46} fill={twin ? "var(--twin-soft)" : "var(--raised)"} stroke={twin ? "var(--twin)" : "var(--fg-2)"} strokeWidth={1.5} />
            <text y={-3} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--fg)">
              Control plane
            </text>
            <text y={13} textAnchor="middle" fontSize={11} fill="var(--fg-3)">
              {plural(nodes.length, "node")}
            </text>
          </g>
        </svg>
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-4 py-2.5 text-[12.5px] text-fg-3">
          <span>Each ring is a worker node; dots are its pods.</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-fg-3/50" /> Running</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-warn" /> Degraded</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-crit" /> Crashing</span>
          <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-twin" /> Fix being tested</span>
        </div>
      </div>

      {pod ? (
        <div key={pod.name} className="animate-reveal p-5 text-[13.5px]">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <h4 className="text-[15px] font-semibold">{pod.deployment}</h4>
              <div className="mt-0.5 truncate font-mono text-[11.5px] text-fg-3" title={pod.name}>
                {pod.name}
              </div>
            </div>
            <button onClick={() => setPicked(null)} aria-label="Close details" className="rounded p-1 text-fg-3 hover:bg-raised hover:text-fg">
              <X className="size-4" />
            </button>
          </div>
          <div className="mt-3">
            <Chip tone={pod.tone === "ok" ? "ok" : pod.tone}>{pod.status}</Chip>
          </div>
          <dl className="mt-4 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2">
            {(
              [
                ["Node", pod.node],
                ["Namespace", pod.namespace],
                ["Version", pod.image],
                ["Restarts", String(pod.restarts)],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-fg-3">{k}</dt>
                <dd className={cn(k === "Restarts" && pod.restarts > 5 && "font-semibold text-crit")}>{v}</dd>
              </div>
            ))}
          </dl>
          {pod.incident && (
            <Button size="sm" asChild className="mt-4">
              <Link to={`/incidents/${pod.incident.id}`}>
                Incident {pod.incident.id}
                <ArrowRight />
              </Link>
            </Button>
          )}
        </div>
      ) : (
        <div className="p-5 text-[13.5px] text-fg-2">
          <h4 className="mb-1 font-semibold text-fg">{snap.name}</h4>
          <p>
            {plural(nodes.filter((n) => n.ready).length, "node")} ready, {plural(snap.pods.length, "pod")} across {plural(deployments.length, "workload")}.
          </p>
          <p className="mt-3 text-fg-3">Select a pod for details. Hover a node to isolate it.</p>
        </div>
      )}
    </div>
  );
}
