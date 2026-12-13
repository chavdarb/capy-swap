"""Shared request controls for the ladder and agent replay clients."""

import argparse
from functools import cache
import math
import os
from pathlib import Path


@cache
def dotenv_settings():
    path = Path(__file__).resolve().parents[2] / ".env"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return {}

    settings = {}
    for line in lines:
        name, separator, value = line.partition("=")
        name = name.strip()
        if not separator or name not in ("SERVER_BASE_URL", "SERVER_API_KEY"):
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] in ("'", '"') and value[-1] == value[0]:
            value = value[1:-1]
        settings[name] = value
    return settings


def server_setting(name):
    if name in os.environ:
        return os.environ[name]
    return dotenv_settings().get(name)


def server_base_url(explicit_url=None):
    return explicit_url or server_setting("SERVER_BASE_URL") or "http://127.0.0.1:8000"


def positive_int(value):
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("must be positive")
    return number


def finite_float(value):
    number = float(value)
    if not math.isfinite(number):
        raise argparse.ArgumentTypeError("must be finite")
    return number


def add_sampling_options(parser):
    parser.add_argument(
        "--server-defaults",
        action="store_true",
        help="omit implicit temperature/reasoning overrides; use server/model defaults",
    )
    parser.add_argument("--temperature", type=finite_float)
    parser.add_argument("--top-p", type=finite_float)
    parser.add_argument("--top-k", type=int)
    parser.add_argument("--min-p", type=finite_float)
    parser.add_argument("--presence-penalty", type=finite_float)
    parser.add_argument("--frequency-penalty", type=finite_float)
    parser.add_argument("--seed", type=int)
    parser.add_argument(
        "--reasoning-effort",
        choices=("none", "minimal", "low", "medium", "high", "xhigh", "max", "adaptive"),
    )


def sampling_options(args, default_reasoning=None):
    values = {} if args.server_defaults else {"temperature": 0}
    if not args.server_defaults and default_reasoning is not None:
        values["reasoning_effort"] = default_reasoning
    for key in (
        "temperature",
        "top_p",
        "top_k",
        "min_p",
        "presence_penalty",
        "frequency_penalty",
        "seed",
        "reasoning_effort",
    ):
        value = getattr(args, key)
        if value is not None:
            values[key] = value
    return values


def request_headers():
    headers = {"Content-Type": "application/json"}
    key = server_setting("SERVER_API_KEY")
    if key:
        headers["Authorization"] = "Bearer " + key
    return headers
