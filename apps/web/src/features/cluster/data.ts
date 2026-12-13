/**
 * Cluster explorer data.
 *
 * PREVIEW: the backend has no cluster API yet (it will come through the k8s-tools MCP server, PRD section 4).
 * Until then the deployment inventory below is fixed, and pod health is derived from the live incident list,
 * so the map still reflects what Twyn is working on.
 */
import { OPEN_STATUSES } from "@/components/status";
import type { Incident, Tone } from "@/lib/types";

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

export interface Pod {
  name: string;
  deployment: string;
  namespace: string;
  node: string;
  status: string;
  tone: Tone;
  restarts: number;
  cpu: number;
  mem: number;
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

export function podEvents(p: Pod): [string, string, string][] {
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

export function podLogs(p: Pod): string[] {
  const base = [`level=info msg="starting ${p.deployment}" version=${p.image}`, `level=info msg="listening on :8080"`];
  if (p.tone !== "ok" && p.incident?.diagnosis)
    return base.concat(p.incident.diagnosis.reasoningTrace.map((s) => `level=${p.tone === "crit" ? "error" : "warn"} msg="${s.observation}"`));
  return base.concat([`level=info msg="health check passed" latency_ms=${40 + p.mem}`]);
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
  ctx: { env: Env; incidents: Incident[]; dataLagSeconds?: number },
): { lines: ConsoleLine[]; switchTo?: Env; clear?: boolean } {
  const lines: ConsoleLine[] = [];
  const out = (text: string, tone: ConsoleLine["tone"] = "out") => lines.push({ tone, text });
  const a = raw.trim().replace(/^kubectl\s+/, "").split(/\s+/);
  const [verb, arg] = a;
  const pods = buildPods(ctx.env, ctx.incidents);
  const ns = a.includes("-n") ? a[a.indexOf("-n") + 1] : undefined;
  const all = a.includes("-A");
  const findPod = (q: string) => pods.find((p) => p.name === q) ?? pods.find((p) => p.deployment === q && p.tone !== "ok") ?? pods.find((p) => p.deployment === q);
  const avg = (ps: Pod[], k: "cpu" | "mem", add: number) => Math.round(ps.reduce((s, p) => s + p[k], 0) / Math.max(1, ps.length) + add);

  if (MUTATING.has(verb)) {
    out(
      `refused: "${verb}" changes the cluster.\nTwyn never mutates ${CLUSTER_NAME[ctx.env]} from a console. Changes go through a fix proposal, a twin dry-run and the decision gate.`,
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
      out(`switched to ${CLUSTER_NAME[arg]}`, "ok");
      return { lines, switchTo: arg };
    }
    out("usage: use prod|twin", "err");
  } else if (verb === "get" && /^po/.test(arg ?? "")) {
    const list = pods.filter((p) => all || p.namespace === (ns ?? "production"));
    out(table([[...(all ? ["NAMESPACE"] : []), "NAME", "READY", "STATUS", "RESTARTS", "NODE"], ...list.map((p) => [...(all ? [p.namespace] : []), p.name, p.tone === "crit" ? "0/1" : "1/1", p.status, p.restarts, p.node])]));
  } else if (verb === "get" && /^deploy/.test(arg ?? "")) {
    out(table([["NAMESPACE", "NAME", "READY", "IMAGE"], ...DEPLOYMENTS.map((d) => [d.namespace, d.name, `${pods.filter((p) => p.deployment === d.name && p.tone !== "crit").length}/${d.replicas}`, d.image])]));
  } else if (verb === "get" && /^no/.test(arg ?? "")) {
    out(table([["NAME", "STATUS", "ROLES", "VERSION"], ...NODES[ctx.env].map((n) => [n, "Ready", "worker", "v1.30.4"])]));
  } else if (verb === "top" && /^no/.test(arg ?? "")) {
    out(table([["NAME", "CPU%", "MEMORY%", "PODS"], ...NODES[ctx.env].map((n) => { const np = pods.filter((p) => p.node === n); return [n, `${avg(np, "cpu", 8)}%`, `${avg(np, "mem", 15)}%`, np.length]; })]));
  } else if (verb === "top" && /^po/.test(arg ?? "")) {
    out(table([["NAME", "CPU%", "MEMORY%"], ...[...pods].sort((x, y) => y.cpu - x.cpu).slice(0, 10).map((p) => [p.name, `${p.cpu}%`, `${p.mem}%`])]));
  } else if (verb === "describe" && arg) {
    const d = DEPLOYMENTS.find((x) => x.name === arg) ?? DEPLOYMENTS.find((x) => x.name === findPod(arg)?.deployment);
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
          `Twin parity: ${CONFIG_DRIFT[d.name] ? `1 ConfigMap key differs (${CONFIG_DRIFT[d.name]})` : "in sync"}`,
          `Incident:    ${inc ? `${inc.id} (${inc.status.replace(/_/g, " ")})` : "none"}`,
          "Events:",
        ].join("\n"),
      );
      podEvents(dp.find((p) => p.tone !== "ok") ?? dp[0]).forEach(([t, r, m]) => out(`  ${t.padEnd(8)}${r.padEnd(18)}${m}`, t === "Warning" ? "warn" : "dim"));
    }
  } else if (verb === "logs" && arg) {
    const p = findPod(arg);
    if (!p) out(`not found: ${arg}`, "err");
    else podLogs(p).forEach((l) => out(l, /level=error/.test(l) ? "err" : /level=warn/.test(l) ? "warn" : "dim"));
  } else if (verb === "events") {
    const bad = pods.filter((p) => p.tone !== "ok");
    bad.forEach((p) => {
      const [t, r, m] = podEvents(p)[0];
      out(`${p.namespace.padEnd(12)}${t.padEnd(9)}${r.padEnd(18)}${p.name}  ${m}`, t === "Warning" ? "warn" : "info");
    });
    if (!bad.length) out("No warning events.", "ok");
  } else if (verb === "diff" && arg === "twin") {
    out("prod-eu-1 vs twin-eu-1", "dim");
    Object.entries(CONFIG_DRIFT).forEach(([d, key]) => out(`~ configmap/${d}-config  ${key} differs`, "warn"));
    if (ctx.dataLagSeconds != null) out(`~ data freshness  replica lag ${Math.round(ctx.dataLagSeconds)}s`, "warn");
    const dr = ctx.incidents.find((i) => i.status === "dry_running");
    if (dr) out(`~ deployment/${dr.service}  dry-run in progress (${dr.id})`, "info");
    out(`= ${DEPLOYMENTS.length - Object.keys(CONFIG_DRIFT).length} other deployments, images and replica counts match`, "ok");
  } else if (verb) {
    out(`unknown command: ${verb}. Type help.`, "err");
  }
  return { lines };
}
