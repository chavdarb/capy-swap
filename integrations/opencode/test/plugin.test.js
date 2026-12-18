import assert from "node:assert/strict"
import { test } from "node:test"
import { Model } from "@opencode/plugin"
import plugin from "llama-swap"

const providerID = "llama-swap"
const modelID = "Qwen3.8-Flash-Next"
const baseURL = "http://localhost:8000/v1"

const catalogEntry = {
  id: modelID,
  context_length: 262144,
  architecture: { input_modalities: ["text", "image"] },
  capabilities: { function_calling: true },
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function until(check, message) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return
    await sleep(1)
  }
  assert.fail(message)
}

/** A mocked OpenCode context with the plugin's catalog-sync seams observable: fetches, reloads, and connection status. */
async function harness(t, { modelPresets, respond, connection, events = [] } = {}) {
  const hooks = new Map()
  const models = new Map()
  const statusUpdates = []
  const state = { fetches: 0, reloads: 0, transform: undefined }
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, `${baseURL}/models`)
    state.fetches += 1
    return (respond ?? (() => Response.json({ data: [catalogEntry] })))(state.fetches)
  })
  const cleanup = await plugin.setup({
    options: { baseURL, modelPresets },
    integration: {
      transform() {},
      connection: {
        active: () => connection,
        resolve: async () => undefined,
        status: ({ connection: target, status }) => {
          statusUpdates.push(status)
          target.status = status
        },
      },
    },
    session: {
      hook(name, callback) {
        hooks.set(name, callback)
      },
    },
    provider: {
      transform(callback) {
        state.transform = callback
      },
      reload() {
        // Rebuild the published inventory from the current transform, as OpenCode does on reload.
        state.reloads += 1
        models.clear()
        state.transform({
          add(inventory) {
            for (const model of inventory.models) models.set(model.id, model)
          },
        })
      },
    },
    event: {
      async *subscribe() {
        for (const event of events) yield event
      },
    },
  })
  t.after(cleanup)
  return { hooks, models, statusUpdates, state, cleanup }
}

async function setupFails(options, message) {
  await assert.rejects(
    plugin.setup({
      options,
      integration: { transform() {}, connection: { active: () => undefined } },
      session: { hook() {} },
      provider: { transform() {}, reload() {} },
      event: { async *subscribe() {} },
    }),
    message,
  )
}

test("publishes catalog metadata and merges model and variant presets", async (t) => {
  const { hooks, models } = await harness(t, {
    modelPresets: {
      [modelID]: {
        body: { preserve_thinking: false },
        limit: { output: 65536 },
        sampling: { temperature: 0.9 },
        variants: {
          "thinking-off": { sampling: { temperature: 0.6 } },
          medium: null,
        },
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

test("resolves the context window from max_input_tokens when the catalog omits the others", async (t) => {
  const id = "Qwen4-35B-A3B"
  const { models } = await harness(t, {
    respond: () => Response.json({ data: [{ id, max_input_tokens: 262144 }] }),
  })
  const model = models.get(id)
  // The bundled preset caps output at 65536, below the reported 262144 context window.
  assert.deepEqual(model.limit, { context: 262144, input: 262144, output: 65536 })
})

test("prefers context_length over max_input_tokens when both are reported", async (t) => {
  const id = "Qwen4-35B-A3B"
  const { models } = await harness(t, {
    respond: () => Response.json({ data: [{ id, context_length: 147456, max_input_tokens: 262144 }] }),
  })
  const model = models.get(id)
  assert.deepEqual(model.limit, { context: 147456, input: 147456, output: 65536 })
})

test("falls back to a preset vision declaration when the catalog reports no modalities", async (t) => {
  const id = "Qwen4-35B-A3B"
  const { models } = await harness(t, {
    // The deployed ninfer-serve listing carries only id and max_input_tokens, so there is no vision field to read.
    respond: () => Response.json({ data: [{ id, max_input_tokens: 262144 }] }),
  })
  const model = models.get(id)
  assert.deepEqual(model.capabilities.input, ["text", "image"])
})

test("prefers catalog-reported modalities over a preset vision declaration", async (t) => {
  const id = "Qwen4-35B-A3B"
  const { models } = await harness(t, {
    respond: () => Response.json({ data: [{ id, architecture: { input_modalities: ["text"] } }] }),
  })
  const model = models.get(id)
  assert.deepEqual(model.capabilities.input, ["text"])
})

test("overrides auxiliary requests after the selected thinking-off variant", async (t) => {
  const { hooks, models } = await harness(t)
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

test("publishes Gemma sampling and thinking controls for primary and auxiliary requests", async (t) => {
  const id = "Gemma-4-31B"
  const { hooks, models } = await harness(t, {
    respond: () => Response.json({ data: [{ id, context_length: 147456 }] }),
  })
  const model = models.get(id)
  assert.equal(model.capabilities.tools, true)
  assert.deepEqual(model.compatibility, { reasoningField: "reasoning_content" })
  // The bundled preset caps output at 65536, below the reported 147456 context window.
  assert.deepEqual(model.limit, { context: 147456, input: 147456, output: 65536 })
  assert.deepEqual(model.body, { top_k: 64, chat_template_kwargs: { enable_thinking: true } })
  const off = model.variants.find(({ id: variant }) => variant === "thinking-off")
  assert.deepEqual(off.body, { chat_template_kwargs: { enable_thinking: false } })
  const context = { model: { providerID, id, variant: off.id }, options: {} }
  hooks.get("context")(context)
  assert.deepEqual(context.options, { temperature: 1, topP: 0.95 })

  for (const [kind, enabled] of [
    ["title", false],
    ["generate", false],
    ["compaction", true],
  ]) {
    const event = {
      kind,
      model: { providerID, id, variant: off.id },
      request: new Request(`${baseURL}/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ ...model.body, ...off.body, stream: true, messages: [{ role: "user", content: "Hi" }] }),
      }),
    }
    await hooks.get("http.request")(event)
    assert.deepEqual(await event.request.json(), {
      top_k: 64,
      chat_template_kwargs: { enable_thinking: enabled },
      stream: true,
      messages: [{ role: "user", content: "Hi" }],
      temperature: 1,
      top_p: 0.95,
    })
  }
})

test("publishes Inkling reasoning extraction, output ceiling, and text-only input", async (t) => {
  const id = "Inkling-2-Mini"
  const { models } = await harness(t, {
    // The deployed ninfer-serve listing carries only id and max_input_tokens, and Inkling is served without --vision.
    respond: () => Response.json({ data: [{ id, max_input_tokens: 327680 }] }),
  })
  const model = models.get(id)
  assert.deepEqual(model.compatibility, { reasoningField: "reasoning_content" })
  assert.deepEqual(model.limit, { context: 327680, input: 327680, output: 65536 })
  assert.deepEqual(model.capabilities.input, ["text"])
})

test("rejects invalid configuration", async () => {
  const invalid = [
    [{}, /requires a baseURL/],
    [{ baseURL: "http://localhost:8000" }, /must end in \/v1/],
    [{ baseURL: "http://user:pass@localhost:8000/v1" }, /without credentials/],
    [{ baseURL: "http://localhost:8000/v1?key=secret" }, /without credentials/],
    [{ baseURL: "ftp://localhost:8000/v1" }, /must be an HTTP\(S\) URL/],
    [{ baseURL, modelPresets: 7 }, /modelPresets must be an object/],
    [{ baseURL, modelPresets: { x: { sampling: { topK: 5 } } } }, /not a supported sampling setting/],
    [{ baseURL, modelPresets: { x: { sampling: { temperature: Number.NaN } } } }, /must be a finite number/],
    [{ baseURL, modelPresets: { x: { auxiliary: { summary: {} } } } }, /not a supported request kind/],
    [{ baseURL, modelPresets: { x: { auxiliary: { title: null, summary: null } } } }, /not a supported request kind/],
    [{ baseURL, modelPresets: { x: { limit: { output: 0 } } } }, /positive integer or null/],
    [{ baseURL, modelPresets: { x: { variants: { a: "nope" } } } }, /variants\.a must be an object/],
  ]
  for (const [options, message] of invalid) await setupFails(options, message)
})

test("null overrides restore OpenCode defaults", async (t) => {
  const { hooks, models } = await harness(t, {
    modelPresets: {
      [modelID]: {
        limit: { output: null },
        auxiliary: { generate: null },
        variants: { "thinking-off": null },
      },
    },
  })

  const model = models.get(modelID)
  const fallback = Model.Info.default(providerID, Model.ID.make(modelID))
  assert.equal(model.limit.output, Math.min(fallback.limit.output, model.limit.context))
  assert.equal(
    model.variants.some(({ id }) => id === "thinking-off"),
    false,
  )

  function request(kind) {
    return {
      kind,
      model: { providerID, id: modelID },
      request: new Request(`${baseURL}/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ stream: true }),
      }),
    }
  }
  const handle = hooks.get("http.request")

  const generate = request("generate")
  const original = generate.request
  await handle(generate)
  assert.equal(generate.request, original)

  const title = request("title")
  await handle(title)
  assert.deepEqual(await title.request.json(), {
    stream: true,
    temperature: 0.7,
    top_p: 0.8,
    presence_penalty: 1.5,
    enable_thinking: false,
    reasoning_effort: null,
  })
})

test("a rejected key clears the catalog and reports needs_auth once", async (t) => {
  const connection = { status: undefined }
  const { models, statusUpdates, state } = await harness(t, {
    respond: (call) => (call === 1 ? Response.json({ data: [catalogEntry] }) : new Response(null, { status: 401 })),
    connection,
    events: [{ data: { integrationID: "other-integration" } }, { data: { integrationID: providerID } }],
  })
  assert.equal(models.size, 1)

  await until(() => state.fetches >= 2, "a credential event for this integration must refresh the catalog")
  await sleep(20)
  assert.equal(state.fetches, 2, "events for other integrations must not refresh the catalog")
  assert.deepEqual(statusUpdates, [{ status: "needs_auth", message: "llama-swap rejected the API key" }])
  assert.equal(connection.status.status, "needs_auth")
  assert.equal(models.size, 0)
})

test("a first discovery rejection reports needs_auth without clearing anything", async (t) => {
  const connection = { status: undefined }
  const { models, statusUpdates, state } = await harness(t, {
    respond: () => new Response(null, { status: 403 }),
    connection,
  })
  assert.equal(state.fetches, 1)
  assert.equal(state.reloads, 0)
  assert.equal(models.size, 0)
  assert.deepEqual(statusUpdates, [{ status: "needs_auth", message: "llama-swap rejected the API key" }])
})

test("successful discovery clears a stale needs_auth status", async (t) => {
  const connection = { status: { status: "needs_auth", message: "llama-swap rejected the API key" } }
  const { models, statusUpdates } = await harness(t, { connection })
  assert.equal(models.size, 1)
  assert.deepEqual(statusUpdates, [undefined])
  assert.equal(connection.status, undefined)
})

test("a failed refresh warns and keeps the last catalog", async (t) => {
  const warn = t.mock.method(console, "warn", () => {})
  const { models, state } = await harness(t, {
    respond: (call) => (call === 1 ? Response.json({ data: [catalogEntry] }) : new Response(null, { status: 500 })),
    events: [{ data: { integrationID: providerID } }],
  })
  await until(() => warn.mock.calls.length === 1, "a failed refresh must warn once")
  assert.equal(state.fetches, 2)
  assert.match(warn.mock.calls[0].arguments[1], /Model discovery returned HTTP 500/)
  assert.equal(models.size, 1)
})

test("a malformed model list warns and keeps the last catalog", async (t) => {
  const warn = t.mock.method(console, "warn", () => {})
  const { models, state } = await harness(t, {
    respond: (call) =>
      call === 1 ? Response.json({ data: [catalogEntry] }) : Response.json({ error: "proxy not ready" }),
    events: [{ data: { integrationID: providerID } }],
  })
  await until(() => warn.mock.calls.length === 1, "a malformed model list must warn once")
  assert.equal(state.fetches, 2)
  assert.match(warn.mock.calls[0].arguments[1], /did not return a model list/)
  assert.equal(models.size, 1)
})

test("provider reload republishes the current inventory without rediscovering", async (t) => {
  const { models, state } = await harness(t)
  assert.equal(state.fetches, 1)
  assert.equal(models.size, 1)

  models.clear()
  state.transform({
    add(inventory) {
      for (const model of inventory.models) models.set(model.id, model)
    },
  })
  assert.equal(models.size, 1)
  assert.equal(state.fetches, 1)
})

test("the catalog refreshes on the interval until cleanup", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const { state, cleanup } = await harness(t)
  assert.equal(state.fetches, 1)

  t.mock.timers.tick(60_000)
  await until(() => state.fetches === 2, "the interval must refresh the catalog")

  cleanup()
  t.mock.timers.tick(600_000)
  await sleep(20)
  assert.equal(state.fetches, 2, "cleanup must stop the interval refresh")
})
