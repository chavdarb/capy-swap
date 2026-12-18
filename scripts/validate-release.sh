#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    echo "Usage: $0"
    echo "Build and smoke-test capy-swap locally. No Git tag is created."
    echo "CAPY_SWAP_MODELS_DIR overrides the default models/ directory."
    exit 0
fi
if (($#)); then
    echo "Usage: $0" >&2
    exit 2
fi

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root_dir/versions.env"
image="capy-swap:${CAPY_FLASH_VERSION#v}-${LLAMA_SWAP_VERSION#v}-${LLAMA_CPP_BUILD}"
models_dir="$(realpath -e -- "${CAPY_SWAP_MODELS_DIR:-$root_dir/models}")"

for script in "$root_dir"/scripts/*.sh "$root_dir"/bench/*.sh \
    "$root_dir/integrations/opencode/install-opencode.sh"; do
    bash -n "$script"
done

"$root_dir/scripts/build.sh"

# docker network create returns a unique ID; use it to name this run's containers.
SERVER_API_KEY="$(openssl rand -hex 32)"
export SERVER_API_KEY
network_name="capy-swap-validation-$(openssl rand -hex 8)"
network="$(docker network create "$network_name")"
server="capy-swap-smoke-server-${network:0:12}"
client="capy-swap-smoke-client-${network:0:12}"

cleanup() {
    local status=$?
    if ((status != 0)); then
        docker logs --tail 200 "$server" >&2 || true
    fi
    docker rm -f "$client" "$server" >/dev/null 2>&1 || true
    docker network rm "$network" >/dev/null || status=1
    if ((status == 0)); then
        echo "Release validation passed."
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker run --detach --init --pull=never --gpus all \
    --name "$server" --network "$network" --network-alias capy-swap \
    --env SERVER_API_KEY \
    --mount "type=bind,source=$models_dir,target=/models,readonly" \
    --mount "type=bind,source=$root_dir/config/llama-swap.yaml,target=/etc/llama-swap/config.yaml,readonly" \
    --mount "type=bind,source=$root_dir/config/api-key.yaml,target=/etc/llama-swap/auth.d/api-key.yaml,readonly" \
    "$image" --config /etc/llama-swap/config.yaml --config-dir /etc/llama-swap/auth.d \
    --listen 0.0.0.0:8080 >/dev/null

docker run --rm --init --pull=always --name "$client" --network "$network" \
    --env SERVER_API_KEY \
    --mount "type=bind,source=$root_dir/integrations/opencode,target=/plugin,readonly" \
    --mount "type=bind,source=$root_dir/scripts/release-smoke.sh,target=/release-smoke.sh,readonly" \
    node:24-bookworm timeout --kill-after=15s 50m bash /release-smoke.sh
