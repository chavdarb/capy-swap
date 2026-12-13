#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root_dir/versions.env"
source "$root_dir/scripts/dotenv.sh"

image="capy-swap:${CAPY_FLASH_VERSION#v}-${LLAMA_SWAP_VERSION#v}-${LLAMA_CPP_BUILD}"
bind_address=${BIND_ADDRESS-$(dotenv_value "$root_dir/.env" BIND_ADDRESS)}
port=${PORT-$(dotenv_value "$root_dir/.env" PORT)}
SERVER_API_KEY=${SERVER_API_KEY-$(dotenv_value "$root_dir/.env" SERVER_API_KEY)}

docker_auth_args=()
llama_swap_args=()
if [[ -n $SERVER_API_KEY ]]; then
    export SERVER_API_KEY
    docker_auth_args=(
        --env SERVER_API_KEY
        --mount "type=bind,source=$root_dir/config/api-key.yaml,target=/etc/llama-swap/auth.d/api-key.yaml,readonly"
    )
    llama_swap_args=(
        --config /etc/llama-swap/config.yaml
        --config-dir /etc/llama-swap/auth.d
        --listen 0.0.0.0:8080
    )
fi

exec docker run --rm --init --pull=never --gpus all \
    --publish "${bind_address:-127.0.0.1}:${port:-8000}:8080" \
    --mount "type=bind,source=$root_dir/models,target=/models,readonly" \
    --mount "type=bind,source=$root_dir/config/llama-swap.yaml,target=/etc/llama-swap/config.yaml,readonly" \
    "${docker_auth_args[@]}" \
    "$image" "${llama_swap_args[@]}"
