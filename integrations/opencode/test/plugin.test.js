import assert from "node:assert/strict"
import { test } from "node:test"
import plugin from "llama-swap"

const providerID = "llama-swap"
const modelID = "Qwen3.8-Flash-Next"
const baseURL = "http://localhost:8000/v1"

async function setup(t, modelPresets) {
  const hooks = new Map()
  const models = new Map()
  let transformProvider
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, `${baseURL}/models`)
    return Response.json({
      data: [
        {
          id: modelID,
          context_length: 262144,
          architecture: { input_modalities: ["text", "image"] },
          capabilities: { function_calling: true },
        },
      ],
    })
  })

  const cleanup = await plugin.setup({
    options: { baseURL, modelPresets },
    integration: {
      transform() {},
      connection: { active: () => undefined },
    },
    session: {
      hook(name, callback) {
        hooks.set(name, callback)
      },
    },
    provider: {
      transform(callback) {
        transformProvider = callback
      },
      reload() {
        transformProvider({
          add(inventory) {
            for (const model of inventory.models) models.set(model.id, model)
          },
        })
      },
    },
    event: { async *subscribe() {} },
  })
  t.after(cleanup)
  return { hooks, models }
}

test("publishes catalog metadata and merges model and variant presets", async (t) => {
  const { hooks, models } = await setup(t, {
    [modelID]: {
      body: { preserve_thinking: false },
      limit: { output: 65536 },
      sampling: { temperature: 0.9 },
      variants: {
        "thinking-off": { sampling: { temperature: 0.6 } },
        medium: null,
      },
    },
  })

  const model = models.get(modelID)
  assert.deepEqual(model.limit, { context: 262144, input: 262144, output: 65536 })
  assert.deepEqual(model.capabilities.input, ["text", "image"])
  assert.equal(model.capabilities.tools, true)
  assert.deepEqual(model.compatibility, { reasoningField: "reasoning_content", requireReasoning: true })
  assert.equal(model.body.preserve_thinking, false)
  assert.equal(model.body.reasoning_effort, "xhigh")
  assert.equal(
    model.variants.some(({ id }) => id === "medium"),
    false,
  )

  const off = model.variants.find(({ id }) => id === "thinking-off")
  assert.deepEqual(off.body, {
    reasoning_effort: null,
    chat_template_kwargs: { enable_thinking: false },
  })

  const event = { model: { providerID, id: modelID }, options: {} }
  hooks.get("context")(event)
  assert.deepEqual(event.options, { temperature: 0.9, topP: 0.95, presencePenalty: 0 })

  event.model.variant = off.id
  hooks.get("context")(event)
  assert.deepEqual(event.options, { temperature: 0.6, topP: 0.8, presencePenalty: 1.5 })
})

test("overrides auxiliary requests after the selected thinking-off variant", async (t) => {
  const { hooks, models } = await setup(t)
  const model = models.get(modelID)
  const off = model.variants.find(({ id }) => id === "thinking-off")
  const body = {
    ...model.body,
    ...off.body,
    chat_template_kwargs: { ...off.body.chat_template_kwargs, custom_option: true },
    temperature: 0.7,
    top_p: 0.8,
    presence_penalty: 1.5,
    stream: true,
  }
  function request(kind) {
    return {
      kind,
      model: { providerID, id: modelID, variant: off.id },
      request: new Request(`${baseURL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    }
  }

  const handle = hooks.get("http.request")
  const primary = request("primary")
  const original = primary.request
  await handle(primary)
  assert.equal(primary.request, original)

  const compaction = request("compaction")
  await handle(compaction)
  assert.deepEqual(await compaction.request.json(), {
    ...body,
    chat_template_kwargs: { custom_option: true },
    enable_thinking: true,
    reasoning_effort: "low",
    temperature: 1,
    top_p: 0.95,
    presence_penalty: 0,
  })

  for (const kind of ["title", "generate"]) {
    const auxiliary = request(kind)
    await handle(auxiliary)
    assert.deepEqual(await auxiliary.request.json(), {
      ...body,
      chat_template_kwargs: { custom_option: true },
      enable_thinking: false,
    })
  }
})
