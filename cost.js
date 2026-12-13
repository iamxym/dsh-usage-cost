/**
 * DSH usage-cost — host half's pure fold.
 *
 * Prices provider-reported token usage with the published DeepSeek list rates
 * (peak/idle billing, cache hit/miss) and keeps both the whole-session total and
 * a per-Turn breakdown in one durable session projection named `usageCost`.
 *
 * The price table is data: update `PRICES`, `ALIASES` or `HOLIDAY_RANGES` from
 * the official pages and bump `PRICE_VERSION` in the same change. The version is
 * also the projection stateVersion, so persisted estimates computed under old
 * rates are discarded instead of mixed with the new table.
 *
 * Costs stay in integer nano-CNY for exactness (every published rate has at
 * most three decimals, so `tokens × rate × 1000` is an integer) and are
 * converted to yuan only for the wire payload.
 */

/** Bump with any price, alias, holiday, or fold change. */
export const PRICE_VERSION = 1

export const PRICE_SOURCE_URL = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'
export const HOLIDAY_SOURCE_URL = 'https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm'

/** CNY per million tokens, by model and billing period. */
export const PRICES = {
  'deepseek-flash': {
    peak: { cacheHitInput: 0.04, cacheMissInput: 2, output: 8 },
    idle: { cacheHitInput: 0.02, cacheMissInput: 1, output: 4 },
  },
  'deepseek-v4-pro': {
    peak: { cacheHitInput: 0.3, cacheMissInput: 9, output: 27 },
    idle: { cacheHitInput: 0.15, cacheMissInput: 4.5, output: 13.5 },
  },
}

/** Retired model names billed at the current Flash price. */
export const ALIASES = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
}

/** Inclusive mainland statutory-holiday ranges, Beijing dates. */
export const HOLIDAY_RANGES = [
  ['2025-01-01', '2025-01-01'],
  ['2025-01-28', '2025-02-04'],
  ['2025-04-04', '2025-04-06'],
  ['2025-05-01', '2025-05-05'],
  ['2025-05-31', '2025-06-02'],
  ['2025-10-01', '2025-10-08'],
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
]

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const NANO_PER_YUAN = 1_000_000_000

/** Peak windows in Beijing time, half-open `[startHour, endHour)` pairs. */
const PEAK_WINDOWS = [[9, 12], [14, 18]]

function holidayDates() {
  const dates = new Set()
  for (const [from, to] of HOLIDAY_RANGES) {
    const start = Date.parse(`${from}T00:00:00Z`)
    const end = Date.parse(`${to}T00:00:00Z`)
    for (let day = start; day <= end; day += 24 * 60 * 60 * 1000) {
      dates.add(new Date(day).toISOString().slice(0, 10))
    }
  }
  return dates
}

const HOLIDAYS = holidayDates()

/**
 * Classify one instant as peak or idle billing.
 * @param {number} timeMs Unix epoch milliseconds.
 * @returns {'peak' | 'idle'}
 */
export function billingPeriodAt(timeMs) {
  const local = new Date(timeMs + BEIJING_OFFSET_MS)
  const weekday = local.getUTCDay() === 0 ? 7 : local.getUTCDay()
  const date = local.toISOString().slice(0, 10)
  if (weekday > 5 || HOLIDAYS.has(date)) return 'idle'
  const minuteOfDay = local.getUTCHours() * 60 + local.getUTCMinutes()
  return PEAK_WINDOWS.some(([startHour, endHour]) => minuteOfDay >= startHour * 60 && minuteOfDay < endHour * 60)
    ? 'peak'
    : 'idle'
}

/**
 * Resolve one model's published price at one instant.
 * @param {string} model provider model id.
 * @param {number} timeMs Unix epoch milliseconds.
 * @returns {{cacheHitInput: number, cacheMissInput: number, output: number} | undefined}
 */
export function modelPriceAt(model, timeMs) {
  const canonical = ALIASES[model] ?? model
  const entry = PRICES[canonical]
  return entry === undefined ? undefined : entry[billingPeriodAt(timeMs)]
}

function isCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function costInput(usage) {
  if (usage === null || typeof usage !== 'object') return undefined
  if (!isCount(usage.inputTokens) || !isCount(usage.outputTokens)) return undefined
  for (const key of ['cacheReadTokens', 'cacheWriteTokens']) {
    if (usage[key] !== undefined && !isCount(usage[key])) return undefined
  }
  return {
    missInput: usage.inputTokens + (usage.cacheWriteTokens ?? 0),
    hitInput: usage.cacheReadTokens ?? 0,
    output: usage.outputTokens,
  }
}

/**
 * Estimate one attempt's cost in nano-CNY.
 * @param {object} usage provider usage buckets.
 * @param {string} model provider model id.
 * @param {number} timeMs request instant.
 * @returns {number | undefined} integer nano-CNY, or undefined when the model is unpriced or counts are invalid.
 */
export function estimateCostNano(usage, model, timeMs) {
  const input = costInput(usage)
  const price = modelPriceAt(model, timeMs)
  if (input === undefined || price === undefined) return undefined
  const cost = input.missInput * price.cacheMissInput
    + input.hitInput * price.cacheHitInput
    + input.output * price.output
  if (!Number.isFinite(cost)) return undefined
  return cost * 1000
}

/** The provider usage one durable settlement reported. */
function usageOf(event) {
  if (event.type === 'assistant/message' && event.data.usage !== undefined) return event.data.usage
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
  const stream = event.data.stream
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record?.type === 'chunk' && record.chunk?.type === 'usage' && record.chunk.usage !== undefined) {
      return record.chunk.usage
    }
  }
  return undefined
}

/** Route named by one finalized assistant message, when both halves are non-empty. */
function routeOfAssistant(message) {
  const source = message?.source
  if (source === null || typeof source !== 'object') return undefined
  const { provider, model } = source
  return typeof provider === 'string' && provider.length > 0 && typeof model === 'string' && model.length > 0
    ? { provider, model }
    : undefined
}

/** Structural guard for a persisted state row; invalid rows refold the log instead. */
const stateSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object'
      || !Number.isFinite(value.totalNano) || !Number.isSafeInteger(value.unpriced)
      || value.turns === null || typeof value.turns !== 'object'
      || value.published === null || typeof value.published !== 'object') {
      throw new Error('usageCost: invalid persisted state')
    }
    return value
  },
}

/** Structural guard for the wire payload. */
const viewSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object' || !Number.isFinite(value.total)
      || !Number.isSafeInteger(value.unpriced) || value.turns === null || typeof value.turns !== 'object') {
      throw new Error('usageCost: invalid published view')
    }
    return value
  },
}

/**
 * Build the `usageCost` projection definition.
 * @returns the projection unit `ctx.sessionProjections.register` accepts.
 */
export function createUsageCostProjection() {
  const init = () => ({
    totalNano: 0,
    unpriced: 0,
    last: null,
    route: null,
    attemptTime: null,
    turns: {},
    published: { total: 0, unpriced: 0, turns: {} },
  })

  const apply = (state, event) => {
    if (event.type === 'step/start') return { ...state, attemptTime: event.time }
    if (event.type === 'request/header') {
      const config = event.data?.header?.config
      const route = config !== null && typeof config === 'object'
        && typeof config.provider === 'string' && config.provider.length > 0
        && typeof config.model === 'string' && config.model.length > 0
        ? { provider: config.provider, model: config.model }
        : state.route
      return { ...state, route, attemptTime: event.time }
    }
    if (event.type === 'llm/retry-started') {
      const sameAttempt = state.last !== null
        && state.last.turn === event.data.turn
        && state.last.step === event.data.step
      return { ...state, attemptTime: event.time, last: sameAttempt ? null : state.last }
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return state
    const usage = usageOf(event)
    if (usage === undefined) return state
    const { turn, step } = event.data
    const route = event.type === 'assistant/message'
      ? routeOfAssistant(event.data.message) ?? state.route ?? undefined
      : state.route ?? undefined
    const attemptTime = state.attemptTime === null ? event.time : state.attemptTime
    const costNano = route === undefined ? undefined : estimateCostNano(usage, route.model, attemptTime)
    const unpriced = costNano === undefined
    const previous = state.last !== null && state.last.turn === turn && state.last.step === step
      ? state.last
      : null
    if (previous !== null && previous.costNano === (costNano ?? 0) && previous.unpriced === unpriced) return state
    const previousCost = previous === null ? 0 : previous.costNano
    const turns = { ...(state.turns ?? {}) }
    const turnNext = (turns[turn] ?? 0) - previousCost + (costNano ?? 0)
    if (turnNext > 0) turns[turn] = turnNext
    else delete turns[turn]
    const publishedTurns = {}
    for (const key of Object.keys(turns)) publishedTurns[key] = turns[key] / NANO_PER_YUAN
    const totalNano = state.totalNano - previousCost + (costNano ?? 0)
    const unpricedTotal = state.unpriced - (previous?.unpriced === true ? 1 : 0) + (unpriced ? 1 : 0)
    return {
      ...state,
      totalNano,
      unpriced: unpricedTotal,
      last: { turn, step, costNano: costNano ?? 0, unpriced },
      turns,
      published: { total: totalNano / NANO_PER_YUAN, unpriced: unpricedTotal, turns: publishedTurns },
    }
  }

  return {
    key: 'usageCost',
    stateVersion: PRICE_VERSION,
    stateSchema,
    init,
    apply,
    wire: {
      viewSchema,
      view: state => state.published,
    },
  }
}
