import { expect, test } from 'claude-code/testing'

import { dashboardLines, parseOffset, resetText } from '../hooks/format'
import type { LedgerAmount } from '../types'

const NOW = Date.parse('2026-10-06T06:00:00Z')

test('尚無讀數時顯示等待首筆用量', async () => {
  const lines = dashboardLines(null, NOW, 480, 120)
  expect(lines.map(line => line.body)).toEqual(['等待首筆用量', '等待首筆用量'])
})

test('context 顯示剩餘 token，方案額度只給百分比', async () => {
  const lines = dashboardLines(
    {
      context: { tokens: 50_000, window: 200_000, percent: 25 },
      rateLimits: [
        { kind: 'seven_day', percentUsed: 40, resetsAt: '2026-10-09T06:00:00Z' },
        { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-10-06T08:13:00Z' },
      ],
      cost: { usd: 1.234 },
    },
    NOW,
    480,
    120,
  )
  expect(lines[0]?.body).toContain('剩餘 150,000 tokens')
  expect(lines[1]?.label).toBe('5 小時額度')
  expect(lines[1]?.body).toContain('剩餘 76.5%')
  expect(lines[1]?.body).toContain('16:13 重置（2h13m 後）')
  expect(lines[2]?.label).toBe('7 天額度')
  expect(lines[2]?.body).not.toMatch(/token/)
  expect(lines[3]?.body).toContain('非訂閱方案 token 餘額')
})

test('有讀數但無 rateLimits 時說明未提供', async () => {
  const lines = dashboardLines({ context: { tokens: 10, window: 100 }, rateLimits: [] }, NOW, 0, 120)
  expect(lines[1]?.body).toBe('此登入方式未提供方案額度')
})

test('超過 100%、過期與無效重置時間、窄版', async () => {
  const lines = dashboardLines(
    { context: { tokens: 10, window: 100 }, rateLimits: [{ kind: 'spend_limit', percentUsed: 120.5, resetsAt: '2026-10-06T05:00:00Z' }] },
    NOW,
    0,
    40,
  )
  expect(lines[1]?.body).toBe('剩0% 超額 已重置')
  expect(resetText('bad', NOW, 0, false)).toBe('重置時間無法解析')
  expect(parseOffset('+0800\n')).toBe(480)
  expect(parseOffset('-0330')).toBe(-210)
})

const amount = (changes: Partial<LedgerAmount> = {}): LedgerAmount => ({
  equivalentUsd: null, knownEquivalentUsd: null, budgetUsd: null, actualUsd: null,
  unknownRequests: 0, unknownMonthRequests: 0, unknownAccountRequests: 0, unknownAccountMonthRequests: 0,
  incompleteCoverage: false, ...changes,
})

test('共用帳本依選定帳號顯示預算、月等值與未知實際帳單', async () => {
  const ledger = {
    month: '2026-10', lastSyncAt: new Date(NOW).toISOString(),
    host: amount({ equivalentUsd: 22, knownEquivalentUsd: 22 }),
    selectedAccount: amount({ equivalentUsd: 12, knownEquivalentUsd: 12, budgetUsd: 10 }),
  }
  const lines = dashboardLines(null, NOW, 480, 120, 'enterprise', ledger)
  expect(lines.find(line => line.key === 'budget')?.body).toContain('$12.00 / $10.00 · 剩 $0.00 · 已達上限')
  expect(lines.find(line => line.key === 'monthly')?.body).toContain('$22.00')
  expect(lines.find(line => line.key === 'actual')?.body).toContain('實際帳單未知')
  const noAccount = dashboardLines(null, NOW, 480, 120, 'enterprise', { ...ledger, selectedAccount: null })
  expect(noAccount.find(line => line.key === 'budget')?.body).toContain('未啟用 · 帳號未辨識')
  const disabled = dashboardLines(null, NOW, 480, 120, 'enterprise', { ...ledger, selectedAccount: amount() })
  expect(disabled.find(line => line.key === 'budget')?.body).toContain('未啟用')
})

test('不完整等值保留未知與延遲同步，原生額度只顯示宿主讀數', async () => {
  const snapshot = { context: { window: 100 }, rateLimits: [{ kind: 'spend_limit', percentUsed: 25 }] }
  const ledger = {
    month: '2026-10', lastSyncAt: null,
    host: amount({ knownEquivalentUsd: 7, unknownRequests: 2, unknownAccountRequests: 1, incompleteCoverage: true }),
    selectedAccount: amount({ knownEquivalentUsd: 3, budgetUsd: 10, incompleteCoverage: true }),
  }
  const lines = dashboardLines(snapshot, NOW, 480, 120, 'provider', ledger)
  expect(lines[1]?.body).toContain('已用 25%')
  expect(lines.find(line => line.key === 'budget')?.body).toContain('剩餘未知')
  expect(lines.find(line => line.key === 'monthly')?.body).toContain('未知請求 2')
  expect(lines.find(line => line.key === 'monthly')?.body).toContain('歸屬未知 1')
  expect(lines.find(line => line.key === 'monthly')?.body).toContain('等待同步')
  expect(lines.find(line => line.key === 'budget')?.body).not.toContain('$2.50')
  expect(dashboardLines(snapshot, NOW, 480, 120, 'unknown', null).find(line => line.key === 'monthly')?.body)
    .toContain('共用帳本未提供讀數')
})
