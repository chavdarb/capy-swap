# Local inference server

- `./scripts/build.sh` builds the pinned Capy-Flash base before the final image. Change release pins in `versions.env`; both build and run scripts derive the final image tag from it.
- The Capy-Flash base ships `ninfer-serve` for `linux/amd64` and NVIDIA `sm120a`. The final image runs llama-swap and adds llama.cpp's Ubuntu x64 CUDA build under `/opt/llama.cpp`. Set its library path on the llama.cpp model entry so it uses its own CUDA runtime.
- `./scripts/run.sh` mounts `models/` and `config/llama-swap.yaml` read-only. In model commands, use container paths under `/models/` and llama-swap's `${PORT}` macro for the backend port.
- `curl -fsS http://127.0.0.1:8000/v1/models` checks the proxy and lists the configured models without loading them. Each Capy-Flash entry uses both GPUs. Keep any shards and draft shortlist beside the `.ninfer` file.
