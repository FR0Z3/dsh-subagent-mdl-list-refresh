/**
 * Pure-logic tests: the comparison that decides whether a Session needs a
 * newer policy event. No Harness package is involved.
 *
 * Run: node --test tests/logic.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  POLICY_EVENT,
  PROJECTION_KEY,
  SUPPORTED_STATE_VERSION,
  decideRefresh,
  describeDiff,
  desiredRoutesFrom,
  diffRoutes,
  formatRoutes,
  normalizeRoutes,
  routeKey,
  sameRoutes,
} from '../logic.js'

const A = { provider: 'p1', model: 'm-old' }
const B = { provider: 'p1', model: 'm-new' }

test('the durable contract this plugin depends on is pinned', () => {
  assert.equal(POLICY_EVENT, 'subagent/model-selection-policy')
  assert.equal(PROJECTION_KEY, 'subagentModelSelectionPolicy')
  assert.equal(SUPPORTED_STATE_VERSION, 1)
})

test('normalizeRoutes detaches, deduplicates, and rejects malformed input', () => {
  const input = [{ ...A }, { ...A }, { ...B }]
  const routes = normalizeRoutes(input)
  assert.deepEqual(routes, [A, B])
  assert.notEqual(routes[0], input[0], 'routes must be detached copies')

  assert.deepEqual(normalizeRoutes([]), [])
  assert.equal(normalizeRoutes(null), undefined)
  assert.equal(normalizeRoutes('nope'), undefined)
  assert.equal(normalizeRoutes([{ provider: '', model: 'm' }]), undefined)
  assert.equal(normalizeRoutes([{ provider: 'p', model: 7 }]), undefined)
  assert.equal(normalizeRoutes([null]), undefined)
})

test('sameRoutes compares as a set, ignoring order', () => {
  assert.equal(sameRoutes([A, B], [B, A]), true)
  assert.equal(sameRoutes([A, B], [A]), false)
  assert.equal(sameRoutes([A], [A, B]), false)
  assert.equal(sameRoutes([], []), true)
  assert.equal(sameRoutes(null, null), false, 'unreadable input is never "same"')
})

test('routeKey separates the two fields', () => {
  assert.equal(routeKey({ provider: 'a', model: 'b' }), 'a\u0000b')
  assert.notEqual(routeKey({ provider: 'ab', model: '' }), routeKey({ provider: 'a', model: 'b' }))
})

test('diffRoutes reports both directions', () => {
  assert.deepEqual(diffRoutes([A], [A, B]), { added: [B], removed: [] })
  assert.deepEqual(diffRoutes([A, B], [B]), { added: [], removed: [A] })
  assert.deepEqual(diffRoutes([A], [B]), { added: [B], removed: [A] })
  assert.deepEqual(diffRoutes([A], [A]), { added: [], removed: [] })
})

test('desiredRoutesFrom reads the Host setting shape', () => {
  assert.deepEqual(desiredRoutesFrom({ enabled: true, allowedModels: [A] }).desired, [A])
  assert.equal(desiredRoutesFrom({ enabled: false, allowedModels: [A] }).reason, 'disabled')
  assert.equal(desiredRoutesFrom({ enabled: true, allowedModels: [] }).reason, 'empty')
  assert.equal(desiredRoutesFrom({ enabled: true, allowedModels: 'x' }).reason, 'invalid')
  assert.equal(desiredRoutesFrom(undefined).reason, 'unavailable')
  assert.equal(desiredRoutesFrom(null).reason, 'unavailable')
})

test('a Session with no recorded policy takes the current list', () => {
  const decision = decideRefresh({ recorded: undefined, desired: [A, B] })
  assert.equal(decision.action, 'write')
  assert.equal(decision.reason, 'missing')
  assert.deepEqual(decision.routes, [A, B])
})

test('a matching list is left alone — the user asked for compare-then-write', () => {
  const decision = decideRefresh({ recorded: [B, A], desired: [A, B] })
  assert.equal(decision.action, 'skip')
  assert.equal(decision.reason, 'current')
})

test('a stale list is rewritten with the whole current list', () => {
  const decision = decideRefresh({ recorded: [A], desired: [A, B] })
  assert.equal(decision.action, 'write')
  assert.equal(decision.reason, 'stale')
  assert.deepEqual(decision.routes, [A, B], 'the write carries the full list, not just the addition')
  assert.deepEqual(decision.diff, { added: [B], removed: [] })
})

test('a narrowed setting also rewrites', () => {
  const decision = decideRefresh({ recorded: [A, B], desired: [B] })
  assert.equal(decision.action, 'write')
  assert.deepEqual(decision.diff, { added: [], removed: [A] })
})

test('an unconfigured setting never writes', () => {
  assert.equal(decideRefresh({ recorded: [A], desired: undefined }).action, 'skip')
  assert.equal(decideRefresh({ recorded: [A], desired: undefined }).reason, 'unconfigured')
})

test('a recorded empty list is a real answer, not "missing"', () => {
  // The unit returns null for "no policy"; an empty array never reaches here,
  // but if it did it must not be confused with an absent record.
  const decision = decideRefresh({ recorded: [], desired: [A] })
  assert.equal(decision.action, 'write')
  assert.equal(decision.reason, 'stale')
})

test('formatRoutes renders a readable list', () => {
  assert.equal(formatRoutes([A, B]), 'p1/m-old, p1/m-new')
  assert.equal(formatRoutes([]), '(none)')
  assert.equal(formatRoutes(undefined), '(unrecorded)')
})

test('describeDiff counts routes', () => {
  assert.equal(describeDiff({ added: [A], removed: [] }), '+1 route, -0 routes')
  assert.equal(describeDiff({ added: [A, B], removed: [B] }), '+2 routes, -1 route')
})
