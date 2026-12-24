import fs from "node:fs";
import { UsageLedger, HOSTS, ledgerMonth, validateAccountId } from "./usage-ledger.mjs";
import { createUsageResolver, loadUsageBindings, standaloneBindingsPath, usageClaimKey } from "./usage-bindings.mjs";
import { syncStatus } from "./usage-sync.mjs";

const money = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const iso = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const accountKey = (host, accountId) => JSON.stringify([host, accountId]);
const text = value => typeof value === "string" && value.trim() && value.length <= 250 && !/[\r\n|<>]/.test(value);
const EPSILON = 1e-9;
const PACE_LEAD_RATIO = 0.2;
const LARGE_TASK_RATIO = 0.2;
const meets = (amount, threshold) => amount !== null && amount + EPSILON >= threshold;

/** Elapsed share of the Asia/Taipei billing month. */
function monthElapsedRatio(now) {
  const local = new Date(Date.parse(now) + 8 * 3600000);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1);
  return (local - start) / (Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - start);
}

export function normalizeAccountEstimates(entries, now, assignTime = false) {
  if (!Array.isArray(entries)) throw new Error("INVALID_ACCOUNT_ESTIMATES");
  const seen = new Set();
  return entries.map(entry => {
    const { host, accountId, remainingUsd } = entry ?? {};
    const estimateAt = entry?.estimateAt === undefined && assignTime ? now : entry?.estimateAt;
    if (!HOSTS.includes(host) || (remainingUsd !== null && !money(remainingUsd)) || !iso(estimateAt) || estimateAt > now)
      throw new Error("INVALID_ACCOUNT_ESTIMATES");
    if (accountId !== null) validateAccountId(accountId);
    const key = accountKey(host, accountId);
    if (seen.has(key)) throw new Error("INVALID_ACCOUNT_ESTIMATES");
    seen.add(key);
    return { host, accountId, remainingUsd, estimateAt };
  });
}

/** An active claim reserves each executing account once, including registered children. */
export function activeUsageClaim(row, workspaceKey, plan, now) {
  if (row.status !== "in_progress" || row.claim === "-") return null;
  const claimKey = usageClaimKey(workspaceKey, `${plan}:${row.task}`, row.claim, row.budget?.startedAt ?? null);
  let estimates = [], invalidEstimates = false;
  try { estimates = normalizeAccountEstimates(row.budget?.accountEstimates ?? [], now); }
  catch { invalidEstimates = true; }
  const accounts = new Map(estimates.map(estimate => [accountKey(estimate.host, estimate.accountId), estimate]));
  for (const binding of row.usageBindings ?? []) {
    if (binding.endedAt !== null || binding.claim !== row.claim || binding.attemptStartedAt !== (row.budget?.startedAt ?? null)) continue;
    const key = accountKey(binding.host, binding.accountId ?? null);
    if (!accounts.has(key)) accounts.set(key, { host: binding.host, accountId: binding.accountId ?? null, remainingUsd: null, estimateAt: null });
  }
  return { claimKey, accounts: [...accounts.values()], invalidEstimates };
}

export function dispatchTargets(claim) {
  return claim?.accounts.length ? claim.accounts.map(({ host, accountId }) => ({ host, accountId })) : [{ host: null, accountId: null }];
}

function reservationsFor(claims, records, resolve, host, accountId) {
  const reservations = new Map();
  const unknown = new Set();
  for (const claim of claims) {
    if (claim.invalidEstimates || !claim.accounts.length) unknown.add(claim.claimKey);
    for (const estimate of claim.accounts) {
      if (estimate.host !== host) continue;
      if (estimate.accountId === null) unknown.add(claim.claimKey);
      if (estimate.accountId !== accountId) continue;
      if (estimate.remainingUsd === null) {
        unknown.add(claim.claimKey);
        continue;
      }
      // Duplicate board evidence must never reserve a claim twice. Conflicting estimates stay uncertain.
      const previous = reservations.get(claim.claimKey) ?? [];
      if (previous.some(item => item.estimateAt === estimate.estimateAt && item.remainingUsd === estimate.remainingUsd)) continue;
      if (previous.length) unknown.add(claim.claimKey);
      reservations.set(claim.claimKey, [...previous, { ...estimate, spent: 0 }]);
    }
  }
  for (const record of records) {
    if (record.host !== host || record.accountId !== accountId || !record.timestamp) continue;
    const attribution = resolve(record);
    for (const reservation of reservations.get(attribution.claimKey) ?? []) {
      if (Date.parse(record.timestamp) < Date.parse(reservation.estimateAt)) continue;
      if (record.equivalentUsd === null) unknown.add(attribution.claimKey);
      else reservation.spent += record.equivalentUsd;
    }
  }
  let knownReservedUsd = 0;
  for (const choices of reservations.values()) knownReservedUsd += Math.max(0, ...choices.map(item => item.remainingUsd - item.spent));
  return { knownReservedUsd: reservations.size || !unknown.size ? knownReservedUsd : null,
    estimatedClaims: reservations.size, unknownReservationClaims: unknown.size };
}

function issueWarnings(issues) {
  if (issues?.boardRootUnavailable || issues?.invalidBoards || issues?.invalidStandalone ||
      issues?.rootUnavailable || issues?.invalidClaimBoards || issues?.boardRootConfigured === false)
    return ["reservation_sources_incomplete"];
  return [];
}

/** API-equivalent planning estimates, never a provider-side spending limit. */
export function evaluateMonthlyControl({ ledger, claims = [], resolve = () => ({}), targets, now = new Date().toISOString(), issues = {}, ledgerAvailable = true }) {
  const month = ledgerMonth(now);
  if (!month) throw new Error("INVALID_CONTROL_TIME");
  const knownTargets = new Map();
  const unknownAccounts = new Set();
  for (const target of targets) {
    if (!HOSTS.includes(target.host) || !target.accountId) {
      unknownAccounts.add(HOSTS.includes(target.host) ? target.host : null);
      continue;
    }
    validateAccountId(target.accountId);
    if (Object.hasOwn(target, "additionalUsd") && target.additionalUsd !== null && !money(target.additionalUsd))
      throw new Error("INVALID_ACCOUNT_ESTIMATES");
    const key = accountKey(target.host, target.accountId);
    if (knownTargets.has(key)) throw new Error("DUPLICATE_CONTROL_ACCOUNT");
    knownTargets.set(key, target);
  }
  const results = [];
  for (const host of unknownAccounts) results.push({ host, accountId: null, month, controlStatus: "unknown_account",
    warnings: ["execution_account_unknown"], requiresConfirmation: false });
  if (!knownTargets.size) return results;
  if (!ledgerAvailable || !ledger) return [...results, ...[...knownTargets.values()].map(target => ({
    host: target.host, accountId: target.accountId, month, controlStatus: "ledger_unavailable",
    warnings: ["ledger_unavailable"], requiresConfirmation: false,
  }))];
  return ledger.transaction(() => {
    const active = [];
    for (const target of knownTargets.values()) {
      const budgetUsd = ledger.getBudget(target.host, target.accountId);
      if (budgetUsd === null) results.push({ host: target.host, accountId: target.accountId, month,
        controlStatus: "inactive", budgetUsd: null, warnings: [], requiresConfirmation: false });
      else active.push({ ...target, budgetUsd });
    }
    if (!active.length) return results;
    const monthly = ledger.readMonthlySummary(month, {});
    const records = ledger.listRecords();
    const sync = syncStatus(ledger);
    for (const target of active) {
      const { host, accountId, budgetUsd } = target;
      const account = monthly.hosts[host].accounts[accountId];
      const reservation = reservationsFor(claims, records, resolve, host, accountId);
      const knownSpentUsd = account.knownEquivalentUsd;
      const additionalUsd = Object.hasOwn(target, "additionalUsd") ? target.additionalUsd : 0;
      const knownAmounts = [knownSpentUsd];
      if (reservation.estimatedClaims) knownAmounts.push(reservation.knownReservedUsd);
      if (Object.hasOwn(target, "additionalUsd")) knownAmounts.push(additionalUsd);
      const knownTotal = knownAmounts.filter(value => value !== null);
      const knownProjectedUsd = knownTotal.length ? knownTotal.reduce((sum, value) => sum + value, 0) : null;
      const warnings = issueWarnings(issues);
      const unknownProjection = account.equivalentUsd === null || reservation.unknownReservationClaims > 0 ||
        additionalUsd === null || warnings.length > 0;
      if (account.equivalentUsd === null) warnings.push("account_usage_incomplete");
      if (reservation.unknownReservationClaims > 0 || additionalUsd === null) warnings.push("remaining_estimate_unknown");
      if (meets(knownProjectedUsd, budgetUsd)) warnings.push("monthly_budget_limit");
      else if (meets(knownProjectedUsd, budgetUsd * 0.8)) warnings.push("monthly_budget_near_limit");
      else if (meets(knownSpentUsd, budgetUsd * (monthElapsedRatio(now) + PACE_LEAD_RATIO))) warnings.push("monthly_budget_ahead_of_pace");
      const taskUsd = target.taskUsd ?? additionalUsd;
      const largeTask = meets(taskUsd, budgetUsd * LARGE_TASK_RATIO);
      if (largeTask) warnings.push("large_task_estimate");
      results.push({ host, accountId, month, controlStatus: "active", budgetUsd, knownSpentUsd,
        unattributedKnownUsd: monthly.hosts[host].accounts.unknown.knownEquivalentUsd, ...reservation,
        additionalUsd, knownProjectedUsd, projectedKnownRatio: knownProjectedUsd === null ? null : knownProjectedUsd / budgetUsd,
        unknownProjection, lastSyncAt: sync.lastSyncAt, warnings,
        requiresConfirmation: target.newDispatch !== false && (largeTask || meets(knownProjectedUsd, budgetUsd)) });
    }
    return results;
  }, false);
}

/** Read the same account ledger and board intervals used by summary and dashboard. */
export function checkMonthlyControl({ db, boardRoot, claims, targets, now, claimIssues = {}, bindingOverride }) {
  if (!targets.some(target => target.accountId && HOSTS.includes(target.host)))
    return evaluateMonthlyControl({ claims, targets, now });
  if (db !== ":memory:" && !fs.existsSync(db)) return evaluateMonthlyControl({ targets, now, ledgerAvailable: false });
  const { bindings, issues } = loadUsageBindings({ boardRoot, standaloneFile: standaloneBindingsPath(db), boardOverride: bindingOverride });
  const resolve = createUsageResolver(bindings);
  const args = { claims, targets, now, resolve, issues: { ...issues, ...claimIssues } };
  let ledger;
  try {
    ledger = new UsageLedger(db, { resolveAccount: resolve });
    return evaluateMonthlyControl({ ...args, ledger });
  } catch {
    return evaluateMonthlyControl({ ...args, ledgerAvailable: false });
  } finally { ledger?.close(); }
}

function validateApproval(item) {
  if (!item || !HOSTS.includes(item.host) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(item.month) || !text(item.claim) ||
    !text(item.reference) || !money(item.maxKnownProjectedUsd) || typeof item.allowUnknown !== "boolean")
    throw new Error("INVALID_USAGE_APPROVAL");
  validateAccountId(item.accountId);
  return { host: item.host, accountId: item.accountId, month: item.month, claim: item.claim, reference: item.reference.trim(),
    maxKnownProjectedUsd: item.maxKnownProjectedUsd, allowUnknown: item.allowUnknown };
}

export function parseUsageApprovals(progress) {
  const matches = [...progress.matchAll(/^- Usage-Approvals: *(.*)$/gm)];
  if (matches.length > 1) throw new Error("INVALID_USAGE_APPROVAL");
  if (!matches.length) return [];
  const entries = JSON.parse(matches[0][1]);
  if (!Array.isArray(entries)) throw new Error("INVALID_USAGE_APPROVAL");
  for (const entry of entries) {
    validateApproval(entry);
    if (typeof entry.claimKey !== "string" || !iso(entry.approvedAt) || !money(entry.approvedKnownProjectionUsd) ||
      !meets(entry.maxKnownProjectedUsd, entry.approvedKnownProjectionUsd))
      throw new Error("INVALID_USAGE_APPROVAL");
  }
  return entries;
}

export const approvalLine = entries => entries.length ? "- Usage-Approvals: " + JSON.stringify(entries) : "";

/** Only an explicit account/month/claim authorization within its recorded cap permits a new dispatch. */
export function acceptMonthlyApprovals({ evaluations, previous = [], provided = [], claim, claimKey, now }) {
  if (!Array.isArray(provided)) throw new Error("INVALID_USAGE_APPROVAL");
  const candidates = provided.map(validateApproval);
  const approvals = [...previous];
  const results = evaluations.map(result => {
    if (!result.requiresConfirmation) return result;
    const matches = entry => entry.host === result.host && entry.accountId === result.accountId && entry.month === result.month &&
      entry.claim === claim && meets(entry.maxKnownProjectedUsd, result.knownProjectedUsd) && (!result.unknownProjection || entry.allowUnknown);
    const prior = previous.some(entry => entry.claimKey === claimKey && matches(entry));
    const explicit = candidates.find(matches);
    if (!prior && !explicit) return result;
    if (!prior) approvals.push({ ...explicit, claimKey, approvedAt: now, approvedKnownProjectionUsd: result.knownProjectedUsd });
    return { ...result, requiresConfirmation: false, authorizedOverage: true };
  });
  return { evaluations: results, approvals, unresolved: results.filter(result => result.requiresConfirmation) };
}
