#!/usr/bin/env node
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { UsageLedger, defaultLedgerPath, ledgerMonth, HOSTS } from "./lib/usage-ledger.mjs";
import { syncUsage, syncStatus, nativeRateWindows } from "./lib/usage-sync.mjs";
import { createUsageResolver, loadUsageBindings, standaloneBindingsPath, summarizeTaskUsage, updateStandaloneBinding } from "./lib/usage-bindings.mjs";
import { loadActiveUsageClaims } from "./lib/board.mjs";
import { acceptMonthlyApprovals, checkMonthlyControl } from "./lib/usage-control.mjs";
import { currentOrganization } from "./lib/usage-meter.mjs";
import { locked } from "./lib/files.mjs";
import { calibrateUsage, calibrationTarget, normalizeCalibrationEvidence } from "./lib/usage-calibration.mjs";

const HELP = {
  commands: [
    "sync [--full] [--home <directory>] [--db <file>] [--board-root <directory>] [--month YYYY-MM] [--host <host> --account-id <alias>]",
    "summary [--dashboard] [--db <file>] [--board-root <directory>] [--month YYYY-MM] [--host <host> --account-id <alias> --session-id <actual-id>]",
    "set-budget --host claude|codex --account-id <alias> [--account-class <plan>] --usd <amount|off> [--db <file>]",
    "bind-account --account-id <alias> [--session-id <actual-id>] [--db <file>]",
    "start-unplanned --host claude|codex --session-id <actual-id> [--account-id <alias|unknown>] [--account-class <plan>] [--db <file>]",
    "end-unplanned --host claude|codex --session-id <actual-id> [--db <file>]",
    "dispatch-check --host claude|codex [--account-id <alias|unknown> | --session-id <actual-id>] [--remaining-usd <amount|unknown>] [--continuing] [--db <file>] [--board-root <directory>]",
    "dispatch-check ... --dispatch-id <alias> --approval-reference <reference> --approval-max-usd <amount> [--allow-unknown]",
    "calibrate [--evidence <file>] [--as-of <ISO-time>] [--db <file>] [--board-root <directory>]",
    "calibrate ... --host <host> --account-id <alias> --task-type <type> --task-size small|medium|large [--model <model> --effort <level>] [--session-id <actual-id>]",
  ],
  runtime: "Node.js 22.13+ with node:sqlite",
};

/** Without an explicit account, a Claude Code caller is identified by its own session. */
function observedAccountId(values, home, db) {
  if (values.host !== "claude" || !fs.existsSync(db)) return null;
  const sessionId = values["session-id"] ?? (values["account-id"] ? null : process.env.CLAUDE_CODE_SESSION_ID);
  const key = sessionId ? currentOrganization(home, sessionId) : null;
  if (!key) return null;
  let ledger;
  try {
    ledger = new UsageLedger(db);
    return ledger.organizationAccount("claude", key);
  } catch { return null; /* The control check reports an unavailable ledger. */ }
  finally { ledger?.close(); }
}

function selectExecutionAccount(values, resolve, now, observed, allowUnknown = false) {
  if (allowUnknown && values["account-id"] === "unknown") return null;
  const active = values["session-id"] ? resolve({ host: values.host, sessionId: values["session-id"], timestamp: now }) : null;
  const conflict = active?.accountAttributionConflict || (active?.accountId && values["account-id"] && active.accountId !== values["account-id"]);
  const selected = values["account-id"] ?? active?.accountId ?? null;
  return conflict || (observed && selected && observed !== selected) ? null : selected ?? observed;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: "string" }, home: { type: "string" }, month: { type: "string" },
      "board-root": { type: "string" }, "session-id": { type: "string" },
      full: { type: "boolean" }, background: { type: "boolean" }, quiet: { type: "boolean" }, dashboard: { type: "boolean" },
      "remaining-usd": { type: "string" }, continuing: { type: "boolean" }, "dispatch-id": { type: "string" },
      "approval-reference": { type: "string" }, "approval-max-usd": { type: "string" }, "allow-unknown": { type: "boolean" },
      evidence: { type: "string" }, "as-of": { type: "string" }, "task-type": { type: "string" },
      "task-size": { type: "string" }, model: { type: "string" }, effort: { type: "string" },
      host: { type: "string" }, "account-id": { type: "string" }, "account-class": { type: "string" }, usd: { type: "string" }, help: { type: "boolean" },
    },
  });
  const [command] = positionals;
  if (values.help || !command) return HELP;
  if (positionals.length !== 1 || !["sync", "summary", "set-budget", "bind-account", "start-unplanned", "end-unplanned", "dispatch-check", "calibrate"].includes(command)) throw new Error("INVALID_COMMAND");
  if (command === "bind-account") values.host ??= "claude";
  if ((values.host || values["account-id"] || values["account-class"] || values["session-id"] || values.dashboard) && !HOSTS.includes(values.host)) throw new Error("INVALID_HOST");
  if (values["account-class"] && !["set-budget", "start-unplanned"].includes(command)) throw new Error("INVALID_COMMAND_OPTION");
  if (command !== "sync" && (values.full || values.background || values.quiet)) throw new Error("INVALID_COMMAND_OPTION");
  if (command !== "dispatch-check" && ["remaining-usd", "continuing", "dispatch-id", "approval-reference", "approval-max-usd", "allow-unknown"].some(key => values[key] !== undefined))
    throw new Error("INVALID_COMMAND_OPTION");
  const calibrationOptions = ["evidence", "as-of", "task-type", "task-size", "model", "effort"];
  if (command !== "calibrate" && calibrationOptions.some(name => values[name] !== undefined))
    throw new Error("INVALID_COMMAND_OPTION");
  if (command === "calibrate" && (values.month !== undefined || values.dashboard || values.usd !== undefined))
    throw new Error("INVALID_COMMAND_OPTION");
  const home = values.home ?? os.homedir();
  const db = values.db ?? defaultLedgerPath(home);
  const standaloneFile = standaloneBindingsPath(db);
  if (["start-unplanned", "end-unplanned"].includes(command)) {
    return updateStandaloneBinding(standaloneFile, { state: command === "start-unplanned" ? "start" : "end",
      host: values.host, sessionId: values["session-id"], accountId: values["account-id"] === "unknown" ? null : values["account-id"],
      accountClass: values["account-class"] });
  }
  if (command === "bind-account") {
    if (values.host !== "claude") throw new Error("INVALID_HOST");
    const organizationKey = currentOrganization(home, values["session-id"] ?? process.env.CLAUDE_CODE_SESSION_ID);
    const ledger = new UsageLedger(db);
    try { ledger.bindOrganization(values.host, organizationKey, values["account-id"]); } finally { ledger.close(); }
    return { signal: "ACCOUNT_BOUND", host: values.host, accountId: values["account-id"] };
  }
  const month = values.month ?? ledgerMonth();

  let configuredVault;
  try { configuredVault = JSON.parse(fs.readFileSync(path.join(home, ".aget", "installation.json"), "utf8")).vault; }
  catch { /* Setup is optional. */ }
  const vault = process.env.MEMORY_VAULT || configuredVault;
  const boardRoot = values["board-root"] ?? (typeof vault === "string" && vault ? path.join(vault, "plan-boards") : undefined);
  if (command === "dispatch-check") {
    if (!HOSTS.includes(values.host)) throw new Error("INVALID_HOST");
    const amount = value => {
      if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
        throw new Error("INVALID_CONTROL_AMOUNT");
      return Number(value);
    };
    const remaining = values["remaining-usd"] === undefined || values["remaining-usd"] === "unknown" ? null : amount(values["remaining-usd"]);
    const approvalSupplied = ["approval-reference", "approval-max-usd", "allow-unknown"].some(key => values[key] !== undefined);
    if (approvalSupplied && (values.continuing || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(values["dispatch-id"] ?? "") || !values["approval-reference"]))
      throw new Error("INVALID_USAGE_APPROVAL");
    const check = () => {
      const now = new Date().toISOString();
      const currentMonth = ledgerMonth(now);
      if (values.month !== undefined && values.month !== currentMonth) throw new Error("INVALID_CONTROL_MONTH");
      const { bindings } = loadUsageBindings({ boardRoot, standaloneFile });
      const resolve = createUsageResolver(bindings);
      const selected = selectExecutionAccount(values, resolve, now, observedAccountId(values, home, db), true);
      const active = loadActiveUsageClaims(boardRoot, now);
      const evaluations = checkMonthlyControl({ db, boardRoot, claims: active.claims, claimIssues: active.issues, now,
        targets: [{ host: values.host, accountId: selected, additionalUsd: remaining, newDispatch: !values.continuing }] });
      const provided = approvalSupplied ? [{ host: values.host, accountId: selected, month: currentMonth,
        claim: values["dispatch-id"], reference: values["approval-reference"], maxKnownProjectedUsd: amount(values["approval-max-usd"]),
        allowUnknown: Boolean(values["allow-unknown"]) }] : [];
      const accepted = acceptMonthlyApprovals({ evaluations, provided, claim: values["dispatch-id"],
        claimKey: JSON.stringify(["unplanned", values["dispatch-id"]]), now });
      if (accepted.approvals.length) {
        const auditLedger = new UsageLedger(db);
        try { auditLedger.transaction(() => auditLedger.saveSetting(`dispatch-approval:${randomUUID()}`, accepted.approvals[0])); }
        finally { auditLedger.close(); }
      }
      if (accepted.unresolved.length) process.exitCode = 2;
      return { month: currentMonth, evaluations: accepted.evaluations, confirmationRequired: Boolean(accepted.unresolved.length),
        authorizationRecorded: Boolean(accepted.approvals.length) };
    };
    let lockable = false;
    try { lockable = Boolean(boardRoot && fs.statSync(boardRoot).isDirectory()); }
    catch { /* Missing reservation sources are reported by the control check. */ }
    return lockable ? locked(boardRoot, check) : check();
  }
  const { bindings, issues } = loadUsageBindings({ boardRoot, standaloneFile });
  const resolve = createUsageResolver(bindings);
  if (command === "calibrate") {
    const asOf = values["as-of"] ?? new Date().toISOString();
    if (!Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString() !== asOf || asOf > new Date().toISOString())
      throw new Error("INVALID_CALIBRATION_TIME");
    let evidence;
    try { evidence = normalizeCalibrationEvidence(values.evidence ? JSON.parse(fs.readFileSync(values.evidence, "utf8").replace(/^\uFEFF/, "")) : undefined); }
    catch { throw new Error("INVALID_CALIBRATION_EVIDENCE"); }
    const targetRequested = ["host", "account-id", "session-id", "task-type", "task-size", "model", "effort"]
      .some(name => values[name] !== undefined);
    if (targetRequested && (!values.host || !values["task-type"] || !values["task-size"] ||
        Boolean(values.model) !== Boolean(values.effort))) throw new Error("INVALID_CALIBRATION_TARGET");
    const target = targetRequested ? calibrationTarget({
      host: values.host, accountId: values["account-id"], sessionId: values["session-id"],
      taskType: values["task-type"], size: values["task-size"], model: values.model, effort: values.effort,
    }, resolve, asOf) : null;
    const ledger = new UsageLedger(db, { resolveAccount: resolve });
    try {
      return ledger.transaction(() => calibrateUsage({ records: ledger.listRecords(), bindings, resolve, evidence,
        coverage: Object.fromEntries(HOSTS.map(host => [host, ledger.coverage(host)])), issues, asOf, target }), false);
    } finally { ledger.close(); }
  }
  const selectedAccount = selectExecutionAccount(values, resolve, new Date().toISOString(),
    values["session-id"] ? observedAccountId(values, home, db) : null);
  const summaryOptions = selectedAccount ? { accountIds: { [values.host]: selectedAccount } } : {};
  const ledger = new UsageLedger(db, { resolveAccount: resolve });
  try {
    const summary = () => ledger.transaction(() => {
      const monthly = ledger.readMonthlySummary(month, summaryOptions.accountIds ?? {});
      const windows = nativeRateWindows(ledger, resolve);
      monthly.hosts.codex.nativeRateWindows = windows;
      for (const [id, reading] of Object.entries(windows)) {
        if (monthly.hosts.codex.accounts[id]) monthly.hosts.codex.accounts[id].rateWindow = reading;
      }
      const sync = syncStatus(ledger);
      if (values.dashboard) {
        const host = monthly.hosts[values.host];
        if (!host) throw new Error("INVALID_HOST");
        const fields = ({ equivalentUsd, knownEquivalentUsd, budgetUsd, budgetStatus, budgetRatio,
          knownBudgetRatio, actualUsd, unknownRequests, unknownMonthRequests, unknownAccountRequests,
          unknownAccountMonthRequests, incompleteCoverage, accountClass, rateWindow }) => ({
          equivalentUsd, knownEquivalentUsd, budgetUsd, budgetStatus, budgetRatio, knownBudgetRatio,
          actualUsd, unknownRequests, unknownMonthRequests, unknownAccountRequests,
          unknownAccountMonthRequests, incompleteCoverage, accountClass, rateWindow,
        });
        return { month, timeZone: monthly.timeZone, sync, bindingIssues: issues, host: fields(host),
          selectedAccount: host.selectedAccount ? fields(host.selectedAccount) : null };
      }
      return { ...monthly, sync,
        taskAttribution: { groups: summarizeTaskUsage(ledger.listRecords({ month }), resolve), issues } };
    }, false);
    if (command === "sync") {
      const imported = await syncUsage(ledger, home, { full: values.full, background: values.background });
      return values.quiet ? { imported } : { imported, ...summary() };
    }
    if (command === "set-budget") {
      const accountId = values["account-id"];
      ledger.setBudget(values.host, values.usd === "off" ? null : Number(values.usd), accountId, values["account-class"]);
      return summary();
    }
    return summary();
  } finally {
    ledger.close();
  }
}

/** PATH can expose an older Node; retry once with the runtime recorded by setup. */
function installedRuntime() {
  if (process.env.AGET_LEDGER_RUNTIME) return null;
  try {
    createRequire(import.meta.url)("node:sqlite");
    return null;
  } catch { /* This runtime cannot open the ledger. */ }
  try {
    const { node } = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".aget", "installation.json"), "utf8"));
    return typeof node === "string" && path.isAbsolute(node) && fs.existsSync(node) ? node : null;
  } catch { return null; }
}

const runtime = installedRuntime();
if (runtime) {
  const result = spawnSync(runtime, [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: "inherit", windowsHide: true, env: { ...process.env, AGET_LEDGER_RUNTIME: "1" } });
  process.exit(result.status ?? 1);
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  // Do not print filesystem paths, source data, or unexpected native database errors.
  const message = typeof error.message === "string" && /^[A-Z_]+(?:: Node\.js 22\.13 or newer with node:sqlite is required)?$/.test(error.message)
    ? error.message : "LEDGER_OPERATION_FAILED";
  console.log(JSON.stringify({ error: message }));
  process.exitCode = 1;
}
