/**
 * Host half of the subagent model-route refresh.
 *
 * A Session's authorized child LLM routes are recorded once, in a
 * `subagent/model-selection-policy` event, and the shipped projection keeps the
 * FIRST such event for the life of that Session. Adding a model to the setting
 * therefore reaches only Sessions created afterwards, which is why an older
 * conversation keeps offering the list it was born with.
 *
 * This plugin re-points that projection at "the latest committed policy wins"
 * and appends a newer policy event on request, so a running conversation picks
 * up the current list without being restarted. It owns no durable state of its
 * own: the Session log stays the single source of truth and every decision is
 * re-derived from it.
 *
 * Ownership is taken over in place. The shipped settings plugin registers the
 * same key at the same `stateVersion`, so a second registration shares one unit;
 * the compatibility fold is installed onto that shared unit, which keeps the
 * shipped reader, `list_subagent_models`, and the delegation preflight in
 * agreement. When the unit cannot be taken over (a newer `stateVersion`, or a
 * registry shape this build does not recognize) the plugin degrades to writing
 * a first policy only, and says so instead of reporting a refresh that did not
 * happen.
 */
import z from '@deepseek-ai/schemastery'
import {
  POLICY_EVENT,
  PROJECTION_KEY,
  SUPPORTED_STATE_VERSION,
  decideRefresh,
  describeDiff,
  desiredRoutesFrom,
  formatRoutes,
  normalizeRoutes,
  sameRoutes,
} from './logic.js'

/** Every diagnostic this plugin writes shares this prefix. */
const SCOPE = 'subagent model refresh'

/** Absolute route below `/api`; equals `/<channel>/<method>` for the browser half. */
const ROUTE = '/api/subagent-models-refresh/status'

/** RPC method carried inside the transport envelope. */
const RPC_METHOD = 'subagent-models-refresh/status'

/**
 * The fold the shipped projection uses: the first policy event wins.
 *
 * Kept here so unloading this plugin can hand the shared unit back exactly the
 * semantics it had before the takeover.
 * @param {unknown} policy - previous state.
 * @param {{type: string, data: unknown}} event - one committed event.
 * @returns {unknown} the next state.
 */
function shippedPolicyWins(policy, event) {
  if (policy !== null || event.type !== POLICY_EVENT) return policy
  return normalizeRoutes(event.data?.allowedModels) ?? policy
}

/**
 * The compatibility fold: the latest committed policy wins.
 *
 * An event this unit does not own returns the same state reference, so the
 * registry does no downstream work for the rest of the log.
 * @param {unknown} policy - previous state.
 * @param {{type: string, data: unknown}} event - one committed event.
 * @returns {unknown} the next state.
 */
function latestPolicyWins(policy, event) {
  if (event.type !== POLICY_EVENT) return policy
  const routes = normalizeRoutes(event.data?.allowedModels)
  if (routes === undefined || routes.length === 0) return policy
  return routes
}

/**
 * Validate one folded or checkpointed policy state.
 *
 * Deliberately lenient and dependency-free: the registry only calls `parse`,
 * and a checkpoint written by the shipped fold must keep loading here.
 * @param {unknown} value - persisted or folded state.
 * @returns {Array<object> | null} validated routes.
 */
function parsePolicyState(value) {
  if (value === null) return null
  const routes = normalizeRoutes(value)
  if (routes === undefined) throw new Error(`${SCOPE}: invalid persisted policy state`)
  return routes.length === 0 ? null : routes
}

const stateSchema = { parse: parsePolicyState }

/** Registered when no shipped unit holds the key yet. */
const compatDefinition = {
  key: PROJECTION_KEY,
  stateVersion: SUPPORTED_STATE_VERSION,
  stateSchema,
  init: () => null,
  apply: latestPolicyWins,
}

/**
 * Whether a value looks like the registry's live registration record.
 * @param {unknown} value - candidate.
 * @returns {boolean} whether it carries the fields the takeover needs.
 */
function isRegistrationRecord(value) {
  return value !== null && typeof value === 'object'
    && value.def !== null && typeof value.def === 'object'
    && value.cells instanceof WeakMap
    && typeof value.refs === 'number'
}

export const name = 'subagent-models-refresh'

export const inject = ['sessionProjections', 'commands', 'tools']

export const Config = z.object({
  // Volatile: the settings page writes these and a change must take effect on
  // the next refresh rather than restarting the plugin.
  enabled: z.boolean().default(true).volatile(),
  autoRefreshOnAgentStart: z.boolean().default(true).volatile(),
  exposeTool: z.boolean().default(true).volatile(),
  toolName: z.string().default('refresh_subagent_models').volatile(),
  commandName: z.string().default('subagent-models').volatile(),
  exposeClientRoute: z.boolean().default(true).volatile(),
})

/**
 * Install the refresh capability.
 * @param {import('@deepseek-ai/cordis').Context} ctx - owning context.
 * @param {object} config - validated row configuration; every field is a
 *   `Volatile` reference, so it is sampled on use rather than at activation.
 * @returns {Promise<void>} resolves once the ownership attempt settled.
 */
export async function apply(ctx, config) {
  /**
   * Sample one Config field.
   *
   * The row's fields are declared `.volatile()`, so the Loader commits an edit
   * into the existing reference without restarting this plugin; reading through
   * `get()` on each use is what makes that live.
   * @param {string} key - field name.
   * @param {unknown} fallback - value to use when the reference is absent.
   * @returns {unknown} the current value.
   */
  const sample = (key, fallback) => {
    const reference = config?.[key]
    if (reference === undefined || reference === null) return fallback
    if (typeof reference.get === 'function') {
      const value = reference.get()
      return value === undefined ? fallback : value
    }
    return reference
  }

  /** The live settings, sampled fresh on every read. */
  const settings = {
    get enabled() { return sample('enabled', true) !== false },
    get autoRefreshOnAgentStart() { return sample('autoRefreshOnAgentStart', true) !== false },
    get exposeTool() { return sample('exposeTool', true) !== false },
    get toolName() { return sample('toolName', 'refresh_subagent_models') },
    get commandName() { return sample('commandName', 'subagent-models') },
    get exposeClientRoute() { return sample('exposeClientRoute', true) !== false },
  }

  /** Our own registration, which holds the shared unit while this plugin loads. */
  let handle
  /** The fold displaced by the takeover, restored on unload when known. */
  let displacedApply
  /** Last ownership outcome, surfaced by the command, the tool, and the route. */
  let ownership = { mode: 'unknown', reason: 'not attempted' }

  const logger = ctx.logger

  /**
   * Read the live registration record for the projection key.
   * @returns {object | undefined} the record, or undefined when unregistered.
   */
  function liveRecord() {
    const table = ctx.sessionProjections?.registrations
    if (!(table instanceof Map)) return undefined
    const record = table.get(PROJECTION_KEY)
    return isRegistrationRecord(record) ? record : undefined
  }

  /**
   * Drop every live cell built under a different fold, so the next read refolds
   * from `init` under the installed one.
   * @param {object} record - live registration record.
   */
  function resetCells(record) {
    for (const session of ctx.sessions?.list?.() ?? []) {
      if (record.cells.has(session)) record.cells.delete(session)
    }
  }

  /**
   * Install the compatibility fold on whatever unit currently holds the key.
   *
   * Runs at load and again before every write: the registry replaces a unit when
   * its last registrant releases, so a long-lived plugin can find itself looking
   * at a fresh record that never saw the swap.
   * @returns {{ok: boolean, mode: string, reason: string}} the outcome.
   */
  function ensureOwnership() {
    const record = liveRecord()
    if (record === undefined) {
      ownership = { mode: 'absent', reason: 'no projection unit is registered for this key' }
      return { ok: false, ...ownership }
    }
    const version = record.def.stateVersion
    if (version !== SUPPORTED_STATE_VERSION) {
      ownership = {
        mode: 'degraded',
        reason: `the installed projection uses stateVersion ${String(version)}; this plugin supports ${SUPPORTED_STATE_VERSION}`,
      }
      return { ok: false, ...ownership }
    }
    if (record.def.apply === latestPolicyWins) {
      ownership = { mode: 'compat', reason: 'the compatibility fold is installed' }
      return { ok: true, ...ownership }
    }
    try {
      if (displacedApply === undefined) {
        displacedApply = record.def.apply === shippedPolicyWins ? shippedPolicyWins : record.def.apply
      }
      record.def = { ...record.def, apply: latestPolicyWins }
      resetCells(record)
      ownership = { mode: 'compat', reason: 'the compatibility fold was installed on the shared unit' }
      return { ok: true, ...ownership }
    } catch (error) {
      ownership = { mode: 'degraded', reason: `the shared unit could not be taken over: ${String(error?.message ?? error)}` }
      return { ok: false, ...ownership }
    }
  }

  /**
   * Sample the live Host setting.
   * @returns {{desired?: Array<object>, reason: string}} the routes to authorize.
   */
  function currentDesired() {
    const service = ctx.get('subagentModelSelection')
    if (service === undefined) return { reason: 'unavailable' }
    const source = service.config
    if (source === undefined) return { reason: 'unavailable' }
    return desiredRoutesFrom({
      enabled: source.enabled?.get?.(),
      allowedModels: source.allowedModels?.get?.(),
    })
  }

  /**
   * Read the routes one Session currently authorizes.
   * @param {object} session - the Session to inspect.
   * @returns {{known: boolean, routes?: Array<object>}} the recorded routes;
   *   `known: false` means no policy was ever recorded, or it could not be read.
   */
  function recordedRoutes(session) {
    if (handle === undefined) return { known: false }
    let state
    try {
      state = handle.stateOf(session)
    } catch (error) {
      logger?.warn?.(`${SCOPE}: cannot read the recorded policy (${String(error?.message ?? error)})`)
      return { known: false }
    }
    // `null` is the unit's "no policy recorded yet" state, not an empty list.
    if (state === null) return { known: false }
    const routes = normalizeRoutes(state)
    if (routes === undefined) return { known: false }
    return { known: true, routes }
  }

  /**
   * Refresh one Session when its recorded routes differ from the setting.
   *
   * Synchronous on purpose: `agent/created` listeners run before creation
   * resolves, and the write must be committed by the time this returns.
   * @param {object} session - target Session.
   * @param {{dryRun?: boolean}} [options] - `dryRun` reports without writing.
   * @returns {object} the outcome, with `status` one of `refreshed`, `current`,
   *   `pending` (dry run), `skipped`, or `failed`.
   */
  function refreshSession(session, options = {}) {
    const sessionId = String(session.id)
    if (!settings.enabled) return { status: 'skipped', reason: 'disabled', sessionId }
    const desired = currentDesired()
    if (desired.desired === undefined) return { status: 'skipped', reason: desired.reason, sessionId }

    const recorded = recordedRoutes(session)
    const decision = decideRefresh({
      recorded: recorded.known ? recorded.routes : undefined,
      desired: desired.desired,
    })
    if (decision.action === 'skip') {
      return { status: 'current', reason: decision.reason, sessionId, routes: recorded.routes ?? [] }
    }
    if (options.dryRun === true) {
      return { status: 'pending', reason: decision.reason, sessionId, routes: desired.desired, diff: decision.diff }
    }

    const owned = ensureOwnership()
    if (!owned.ok && recorded.known && recorded.routes.length > 0) {
      // Without the compatibility fold a second policy event is ignored, so the
      // only honest answer is a failure that names the reason.
      return { status: 'failed', reason: owned.reason, sessionId, routes: recorded.routes }
    }
    try {
      session.append(POLICY_EVENT, { allowedModels: desired.desired.map(route => ({ ...route })) })
    } catch (error) {
      return {
        status: 'failed',
        reason: `the policy event could not be appended: ${String(error?.message ?? error)}`,
        sessionId,
      }
    }
    // Read back rather than trust the write: this is what detects a takeover
    // that silently did not apply.
    const after = recordedRoutes(session)
    if (!after.known || !sameRoutes(after.routes, desired.desired)) {
      return {
        status: 'failed',
        reason: 'the appended policy did not take effect; the installed projection still prefers the first event',
        sessionId,
        routes: after.routes,
      }
    }
    return { status: 'refreshed', reason: decision.reason, sessionId, routes: after.routes, diff: decision.diff }
  }

  // ── ownership ─────────────────────────────────────────────────────────────

  // Registering is what makes the swap possible in the common case where this
  // plugin activates before the shipped settings plugin.
  try {
    handle = await ctx.sessionProjections.register(compatDefinition)
  } catch (error) {
    logger?.warn?.(`${SCOPE}: could not register the compatibility unit (${String(error?.message ?? error)})`)
  }
  ensureOwnership()

  // A registration that appears later (HMR, or the settings plugin activating
  // after us) can replace the record, so re-check whenever the tool roster moves.
  ctx.effect(() => ctx.on('tools/change', () => { ensureOwnership() }), `${SCOPE}: ownership on tool change`)

  // ── automatic refresh ─────────────────────────────────────────────────────

  if (settings.autoRefreshOnAgentStart) {
    ctx.effect(() => ctx.on('agent/created', ({ agent, source }) => {
      // A brand-new top-level Session was just handed the current list by the
      // shipped plugin, so this only ever writes for a Session that is behind:
      // a resumed conversation, a forked child, or one created earlier.
      const session = agent?.session
      if (session === undefined) return
      try {
        const outcome = refreshSession(session)
        if (outcome.status === 'refreshed') {
          logger?.info?.(`${SCOPE}: refreshed ${outcome.sessionId} on ${source} (${describeDiff(outcome.diff)})`)
        } else if (outcome.status === 'failed') {
          logger?.warn?.(`${SCOPE}: could not refresh ${outcome.sessionId}: ${outcome.reason}`)
        }
      } catch (error) {
        logger?.warn?.(`${SCOPE}: refresh failed for ${String(session.id)}: ${String(error?.message ?? error)}`)
      }
    }), `${SCOPE}: resume refresh`)
  }

  // ── the command ───────────────────────────────────────────────────────────

  /**
   * Describe one Session's state for a human.
   * @param {object} session - target Session.
   * @returns {string} the report.
   */
  function describeSession(session) {
    const recorded = recordedRoutes(session)
    const desired = currentDesired()
    const lines = [
      `session ${String(session.id)}`,
      `  recorded: ${recorded.known ? formatRoutes(recorded.routes) : '(unreadable)'}`,
    ]
    if (desired.desired === undefined) {
      lines.push(`  setting: ${desired.reason === 'disabled' ? 'disabled' : `unavailable (${desired.reason})`}`)
      lines.push('  state: the setting authorizes no routes, so nothing would be written')
    } else {
      lines.push(`  setting: ${formatRoutes(desired.desired)}`)
      const decision = decideRefresh({ recorded: recorded.known ? recorded.routes : undefined, desired: desired.desired })
      lines.push(decision.action === 'skip'
        ? '  state: current'
        : `  state: stale (${describeDiff(decision.diff)}) — run \`/${settings.commandName} refresh\``)
    }
    lines.push(`  projection: ${ownership.mode} — ${ownership.reason}`)
    return lines.join('\n')
  }

  ctx.effect(() => ctx.commands.register({
    name: settings.commandName,
    description: 'Show the subagent model routes this session may use, or refresh them from the current setting',
    input: { hint: 'refresh' },
    handler: (invocation) => {
      const argument = invocation.rawInput.trim()
      const session = invocation.agent?.session
      if (session === undefined) return { kind: 'error', text: 'This command needs a Session.' }
      if (argument.length === 0) return { kind: 'success', text: describeSession(session) }
      if (argument !== 'refresh') {
        return {
          kind: 'error',
          text: `Usage: /${settings.commandName} (no argument shows the current routes; \`refresh\` re-reads the setting)`,
        }
      }
      const outcome = refreshSession(session)
      if (outcome.status === 'refreshed') {
        return {
          kind: 'success',
          text: `Refreshed this session (${describeDiff(outcome.diff)}).\n  routes: ${formatRoutes(outcome.routes)}`,
        }
      }
      if (outcome.status === 'current') {
        return { kind: 'success', text: `Already current: ${formatRoutes(outcome.routes)}` }
      }
      if (outcome.status === 'skipped') {
        return { kind: 'success', text: `Nothing to refresh (${outcome.reason}).` }
      }
      return { kind: 'error', text: `Not refreshed: ${outcome.reason}` }
    },
  }), `${SCOPE}: command`)

  // ── the model-facing tool ─────────────────────────────────────────────────

  if (settings.exposeTool) {
    ctx.effect(() => ctx.tools.register({
      name: settings.toolName,
      description:
        'Compare the subagent LLM routes this Session may select against the current setting, and refresh the Session '
        + 'only when they differ. Call it when `list_subagent_models` looks narrower than expected, or before delegating '
        + 'to a model that was added to the setting after this conversation started. A Session that already matches is '
        + 'left untouched. When you then call `list_subagent_models`, omit `model` entirely rather than sending an empty '
        + 'string: `provider` alone lists that provider\'s models, and an empty `model` is rejected.',
      parameters: {},
      output: {
        // `ctx.tools.register` takes a raw JSON Schema, so `required` is the
        // object-level array here (the `defineTool` helper's per-property
        // `required: true` annotation only exists in its own authoring DSL).
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['status', 'reason', 'routes'],
          properties: {
            status: { type: 'string', description: 'refreshed, current, skipped, or failed.' },
            reason: { type: 'string', description: 'Why the session was or was not written.' },
            routes: {
              type: 'array',
              description: 'Every provider/model route the session now authorizes.',
              items: { type: 'string' },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: renderToolResult(value) }],
      },
      // One Session's log gains an event; two concurrent calls would interleave.
      isConcurrencySafe: () => false,
      async execute(_args, exec) {
        const session = exec.agent?.session
        if (session === undefined) throw new Error(`${settings.toolName} requires a calling agent`)
        const outcome = refreshSession(session)
        const routes = normalizeRoutes(outcome.routes) ?? []
        return {
          status: outcome.status,
          reason: outcome.reason,
          routes: routes.map(route => `${route.provider}/${route.model}`),
        }
      },
    }), `${SCOPE}: tool`)
  }

  // ── the browser route ─────────────────────────────────────────────────────

  /**
   * Refresh every live Session, for the settings-page button.
   * @param {boolean} dryRun - report without writing.
   * @returns {object} per-status counts plus the sessions that changed.
   */
  function sweepSessions(dryRun) {
    ensureOwnership()
    const sessions = ctx.sessions?.list?.() ?? []
    const counts = { refreshed: 0, current: 0, skipped: 0, failed: 0, pending: 0 }
    const failures = []
    const changed = []
    for (const session of sessions) {
      const outcome = refreshSession(session, { dryRun })
      counts[outcome.status] = (counts[outcome.status] ?? 0) + 1
      if (outcome.status === 'failed') failures.push({ sessionId: outcome.sessionId, reason: outcome.reason })
      if (outcome.status === 'refreshed' || (dryRun && outcome.status === 'pending')) {
        changed.push({ sessionId: outcome.sessionId, reason: outcome.reason, routes: formatRoutes(outcome.routes) })
      }
    }
    const desired = currentDesired()
    return {
      dryRun,
      total: sessions.length,
      counts,
      changed,
      failures,
      setting: desired.desired === undefined
        ? { available: false, reason: desired.reason }
        : { available: true, routes: formatRoutes(desired.desired) },
      projection: { mode: ownership.mode, reason: ownership.reason },
    }
  }

  if (settings.exposeClientRoute) {
    // `connection` is a web-surface service; a CLI profile simply has none.
    ctx.inject(['connection'], (scoped) => {
      scoped.effect(() => scoped.connection.fetch.register({
        path: ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          let message
          try {
            message = await request.json()
          } catch {
            return new Response('Invalid JSON', { status: 400 })
          }
          const payload = message?.payload
          const valid = message?.type === 'client-request'
            && typeof message.rpcId === 'string' && message.rpcId.length <= 128
            && message.method === RPC_METHOD
            && payload !== null && typeof payload === 'object' && !Array.isArray(payload)
            && Object.keys(payload).every(key => key === 'dryRun')
            && (payload.dryRun === undefined || typeof payload.dryRun === 'boolean')
          if (!valid) return new Response('Invalid request', { status: 400 })
          let result
          try {
            result = { ok: true, value: sweepSessions(payload.dryRun === true) }
          } catch (error) {
            result = {
              ok: false,
              error: {
                code: 'subagent-models-refresh/unavailable',
                message: String(error?.message ?? error),
                details: {},
              },
            }
          }
          return new Response(JSON.stringify({ type: 'server-response', rpcId: message.rpcId, result }), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
          })
        },
      }), `${SCOPE}: client route`)
    })
  }

  // ── teardown ──────────────────────────────────────────────────────────────

  ctx.effect(() => async () => {
    // Our fold must not outlive this plugin: hand the shared unit back the
    // shipped semantics whenever another registrant still holds it.
    try {
      const record = liveRecord()
      if (record === undefined || record.def.apply !== latestPolicyWins) return
      if (record.refs <= 1) return // our release replaces the unit anyway
      record.def = { ...record.def, apply: displacedApply ?? shippedPolicyWins }
      resetCells(record)
    } catch (error) {
      logger?.warn?.(`${SCOPE}: could not restore the shipped fold (${String(error?.message ?? error)})`)
    }
  }, `${SCOPE}: restore shipped fold`)
}

/**
 * Render the tool result for the model.
 * @param {{status?: string, reason?: string, routes?: string[]}} value - canonical value.
 * @returns {string} model-facing text.
 */
function renderToolResult(value) {
  const routes = Array.isArray(value?.routes) && value.routes.length > 0 ? value.routes.join(', ') : '(none)'
  switch (value?.status) {
    case 'refreshed':
      return `Refreshed this session's subagent routes (${value.reason}).\nNow allowed: ${routes}`
    case 'current':
      return `Already current; nothing was written.\nAllowed: ${routes}`
    case 'skipped':
      return `Nothing to refresh (${value.reason}); the setting authorizes no routes for new Sessions.`
    default:
      return `Could not refresh (${value?.reason ?? 'unknown'}).\nStill allowed: ${routes}`
  }
}
