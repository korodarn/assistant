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

START_INFERENCE="${START_INFERENCE:-1}"
START_AVATAR="${START_AVATAR:-1}"
for arg in "$@"; do
  case "$arg" in
    --no-avatar) START_AVATAR=0 ;;
    --no-inference) START_INFERENCE=0 ;;
  esac
done

SERVER_HOST="${SERVER_HOST:-127.0.0.1}"
SERVER_PORT="${SERVER_PORT:-3001}"
WEB_HOST="${WEB_HOST:-127.0.0.1}"
WEB_PORT="${WEB_PORT:-5173}"
INFERENCE_HOST="${INFERENCE_HOST:-127.0.0.1}"
INFERENCE_PORT="${INFERENCE_PORT:-8001}"
INFERENCE_URL="${INFERENCE_URL:-http://${INFERENCE_HOST}:${INFERENCE_PORT}}"
AVATAR_PORT="${AVATAR_PORT:-5174}"
GACHA_MODELS_DIR="${GACHA_MODELS_DIR:-/home/korodarn/Projects/gacha-models}"
LLM_BASE_URL="${LLM_BASE_URL:-http://127.0.0.1:11434/v1}"

echo "========================================"
echo " Starting Assistant Stack (Phase 1.5)"
echo "========================================"
echo "  Frontend (Web UI):  http://${WEB_HOST}:${WEB_PORT}"
echo "  Backend  (HTTP):    http://${SERVER_HOST}:${SERVER_PORT}"
echo "  Backend  (WS):      ws://${SERVER_HOST}:${SERVER_PORT}/ws/session/:conversationId"
if [[ "$START_INFERENCE" == "1" ]]; then
  echo "  Inference sidecar:  ${INFERENCE_URL} (managed)"
else
  echo "  Inference sidecar:  ${INFERENCE_URL} (disabled/external)"
fi
if [[ "$START_AVATAR" == "1" && -d "$GACHA_MODELS_DIR" ]]; then
  echo "  Avatar viewer:      http://127.0.0.1:${AVATAR_PORT}/?mode=avatar (managed)"
else
  echo "  Avatar viewer:      disabled"
fi
echo "  LLM backend:        ${LLM_BASE_URL} (switchable in Config)"
echo "========================================"
echo "Flags: --no-avatar | --no-inference"
echo "Press Ctrl+C to stop all services."
echo ""

PIDS=()

cleanup() {
  trap - SIGINT SIGTERM EXIT
  for pid in "${PIDS[@]}"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}

trap cleanup SIGINT SIGTERM EXIT

bun run dev:server &
PIDS+=($!)

bun run dev:web &
PIDS+=($!)

if [[ "$START_INFERENCE" == "1" && -d "${ROOT_DIR}/services/inference" ]]; then
  (
    cd "${ROOT_DIR}/services/inference"
    exec uv run --no-sync uvicorn app.main:app --host "$INFERENCE_HOST" --port "$INFERENCE_PORT" --timeout-keep-alive 65
  ) &
  PIDS+=($!)
fi

if [[ "$START_AVATAR" == "1" && -d "$GACHA_MODELS_DIR" ]]; then
  (
    cd "$GACHA_MODELS_DIR"
    PORT="$AVATAR_PORT" exec npm run dev
  ) &
  PIDS+=($!)
fi

wait -n "${PIDS[@]}"