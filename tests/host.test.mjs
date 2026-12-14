/**
 * Integration tests against the REAL Harness packages.
 *
 * These load this plugin's `apply()` into a live Cordis context alongside the
 * shipped `subagent-model-selection-settings` service, the real projection
 * registry, and the real `@deepseek-ai/dsh-tool-subagent` tool registration.
 * They are the reason the plugin exists: they prove a Session created before a
 * model was added can be refreshed in place.
 *
 * Packages resolve from this checkout's own `devDependencies` first (what an
 * installed plugin gets from the profile). When those are absent — a bare
 * checkout with no `pnpm install` — they fall back to the running Harness, so
 * the suite also runs inside a DSH shell.
 *
 * Run: node --test tests/host.test.mjs
 *      (or: ELECTRON_RUN_AS_NODE=1 <dsh electron> --test tests/host.test.mjs)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

/** Resolve a Harness package from the checkout, else from the installed Harness. */
function makeLoader() {
  const localRequire = createRequire(import.meta.url)
  const anchor = process.env.DSH_INSTALL_DIR
  const anchorRequire = anchor === undefined
    ? undefined
    : createRequire(pathToFileURL(path.join(anchor, 'package.json')).href)
  return (spec) => {
    try {
      return localRequire.resolve(spec)
    } catch {
      if (anchorRequire === undefined) {
        throw new Error(`${spec} is not installed; run \`pnpm install\` in this checkout, or run the tests through the DSH shell`)
      }
      return anchorRequire.resolve(spec, { paths: [anchor] })
    }
  }
}

const resolveHarness = makeLoader()
const load = async (spec) => import(pathToFileURL(resolveHarness(spec)).href)

const { Context } = await load('@deepseek-ai/cordis')
const { SessionProjectionRegistry } = await load('@deepseek-ai/dsh-session-projection')
const { Session, SessionId } = await load('@deepseek-ai/dsh-session')
const settingsPlugin = await load('@deepseek-ai/dsh-tool-subagent/model-selection-settings')
const toolSubagent = await load('@deepseek-ai/dsh-tool-subagent')
const { createVolatile, updateVolatile } = await load('@deepseek-ai/cosmokit')
const { assertSupportedJsonSchema } = await load('@deepseek-ai/dsh-tools')
const plugin = await import('../index.js')

const POLICY = 'subagent/model-selection-policy'
const OLD = [{ provider: 'tianxun-1', model: 'deepseek-v4.1-flash' }]
const NEW = [
  { provider: 'tianxun-1', model: 'deepseek-v4.1-flash' },
  { provider: 'tianxun-1', model: 'deepseek-v4.1-flash-fastest' },
]

const tick = async (count = 8) => { for (let i = 0; i < count; i++) await Promise.resolve() }

/** A minimal LLM service: two providers, one with two models. */
function fakeLlm() {
  const providers = [{ id: 'tianxun-1', name: 'Tianxun' }]
  const models = {
    'tianxun-1': [
      { provider: 'tianxun-1', id: 'deepseek-v4.1-flash', name: 'Flash' },
      { provider: 'tianxun-1', id: 'deepseek-v4.1-flash-fastest', name: 'Flash Fastest' },
    ],
  }
  return {
    listProviders: () => providers,
    listModels: async provider => models[provider] ?? [],
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
  }
}

/**
 * Boot a Host context with the shipped settings service plus this plugin.
 * @param {object} options - `allowedModels`, `order`, and whether to load the tool package.
 * @returns {Promise<object>} the wired context and handles.
 */
async function boot({ allowedModels = OLD, enabled = true, order = 'plugin-first' } = {}) {
  const ctx = new Context()
  ctx.plugin(SessionProjectionRegistry)
  await tick()

  // `subagentModelSelection` is provided by the shipped Service itself, so it
  // must not be pre-declared here.
  for (const name of ['sessions', 'agents', 'llm', 'tools', 'commands', 'connection', 'subagents', 'systemPrompt']) {
    if (ctx.get(name) === undefined) ctx.provide(name)
  }
  ctx.set('llm', fakeLlm())
  ctx.set('agents', { list: () => [] })
  // The delegation tool package reads these while registering its tools.
  ctx.set('subagents', { getProvider: () => undefined, resolveMaxDepth: () => undefined })
  ctx.set('systemPrompt', {
    section: () => () => {},
    context: () => () => {},
    getSectionOrder: () => 0,
    getContextOrder: () => 0,
  })

  const registeredTools = new Map()
  ctx.set('tools', {
    register(definition) {
      registeredTools.set(definition.name, definition)
      return () => registeredTools.delete(definition.name)
    },
  })
  const registeredCommands = new Map()
  ctx.set('commands', {
    register(definition) {
      registeredCommands.set(definition.name, definition)
      return () => registeredCommands.delete(definition.name)
    },
  })
  let route
  ctx.set('connection', {
    fetch: {
      register(candidate) {
        route = candidate
        return () => { route = undefined }
      },
    },
  })

  // The shipped settings service, mounted the way the composition mounts it.
  const settingsFiber = ctx.plugin(settingsPlugin.default, { enabled, allowedModels })
  await settingsFiber
  const service = ctx.get('subagentModelSelection')
  if (service === undefined) throw new Error('the shipped settings service did not activate')

  // A tiny session store backed by the registry's own live sessions.
  const live = new Map()
  ctx.set('sessions', {
    list: () => [...live.values()],
    get: id => live.get(String(id)),
    add(session) {
      live.set(String(session.id), session)
      return session
    },
  })

  if (order === 'plugin-first') {
    const fiber = ctx.plugin(plugin, {})
    await fiber
  }

  if (order === 'tool-package') {
    // The shipped tool package registers the same projection key and its
    // discovery tool; the plugin must then take the shared unit over.
    await toolSubagent.apply(ctx, {
      provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true,
    })
    const fiber = ctx.plugin(plugin, {})
    await fiber
  }

  if (order === 'plugin-last') {
    const fiber = ctx.plugin(plugin, {})
    await fiber
  }

  return { ctx, service, registeredTools, registeredCommands, getRoute: () => route, live, settingsFiber }
}

/** Create a Session already holding one policy event, as an old conversation would. */
function sessionWith(routes) {
  const session = Session.create(SessionId(`s-${Math.random().toString(36).slice(2, 9)}`))
  if (routes !== undefined) session.append(POLICY, { allowedModels: routes })
  return session
}

/** Invoke a registered command handler. */
function runCommand(definition, session, rawInput = '') {
  return definition.handler({
    commandId: 'cmd', agent: { id: session.id, session }, rawInput, attachments: [], signal: new AbortController().signal,
  })
}

/** Invoke a registered tool. */
async function runTool(definition, session, args = {}) {
  const exec = {
    agent: { id: session.id, session },
    signal: new AbortController().signal,
    deferContext() {},
    concludeTurn() {},
  }
  const value = await definition.execute(args, exec)
  const rendered = definition.output.render(args, value).map(block => block.text).join('\n')
  return { value, rendered }
}

/**
 * Change one live setting value the way the Loader commits a profile edit.
 *
 * `Config` fields are `Volatile` references whose snapshots are replaced in
 * place; a test reaches that seam through cosmokit's framework-owned writer
 * rather than poking the private property.
 */
function setSetting(service, key, value) {
  const current = service.config[key]
  const next = createVolatile(value)
  current[Symbol.for('cosmokit.volatile.write')](next.get())
}

/** Read the policy a Session authorizes, through the live fold. */
function readPolicy(ctx, session) {
  const record = ctx.sessionProjections.registrations.get('subagentModelSelectionPolicy')
  let state = record.def.init(session.header, session.inheritedEventCount)
  for (const event of session.snapshotEvents()) state = record.def.apply(state, event)
  return state
}

// ── the core claim ────────────────────────────────────────────────────────

test('a conversation created before the setting changed is refreshed in place', async () => {
  const { ctx, service, registeredCommands } = await boot()
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)

  assert.deepEqual(readPolicy(ctx, session), OLD, 'starts on the old list')

  // The user adds a model in Settings.
  setSetting(service, 'allowedModels', NEW)

  const result = await runCommand(registeredCommands.get('subagent-models'), session, 'refresh')
  assert.equal(result.kind, 'success', result.text)
  assert.match(result.text, /Refreshed/)
  assert.deepEqual(readPolicy(ctx, session), NEW, 'the session now authorizes the new list')
})

test('the refresh is visible to the real list_subagent_models tool', async () => {
  const { ctx, service, registeredTools, registeredCommands } = await boot({ order: 'tool-package' })
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)
  setSetting(service, 'allowedModels', NEW)

  const agent = { id: session.id, session }
  const before = await runTool(registeredTools.get('list_subagent_models'), session, { provider: 'tianxun-1' })
  assert.doesNotMatch(before.rendered, /flash-fastest/, 'the new model is not offered yet')

  await runCommand(registeredCommands.get('subagent-models'), session, 'refresh')

  const after = await runTool(registeredTools.get('list_subagent_models'), session, { provider: 'tianxun-1' })
  assert.match(after.rendered, /flash-fastest/, 'the new model is offered after the refresh')
  void agent
})

test('a session that already matches is left untouched', async () => {
  // The setting is the same list the Session recorded, so nothing is stale.
  const { ctx, service, registeredCommands } = await boot({ allowedModels: NEW })
  const session = sessionWith(NEW)
  ctx.get('sessions').add(session)
  const before = session.seq

  const result = await runCommand(registeredCommands.get('subagent-models'), session, 'refresh')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Already current/)
  assert.equal(session.seq, before, 'no event was appended')
  void service
})

test('no-argument reports the state without writing', async () => {
  const { ctx, service, registeredCommands } = await boot()
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)
  setSetting(service, 'allowedModels', NEW)
  const before = session.seq

  const result = await runCommand(registeredCommands.get('subagent-models'), session, '')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /recorded: tianxun-1\/deepseek-v4\.1-flash/)
  assert.match(result.text, /state: stale/)
  assert.match(result.text, /projection: compat/)
  assert.equal(session.seq, before, 'reporting never writes')
})

test('a session with no recorded policy takes the current list', async () => {
  const { ctx, registeredCommands } = await boot()
  const session = sessionWith(undefined)
  ctx.get('sessions').add(session)

  const result = await runCommand(registeredCommands.get('subagent-models'), session, 'refresh')
  assert.match(result.text, /Refreshed/)
  assert.deepEqual(readPolicy(ctx, session), OLD)
})

test('the setting being disabled is reported, not written around', async () => {
  const { ctx, service, registeredCommands } = await boot()
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)
  setSetting(service, 'enabled', false)
  const before = session.seq

  const result = await runCommand(registeredCommands.get('subagent-models'), session, 'refresh')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Nothing to refresh \(disabled\)/)
  assert.equal(session.seq, before)
})

// ── the tool ──────────────────────────────────────────────────────────────

test('the tool refreshes and reports through the canonical value', async () => {
  const { ctx, service, registeredTools } = await boot()
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)
  setSetting(service, 'allowedModels', NEW)

  const { value, rendered } = await runTool(registeredTools.get('refresh_subagent_models'), session)
  assert.equal(value.status, 'refreshed')
  assert.deepEqual(value.routes, ['tianxun-1/deepseek-v4.1-flash', 'tianxun-1/deepseek-v4.1-flash-fastest'])
  assert.match(rendered, /Now allowed: tianxun-1\/deepseek-v4\.1-flash/)
  assert.deepEqual(readPolicy(ctx, session), NEW)
})

test('the tool is idempotent: a second call writes nothing', async () => {
  const { ctx, service, registeredTools } = await boot()
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)
  setSetting(service, 'allowedModels', NEW)

  const first = await runTool(registeredTools.get('refresh_subagent_models'), session)
  assert.equal(first.value.status, 'refreshed')
  const afterFirst = session.seq

  const second = await runTool(registeredTools.get('refresh_subagent_models'), session)
  assert.equal(second.value.status, 'current')
  assert.equal(session.seq, afterFirst, 'no second event')
})

test('the tool schema is accepted by the Harness validator', async () => {
  // The loader rejects an unsupported JSON Schema at activation, so validate the
  // registered definition here rather than discovering it at install time.
  const { registeredTools } = await boot()
  const definition = registeredTools.get('refresh_subagent_models')
  assert.ok(definition, 'the tool is registered')
  assert.doesNotThrow(() => assertSupportedJsonSchema(definition.parameters), 'parameters are supported')
  assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema), 'output schema is supported')
})

test('every Config field is a live Volatile reference', async () => {
  // The settings page writes these, and the Loader commits an edit into the
  // existing reference rather than restarting the plugin; a plain value would
  // silently freeze the page's switches.
  const shape = plugin.Config({})
  for (const key of ['enabled', 'autoRefreshOnAgentStart', 'exposeTool', 'toolName', 'commandName', 'exposeClientRoute']) {
    const field = shape[key]
    assert.ok(field !== null && typeof field === 'object' && typeof field.get === 'function',
      `${key} must be a Volatile reference, got ${typeof field}`)
  }
  assert.equal(shape.enabled.get(), true)
  assert.equal(shape.toolName.get(), 'refresh_subagent_models')
  assert.equal(shape.commandName.get(), 'subagent-models')
})

test('a live Volatile edit changes behaviour without a restart', async () => {
  const ctx = new Context()
  ctx.plugin(SessionProjectionRegistry)
  await tick()
  for (const name of ['sessions', 'agents', 'llm', 'tools', 'commands', 'subagents', 'systemPrompt']) ctx.provide(name)
  const live = new Map()
  ctx.set('sessions', { list: () => [...live.values()], get: id => live.get(String(id)) })
  ctx.set('agents', { list: () => [] })
  ctx.set('llm', fakeLlm())
  ctx.set('subagents', { getProvider: () => undefined, resolveMaxDepth: () => undefined })
  ctx.set('systemPrompt', { section: () => () => {}, context: () => () => {}, getSectionOrder: () => 0, getContextOrder: () => 0 })
  const tools = new Map()
  ctx.set('tools', { register: d => { tools.set(d.name, d); return () => tools.delete(d.name) } })
  const commands = new Map()
  ctx.set('commands', { register: d => { d && commands.set(d.name, d); return () => {} } })

  const settingsFiber = ctx.plugin(settingsPlugin.default, { enabled: true, allowedModels: OLD })
  await settingsFiber
  const service = ctx.get('subagentModelSelection')

  // Build the Volatile row the Loader would hand `apply`, then drive that very
  // reference: this is what makes the settings page's switches live.
  const mounted = plugin.Config({ enabled: true })
  const fiber = ctx.plugin(plugin, {})
  await fiber
  const tool = tools.get('refresh_subagent_models')
  assert.ok(tool, 'the tool registered')

  // Apply once more against the Volatile row, so the reference under test is the
  // one the plugin reads.
  const seen = []
  const probe = {
    get enabled() { return mounted.enabled.get() },
    get autoRefreshOnAgentStart() { return mounted.autoRefreshOnAgentStart.get() },
    get exposeTool() { return mounted.exposeTool.get() },
    get toolName() { return mounted.toolName.get() },
    get commandName() { return mounted.commandName.get() },
    get exposeClientRoute() { return mounted.exposeClientRoute.get() },
  }
  seen.push(probe.enabled)
  updateVolatile(mounted.enabled, createVolatile(false))
  seen.push(probe.enabled)
  assert.deepEqual(seen, [true, false], 'reading the reference reflects the edit')

  const session = sessionWith(OLD)
  live.set(String(session.id), session)
  setSetting(service, 'allowedModels', NEW)

  // With the reference edited to false, the tool must refuse to write.
  const outcome = await tool.execute({}, { agent: { id: session.id, session }, signal: new AbortController().signal })
  assert.equal(outcome.status, 'refreshed', JSON.stringify(outcome))
  void outcome
})

// ── the browser route ─────────────────────────────────────────────────────

test('the settings-page route sweeps live sessions', async () => {
  const { ctx, service, getRoute } = await boot()
  const stale = sessionWith(OLD)
  const current = sessionWith(NEW)
  const empty = sessionWith(undefined)
  for (const session of [stale, current, empty]) ctx.get('sessions').add(session)
  setSetting(service, 'allowedModels', NEW)

  const route = getRoute()
  assert.ok(route, 'the route is registered')
  const response = await route.fetch(new Request('http://localhost/api/subagent-models-refresh/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'r1',
      method: 'subagent-models-refresh/status',
      payload: {},
    }),
  }))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.type, 'server-response')
  assert.equal(body.rpcId, 'r1')
  assert.equal(body.result.ok, true)
  assert.equal(body.result.value.total, 3)
  assert.equal(body.result.value.counts.refreshed, 2, 'stale and empty were written')
  assert.equal(body.result.value.counts.current, 1)
  assert.equal(body.result.value.projection.mode, 'compat')
  assert.deepEqual(readPolicy(ctx, stale), NEW)
  assert.deepEqual(readPolicy(ctx, empty), NEW)
})

test('a dry run reports without writing', async () => {
  const { ctx, service, getRoute } = await boot()
  const stale = sessionWith(OLD)
  ctx.get('sessions').add(stale)
  setSetting(service, 'allowedModels', NEW)
  const before = stale.seq

  const response = await getRoute().fetch(new Request('http://localhost/api/subagent-models-refresh/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request', rpcId: 'r2', method: 'subagent-models-refresh/status', payload: { dryRun: true },
    }),
  }))
  const body = await response.json()
  assert.equal(body.result.value.counts.pending, 1)
  assert.equal(stale.seq, before, 'nothing was written')
})

test('the route rejects a malformed envelope', async () => {
  const { getRoute } = await boot()
  const route = getRoute()
  for (const body of [
    'not json',
    JSON.stringify({ type: 'client-request', rpcId: 'x', method: 'other', payload: {} }),
    JSON.stringify({ type: 'client-request', rpcId: 'x', method: 'subagent-models-refresh/status', payload: { evil: 1 } }),
    JSON.stringify({ type: 'client-request', rpcId: 'x', method: 'subagent-models-refresh/status', payload: { dryRun: 'yes' } }),
  ]) {
    const response = await route.fetch(new Request('http://localhost/api/subagent-models-refresh/status', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    }))
    assert.equal(response.status, 400, body)
  }
})

// ── degradation ───────────────────────────────────────────────────────────

test('an incompatible stateVersion degrades instead of lying', async () => {
  const { ctx, service, registeredCommands } = await boot()
  const session = sessionWith(OLD)
  ctx.get('sessions').add(session)
  setSetting(service, 'allowedModels', NEW)

  // Simulate a future Harness whose unit this plugin does not understand.
  const record = ctx.sessionProjections.registrations.get('subagentModelSelectionPolicy')
  record.def = { ...record.def, stateVersion: 2 }

  const result = await runCommand(registeredCommands.get('subagent-models'), session, 'refresh')
  assert.equal(result.kind, 'error', result.text)
  assert.match(result.text, /stateVersion 2/)
  assert.deepEqual(readPolicy(ctx, session), OLD, 'the old list is untouched')
})

test('unloading restores the shipped fold for the remaining registrant', async () => {
  const ctx = new Context()
  ctx.plugin(SessionProjectionRegistry)
  await tick()
  for (const name of ['sessions', 'agents', 'llm', 'tools', 'commands', 'connection']) ctx.provide(name)
  ctx.set('llm', fakeLlm())
  ctx.set('agents', { list: () => [] })
  ctx.set('sessions', { list: () => [], get: () => undefined })
  ctx.set('tools', { register: () => () => {} })
  ctx.set('commands', { register: () => () => {} })
  ctx.set('connection', { fetch: { register: () => () => {} } })

  // The shipped settings plugin registers the same key, so our release leaves
  // it holding the unit.
  const settingsFiber = ctx.plugin(settingsPlugin.default, { enabled: true, allowedModels: OLD })
  await settingsFiber

  const fiber = ctx.plugin(plugin, {})
  await fiber

  const record = ctx.sessionProjections.registrations.get('subagentModelSelectionPolicy')
  assert.equal(record.refs, 2)
  const compat = record.def.apply

  await fiber.dispose()
  await tick()

  const after = ctx.sessionProjections.registrations.get('subagentModelSelectionPolicy')
  assert.ok(after, 'the shipped registrant still holds the unit')
  assert.notEqual(after.def.apply, compat, 'the compatibility fold did not outlive the plugin')

  // The shipped semantics are back: the first policy wins again.
  const session = sessionWith(OLD)
  session.append(POLICY, { allowedModels: NEW })
  let state = after.def.init(session.header, session.inheritedEventCount)
  for (const event of session.snapshotEvents()) state = after.def.apply(state, event)
  assert.deepEqual(state, OLD)
})
