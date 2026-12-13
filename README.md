# Local inference server

Build a Docker image on Ubuntu that runs llama-swap in front of Capy-Flash and llama.cpp.

## Build and run

You need Docker with BuildKit, `curl`, and internet access to build. The pinned Capy-Flash release image uses an `x86_64` binary targeting NVIDIA `sm120a`. The llama.cpp v1.1.1 build (`b12977`) uses the Ubuntu x64 CUDA 13.5 binaries and bundled runtime. Running models requires compatible GPUs, an NVIDIA driver that supports the runtime, and the NVIDIA Container Toolkit configured for Docker.

1. Run `./scripts/build.sh`. It builds the Capy-Flash base first, then downloads and checksum-verifies llama-swap, llama.cpp, and its CUDA libraries for the final image. Edit `versions.env` to change the release pins and matching checksums. The current image is `capy-swap:0.17.4-280-b12977`.
2. Run `./scripts/download-models.sh` to prepare all five models under `models/`. `config/llama-swap.yaml` registers `Qwen3.8-27B`, `Qwen4-35B-A3B`, `Qwen3.8-Flash-Next`, and `Inkling-2-Mini` with Capy-Flash, and `Gemma-4-31B` with llama.cpp. Each uses GPUs 0 and 1, so llama-swap runs one model at a time. Both the model directory and the config are mounted read-only.
3. Copy [`.env.example`](.env.example) to `.env` and adjust it for your installation, then run `./scripts/run.sh` in the foreground. By default, Docker publishes on `127.0.0.1:8000`. Set `BIND_ADDRESS` and `PORT` for a different listener, and `SERVER_BASE_URL` (without `/v1`) to the address that benchmarks and OpenCode can reach. Exported variables override `.env`. The local `.env` is excluded from Git and Docker builds.

### Model downloads

The download script needs Bash, Python 3.10+, the [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli) (`hf` on `PATH`), and internet access to Hugging Face and GitHub. It reports a missing dependency without installing it. You do not need a local Capy-Flash checkout, Docker, or a GPU for this step.

```sh
./scripts/download-models.sh                      # Prepare all five models
./scripts/download-models.sh Gemma-4-31B          # Prepare one by its API ID
./scripts/download-models.sh --verify Gemma-4-31B # Check one model offline; no hf required
./scripts/download-models.sh --verify             # Check all installed files offline
```

The script pins the model revisions and verifies checksums. It builds the vision-enabled Flash-Next using Capy-Flash's pinned `add_vision.py`, which downloads only the donor's vision weights. The text-only artifact is staged under `models/.download/` and removed after the vision build is verified and installed. Downloads can be retried from staging; existing installed models are verified and reused, and invalid ones are reported without being replaced.

Allow about **220 GB free** for a fresh install: the Flash-Next build needs both its text input and its vision output at once, so it runs first. The five installed models occupy about **210 GB**. Verification reads the model data and can take several minutes.

`Gemma-4-31B` uses [Unsloth's Gemma 4 31B instruction-tuned QAT GGUF](https://huggingface.co/unsloth/gemma-4-31B-it-qat-GGUF), quantized as `UD-Q4_K_XL`, with an F16 vision projector and the recommended Q4_0 MTP drafter. The three files take about **18.8 GB** under `models/gemma-4-31b/`. Rerunning the download command for an existing Gemma installation verifies the model and projector and adds the drafter. The deployment uses up to three speculative draft tokens and configures a 147,456-token KV cache pool with `q8_0` keys and values shared by two concurrent requests.

### Smoke test

Set `server_url` to the same URL as `SERVER_BASE_URL` in `.env`, then check llama-swap from another terminal:

```sh
server_url=http://127.0.0.1:8000
curl -fsS "$server_url/v1/models"
```

The model list verifies that llama-swap is answering. The first inference request loads the model:

```sh
curl -fsS "$server_url/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3.8-27B","messages":[{"role":"user","content":"Reply with exactly READY."}],"enable_thinking":false,"max_tokens":16}'
```

To check the llama.cpp backend, request `Gemma-4-31B`:

```sh
curl -fsS "$server_url/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"model":"Gemma-4-31B","messages":[{"role":"user","content":"Reply with exactly READY."}],"max_tokens":16}'
```

### Benchmarks

Run the self-contained prefill/decode ladder or agent-history replay against any configured model
through llama-swap. Copy [`.env.example`](.env.example) to `.env` to set the benchmark server URL
and optional API key for your environment. See [the benchmark guide](bench/README.md) for commands,
options, and result interpretation.

### OpenCode v2

The optional llama-swap plugin discovers deployed models in OpenCode v2.5.1. With OpenCode and Node.js with npm installed, run:

```sh
./integrations/opencode/install-opencode.sh
```

See the [OpenCode integration guide](integrations/opencode/README.md) for configuration, model presets, and tests.
