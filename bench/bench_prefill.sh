#!/usr/bin/env bash
# Benchmark cold prefill and decode against an already-running OpenAI-compatible server.
# Usage: ./bench/bench_prefill.sh MODEL [--url URL] [--out FILE] [ladder options]
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
if (($# == 0)); then
  exec python3 "$root/bench/list_models.py" "${CAPY_BASE_URL:-http://127.0.0.1:8000}"
fi
if [[ $1 == -* ]]; then
  echo "Usage: $0 MODEL [--url URL] [--out FILE] [ladder options]" >&2
  exit 2
fi

model=$1
shift
url=${CAPY_BASE_URL:-http://127.0.0.1:8000}
output="$root/bench/results/prefill-$(date +%Y%m%d-%H%M%S)-$$.json"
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

exec python3 "$root/bench/capy_flash/ladder.py" \
  "$url" "$model" "$output" --server-defaults "${args[@]}"
