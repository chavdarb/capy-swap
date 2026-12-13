#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root_dir/versions.env"
source "$root_dir/scripts/dotenv.sh"

image="capy-swap:${CAPY_FLASH_VERSION#v}-${LLAMA_SWAP_VERSION#v}-${LLAMA_CPP_BUILD}"
bind_address=${BIND_ADDRESS-$(dotenv_value "$root_dir/.env" BIND_ADDRESS)}
port=${PORT-$(dotenv_value "$root_dir/.env" PORT)}

exec docker run --rm --init --pull=never --gpus all \
    --publish "${bind_address:-127.0.0.1}:${port:-8000}:8080" \
    --mount "type=bind,source=$root_dir/models,target=/models,readonly" \
    --mount "type=bind,source=$root_dir/config/llama-swap.yaml,target=/etc/llama-swap/config.yaml,readonly" \
    "$image"
