# Local inference server

Build a Docker image on Ubuntu that runs llama-swap in front of Capy-Flash. The planned second engine is llama.cpp; this image does not install it yet.

## Build and run

You need Docker with BuildKit, `curl`, and internet access to build. The pinned Capy-Flash release image uses an `x86_64` binary targeting NVIDIA `sm120a`; running models requires a compatible GPU, the NVIDIA driver, and the NVIDIA Container Toolkit configured for Docker.

1. Run `./scripts/build.sh`. It builds the Capy-Flash base first, then downloads and checksum-verifies llama-swap in the final image. Edit `versions.env` to change the release pins. The initial result is `capy-swap:0.17.4-280`.
2. Run `./scripts/download-models.sh` to prepare all four models under `models/`. `config/llama-swap.yaml` registers `Qwen3.8-27B`, `Qwen4-35B-A3B`, `Qwen3.8-Flash-Next`, and `Inkling-2-Mini`. Each uses GPUs 0 and 1, so llama-swap runs one model at a time. Both the model directory and the config are mounted read-only.
3. Run `./scripts/run.sh` in the foreground. It publishes on `127.0.0.1:8000`. Set `BIND_ADDRESS` or `PORT` to override the host address or port.

### Model downloads

The download script needs Bash, Python 3.10+, the [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli) (`hf` on `PATH`), and internet access to Hugging Face and GitHub. It reports a missing dependency without installing it. You do not need a local Capy-Flash checkout, Docker, or a GPU for this step.

```sh
./scripts/download-models.sh                     # Prepare all four models
./scripts/download-models.sh Qwen3.8-Flash-Next   # Prepare one by its API ID
./scripts/download-models.sh --verify            # Check all installed files offline; no hf required
```

The script pins the model revisions and verifies checksums. It builds the vision-enabled Flash-Next using Capy-Flash's pinned `add_vision.py`, which downloads only the donor's vision weights. The text-only artifact is staged under `models/.download/` and removed after the vision build is verified and installed. Downloads can be retried from staging; existing installed models are verified and reused, and invalid ones are reported without being replaced.

Allow about **220 GB free** for a fresh install: the Flash-Next build needs both its text input and its vision output at once, so it runs first. The four installed models occupy about **190 GB**. Verification reads the model data and can take several minutes.

### Smoke test

Check llama-swap from another terminal:

```sh
curl -fsS http://127.0.0.1:8000/v1/models
```

The model list verifies that llama-swap is answering. The first inference request loads the model:

```sh
curl -fsS http://127.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3.8-27B","messages":[{"role":"user","content":"Reply with exactly READY."}],"enable_thinking":false,"max_tokens":16}'
```


### Benchmarks

Run the self-contained prefill/decode ladder or agent-history replay against any configured model
through llama-swap. See [the benchmark guide](bench/README.md) for commands, options, and result
interpretation.

### OpenCode v2

The optional llama-swap plugin discovers deployed models in OpenCode v2.5.1. With OpenCode and Node.js with npm installed, run:

```sh
./integrations/opencode/install-opencode.sh
```

See the [OpenCode integration guide](integrations/opencode/README.md) for configuration, model presets, and tests.
