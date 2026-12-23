#!/usr/bin/env bash
# Prove the twin is isolated: from inside the twin's workload namespace, in-twin traffic must
# work and every outside destination must fail. Exits non-zero if isolation is broken.
#
#   infra/k8s/twin-isolation/check.sh [twin-context] [prod-context]
set -euo pipefail

TWIN=${1:-kind-twyn-twin}
PROD=${2:-kind-twyn-prod}
NS=production
IMAGE=${CHECK_IMAGE:-busybox:1.36}

# Production's nodes are reachable on the shared Docker network, so its API server and
# NodePorts stand in for "a production database" locally.
PROD_NODE_IP=$(kubectl --context "$PROD" get nodes -o jsonpath='{.items[0].status.addresses[0].address}')

# One long-lived probe pod. Policy engines learn about a pod a moment after it starts, so a
# fresh pod per check could slip a first connection through before its rules exist.
POD=iso-probe
kubectl --context "$TWIN" -n "$NS" delete pod "$POD" --ignore-not-found --wait >/dev/null
kubectl --context "$TWIN" -n "$NS" run "$POD" --restart=Never --image="$IMAGE" \
  --image-pull-policy=IfNotPresent --labels=twyn.dev/probe=true -- sleep 3600 >/dev/null
kubectl --context "$TWIN" -n "$NS" wait --for=condition=Ready "pod/$POD" --timeout=120s >/dev/null
trap 'kubectl --context "$TWIN" -n "$NS" delete pod "$POD" --wait=false >/dev/null 2>&1 || true' EXIT
sleep "${SETTLE_SECONDS:-10}"

probe() {  # probe <name> <host> <port>  -> prints "open" or "blocked" (plain TCP connect)
  kubectl --context "$TWIN" -n "$NS" exec "$POD" -- \
    sh -c "nc -z -w 4 '$2' '$3' && echo open || echo blocked" 2>/dev/null | tail -n1
}

fail=0
expect() {  # expect <open|blocked> <name> <host> <port>
  got=$(probe "$2" "$3" "$4")
  if [[ "$got" == "$1" ]]; then echo "ok    $2 ($3:$4): $got"; else echo "FAIL  $2 ($3:$4): expected $1, got ${got:-nothing}"; fail=1; fi
}

kubectl --context "$TWIN" -n "$NS" get networkpolicy

expect open    in-twin-service   "order-gateway.$NS.svc.cluster.local" 80
expect blocked internet-ip       1.1.1.1 80
expect blocked internet-dns      example.com 443
expect blocked prod-apiserver    "$PROD_NODE_IP" 6443
expect blocked prod-nodeport     "$PROD_NODE_IP" 30090
expect blocked cloud-metadata    169.254.169.254 80

if [[ $fail != 0 && -n "${DEBUG_ISOLATION:-}" ]]; then
  kubectl --context "$TWIN" -n kube-system logs -l app=kindnet --tail=40 || true
fi

exit $fail
