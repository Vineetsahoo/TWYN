"""An in-memory Kubernetes API good enough to run the real twin code against.

Objects are stored as JSON, the way the API server holds them, and read back as the official
client's own models, so attribute names and serialisation are the real ones. Pods read their
ConfigMap when they start, like ``envFrom`` does, and a release that cannot start leaves the old
pods serving next to one crashing pod, like a rolling update does.
"""

from __future__ import annotations

import copy
import json
from types import SimpleNamespace
from typing import Any, Callable, Optional

import pytest

pytest.importorskip("kubernetes")

from kubernetes import client  # noqa: E402
from kubernetes.client.exceptions import ApiException  # noqa: E402

from app.models.proposal import FixProposal  # noqa: E402
from app.twin.kube import RESTARTED_AT, KubeSettings  # noqa: E402

NS = "production"
_api = client.ApiClient()


def model(kind: str, doc: dict[str, Any]) -> Any:
    """A JSON document as the client's model class, exactly as a real response is parsed."""
    return _api._ApiClient__deserialize(copy.deepcopy(doc), kind)


def items(kind: str, docs: list[dict[str, Any]]) -> Any:
    return SimpleNamespace(items=[model(kind, d) for d in docs])


def template(
    name: str, image: str = "app:v1", config_map: Optional[str] = None, **container: Any
) -> dict[str, Any]:
    c: dict[str, Any] = {"name": "app", "image": image, **container}
    if config_map:
        c["envFrom"] = [{"configMapRef": {"name": config_map}}]
    return {"metadata": {"labels": {"app": name}}, "spec": {"containers": [c]}}


def _default_breaks(tpl: dict[str, Any], config: dict[str, str]) -> bool:
    return "broken" in tpl["spec"]["containers"][0]["image"]


class FakeCluster:
    """Implements the AppsV1Api and CoreV1Api calls that ``app.twin.kube`` makes."""

    def __init__(self, breaks: Callable[[dict, dict], bool] = _default_breaks) -> None:
        self.api_client = _api
        self.breaks = breaks
        self.deployments: dict[tuple[str, str], dict[str, Any]] = {}
        self.config_maps: dict[tuple[str, str], dict[str, Any]] = {}
        self.namespaces: dict[str, dict[str, Any]] = {NS: {"metadata": {"name": NS}}}
        self.nodes: list[dict[str, Any]] = [node("n1", role="control-plane"), node("n2")]
        self.system_restarts = [0, 0]
        self.events: list[dict[str, Any]] = []
        self.writes: list[str] = []  # every mutating call, in order
        self.down = False
        self.fail: dict[str, Exception] = {}  # raise this once, for the first write starting so

    # ── building and inspecting ──
    def deploy(self, name: str, tpl: Optional[dict[str, Any]] = None, replicas: int = 3) -> None:
        self.deployments[(NS, name)] = {
            "uid": f"uid-{name}",
            "replicas": replicas,
            "revisions": [],
            "generation": 0,
            "serving": 0,
            "restarts": 0,
            "annotations": {},
        }
        self._roll(NS, name, tpl or template(name))

    def release(self, name: str, tpl: dict[str, Any]) -> None:
        """Ship a new pod template, as a deploy pipeline would. Not recorded as a write."""
        self._roll(NS, name, tpl)

    def config(self, name: str, **data: str) -> None:
        self.config_maps[(NS, name)] = {"metadata": {"name": name, "namespace": NS}, "data": data}

    def image(self, name: str) -> str:
        return self._dep(name, NS)["template"]["spec"]["containers"][0]["image"]

    def data(self, name: str) -> dict[str, str]:
        return self.config_maps[(NS, name)]["data"]

    # ── internals ──
    def _call(self, write: Optional[str] = None) -> None:
        if self.down:
            raise ConnectionError("connection refused")
        if write:
            for prefix in [p for p in self.fail if write.startswith(p)]:
                raise self.fail.pop(prefix)
            self.writes.append(write)

    def _dep(self, name: str, ns: str) -> dict[str, Any]:
        try:
            return self.deployments[(ns, name)]
        except KeyError:
            raise ApiException(status=404, reason="Not Found")

    def _env(self, tpl: dict[str, Any], ns: str) -> dict[str, str]:
        env: dict[str, str] = {}
        for c in tpl["spec"]["containers"]:
            for source in c.get("envFrom", []):
                cm = self.config_maps.get((ns, source["configMapRef"]["name"]), {})
                env.update(cm.get("data") or {})
        return env

    def _roll(self, ns: str, name: str, tpl: dict[str, Any]) -> None:
        d = self._dep(name, ns)
        tpl = copy.deepcopy(tpl)
        if d.get("template") == tpl:
            return  # same template: Kubernetes starts no new pods
        d["template"] = tpl
        d["revisions"].append(copy.deepcopy(tpl))
        d["generation"] += 1
        d["env"] = self._env(tpl, ns)  # read once, when the pods start
        if not self.breaks(tpl, d["env"]):
            d["serving"], d["restarts"] = d["replicas"], 0

    def _broken(self, d: dict[str, Any]) -> bool:
        return self.breaks(d["template"], d["env"])

    def _dep_doc(self, ns: str, name: str) -> dict[str, Any]:
        d = self._dep(name, ns)
        broken = self._broken(d)
        return {
            "metadata": {
                "name": name,
                "namespace": ns,
                "uid": d["uid"],
                "generation": d["generation"],
                "annotations": dict(d["annotations"]),
            },
            "spec": {
                "replicas": d["replicas"],
                "selector": {"matchLabels": {"app": name}},
                "template": d["template"],
            },
            "status": {
                "observedGeneration": d["generation"],
                "updatedReplicas": 1 if broken else d["replicas"],
                "readyReplicas": d["serving"],
                "replicas": d["serving"] + (1 if broken else 0),
            },
        }

    # ── AppsV1Api ──
    def read_namespaced_deployment(self, name: str, ns: str) -> Any:
        self._call()
        return model("V1Deployment", self._dep_doc(ns, name))

    def list_namespaced_deployment(self, ns: str) -> Any:
        self._call()
        return items("V1Deployment", [self._dep_doc(n, d) for n, d in self.deployments if n == ns])

    def list_deployment_for_all_namespaces(self) -> Any:
        self._call()
        return items("V1Deployment", [self._dep_doc(n, d) for n, d in self.deployments])

    def replace_namespaced_deployment(self, name: str, ns: str, body: dict[str, Any]) -> None:
        self._call(f"replace deployment/{name}")
        d = self._dep(name, ns)
        d["replicas"] = body["spec"]["replicas"]
        d["annotations"] = dict(body["metadata"].get("annotations") or {})
        self._roll(ns, name, body["spec"]["template"])

    def patch_namespaced_deployment(self, name: str, ns: str, patch: dict[str, Any]) -> None:
        if "spec" not in patch:  # metadata only: starts no pods
            self._call(f"annotate deployment/{name}")
            notes = self._dep(name, ns)["annotations"]
            for k, v in patch["metadata"]["annotations"].items():
                notes.pop(k, None) if v is None else notes.update({k: v})
            return
        self._call(f"patch deployment/{name}")
        tpl = copy.deepcopy(self._dep(name, ns)["template"])
        change = patch["spec"]["template"]
        notes = change.get("metadata", {}).get("annotations", {})
        if notes:
            tpl["metadata"].setdefault("annotations", {}).update(notes)
        for c in change.get("spec", {}).get("containers", []):  # merged by container name
            next(x for x in tpl["spec"]["containers"] if x["name"] == c["name"]).update(c)
        self._roll(ns, name, tpl)

    def patch_namespaced_deployment_scale(self, name: str, ns: str, body: dict[str, Any]) -> None:
        self._call(f"scale deployment/{name}")
        d = self._dep(name, ns)
        d["replicas"] = body["spec"]["replicas"]
        if not self._broken(d):
            d["serving"] = d["replicas"]

    def list_namespaced_replica_set(self, ns: str, label_selector: str = "") -> Any:
        self._call()
        name = label_selector.removeprefix("app=")
        d = self._dep(name, ns)
        docs = [
            {
                "metadata": {
                    "name": f"{name}-{i}",
                    "annotations": {"deployment.kubernetes.io/revision": str(i)},
                    "ownerReferences": [
                        {"apiVersion": "apps/v1", "kind": "Deployment", "name": name, "uid": uid}
                    ],
                },
                "spec": {"selector": {}, "template": _hashed(t, i)},
            }
            for uid in (d["uid"],)
            for i, t in enumerate(d["revisions"], start=1)
        ]
        return items("V1ReplicaSet", docs)

    # ── CoreV1Api ──
    def _pods(self, ns: str, name: str) -> list[dict[str, Any]]:
        d = self._dep(name, ns)
        pods = [pod(f"{name}-{i}", name, ns=ns) for i in range(d["serving"])]
        if self._broken(d):
            d["restarts"] += 1
            pods.append(
                pod(f"{name}-new", name, ns=ns, waiting="CrashLoopBackOff", restarts=d["restarts"])
            )
        return pods

    def list_namespaced_pod(self, ns: str, label_selector: str = "") -> Any:
        self._call()
        if ns == "kube-system":
            docs = [
                pod(f"sys-{i}", "sys", ns=ns, restarts=r)
                for i, r in enumerate(self.system_restarts)
            ]
            return items("V1Pod", docs)
        names = [label_selector.removeprefix("app=")] if label_selector else None
        docs = [
            p
            for n, d in self.deployments
            if n == ns and (names is None or d in names)
            for p in self._pods(n, d)
        ]
        return items("V1Pod", docs)

    def list_pod_for_all_namespaces(self) -> Any:
        self._call()
        return items("V1Pod", [p for n, d in self.deployments for p in self._pods(n, d)])

    def list_node(self) -> Any:
        self._call()
        return items("V1Node", self.nodes)

    def list_namespace(self, limit: int = 0) -> Any:
        self._call()
        return items("V1Namespace", list(self.namespaces.values()))

    def read_namespace(self, name: str) -> Any:
        self._call()
        return model("V1Namespace", self.namespaces[name])

    def patch_namespace(self, name: str, body: dict[str, Any]) -> None:
        self._call(f"patch namespace/{name}")
        meta = self.namespaces[name]["metadata"]
        meta.setdefault("annotations", {}).update(body["metadata"]["annotations"])

    def list_namespaced_config_map(self, ns: str) -> Any:
        self._call()
        return items("V1ConfigMap", [c for (n, _), c in self.config_maps.items() if n == ns])

    def read_namespaced_config_map(self, name: str, ns: str) -> Any:
        self._call()
        return model("V1ConfigMap", self._cm(name, ns))

    def _cm(self, name: str, ns: str) -> dict[str, Any]:
        try:
            return self.config_maps[(ns, name)]
        except KeyError:
            raise ApiException(status=404, reason="Not Found")

    def patch_namespaced_config_map(self, name: str, ns: str, body: dict[str, Any]) -> None:
        self._call(f"patch configmap/{name}")
        data = self._cm(name, ns).setdefault("data", {})
        for k, v in body["data"].items():  # a merge patch: null deletes a key
            if v is None:
                data.pop(k, None)
            else:
                data[k] = v

    def replace_namespaced_config_map(self, name: str, ns: str, body: dict[str, Any]) -> None:
        self._call(f"replace configmap/{name}")
        self._cm(name, ns)
        self.config_maps[(ns, name)] = copy.deepcopy(body)

    def create_namespaced_config_map(self, ns: str, body: dict[str, Any]) -> None:
        self._call(f"create configmap/{body['metadata']['name']}")
        self.config_maps[(ns, body["metadata"]["name"])] = copy.deepcopy(body)

    def list_namespaced_event(self, ns: str) -> Any:
        self._call()
        return items("CoreV1Event", [e for e in self.events if e["metadata"]["namespace"] == ns])

    def list_event_for_all_namespaces(self) -> Any:
        self._call()
        return items("CoreV1Event", self.events)


def _hashed(tpl: dict[str, Any], i: int) -> dict[str, Any]:
    tpl = copy.deepcopy(tpl)
    tpl["metadata"]["labels"]["pod-template-hash"] = f"hash{i}"
    return tpl


def pod(
    name: str,
    app: Optional[str],
    ns: str = NS,
    waiting: Optional[str] = None,
    terminated: Optional[str] = None,
    restarts: int = 0,
    deleting: bool = False,
    started: bool = True,
) -> dict[str, Any]:
    status: dict[str, Any] = {
        "name": "app",
        "image": "app:v1",
        "imageID": "",
        "ready": not (waiting or terminated),
        "restartCount": restarts,
        "state": {"waiting": {"reason": waiting}} if waiting else {},
        "lastState": {"terminated": {"reason": terminated, "exitCode": 1}} if terminated else {},
    }
    meta: dict[str, Any] = {"name": name, "namespace": ns, "labels": {"app": app} if app else {}}
    if deleting:
        meta["deletionTimestamp"] = "2026-01-01T00:00:00Z"
    return {
        "metadata": meta,
        "spec": {"nodeName": "n2", "containers": [{"name": "app", "image": "app:v1"}]},
        "status": {
            "phase": "Running" if started else "Pending",
            "containerStatuses": [status] if started else None,
        },
    }


def node(name: str, ready: bool = True, role: Optional[str] = None) -> dict[str, Any]:
    info = dict.fromkeys(
        (
            "architecture",
            "bootID",
            "containerRuntimeVersion",
            "kernelVersion",
            "kubeProxyVersion",
            "machineID",
            "operatingSystem",
            "osImage",
            "systemUUID",
        ),
        "x",
    )
    return {
        "metadata": {
            "name": name,
            "labels": {f"node-role.kubernetes.io/{role}": ""} if role else {},
        },
        "status": {
            "conditions": [{"type": "Ready", "status": "True" if ready else "False"}],
            "nodeInfo": {**info, "kubeletVersion": "v1.31.0"},
        },
    }


class FakeClients:
    """Stands in for ``KubeClients``: the same cluster object serves both API groups."""

    def __init__(self, prod: FakeCluster, twin: FakeCluster) -> None:
        self._c = {"prod": prod, "twin": twin}

    def apps(self, cluster: str) -> FakeCluster:
        return self._c[cluster]

    core = apps


def kube_settings(**overrides: Any) -> KubeSettings:
    fast = {
        "settle_timeout_s": 0.05,
        "observe_window_s": 0.02,
        "poll_interval_s": 0.005,
        "reproduce_timeout_s": 0.03,
    }
    return KubeSettings("prod", "twin", "ctx-prod", "ctx-twin", NS, **{**fast, **overrides})


def fix(action: str, deployment: Optional[str] = "svc", **payload: Any) -> FixProposal:
    if deployment:
        payload["deployment"] = deployment
    return FixProposal(
        id="prop-t",
        incidentId="inc-t",
        actionType=action,
        actionPayload=payload,
        createdAt="2026-01-01T00:00:00+00:00",
    )


def without_restart(tpl: dict[str, Any]) -> dict[str, Any]:
    tpl = json.loads(json.dumps(tpl))
    tpl["metadata"].get("annotations", {}).pop(RESTARTED_AT, None)
    if not tpl["metadata"].get("annotations"):
        tpl["metadata"].pop("annotations", None)
    return tpl
