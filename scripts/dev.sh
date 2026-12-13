#!/usr/bin/env bash
# Start the Twyn API (port 8000) and web dashboard (port 5173) together.
# Stop both with Ctrl+C.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "Starting Twyn API on http://localhost:8000 ..."
(cd "$ROOT/apps/api" && python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000) &
API_PID=$!
trap 'kill "$API_PID" 2>/dev/null || true' EXIT INT TERM

echo "Starting Twyn web on http://localhost:5173 ..."
cd "$ROOT/apps/web"
npm run dev
