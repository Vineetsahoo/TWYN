"""Checks on the clusters' manifests and scripts that need no cluster (seconds, not minutes).

The kind job in CI proves the real thing. This catches a broken label, port or script before
anyone waits for two clusters to come up. The scripts run for real against stub ``kubectl`` and
``kind`` commands that record how they were called.

    pip install -e "apps/api[dev]" && pytest infra/tests
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

INFRA = Path(__file__).resolve().parents[1]
K8S = INFRA / "k8s"


def docs(path: Path) -> list[dict]:
    return [d for d in yaml.safe_load_all(path.read_text()) if d]


ALL = [(f, d) for f in sorted(K8S.rglob("*.yaml")) for d in docs(f)]


def of(kind: str) -> list[dict]:
    return [d for _, d in ALL if d["kind"] == kind]


def pod_labels(dep: dict) -> dict:
    return dep["spec"]["template"]["metadata"]["labels"]


WORKLOADS = [d for d in of("Deployment") if d["metadata"]["namespace"] == "production"]
by_name = pytest.mark.parametrize("dep", of("Deployment"), ids=lambda d: d["metadata"]["name"])
by_workload = pytest.mark.parametrize("dep", WORKLOADS, ids=lambda d: d["metadata"]["name"])


# ── Manifests ──


def test_every_object_has_a_unique_identity():
    ids = [(d["kind"], d["metadata"].get("namespace"), d["metadata"]["name"]) for _, d in ALL]
    assert len(ids) == len(set(ids))
    namespaces = {d["metadata"]["name"] for d in of("Namespace")}
    assert {ns for _, ns, _ in ids if ns} <= namespaces


@by_name
def test_deployments_select_their_own_pods(dep):
    assert dep["spec"]["selector"]["matchLabels"].items() <= pod_labels(dep).items()


@by_name
def test_containers_are_pinned_and_limited(dep):
    for c in dep["spec"]["template"]["spec"]["containers"]:
        assert re.search(r":[\w.-]*\d", c["image"]), f"{c['image']} has no version"
        assert not c["image"].endswith(":latest")
        assert "memory" in c["resources"]["limits"], "the oom experiment needs a memory limit"


@pytest.mark.parametrize("svc", of("Service"), ids=lambda d: d["metadata"]["name"])
def test_services_reach_a_listening_container(svc):
    ns, want = svc["metadata"]["namespace"], svc["spec"]["selector"].items()
    deps = [
        d
        for d in of("Deployment")
        if d["metadata"]["namespace"] == ns and want <= pod_labels(d).items()
    ]
    assert len(deps) == 1
    containers = deps[0]["spec"]["template"]["spec"]["containers"]
    listening = {p["containerPort"] for c in containers for p in c["ports"]}
    assert {p["targetPort"] for p in svc["spec"]["ports"]} <= listening


@by_workload
def test_workloads_are_what_the_twin_code_expects(dep):
    """``app`` is how pods map to deployments and metrics; the first container is ``app``."""
    name = dep["metadata"]["name"]
    assert pod_labels(dep)["app"] == name
    c = dep["spec"]["template"]["spec"]["containers"][0]
    assert c["name"] == "app" and c["readinessProbe"] and c["command"][0] == "./podinfo"
    notes = dep["spec"]["template"]["metadata"]["annotations"]
    assert notes["prometheus.io/scrape"] == "true"
    assert int(notes["prometheus.io/port"]) == c["ports"][0]["containerPort"]
    config = {d["metadata"]["name"] for d in of("ConfigMap")}
    assert {e["configMapRef"]["name"] for e in c["envFrom"]} <= config
    # rollback_deployment needs an older ReplicaSet to go back to
    assert dep["spec"]["revisionHistoryLimit"] >= 2


def test_synthetic_traffic_covers_every_workload():
    load = next(d for d in of("Deployment") if d["metadata"]["name"] == "load")
    script = load["spec"]["template"]["spec"]["containers"][0]["command"][-1]
    hit = set(re.findall(r"http://([\w-]+)\.production/", script))
    assert hit == {d["metadata"]["name"] for d in WORKLOADS}


def test_prometheus_is_reachable_where_the_api_looks():
    svc = next(s for s in of("Service") if s["metadata"]["name"] == "prometheus")
    node_port = svc["spec"]["ports"][0]["nodePort"]
    env = (INFRA / "kind/twin.env").read_text()
    for cluster, var in (
        ("prod", "TWYN_PROD_PROMETHEUS_URL"),
        ("twin", "TWYN_TWIN_PROMETHEUS_URL"),
    ):
        kind = docs(INFRA / f"kind/{cluster}.yaml")[0]
        m = next(p for n in kind["nodes"] for p in n.get("extraPortMappings", []))
        assert m["containerPort"] == node_port
        assert m["listenAddress"] == "127.0.0.1", "never exposed beyond this machine"
        assert f"{var}=http://127.0.0.1:{m['hostPort']}" in env
        assert f"TWYN_{cluster.upper()}_CONTEXT=kind-{kind['name']}" in env


def test_prometheus_can_only_read():
    rules = [r for role in of("ClusterRole") for r in role["rules"]]
    assert {v for r in rules for v in r["verbs"]} == {"get", "list", "watch"}


# ── Twin isolation: what the policies allow, worked out from their rules ──


POLICIES = docs(K8S / "twin-isolation/network-policies.yaml")


def allowed(direction: str, ns: str, labels: dict, port: int) -> bool:
    """Whether workload pods may talk to (egress) or be reached from (ingress) a peer."""
    rule_key, peer_key = {"Egress": ("egress", "to"), "Ingress": ("ingress", "from")}[direction]
    applying = [p["spec"] for p in POLICIES if direction in p["spec"]["policyTypes"]]
    if not applying:
        return True  # no policy at all means everything is allowed
    for spec in applying:
        assert spec["podSelector"] == {}, "every policy must cover every workload"
        for rule in spec.get(rule_key) or []:
            ports = [p["port"] for p in rule.get("ports", [])]
            if ports and port not in ports:
                continue
            peers = rule.get(peer_key)
            if not peers or any(_matches(p, ns, labels) for p in peers):
                return True
    return False


def _matches(peer: dict, ns: str, labels: dict) -> bool:
    if "ipBlock" in peer:
        return True  # any address range is a way out of the twin
    want_ns = peer.get(
        "namespaceSelector", {"matchLabels": {"kubernetes.io/metadata.name": "production"}}
    )
    want_ns = want_ns.get("matchLabels", {})
    if want_ns and want_ns.get("kubernetes.io/metadata.name") != ns:
        return False
    return (peer.get("podSelector", {}).get("matchLabels") or {}).items() <= labels.items()


@pytest.mark.parametrize(
    "direction,ns,labels,port,expected",
    [
        ("Egress", "production", {"app": "order-gateway"}, 9898, True),
        ("Egress", "kube-system", {"k8s-app": "kube-dns"}, 53, True),
        ("Egress", "kube-system", {"k8s-app": "kube-dns"}, 443, False),
        ("Egress", "kube-system", {"component": "etcd"}, 53, False),
        ("Egress", "monitoring", {"app": "prometheus"}, 9090, False),
        ("Egress", "internet", {}, 443, False),
        ("Ingress", "production", {"app": "order-gateway"}, 9898, True),
        ("Ingress", "monitoring", {"app": "prometheus"}, 9898, True),
        ("Ingress", "traffic", {"app": "load"}, 9898, True),
        ("Ingress", "default", {"app": "anything"}, 9898, False),
    ],
)
def test_twin_isolation(direction, ns, labels, port, expected):
    assert allowed(direction, ns, labels, port) is expected


def test_isolation_starts_from_deny_all():
    deny = next(p for p in POLICIES if p["metadata"]["name"] == "default-deny-all")
    assert deny["spec"] == {"podSelector": {}, "policyTypes": ["Ingress", "Egress"]}
    assert {p["metadata"]["namespace"] for p in POLICIES} == {"production"}


# ── Scripts, run against stub commands ──

STUB = """#!/usr/bin/env python3
import json, os, sys
name, args = os.path.basename(sys.argv[0]), sys.argv[1:]
with open(os.environ["STUB_LOG"], "a") as f:
    f.write(json.dumps([name, *args]) + "\\n")
line = " ".join(args)
if name == "kind" and args[:2] == ["get", "clusters"]:
    print(os.environ.get("STUB_CLUSTERS", ""))
elif "get nodes" in line:
    print("10.0.0.9", end="")
elif " exec " in line:
    probe = args[-1]
    inside = "svc.cluster.local" in probe
    leak = os.environ.get("STUB_LEAK")
    print("open" if (inside and leak != "down") or (leak and leak in probe) else "blocked")
"""


@pytest.fixture
def run(tmp_path):
    """Run an infra script; gives (process, the commands it issued)."""
    for name in ("kubectl", "kind", "docker"):
        (tmp_path / name).write_text(STUB)
        (tmp_path / name).chmod(0o755)
    log = tmp_path / "log"

    def go(script: str, *args: str, **env: str):
        log.write_text("")
        base = {k: v for k, v in os.environ.items() if k not in ("CONTEXT", "NAMESPACE")}
        p = subprocess.run(
            ["bash", str(INFRA / script), *args],
            env={
                **base,
                "PATH": f"{tmp_path}:{os.environ['PATH']}",
                "STUB_LOG": str(log),
                "SETTLE_SECONDS": "0",
                **env,
            },
            capture_output=True,
            text=True,
            timeout=30,
        )
        return p, [json.loads(line) for line in log.read_text().splitlines()]

    return go


@pytest.mark.parametrize("mode", ["crashloop", "oom", "cpu"])
def test_chaos_ships_each_fault_as_a_valid_new_revision(run, mode):
    p, calls = run("chaos/inject.sh", mode, "user-auth-service")
    assert p.returncode == 0, p.stderr
    patch = next(c for c in calls if "patch" in c)
    assert patch[1:5] == ["--context", "kind-twyn-prod", "-n", "production"]
    op = json.loads(patch[patch.index("-p") + 1])[0]
    assert op["path"] == "/spec/template/spec/containers/0/command"
    assert isinstance(op["value"], list) and all(isinstance(x, str) for x in op["value"])


def test_the_oom_fault_exceeds_the_limit_it_is_meant_to_hit(run):
    _, calls = run("chaos/inject.sh", "oom", "user-auth-service")
    leak = int(re.search(r"--stress-memory=(\d+)", str(calls)).group(1))
    limits = [
        d["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"] for d in WORKLOADS
    ]
    assert all(leak > int(x["memory"].removesuffix("Mi")) for x in limits)


def test_chaos_heals_by_rolling_back_and_can_target_another_cluster(run):
    p, calls = run("chaos/inject.sh", "heal", "svc", CONTEXT="kind-other", NAMESPACE="ns")
    assert p.returncode == 0
    assert calls == [
        ["kubectl", "--context", "kind-other", "-n", "ns", "rollout", "undo", "deployment", "svc"]
    ]


@pytest.mark.parametrize("args", [(), ("crashloop",), ("explode", "svc")])
def test_chaos_refuses_bad_arguments_without_touching_the_cluster(run, args):
    p, calls = run("chaos/inject.sh", *args)
    assert p.returncode != 0 and calls == []


def test_isolation_check_passes_when_only_the_twin_answers(run):
    p, calls = run("k8s/twin-isolation/check.sh")
    assert p.returncode == 0, p.stdout + p.stderr
    assert p.stdout.count("ok  ") == 6
    # The probe pod runs in the twin; production is only asked for a node address.
    assert [c[3:5] for c in calls if "kind-twyn-prod" in c] == [["get", "nodes"]]


@pytest.mark.parametrize("leak", ["1.1.1.1", "example.com", "'6443'", "'30090'", "169.254", "down"])
def test_isolation_check_fails_on_any_leak_or_a_dead_probe(run, leak):
    p, _ = run("k8s/twin-isolation/check.sh", STUB_LEAK=leak)
    assert p.returncode != 0 and "FAIL" in p.stdout


def test_up_creates_missing_clusters_and_fences_only_the_twin(run):
    p, calls = run("kind/up.sh", STUB_CLUSTERS="twyn-prod")
    assert p.returncode == 0, p.stderr
    created = [c for c in calls if c[:3] == ["kind", "create", "cluster"]]
    assert len(created) == 1 and created[0][4].endswith("/twin.yaml")
    fenced = [c[2] for c in calls if "network-policies.yaml" in str(c)]
    assert fenced == ["kind-twyn-twin"]
    applied = {Path(a) for c in calls if "apply" in c for a in c if a.startswith("/")}
    assert all(a.exists() for a in applied)
    stamped = [c for c in calls if "annotate" in c]
    assert [c[2] for c in stamped] == ["kind-twyn-twin"]
    stamp = next(a for a in stamped[0] if a.startswith("twyn.dev/synced-at="))
    # app/twin/kube.py subtracts this from an aware "now", so it needs its UTC offset.
    assert re.fullmatch(r"twyn.dev/synced-at=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00", stamp)


def test_preloaded_images_are_the_ones_the_manifests_use():
    script = (INFRA / "kind/up.sh").read_text()
    preloaded = set(re.search(r"IMAGES=\((.*?)\)", script).group(1).split())
    used = {
        c["image"] for d in of("Deployment") for c in d["spec"]["template"]["spec"]["containers"]
    }
    assert used <= preloaded


def test_down_deletes_both_clusters(run):
    _, calls = run("kind/down.sh")
    assert [c[-1] for c in calls] == ["twyn-prod", "twyn-twin"]
