# Benchmarks

Self-contained clients for measuring models served by this project. The scripts use the OpenAI
chat-completions API exposed by llama-swap and do not require a separate Capy-Flash checkout,
GPU-side tools, or Python packages. Python 3.11+ is required.

## Server settings

Copy [`.env.example`](../.env.example) to `.env` in the repository root and set:

| Variable | Value |
|---|---|
| `SERVER_BASE_URL` | Server URL including the port, without `/v1`. Defaults to `http://127.0.0.1:8000`. Set it to the address reachable from the benchmark machine. |
| `SERVER_API_KEY` | Optional bearer token, used for both model listing and inference. Set it to the key required by the server. `scripts/run.sh` also uses this setting to enable [server-side authentication](../README.md#api-key-authentication). |

Use one `NAME=value` assignment per line. Values can be quoted; use separate lines for comments.
The benchmark clients read `.env` from the checkout regardless of the current directory. The file
is ignored by Git and excluded from the Docker build context. The same file can set the server-side
`BIND_ADDRESS` and `PORT` for `scripts/run.sh`.

Exported variables override `.env`. For a benchmark run, `--url URL` takes precedence over
`SERVER_BASE_URL`. Set `SERVER_API_KEY` to an empty value to override a key from `.env` for one run.

## Run a benchmark

With the server running, run a benchmark from the repository root:

```bash
# List the model IDs currently exposed by llama-swap
./bench/bench_prefill.sh
./bench/bench_agent.sh

# Cold-prefill and decode ladder (defaults: 8k–128k, 3 passes, 256 output tokens)
./bench/bench_prefill.sh Qwen3.8-27B --sizes 8000,32000 --passes 1 --max-tokens 128 \
  --note "baseline"

# Agent-history replay (short smoke run)
./bench/bench_agent.sh Qwen3.8-27B --session-limit 1 --turn-limit 2 \
  --max-tokens 64 --note "baseline"

# Two independent sessions in parallel; turns remain ordered within each session
./bench/bench_agent.sh Qwen3.8-27B --session-limit 2 --concurrency 2 \
  --note "two-session concurrency"
```

Use any model ID listed by either wrapper without arguments, such as `Qwen4-35B-A3B`,
`Qwen3.8-Flash-Next`, or `Inkling-2-Mini`.

Results are written to `bench/results/` by default (ignored by Git). Choose an explicit destination
with `--out FILE`; all remaining options are passed to the corresponding Python client. Run
`./bench/bench_prefill.sh MODEL --help` or `./bench/bench_agent.sh MODEL --help` to see the client
options.

The wrappers use `--server-defaults`: sampling/reasoning fields are omitted unless explicitly
provided, so server/model defaults apply. To compare a particular request configuration, pass the
same explicit overrides to every run, for example `--temperature 0 --reasoning-effort none`. Results
record the requested overrides, but omitted values are not a record of server-resolved settings.

## What the tests measure

- **Prefill ladder:** for each target context, sends a fresh prompt for cold prefill, then repeats
  that prompt to measure decode. It reports server-side prefill/decode rates and draft acceptance
  (when provided). Defaults are 8k, 16k, 32k, 64k, and 128k approximate context sizes, three passes,
  and 256 generated tokens. Customize with `--sizes`, `--passes`, and `--max-tokens`.
- **Agent replay:** replays the bundled 53-turn synthetic coding-agent history sequentially and
  records time to first token, server decode rate, and cache use. Reduce workload with
  `--session-limit` and `--turn-limit`. Use `--concurrency N` to replay up to N independent sessions
  concurrently; turns within each session stay sequential. The default is 1. Its summary reports
  both per-request rates and aggregate output throughput over the whole run.

Both workloads are text-only and do not measure vision. The prefill ladder is single-client; agent
replay is single-client by default and exercises concurrent sessions only when `--concurrency` is
greater than 1. Keep unrelated clients idle and compare the same workloads and request settings.
For reliable comparisons, first send a small request to load the selected model, then begin the
benchmark. Restart the server between settings that must have a fresh process/model state. Record
the exact engine options in `--note` or `--server-log`; the benchmark cannot infer all settings from
the proxy.

## Included client source

The ladder and agent replay clients are adapted from the Apache-2.0-licensed Capy-Flash project:
[Neroued/ninfer](https://github.com/Neroued/ninfer), `bench/capy_flash/` (upstream checkout
`085bfe3c`). The replay session data is copied unchanged from that revision.
`request_options.py` provides shared request handling for the adapted clients.
See `bench/capy_flash/NOTICE` for attribution and the repository-root `LICENSE` for the license text.
