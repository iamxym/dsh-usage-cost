/**
 * DSH usage-cost — host half.
 *
 * Registers the `usageCost` session projection: a whole-session spend estimate
 * plus a per-Turn breakdown, priced from the published DeepSeek list rates. The
 * browser half (`./client`) renders the projection and the account balance.
 */

import { createUsageCostProjection } from './cost.js'

/** Cordis plugin name. */
export const name = 'usage-cost'

/** The projection registry is the host half's whole purpose. */
export const inject = ['sessionProjections']

/**
 * Register the `usageCost` unit on this plugin's fiber.
 * @param ctx - registrant context carrying the projection registry.
 */
export function apply(ctx) {
  ctx.sessionProjections.register(createUsageCostProjection())
}
