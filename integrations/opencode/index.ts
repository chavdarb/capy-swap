import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import bundledPresetsJson from "./model-presets.json" with { type: "json" }

const pluginID = "llama-swap"
const providerID = Provider.ID.make(pluginID)
const integrationID = Integration.ID.make(pluginID)

/** Generation settings the plugin maps onto OpenAI Chat request-body fields. */
const samplingKeys = ["temperature", "topP", "presencePenalty"] as const
type SamplingKey = (typeof samplingKeys)[number]
type Sampling = Partial<Record<SamplingKey, number>>

/**
 * Session request kinds the plugin can override, mirroring the non-primary values of the SDK's `SessionRequestKind`.
 * The `http.request` hook re-narrows against this list, so a new SDK kind cannot slip into a preset lookup.
 */
const auxiliaryKinds = ["title", "compaction", "generate"] as const
type AuxiliaryKind = (typeof auxiliaryKinds)[number]

/**
 * Thinking switches some backends resolve through `chat_template_kwargs`. When an auxiliary preset replaces them at
 * the top level, the nested copy must go with them or the variant's thinking setting would win.
 */
const thinkingKeys = ["enable_thinking", "reasoning_effort", "preserve_thinking"] as const
const chatTemplateKwargsField = "chat_template_kwargs"

const chatCompletionsPath = "/chat/completions"
const modelDiscoveryTimeoutMs = 5_000
const catalogRefreshIntervalMs = 60_000 // llama-swap hot-swaps models and their reported limits

const bundledPresets: Record<string, ModelPreset> = bundledPresetsJson

type RequestPreset = {
  sampling?: Sampling
  body?: Model.Info["body"]
}

type ModelPreset = RequestPreset & {
  auxiliary?: Partial<Record<AuxiliaryKind, RequestPreset>>
  compatibility?: Model.Info["compatibility"]
  limit?: { output?: number }
  variants?: Record<string, RequestPreset>
  vision?: boolean
}

function configObject(value: unknown, path: string): Record<string, unknown> {
  if (value === undefined) return {}
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`llama-swap ${path} must be an object`)
  }
  return value as Record<string, unknown>
}

function isSamplingKey(key: string): key is SamplingKey {
  return (samplingKeys as readonly string[]).includes(key)
}

function isAuxiliaryKind(kind: string): kind is AuxiliaryKind {
  return (auxiliaryKinds as readonly string[]).includes(kind)
}

function mergeSampling(defaults: Sampling | undefined, sampling: unknown, path: string): Sampling {
  const merged: Sampling = { ...defaults }
  for (const [key, value] of Object.entries(configObject(sampling, `${path}.sampling`))) {
    if (!isSamplingKey(key)) {
      throw new Error(`llama-swap ${path}.sampling.${key} is not a supported sampling setting`)
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`llama-swap ${path}.sampling.${key} must be a finite number`)
    }
    merged[key] = value
  }
  return merged
}

function mergeRequestPreset(
  defaults: RequestPreset | undefined,
  override: Record<string, unknown>,
  path: string,
): RequestPreset {
  return {
    sampling: mergeSampling(defaults?.sampling, override.sampling, path),
    body:
      override.body === undefined
        ? defaults?.body
        : { ...defaults?.body, ...configObject(override.body, `${path}.body`) },
  }
}

function mergeVariants(
  defaults: Record<string, RequestPreset> | undefined,
  override: Record<string, unknown>,
  path: string,
): Record<string, RequestPreset> {
  const variants = new Map(Object.entries(defaults ?? {}))
  for (const [variant, value] of Object.entries(configObject(override.variants, `${path}.variants`))) {
    if (value === null) {
      variants.delete(variant)
      continue
    }
    const variantPath = `${path}.variants.${variant}`
    variants.set(variant, mergeRequestPreset(variants.get(variant), configObject(value, variantPath), variantPath))
  }
  return Object.fromEntries(variants)
}

function mergeAuxiliary(
  defaults: Partial<Record<AuxiliaryKind, RequestPreset>> | undefined,
  override: Record<string, unknown>,
  path: string,
): Partial<Record<AuxiliaryKind, RequestPreset>> {
  const auxiliary = { ...defaults }
  for (const [kind, value] of Object.entries(configObject(override.auxiliary, `${path}.auxiliary`))) {
    const requestPath = `${path}.auxiliary.${kind}`
    if (!isAuxiliaryKind(kind)) {
      throw new Error(`llama-swap ${requestPath} is not a supported request kind`)
    }
    if (value === null) delete auxiliary[kind]
    else auxiliary[kind] = mergeRequestPreset(auxiliary[kind], configObject(value, requestPath), requestPath)
  }
  return auxiliary
}

/** An absent `limit.output` keeps the bundled ceiling; `null` restores OpenCode's default ceiling. */
function resolveOutputLimit(
  defaults: { output?: number } | undefined,
  override: Record<string, unknown>,
  path: string,
): { output?: number } {
  const output = configObject(override.limit, `${path}.limit`).output
  if (output === null) return { output: undefined }
  if (output === undefined) return { output: defaults?.output }
  if (typeof output !== "number" || !Number.isSafeInteger(output) || output < 1) {
    throw new Error(`llama-swap ${path}.limit.output must be a positive integer or null`)
  }
  return { output }
}

function resolveModelPresets(overrides: unknown): Map<string, ModelPreset> {
  const presets = new Map<string, ModelPreset>(Object.entries(bundledPresets))
  for (const [id, value] of Object.entries(configObject(overrides, "modelPresets"))) {
    const path = `modelPresets.${id}`
    const modelOverride = configObject(value, path)
    const defaults = presets.get(id)
    presets.set(id, {
      ...defaults,
      ...mergeRequestPreset(defaults, modelOverride, path),
      auxiliary: mergeAuxiliary(defaults?.auxiliary, modelOverride, path),
      limit: resolveOutputLimit(defaults?.limit, modelOverride, path),
      variants: mergeVariants(defaults?.variants, modelOverride, path),
    })
  }
  return presets
}

/**
 * A `/v1/models` entry. Only `id` is trusted; the rest is optional on llama-swap and read defensively at use, so an
 * older or nonconforming proxy still yields a usable catalog.
 */
type CatalogModel = {
  id: string
  context_length?: number
  context_window?: number
  max_input_tokens?: number
  meta?: { n_ctx?: number }
  architecture?: { input_modalities?: string[] }
  capabilities?: { vision?: boolean; function_calling?: boolean }
}

function isCatalogModel(entry: unknown): entry is CatalogModel {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false
  const { id } = entry as { id?: unknown }
  return typeof id === "string" && id.length > 0
}

function buildModelInfo(entry: CatalogModel, preset: ModelPreset | undefined): Model.Info {
  const model = Model.Info.default(providerID, Model.ID.make(entry.id))
  const context = [entry.meta?.n_ctx, entry.context_length, entry.context_window, entry.max_input_tokens].find(
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0,
  )
  const inputModalities = entry.architecture?.input_modalities
  const vision = entry.capabilities?.vision
  // The catalog is authoritative when it reports a modality. llama-swap fills `capabilities.vision` or
  // `architecture.input_modalities` in only for upstreams it recognises and leaves others alone, so a catalog that
  // reports neither falls back to a preset `vision` declaration for models it cannot describe.
  const acceptsImages =
    typeof vision === "boolean"
      ? vision
      : Array.isArray(inputModalities)
        ? inputModalities.includes("image")
        : preset?.vision === true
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

function resolveBaseURL(option: unknown): string {
  if (typeof option !== "string") {
    throw new Error("llama-swap requires a baseURL ending in /v1")
  }
  const url = new URL(option)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("llama-swap baseURL must be an HTTP(S) URL without credentials, a query, or a fragment")
  }
  const baseURL = url.href.replace(/\/+$/, "")
  if (!baseURL.endsWith("/v1")) throw new Error("llama-swap baseURL must end in /v1")
  return baseURL
}

/**
 * An auxiliary preset without its own `chat_template_kwargs` still replaces the thinking switches in its body, so the
 * nested copy left by the selected variant must be dropped with them.
 */
function clearReplacedThinkingFields(
  body: Record<string, unknown>,
  auxiliaryBody: Record<string, unknown> | undefined,
): void {
  if (!auxiliaryBody || Object.hasOwn(auxiliaryBody, chatTemplateKwargsField)) return
  const kwargs = body[chatTemplateKwargsField]
  if (!kwargs || typeof kwargs !== "object" || Array.isArray(kwargs)) return
  const nested = kwargs as Record<string, unknown>
  for (const key of thinkingKeys) {
    if (Object.hasOwn(auxiliaryBody, key)) delete nested[key]
  }
  if (!Object.keys(nested).length) delete body[chatTemplateKwargsField]
}

function applyAuxiliaryPreset(
  body: Record<string, unknown>,
  preset: ModelPreset | undefined,
  auxiliary: RequestPreset,
): void {
  const sampling = { ...preset?.sampling, ...auxiliary.sampling }
  if (sampling.temperature !== undefined) body.temperature = sampling.temperature
  if (sampling.topP !== undefined) body.top_p = sampling.topP
  if (sampling.presencePenalty !== undefined) body.presence_penalty = sampling.presencePenalty
  clearReplacedThinkingFields(body, auxiliary.body)
  Object.assign(body, auxiliary.body)
}

async function startCatalogSync(
  ctx: Plugin.Context,
  baseURL: string,
  presets: Map<string, ModelPreset>,
): Promise<Plugin.Cleanup> {
  const providerInfo: Provider.Info = {
    ...Provider.Info.empty(providerID),
    name: pluginID,
    integrationID,
    activation: "enabled",
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL },
  }
  type Connection = Awaited<ReturnType<typeof ctx.integration.connection.active>>
  type Inventory = { models: Model.Info[]; connection: Connection }
  let inventory: Inventory | undefined

  await ctx.provider.transform((editor) => {
    if (inventory) editor.add({ info: providerInfo, models: inventory.models, sourceConnection: inventory.connection })
  })

  const controller = new AbortController()
  async function refresh() {
    const connection = await ctx.integration.connection.active(integrationID)
    const credential = connection && (await ctx.integration.connection.resolve(connection))
    const response = await fetch(`${baseURL}/models`, {
      headers: credential?.type === "key" ? { Authorization: `Bearer ${credential.key}` } : undefined,
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(modelDiscoveryTimeoutMs)]),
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

    const data = configObject(await response.json(), "model list response").data
    if (!Array.isArray(data)) throw new Error("Model discovery did not return a model list")
    const models = data.filter(isCatalogModel).map((entry) => buildModelInfo(entry, presets.get(entry.id)))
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
  const timer = setInterval(() => void scheduleRefresh(), catalogRefreshIntervalMs)
  await scheduleRefresh()
  return () => {
    clearInterval(timer)
    controller.abort()
  }
}

export default Plugin.define({
  id: pluginID,
  async setup(ctx) {
    const baseURL = resolveBaseURL(ctx.options.baseURL)
    const presets = resolveModelPresets(ctx.options.modelPresets)

    await ctx.integration.transform((editor) => {
      editor.update(integrationID, (integration) => {
        integration.name = pluginID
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
      const variantSampling = variant ? preset?.variants?.[variant]?.sampling : undefined
      Object.assign(event.options, preset?.sampling, variantSampling)
    })

    await ctx.session.hook(
      "http.request",
      async (event) => {
        const preset = event.model.providerID === providerID ? presets.get(event.model.id) : undefined
        const auxiliary = isAuxiliaryKind(event.kind) ? preset?.auxiliary?.[event.kind] : undefined
        if (!auxiliary || !new URL(event.request.url).pathname.endsWith(chatCompletionsPath)) return

        // Apply after the selected variant's body so an off variant cannot disable compaction reasoning.
        const body = configObject(await event.request.clone().json(), "request body")
        applyAuxiliaryPreset(body, preset, auxiliary)
        const headers = new Headers(event.request.headers)
        headers.delete("content-length")
        event.request = new Request(event.request, { headers, body: JSON.stringify(body) })
      },
      { providerID },
    )

    return await startCatalogSync(ctx, baseURL, presets)
  },
})
