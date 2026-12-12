import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import bundledPresets from "./model-presets.json" with { type: "json" }

const providerID = Provider.ID.make("llama-swap")
const integrationID = Integration.ID.make("llama-swap")

type RequestPreset = {
  sampling?: { temperature?: number; topP?: number; presencePenalty?: number }
  body?: Model.Info["body"]
}

type AuxiliaryKind = "title" | "compaction" | "generate"

type ModelPreset = RequestPreset & {
  auxiliary?: Partial<Record<AuxiliaryKind, RequestPreset>>
  compatibility?: Model.Info["compatibility"]
  limit?: { output?: number }
  variants?: Record<string, RequestPreset>
}

function configObject(value: unknown, path: string): Record<string, unknown> {
  if (value === undefined) return {}
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`llama-swap ${path} must be an object`)
  }
  return value as Record<string, unknown>
}

function mergeRequestPreset(
  defaults: RequestPreset | undefined,
  override: Record<string, unknown>,
  path: string,
): RequestPreset {
  const sampling = { ...defaults?.sampling }
  for (const [key, value] of Object.entries(configObject(override.sampling, `${path}.sampling`))) {
    if (key !== "temperature" && key !== "topP" && key !== "presencePenalty") {
      throw new Error(`llama-swap ${path}.sampling.${key} is not a supported sampling setting`)
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`llama-swap ${path}.sampling.${key} must be a finite number`)
    }
    sampling[key] = value
  }
  return {
    sampling,
    body:
      override.body === undefined
        ? defaults?.body
        : { ...defaults?.body, ...configObject(override.body, `${path}.body`) },
  }
}

function modelPresets(overrides: unknown): Map<string, ModelPreset> {
  const presets = new Map<string, ModelPreset>(Object.entries(bundledPresets))
  for (const [id, value] of Object.entries(configObject(overrides, "modelPresets"))) {
    const path = `modelPresets.${id}`
    const override = configObject(value, path)
    const defaults = presets.get(id)
    const variants = new Map(Object.entries(defaults?.variants ?? {}))
    for (const [variant, value] of Object.entries(configObject(override.variants, `${path}.variants`))) {
      if (value === null) {
        variants.delete(variant)
        continue
      }
      const variantPath = `${path}.variants.${variant}`
      variants.set(variant, mergeRequestPreset(variants.get(variant), configObject(value, variantPath), variantPath))
    }
    const auxiliary = { ...defaults?.auxiliary }
    for (const [kind, value] of Object.entries(configObject(override.auxiliary, `${path}.auxiliary`))) {
      const requestPath = `${path}.auxiliary.${kind}`
      if (kind !== "title" && kind !== "compaction" && kind !== "generate") {
        throw new Error(`llama-swap ${requestPath} is not a supported request kind`)
      }
      if (value === null) delete auxiliary[kind]
      else auxiliary[kind] = mergeRequestPreset(auxiliary[kind], configObject(value, requestPath), requestPath)
    }

    const output = configObject(override.limit, `${path}.limit`).output
    if (output != null && (typeof output !== "number" || !Number.isSafeInteger(output) || output < 1)) {
      throw new Error(`llama-swap ${path}.limit.output must be a positive integer or null`)
    }
    presets.set(id, {
      ...defaults,
      ...mergeRequestPreset(defaults, override, path),
      auxiliary,
      limit: { output: output === null ? undefined : (output ?? defaults?.limit?.output) },
      variants: Object.fromEntries(variants),
    })
  }
  return presets
}

type CatalogModel = {
  id: string
  context_length?: number
  context_window?: number
  meta?: { n_ctx?: number }
  architecture?: { input_modalities?: string[] }
  capabilities?: { vision?: boolean; function_calling?: boolean }
}

function modelInfo(entry: CatalogModel, preset: ModelPreset | undefined): Model.Info {
  const model = Model.Info.default(providerID, Model.ID.make(entry.id))
  const context = [entry.meta?.n_ctx, entry.context_length, entry.context_window].find(
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0,
  )
  const inputModalities = entry.architecture?.input_modalities
  const vision = entry.capabilities?.vision
  const acceptsImages =
    typeof vision === "boolean" ? vision : Array.isArray(inputModalities) && inputModalities.includes("image")
  const tools = entry.capabilities?.function_calling
  const output = preset?.limit?.output ?? model.limit.output

  return {
    ...model,
    name: entry.id,
    body: preset?.body,
    compatibility: preset?.compatibility,
    limit:
      context !== undefined
        ? { context, input: context, output: Math.min(output, context) }
        : { ...model.limit, output: Math.min(output, model.limit.context) },
    capabilities: {
      input: acceptsImages ? ["text", "image"] : ["text"],
      output: ["text"],
      tools: typeof tools === "boolean" ? tools : Object.hasOwn(bundledPresets, entry.id),
      temperature: preset !== undefined,
    },
    variants: Object.entries(preset?.variants ?? {}).map(([id, variant]) => ({
      id: Model.VariantID.make(id),
      body: variant.body,
    })),
  }
}

export default Plugin.define({
  id: "llama-swap",
  async setup(ctx) {
    if (typeof ctx.options.baseURL !== "string") {
      throw new Error("llama-swap requires a baseURL ending in /v1")
    }
    const url = new URL(ctx.options.baseURL)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("llama-swap baseURL must be an HTTP(S) URL without credentials, a query, or a fragment")
    }
    const baseURL = url.href.replace(/\/+$/, "")
    if (!baseURL.endsWith("/v1")) throw new Error("llama-swap baseURL must end in /v1")
    const presets = modelPresets(ctx.options.modelPresets)

    await ctx.integration.transform((editor) => {
      editor.update(integrationID, (integration) => {
        integration.name = "llama-swap"
      })
      editor.method.update({
        integrationID,
        method: { type: "key", label: "API key" },
      })
    })

    await ctx.session.hook("context", (event) => {
      const { providerID: selectedProvider, id, variant } = event.model
      if (selectedProvider !== providerID) return
      const preset = presets.get(id)
      const variantSampling =
        variant && preset?.variants && Object.hasOwn(preset.variants, variant)
          ? preset.variants[variant].sampling
          : undefined
      Object.assign(event.options, preset?.sampling, variantSampling)
    })

    await ctx.session.hook(
      "http.request",
      async (event) => {
        if (event.kind === "primary" || event.model.providerID !== providerID) return
        const preset = presets.get(event.model.id)
        const auxiliary = preset?.auxiliary?.[event.kind]
        if (!auxiliary || !new URL(event.request.url).pathname.endsWith("/chat/completions")) return

        // Apply after the selected variant's body so an off variant cannot disable compaction reasoning.
        const body = (await event.request.clone().json()) as Record<string, unknown>
        const sampling = { ...preset?.sampling, ...auxiliary.sampling }
        if (sampling.temperature !== undefined) body.temperature = sampling.temperature
        if (sampling.topP !== undefined) body.top_p = sampling.topP
        if (sampling.presencePenalty !== undefined) body.presence_penalty = sampling.presencePenalty
        if (auxiliary.body && !Object.hasOwn(auxiliary.body, "chat_template_kwargs")) {
          const kwargs = body.chat_template_kwargs
          if (kwargs && typeof kwargs === "object" && !Array.isArray(kwargs)) {
            for (const key of ["enable_thinking", "reasoning_effort", "preserve_thinking"]) {
              if (Object.hasOwn(auxiliary.body, key)) delete (kwargs as Record<string, unknown>)[key]
            }
            if (!Object.keys(kwargs).length) delete body.chat_template_kwargs
          }
        }
        Object.assign(body, auxiliary.body)
        const headers = new Headers(event.request.headers)
        headers.delete("content-length")
        event.request = new Request(event.request, { headers, body: JSON.stringify(body) })
      },
      { providerID },
    )

    const info = {
      ...Provider.Info.empty(providerID),
      name: "llama-swap",
      integrationID,
      activation: "enabled" as const,
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL },
    }
    type Connection = Awaited<ReturnType<typeof ctx.integration.connection.active>>
    let inventory:
      | {
          models: ReturnType<typeof modelInfo>[]
          connection: Connection
        }
      | undefined
    await ctx.provider.transform((editor) => {
      if (inventory) editor.add({ info, models: inventory.models, sourceConnection: inventory.connection })
    })

    const controller = new AbortController()
    async function refresh() {
      const connection = await ctx.integration.connection.active(integrationID)
      const credential = connection && (await ctx.integration.connection.resolve(connection))
      const response = await fetch(`${baseURL}/models`, {
        headers: credential?.type === "key" ? { Authorization: `Bearer ${credential.key}` } : undefined,
        redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
      })
      if (response.status === 401 || response.status === 403) {
        if (inventory) {
          inventory = undefined
          await ctx.provider.reload()
        }
        if (connection && connection.status?.status !== "needs_auth") {
          await ctx.integration.connection.status({
            integrationID,
            connection,
            status: { status: "needs_auth", message: "llama-swap rejected the API key" },
          })
        }
        return
      }
      if (!response.ok) throw new Error(`Model discovery returned HTTP ${response.status}`)

      const { data } = (await response.json()) as { data?: CatalogModel[] }
      if (!Array.isArray(data)) throw new Error("Model discovery did not return a model list")
      const models = data
        .filter((entry) => typeof entry?.id === "string" && entry.id.length > 0)
        .map((entry) => modelInfo(entry, presets.get(entry.id)))
      inventory = { models, connection }
      if (connection?.status?.status === "needs_auth") {
        await ctx.integration.connection.status({ integrationID, connection, status: undefined })
      }
      await ctx.provider.reload()
    }

    let pending = Promise.resolve()
    function scheduleRefresh() {
      pending = pending
        .then(async () => {
          if (!controller.signal.aborted) await refresh()
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) console.warn("llama-swap:", error instanceof Error ? error.message : error)
        })
      return pending
    }

    void (async () => {
      const events = ctx.event.subscribe({
        types: ["credential.updated", "credential.switched"],
        signal: controller.signal,
      })
      for await (const event of events) {
        if (event.data.integrationID === integrationID) void scheduleRefresh()
      }
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn("llama-swap credential events:", error)
    })
    const timer = setInterval(() => void scheduleRefresh(), 60_000)
    await scheduleRefresh()
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  },
})
