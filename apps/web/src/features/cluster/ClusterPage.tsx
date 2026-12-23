import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Lock, Server, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip, Dot } from "@/components/ui/chip";
import { Field, Select } from "@/components/ui/input";
import { Empty, Kpi, Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/PageHeader";
import { toast } from "@/components/ui/toast";
import { useIncidents, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import type { Tone } from "@/lib/types";
import { cn, f2 } from "@/lib/utils";
import { type ClusterSnapshot, type ConsoleLine, type Env, type Pod, podEvents, podLogs, podYaml, QUICK_COMMANDS, runCommand } from "./data";
import { useClusterSnapshot } from "./useClusterSnapshot";

const podFill: Record<Tone, string> = {
  ok: "bg-raised border-line-2",
  crit: "bg-crit border-crit",
  warn: "bg-warn border-warn",
  info: "bg-info border-info animate-pulse-soft",
  mute: "bg-raised border-line-2",
};
const lineTone: Record<ConsoleLine["tone"], string> = {
  cmd: "text-white",
  out: "text-term-fg",
  err: "text-[#ff6369]",
  ok: "text-[#3dd68c]",
  dim: "text-term-dim",
  warn: "text-[#f5a524]",
  info: "text-[#5eb1ff]",
};

function Console({
  snap,
  names,
  setEnv,
  focus,
  initial,
}: {
  snap: ClusterSnapshot;
  names: Record<Env, string>;
  setEnv: (e: Env) => void;
  focus: boolean;
  initial?: string;
}) {
  const { data: incidents } = useIncidents();
  const { data: twin } = useTwinStatus();
  const [lines, setLines] = useState<ConsoleLine[]>([
    {
      tone: "dim",
      text: `Twyn cluster console · read-only · ${snap.live ? "live cluster API" : "preview data"}\nType help for commands. The cluster only changes through a fix proposal and the gate.`,
    },
  ]);
  const [value, setValue] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const out = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const ranInitial = useRef(false);

  const run = (cmd: string) => {
    if (!cmd.trim()) return;
    setHistory((h) => [cmd, ...h].slice(0, 50));
    setHi(-1);
    const res = runCommand(cmd, { snap, names, incidents: incidents?.items ?? [], dataLagSeconds: twin?.components.dataFreshnessSeconds });
    if (res.clear) return setLines([]);
    setLines((ls) => [...ls, { tone: "cmd" as const, text: `${snap.name} › ${cmd}` }, ...res.lines].slice(-300));
    if (res.switchTo) setEnv(res.switchTo);
  };

  useEffect(() => {
    if (initial && incidents && !ranInitial.current) {
      ranInitial.current = true;
      run(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, incidents]);
  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);
  useEffect(() => {
    out.current?.scrollTo({ top: out.current.scrollHeight });
  }, [lines]);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp" && history.length) {
      const n = Math.min(history.length - 1, hi + 1);
      setHi(n);
      setValue(history[n]);
      e.preventDefault();
    } else if (e.key === "ArrowDown") {
      const n = Math.max(-1, hi - 1);
      setHi(n);
      setValue(n < 0 ? "" : history[n]);
      e.preventDefault();
    } else if (e.key === "Tab") {
      const parts = value.split(" ");
      const last = parts.pop();
      if (!last) return;
      const words = [...snap.deployments.map((d) => d.name), ...snap.pods.map((p) => p.name), "pods", "deploy", "nodes", "twin", "production", "prod"];
      const m = words.find((n) => n.startsWith(last));
      if (m) {
        setValue([...parts, m].join(" "));
        e.preventDefault();
      }
    }
  };

  return (
    <section className="mt-3.5 overflow-hidden rounded-lg border border-term-line bg-term text-term-fg" aria-label="Cluster console">
      <div className="flex min-h-12 items-center gap-2.5 border-b border-term-line px-4">
        <Terminal className="size-4" />
        <h3 className="text-sm font-semibold">Console</h3>
        <span className="ml-auto font-mono text-[12.5px] text-term-dim">read-only · {snap.live ? "cluster API" : "preview data"}</span>
      </div>
      <div ref={out} className="h-80 overflow-auto px-4 py-3 font-mono text-[13px] leading-relaxed whitespace-pre" aria-live="polite">
        {lines.map((l, i) => (
          <div key={i} className={lineTone[l.tone]}>
            {l.text}
          </div>
        ))}
      </div>
      <form
        className="flex items-center gap-2.5 border-t border-term-line px-4 py-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          run(value);
          setValue("");
        }}
      >
        <span className="font-mono text-[13px] whitespace-nowrap text-term-dim">admin@{snap.name} ›</span>
        <input
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
          autoComplete="off"
          placeholder="get pods -n production"
          aria-label="Console command"
          className="w-full bg-transparent py-2 font-mono text-base text-term-fg outline-none placeholder:text-term-dim"
        />
      </form>
      <div className="flex flex-wrap gap-1.5 border-t border-term-line px-4 py-2.5">
        {QUICK_COMMANDS.map((c) => (
          <button
            key={c}
            onClick={() => run(c)}
            className="rounded border border-[#3a3a40] bg-[#18181b] px-2 py-1 font-mono text-[12.5px] text-[#a1a1aa] hover:border-term-dim hover:text-white pointer-coarse:py-2.5"
          >
            {c}
          </button>
        ))}
      </div>
    </section>
  );
}

function PodInspector({ pod, snap }: { pod: Pod | undefined; snap: ClusterSnapshot }) {
  if (!pod)
    return (
      <Panel>
        <PanelHeader title="Resource" />
        <Empty>Select a pod on the map to inspect it.</Empty>
      </Panel>
    );
  return (
    <Panel>
      <PanelHeader title={<span className="font-mono text-[13px] font-medium">{pod.name}</span>}>
        <Chip tone={pod.tone === "ok" ? "mute" : pod.tone}>{pod.status}</Chip>
      </PanelHeader>
      <PanelBody>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-[18px] gap-y-2 text-[13px]">
          {(
            [
              ["Deployment", pod.deployment],
              ["Namespace", pod.namespace],
              ["Node", pod.node],
              ["Image", `${pod.deployment}:${pod.image}`],
              ["Restarts", pod.restarts],
              ["CPU / mem", pod.cpu == null ? "not reported" : `${pod.cpu}% / ${pod.mem}%`],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-fg-3">{k}</dt>
              <dd className={cn("font-mono", k === "Restarts" && pod.restarts > 5 && "text-crit")}>{v}</dd>
            </div>
          ))}
        </dl>
        {pod.incident && (
          <Button size="sm" asChild className="mt-3.5">
            <Link to={`/incidents/${pod.incident.id}`}>Incident {pod.incident.id}</Link>
          </Button>
        )}
      </PanelBody>
      <Tabs defaultValue="events">
        <TabsList>
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
          <TabsTrigger value="yaml">YAML</TabsTrigger>
        </TabsList>
        <TabsContent value="events" className="p-4">
          {podEvents(pod, snap).map(([t, r, m], i) => (
            <div key={i} className="grid grid-cols-[70px_120px_minmax(0,1fr)] gap-2.5 border-b border-line py-1.5 text-[13px] last:border-b-0">
              <span className={t === "Warning" ? "text-warn" : "text-fg-3"}>{t}</span>
              <span className="font-mono">{r}</span>
              <span className="text-fg-2">{m}</span>
            </div>
          ))}
        </TabsContent>
        {(["logs", "yaml"] as const).map((k) => (
          <TabsContent key={k} value={k} className="p-4">
            <pre className="max-h-60 overflow-auto rounded-md border border-line bg-raised px-3.5 py-3 text-[12.5px] leading-relaxed">{k === "logs" ? podLogs(pod, snap.live).join("\n") : podYaml(pod)}</pre>
          </TabsContent>
        ))}
      </Tabs>
    </Panel>
  );
}

export function ClusterPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const { data: incidents } = useIncidents();
  const { data: twin } = useTwinStatus();
  const [env, setEnv] = useState<Env>(params.get("env") === "twin" ? "twin" : "prod");
  const [ns, setNs] = useState("all");
  const [selected, setSelected] = useState<string | null>(null);

  const { snap, names } = useClusterSnapshot(env);
  const pods = snap.pods;

  // Deep links from the command palette and incident pages: ?deploy=, ?env=, ?cmd=, ?focus=console
  const dep = params.get("deploy");
  useEffect(() => {
    if (dep) setEnv("prod");
    if (params.get("env") === "twin") setEnv("twin");
  }, [params, dep]);
  useEffect(() => {
    if (!dep || env !== "prod" || selected) return;
    const dp = pods.filter((p) => p.deployment === dep);
    if (dp.length) setSelected((dp.find((p) => p.tone !== "ok") ?? dp[0]).name);
  }, [dep, env, pods, selected]);

  if (!can.admin(user))
    return (
      <div className="mx-auto mt-[8vh] flex max-w-[560px] flex-col items-center gap-3 text-center">
        <Lock className="size-7" />
        <h1 className="text-xl font-semibold">Cluster explorer is for admins</h1>
        <p className="text-fg-2">It shows the production and twin clusters directly, with a console that reads live resources. Switch "View as" to admin to open it.</p>
      </div>
    );

  const selectedPod = pods.find((p) => p.name === selected);
  const unhealthy = pods.filter((p) => p.tone === "crit" || p.tone === "warn");
  const count = (t: Tone) => pods.filter((p) => p.tone === t).length;
  const namespaces = [...new Set(snap.deployments.map((d) => d.namespace))];
  const nodesReady = snap.nodes.filter((n) => n.ready).length;
  const dryRun = incidents?.items.find((i) => i.status === "dry_running");
  const switchEnv = (e: Env) => {
    setEnv(e);
    setSelected(null);
    if (params.get("env") || params.get("deploy")) setParams({}, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Cluster explorer"
        description="Read-only view of production and its twin."
        actions={
          <>
            <div className="grid grid-cols-2 overflow-hidden rounded-md border border-line" role="group" aria-label="Cluster">
              {(["prod", "twin"] as Env[]).map((e) => (
                <button key={e} aria-pressed={env === e} onClick={() => switchEnv(e)} className={cn("px-4 py-2 text-[13px] text-fg-2 [&+&]:border-l [&+&]:border-line", env === e && "bg-accent text-accent-fg")}>
                  {e === "prod" ? "Production" : "Twin"} <span className="font-mono opacity-70">{names[e]}</span>
                </button>
              ))}
            </div>
            <Field label="">
              <Select value={ns} onChange={(e) => setNs(e.target.value)} aria-label="Namespace">
                <option value="all">All namespaces</option>
                {namespaces.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </Select>
            </Field>
          </>
        }
      />
      {!snap.live && (
        <div className="mb-3.5 rounded-md border border-line bg-raised px-4 py-2.5 text-[13px] text-fg-2">
          Preview: the cluster API can't be reached, so deployments and nodes are a fixed inventory. Pod health follows the live incidents.
        </div>
      )}
      {snap.live && !snap.reachable && (
        <div className="mb-3.5 rounded-md border border-crit/40 bg-crit/8 px-4 py-2.5 text-[13px]">{snap.name} is not reachable right now; showing what it last reported.</div>
      )}
      {dryRun && (
        <div className="mb-3.5 flex flex-wrap items-center gap-3 rounded-xl border border-twin/35 bg-twin-soft px-4 py-3">
          <Dot tone="info" pulse />
          <span>
            <b>A fix is being tested in the twin.</b> {dryRun.service}, incident <span className="font-mono">{dryRun.id}</span>
          </span>
          <span className="flex-1" />
          {env === "prod" && (
            <Button size="sm" onClick={() => switchEnv("twin")}>
              Watch it in the twin
            </Button>
          )}
          <Button size="sm" asChild>
            <Link to={`/incidents/${dryRun.id}`}>Open incident</Link>
          </Button>
        </div>
      )}
      <div className="grid grid-cols-4 gap-3.5 max-[1100px]:grid-cols-2">
        <Kpi label="Nodes ready" value={`${nodesReady}/${snap.nodes.length}`} detail={env === "prod" ? snap.name : "isolated · no egress"} />
        <Kpi label="Pods running" value={`${pods.length - count("crit")}/${pods.length}`} detail={`${snap.deployments.length} deployments`} />
        <Kpi label="Unhealthy pods" value={unhealthy.length} valueClass={unhealthy.length ? "text-crit" : undefined} detail={`${count("crit")} crashing · ${count("warn")} degraded`} />
        <Kpi label={env === "prod" ? "Twin parity" : "Drift from prod"} value={f2(twin?.components.configParity)} detail={`config · ${Math.round(twin?.components.dataFreshnessSeconds ?? 0)}s data lag`} />
      </div>
      <div className="mt-3.5 grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Nodes and pods">
            <span className="flex flex-wrap gap-3 text-[13px] text-fg-3">
              {count("crit") > 0 && <span><span className="text-crit">■</span> {count("crit")} crashing</span>}
              {count("warn") > 0 && <span><span className="text-warn">■</span> {count("warn")} degraded</span>}
              {count("info") > 0 && <span><span className="text-info">■</span> {count("info")} in dry-run</span>}
              <span><span className="text-fg-3">■</span> healthy</span>
            </span>
          </PanelHeader>
          <PanelBody className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">
            {snap.nodes.map(({ name: n, ready }) => {
              const np = pods.filter((p) => p.node === n);
              const measured = np.filter((p) => p.cpu != null);
              const avg = (k: "cpu" | "mem") => measured.reduce((s, p) => s + (p[k] ?? 0), 0) / Math.max(1, measured.length);
              const usage = measured.length
                ? ([
                    ["CPU", Math.min(96, Math.round(avg("cpu") + 8))],
                    ["Mem", Math.round(avg("mem") + 15)],
                  ] as const)
                : [];
              return (
                <div key={n} className="rounded-lg border border-line p-3">
                  <div className="flex items-center gap-2 font-mono text-[13px] font-medium">
                    <Server className="size-4" />
                    {n}
                    <Chip tone={ready ? "ok" : "crit"} className="ml-auto">{ready ? "Ready" : "NotReady"}</Chip>
                  </div>
                  {usage.map(([k, v]) => (
                    <div key={k} className="mt-2 grid grid-cols-[34px_minmax(0,1fr)_40px] items-center gap-2 text-[12.5px] text-fg-3">
                      <span>{k}</span>
                      <div className="h-[5px] overflow-hidden rounded-full bg-raised">
                        <div className="h-full bg-fg-2" style={{ width: `${v}%` }} />
                      </div>
                      <span className="text-right font-mono">{v}%</span>
                    </div>
                  ))}
                  <div className="mt-3 flex flex-wrap gap-[5px]">
                    {np.map((p) => (
                      <button
                        key={p.name}
                        title={`${p.name} · ${p.status}`}
                        aria-label={`${p.name}, ${p.status}`}
                        aria-pressed={selected === p.name}
                        onClick={() => setSelected(p.name)}
                        className={cn(
                          "size-5 rounded-[3px] border hover:border-fg pointer-coarse:size-8",
                          podFill[p.tone],
                          selected === p.name && "outline-2 outline-offset-2 outline-fg",
                          ns !== "all" && p.namespace !== ns && "opacity-20",
                        )}
                      />
                    ))}
                  </div>
                  <div className="mt-2 text-[12.5px] text-fg-3">{np.length} pods</div>
                </div>
              );
            })}
          </PanelBody>
        </Panel>
        <div className="flex flex-col gap-3.5">
          <PodInspector pod={selectedPod} snap={snap} />
          {!selectedPod && unhealthy[0] && (
            <Button onClick={() => setSelected(unhealthy[0].name)}>Jump to the first unhealthy pod</Button>
          )}
        </div>
      </div>
      <Panel className="mt-3.5">
        <PanelHeader title="Workloads">
          <span className="text-[13px] text-fg-3">compared with {env === "prod" ? "the twin" : "production"}</span>
        </PanelHeader>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[13px] text-fg-3">
                {["Deployment", "Namespace", "Ready", "Image", "Twin parity", "Incident"].map((h) => (
                  <th key={h} className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {snap.deployments.filter((d) => ns === "all" || d.namespace === ns).map((d) => {
                const dp = pods.filter((p) => p.deployment === d.name);
                const ready = dp.filter((p) => p.tone !== "crit").length;
                const inc = dp[0]?.incident;
                return (
                  <tr key={`${d.namespace}/${d.name}`} className="cursor-pointer hover:bg-raised" onClick={() => dp.length && setSelected((dp.find((p) => p.tone !== "ok") ?? dp[0]).name)}>
                    <td className="border-b border-line px-4 py-2.5 font-medium">{d.name}</td>
                    <td className="border-b border-line px-4 py-2.5 text-fg-3">{d.namespace}</td>
                    <td className={cn("border-b border-line px-4 py-2.5 font-mono", ready < d.replicas && "text-crit")}>{ready}/{d.replicas}</td>
                    <td className="border-b border-line px-4 py-2.5 font-mono text-fg-2">{d.image}</td>
                    <td className="border-b border-line px-4 py-2.5">{snap.drift[d.name] ? <Chip tone="warn">{snap.drift[d.name]}</Chip> : <span className="text-fg-3">in sync</span>}</td>
                    <td className="border-b border-line px-4 py-2.5">
                      {inc && (
                        <Link to={`/incidents/${inc.id}`} className="font-mono underline" onClick={(e) => e.stopPropagation()}>
                          {inc.id}
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      <Console
        key={snap.live ? "live" : "preview"}
        snap={snap}
        names={names}
        setEnv={(e) => {
          switchEnv(e);
          toast(`Switched to ${names[e]}`);
        }}
        focus={params.get("focus") === "console"}
        initial={params.get("cmd") ?? undefined}
      />
    </>
  );
}
