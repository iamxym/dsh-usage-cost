/**
 * Host-fold checks for the usage-cost plugin. Plain Node, no test framework:
 * the plugin ships without build tooling, so this doubles as a smoke test.
 *
 * Run: node test/cost.test.mjs
 */
import assert from 'node:assert/strict'
import { billingPeriodAt, createUsageCostProjection, estimateCostNano } from '../cost.js'

const PEAK = Date.UTC(2026, 11, 7, 2, 0, 0) // Beijing 2026-12-07 (Mon) 10:00
const IDLE = Date.UTC(2026, 11, 5, 2, 0, 0) // Beijing 2026-12-05 (Sat) 10:00

function stepStart(seq, time, turn = 1, step = 1) {
  return { seq, time, type: 'step/start', data: { turn, step } }
}

function header(seq, time, provider, model) {
  return { seq, time, type: 'request/header', data: { header: { config: { provider, model } }, reason: 'initial' } }
}

function retryStarted(seq, time, turn = 1, step = 1) {
  return { seq, time, type: 'llm/retry-started', data: { retryId: 'r', turn, step, retry: 1 } }
}

function message(seq, time, usage, model = 'deepseek-flash', provider = 'deepseek-account', turn = 1, step = 1) {
  return {
    seq,
    time,
    type: 'assistant/message',
    surfaceOp: 'append',
    data: {
      turn,
      step,
      stream: [{ type: 'chunk', time, chunk: { type: 'usage', usage } }],
      message: { source: { kind: 'model', provider, model } },
      usage,
    },
  }
}

function fold(events) {
  const projection = createUsageCostProjection()
  let state = projection.init()
  for (const event of events) state = projection.apply(state, event)
  return { projection, state, view: projection.wire.view(state) }
}

function usage(inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens) {
  return {
    inputTokens,
    outputTokens,
    ...cacheReadTokens === undefined ? {} : { cacheReadTokens },
    ...cacheWriteTokens === undefined ? {} : { cacheWriteTokens },
  }
}

const close = (left, right) => Math.abs(left - right) < 1e-12

// Billing periods follow the official rule.
assert.equal(billingPeriodAt(PEAK), 'peak')
assert.equal(billingPeriodAt(IDLE), 'idle')

// One million uncached Flash tokens cost ¥2 at peak and ¥1 during idle time.
assert.equal(estimateCostNano(usage(1_000_000, 0), 'deepseek-flash', PEAK), 2_000_000_000)
assert.equal(estimateCostNano(usage(1_000_000, 0), 'deepseek-flash', IDLE), 1_000_000_000)
assert.ok(close(estimateCostNano(usage(0, 0, 1_000_000, 0), 'deepseek-flash', PEAK) / 1e9, 0.04))
assert.equal(estimateCostNano(usage(1_000_000, 0), 'unknown-model', PEAK), undefined)

const peak = fold([stepStart(1, PEAK), message(2, PEAK + 5, usage(1_000_000, 0))])
assert.ok(close(peak.view.total, 2))
assert.deepEqual(peak.view.turns, { 1: 2 })
assert.equal(peak.view.unpriced, 0)

const idle = fold([stepStart(1, IDLE), message(2, IDLE + 5, usage(1_000_000, 0))])
assert.ok(close(idle.view.total, 1))

// A later sample of the same attempt replaces the earlier one instead of stacking.
const replaced = fold([
  stepStart(1, PEAK),
  { seq: 2, time: PEAK, type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: PEAK, chunk: { type: 'usage', usage: usage(1_000_000, 0) } }] } },
  header(3, PEAK, 'deepseek-account', 'deepseek-flash'),
  message(4, PEAK, usage(1_000_000, 0)),
])
assert.ok(close(replaced.view.total, 2))

// A retried attempt is another billed request.
const retried = fold([
  header(1, PEAK, 'deepseek-account', 'deepseek-flash'),
  stepStart(2, PEAK),
  { seq: 3, time: PEAK, type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: PEAK, chunk: { type: 'usage', usage: usage(1_000_000, 0) } }] } },
  retryStarted(4, PEAK),
  message(5, PEAK, usage(1_000_000, 0)),
])
assert.ok(close(retried.view.total, 4))

// Each Turn keeps its own priced subtotal and model.
const perTurn = fold([
  stepStart(1, PEAK, 1, 1),
  message(2, PEAK, usage(1_000_000, 0), 'deepseek-flash', 'deepseek-account', 1, 1),
  stepStart(3, PEAK, 2, 1),
  message(4, PEAK, usage(1_000_000, 0), 'deepseek-v4-pro', 'deepseek-account', 2, 1),
])
assert.ok(close(perTurn.view.total, 11))
assert.deepEqual(perTurn.view.turns, { 1: 2, 2: 9 })

// A retired Flash alias is billed at the Flash price.
const aliased = fold([stepStart(1, PEAK), message(2, PEAK, usage(1_000_000, 0), 'deepseek-v4-flash')])
assert.ok(close(aliased.view.total, 2))

// An unpriced route contributes no money but is counted.
const unpriced = fold([stepStart(1, PEAK), message(2, PEAK, usage(1_000_000, 0), 'other-model', 'other-provider')])
assert.equal(unpriced.view.total, 0)
assert.equal(unpriced.view.unpriced, 1)
assert.deepEqual(unpriced.view.turns, {})

// Internal-only events keep the published reference (no spurious republish).
const first = fold([stepStart(1, PEAK), message(2, PEAK, usage(1_000_000, 0))])
const nextState = first.projection.apply(first.state, stepStart(3, IDLE, 2, 1))
assert.equal(first.projection.wire.view(nextState), first.view)

// The persisted state shape round-trips through JSON.
const restored = JSON.parse(JSON.stringify(first.state))
assert.deepEqual(first.projection.wire.view(first.projection.stateSchema.parse(restored)), first.view)

console.log('usage-cost: all host fold checks passed')
