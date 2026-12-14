/**
 * Pure decisions for the subagent model-route refresh.
 *
 * The Harness records a Session's authorized child LLM routes once, in a
 * `subagent/model-selection-policy` event, and the shipped projection keeps the
 * FIRST such event forever. Everything here is the policy comparison that
 * decides whether a Session needs a newer event; nothing in this module touches
 * a Session, a service, or a projection.
 */

/** Durable event carrying one Session's authorized child routes. */
export const POLICY_EVENT = 'subagent/model-selection-policy'

/** Host-only projection key that folds those events. */
export const PROJECTION_KEY = 'subagentModelSelectionPolicy'

/** The only fold version this plugin understands; a newer one disables refresh. */
export const SUPPORTED_STATE_VERSION = 1

/**
 * Stable identity for one provider/model pair.
 * @param {object} route - exact route.
 * @returns {string} opaque lookup key.
 */
export function routeKey(route) {
  return `${route.provider}\u0000${route.model}`
}

/**
 * Validate and detach a route list, dropping duplicates.
 * @param {unknown} routes - candidate list.
 * @returns {Array<{provider: string, model: string}> | undefined} detached routes, or undefined when malformed.
 */
export function normalizeRoutes(routes) {
  if (!Array.isArray(routes)) return undefined
  const seen = new Set()
  const detached = []
  for (const route of routes) {
    if (route === null || typeof route !== 'object') return undefined
    const { provider, model } = route
    if (typeof provider !== 'string' || provider.length === 0) return undefined
    if (typeof model !== 'string' || model.length === 0) return undefined
    const key = routeKey({ provider, model })
    if (seen.has(key)) continue
    seen.add(key)
    detached.push({ provider, model })
  }
  return detached
}

/**
 * Compare two route lists as sets.
 * @param {unknown} left - first list.
 * @param {unknown} right - second list.
 * @returns {boolean} whether both lists name the same routes.
 */
export function sameRoutes(left, right) {
  const a = normalizeRoutes(left)
  const b = normalizeRoutes(right)
  if (a === undefined || b === undefined) return false
  if (a.length !== b.length) return false
  const keys = new Set(a.map(routeKey))
  return b.every(route => keys.has(routeKey(route)))
}

/**
 * Routes one list has and the other lacks.
 * @param {unknown} before - the recorded list.
 * @param {unknown} after - the desired list.
 * @returns {{added: Array<object>, removed: Array<object>}} the difference.
 */
export function diffRoutes(before, after) {
  const recorded = normalizeRoutes(before) ?? []
  const desired = normalizeRoutes(after) ?? []
  const recordedKeys = new Set(recorded.map(routeKey))
  const desiredKeys = new Set(desired.map(routeKey))
  return {
    added: desired.filter(route => !recordedKeys.has(routeKey(route))),
    removed: recorded.filter(route => !desiredKeys.has(routeKey(route))),
  }
}

/**
 * Turn the live Host setting into the route list a Session should carry.
 * @param {{enabled?: unknown, allowedModels?: unknown} | undefined} settings - sampled setting.
 * @returns {{desired?: Array<object>, reason: string}} the routes to authorize, or why none.
 */
export function desiredRoutesFrom(settings) {
  if (settings === undefined || settings === null) return { reason: 'unavailable' }
  if (settings.enabled !== true) return { reason: 'disabled' }
  const routes = normalizeRoutes(settings.allowedModels)
  if (routes === undefined) return { reason: 'invalid' }
  if (routes.length === 0) return { reason: 'empty' }
  return { desired: routes, reason: 'ok' }
}

/**
 * Decide whether one Session needs a new policy event.
 *
 * A recorded list that already matches the setting is left alone: the user asked
 * for "compare, then refresh only when something is missing". A Session with no
 * recorded policy predates the feature, so it takes the current list.
 * @param {{recorded: unknown, desired: Array<object> | undefined}} input - recorded and configured routes.
 * @returns {{action: 'skip' | 'write', reason: string, routes?: Array<object>, diff?: object}} the decision.
 */
export function decideRefresh({ recorded, desired }) {
  if (desired === undefined) return { action: 'skip', reason: 'unconfigured' }
  const current = normalizeRoutes(recorded)
  if (current === undefined) {
    return { action: 'write', reason: 'missing', routes: desired, diff: { added: desired, removed: [] } }
  }
  if (sameRoutes(current, desired)) return { action: 'skip', reason: 'current' }
  return { action: 'write', reason: 'stale', routes: desired, diff: diffRoutes(current, desired) }
}

/**
 * Render routes for a human-facing line.
 * @param {unknown} routes - route list.
 * @returns {string} `provider/model` pairs, or a placeholder.
 */
export function formatRoutes(routes) {
  const list = normalizeRoutes(routes)
  if (list === undefined) return '(unrecorded)'
  if (list.length === 0) return '(none)'
  return list.map(route => `${route.provider}/${route.model}`).join(', ')
}

/**
 * One-line summary of a route difference.
 * @param {{added: Array<object>, removed: Array<object>}} diff - the difference.
 * @returns {string} a compact description such as `+1 route, -0 routes`.
 */
export function describeDiff(diff) {
  return `+${diff.added.length} route${diff.added.length === 1 ? '' : 's'}, -${diff.removed.length} route${diff.removed.length === 1 ? '' : 's'}`
}
