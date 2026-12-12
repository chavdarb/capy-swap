#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root_dir/versions.env"

image="capy-swap:${CAPY_FLASH_VERSION#v}-${LLAMA_SWAP_VERSION#v}-${LLAMA_CPP_BUILD}"

exec docker run --rm --init --pull=never --gpus all \
    --publish "${BIND_ADDRESS:-127.0.0.1}:${PORT:-8000}:8080" \
    --mount "type=bind,source=$root_dir/models,target=/models,readonly" \
    --mount "type=bind,source=$root_dir/config/llama-swap.yaml,target=/etc/llama-swap/config.yaml,readonly" \
    "$image"
