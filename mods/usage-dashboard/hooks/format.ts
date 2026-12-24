import type { AccountType, LedgerAmount, LedgerSnapshot, UsageRateLimit, UsageSnapshot } from '../types'

export type Line = { key: string; label: string; body: string; color?: string; isDim?: boolean }

const WAITING = '等待首筆用量'
const NO_PLAN_LIMITS = '此登入方式未提供方案額度'
const KIND_ORDER = ['five_hour', 'seven_day']
const KIND_LABELS: Record<string, [wide: string, narrow: string]> = {
  five_hour: ['5 小時額度', '5h'],
  seven_day: ['7 天額度', '7d'],
}

/** 以寬度決定版面：窄於此值改用精簡格式。 */
export const NARROW_COLUMNS = 72

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
const oneDecimal = (n: number) => String(Math.round(n * 10) / 10)
const withCommas = (n: number) => Math.round(n).toLocaleString('en-US')

export const compactTokens = (n: number) =>
  n >= 1_000_000 ? `${oneDecimal(n / 1_000_000)}M` : n >= 1000 ? `${oneDecimal(n / 1000)}k` : String(Math.round(n))

export const bar = (percent: number, width: number) => {
  const filled = Math.round((clamp(percent, 0, 100) / 100) * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

const levelColor = (usedPercent: number) =>
  usedPercent >= 90 ? 'red' : usedPercent >= 70 ? 'yellow' : 'green'

export const kindLabel = (kind: string, isNarrow: boolean) => {
  const labels = KIND_LABELS[kind]
  return labels ? labels[isNarrow ? 1 : 0] : kind
}

export const sortRateLimits = (limits: UsageRateLimit[]) =>
  [...limits].sort((a, b) => {
    const rank = (kind: string) => {
      const at = KIND_ORDER.indexOf(kind)
      return at === -1 ? KIND_ORDER.length : at
    }
    return rank(a.kind) - rank(b.kind)
  })

export const countdown = (ms: number) => {
  const minutes = Math.ceil(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  if (days > 0) return `${days}d${hours}h`
  if (hours > 0) return `${hours}h${String(rest).padStart(2, '0')}m`
  return `${rest}m`
}

/** 以 offset（分鐘，東正西負）把時間點換成本地時鐘；超過 24 小時才帶日期。 */
export const localClock = (epochMs: number, nowMs: number, offsetMinutes: number) => {
  const shifted = new Date(epochMs + offsetMinutes * 60_000)
  const hhmm = `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`
  return epochMs - nowMs > 86_400_000 ? `${shifted.getUTCMonth() + 1}/${shifted.getUTCDate()} ${hhmm}` : hhmm
}

export const resetText = (resetsAt: string | undefined, nowMs: number, offsetMinutes: number, isNarrow: boolean) => {
  if (resetsAt === undefined) return isNarrow ? '重置?' : '重置時間未提供'
  const at = Date.parse(resetsAt)
  if (Number.isNaN(at)) return isNarrow ? '重置?' : '重置時間無法解析'
  if (at <= nowMs) return isNarrow ? '已重置' : '已過重置時間，等待下次讀數'
  const left = countdown(at - nowMs)
  return isNarrow ? `↺${left}` : `${localClock(at, nowMs, offsetMinutes)} 重置（${left} 後）`
}

export const contextLine = (snapshot: UsageSnapshot | null, isNarrow: boolean): Line => {
  const label = isNarrow ? 'ctx' : 'Context'
  const context = snapshot?.context
  if (!context || context.tokens === undefined || !(context.window > 0)) {
    return { key: 'context', label, body: WAITING, isDim: true }
  }
  const { tokens, window } = context
  const percent = context.percent ?? (tokens / window) * 100
  const left = Math.max(0, window - tokens)
  const shown = `${Math.round(clamp(percent, 0, 999))}%`
  const body = isNarrow
    ? `${bar(percent, 8)} ${shown} 剩 ${compactTokens(left)}`
    : `${bar(percent, 16)} ${shown}  已用 ${withCommas(tokens)} / ${withCommas(window)} · 剩餘 ${withCommas(left)} tokens`
  return { key: 'context', label, body, color: levelColor(percent) }
}

export const rateLimitLines = (
  snapshot: UsageSnapshot | null,
  nowMs: number,
  offsetMinutes: number,
  isNarrow: boolean,
): Line[] => {
  const limits = snapshot?.rateLimits ?? []
  if (limits.length === 0) {
    const hasReading = snapshot?.context.tokens !== undefined
    return [{ key: 'plan', label: isNarrow ? '方案' : '方案額度', body: hasReading ? NO_PLAN_LIMITS : WAITING, isDim: true }]
  }
  return sortRateLimits(limits).map(limit => {
    if (!Number.isFinite(limit.percentUsed) || limit.percentUsed < 0)
      return { key: `limit-${limit.kind}`, label: kindLabel(limit.kind, isNarrow), body: '額度讀數未知', isDim: true }
    const used = limit.percentUsed
    const left = Math.max(0, 100 - used)
    const over = used > 100 ? (isNarrow ? ' 超額' : '（已超過上限）') : ''
    const reset = resetText(limit.resetsAt, nowMs, offsetMinutes, isNarrow)
    const body = isNarrow
      ? `剩${oneDecimal(left)}%${over} ${reset}`
      : `${bar(used, 10)} 已用 ${oneDecimal(used)}% · 剩餘 ${oneDecimal(left)}%${over} · ${reset}`
    return { key: `limit-${limit.kind}`, label: kindLabel(limit.kind, isNarrow), body, color: levelColor(used) }
  })
}

export const costLine = (snapshot: UsageSnapshot | null, isNarrow: boolean, isMetered = false): Line | null => {
  const usd = snapshot?.cost?.usd
  if (usd === undefined || !Number.isFinite(usd)) return null
  const note = isMetered ? '（API 牌價估算）' : '（API 牌價估算，非訂閱方案 token 餘額）'
  return {
    key: 'cost',
    label: isNarrow ? '$' : isMetered ? '本次對話' : 'Session 費用',
    body: isNarrow ? `${usd.toFixed(2)}` : `$${usd.toFixed(2)}${note}`,
    isDim: true,
  }
}

const usd = (value: number) => `$${value.toFixed(2)}`
/** 預算上限多為整數，整數時省略小數。 */
const limitText = (value: number) => (Number.isInteger(value) ? `$${value}` : usd(value))

const accountLabel: Record<AccountType, string> = {
  subscription: '訂閱', 'usage-based': '用量計費', api: 'API', provider: '第三方',
  unknown: '未知', enterprise: 'Enterprise', team: 'Team',
}

/** 已知金額；有未計價或覆蓋缺口時只能當下限。 */
const spent = (amount: LedgerAmount) => {
  const value = amount.equivalentUsd ?? amount.knownEquivalentUsd
  return { value, isFloor: amount.equivalentUsd === null || amount.incompleteCoverage }
}

/** 台北時間的當月日序、剩餘天數（含今天）與下次重置日。 */
const monthProgress = (nowMs: number) => {
  const shifted = new Date(nowMs + 480 * 60_000)
  const year = shifted.getUTCFullYear()
  const month = shifted.getUTCMonth()
  const day = shifted.getUTCDate()
  const daysLeft = new Date(Date.UTC(year, month + 1, 0)).getUTCDate() - day + 1
  return { day, daysLeft, reset: `${((month + 1) % 12) + 1}/1` }
}

const budgetLines = (selected: LedgerAmount, budget: number, nowMs: number, narrow: boolean): Line[] => {
  const label = narrow ? '預算' : '本月預算'
  const { value, isFloor } = spent(selected)
  if (value === null)
    return [{ key: 'budget', label, body: `用量未知 / ${limitText(budget)}`, isDim: true }]
  const percent = (value / budget) * 100
  const isOver = value >= budget
  const gap = Math.abs(budget - value)
  const floor = isFloor ? '至少 ' : ''
  const left = isOver ? `超出${isFloor ? '至少 ' : ' '}${usd(gap)}` : `剩 ${isFloor ? '最多 ' : ''}${usd(gap)}`
  const body = narrow
    ? `${Math.round(percent)}% $${Math.round(value)}/${limitText(budget)} ${isOver ? '超' : '剩'}$${Math.round(gap)}`
    : `${bar(percent, 10)} ${Math.round(percent)}% · ${floor}${usd(value)} / ${limitText(budget)} · ${left}`
  const { day, daysLeft, reset } = monthProgress(nowMs)
  const average = value / day
  const daily = isOver ? '' : ` · 之後每天可用 ${usd(gap / daysLeft)}`
  return [
    { key: 'budget', label, body, color: levelColor(percent >= 100 ? 90 : percent >= 80 ? 70 : 0) },
    {
      key: 'pace',
      label: narrow ? '步調' : '本月步調',
      body: narrow
        ? `日均$${Math.round(average)} 剩${daysLeft}天`
        : `日均 ${usd(average)}${daily} · 剩 ${daysLeft} 天（${reset} 重置）`,
    },
  ]
}

/** 只列出實際發生的資料缺口。 */
const noteText = (ledger: LedgerSnapshot, amount: LedgerAmount, nowMs: number) => {
  const stale = !ledger.lastSyncAt || nowMs - Date.parse(ledger.lastSyncAt) > 6 * 60_000
  return [
    '僅本機紀錄',
    amount.unknownRequests ? `未計價 ${amount.unknownRequests} 筆` : '',
    amount.unknownMonthRequests ? `月份不明 ${amount.unknownMonthRequests} 筆` : '',
    amount.unknownAccountRequests ? `帳號不明 ${amount.unknownAccountRequests} 筆` : '',
    ledger.bindingIssues ? '歸屬來源不完整' : '',
    stale ? '等待同步' : '',
  ].filter(Boolean).join(' · ')
}

const ledgerLines = (ledger: LedgerSnapshot | null, nowMs: number, narrow: boolean, account: AccountType): Line[] => {
  const label = narrow ? '本月' : '本機本月'
  if (!ledger) return [{ key: 'monthly', label, body: '共用帳本未提供讀數', isDim: true }]
  const host = spent(ledger.host)
  const hostText = host.value === null ? '用量未知' : `${host.isFloor ? '至少 ' : ''}${usd(host.value)}`
  const selected = ledger.selectedAccount
  const lines: Line[] = []
  if (selected?.budgetUsd) {
    lines.push(...budgetLines(selected, selected.budgetUsd, nowMs, narrow))
    const other = (host.value ?? 0) - (spent(selected).value ?? 0)
    if (other >= 0.01)
      lines.push({ key: 'monthly', label: narrow ? '其他' : '其他帳號', body: `${usd(other)}（非目前帳號或歸屬不明）`, isDim: true })
  } else {
    lines.push({ key: 'budget', label: narrow ? '預算' : '本月預算',
      body: `未啟用 · ${selected ? accountLabel[account] : '帳號未辨識'}`, isDim: true })
    lines.push({ key: 'monthly', label, body: `${hostText}（API 等值）` })
  }
  if (ledger.host.actualUsd !== null)
    lines.push({ key: 'actual', label: narrow ? '帳單' : '實際月費用', body: usd(ledger.host.actualUsd) })
  lines.push({ key: 'notes', label: narrow ? '註' : '資料範圍', body: noteText(ledger, ledger.host, nowMs), isDim: true })
  return lines
}

export const dashboardLines = (
  snapshot: UsageSnapshot | null,
  nowMs: number,
  offsetMinutes: number,
  columns: number,
  account: AccountType = 'unknown',
  ledger?: LedgerSnapshot | null,
): Line[] => {
  const isNarrow = columns < NARROW_COLUMNS
  // 用量計費帳號沒有 5 小時／7 天額度，宿主未給讀數時不佔一行
  const isMetered = account === 'enterprise' || account === 'usage-based' ||
    ledger?.selectedAccount?.accountClass === 'enterprise'
  const cost = costLine(snapshot, isNarrow, isMetered)
  return [
    contextLine(snapshot, isNarrow),
    ...(isMetered && !snapshot?.rateLimits.length ? [] : rateLimitLines(snapshot, nowMs, offsetMinutes, isNarrow)),
    ...(ledger === undefined ? [] : ledgerLines(ledger, nowMs, isNarrow, account)),
    ...(cost ? [cost] : []),
  ]
}

/** `date +%z` 的 "+0800" → 480；無法解析時 null。 */
export const parseOffset = (text: string) => {
  const match = /^([+-])(\d{2})(\d{2})$/.exec(text.trim())
  if (!match) return null
  const minutes = Number(match[2]) * 60 + Number(match[3])
  return match[1] === '-' ? -minutes : minutes
}
