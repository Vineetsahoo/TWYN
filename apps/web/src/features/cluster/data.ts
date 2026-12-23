/**
 * Cluster explorer data.
 *
 * The page reads the read-only cluster API (/api/v1/clusters, see useClusterSnapshot). When that API
 * can't be reached it falls back to the PREVIEW inventory below, where pod health is derived from the
 * live incident list so the map still reflects what Twyn is working on.
 *
 * Either way the page works on a ClusterSnapshot, so nothing below the hook knows where data came from.
 */
import { OPEN_STATUSES } from "@/components/status";
import type { ClusterEvent, ClusterInfo, DeploymentInfo, Incident, NodeInfo, PodInfo, Tone } from "@/lib/types";

export type Env = "prod" | "twin";
export const CLUSTER_NAME: Record<Env, string> = { prod: "prod-eu-1", twin: "twin-eu-1" };

export interface Deployment {
  name: string;
  namespace: string;
  replicas: number;
  image: string;
}

export const DEPLOYMENTS: Deployment[] = [
  ["payment-service", "production", 3, "v2.14.2"],
  ["order-gateway", "production", 4, "v3.8.0"],
  ["user-auth-service", "production", 3, "v1.22.1"],
  ["notification-worker", "production", 3, "v0.9.4"],
  ["search-indexer", "production", 4, "v4.1.0"],
  ["billing-service", "production", 2, "v5.2.0"],
  ["email-dispatcher", "production", 2, "v2.3.7"],
  ["inventory-service", "production", 3, "v2.9.1"],
  ["api-gateway", "edge", 3, "v6.0.2"],
  ["analytics-collector", "data", 2, "v1.4.0"],
  ["coredns", "kube-system", 2, "1.11.1"],
  ["prometheus", "monitoring", 1, "v2.53.0"],
].map(([name, namespace, replicas, image]) => ({ name, namespace, replicas, image }) as Deployment);

export const NODES: Record<Env, string[]> = {
  prod: ["ip-10-0-1-21", "ip-10-0-1-34", "ip-10-0-2-17", "ip-10-0-2-40"],
  twin: ["twin-node-a", "twin-node-b", "twin-node-c"],
};

/** Known config drift between production and the twin. */
export const CONFIG_DRIFT: Record<string, string> = { "order-gateway": "upstream.timeout_ms" };

/** How an open incident shows up on its pods: [status, tone, number of affected pods]. */
const SYMPTOM: Record<string, [string, Tone, number]> = {
  "user-auth-service": ["CrashLoopBackOff", "crit", 2],
  "order-gateway": ["Degraded", "warn", 4],
  "email-dispatcher": ["Deadlocked", "warn", 2],
  "notification-worker": ["Stalled", "warn", 1],
  "analytics-collector": ["DiskPressure", "warn", 2],
};

/** Everything the page shows about one cluster, live or preview. */
export interface ClusterSnapshot {
  env: Env;
  name: string;
  live: boolean;
  reachable: boolean;
  deployments: Deployment[];
  nodes: { name: string; ready: boolean }[];
  pods: Pod[];
  events: { type: string; reason: string; message: string; object: string; namespace: string }[];
  /** Deployments whose spec differs between production and the twin, with a short reason. */
  drift: Record<string, string>;
}

export interface Pod {
  name: string;
  deployment: string;
  namespace: string;
  node: string;
  status: string;
  tone: Tone;
  restarts: number;
  /** Utilisation in percent; null when the API doesn't report it. */
  cpu: number | null;
  mem: number | null;
  image: string;
  incident?: Incident;
}

const hash = (s: string, n: number) => {
  let x = 7;
  for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return x.toString(36).slice(-n).padStart(n, "a");
};

export function buildPods(env: Env, incidents: Incident[]): Pod[] {
  return DEPLOYMENTS.flatMap((d, di) => {
    const inc = incidents.find((i) => i.service === d.name && OPEN_STATUSES.includes(i.status));
    const sym = inc ? SYMPTOM[d.name] : undefined;
    return Array.from({ length: d.replicas }, (_, k) => {
      let status = "Running";
      let tone: Tone = "ok";
      if (sym && k < sym[2]) [status, tone] = [sym[0], sym[1]];
      if (env === "twin" && inc?.status === "dry_running") [status, tone] = ["Applying fix", "info"];
      const seed = parseInt(hash(d.name + k, 4), 36);
      return {
        name: `${d.name}-${hash(d.name, 5)}-${hash(d.name + env + k, 5)}`,
        deployment: d.name,
        namespace: d.namespace,
        node: NODES[env][(di + k) % NODES[env].length],
        status,
        tone,
        restarts: status === "CrashLoopBackOff" ? 11 + k : d.name === "api-gateway" ? 3 : 0,
        cpu: tone === "crit" ? 2 : status === "Degraded" ? 82 + k : 20 + (seed % 45),
        mem: 30 + (seed % 50),
        image: d.image,
        incident: inc,
      };
    });
  });
}

export function podEvents(p: Pod, snap?: ClusterSnapshot): [string, string, string][] {
  if (snap?.live) {
    const own = snap.events.filter((e) => e.object.endsWith(p.name) || e.object.endsWith(p.deployment));
    return own.length ? own.map((e) => [e.type, e.reason, e.message]) : [["Normal", "—", "No recent events for this pod"]];
  }
  const m: Record<string, [string, string, string][]> = {
    CrashLoopBackOff: [
      ["Warning", "BackOff", "Back-off restarting failed container"],
      ["Warning", "Failed", "Container exited with a non-zero code"],
      ["Normal", "Pulled", "Container image already present on machine"],
    ],
    Degraded: [["Warning", "Unhealthy", "Readiness probe took 4.1s (threshold 2s)"]],
    Deadlocked: [["Warning", "Unhealthy", "Queue consumer idle while backlog grows"]],
    Stalled: [["Warning", "Unhealthy", "Consumer offset unchanged for 9m"]],
    DiskPressure: [["Warning", "EvictionThreshold", "Persistent volume above 85%"]],
    "Applying fix": [
      ["Normal", "TwynDryRun", `Fix from ${p.incident?.id ?? "a proposal"} applied in twin`],
      ["Normal", "Started", "Started container"],
    ],
  };
  return m[p.status] ?? [
    ["Normal", "Started", "Started container"],
    ["Normal", "Pulled", "Successfully pulled image"],
  ];
}

export function podLogs(p: Pod, live = false): string[] {
  if (live) {
    const note = ["# The read-only cluster API doesn't stream container logs. What the agent saw:"];
    return note.concat(p.incident?.diagnosis?.reasoningTrace.map((s) => `step ${s.step}: ${s.observation}`) ?? ["(no open incident)"]);
  }
  const base = [`level=info msg="starting ${p.deployment}" version=${p.image}`, `level=info msg="listening on :8080"`];
  if (p.tone !== "ok" && p.incident?.diagnosis)
    return base.concat(p.incident.diagnosis.reasoningTrace.map((s) => `level=${p.tone === "crit" ? "error" : "warn"} msg="${s.observation}"`));
  return base.concat([`level=info msg="health check passed" latency_ms=${40 + (p.mem ?? 0)}`]);
}

export const podYaml = (p: Pod) =>
  [
    "apiVersion: v1",
    "kind: Pod",
    "metadata:",
    `  name: ${p.name}`,
    `  namespace: ${p.namespace}`,
    `  labels: { app: ${p.deployment} }`,
    "spec:",
    `  nodeName: ${p.node}`,
    "  containers:",
    `  - name: ${p.deployment}`,
    `    image: registry.internal/${p.deployment}:${p.image}`,
    '    resources: { limits: { cpu: "1", memory: 512Mi } }',
    "status:",
    `  phase: ${p.tone === "crit" ? "Running (not ready)" : "Running"}`,
    `  restartCount: ${p.restarts}`,
  ].join("\n");

// ── Snapshots ──

const CRASHING = /CrashLoopBackOff|OOMKilled|Error|ImagePullBackOff|ErrImagePull|CreateContainerConfigError/;

export function podTone(status: string, ready: boolean): Tone {
  if (CRASHING.test(status)) return "crit";
  if (!ready || status !== "Running") return "warn";
  return "ok";
}

/** The fixed preview inventory, used when the cluster API can't be reached. */
export function previewSnapshot(env: Env, incidents: Incident[]): ClusterSnapshot {
  const pods = buildPods(env, incidents);
  return {
    env,
    name: CLUSTER_NAME[env],
    live: false,
    reachable: true,
    deployments: DEPLOYMENTS,
    nodes: NODES[env].map((name) => ({ name, ready: true })),
    pods,
    events: pods
      .filter((p) => p.tone !== "ok")
      .map((p) => {
        const [type, reason, message] = podEvents(p)[0];
        return { type, reason, message, object: `pod/${p.name}`, namespace: p.namespace };
      }),
    drift: Object.fromEntries(Object.entries(CONFIG_DRIFT).map(([d, k]) => [d, `config key ${k} differs`])),
  };
}

export interface ApiCluster {
  cluster: ClusterInfo;
  nodes: NodeInfo[];
  deployments: DeploymentInfo[];
  pods: PodInfo[];
  events: ClusterEvent[];
  /** The other side's deployments, for parity. */
  peerDeployments: DeploymentInfo[];
}

/** Build a snapshot from the cluster API, overlaying what Twyn knows from open incidents. */
export function liveSnapshot(env: Env, data: ApiCluster, incidents: Incident[]): ClusterSnapshot {
  const open = (dep?: string | null) => incidents.find((i) => i.service === dep && OPEN_STATUSES.includes(i.status));
  const pods: Pod[] = data.pods.map((p) => {
    const incident = open(p.deployment);
    let status = p.status;
    let tone = podTone(p.status, p.ready);
    if (env === "twin" && incident?.status === "dry_running") [status, tone] = ["Applying fix", "info"];
    return {
      name: p.name,
      deployment: p.deployment ?? p.name,
      namespace: p.namespace,
      node: p.node ?? "unscheduled",
      status,
      tone,
      restarts: p.restarts,
      cpu: null,
      mem: null,
      image: p.image.split(":").pop() ?? p.image,
      incident,
    };
  });
  const peer = new Map(data.peerDeployments.map((d) => [`${d.namespace}/${d.name}`, d]));
  const drift: Record<string, string> = {};
  for (const d of data.deployments) {
    const o = peer.get(`${d.namespace}/${d.name}`);
    if (!o) drift[d.name] = env === "prod" ? "missing in the twin" : "missing in production";
    else if (o.image !== d.image) drift[d.name] = `image ${o.image.split(":").pop()} on the other side`;
    else if (o.replicas !== d.replicas) drift[d.name] = `${o.replicas} replicas on the other side`;
  }
  const nodeNames = new Set(data.nodes.map((n) => n.name));
  const strays = [...new Set(pods.map((p) => p.node).filter((n) => !nodeNames.has(n)))];
  return {
    env,
    name: data.cluster.name,
    live: true,
    reachable: data.cluster.reachable,
    deployments: data.deployments.map((d) => ({ name: d.name, namespace: d.namespace, replicas: d.replicas, image: d.image.split(":").pop() ?? d.image })),
    nodes: [...data.nodes.map((n) => ({ name: n.name, ready: n.ready })), ...strays.map((name) => ({ name, ready: false }))],
    pods,
    events: data.events,
    drift,
  };
}

export const QUICK_COMMANDS = ["get pods -A", "get nodes", "top nodes", "get deploy", "events", "diff twin", "scale order-gateway --replicas=6"];

const MUTATING = new Set(["delete", "scale", "apply", "edit", "patch", "exec", "rollout", "cordon", "drain", "annotate", "label", "set", "create", "replace"]);

export type ConsoleLine = { tone: "cmd" | "out" | "err" | "ok" | "dim" | "warn" | "info"; text: string };

const table = (rows: (string | number)[][]) => {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)) + 3);
  return rows.map((r) => r.map((c, i) => String(c).padEnd(w[i])).join("").trimEnd()).join("\n");
};

/** Run one read-only kubectl-style command against the preview data. */
export function runCommand(
  raw: string,
  ctx: { snap: ClusterSnapshot; names: Record<Env, string>; incidents: Incident[]; dataLagSeconds?: number },
): { lines: ConsoleLine[]; switchTo?: Env; clear?: boolean } {
  const { snap } = ctx;
  const lines: ConsoleLine[] = [];
  const out = (text: string, tone: ConsoleLine["tone"] = "out") => lines.push({ tone, text });
  const a = raw.trim().replace(/^kubectl\s+/, "").split(/\s+/);
  const [verb, arg] = a;
  const pods = snap.pods;
  const deployments = snap.deployments;
  const ns = a.includes("-n") ? a[a.indexOf("-n") + 1] : undefined;
  const all = a.includes("-A");
  const findPod = (q: string) => pods.find((p) => p.name === q) ?? pods.find((p) => p.deployment === q && p.tone !== "ok") ?? pods.find((p) => p.deployment === q);
  const avg = (ps: Pod[], k: "cpu" | "mem", add: number) => Math.round(ps.reduce((s, p) => s + (p[k] ?? 0), 0) / Math.max(1, ps.length) + add);

  if (MUTATING.has(verb)) {
    out(
      `refused: "${verb}" changes the cluster.\nTwyn never mutates ${snap.name} from a console. Changes go through a fix proposal, a twin dry-run and the decision gate.`,
      "err",
    );
  } else if (verb === "help") {
    out(
      "get pods [-n ns|-A]   get deploy   get nodes   top nodes | top pods\ndescribe <deployment|pod>   logs <pod|deployment>   events\ndiff twin   use prod|twin   clear\nRead-only: scale, delete, apply, patch and exec are refused.",
      "dim",
    );
  } else if (verb === "clear") {
    return { lines: [], clear: true };
  } else if (verb === "use") {
    if (arg === "prod" || arg === "twin") {
      out(`switched to ${ctx.names[arg]}`, "ok");
      return { lines, switchTo: arg };
    }
    out("usage: use prod|twin", "err");
  } else if (verb === "get" && /^po/.test(arg ?? "")) {
    const list = pods.filter((p) => all || p.namespace === (ns ?? "production"));
    out(table([[...(all ? ["NAMESPACE"] : []), "NAME", "READY", "STATUS", "RESTARTS", "NODE"], ...list.map((p) => [...(all ? [p.namespace] : []), p.name, p.tone === "crit" ? "0/1" : "1/1", p.status, p.restarts, p.node])]));
  } else if (verb === "get" && /^deploy/.test(arg ?? "")) {
    out(table([["NAMESPACE", "NAME", "READY", "IMAGE"], ...deployments.map((d) => [d.namespace, d.name, `${pods.filter((p) => p.deployment === d.name && p.tone !== "crit").length}/${d.replicas}`, d.image])]));
  } else if (verb === "get" && /^no/.test(arg ?? "")) {
    out(table([["NAME", "STATUS", "ROLES", "VERSION"], ...snap.nodes.map((n) => [n.name, n.ready ? "Ready" : "NotReady", "worker", snap.live ? "" : "v1.30.4"])]));
  } else if (verb === "top" && /^no/.test(arg ?? "")) {
    out(table([["NAME", "CPU%", "MEMORY%", "PODS"], ...snap.nodes.map((n) => { const np = pods.filter((p) => p.node === n.name); return [n.name, snap.live ? "n/a" : `${avg(np, "cpu", 8)}%`, snap.live ? "n/a" : `${avg(np, "mem", 15)}%`, np.length]; })]));
  } else if (verb === "top" && /^po/.test(arg ?? "")) {
    out(table([["NAME", "CPU%", "MEMORY%"], ...[...pods].sort((x, y) => (y.cpu ?? 0) - (x.cpu ?? 0)).slice(0, 10).map((p) => [p.name, p.cpu == null ? "n/a" : `${p.cpu}%`, p.mem == null ? "n/a" : `${p.mem}%`])]));
  } else if (verb === "describe" && arg) {
    const d = deployments.find((x) => x.name === arg) ?? deployments.find((x) => x.name === findPod(arg)?.deployment);
    if (!d) out(`not found: ${arg}`, "err");
    else {
      const dp = pods.filter((p) => p.deployment === d.name);
      const inc = dp[0]?.incident;
      out(
        [
          `Name:        ${d.name}`,
          `Namespace:   ${d.namespace}`,
          `Image:       registry.internal/${d.name}:${d.image}`,
          `Replicas:    ${d.replicas} desired | ${dp.filter((p) => p.tone !== "crit").length} ready`,
          `Twin parity: ${snap.drift[d.name] ?? "in sync"}`,
          `Incident:    ${inc ? `${inc.id} (${inc.status.replace(/_/g, " ")})` : "none"}`,
          "Events:",
        ].join("\n"),
      );
      if (dp.length) podEvents(dp.find((p) => p.tone !== "ok") ?? dp[0], snap).forEach(([t, r, m]) => out(`  ${t.padEnd(8)}${r.padEnd(18)}${m}`, t === "Warning" ? "warn" : "dim"));
    }
  } else if (verb === "logs" && arg) {
    const p = findPod(arg);
    if (!p) out(`not found: ${arg}`, "err");
    else podLogs(p, snap.live).forEach((l) => out(l, /level=error/.test(l) ? "err" : /level=warn/.test(l) ? "warn" : "dim"));
  } else if (verb === "events") {
    snap.events.forEach((e) =>
      out(`${e.namespace.padEnd(12)}${e.type.padEnd(9)}${e.reason.padEnd(18)}${e.object}  ${e.message}`, e.type === "Warning" ? "warn" : "info"),
    );
    if (!snap.events.length) out("No recent events.", "ok");
  } else if (verb === "diff" && arg === "twin") {
    out(`${ctx.names.prod} vs ${ctx.names.twin}`, "dim");
    Object.entries(snap.drift).forEach(([d, why]) => out(`~ deployment/${d}  ${why}`, "warn"));
    if (ctx.dataLagSeconds != null) out(`~ data freshness  replica lag ${Math.round(ctx.dataLagSeconds)}s`, "warn");
    const dr = ctx.incidents.find((i) => i.status === "dry_running");
    if (dr) out(`~ deployment/${dr.service}  dry-run in progress (${dr.id})`, "info");
    out(`= ${deployments.length - Object.keys(snap.drift).length} other deployments, images and replica counts match`, "ok");
  } else if (verb) {
    out(`unknown command: ${verb}. Type help.`, "err");
  }
  return { lines };
}
