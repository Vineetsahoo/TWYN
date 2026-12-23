#!/usr/bin/env bash
# Delete the local production and twin clusters.
set -euo pipefail
for c in twyn-prod twyn-twin; do kind delete cluster --name "$c"; done
