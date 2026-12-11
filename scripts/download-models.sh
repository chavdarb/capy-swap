#!/usr/bin/env bash
set -euo pipefail

if ! command -v python3 >/dev/null; then
    echo "download-models: Python 3.10 or newer is required (python3 was not found on PATH)" >&2
    exit 1
fi
if ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
    echo "download-models: Python 3.10 or newer is required" >&2
    exit 1
fi

exec python3 "$(dirname -- "${BASH_SOURCE[0]}")/download-models.py" "$@"
