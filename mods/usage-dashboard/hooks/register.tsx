import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMeasureInput, SessionUsage } from 'claude-code'

import type { UsageSnapshot } from '../types'
import { billingMonth, detectAccount, readLedger } from './billing'
import { dashboardLines, NARROW_COLUMNS, parseOffset } from './format'

const COMMAND = 'usage-dashboard'
const TICK_MS = 60_000

const snapshot = atom({ plugin: 'usage-dashboard', key: 'snapshot' } as const, null)
const now = atom({ plugin: 'usage-dashboard', key: 'now' } as const, 0)
const tzOffset = atom({ plugin: 'usage-dashboard', key: 'tzOffsetMinutes' } as const, null)
const isHidden = atom({ plugin: 'usage-dashboard', key: 'isHidden' } as const, false)

const account = atom({ plugin: 'usage-dashboard', key: 'account' } as const, 'unknown')
const monthly = atom({ plugin: 'usage-dashboard', key: 'monthly' } as const, null)

/** 只留儀表板需要的欄位，不保存 context breakdown。 */
const toSnapshot = (usage: SessionUsage | SessionMeasureInput): UsageSnapshot => ({
  context: {
    tokens: usage.context.tokens,
    window: usage.context.window,
    percent: usage.context.percent,
  },
  rateLimits: usage.rateLimits.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt })),
  cost: usage.cost ? { usd: usage.cost.usd } : undefined,
})

/** 終端機時區：優先問主機（CLI 環境），失敗則用執行環境的 Date。 */
const detectOffset = async ($: EngineInterface) => {
  try {
    const { exitCode, stdout } = await $.process.run(['date', '+%z'], { timeoutMs: 2000 })
    const parsed = exitCode === 0 ? parseOffset(stdout) : null
    if (parsed !== null) return parsed
  } catch {
    // 非 CLI 宿主或無法執行，改用下方後備值
  }
  return -new Date().getTimezoneOffset()
}

let pending = Promise.resolve()

const refresh = ($: EngineInterface, measured?: SessionUsage | SessionMeasureInput, readMonthly = false, accountId?: string) => {
  const refreshUsage = async () => {
    const usage = toSnapshot(measured ?? await $.session.usage())
    const at = await $.clock.now()
    await update($, snapshot, () => usage)
    await update($, now, () => at)
    if (readMonthly) {
      const accountType = await detectAccount($)
      await update($, account, () => accountType)
      const ledger = await readLedger($, accountId)
      await update($, monthly, () => ledger)
    }
  }
  const result = pending.then(refreshUsage)
  pending = result.catch(() => undefined)
  return result
}

export const register: Register = (on, options) => {
  const accountId = typeof options?.accountId === 'string' ? options.accountId : undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: '顯示或隱藏提示框上方的用量儀表板',
    })
    const offset = await detectOffset($)
    await update($, tzOffset, () => offset)
    await refresh($)
    // 帳本查詢需數秒，不阻擋啟動與回合結束
    void refresh($, undefined, true, accountId).catch(() => undefined)
    // 更新原生額度倒數與共用帳本讀數，不呼叫網路或模型
    $.clock.every(TICK_MS, () => {
      void refresh($, undefined, true, accountId).catch(() => undefined)
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await refresh($, e)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      void refresh($, undefined, true, accountId).catch(() => undefined)
    }

    return result
  })

  on('command.run', { command: COMMAND }, async $ => {
    const hidden = await update($, isHidden, value => !value)

    return { text: hidden ? '用量儀表板已隱藏，再執行一次 /usage-dashboard 可顯示。' : '用量儀表板已顯示。' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const columns = e.props.bodyColumns
    const at = (await read($, now)) || (await $.clock.now())
    const offset = (await read($, tzOffset)) ?? -new Date().getTimezoneOffset()
    const total = await read($, monthly)
    const lines = dashboardLines(
      await read($, snapshot),
      at,
      offset,
      columns,
      await read($, account),
      total?.month === billingMonth(at) ? total : null,
    )
    const labelWidth = columns < NARROW_COLUMNS ? 5 : 13

    return (
      <Box flexDirection="column">
        {lines.slice(0, Math.max(1, e.props.maxRows)).map(line => (
          <Box key={line.key} flexDirection="row">
            <Box width={labelWidth} flexShrink={0}>
              <Text bold wrap="truncate-end">
                {line.label}
              </Text>
            </Box>
            <Text color={line.color} dimColor={line.isDim} wrap="truncate-end">
              {line.body}
            </Text>
          </Box>
        ))}
      </Box>
    )
  })
}
