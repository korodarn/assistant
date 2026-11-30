#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

SERVER_HOST="${SERVER_HOST:-127.0.0.1}"
SERVER_PORT="${SERVER_PORT:-3001}"
WEB_HOST="${WEB_HOST:-127.0.0.1}"
WEB_PORT="${WEB_PORT:-5173}"
INFERENCE_URL="${INFERENCE_URL:-http://127.0.0.1:8001}"
LLM_BASE_URL="${LLM_BASE_URL:-http://127.0.0.1:11434/v1}"

echo "========================================"
echo " Starting Assistant (Frontend + Backend)"
echo "========================================"
echo "  Frontend (Web UI):  http://${WEB_HOST}:${WEB_PORT}"
echo "  Backend  (HTTP):    http://${SERVER_HOST}:${SERVER_PORT}"
echo "  Backend  (WS):      ws://${SERVER_HOST}:${SERVER_PORT}/ws/session/:conversationId"
echo "  Inference sidecar:  ${INFERENCE_URL} (external)"
echo "  LLM backend:        ${LLM_BASE_URL} (external)"
echo "========================================"
echo "Press Ctrl+C to stop both services."
echo ""

SERVER_PID=""
WEB_PID=""

cleanup() {
  trap - SIGINT SIGTERM EXIT
  if [[ -n "$WEB_PID" ]] && kill -0 "$WEB_PID" 2>/dev/null; then
    kill "$WEB_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}

trap cleanup SIGINT SIGTERM EXIT

bun run dev:server &
SERVER_PID=$!

bun run dev:web &
WEB_PID=$!

wait -n "$SERVER_PID" "$WEB_PID"
