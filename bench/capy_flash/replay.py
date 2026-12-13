#!/usr/bin/env python3
# Modified for capy-swap from the Capy-Flash benchmark client.
"""Stream the bundled coding-agent history, preserving turn order per session.

Usage: replay.py URL MODEL sessions.json out.jsonl [--max-tokens N]
Use --concurrency to replay multiple independent sessions at once.
The default requests are greedy; --server-defaults inherits server/model sampling.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import statistics
import threading
import time
import urllib.request
from pathlib import Path

from ladder import environment, from_server_log
from request_options import (
    add_sampling_options,
    positive_int,
    request_headers,
    sampling_options,
    server_base_url,
)


def replay_turn(url, model, messages, max_tokens, timeout, sampling):
    body = json.dumps(
        {
            "model": model,
            "messages": messages,
            "max_tokens": max_tokens,
            "stream": True,
            "stream_options": {"include_usage": True},
            **sampling,
        }
    ).encode()
    t0 = time.monotonic()
    first = last = None
    usage, timings = {}, {}
    finish_reason = None
    done = False
    error = None
    try:
        req = urllib.request.Request(url.rstrip("/") + "/v1/chat/completions", body, request_headers())
        with urllib.request.urlopen(req, timeout=timeout) as response:
            for line in response:
                line = line.decode().strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    done = True
                    break
                chunk = json.loads(data)
                if chunk.get("error"):
                    raise RuntimeError(f"stream error: {chunk['error']}")
                usage = chunk.get("usage") or usage
                timings = chunk.get("timings") or timings
                for choice in chunk.get("choices", []):
                    finish_reason = choice.get("finish_reason") or finish_reason
                    delta = choice.get("delta", {})
                    if any(
                        delta.get(key)
                        for key in ("content", "reasoning_content", "reasoning", "tool_calls")
                    ):
                        now = time.monotonic()
                        first = first if first is not None else now
                        last = now
        if not done or finish_reason is None:
            raise RuntimeError("incomplete stream: missing finish_reason or [DONE]")
        if "completion_tokens" not in usage:
            raise RuntimeError("stream has no completion-token usage")
    except Exception as exception:
        error = str(exception)[:500]
    ct = usage.get("completion_tokens")
    return {
        "prompt_tokens": usage.get("prompt_tokens"),
        "cached_tokens": (usage.get("prompt_tokens_details") or {}).get("cached_tokens"),
        "completion_tokens": ct,
        "ttft_s": first - t0 if first is not None else None,
        "total_s": time.monotonic() - t0,
        # Client streaming bursts can inflate this rate: compare server_decode_tps instead.
        "decode_tps": (ct - 1) / (last - first)
        if ct and ct > 1 and first is not None and last > first
        else None,
        "server_decode_tps": timings.get("predicted_per_second"),
        "timings": timings,
        "finish_reason": finish_reason,
        "error": error,
    }


def replay_session(
    url, model, system_prompt, session, session_index, max_tokens, timeout, sampling, on_record
):
    """Replay one session sequentially; separate sessions may run in parallel."""
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": session["task"]},
    ]
    for turn_index, turn in enumerate(session["turns"]):
        messages.extend(
            [
                {"role": "assistant", "content": turn["assistant"]},
                {"role": "user", "content": turn["tool"]},
            ]
        )
        on_record(
            {
                "session": session_index,
                "turn": turn_index,
                **replay_turn(url, model, messages, max_tokens, timeout, sampling),
            }
        )


def summarize(records, wall_s, concurrency):
    ok = [r for r in records if not r["error"]]
    ttft = sorted(r["ttft_s"] for r in ok if r["ttft_s"] is not None)
    rates = [r["server_decode_tps"] for r in ok if r["server_decode_tps"]]
    print(
        f"\nturns {len(records)}, ok {len(ok)}, failed {len(records) - len(ok)}"
        f" | session concurrency {concurrency}"
    )
    if ttft:
        print(
            f"TTFT median {statistics.median(ttft):.2f} s, "
            f"p90 {ttft[int(0.9 * (len(ttft) - 1))]:.2f} s"
        )
    if rates:
        print(f"server-side decode median {statistics.median(rates):.1f} tok/s ({len(rates)} turns)")
    else:
        print("server-side decode unavailable (no positive server timings in successful responses)")
    print(f"total request wall time {sum(r['total_s'] for r in records):.1f} s (including failures)")
    tokens = sum(r["completion_tokens"] or 0 for r in ok)
    if wall_s > 0:
        print(f"run wall time {wall_s:.1f} s | aggregate output throughput {tokens / wall_s:.1f} tok/s")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("model")
    parser.add_argument("sessions")
    parser.add_argument("out", help="new JSONL file; refuses to append unrelated runs")
    parser.add_argument("--max-tokens", type=positive_int, default=256)
    parser.add_argument("--timeout", type=float, default=1800)
    parser.add_argument("--session-limit", type=positive_int)
    parser.add_argument("--turn-limit", type=positive_int, help="maximum turns per session")
    parser.add_argument(
        "--concurrency",
        type=positive_int,
        default=1,
        help="number of independent sessions to replay simultaneously (default: 1)",
    )
    parser.add_argument("--server-log", default="")
    parser.add_argument("--note", default="")
    add_sampling_options(parser)
    args = parser.parse_args()
    args.url = server_base_url(args.url)
    sampling = sampling_options(args)
    with open(args.sessions) as source:
        sessions = json.load(source)
    selected_sessions = sessions["sessions"][: args.session_limit]
    effective_concurrency = min(args.concurrency, len(selected_sessions)) or 1
    output = Path(args.out)
    output.parent.mkdir(parents=True, exist_ok=True)
    records = []
    with output.open("x") as destination:
        metadata = {
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "model": args.model,
            "note": args.note,
            "config": {
                "url": args.url,
                "sessions": str(Path(args.sessions).resolve()),
                "max_tokens": args.max_tokens,
                "session_limit": args.session_limit,
                "turn_limit": args.turn_limit,
                "concurrency": args.concurrency,
                "sampling_overrides": sampling,
            },
            "environment": environment(),
            "server": from_server_log(args.server_log),
        }
        with Path(str(output) + ".meta.json").open("w") as meta:
            json.dump(metadata, meta, indent=2)
        print(f"request sampling overrides: {json.dumps(sampling)} (omitted fields use server defaults)")
        print(f"writing {output}", flush=True)
        write_lock = threading.Lock()

        def record_result(record):
            with write_lock:
                records.append(record)
                destination.write(json.dumps(record) + "\n")
                destination.flush()
                print(
                    f"s{record['session']} t{record['turn']:02d}"
                    f" prompt {record['prompt_tokens']} cached {record['cached_tokens']}"
                    f" | TTFT {record['ttft_s']} s"
                    f" | server decode {record['server_decode_tps']} tok/s"
                    f" | error {record['error']}",
                    flush=True,
                )

        run_started = time.monotonic()
        with ThreadPoolExecutor(max_workers=effective_concurrency) as executor:
            futures = [
                executor.submit(
                    replay_session,
                    args.url,
                    args.model,
                    sessions["system"],
                    {
                        **session,
                        "turns": session["turns"][: args.turn_limit],
                    },
                    si,
                    args.max_tokens,
                    args.timeout,
                    sampling,
                    record_result,
                )
                for si, session in enumerate(selected_sessions)
            ]
            # Each worker logs completed turns immediately; each session still
            # awaits a turn before sending its next request.
            for future in futures:
                future.result()
        run_wall_s = time.monotonic() - run_started
    summarize(records, run_wall_s, effective_concurrency)
    print(f"wrote {output} and {output}.meta.json")
    return int(any(r["error"] for r in records))


if __name__ == "__main__":
    raise SystemExit(main())
