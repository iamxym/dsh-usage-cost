/**
 * DSH usage-cost — browser half.
 *
 * Three readings, all driven by host data:
 *  - session spend in the Session header utilities (right of the title),
 *  - per-Turn spend in the assistant icon action row, beside the usage pill,
 *  - the account's recharge balance at the sidebar foot.
 *
 * Cost comes from the host `usageCost` projection (whole durable log, so paging
 * and compaction cannot change it). Balance comes from the account Remote API
 * and is re-read on a slow cadence while the page is visible.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-usage-cost',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const NS = 'usageCost'

    const zh = {
      'sessionCost': '本会话花费约{cost}',
      'sessionCostAtLeast': '本会话花费至少{cost}',
      'sessionCostTitle': '按 DeepSeek 官方价目估算，仅供参考',
      'turnCost': '约为{cost}',
      'accountBalance': '账户余额：',
      'rechargeBalance': '充值余额',
      'bonusBalance': '赠金余额',
    }
    const en = {
      'sessionCost': 'Session cost about {cost}',
      'sessionCostAtLeast': 'Session cost at least {cost}',
      'sessionCostTitle': 'Estimated from the DeepSeek list prices; for reference only',
      'turnCost': 'About {cost}',
      'accountBalance': 'Account balance: ',
      'rechargeBalance': 'Topped-up balance',
      'bonusBalance': 'Granted balance',
    }

    const CSS = [
      '.dsh-usage-session{color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums;line-height:16px;white-space:nowrap;}',
      '.dsh-usage-turn-inline{display:inline-flex;align-items:center;height:calc(28px + var(--dsh-content-font-delta,0px));padding:6px 8px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums;line-height:calc(24px + var(--dsh-content-font-delta,0px));white-space:nowrap;}',
      '.dsh-usage-balance{display:inline-flex;align-items:center;padding:0 6px;color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums;white-space:nowrap;cursor:default;}',
    ].join('')

    function Style() {
      return h('style', null, CSS)
    }

    /** Format a CNY cost estimate: enough digits for a short turn, two from one yuan. */
    function formatCost(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
      const amount = value >= 1 ? value.toFixed(2) : value >= 0.01 ? value.toFixed(3) : value.toFixed(4)
      return `￥${amount}`
    }

    /** Format a wallet balance with the Platform's two-decimal, round-down rule. */
    function formatBalance(amount, currency) {
      const value = Number(amount)
      if (!Number.isFinite(value)) return null
      const symbol = currency === 'USD' ? '$' : '¥'
      if (value < 0) return `-${symbol}${(Math.floor(Math.abs(value) * 100) / 100).toFixed(2)}`
      if (value === 0) return `${symbol}0.00`
      if (value < 0.01) return `<${symbol}0.01`
      return `${symbol}${(Math.floor(value * 100) / 100).toFixed(2)}`
    }

    function pickWallet(wallets) {
      return wallets.find(wallet => wallet.currency === 'CNY') ?? wallets[0]
    }

    /* --------------------------------------------------------------- readings */

    function SessionCostReading(props) {
      const projection = props.useProjection('usageCost')
      if (projection === null || typeof projection !== 'object') return null
      const cost = formatCost(projection.total)
      if (cost === null) return null
      const text = projection.unpriced > 0
        ? props.t('sessionCostAtLeast', { cost })
        : props.t('sessionCost', { cost })
      return h(React.Fragment, null,
        h(Style, { key: 'style' }),
        h('span', { className: 'dsh-usage-session', title: props.t('sessionCostTitle') }, text))
    }

    /**
     * Assistant-action entry: the owner hands over the finalized message id, so
     * resolve its Turn from the Chat snapshot and price that Turn. Rendered in
     * the icon action row beside the built-in 用量 pill.
     */
    function TurnCostAction(props) {
      const projection = props.useProjection('usageCost')
      const messageId = props.messageId
      const turn = props.useChat((snapshot) => {
        if (snapshot === null || typeof snapshot !== 'object' || messageId === undefined) return undefined
        const nodes = snapshot.nodes
        if (nodes === null || typeof nodes !== 'object' || typeof nodes.values !== 'function') return undefined
        for (const node of nodes.values()) {
          if (node.kind === 'assistant-step' && node.data?.finalNode?.messageId === messageId) return node.data.turn
        }
        return undefined
      })
      if (projection === null || typeof projection !== 'object' || turn === undefined) return null
      const turns = projection.turns
      if (turns === null || typeof turns !== 'object') return null
      const cost = formatCost(turns[String(turn)])
      if (cost === null) return null
      return h(React.Fragment, null,
        h(Style, { key: 'style' }),
        h('span', { className: 'dsh-usage-turn-inline', title: props.t('sessionCostTitle') }, props.t('turnCost', { cost })))
    }

    /* ---------------------------------------------------------------- balance */

    let balanceState = { status: 'idle' }
    const balanceListeners = new Set()

    function publishBalance(next) {
      balanceState = next
      for (const listener of [...balanceListeners]) {
        try { listener() } catch { /* one broken subscriber must not block the rest */ }
      }
    }

    const balanceSource = {
      getSnapshot: () => balanceState,
      subscribe: (listener) => {
        balanceListeners.add(listener)
        return () => { balanceListeners.delete(listener) }
      },
    }

    function BalanceReading(props) {
      const state = props.useBalance(value => value)
      if (!props.wide || state === null || typeof state !== 'object' || state.status !== 'ready') return null
      const wallets = Array.isArray(state.wallets) ? state.wallets : []
      const bonusWallets = Array.isArray(state.bonusWallets) ? state.bonusWallets : []
      const primary = pickWallet(wallets) ?? pickWallet(bonusWallets)
      if (primary === undefined) return null
      const text = formatBalance(primary.balance, primary.currency)
      if (text === null) return null
      const parts = [
        ...wallets.map(wallet => `${props.t('rechargeBalance')} ${formatBalance(wallet.balance, wallet.currency)}`),
        ...bonusWallets.map(wallet => `${props.t('bonusBalance')} ${formatBalance(wallet.balance, wallet.currency)}`),
      ]
      return h(React.Fragment, null,
        h(Style, { key: 'style' }),
        h('span', { className: 'dsh-usage-balance', title: parts.join(' · ') }, `${props.t('accountBalance')}${text}`))
    }

    /* ----------------------------------------------------------------- plugin */

    return {
      inject: ['slots', 'locale', 'remote', 'remote.account'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'usage-cost: dictionaries')

        // Balance: read through the account Remote API; keep the last reading
        // while the page stays open, refreshing slowly and when it becomes visible.
        let disposed = false
        const clientMetadata = () => ({
          version: '0.2.1-rc.2',
          locale: ctx.locale.getSnapshot().active,
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
        })
        const refreshBalance = async () => {
          try {
            const result = await ctx.remote.account.getBalance(clientMetadata())
            if (disposed) return
            const value = result?.ok === true ? result.value : undefined
            if (value === null || value === undefined || value.status !== 'ready') {
              publishBalance({ status: 'idle' })
              return
            }
            publishBalance({
              status: 'ready',
              wallets: value.value ?? [],
              bonusWallets: value.bonusWallets ?? [],
            })
          } catch {
            if (!disposed) publishBalance({ status: 'idle' })
          }
        }
        ctx.effect(() => {
          const tick = () => {
            if (document.visibilityState === 'visible') void refreshBalance()
          }
          const timer = window.setInterval(tick, 60_000)
          document.addEventListener('visibilitychange', tick)
          void refreshBalance()
          return () => {
            disposed = true
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', tick)
          }
        }, 'usage-cost: balance polling')

        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'usage-cost-balance',
          order: 10,
          locale: NS,
          inject: () => ({ hooks: { balance: balanceSource } }),
        }, BalanceReading))

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'usage-cost-session',
          order: 10,
          locale: NS,
        }, SessionCostReading))

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'usage-cost-turn',
          order: 20,
          locale: NS,
        }, TurnCostAction))
      },
    }
  },
})
