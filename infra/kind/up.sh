#!/usr/bin/env bash
# Bring up the local production cluster and its digital twin on kind.
#
#   infra/kind/up.sh          create (or reuse) both clusters and deploy everything
#   infra/kind/down.sh        delete both clusters
#
# Needs docker, kind (>= v0.24, for NetworkPolicy support in kindnet) and kubectl.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
K8S="$HERE/../k8s"
PROD=twyn-prod
TWIN=twyn-twin
IMAGES=(ghcr.io/stefanprodan/podinfo:6.7.1 prom/prometheus:v2.53.0 busybox:1.36)

for c in "$PROD" "$TWIN"; do
  if grep -qx "$c" <<<"$(kind get clusters 2>/dev/null)"; then
    echo "cluster $c exists"
  else
    kind create cluster --config "$HERE/${c#twyn-}.yaml" --wait 120s
  fi
done

# Optional: pull once on the host and side-load, for nodes that can't reach registries
# themselves (for example behind a proxy). Off by default because `kind load` can fail on
# multi-platform images when Docker uses the containerd image store.
if [[ "${PRELOAD_IMAGES:-0}" == "1" ]]; then
  for img in "${IMAGES[@]}"; do
    docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img"
    for c in "$PROD" "$TWIN"; do kind load docker-image "$img" --name "$c" >/dev/null; done
  done
fi

for c in "$PROD" "$TWIN"; do
  ctx="kind-$c"
  kubectl --context "$ctx" apply -f "$K8S/workloads/namespace.yaml"
  kubectl --context "$ctx" apply -f "$K8S/workloads/" -f "$K8S/monitoring/" -f "$K8S/traffic/"
done

# Only the twin is fenced in.
kubectl --context "kind-$TWIN" apply -f "$K8S/twin-isolation/network-policies.yaml"

for c in "$PROD" "$TWIN"; do
  for ns in production monitoring traffic; do
    kubectl --context "kind-$c" -n "$ns" rollout status deploy --timeout=180s
  done
done

# The twin starts identical to production.
kubectl --context "kind-$TWIN" annotate namespace production --overwrite \
  "twyn.dev/synced-at=$(date -u +%Y-%m-%dT%H:%M:%S+00:00)"

cat <<MSG

Both clusters are up. Run the API against them with:

  cd apps/api && pip install -e ".[twin]"
  set -a && source ../../infra/kind/twin.env && set +a
  uvicorn app.main:app --reload --port 8000

Check the twin's isolation with: infra/k8s/twin-isolation/check.sh
MSG
