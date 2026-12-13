# Local inference server

- `./scripts/build.sh` builds the pinned Capy-Flash base before the final image. Change release pins in `versions.env`; both build and run scripts derive the final image tag from it. When bumping `LLAMA_CPP_BUILD`, update both `LLAMA_CPP_*_SHA256` pins and rebuild before running, because the image tag changes.
- The Capy-Flash base ships `ninfer-serve` for `linux/amd64` and NVIDIA `sm120a`. The final image runs llama-swap and adds llama.cpp's Ubuntu x64 CUDA build under `/opt/llama.cpp`. Set its library path on the llama.cpp model entry so it uses its own CUDA runtime.
- `./scripts/run.sh` mounts `models/` and `config/llama-swap.yaml` read-only. In model commands, use container paths under `/models/` and llama-swap's `${PORT}` and `${MODEL_ID}` macros. Because the config is bind-mounted, config-only changes need only a `run.sh` restart, not a rebuild.
- Every model entry in `config/llama-swap.yaml` uses both GPUs, so llama-swap loads one model at a time via the `both-gpus` swap group.
- Set `SERVER_API_KEY` (exported or in the local `.env`) to protect the endpoint: `run.sh` then mounts `config/api-key.yaml` into `/etc/llama-swap/auth.d`. The Docker health check relies on `/health` staying keyless.
- `./bench/bench_prefill.sh` with no arguments checks the proxy and lists configured models without loading them. Deployment settings live in the local `.env`; see `.env.example`. Keep any shards and draft shortlist beside the `.ninfer` file.
- `./scripts/download-models.sh` prepares models with pinned revisions; `--verify` checks installed files offline, and builds stage under `models/.download/`.
- For the OpenCode plugin, follow `integrations/opencode/AGENTS.md` (`npm run check` and `npm test` run in that directory).
