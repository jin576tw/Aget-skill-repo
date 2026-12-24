export type AccountType = 'subscription' | 'usage-based' | 'api' | 'provider' | 'unknown' | 'enterprise' | 'team'
export type UsageRateLimit = { kind: string; percentUsed: number; resetsAt?: string }
export type UsageSnapshot = {
  context: { tokens?: number; window: number; percent?: number }
  rateLimits: UsageRateLimit[]
  cost?: { usd: number }
}

export type LedgerAmount = {
  accountClass?: string
  equivalentUsd: number | null
  knownEquivalentUsd: number | null
  budgetUsd: number | null
  actualUsd: number | null
  unknownRequests: number | null
  unknownMonthRequests: number | null
  unknownAccountRequests: number | null
  unknownAccountMonthRequests: number | null
  incompleteCoverage: boolean
}

export type LedgerSnapshot = {
  month: string
  host: LedgerAmount
  selectedAccount: LedgerAmount | null
  lastSyncAt: string | null
  bindingIssues?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'usage-dashboard': {
      snapshot: UsageSnapshot | null
      now: number
      tzOffsetMinutes: number | null
      isHidden: boolean
      account: AccountType
      monthly: LedgerSnapshot | null
    }
  }
}
