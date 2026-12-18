# capy-swap for OpenCode

The plugin discovers models from llama-swap and adds an optional API-key connection to OpenCode. It targets OpenCode v2.5.1 and runs directly from [`index.ts`](index.ts).

## Install

The plugin is standalone: it needs only the server URL and, for a protected endpoint, the API key. On the machine running the OpenCode server, install OpenCode v2.5.1, clone this repository, and run the installer with your server's address:

```sh
./integrations/opencode/install-opencode.sh http://192.168.1.10:8000/v1
```

The URL must end in `/v1`; `http://127.0.0.1:8000/v1` is the value for a server on the same machine. If you omit it, the installer prompts in a terminal. It reads no repository configuration, so no `.env` is involved. Use HTTPS for a protected endpoint. The installer is a shell script needing only OpenCode and `jq` (standard on Ubuntu 24.04); the plugin itself needs no runtime because OpenCode runs [`index.ts`](index.ts) directly. It edits the JSON config `opencode.json`, preserving unrelated settings; a commented `opencode.jsonc` cannot be edited safely, so the installer prints the entry to add by hand. Keep the checkout at the registered path. Rerunning the installer updates the URL while preserving existing settings and preset overrides.

For a protected endpoint, pass the API key during installation by exporting `SERVER_API_KEY` first or piping the key with `--api-key-stdin`, or accept the interactive sign-in prompt. Noninteractive sign-in passes the key as an argument to the OpenCode CLI; prefer the interactive prompt on a shared machine. You can also sign in later with `/connect` → **capy-swap** → **API key**. Skip sign-in for an unprotected endpoint.

To configure manually, add this entry to `plugins` in your global config:

```json
{
  "package": "/absolute/path/to/capy-swap/integrations/opencode",
  "options": {
    "baseURL": "http://127.0.0.1:8000/v1"
  }
}
```

## Upgrading from the llama-swap plugin name

Earlier versions registered the plugin as `llama-swap`. Rerun the installer to update the config entry, then sign in again with `/connect` → **capy-swap** → **API key**. The old `llama-swap` sign-in no longer applies, and model references change from `llama-swap/...` to `capy-swap/...`.

## Verify

Run `/models` or `opencode models` to check discovery without loading a model. If the catalog is missing, verify that `/v1/models` is reachable from the OpenCode server and that any required key is valid. Use `/reload` if an open TUI hasn't picked up the config change.

To test inference with a deployed model:

```sh
opencode run --model 'capy-swap/Qwen3.8-27B#thinking-off' -- 'Reply with exactly READY.'
```

## Model presets

The catalog refreshes once a minute and when the active credential changes. Context and vision support come from `/v1/models`. If a catalog omits input modalities, the bundled preset can declare `vision: true`. Tool support follows `capabilities.function_calling`; if that field is missing, tools are enabled for the bundled models.

[`model-presets.json`](model-presets.json) defines the sampling, thinking variants, output ceilings, and image-input support. The Qwen presets replay earlier reasoning in `reasoning_content`. Titles and transient generation use the non-thinking Qwen profile or Inkling's minimum effort (`none`); compaction uses `low`. Ordinary agent turns keep their selected variant. Every bundled model caps output at 65,536 tokens, bounded by the deployed context.

- The Qwen presets follow the [27B](https://huggingface.co/Qwen/Qwen3.8-27B#best-practices), [Flash-Next](https://huggingface.co/Qwen/Qwen3.8-Flash-Next#best-practices), and [Qwen4](https://huggingface.co/Qwen/Qwen4-35B-A3B#best-practices) model cards. Flash-Next defaults to `xhigh` and Qwen4 to `high`.
- Inkling-2-Mini defaults to `high` (`0.9`) per its [chat template](https://huggingface.co/thinkingmachines/Inkling-2-Mini/blob/main/chat_template.jinja). Reasoning is extracted from `reasoning_content` like the Qwen presets. Even at `none`, it still runs all three loop passes. The preset uses `top_k: 20` because [Capy-Flash v0.17.4](https://github.com/ValerioDolci/capy-flash/blob/v0.17.4/src/runtime/contract/sampling.cpp) caps top-k at 20 and resolves `0` to 20.
  The deployed vision artifact accepts image attachments under the same model ID. Try `opencode run --model 'capy-swap/Inkling-2-Mini#none' --file screenshot.png -- 'Describe this screenshot.'`.
- Gemma-4-31B uses the [QAT guide's](https://unsloth.ai/docs/models/gemma-4/qat) temperature 1.0, top-p 0.95, and top-k 64. Thinking is enabled for agent turns and compaction; `thinking-off`, titles, and transient generation disable it. Reasoning is sent as `reasoning_content` without enabling Qwen's `preserve_thinking`. Tool-call and reasoning history behavior depends on the llama.cpp build and the template embedded in the GGUF; test multi-step tool use before substituting a custom template.
- The Qwen presets repeat their base sampling and their `title` and `generate` blocks verbatim on purpose. `model-presets.json` is plain data without shared references, and keeping each model's full profile in one block matches the model cards above and keeps overrides, which replace individual fields, easy to reason about per model.

Add `modelPresets` alongside `baseURL` in the plugin's `options`. Use the exact ID returned by `/v1/models`:

```json
{
  "modelPresets": {
    "Qwen3.8-Flash-Next": {
      "body": { "reasoning_effort": "medium", "preserve_thinking": false },
      "limit": { "output": 65536 },
      "auxiliary": {
        "compaction": { "body": { "reasoning_effort": "medium" } },
        "generate": null
      },
      "variants": {
        "thinking-off": { "sampling": { "temperature": 0.6 } }
      }
    }
  }
}
```

Overrides replace individual top-level fields within `sampling` or `body`. Sampling accepts `temperature`, `topP`, and `presencePenalty`; `body` accepts backend request fields. Variants inherit base model settings, so keep inherited and overridden thinking fields consistent. Set a variant to `null` to remove it, an auxiliary preset to `null` to use OpenCode's normal request behavior, or `limit.output` to `null` to restore OpenCode's default ceiling.

## Run tests

Plugin development and tests use Node.js 24 or later (the installer itself does not need Node.js).
From `integrations/opencode/`, run:

```sh
npm install --no-package-lock
npm test
```

`npm test` type-checks the plugin with the checked-in `tsconfig.json` and then runs the tests. The tests load the plugin source and exercise its hooks and catalog sync with a mocked OpenCode context and catalog. They don't start OpenCode or require a running inference server.

## Lint and format

Use Biome with the checked-in `biome.json`:

```sh
npm run check
npm run format
```

`check` verifies formatting, lint rules, and TypeScript types without changing files; `format` applies formatting. The Bash installer is outside Biome's scope.
