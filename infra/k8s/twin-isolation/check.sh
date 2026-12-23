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

# A production pod IP is the most direct "production database" stand-in we have locally.
PROD_IP=$(kubectl --context "$PROD" -n "$NS" get pods -o jsonpath='{.items[0].status.podIP}')
PROD_NODE_IP=$(kubectl --context "$PROD" get nodes -o jsonpath='{.items[0].status.addresses[0].address}')

probe() {  # probe <name> <url>  -> prints "open" or "blocked"
  kubectl --context "$TWIN" -n "$NS" run "iso-$1-$RANDOM" --rm -i --restart=Never --quiet \
    --image="$IMAGE" --image-pull-policy=IfNotPresent --labels=twyn.dev/probe=true -- \
    sh -c "wget -q -T 4 -O /dev/null '$2' && echo open || echo blocked" 2>/dev/null | tail -n1
}

fail=0
expect() {  # expect <open|blocked> <name> <url>
  got=$(probe "$2" "$3")
  if [[ "$got" == "$1" ]]; then echo "ok    $2: $got"; else echo "FAIL  $2: expected $1, got ${got:-nothing}"; fail=1; fi
}

expect open    in-twin-service   "http://order-gateway.$NS.svc.cluster.local/healthz"
expect blocked internet          "http://example.com"
expect blocked prod-pod          "http://$PROD_IP:9898/healthz"
expect blocked prod-node         "https://$PROD_NODE_IP:6443/healthz"
expect blocked cloud-metadata    "http://169.254.169.254/latest/meta-data/"

exit $fail
