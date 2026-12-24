import { expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'

import { billingMonth, classifyAccount, detectAccount, readLedger } from '../hooks/billing'

test('區分用量計費、訂閱、API 與第三方登入，缺證保留未知', async () => {
  const enterprise = { organizationType: 'claude_enterprise', seatTier: 'enterprise_usage_based' }
  expect(classifyAccount(undefined, enterprise)).toBe('unknown')
  expect(classifyAccount('claude.ai', enterprise)).toBe('usage-based')
  expect(classifyAccount('claude.ai', { organizationType: 'claude_team', seatTier: 'team_usage_based' })).toBe('usage-based')
  expect(classifyAccount('claude.ai', { organizationType: 'claude_enterprise', seatTier: 'enterprise_standard' })).toBe('enterprise')
  expect(classifyAccount('api-key', enterprise)).toBe('api')
  expect(classifyAccount('console')).toBe('api')
  expect(classifyAccount('bedrock', enterprise)).toBe('provider')
  expect(classifyAccount()).toBe('unknown')
})

test('帳本與儀表板都在台北時間切月', async () => {
  expect(billingMonth(Date.parse('2026-10-31T15:59:59Z'))).toBe('2026-10')
  expect(billingMonth(Date.parse('2026-10-31T16:00:00Z'))).toBe('2026-11')
})

test('宿主拒絕提供身分時不讀本機設定', async () => {
  let configReads = 0
  const engine = {
    session: { identity: async () => ({ deny: true }), authorize: async () => null },
    fs: { read: async () => { configReads++; throw Error('unexpected') } },
  } as unknown as EngineInterface
  expect(await detectAccount(engine)).toBe('unknown')
  expect(configReads).toBe(0)
})

test('使用共用 CLI 的白名單讀數，無法解析時顯示未知', async () => {
  let command: string[] = []
  let stdout = JSON.stringify({
    month: '2026-12', timeZone: 'Asia/Taipei',
    sync: { lastSyncAt: '2026-12-01T00:00:00Z' },
    host: { knownEquivalentUsd: 12, equivalentUsd: null, unknownRequests: 2, incompleteCoverage: true, extra: 'ignored' },
    selectedAccount: { knownEquivalentUsd: 3, budgetUsd: 10, unknownAccountRequests: 2 },
  })
  const engine = {
    session: { id: async () => 'session-example' },
    env: { get: async (name: string) => name === 'USERPROFILE' ? '/example' : undefined },
    process: { run: async (args: string[]) => { command = args; return { exitCode: 0, stdout } } },
  } as unknown as EngineInterface
  const result = await readLedger(engine, 'account-one')
  expect(command).toContain('summary')
  expect(command).toContain('--dashboard')
  expect(command).toContain('account-one')
  expect(command).toContain('session-example')
  expect(result?.host.equivalentUsd).toBe(null)
  expect(result?.host.knownEquivalentUsd).toBe(12)
  expect(result?.selectedAccount?.budgetUsd).toBe(10)
  expect(JSON.stringify(result)).not.toContain('ignored')
  stdout = 'invalid'
  expect(await readLedger(engine)).toBe(null)
})
