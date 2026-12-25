import { describe, expect, it } from "vitest";
import { type ApiCluster, type Env, liveSnapshot, podTone, previewSnapshot, runCommand } from "@/features/cluster/data";
import { incident } from "./builders";

const names: Record<Env, string> = { prod: "prod-eu-1", twin: "twin-eu-1" };
const dep = (name: string, over = {}) => ({ name, namespace: "production", replicas: 2, readyReplicas: 2, image: `reg:5000/${name}:v1`, ...over });
const pod = (name: string, over = {}) => ({
  name, namespace: "production", deployment: "svc", node: "n1", phase: "Running", status: "Running", ready: true, restarts: 0, image: "reg:5000/svc:v1", ...over,
});
const api = (over: Partial<ApiCluster> = {}): ApiCluster => ({
  cluster: { name: "prod-eu-1", role: "prod", reachable: true, backend: "kube" },
  nodes: [{ name: "n1", ready: true, roles: ["worker"], kubeletVersion: "v1.31.0" }],
  deployments: [dep("svc")],
  pods: [pod("svc-a"), pod("svc-b", { status: "CrashLoopBackOff", ready: false, restarts: 7 })],
  events: [{ type: "Warning", reason: "BackOff", message: "restarting", object: "pod/svc-b", namespace: "production" }],
  peerDeployments: [dep("svc")],
  ...over,
});
const live = (over: Partial<ApiCluster> = {}, incidents = [] as ReturnType<typeof incident>[], env: Env = "prod") => liveSnapshot(env, api(over), incidents);

describe("live cluster snapshot", () => {
  it("marks crashing pods and strips the registry from images", () => {
    const s = live();
    expect(s.live && s.reachable).toBe(true);
    expect(s.pods.map((p) => p.tone)).toEqual(["ok", "crit"]);
    expect(s.pods[0].image).toBe("v1");
    expect(s.drift).toEqual({});
  });
  it.each([
    ["a missing deployment", [], "missing in the twin"],
    ["another image", [dep("svc", { image: "reg:5000/svc:v2" })], "image v2 on the other side"],
    ["another replica count", [dep("svc", { replicas: 5 })], "5 replicas on the other side"],
  ])("reports %s as drift", (_, peerDeployments, why) => expect(live({ peerDeployments }).drift.svc).toBe(why));
  it("never hides pods whose node is unknown", () => {
    const s = live({ pods: [pod("a", { node: null }), pod("b", { node: "gone" })] });
    expect(s.nodes).toEqual([{ name: "n1", ready: true }, { name: "unscheduled", ready: false }, { name: "gone", ready: false }]);
  });
  it("links pods to open incidents only, and shows a dry-run in the twin", () => {
    const open = incident({ service: "svc", status: "dry_running" });
    expect(live({}, [open]).pods[0].incident?.id).toBe("inc-1");
    expect(live({}, [open], "twin").pods[0]).toMatchObject({ status: "Applying fix", tone: "info" });
    expect(live({}, [{ ...open, status: "resolved" }]).pods[0].incident).toBeUndefined();
  });
  it("treats a waiting pod as unhealthy", () => {
    expect(podTone("Running", true)).toBe("ok");
    expect(podTone("OOMKilled", false)).toBe("crit");
    expect(podTone("ImagePullBackOff", false)).toBe("crit");
    expect(podTone("ContainerCreating", false)).not.toBe("ok");
  });
});

describe("console", () => {
  const run = (cmd: string, snap = live()) => runCommand(cmd, { snap, names, incidents: [], dataLagSeconds: 42 });
  const text = (cmd: string, snap = live()) => run(cmd, snap).lines.map((l) => l.text).join("\n");

  it.each("delete scale apply edit patch exec rollout cordon drain annotate label set create replace".split(" "))("refuses %s", (verb) => {
    for (const cmd of [`${verb} pod svc-a`, `kubectl ${verb} pod svc-a`]) {
      const r = run(cmd);
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0].tone).toBe("err");
      expect(r.lines[0].text).toMatch(/^refused/);
    }
  });
  it("lists pods by namespace", () => {
    const snap = live({ pods: [pod("svc-a"), pod("other", { namespace: "edge" })] });
    expect(text("get pods", snap)).not.toContain("other");
    expect(text("kubectl get pods -n edge", snap)).toContain("other");
    expect(text("get po -A", snap)).toMatch(/NAMESPACE[\s\S]*svc-a[\s\S]*other/);
  });
  it("reads deployments, nodes, events and logs", () => {
    expect(text("get deploy")).toMatch(/svc\s+1\/2\s+v1/);
    expect(text("get nodes")).toMatch(/n1\s+Ready/);
    expect(text("top nodes")).toContain("n/a");
    expect(text("events")).toContain("BackOff");
    expect(text("describe svc")).toContain("2 desired | 1 ready");
    expect(run("logs svc").lines.length).toBeGreaterThan(0);
    expect(text("describe nope")).toBe("not found: nope");
  });
  it("diffs with the twin", () => {
    const t = text("diff twin", live({ peerDeployments: [] }));
    expect(t).toContain("~ deployment/svc  missing in the twin");
    expect(t).toContain("replica lag 42s");
  });
  it("switches, clears and rejects the unknown", () => {
    expect(run("use twin").switchTo).toBe("twin");
    expect(run("use mars").switchTo).toBeUndefined();
    expect(run("clear").clear).toBe(true);
    expect(run("frobnicate").lines[0].tone).toBe("err");
    expect(run("   ").lines).toEqual([]);
  });
  it("still works on preview data", () => {
    const snap = previewSnapshot("prod", [incident({ service: "user-auth-service", status: "awaiting_approval" })]);
    expect(snap.live).toBe(false);
    expect(text("get pods", snap)).toContain("CrashLoopBackOff");
  });
});
