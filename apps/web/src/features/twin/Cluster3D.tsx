/**
 * A 3D model of one cluster, drawn as a connected mesh (white nodes, grey links) on a 2D canvas.
 *
 * Layers, top to bottom, follow how a request moves through Kubernetes:
 *   incoming traffic → services (ring) → pods (ring), with the control plane at the centre wired
 *   to every worker node, and each node wired to the pods it runs.
 * Dots travel along the links to show the flow. Drag to rotate, scroll or pinch to zoom, hover to
 * trace a node's links, select one for details. Opens full screen for review.
 * No WebGL: points are rotated and projected by hand, so it runs anywhere a canvas does.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { ArrowRight, Maximize2, Minimize2, Pause, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import type { ClusterSnapshot, Pod } from "@/features/cluster/data";
import { CALLS } from "@/features/twin/Topology";
import { OPEN_STATUSES, STATUS } from "@/components/status";
import type { Incident, Tone } from "@/lib/types";
import { cn, plural } from "@/lib/utils";

type Kind = "traffic" | "service" | "control" | "node" | "pod";

interface N3 {
  id: string;
  label: string;
  kind: Kind;
  x: number;
  y: number;
  z: number;
  r: number;
  tone: Tone;
  pods?: Pod[];
  pod?: Pod;
}
interface E3 {
  a: number;
  b: number;
  /** Request traffic (animated dots) or control links (static). */
  flow: boolean;
  /** The flat cluster network: every node reaches every other node. */
  net?: boolean;
  /** On the path of a defect: drawn red and cut in the middle, and traffic stops at the cut. */
  broken?: boolean;
}

/** Where something has gone wrong: a service with an open incident or failing pods, or a fix that failed. */
export interface Defect {
  service: string;
  node: number;
  kind: "error" | "pipeline";
  tone: "crit" | "warn";
  title: string;
  detail: string;
  incident?: Incident;
}

const RANK: Record<Tone, number> = { crit: 0, info: 1, warn: 2, mute: 3, ok: 4 };
const worstOf = (pods: Pod[]) => pods.reduce<Tone>((w, p) => (RANK[p.tone] < RANK[w] ? p.tone : w), "ok");
const KIND_LABEL: Record<Kind, string> = { traffic: "Entry point", service: "Service", control: "Control plane", node: "Worker node", pod: "Pod" };
const TONE_TEXT: Record<Tone, string> = { ok: "Healthy", mute: "Healthy", warn: "Degraded", crit: "Crashing", info: "Fix being tested" };

function buildModel(snap: ClusterSnapshot, incidents: Incident[]) {
  const nodes: N3[] = [];
  const edges: E3[] = [];
  const add = (n: N3) => nodes.push(n) - 1;
  const twin = snap.env === "twin";

  const traffic = add({ id: "traffic", label: twin ? "Mirrored traffic" : "Customer traffic", kind: "traffic", x: 0, y: 2.5, z: 0, r: 15, tone: "ok" });
  const control = add({ id: "control", label: "Control plane", kind: "control", x: 0, y: -0.05, z: 0, r: 19, tone: "ok" });

  const services = snap.deployments.map((d) => d.name);
  const svcIndex = new Map<string, number>();
  services.forEach((name, i) => {
    const a = (i / services.length) * Math.PI * 2;
    const pods = snap.pods.filter((p) => p.deployment === name);
    svcIndex.set(name, add({ id: `svc:${name}`, label: name, kind: "service", x: Math.cos(a) * 1.05, y: 0.8, z: Math.sin(a) * 1.05, r: 13, tone: worstOf(pods), pods }));
  });

  const nodeIndex = new Map<string, number>();
  const nodeAngle = new Map<string, number>();
  snap.nodes.forEach((n, i) => {
    const a = (i / snap.nodes.length) * Math.PI * 2 + 0.4;
    const pods = snap.pods.filter((p) => p.node === n.name);
    nodeAngle.set(n.name, a);
    nodeIndex.set(n.name, add({ id: `node:${n.name}`, label: n.name, kind: "node", x: Math.cos(a) * 1.45, y: -0.1, z: Math.sin(a) * 1.45, r: 14, tone: n.ready ? worstOf(pods) : "crit", pods }));
    edges.push({ a: control, b: nodeIndex.get(n.name)!, flow: false });
  });

  // Kubernetes networking is flat: every node (control plane included) can reach every other one.
  const infra = [control, ...nodeIndex.values()];
  for (let i = 0; i < infra.length; i++) for (let j = i + 1; j < infra.length; j++) if (i > 0) edges.push({ a: infra[i], b: infra[j], flow: false, net: true });

  // Pods sit below their node, fanned out around it.
  for (const [nodeName, a0] of nodeAngle) {
    const pods = snap.pods.filter((p) => p.node === nodeName);
    const spread = Math.min(1.6, (Math.PI * 2) / Math.max(1, snap.nodes.length)) * 0.85;
    pods.forEach((p, k) => {
      const a = a0 + (pods.length === 1 ? 0 : (k / (pods.length - 1) - 0.5) * spread);
      const rad = 1.7 + (k % 2) * 0.2;
      const i = add({ id: `pod:${p.name}`, label: p.deployment, kind: "pod", x: Math.cos(a) * rad, y: -0.95 - (k % 3) * 0.12, z: Math.sin(a) * rad, r: 7, tone: p.tone, pod: p });
      edges.push({ a: nodeIndex.get(nodeName)!, b: i, flow: false });
      const s = svcIndex.get(p.deployment);
      if (s != null) edges.push({ a: s, b: i, flow: true });
    });
  }

  if (svcIndex.has("api-gateway")) edges.push({ a: traffic, b: svcIndex.get("api-gateway")!, flow: true });
  else services.forEach((s) => edges.push({ a: traffic, b: svcIndex.get(s)!, flow: true }));
  for (const [from, tos] of Object.entries(CALLS))
    for (const to of tos) if (svcIndex.has(from) && svcIndex.has(to)) edges.push({ a: svcIndex.get(from)!, b: svcIndex.get(to)!, flow: true });
  // The control plane schedules every workload.
  services.forEach((s) => edges.push({ a: control, b: svcIndex.get(s)!, flow: false }));

  // Defects, worst first. An error cuts the request links into the service and out to its pods;
  // a broken pipeline (a fix that failed and was rolled back) cuts the control plane's link to it.
  const defects: Defect[] = [];
  for (const name of services) {
    const node = svcIndex.get(name)!;
    const pods = nodes[node].pods ?? [];
    const sick = pods.filter((p) => p.tone === "crit" || p.tone === "warn");
    const open = incidents.find((i) => i.service === name && OPEN_STATUSES.includes(i.status));
    const failed = incidents.find((i) => i.service === name && i.status === "failed");
    if (open || sick.length) {
      const crit = sick.some((p) => p.tone === "crit") || open?.severity === "P1" || open?.severity === "P2";
      defects.push({
        service: name,
        node,
        kind: "error",
        tone: crit ? "crit" : "warn",
        title: sick.length ? `${sick[0].status} on ${plural(sick.length, "pod")}` : (open?.diagnosis?.rootCause?.split(":")[0] ?? "Open incident"),
        detail: open ? `${open.severity} · ${STATUS[open.status][0]}${open.diagnosis?.rootCause ? ` · ${open.diagnosis.rootCause}` : ""}` : "Pods are failing health checks",
        incident: open,
      });
      for (const e of edges) {
        if (!e.flow) continue;
        if (e.b === node) e.broken = true;
        if (e.a === node && nodes[e.b].kind === "pod" && sick.includes(nodes[e.b].pod!)) e.broken = true;
      }
    }
    if (failed) {
      defects.push({ service: name, node, kind: "pipeline", tone: "crit", title: "Fix failed and was rolled back", detail: `${failed.severity} · the remediation pipeline broke at this service`, incident: failed });
      for (const e of edges) if (e.a === control && e.b === node) e.broken = true;
    }
  }
  defects.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "crit" ? -1 : 1));
  for (const d of defects) if (RANK[nodes[d.node].tone] > RANK[d.tone]) nodes[d.node].tone = d.tone;

  return { nodes, edges, defects };
}

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const NONE: Incident[] = [];

export function Cluster3D({ snap, incidents = NONE }: { snap: ClusterSnapshot; incidents?: Incident[] }) {
  const model = useMemo(() => buildModel(snap, incidents), [snap, incidents]);
  const defectAt = useMemo(() => new Map(model.defects.map((d) => [d.node, d])), [model]);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef({ yaw: 0.6, pitch: 0.62, zoom: 1, spin: true });
  const drag = useRef<{ x: number; y: number; moved: boolean; pinch?: number } | null>(null);
  const projected = useRef<{ x: number; y: number; r: number; i: number }[]>([]);
  const [hover, setHover] = useState<number | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [spinning, setSpinning] = useState(true);
  const [full, setFull] = useState(false);
  const [showPods, setShowPods] = useState(true);
  const [showFlow, setShowFlow] = useState(true);
  const [showDefects, setShowDefects] = useState(true);
  const state = useRef({ hover, picked, showPods, showFlow, showDefects });
  state.current = { hover, picked, showPods, showFlow, showDefects };
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    view.current.spin = spinning && !reduced;
  }, [spinning, reduced]);

  // Draw loop
  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    let w = 0;
    let h = 0;
    const ro = new ResizeObserver(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = cv.clientWidth;
      h = cv.clientHeight;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    ro.observe(cv);
    let colours = { fg: "#121826", line: "#9aa3b2", surface: "#fff", bg: "#f3f5f8", twin: "#5b47d6", ok: "#12805c", warn: "#a85a06", crit: "#c42b2b", fg3: "#687288" };
    let colourAt = 0;

    const frame = (t: number) => {
      const dt = Math.min(64, t - last);
      last = t;
      if (t - colourAt > 500) {
        colourAt = t;
        colours = { fg: css("--fg"), line: css("--fg-3"), surface: css("--surface"), bg: css("--bg"), twin: css("--twin"), ok: css("--ok"), warn: css("--warn"), crit: css("--crit"), fg3: css("--fg-3") };
      }
      const v = view.current;
      if (v.spin && !drag.current) v.yaw += dt * 0.00012;
      const { hover: hv, picked: pk, showPods: sp, showFlow: sf, showDefects: sd } = state.current;
      const defectNodes = new Set(model.defects.map((d) => d.node));
      const focus = hv ?? pk;
      const twin = snap.env === "twin";

      ctx.clearRect(0, 0, w, h);
      const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), spch = Math.sin(v.pitch);
      const scale = Math.min(w * 0.75, h) * 0.21 * v.zoom;
      const D = 7;
      const P = model.nodes.map((n) => {
        const x1 = n.x * cy - n.z * sy;
        const z1 = n.x * sy + n.z * cy;
        const ny = n.y - 0.4; // centre the model's height on the view
        const y2 = ny * cp - z1 * spch;
        const z2 = ny * spch + z1 * cp;
        const k = D / (D + z2);
        return { x: w / 2 + x1 * scale * k, y: h / 2 - y2 * scale * k - h * 0.02, k, z: z2 };
      });
      const visible = (i: number) => sp || model.nodes[i].kind !== "pod";
      const touches = (e: E3) => focus != null && (e.a === focus || e.b === focus);

      // Links
      ctx.lineCap = "round";
      for (const e of model.edges) {
        if (!visible(e.a) || !visible(e.b)) continue;
        const a = P[e.a], b = P[e.b];
        const depth = Math.max(0.18, Math.min(1, 1.15 - (a.z + b.z) * 0.22));
        const on = touches(e);
        if (sd && e.broken) continue; // drawn on top, below
        ctx.globalAlpha = focus != null ? (on ? 0.95 : 0.06) : depth * (e.flow ? 0.75 : e.net ? 0.55 : 0.5);
        ctx.strokeStyle = on ? (twin ? colours.twin : colours.fg) : colours.line;
        ctx.lineWidth = on ? 2 : e.flow ? 1.4 : 1;
        ctx.setLineDash(e.flow || e.net ? [] : [3, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Defect lines: red, cut in the middle with a cross, pulsing.
      if (sd) {
        const pulse = reduced ? 1 : 0.7 + 0.3 * Math.sin(t / 260);
        for (const e of model.edges) {
          if (!e.broken || !visible(e.a) || !visible(e.b)) continue;
          if (focus != null && !touches(e)) continue;
          const a = P[e.a], b = P[e.b];
          const dx = b.x - a.x, dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len, uy = dy / len;
          const mx = a.x + dx / 2, my = a.y + dy / 2;
          const gap = Math.min(9, len / 6);
          ctx.strokeStyle = colours.crit;
          ctx.lineWidth = 2.6;
          ctx.globalAlpha = pulse;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(mx - ux * gap, my - uy * gap);
          ctx.moveTo(mx + ux * gap, my + uy * gap);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          const c = 5;
          ctx.lineWidth = 2.4;
          ctx.globalAlpha = 1;
          ctx.beginPath();
          ctx.moveTo(mx - c, my - c);
          ctx.lineTo(mx + c, my + c);
          ctx.moveTo(mx + c, my - c);
          ctx.lineTo(mx - c, my + c);
          ctx.stroke();
        }
      }

      // Flow: dots travelling along request links
      if (sf) {
        const tt = reduced ? 0.5 : t / 1000;
        model.edges.forEach((e, n) => {
          if (!e.flow || !visible(e.a) || !visible(e.b)) return;
          if (focus != null && !touches(e)) return;
          const a = P[e.a], b = P[e.b];
          const cut = sd && e.broken;
          for (const off of [0, 0.5]) {
            // Traffic on a broken link reaches the cut and stops there.
            const f = cut ? ((tt * 0.45 + off + ((n * 0.137) % 1)) % 1) * 0.44 : (tt * 0.45 + off + ((n * 0.137) % 1)) % 1;
            ctx.globalAlpha = cut ? 0.9 * (1 - f / 0.44) + 0.1 : 0.85 * Math.sin(f * Math.PI);
            ctx.fillStyle = cut ? colours.crit : twin ? colours.twin : colours.fg;
            ctx.beginPath();
            ctx.arc(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, 2.2 * ((a.k + b.k) / 2), 0, Math.PI * 2);
            ctx.fill();
          }
        });
      }

      // Nodes, far to near
      const order = model.nodes.map((_, i) => i).filter(visible).sort((i, j) => P[j].z - P[i].z);
      const hits: typeof projected.current = [];
      ctx.textAlign = "center";
      for (const i of order) {
        const n = model.nodes[i];
        const p = P[i];
        const r = n.r * p.k * Math.max(0.75, Math.min(1.25, v.zoom));
        const linked = focus == null || i === focus || model.edges.some((e) => (e.a === focus && e.b === i) || (e.b === focus && e.a === i));
        ctx.globalAlpha = linked ? 1 : 0.25;
        const status = n.tone === "crit" ? colours.crit : n.tone === "warn" ? colours.warn : n.tone === "info" ? colours.twin : null;
        // halo for a fix under test
        if (n.tone === "info" && !reduced) {
          ctx.strokeStyle = colours.twin;
          ctx.lineWidth = 2;
          ctx.globalAlpha = (linked ? 0.5 : 0.15) * (0.6 + 0.4 * Math.sin(t / 300));
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = linked ? 1 : 0.25;
        }
        if (sd && defectNodes.has(i)) {
          ctx.strokeStyle = colours.crit;
          ctx.lineWidth = 2;
          ctx.globalAlpha = (linked ? 0.7 : 0.2) * (reduced ? 1 : 0.5 + 0.5 * Math.sin(t / 260));
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 6 + (reduced ? 0 : 3 * ((t / 900) % 1)), 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = linked ? 1 : 0.25;
        }
        ctx.fillStyle = n.kind === "control" ? (twin ? colours.twin : colours.fg) : status && n.kind === "pod" ? status : colours.surface;
        ctx.strokeStyle = status ?? (n.kind === "control" ? (twin ? colours.twin : colours.fg) : colours.fg);
        ctx.lineWidth = i === pk ? 4 : n.kind === "pod" ? 2 : 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (i === pk) {
          ctx.strokeStyle = twin ? colours.twin : colours.fg;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (n.kind !== "pod" || i === focus) {
          ctx.font = `${n.kind === "control" || n.kind === "traffic" ? 600 : 500} ${Math.round(12 * Math.max(0.85, Math.min(1.2, p.k)))}px ${css("--font-sans") || "sans-serif"}`;
          ctx.fillStyle = sd && defectNodes.has(i) ? colours.crit : n.kind === "traffic" && twin ? colours.twin : colours.fg;
          ctx.globalAlpha = linked ? Math.max(0.45, Math.min(1, p.k)) : 0.2;
          ctx.fillText(n.label, p.x, p.y + r + 15);
        }
        hits.push({ x: p.x, y: p.y, r: Math.max(r, 9), i });
      }
      ctx.globalAlpha = 1;
      projected.current = hits.reverse(); // nearest first for hit tests
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [model, snap.env, reduced, full]);

  // Full screen: the browser's own where allowed, a covering layer otherwise (sandboxed frames refuse it).
  useEffect(() => {
    const onChange = () => !document.fullscreenElement && setFull(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  // The full-screen layer is portalled to <body> (page animations leave a transform that would trap a
  // fixed layer), then asks the browser for real full screen; sandboxed frames refuse, and the layer stays.
  useEffect(() => {
    if (full) wrap.current?.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    document.body.style.overflow = full ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [full]);
  const toggleFull = () => setFull((f) => !f);

  const hitAt = (cx: number, cy: number) => {
    const rect = canvas.current!.getBoundingClientRect();
    const x = cx - rect.left;
    const y = cy - rect.top;
    const h = projected.current.find((p) => (p.x - x) ** 2 + (p.y - y) ** 2 <= (p.r + 4) ** 2);
    return h?.i ?? null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d) {
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      view.current.yaw += dx * 0.008;
      view.current.pitch = Math.max(-1.2, Math.min(1.3, view.current.pitch + dy * 0.006));
      d.x = e.clientX;
      d.y = e.clientY;
      return;
    }
    setHover(hitAt(e.clientX, e.clientY));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) {
      const i = hitAt(e.clientX, e.clientY);
      setPicked(i === picked ? null : i);
    }
  };
  const onWheel = (e: React.WheelEvent) => {
    view.current.zoom = Math.max(0.5, Math.min(2.6, view.current.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const v = view.current;
    const step: Record<string, () => void> = {
      ArrowLeft: () => (v.yaw -= 0.15),
      ArrowRight: () => (v.yaw += 0.15),
      ArrowUp: () => (v.pitch = Math.max(-1.2, v.pitch - 0.1)),
      ArrowDown: () => (v.pitch = Math.min(1.3, v.pitch + 0.1)),
      "+": () => (v.zoom = Math.min(2.6, v.zoom * 1.1)),
      "=": () => (v.zoom = Math.min(2.6, v.zoom * 1.1)),
      "-": () => (v.zoom = Math.max(0.5, v.zoom / 1.1)),
    };
    if (step[e.key]) {
      e.preventDefault();
      step[e.key]();
    }
  };
  const reset = () => Object.assign(view.current, { yaw: 0.6, pitch: 0.62, zoom: 1 });

  const sel = picked != null ? model.nodes[picked] : undefined;
  const counts = { services: snap.deployments.length, nodes: snap.nodes.length, pods: snap.pods.length };
  const twin = snap.env === "twin";

  const body = (
    <div
      ref={wrap}
      className={cn(
        "relative bg-surface",
        full ? "fixed inset-0 z-[70] flex flex-col" : "h-[620px] max-sm:h-[480px]",
      )}
    >
      {/* Toolbar */}
      <div className="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-2 p-3">
        <div className="rounded-lg border border-line bg-surface/90 px-3 py-1.5 text-[13px] backdrop-blur">
          <span className={cn("font-semibold", twin && "text-twin")}>{snap.name}</span>
          <span className="ml-2 text-fg-3">
            {plural(counts.services, "service")}, {plural(counts.nodes, "node")}, {plural(counts.pods, "pod")}
          </span>
        </div>
        <span className="flex-1" />
        <label className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/90 px-2.5 py-1.5 text-[13px] backdrop-blur">
          <input type="checkbox" checked={showDefects} onChange={(e) => setShowDefects(e.target.checked)} /> Defects
        </label>
        <label className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/90 px-2.5 py-1.5 text-[13px] backdrop-blur">
          <input type="checkbox" checked={showPods} onChange={(e) => setShowPods(e.target.checked)} /> Pods
        </label>
        <label className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/90 px-2.5 py-1.5 text-[13px] backdrop-blur">
          <input type="checkbox" checked={showFlow} onChange={(e) => setShowFlow(e.target.checked)} /> Traffic flow
        </label>
        {!reduced && (
          <Button size="icon" className="size-8 bg-surface/90" onClick={() => setSpinning((s) => !s)} aria-label={spinning ? "Stop rotating" : "Rotate slowly"} title={spinning ? "Stop rotating" : "Rotate slowly"}>
            {spinning ? <Pause /> : <Play />}
          </Button>
        )}
        <Button size="icon" className="size-8 bg-surface/90" onClick={reset} aria-label="Reset the view" title="Reset the view">
          <RotateCcw />
        </Button>
        <Button size="sm" variant={full ? "primary" : "default"} onClick={toggleFull}>
          {full ? <Minimize2 /> : <Maximize2 />}
          {full ? "Exit full screen" : "Full screen"}
        </Button>
      </div>

      {showDefects && (
        <div className="absolute top-14 left-3 z-10 w-[290px] rounded-lg border border-line bg-surface/95 text-[13px] backdrop-blur max-sm:hidden" aria-label="Defects">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <i className={cn("size-2 rounded-full", model.defects.length ? "bg-crit" : "bg-ok")} />
            <span className="font-medium">{model.defects.length ? `${plural(model.defects.length, "defect")} on the request path` : "No defects: every link is healthy"}</span>
          </div>
          {model.defects.length > 0 && (
            <ul className="max-h-[220px] overflow-auto py-1">
              {model.defects.map((d) => (
                <li key={`${d.service}-${d.kind}`}>
                  <button
                    onClick={() => setPicked(d.node)}
                    className={cn("block w-full px-3 py-1.5 text-left transition-colors hover:bg-raised", picked === d.node && "bg-raised")}
                  >
                    <span className="flex items-center gap-1.5">
                      <i className={cn("size-1.5 shrink-0 rounded-full", d.tone === "crit" ? "bg-crit" : "bg-warn")} />
                      <span className="truncate font-medium">{d.service}</span>
                      <span className="ml-auto shrink-0 text-[12px] text-fg-3">{d.kind === "pipeline" ? "Pipeline broke" : "Error"}</span>
                    </span>
                    <span className="block truncate pl-3 text-[12.5px] text-fg-2">{d.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <canvas
        ref={canvas}
        tabIndex={0}
        role="img"
        aria-label={`3D model of ${snap.name}: traffic enters at the top, flows through ${plural(counts.services, "service")} to ${plural(counts.pods, "pod")} at the bottom; the control plane in the middle manages ${plural(counts.nodes, "worker node")}. Drag or use the arrow keys to rotate, plus and minus to zoom.`}
        className={cn("block w-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-twin", full ? "flex-1" : "h-full", hover != null ? "cursor-pointer" : "cursor-grab active:cursor-grabbing")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
      />

      {/* Layer key */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 max-w-[calc(100%-24px)] rounded-lg border border-line bg-surface/90 px-3 py-2 text-[12.5px] text-fg-2 backdrop-blur">
        <div className="font-medium text-fg">Top to bottom: how a request flows</div>
        <div className={cn("mt-0.5", !full && "max-lg:hidden")}>Traffic, then services, then pods. The control plane in the middle runs the worker nodes (dashed links), and every node can reach every other node (grey mesh).</div>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded bg-crit" /> Broken link (red cross marks the break)</span>
          <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-full bg-crit" /> Crashing</span>
          <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-full bg-warn" /> Degraded</span>
          <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-full bg-twin" /> Fix being tested</span>
          <span className="text-fg-3">Drag to rotate, scroll to zoom</span>
        </div>
      </div>

      {/* Details */}
      {sel && (
        <div key={sel.id} className="absolute top-16 right-3 z-10 w-[280px] animate-reveal rounded-xl border border-line-2 bg-surface p-4 text-[13.5px] shadow-float max-sm:inset-x-3 max-sm:w-auto">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] text-fg-3">{KIND_LABEL[sel.kind]}</div>
              <div className="truncate text-[15px] font-semibold">{sel.kind === "pod" ? sel.pod!.deployment : sel.label}</div>
            </div>
            <button onClick={() => setPicked(null)} aria-label="Close details" className="rounded p-1 text-fg-3 hover:bg-raised hover:text-fg">
              <X className="size-4" />
            </button>
          </div>
          {sel.kind !== "traffic" && sel.kind !== "control" && (
            <div className="mt-2">
              <Chip tone={sel.tone === "ok" ? "ok" : sel.tone}>{sel.pod ? sel.pod.status : defectAt.get(picked!) ? (defectAt.get(picked!)!.kind === "pipeline" ? "Pipeline broke" : "Error on the request path") : TONE_TEXT[sel.tone]}</Chip>
            </div>
          )}
          {defectAt.get(picked!) && (
            <div className="mt-3 rounded-lg border border-crit/30 bg-crit/5 px-3 py-2">
              {model.defects.filter((d) => d.node === picked).map((d) => (
                <div key={d.kind} className="[&+&]:mt-2">
                  <div className="font-medium text-crit">{d.kind === "pipeline" ? "Pipeline broke here" : "Error here"}: {d.title}</div>
                  <div className="mt-0.5 text-[12.5px] text-fg-2">{d.detail}</div>
                </div>
              ))}
            </div>
          )}
          <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5">
            {sel.pod && (
              <>
                <dt className="text-fg-3">Pod</dt>
                <dd className="truncate font-mono text-[11.5px] leading-5" title={sel.pod.name}>{sel.pod.name}</dd>
                <dt className="text-fg-3">Node</dt>
                <dd>{sel.pod.node}</dd>
                <dt className="text-fg-3">Version</dt>
                <dd>{sel.pod.image}</dd>
                <dt className="text-fg-3">Restarts</dt>
                <dd className={cn(sel.pod.restarts > 5 && "font-semibold text-crit")}>{sel.pod.restarts}</dd>
              </>
            )}
            {sel.pods && (
              <>
                <dt className="text-fg-3">Pods</dt>
                <dd>
                  {sel.pods.filter((p) => p.tone !== "crit").length}/{sel.pods.length} ready
                </dd>
              </>
            )}
            {sel.kind === "control" && (
              <>
                <dt className="text-fg-3">Manages</dt>
                <dd>{plural(counts.nodes, "worker node")}, {plural(counts.services, "workload")}</dd>
              </>
            )}
            {sel.kind === "traffic" && (
              <>
                <dt className="text-fg-3">Enters at</dt>
                <dd>api-gateway</dd>
              </>
            )}
            <dt className="text-fg-3">Links</dt>
            <dd>{model.edges.filter((e) => e.a === picked || e.b === picked).length}</dd>
          </dl>
          {(defectAt.get(picked!)?.incident ?? sel.pod?.incident ?? sel.pods?.find((p) => p.incident)?.incident) && (
            <Button size="sm" asChild className="mt-3">
              <Link to={`/incidents/${(defectAt.get(picked!)?.incident ?? sel.pod?.incident ?? sel.pods!.find((p) => p.incident)!.incident)!.id}`}>
                Open the incident
                <ArrowRight />
              </Link>
            </Button>
          )}
        </div>
      )}
    </div>
  );
  return full ? createPortal(body, document.body) : body;
}
