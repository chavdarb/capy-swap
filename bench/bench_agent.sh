#!/usr/bin/env bash
# Replay the bundled coding-agent history against an already-running server.
# Usage: ./bench/bench_agent.sh MODEL [--url URL] [--out FILE] [replay options]
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
if (($# == 0)); then
  exec python3 "$root/bench/list_models.py" "${CAPY_BASE_URL:-http://127.0.0.1:8000}"
fi
if [[ $1 == -* ]]; then
  echo "Usage: $0 MODEL [--url URL] [--out FILE] [replay options]" >&2
  exit 2
fi

model=$1
shift
url=${CAPY_BASE_URL:-http://127.0.0.1:8000}
output="$root/bench/results/agent-$(date +%Y%m%d-%H%M%S)-$$.jsonl"
args=()
while (($#)); do
  case $1 in
    --url)
      (($# >= 2)) || { echo "--url requires a value" >&2; exit 2; }
      url=$2
      shift 2
      ;;
    --out)
      (($# >= 2)) || { echo "--out requires a value" >&2; exit 2; }
      output=$2
      shift 2
      ;;
    *)
      args+=("$1")
      shift
      ;;
  esac
done

exec python3 "$root/bench/capy_flash/replay.py" \
  "$url" "$model" "$root/bench/capy_flash/sessions.json" "$output" \
  --server-defaults "${args[@]}"
