#!/usr/bin/env bash
set -euo pipefail

usage() {
    echo "Usage: $0 vMAJOR.MINOR.PATCH [--push]"
}

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    usage
    exit 0
fi
tag=${1:-}
if [[ ! $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ||
    (($# > 2)) || [[ $# == 2 && $2 != --push ]]; then
    usage >&2
    exit 2
fi

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
models_dir="$(realpath -m -- "${CAPY_SWAP_MODELS_DIR:-$root_dir/models}")"
cd -- "$root_dir"

check_checkout() {
    local branch status
    branch="$(git symbolic-ref --quiet --short HEAD)" || branch=
    status="$(git status --porcelain --untracked-files=all)"
    if [[ $branch != main || -n $status ]]; then
        echo "Release requires a clean checkout on main." >&2
        exit 1
    fi
}

check_checkout
commit="$(git rev-parse HEAD)"
ref="refs/tags/$tag"
if git show-ref --verify --quiet "$ref"; then
    echo "Tag $tag already exists locally." >&2
    exit 1
fi
if [[ ${2:-} == --push ]]; then
    remote_tag="$(git ls-remote --refs --tags origin "$ref")"
    if [[ -n $remote_tag ]]; then
        echo "Tag $tag already exists on origin." >&2
        exit 1
    fi
fi

# Validate the exact candidate even if another process edits the checkout during the run.
snapshot="$(mktemp -d)"
trap 'rm -rf -- "$snapshot"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git archive "$commit" | tar -x -C "$snapshot"
(
    cd -- "$snapshot"
    CAPY_SWAP_MODELS_DIR="$models_dir" ./scripts/validate-release.sh
)

check_checkout
if [[ $(git rev-parse HEAD) != "$commit" ]]; then
    echo "main moved during validation; no tag was created." >&2
    exit 1
fi

git tag --annotate --message "Release $tag" "$tag" "$commit"
echo "Created annotated tag $tag at $commit."
if [[ ${2:-} == --push ]]; then
    git push --no-follow-tags origin "$ref:$ref"
fi
