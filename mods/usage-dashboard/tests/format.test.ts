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

const bodyOf = (lines: { key: string; body: string }[], id: string) => lines.find(({ key }) => key === id)?.body

test('超過預算時先給百分比、下限金額與超出額，隱藏無資料的列', async () => {
  const at = Date.parse('2026-12-24T06:00:00Z')
  const company = amount({ knownEquivalentUsd: 355.59, budgetUsd: 100, unknownRequests: 1,
    incompleteCoverage: true, accountClass: 'enterprise' })
  const ledger = { month: '2026-12', lastSyncAt: new Date(at).toISOString(), host: company, selectedAccount: company }
  const snapshot = { context: { tokens: 10, window: 100 }, rateLimits: [], cost: { usd: 2 } }
  const lines = dashboardLines(snapshot, at, 480, 120, 'unknown', ledger)
  expect(lines.map(({ key }) => key)).toEqual(['context', 'budget', 'pace', 'notes', 'cost'])
  expect(bodyOf(lines, 'budget')).toContain('356% · 約 $355.59 / $100 · 超出 $255.59')
  expect(bodyOf(lines, 'pace')).toBe('日均 $14.82 · 剩 8 天（1/1 重置）')
  expect(bodyOf(lines, 'notes')).toBe('本機估算（官方金額見 /usage） · 未計價 1 筆')
  expect(bodyOf(lines, 'cost')).toBe('$2.00（API 牌價估算）')
  expect(bodyOf(dashboardLines(snapshot, at, 480, 40, 'unknown', ledger), 'budget')).toBe('356% $356/$100 超$256')
})

test('預算內顯示剩餘與每日可用額，其他帳號用量另列', async () => {
  const selected = amount({ equivalentUsd: 40, knownEquivalentUsd: 40, budgetUsd: 100 })
  const ledger = { month: '2026-10', lastSyncAt: new Date(NOW).toISOString(),
    host: amount({ equivalentUsd: 52, knownEquivalentUsd: 52 }), selectedAccount: selected }
  const lines = dashboardLines(null, NOW, 480, 120, 'enterprise', ledger)
  expect(bodyOf(lines, 'budget')).toContain('40% · 約 $40.00 / $100 · 剩 $60.00')
  expect(bodyOf(lines, 'pace')).toBe('日均 $6.67 · 之後每天可用 $2.31 · 剩 26 天（11/1 重置）')
  expect(bodyOf(lines, 'monthly')).toBe('$12.00（非目前帳號或歸屬不明）')
  expect(bodyOf(lines, 'actual')).toBeUndefined()
})

test('沒有預算的帳號只顯示本機金額，非用量計費保留原生額度', async () => {
  const snapshot = { context: { window: 100 }, rateLimits: [{ kind: 'spend_limit', percentUsed: 25 }] }
  const ledger = { month: '2026-10', lastSyncAt: null,
    host: amount({ knownEquivalentUsd: 7, unknownRequests: 2, unknownAccountRequests: 1, incompleteCoverage: true }),
    selectedAccount: null }
  const lines = dashboardLines(snapshot, NOW, 480, 120, 'provider', ledger)
  expect(lines[1]?.body).toContain('已用 25%')
  expect(bodyOf(lines, 'budget')).toBe('帳號未辨識 · 首次回覆後更新')
  expect(bodyOf(lines, 'monthly')).toBe('約 $7.00（API 等值）')
  expect(bodyOf(lines, 'notes')).toBe('本機估算（官方金額見 /usage） · 未計價 2 筆 · 帳號不明 1 筆 · 等待同步')
  expect(bodyOf(dashboardLines(snapshot, NOW, 480, 120, 'unknown', null), 'monthly')).toBe('共用帳本未提供讀數')
})

test('寬版進度條等長且百分比欄對齊', async () => {
  const company = amount({ equivalentUsd: 356, knownEquivalentUsd: 356, budgetUsd: 100 })
  const ledger = { month: '2026-10', lastSyncAt: new Date(NOW).toISOString(), host: company, selectedAccount: company }
  const lines = dashboardLines({ context: { tokens: 18, window: 100 }, rateLimits: [] }, NOW, 480, 120, 'enterprise', ledger)
  const bars = lines.slice(0, 2).map(({ body }) => body.slice(0, body.indexOf(' · ')))
  expect(bars).toEqual(['██░░░░░░░░  18%', '██████████ 356%'])
})
