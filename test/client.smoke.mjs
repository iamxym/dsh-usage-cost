/**
 * Browser-half smoke test with a minimal module-loader and Cordis stub.
 * Run: node test/client.smoke.mjs
 *
 * It proves the bundle registers itself, returns the plugin face, and
 * registers exactly the three extension points without touching a real page.
 */
import assert from 'node:assert/strict'

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(definition) { loaded = definition },
  },
  setInterval: () => 1,
  clearInterval: () => {},
}
globalThis.document = {
  visibilityState: 'visible',
  addEventListener: () => {},
  removeEventListener: () => {},
}

await import('../client.js')
assert.ok(loaded, 'client bundle must register through window.__ModuleLoader__')
assert.equal(loaded.id, '@local/dsh-usage-cost')

const React = { createElement: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment' }
const plugin = loaded.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected external module: ${name}`)
})
assert.deepEqual(plugin.inject, ['slots', 'locale', 'remote', 'remote.account'])
assert.equal(typeof plugin.apply, 'function')

const registrations = []
const ctx = {
  effect: (fn) => fn(),
  locale: {
    register: () => () => {},
    getSnapshot: () => ({ active: 'zh-CN' }),
  },
  remote: {
    account: {
      getBalance: async () => ({
        ok: true,
        value: { status: 'ready', value: [{ currency: 'CNY', balance: '209.00' }], bonusWallets: [{ currency: 'CNY', balance: '10.00' }] },
      }),
    },
  },
  slots: {
    inject: (key, register) => register(),
    register: (options, component) => {
      registrations.push({ key: options.name, id: options.id, component })
      return () => {}
    },
  },
}
plugin.apply(ctx)
assert.deepEqual(registrations.map(row => row.key).sort(), [
  'conversation.chat.assistant-actions',
  'conversation.session.header.utilities',
  'sidebar.footer.action',
])

// Components read host data; render each once with plain props.
const byId = new Map(registrations.map(row => [row.id, row.component]))
const cost = { total: 2.65, unpriced: 0, turns: { 1: 0.03 } }
const useProjection = (key) => (key === 'usageCost' ? cost : undefined)
const session = byId.get('usage-cost-session')({
  useProjection,
  t: (key, params) => `${key}:${JSON.stringify(params ?? {})}`,
})
assert.ok(JSON.stringify(session).includes('2.65'))

const turn = byId.get('usage-cost-turn')({
  useProjection,
  // The real slot owner passes the finalized message id; the Chat snapshot
  // resolves it to its Turn.
  messageId: 'm1',
  useChat: (selector) => selector({
    nodes: {
      values: () => [{ kind: 'assistant-step', data: { turn: 1, finalNode: { messageId: 'm1' } } }],
    },
  }),
  t: (key, params) => `${key}:${JSON.stringify(params ?? {})}`,
})
assert.ok(JSON.stringify(turn).includes('0.03'))

const useBalance = (selector) => selector({ status: 'ready', wallets: [{ currency: 'CNY', balance: '209.00' }], bonusWallets: [] })
const balance = byId.get('usage-cost-balance')({
  useBalance,
  wide: true,
  t: (key) => key,
})
assert.ok(JSON.stringify(balance).includes('209.00'))
assert.ok(JSON.stringify(balance).includes('accountBalance'))

console.log('usage-cost: browser bundle smoke checks passed')
