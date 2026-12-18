# Issue: catalog context window ignored when llama-swap reports `max_input_tokens`

> **Status: Resolved.** Fixed in `index.ts` with regression tests in `test/plugin.test.js`;
> `npm run check` and `npm test` pass (14/14). See [Resolution](#resolution).

## Summary

The `llama-swap` OpenCode plugin derives a model's context window only from `meta.n_ctx`,
`context_length`, or `context_window` in the `/v1/models` catalog response. The current
llama-swap server reports the window as **`max_input_tokens`**, which the plugin never
reads. For a model whose catalog entry exposes only `max_input_tokens` (e.g.
`Qwen4-35B-A3B`), the plugin falls back to OpenCode's default model limits
(`context: 200000`), so automatic compaction fires around **170K** tokens instead of near
the model's real **262,144** window.

## Symptom

- Long sessions on `Qwen4-35B-A3B` (and any model whose catalog entry carries only
  `max_input_tokens`) are auto-compacted far earlier than the configured 256K window.
- Observed in session `ses_d76e49e24ffeoMjOsJ3kdmV5wq` (model `Qwen4-35B-A3B`,
  provider `llama-swap`): the `reason: "auto"` compaction message is created immediately
  after the assistant turn at seq 460. The previous assistant turn (seq 448) did not
  trigger it.

## Root cause

`buildModelInfo` in `index.ts` (lines 174–206) computes the context window:

```ts
const context = [entry.meta?.n_ctx, entry.context_length, entry.context_window].find(
  (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0,
)
```

- The `CatalogModel` type (lines 159–166) does not declare `max_input_tokens`.
- When none of the three known fields is present, `context` is `undefined` and the `limit`
  falls back to OpenCode's defaults (lines 191–194): `{ ...model.limit, output: ... }`,
  where `model.limit` comes from `Model.Info.default` = `{ context: 200000, output: 32000 }`.

## Evidence

1. Actual server response for the affected model (`GET /v1/models`):

   ```json
   { "id": "Qwen4-35B-A3B", "object": "model", "created": 1677610602,
     "owned_by": "openai", "max_input_tokens": 262144 }
   ```

   No `meta.n_ctx`, `context_length`, or `context_window` is present.

2. The backend is correct: `config/llama-swap.yaml` sets `context: 262144` and
   `--max-context 262144` for this model, and the server reports `max_input_tokens: 262144`.
   The bug is purely in the plugin's catalog parsing.

3. `model-presets.json` for `Qwen4-35B-A3B` only sets `limit.output: 65536`, so the context
   window is sourced entirely from the catalog.

4. OpenCode's compaction ceiling (`packages/core/src/session/compaction.ts`,
   `calculateCeiling`) is `window - max(floor(window * 0.15), 16000)`:
   - 200,000 window (the fallback) → ceiling **170,000**.
   - 262,144 window (the real value) → ceiling **~222,823**.

5. Token usage of the assistant turns around the compaction:

   | Turn | input | cache read | output | reasoning | prompt (input+cache) | Compacted? |
   | --- | ---: | ---: | ---: | ---: | ---: | :---: |
   | seq 448 | 388 | 166,010 | 106 | 1,691 | 166,398 | no |
   | seq 460 | 1,020 | 168,194 | 114 | 2,288 | 169,214 | yes |

   The trigger falls between these two turns, consistent with a 170,000 ceiling (200K minus
   the 15% reserve) rather than the ~222.8K a 262,144 window would produce.

## Impact

Automatic compaction discards working context ~50K tokens earlier than intended for
262K-window models, degrading long-session quality and adding unnecessary summarization
cost. Any model whose catalog entry exposes only `max_input_tokens` is affected.

## Recommended fix

Recognize `max_input_tokens` as a context-window source in `buildModelInfo`:

1. Add `max_input_tokens?: number` to the `CatalogModel` type.
2. Add `entry.max_input_tokens` to the context candidate list. To keep existing behavior
   for entries that already report `n_ctx`/`context_length`/`context_window`, append it
   after those:

   ```ts
   const context = [
     entry.meta?.n_ctx,
     entry.context_length,
     entry.context_window,
     entry.max_input_tokens,
   ].find((value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0)
   ```

   This fixes `max_input_tokens`-only entries without changing behavior for entries that
   already provide the other fields.

> Precedence note: if a future proxy emits both a total-context field and `max_input_tokens`
> with different values, the team may want to revisit which should win (input window vs.
> total context). That is out of scope here; the current server only emits
> `max_input_tokens`.

## Test plan

Add tests to `test/plugin.test.js` (node:test; exercise behavior through the plugin entry
point, per `AGENTS.md`):

1. **Regression:** a catalog entry carrying only `max_input_tokens` (e.g. 262144) resolves
   to `limit.context` / `limit.input` = 262144, not the 200000 default.
2. **No regression:** an entry with `context_length` still resolves as before.
3. Optionally cover precedence when multiple fields are present, documenting the chosen
   behavior.

Run `npm run check` and `npm test` from `integrations/opencode/`. Both must pass.
Dependencies are already installed (node_modules is gitignored); the baseline is 12 passing
tests.

## Resolution

- **Fix (`index.ts`):** added `max_input_tokens?: number` to `CatalogModel` and appended
  `entry.max_input_tokens` to the context candidate array in `buildModelInfo`, after the
  existing `meta.n_ctx` / `context_length` / `context_window` entries. Entries that already
  report those fields are unaffected; `max_input_tokens`-only entries now resolve to the
  reported window instead of OpenCode's 200,000 default.
- **Tests (`test/plugin.test.js`):** two regression tests —
  1. an entry with only `max_input_tokens: 262144` resolves to
     `{ context: 262144, input: 262144, output: 65536 }`;
  2. when both `context_length` and `max_input_tokens` are present, the earlier field wins.
- **Verification:** `npm run check` passes (biome + tsc); `npm test` is 14/14 passing
  (12 baseline + 2 new).
- **Effect:** for `Qwen4-35B-A3B` the compaction ceiling moves from ~170,000 to ~222,823,
  matching the model's real 262,144 window.
