# capy-swap

Build a Docker image on Ubuntu that runs llama-swap in front of Capy-Flash and llama.cpp,
and serve it as one OpenAI-compatible endpoint for local AI coding.

## Why capy-swap?

capy-swap is for developers building a local AI coding server with two RTX 5060 Ti 16 GB cards. Developers need fast prompt processing, large context windows, and reliable performance. capy-swap packages model settings tuned for those GPUs, automated server setup, and an OpenCode plugin that discovers the available models and supplies presets.

I built it so one long-context Qwen session could implement a task in the background while I planned the next one in another. My previous vLLM setup was hard to tune around out-of-memory errors and slow to start. Capy-Flash started quickly enough to make switching models practical, and llama-swap gives OpenCode one endpoint for all five models.

## System requirements

| Component | Requirement |
|---|---|
| Operating system | Ubuntu 24.04 or later on x86-64 (`linux/amd64`) |
| GPUs | Two NVIDIA Blackwell GPUs with 16 GB of VRAM each |
| System RAM | At least 64 GB |
| Storage | About 220 GB free for a fresh install of all five models; the installed models occupy about 210 GB |

The bundled configuration uses both GPUs for each model and loads one model
at a time. The pinned Capy-Flash binary targets `sm120a`.

Building the image requires Docker with BuildKit, `curl`, and internet access.
Running it requires the NVIDIA Container Toolkit configured for Docker and
an NVIDIA driver that supports the CUDA 13.5 runtime bundled with llama.cpp.

## Run the server

1. Run `./scripts/build.sh`. It builds the Capy-Flash base first, then downloads and checksum-verifies llama-swap, llama.cpp, and its CUDA libraries for the final image. Edit `versions.env` to change the release pins and matching checksums. The current image is `capy-swap:0.18.0-280-b12977`.
2. Run `./scripts/download-models.sh` to prepare all five models under `models/`. It needs the Hugging Face CLI, Python dependencies for Inkling vision, and a few hundred GB of disk; see [Model downloads](#model-downloads).
3. Copy [`.env.example`](.env.example) to `.env` and adjust it for your installation, then run `./scripts/run.sh` in the foreground. By default, Docker publishes on `127.0.0.1:8000`. Set `BIND_ADDRESS` and `PORT` for a different listener, and `SERVER_BASE_URL` (without `/v1`) to the address that clients on your network can reach. Exported variables override `.env`. The local `.env` is excluded from Git and Docker builds. To protect the endpoint with a bearer token, set `SERVER_API_KEY`; see [API-key authentication](#api-key-authentication).

### Smoke test

Set `server_url` to the same URL as `SERVER_BASE_URL` in `.env`. If authentication is enabled, set `SERVER_API_KEY` in this Bash session to the same value configured on the server:

```bash
server_url=http://127.0.0.1:8000
auth=()
if [[ -n ${SERVER_API_KEY:-} ]]; then
    auth=(-H "Authorization: Bearer $SERVER_API_KEY")
fi
curl -fsS "${auth[@]}" "$server_url/v1/models"
```

The model list verifies that llama-swap is answering. The first inference request loads the model:

```sh
curl -fsS "${auth[@]}" "$server_url/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3.8-27B","messages":[{"role":"user","content":"Reply with exactly READY."}],"enable_thinking":false,"max_tokens":16}'
```

To check the llama.cpp backend, request `Gemma-4-31B`:

```sh
curl -fsS "${auth[@]}" "$server_url/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"model":"Gemma-4-31B","messages":[{"role":"user","content":"Reply with exactly READY."}],"max_tokens":16}'
```

## Use in OpenCode

The optional capy-swap plugin is standalone: it needs only the server URL and, for a protected
endpoint, the API key. Install it on the machine running OpenCode, not necessarily on the GPU box.

1. Install OpenCode on the client machine (validated with v2.6.4). The installer is a shell script that also
   needs `jq`, standard on Ubuntu 24.04; the plugin itself needs no runtime.
2. Clone this repository on that machine, for example `git clone https://github.com/chavdarb/capy-swap.git`.
3. Run the installer with the address of your llama-swap server:

   ```sh
   ./integrations/opencode/install-opencode.sh http://192.168.1.10:8000/v1
   ```

   The URL is the only configuration the plugin needs at install time. If you omit it, the
   installer prompts for it; `http://127.0.0.1:8000/v1` is the value for a server on the same machine.
4. For a protected endpoint, pass the API key during installation, either by exporting
   `SERVER_API_KEY` before the command or by accepting the interactive sign-in prompt.
5. Verify model discovery without loading a model with `/models` or `opencode models`, then
   pick a model such as `capy-swap/Qwen3.8-27B`.

The plugin keeps working after the terminal closes, and rerunning the installer updates the URL
while preserving your settings. See the [OpenCode integration guide](integrations/opencode/README.md)
for manual configuration, model presets, and tests.

## Validate and tag a release

Run releases locally on the GPU machine. You need the usual Docker and NVIDIA setup,
`openssl`, internet access for the build and client dependencies, and both GPUs free.
The smoke test loads `Qwen3.8-27B`, `Gemma-4-31B`, and `Inkling-2-Mini`; prepare those models first if needed:

```sh
./scripts/download-models.sh Qwen3.8-27B
./scripts/download-models.sh Gemma-4-31B
./scripts/download-models.sh Inkling-2-Mini
```

Run validation by itself from any checkout:

```sh
./scripts/validate-release.sh
```

This builds the pinned image and starts a temporary server and client on a private Docker
network without publishing a host port. It checks `/health`, API-key enforcement, and
discovery of all five configured models. It runs short requests against both backends
directly and through the OpenCode plugin, including an Inkling image attachment. The client
runs the plugin's checks and tests, installs the latest stable OpenCode (v2.6.4 in the recorded
validation), then registers the read-only plugin checkout using the normal installer and a
disposable key. A failure exits
nonzero and prints server logs. The containers and network are removed when the script exits.
This does not use your local `.env` or OpenCode config. Set `CAPY_SWAP_MODELS_DIR` if your
models are outside `models/`.

To tag a release, switch to `main` and commit any pending changes first:

```sh
./scripts/release.sh v0.1.0          # Validate and create a local annotated tag
./scripts/release.sh v0.1.0 --push   # Or validate, tag, and push only that tag to origin
```

Choose an unused `vMAJOR.MINOR.PATCH` tag, independent of the Docker image tag. The script
validates a snapshot of the exact commit and tags it only if validation passes and `main`
is still clean and at that commit. An incompatible latest OpenCode release blocks tagging.
There is no GitHub Actions runner, GitHub Release, or artifact publication. If the tag was
created locally and you want to publish it later, or if the push failed, retry just the push:

```sh
git push --no-follow-tags origin refs/tags/v0.1.0
```

## Model capacity and performance

Reference speeds on two RTX 5060 Ti 16 GB cards. Rates are medians from three single-client passes per model.

| Model | Context per request (tokens) | Shared KV cache (tokens) | Max concurrent requests | Prompt processing (tok/s) | Token generation (tok/s) |
|---|---:|---:|---:|---:|---:|
| Qwen3.8-27B | 262,144 | 432,640 | 2 | 5,641.2 | 85.0 |
| Qwen4-35B-A3B | 262,144 | 495,488 | 2 | 3,956.7 | 183.8 |
| Qwen3.8-Flash-Next | 262,144 | 524,288 | 2 | 2,235.2 | 104.2 |
| Inkling-2-Mini | 286,720 | 286,720 | 1 | 3,316.0 | 68.9 |
| Gemma-4-31B | 147,456 | 147,456 | 1 | 1,338.8 | 49.2 |

Flash-Next has enough KV cache for two requests at the full 262,144-token limit. Gemma's configured limit exceeds its reported 131,072-token training context.
Inkling's rates are from the 32K text benchmark with vision enabled. A separate request identified a circle's color in a 2560×2560 image at 284,648 total input tokens.

In a separate single-client Qwen3.8-27B benchmark, **Capy-Flash processed prompts nearly twice as fast as my previous vLLM setup**: 5,193 vs. 2,825 input tokens/s at 32K and 4,076 vs. 2,200 input tokens/s at 64K.

## Implementation details

### API-key authentication

Set `SERVER_API_KEY` in `.env` to a secret token (generate one with `openssl rand -hex 32`), then start or restart `./scripts/run.sh`. llama-swap requires that key for model listing and inference. Send `Authorization: Bearer <key>` with API requests; a missing or incorrect key returns `401`. An unset or empty key leaves authentication off. `/health` remains available without a key.

Benchmarks use `SERVER_API_KEY` automatically. In OpenCode, use `/connect` → **capy-swap** → **API key**. Use HTTPS when sending the key over the network. If you have an older image built with the `/v1/models` health check, rebuild it so Docker can check `/health` without credentials.

### Model downloads

The download script needs Bash, Python 3.10+, the [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli) (`hf` on `PATH`), and internet access to Hugging Face and GitHub. It reports a missing dependency without installing it. You do not need a local Capy-Flash checkout, Docker, or a GPU for this step.

```sh
./scripts/download-models.sh                      # Prepare all five models
./scripts/download-models.sh Gemma-4-31B          # Prepare one by its API ID
./scripts/download-models.sh --verify Gemma-4-31B # Check one model offline; no hf required
./scripts/download-models.sh --verify             # Check all installed files offline
```

The script pins the model revisions and verifies checksums. It builds the vision-enabled Flash-Next using Capy-Flash's pinned `add_vision.py`, which downloads only the donor's vision weights. The text-only artifact is staged under `models/.download/` and removed after the vision build is verified and installed. Downloads can be retried from staging; existing installed models are verified and reused, and invalid ones are reported without being replaced.

The Flash-Next build needs disk space for both its text input and its vision output at once, so it runs first. Verification reads the model data and can take several minutes.

`./scripts/download-models.sh Inkling-2-Mini` builds the image-enabled Inkling artifact for the existing API model ID. Use a Python environment with NumPy and CPU-capable PyTorch available to `python3`, for example:

```sh
python3 -m venv ~/.venvs/capy-swap
source ~/.venvs/capy-swap/bin/activate
python -m pip install numpy huggingface-hub
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
./scripts/download-models.sh Inkling-2-Mini
./scripts/download-models.sh --verify Inkling-2-Mini
```

The builder reuses a verified `models/inkling2-mini/` text install if present and fetches about 637 MB for the vision tower. Allow 23 GB free for the build, plus space for any missing text download (about 20.3 GB). The new artifact occupies about 21 GB under `models/inkling2-mini-nvfp4-vision/`. Once the vision artifact passes verification, a normal install removes the original text artifact, including on reruns with vision already installed. An installed vision artifact can be verified and the old text artifact cleaned up without `hf` or PyTorch. `--verify` never removes files. Rebuild the Docker image and restart the server to use the vision artifact.

`Gemma-4-31B` uses [Unsloth's Gemma 4 31B instruction-tuned QAT GGUF](https://huggingface.co/unsloth/gemma-4-31B-it-qat-GGUF), quantized as `UD-Q4_K_XL`, with an F16 vision projector and the recommended Q4_0 MTP drafter. The three files take about **18.8 GB** under `models/gemma-4-31b/`. Rerunning the download command for an existing Gemma installation verifies the model and projector and adds the drafter. The deployment uses up to three speculative draft tokens and configures a 147,456-token KV cache pool with `q8_0` keys and values for a single request.

`config/llama-swap.yaml` registers `Qwen3.8-27B`, `Qwen4-35B-A3B`, `Qwen3.8-Flash-Next`, and `Inkling-2-Mini` with Capy-Flash, and `Gemma-4-31B` with llama.cpp. Each uses GPUs 0 and 1, so llama-swap runs one model at a time. Both the model directory and the config are mounted read-only.

### Benchmarks

Run the self-contained prefill/decode ladder or agent-history replay against any configured model
through llama-swap. Copy [`.env.example`](.env.example) to `.env` to set the benchmark server URL
and optional API key for your environment. See [the benchmark guide](bench/README.md) for commands,
options, and result interpretation.

### OpenCode plugin

The installer registers the plugin directory in OpenCode's global config with the `baseURL` you pass. It is a shell script needing only OpenCode and `jq`, and it reads no repository configuration: the URL comes from the argument or an interactive prompt, and the API key from `SERVER_API_KEY`, an interactive sign-in, or `/connect` → **capy-swap** → **API key** later. Keep the checkout at the registered path; rerunning the installer updates the URL while preserving existing settings and preset overrides.

The plugin discovers models from `/v1/models`, applies per-model presets for sampling, thinking
variants, and output ceilings, and refreshes the catalog once a minute. For manual configuration,
preset overrides, and how to run the plugin's tests, see the
[OpenCode integration guide](integrations/opencode/README.md).
