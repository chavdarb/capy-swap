#!/usr/bin/env python3
"""List model IDs exposed by an OpenAI-compatible /v1/models endpoint."""

import json
import os
import sys
import urllib.error
import urllib.request


DEFAULT_URL = "http://127.0.0.1:8000"


def main():
    base_url = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("CAPY_BASE_URL", DEFAULT_URL)).rstrip("/")
    headers = {}
    api_key = os.environ.get("CAPY_API_KEY")
    if api_key:
        headers["Authorization"] = "Bearer " + api_key

    request = urllib.request.Request(base_url + "/v1/models", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = json.load(response)
    except (OSError, urllib.error.URLError, json.JSONDecodeError) as error:
        print(f"Could not list models from {base_url}/v1/models: {error}", file=sys.stderr)
        return 1

    models = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(models, list):
        print(f"Unexpected model-list response from {base_url}/v1/models", file=sys.stderr)
        return 1
    if not models:
        print(f"No models available at {base_url}")
        return 0

    for model in models:
        if isinstance(model, dict) and isinstance(model.get("id"), str):
            print(model["id"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
