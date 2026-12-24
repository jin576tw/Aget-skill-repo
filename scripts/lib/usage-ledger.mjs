import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { PRICE_CATALOG, priceCatalogId, priceUsage, priceVersionId } from "./usage-pricing.mjs";

export const HOSTS = ["claude", "codex"];
export const ACCOUNT_CLASSES = ["unknown", "enterprise", "subscription", "api", "usage-based", "provider",
  "team", "free", "plus", "pro", "max", "business", "edu"];
export const LEDGER_TIME_ZONE = "Asia/Taipei";
export const defaultLedgerPath = (home = os.homedir()) => path.join(home, ".aget", "usage-ledger.sqlite");
const require = createRequire(import.meta.url);
const monthFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: LEDGER_TIME_ZONE, year: "numeric", month: "2-digit" });
const json = value => JSON.stringify(value);
const parse = value => JSON.parse(value);
const uniq = values => [...new Set(values)].sort();

export function ledgerMonth(time = new Date()) {
  if (time === null || !Number.isFinite(new Date(time).getTime())) return null;
  const parts = monthFormatter.formatToParts(new Date(time));
  return `${parts.find(part => part.type === "year").value}-${parts.find(part => part.type === "month").value}`;
}

function validateMonth(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("INVALID_MONTH");
}

function validateHost(host) {
  if (!HOSTS.includes(host)) throw new Error("INVALID_HOST");
}

function validateAccountClass(accountClass) {
  if (!ACCOUNT_CLASSES.includes(accountClass)) throw new Error("INVALID_ACCOUNT_CLASS");
}

export const UNKNOWN_ACCOUNT_ID = "unknown";

export function validateAccountId(accountId) {
  if (typeof accountId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(accountId) || accountId === UNKNOWN_ACCOUNT_ID) {
    throw new Error("INVALID_ACCOUNT_ID");
  }
}

function observedAccount(record) {
  const accountId = record.accountId ?? null;
  if (accountId !== null) validateAccountId(accountId);
  const accountClass = record.accountClass ?? "unknown";
  validateAccountClass(accountClass);
  const accountAttributionConflict = Boolean(record.accountAttributionConflict);
  return { accountId: accountAttributionConflict ? null : accountId, accountClass, accountAttributionConflict };
}

function mergeAccounts(left, right) {
  const a = observedAccount(left);
  const b = observedAccount(right);
  const conflict = a.accountAttributionConflict || b.accountAttributionConflict ||
    Boolean(a.accountId && b.accountId && a.accountId !== b.accountId);
  const classes = uniq([a.accountClass, b.accountClass].filter(value => value !== "unknown"));
  return {
    accountId: conflict ? null : a.accountId ?? b.accountId,
    accountClass: classes.length === 1 ? classes[0] : "unknown",
    accountAttributionConflict: conflict,
  };
}

// Retain the complete observed request across repeated scans, even when a partial source disappears.
function preferRecord(left, right) {
  if (left.host !== right.host) throw new Error("CROSS_HOST_ALIAS_CONFLICT");
  const output = record => record.usage?.outputTokens ?? -1;
  const problems = record => record.quality?.reasons?.length ?? Infinity;
  const observed = record => Object.values(record.observed?.cumulative ?? {}).filter(Number.isSafeInteger).length;
  const populated = record => Object.values(record.usage ?? {}).filter(Number.isSafeInteger).length;
  const rank = record => record.host === "claude"
    ? [output(record), populated(record), -problems(record)]
    : [-problems(record), observed(record), populated(record)];
  const a = rank(left);
  const b = rank(right);
  const firstDifference = a.findIndex((value, index) => value !== b[index]);
  const winner = firstDifference >= 0 ? (a[firstDifference] > b[firstDifference] ? left : right)
    : (json(left.usage) >= json(right.usage) ? left : right);
  const result = { ...winner, ...mergeAccounts(left, right) };
  if (result.host === "claude") {
    const organizations = uniq([left.organizationKey, right.organizationKey].filter(Boolean));
    if (organizations.length === 1) result.organizationKey = organizations[0];
    else delete result.organizationKey;
    if (organizations.length > 1) Object.assign(result, { accountId: null, accountAttributionConflict: true });
    const sessions = uniq([left.sessionId, right.sessionId, ...(left.sessionIds ?? []), ...(right.sessionIds ?? [])].filter(Boolean));
    result.sessionId = sessions.length === 1 ? sessions[0] : null;
    if (sessions.length > 1) result.sessionIds = sessions;
  }
  const conflictingModel = left.model && right.model && left.model !== right.model;
  const conflictingCounts = firstDifference < 0 && json(left.usage) !== json(right.usage);
  const priorConflict = [left, right].some(record => record.quality?.reasons?.includes("conflicting_ledger_observation"));
  if (conflictingModel || conflictingCounts || priorConflict) {
    result.quality = { status: "unknown", reasons: uniq([
      ...(result.quality?.reasons ?? []), "conflicting_ledger_observation",
    ]) };
  }
  // The first observed timestamp determines the month and rate version.
  result.timestamp = [left.timestamp, right.timestamp].filter(Boolean).sort()[0] ?? null;
  return result;
}

/** Zero-token rows without a model cost nothing and are not unknown usage. */
const placeholder = record => record.host === "claude" && !record.model &&
  Object.values(record.usage ?? {}).length > 0 && Object.values(record.usage).every(value => value === 0);

function summarizeRecords(records, unknownMonthRequests, incomplete, budgetUsd) {
  const included = records.filter(record => !record.excluded);
  const priced = included.filter(record => record.equivalentUsd !== null);
  const unknownRequests = included.length - priced.length;
  const knownEquivalentUsd = priced.length ? priced.reduce((sum, record) => sum + record.equivalentUsd, 0) : null;
  const equivalentUsd = unknownRequests || unknownMonthRequests || incomplete || !included.length ? null : knownEquivalentUsd;
  const unknownReasons = {};
  for (const record of included.filter(record => record.equivalentUsd === null)) {
    for (const reason of uniq([...(record.quality?.reasons ?? []), ...record.pricingReasons])) {
      unknownReasons[reason] = (unknownReasons[reason] ?? 0) + 1;
    }
  }
  return {
    budgetUsd, budgetStatus: budgetUsd === null ? "inactive" : "active", currency: "USD", requests: included.length,
    pricedRequests: priced.length, unknownRequests, unknownMonthRequests, unknownReasons,
    excludedRequests: records.length - included.length,
    equivalentUsd, knownEquivalentUsd,
    knownBudgetRatio: knownEquivalentUsd === null || budgetUsd === null ? null : knownEquivalentUsd / budgetUsd,
    budgetRatio: equivalentUsd === null || budgetUsd === null ? null : equivalentUsd / budgetUsd,
    actualUsd: null, actualBillingStatus: "unavailable", rateWindow: null,
    incompleteCoverage: Boolean(incomplete),
  };
}

export class UsageLedger {
  constructor(file = defaultLedgerPath(), { catalog = PRICE_CATALOG, resolveAccount = () => null } = {}) {
    let DatabaseSync;
    try {
      ({ DatabaseSync } = require("node:sqlite"));
    } catch {
      throw new Error("LEDGER_SQLITE_UNAVAILABLE: Node.js 22.13 or newer with node:sqlite is required");
    }
    if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.catalog = catalog;
    this.resolveAccount = resolveAccount;
    try {
      this.db.exec("PRAGMA busy_timeout = 30000; PRAGMA foreign_keys = ON");
      this.transaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS ledger_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS price_versions (id TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS usage_records (
            id TEXT PRIMARY KEY, host TEXT NOT NULL, month TEXT, record_json TEXT NOT NULL,
            equivalent_usd REAL, price_version_id TEXT REFERENCES price_versions(id),
            pricing_reasons_json TEXT NOT NULL, excluded INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX IF NOT EXISTS usage_records_month ON usage_records(month, host, excluded);
          CREATE TABLE IF NOT EXISTS usage_aliases (
            alias TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES usage_records(id) ON DELETE CASCADE
          );
          CREATE INDEX IF NOT EXISTS usage_aliases_record ON usage_aliases(record_id);
          CREATE TABLE IF NOT EXISTS excluded_aliases (alias TEXT PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS usage_sources (
            id TEXT PRIMARY KEY, host TEXT NOT NULL, coverage_json TEXT NOT NULL,
            seen_at TEXT NOT NULL, missing INTEGER NOT NULL DEFAULT 0
          );
        `);
        this.refreshPrices();
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  transaction(action, write = true) {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const value = action();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  setting(key) {
    const row = this.db.prepare("SELECT value FROM ledger_settings WHERE key = ?").get(key);
    return row ? parse(row.value) : null;
  }

  saveSetting(key, value) {
    this.db.prepare("INSERT INTO ledger_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(key, json(value));
  }

  refreshPrices() {
    const version = priceCatalogId(this.catalog);
    if (this.setting("price_catalog") === version) return;
    const save = this.db.prepare("INSERT OR IGNORE INTO price_versions VALUES (?, ?)");
    for (const price of this.catalog) save.run(priceVersionId(price), json(price));
    const update = this.db.prepare(`UPDATE usage_records SET equivalent_usd = ?, price_version_id = ?,
      pricing_reasons_json = ? WHERE id = ?`);
    for (const row of this.db.prepare("SELECT id, record_json, excluded FROM usage_records").all()) {
      const pricing = row.excluded ? this.excludedPricing() : priceUsage(parse(row.record_json), this.catalog);
      update.run(pricing.equivalentUsd, pricing.priceVersionId, json(pricing.reasons), row.id);
    }
    this.saveSetting("price_catalog", version);
  }

  excludedPricing() {
    return { equivalentUsd: null, priceVersionId: null, reasons: ["verified_inherited_snapshot"] };
  }

  setBudget(host, usd, accountId, accountClass = "unknown") {
    validateHost(host);
    validateAccountId(accountId);
    validateAccountClass(accountClass);
    if (usd !== null && (!Number.isFinite(usd) || usd <= 0)) throw new Error("INVALID_BUDGET");
    this.transaction(() => {
      const key = `account-budget:${host}:${accountId}`;
      const previous = this.setting(key);
      this.saveSetting(key, { usd, accountClass: accountClass === "unknown" ? previous?.accountClass ?? accountClass : accountClass });
    });
  }

  getBudget(host, accountId) {
    validateHost(host);
    if (!accountId || accountId === UNKNOWN_ACCOUNT_ID) return null;
    validateAccountId(accountId);
    return this.setting(`account-budget:${host}:${accountId}`)?.usd ?? null;
  }

  configuredAccounts(host) {
    const prefix = `account-budget:${host}:`;
    return Object.fromEntries(this.db.prepare("SELECT key, value FROM ledger_settings WHERE substr(key, 1, ?) = ?")
      .all(prefix.length, prefix).map(row => [row.key.slice(prefix.length), parse(row.value)]));
  }

  /** The user confirms once which local alias an organization digest belongs to. */
  bindOrganization(host, organizationKey, accountId) {
    validateHost(host);
    validateAccountId(accountId);
    if (!/^[0-9a-f]{64}$/.test(organizationKey ?? "")) throw new Error("ORGANIZATION_NOT_OBSERVED");
    this.saveSetting(`account-organization:${host}:${organizationKey}`, accountId);
  }

  organizationAccount(host, organizationKey) {
    return organizationKey ? this.setting(`account-organization:${host}:${organizationKey}`) : null;
  }

  accountFor(record) {
    let observed = observedAccount(record);
    if (observed.accountAttributionConflict) return observed;
    const accountId = this.organizationAccount(record.host, record.organizationKey);
    if (accountId) observed = mergeAccounts(observed, { accountId });
    if (observed.accountAttributionConflict) return observed;
    const resolved = this.resolveAccount(record);
    return resolved ? mergeAccounts(observed, resolved) : observed;
  }

  /** Import one collected snapshot atomically; missing source files never delete historical usage. */
  importUsage(collection, { scanStartedAt = new Date().toISOString(), completeHosts = [] } = {}) {
    if (!Number.isFinite(Date.parse(scanStartedAt))) throw new Error("INVALID_SCAN_TIME");
    const scanTime = new Date(scanStartedAt).toISOString();
    for (const host of completeHosts) validateHost(host);
    return this.transaction(() => {
      this.refreshPrices();
      const records = collection.records ?? [];
      const sources = collection.coverage?.sources ?? [];
      const owners = new Map();
      for (const record of records) {
        validateHost(record.host);
        observedAccount(record);
        if (!record.id || typeof record.id !== "string") throw new Error("INVALID_RECORD_ID");
        for (const alias of uniq([record.id, ...(record.aliases ?? [])])) {
          if (!alias || typeof alias !== "string") throw new Error("INVALID_RECORD_ALIAS");
          if (owners.has(alias) && owners.get(alias) !== record.id) throw new Error("AMBIGUOUS_IMPORT_ALIAS");
          owners.set(alias, record.id);
        }
      }
      const find = this.db.prepare(`SELECT usage_records.* FROM usage_aliases
        JOIN usage_records ON usage_records.id = usage_aliases.record_id WHERE alias = ?`);
      const findAliases = this.db.prepare("SELECT alias FROM usage_aliases WHERE record_id = ?");
      const findExcluded = this.db.prepare("SELECT alias FROM excluded_aliases WHERE alias = ?");
      const saveAlias = this.db.prepare("INSERT INTO usage_aliases VALUES (?, ?) ON CONFLICT(alias) DO UPDATE SET record_id=excluded.record_id");
      const remove = this.db.prepare("DELETE FROM usage_records WHERE id = ?");
      const save = this.db.prepare(`INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET host=excluded.host, month=excluded.month,
        record_json=excluded.record_json, equivalent_usd=excluded.equivalent_usd,
        price_version_id=excluded.price_version_id, pricing_reasons_json=excluded.pricing_reasons_json,
        excluded=excluded.excluded`);
      for (const record of records) {
        const aliases = uniq([record.id, ...(record.aliases ?? [])]);
        const previous = new Map();
        for (const alias of aliases) {
          const row = find.get(alias);
          if (row) previous.set(row.id, row);
        }
        const oldIds = [...previous.keys()].sort();
        const id = oldIds[0] ?? record.id;
        const oldAliases = oldIds.flatMap(oldId => findAliases.all(oldId).map(row => row.alias));
        const allAliases = uniq([...aliases, ...oldAliases, id]);
        const best = oldIds.reduce((value, oldId) => preferRecord(value, parse(previous.get(oldId).record_json)), record);
        const value = { ...best, ...observedAccount(best), id, aliases: allAliases };
        const excluded = oldIds.some(oldId => previous.get(oldId).excluded) || allAliases.some(alias => findExcluded.get(alias));
        const pricing = excluded ? this.excludedPricing() : priceUsage(value, this.catalog);
        save.run(id, value.host, ledgerMonth(value.timestamp ?? null), json(value), pricing.equivalentUsd,
          pricing.priceVersionId, json(pricing.reasons), Number(excluded));
        for (const alias of allAliases) saveAlias.run(alias, id);
        for (const oldId of oldIds) if (oldId !== id) remove.run(oldId);
      }
      const saveExcluded = this.db.prepare("INSERT OR IGNORE INTO excluded_aliases VALUES (?)");
      const exclude = this.db.prepare(`UPDATE usage_records SET excluded=1, equivalent_usd=NULL,
        price_version_id=NULL, pricing_reasons_json=? WHERE id=?`);
      const saveSource = this.db.prepare(`INSERT INTO usage_sources VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET coverage_json=excluded.coverage_json, seen_at=excluded.seen_at, missing=excluded.missing
        WHERE excluded.seen_at >= usage_sources.seen_at`);
      for (const source of sources) {
        validateHost(source.host);
        const stale = (this.setting(`scan:${source.host}`) ?? "") > scanTime;
        saveSource.run(source.id, source.host, json(source), scanTime, Number(stale));
        for (const alias of source.excludedRecordIds ?? []) {
          saveExcluded.run(alias);
          const row = find.get(alias);
          if (row) exclude.run(json(this.excludedPricing().reasons), row.id);
        }
      }
      // Complete scans mark disappeared sources without removing their usage or coverage.
      const missing = this.db.prepare("UPDATE usage_sources SET missing=1 WHERE host=? AND seen_at < ?");
      for (const host of completeHosts) {
        if ((this.setting(`scan:${host}`) ?? "") > scanTime) continue;
        missing.run(host, scanTime);
        this.saveSetting(`scan:${host}`, scanTime);
      }
      return { recordsSeen: records.length, sourcesSeen: sources.length };
    });
  }

  listMonths() {
    return this.db.prepare("SELECT DISTINCT month FROM usage_records WHERE month IS NOT NULL ORDER BY month").all().map(row => row.month);
  }

  // Intended for in-process task attribution and calibration; CLI outputs aggregates only.
  listRecords({ month, host, includeExcluded = false } = {}) {
    if (month !== undefined && month !== null) validateMonth(month);
    if (host !== undefined) validateHost(host);
    const conditions = [];
    const values = [];
    if (month === null) conditions.push("month IS NULL");
    else if (month !== undefined) { conditions.push("month=?"); values.push(month); }
    if (host !== undefined) { conditions.push("host=?"); values.push(host); }
    if (!includeExcluded) conditions.push("excluded=0");
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return this.db.prepare(`SELECT * FROM usage_records ${where} ORDER BY id`).all(...values).map(row => {
      const record = parse(row.record_json);
      return {
        ...record, ...this.accountFor(record), ledgerId: row.id, month: row.month, excluded: Boolean(row.excluded),
        equivalentUsd: row.equivalent_usd, priceVersionId: row.price_version_id,
        pricingReasons: parse(row.pricing_reasons_json), actualUsd: null,
      };
    });
  }

  coverage(host, month = null) {
    const rows = this.db.prepare("SELECT coverage_json, missing FROM usage_sources WHERE host=?").all(host);
    const result = { sources: rows.length, missingSources: 0, unreadableSources: 0,
      invalidLines: 0, unknownFormatSources: 0, noUsageSources: 0, lastCompleteScanAt: this.setting(`scan:${host}`) };
    for (const row of rows) {
      const source = parse(row.coverage_json);
      result.missingSources += row.missing;
      result.unreadableSources += Number(Boolean(source.error));
      result.invalidLines += source.invalidLines ?? 0;
      const [first, last] = source.usageRange ?? [];
      const legacyInMonth = source.format === "legacy_model_missing" &&
        (!month || !first || !last || (ledgerMonth(first) <= month && month <= ledgerMonth(last)));
      result.unknownFormatSources += Number(source.format === "unknown" || legacyInMonth);
      result.noUsageSources += Number(!source.usageSnapshots);
    }
    return result;
  }

  monthlySummary(month = ledgerMonth(), { accountIds = {} } = {}) {
    validateMonth(month);
    return this.transaction(() => this.readMonthlySummary(month, accountIds), false);
  }

  readMonthlySummary(month, accountIds) {
    const hosts = {};
    const real = record => !placeholder(record);
    const monthly = this.listRecords({ month, includeExcluded: true }).filter(real);
    const unassigned = this.listRecords({ month: null }).filter(real);
    for (const host of HOSTS) {
      const records = monthly.filter(record => record.host === host);
      const unknownMonth = unassigned.filter(record => record.host === host);
      const coverage = this.coverage(host, month);
      const incomplete = !coverage.lastCompleteScanAt || coverage.unreadableSources ||
        coverage.invalidLines || coverage.unknownFormatSources || !coverage.sources;
      const unknownAccountRequests = records.filter(record => !record.excluded && !record.accountId).length;
      const unknownAccountMonthRequests = unknownMonth.filter(record => !record.accountId).length;
      const configured = this.configuredAccounts(host);
      const selected = accountIds[host] ?? null;
      if (selected !== null) validateAccountId(selected);
      const accountKeys = uniq([UNKNOWN_ACCOUNT_ID, ...Object.keys(configured), ...[...records, ...unknownMonth]
        .map(record => record.accountId).filter(Boolean), ...(selected ? [selected] : [])]);
      const accounts = Object.create(null);
      for (const accountId of accountKeys) {
        const matchesAccount = record => (record.accountId ?? UNKNOWN_ACCOUNT_ID) === accountId;
        const attributed = records.filter(matchesAccount);
        const unknownMonthRequests = unknownMonth.filter(matchesAccount).length;
        const classes = uniq([...attributed, ...unknownMonth.filter(matchesAccount)]
          .map(record => record.accountClass).filter(value => value !== "unknown"));
        const knownClass = classes.length === 1 ? classes[0] : "unknown";
        const accountClass = Object.hasOwn(configured, accountId) && configured[accountId].accountClass !== "unknown"
          ? configured[accountId].accountClass : knownClass;
        const uncertainAttribution = accountId !== UNKNOWN_ACCOUNT_ID && (unknownAccountRequests || unknownAccountMonthRequests);
        accounts[accountId] = {
          accountId: accountId === UNKNOWN_ACCOUNT_ID ? null : accountId, accountClass,
          ...summarizeRecords(attributed, unknownMonthRequests, incomplete || uncertainAttribution, this.getBudget(host, accountId)),
          unknownAccountRequests: accountId === UNKNOWN_ACCOUNT_ID ? 0 : unknownAccountRequests,
          unknownAccountMonthRequests: accountId === UNKNOWN_ACCOUNT_ID ? 0 : unknownAccountMonthRequests,
        };
      }
      hosts[host] = {
        ...summarizeRecords(records, unknownMonth.length, incomplete, null),
        coverage, unknownAccountRequests, unknownAccountMonthRequests, accounts,
        selectedAccount: selected === null ? null : accounts[selected],
      };
    }
    const subtotals = Object.values(hosts).map(host => host.knownEquivalentUsd).filter(value => value !== null);
    return {
      month, timeZone: LEDGER_TIME_ZONE, currency: "USD", pricingBasis: "api_token_equivalent",
      pricingAssumptions: { claude: "observed_tier_speed_geography", codex: "standard_global_reference_rates",
        unobservedCharges: "provider_fees_tools_cache_writes_and_discounts_unavailable" },
      hosts,
      combined: {
        informational: true,
        equivalentUsd: Object.values(hosts).every(host => host.equivalentUsd !== null)
          ? Object.values(hosts).reduce((sum, host) => sum + host.equivalentUsd, 0) : null,
        knownEquivalentUsd: subtotals.length ? subtotals.reduce((sum, value) => sum + value, 0) : null,
        actualUsd: null,
      },
    };
  }
}
