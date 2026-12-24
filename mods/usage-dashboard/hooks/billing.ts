import type { EngineInterface } from 'claude-code'
import type { AccountType, LedgerAmount, LedgerSnapshot } from '../types'

type AccountFields = { organizationType?: unknown; seatTier?: unknown }

export const classifyAccount = (kind?: string, account?: AccountFields): AccountType => {
  if (kind === 'api-key' || kind === 'console') return 'api'
  if (kind && kind !== 'claude.ai') return kind === 'none' ? 'unknown' : 'provider'
  if (kind !== 'claude.ai') return 'unknown'
  const isBusiness = account?.organizationType === 'claude_enterprise' || account?.organizationType === 'claude_team'
  if (isBusiness && typeof account.seatTier === 'string' && account.seatTier.endsWith('_usage_based')) return 'usage-based'
  if (account?.organizationType === 'claude_enterprise') return 'enterprise'
  if (account?.organizationType === 'claude_team') return 'team'
  return 'subscription'
}

export async function detectAccount($: EngineInterface): Promise<AccountType> {
  try {
    const identity = await ($.session as EngineInterface['session'] & {
      identity: () => Promise<AccountFields & { kind?: string; deny?: unknown }>
    }).identity()
    if (!identity?.deny && identity?.kind) return classifyAccount(identity.kind, identity)
  } catch {
    // Older releases do not expose identity().
  }
  try {
    const authorization = await $.session.authorize()
    if (authorization?.kind === 'api-key') return 'api'
  } catch {
    // Account class can be unavailable.
  }
  return 'unknown'
}

export const billingMonth = (at: number) =>
  new Date(at + 480 * 60_000).toISOString().slice(0, 7)

const money = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

function ledgerAmount(value: unknown): LedgerAmount | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const budgetUsd = money(row.budgetUsd)
  return {
    ...(typeof row.accountClass === 'string' ? { accountClass: row.accountClass } : {}),
    equivalentUsd: money(row.equivalentUsd),
    knownEquivalentUsd: money(row.knownEquivalentUsd),
    budgetUsd: budgetUsd && budgetUsd > 0 ? budgetUsd : null,
    actualUsd: money(row.actualUsd),
    unknownRequests: count(row.unknownRequests),
    unknownMonthRequests: count(row.unknownMonthRequests),
    unknownAccountRequests: count(row.unknownAccountRequests),
    unknownAccountMonthRequests: count(row.unknownAccountMonthRequests),
    incompleteCoverage: row.incompleteCoverage !== false,
  }
}

export async function readLedger($: EngineInterface, accountId?: string): Promise<LedgerSnapshot | null> {
  try {
    const home = await $.env.get('USERPROFILE') ?? await $.env.get('HOME')
    if (!home) return null
    const args = ['node', home + '/.aget/plugin/scripts/usage-ledger.mjs', 'summary', '--dashboard', '--host', 'claude']
    if (accountId && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(accountId) && accountId !== 'unknown')
      args.push('--account-id', accountId)
    const sessionId = await $.session.id()
    if (sessionId) args.push('--session-id', sessionId)
    const vault = await $.env.get('MEMORY_VAULT')
    if (vault) args.push('--board-root', vault + '/plan-boards')
    const { stdout, exitCode } = await $.process.run(args, { timeoutMs: 15_000 })
    if (exitCode !== 0) return null
    const data = JSON.parse(stdout)
    const month = data?.month
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || data.timeZone !== 'Asia/Taipei')
      return null
    const host = ledgerAmount(data.host)
    if (!host) return null
    const lastSyncAt = typeof data.sync?.lastSyncAt === 'string' && Number.isFinite(Date.parse(data.sync.lastSyncAt))
      ? data.sync.lastSyncAt : null
    const issues = data.bindingIssues
    const bindingIssues = !issues || issues.boardRootConfigured !== true || issues.boardRootUnavailable === true ||
      (count(issues.invalidBoards) ?? 1) > 0 || issues.invalidStandalone === true
    return { month, host, selectedAccount: ledgerAmount(data.selectedAccount), lastSyncAt, bindingIssues }
  } catch {
    return null
  }
}
