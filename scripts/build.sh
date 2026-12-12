#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root_dir/versions.env"

base_image="capy-flash:${CAPY_FLASH_VERSION}"
image="capy-swap:${CAPY_FLASH_VERSION#v}-${LLAMA_SWAP_VERSION#v}-${LLAMA_CPP_BUILD}"
build_dir="$(mktemp -d)"
trap 'rm -rf -- "$build_dir"' EXIT

curl -fsSLo "$build_dir/Dockerfile.release" \
    "https://raw.githubusercontent.com/ValerioDolci/capy-flash/${CAPY_FLASH_VERSION}/docker/Dockerfile.release"

docker build --platform linux/amd64 \
    --file "$build_dir/Dockerfile.release" \
    --build-arg "VERSION=$CAPY_FLASH_VERSION" \
    --tag "$base_image" \
    "$build_dir"

docker build --platform linux/amd64 \
    --build-arg "CAPY_FLASH_IMAGE=$base_image" \
    --build-arg "LLAMA_SWAP_VERSION=$LLAMA_SWAP_VERSION" \
    --build-arg "LLAMA_CPP_BUILD=$LLAMA_CPP_BUILD" \
    --build-arg "LLAMA_CPP_CUDA_VERSION=$LLAMA_CPP_CUDA_VERSION" \
    --build-arg "LLAMA_CPP_BIN_SHA256=$LLAMA_CPP_BIN_SHA256" \
    --build-arg "LLAMA_CPP_CUDA_SHA256=$LLAMA_CPP_CUDA_SHA256" \
    --tag "$image" \
    "$root_dir"
