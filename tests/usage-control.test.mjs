import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { UsageLedger, ledgerMonth } from "../scripts/lib/usage-ledger.mjs";
import { createUsageResolver, standaloneBindingsPath, updateStandaloneBinding, usageClaimKey } from "../scripts/lib/usage-bindings.mjs";
import { activeUsageClaim, evaluateMonthlyControl, normalizeAccountEstimates } from "../scripts/lib/usage-control.mjs";
import { board, contractHash, loadActiveUsageClaims } from "../scripts/lib/board.mjs";
import { digest, workspaceInfo } from "../scripts/lib/files.mjs";

const require = createRequire(import.meta.url);
let sqliteAvailable = true;
try { require("node:sqlite"); } catch { sqliteAvailable = false; }
const sqliteTest = (name, fn) => test(name, { skip: sqliteAvailable ? false : "node:sqlite requires Node 22.13+" }, fn);
const now = "2026-12-23T10:00:00.000Z";
const estimateAt = "2026-11-30T15:00:00.000Z";
const host = "claude", accountId = "account-a";
const scope = { host, accountId };
const estimate = remainingUsd => ({ ...scope, remainingUsd, estimateAt });
const source = { id: "fixture-source", host, format: "claude_jsonl", usageSnapshots: 1, invalidLines: 0, error: null };
const request = (id, usd, changes = {}) => ({ id, aliases: [id], ...scope, timestamp: now,
  provider: "anthropic", model: "claude-sonnet-5-5", serviceTier: "standard", speed: "standard", inferenceGeo: "global",
  quality: { status: "known", reasons: [] }, usage: { inputTokens: usd * 500000, cachedInputTokens: 0, outputTokens: 0,
    cacheCreationInputTokens: 0, cacheCreation5mInputTokens: 0, cacheCreation1hInputTokens: 0 }, ...changes });
const importUsage = (ledger, records) => ledger.importUsage({ records, coverage: { sources: [source] } }, { scanStartedAt: now, completeHosts: [host] });
const budget = { model: "claude-sonnet-5-5", effort: "medium", maxMinutes: 60, maxRepairRounds: 2,
  verification: "local fixtures", approval: "task authorized" };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aget-control-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "boards");
  fs.mkdirSync(root);
  const ledgerDb = path.join(dir, "fixture.sqlite");
  return { root, workspace: dir, ledgerDb };
}

function boardFixture(p, plan) {
  const contract = "- Objective: fixture\n- Acceptance: verified\n- Depends-On: NONE\n";
  const file = path.join(p.root, workspaceInfo(p.workspace).prefix + "--" + plan.toLowerCase() + ".md");
  fs.writeFileSync(file, `# Plan\n- Handover-Type: plan-board\n- Workspace: \`${p.workspace}\`\n- Plan-ID: ${plan}\n- Plan-Status: active\n- Plan-Revision: 1\n- Updated: -\n\n| Done | Task | Status | Claim | Revision | Updated |\n|---|---|---|---|---|---|\n| [ ] | A | ready | - | 0 | - |\n\n<!-- START-PLAN:TASK:A:BEGIN -->\n- Status: ready\n- Claim-ID: -\n- Task-Revision: 0\n- Contract-SHA256: ${contractHash(contract)}\n<!-- START-PLAN:CONTRACT:A:BEGIN -->\n${contract}<!-- START-PLAN:CONTRACT:A:END -->\n<!-- START-PLAN:PROGRESS:A:BEGIN -->\n- Summary: none\n- Evidence: none\n<!-- START-PLAN:PROGRESS:A:END -->\n<!-- START-PLAN:TASK:A:END -->\n`);
  return { ...p, plan, task: "A", file };
}

sqliteTest("spending ahead of the Taipei month reminds without blocking and yields to the near-limit warning", t => {
  const ledger = new UsageLedger(":memory:");
  t.after(() => ledger.close());
  ledger.setBudget(host, 100, accountId);
  const check = at => evaluateMonthlyControl({ ledger, now: at, targets: [{ ...scope, additionalUsd: 1 }] })[0];
  importUsage(ledger, [request("spent", 70, { timestamp: "2026-12-02T00:00:00.000Z" })]);
  // 2026-12-16T12:00 Taipei is exactly half of a 31-day month: 70% spent versus 50% elapsed.
  assert.deepEqual(check("2026-12-16T04:00:00.000Z").warnings, ["monthly_budget_ahead_of_pace"]);
  assert.equal(check("2026-12-16T04:00:00.000Z").requiresConfirmation, false);
  assert.deepEqual(check("2026-12-16T05:00:00.000Z").warnings, []);
  importUsage(ledger, [request("more", 10, { timestamp: "2026-12-02T00:00:00.000Z" })]);
  assert.deepEqual(check("2026-12-16T04:00:00.000Z").warnings, ["monthly_budget_near_limit"]);
});

test("estimates have a unique host/account, explicit remaining amount and observation timestamp", () => {
  assert.deepEqual(normalizeAccountEstimates([{ ...scope, remainingUsd: 0 }], now, true), [{ ...scope, remainingUsd: 0, estimateAt: now }]);
  assert.throws(() => normalizeAccountEstimates([estimate(1), estimate(2)], now), /INVALID_ACCOUNT_ESTIMATES/);
  assert.throws(() => normalizeAccountEstimates([{ ...scope, remainingUsd: -1, estimateAt }], now), /INVALID_ACCOUNT_ESTIMATES/);
  assert.throws(() => normalizeAccountEstimates([{ ...scope, remainingUsd: 1, estimateAt: "2027-01-01T00:00:00.000Z" }], now), /INVALID_ACCOUNT_ESTIMATES/);
});

sqliteTest("configured account thresholds are inclusive, unknown stays unknown and other accounts stay inactive", t => {
  const ledger = new UsageLedger(":memory:");
  t.after(() => ledger.close());
  ledger.setBudget(host, 100, accountId);
  importUsage(ledger, [request("spent", 50)]);
  const check = (additionalUsd, target = scope, newDispatch = true) => evaluateMonthlyControl({ ledger, now,
    targets: [{ ...target, additionalUsd, newDispatch }] })[0];
  assert.equal(check(29).knownProjectedUsd, 79);
  assert.deepEqual(check(19).warnings, []);
  assert.equal(check(19).requiresConfirmation, false);
  assert.ok(check(20).warnings.includes("large_task_estimate"));
  assert.equal(check(20).requiresConfirmation, true);
  assert.equal(check(20, scope, false).requiresConfirmation, false);
  assert.ok(check(30).warnings.includes("monthly_budget_near_limit"));
  assert.equal(check(50).requiresConfirmation, true);
  assert.equal(check(51, scope, false).requiresConfirmation, false);
  assert.equal(check(51, { host, accountId: "account-b" }).controlStatus, "inactive");
  assert.equal(check(51, { host: "codex", accountId }).controlStatus, "inactive");
  assert.equal(check(null).unknownProjection, true);
  assert.ok(check(null).warnings.includes("remaining_estimate_unknown"));
  const absent = evaluateMonthlyControl({ now, targets: [scope], ledgerAvailable: false })[0];
  assert.equal(absent.controlStatus, "ledger_unavailable");
  assert.equal(absent.requiresConfirmation, false);
  assert.equal(evaluateMonthlyControl({ now, targets: [{ host, accountId: null }] })[0].controlStatus, "unknown_account");
  ledger.setBudget(host, null, accountId);
  assert.equal(check(100).controlStatus, "inactive");
  ledger.setBudget(host, 100, "account-c");
  const unknown = check(null, { host, accountId: "account-c" });
  assert.equal(unknown.knownProjectedUsd, null);
  assert.equal(unknown.unknownProjection, true);
});

sqliteTest("remaining estimate deducts unique child and parent usage since the estimate across months; released claims stop reserving", t => {
  const workspaceKey = "fixture--abc", taskId = "PLAN:A", claim = "claim-a";
  const binding = { classification: "task", workspaceKey, taskId, claim, attemptStartedAt: estimateAt,
    registrationId: "parent-reg", host, sessionId: "parent-thread", accountId, accountClass: "unknown", startedAt: estimateAt, endedAt: null };
  const child = { ...binding, registrationId: "child-reg", sessionId: "child-thread" };
  const resolve = createUsageResolver([binding, child]);
  const ledger = new UsageLedger(":memory:", { resolveAccount: resolve });
  t.after(() => ledger.close());
  ledger.setBudget(host, 100, accountId);
  const december = request("child-request", 20, { sessionId: "child-thread" });
  importUsage(ledger, [request("previous-month", 10, { sessionId: "parent-thread", timestamp: "2026-11-30T15:30:00.000Z" }), december]);
  importUsage(ledger, [december]);
  const row = { task: "A", status: "in_progress", claim, budget: { startedAt: estimateAt, accountEstimates: [estimate(80)] }, usageBindings: [binding, child] };
  const active = activeUsageClaim(row, workspaceKey, "PLAN", now);
  assert.equal(active.claimKey, usageClaimKey(workspaceKey, taskId, claim, estimateAt));
  assert.equal(active.accounts.length, 1);
  const result = evaluateMonthlyControl({ ledger, resolve, claims: [active, active], now, targets: [scope] })[0];
  assert.equal(result.knownSpentUsd, 20);
  assert.equal(result.knownReservedUsd, 50);
  assert.equal(result.estimatedClaims, 1);
  assert.equal(result.knownProjectedUsd, 70);
  assert.equal(activeUsageClaim({ ...row, status: "ready" }, workspaceKey, "PLAN", now), null);
  const nextMonth = evaluateMonthlyControl({ ledger, resolve, claims: [active], now: "2027-01-01T00:00:00.000Z", targets: [scope] })[0];
  assert.equal(nextMonth.month, "2027-01");
  assert.equal(nextMonth.knownSpentUsd, null);
  assert.equal(nextMonth.knownReservedUsd, 50);
  const missing = activeUsageClaim({ ...row, budget: { startedAt: estimateAt } }, workspaceKey, "PLAN", now);
  const uncertain = evaluateMonthlyControl({ ledger, resolve, claims: [missing], now, targets: [scope] })[0];
  assert.equal(uncertain.knownReservedUsd, null);
  assert.equal(uncertain.unknownReservationClaims, 1);
  assert.equal(uncertain.unknownProjection, true);
});

function start(p, remainingUsd, extra = {}) {
  return { ...p, action: "update", status: "in_progress", claim: "claim-a", expectedHash: digest(p.file),
    budget: { ...budget, accountEstimates: [{ ...scope, remainingUsd }] }, ...extra };
}

function approval(month, changes = {}) {
  return { ...scope, month, claim: "claim-a", reference: "explicit fixture authorization", maxKnownProjectedUsd: 100,
    allowUnknown: true, ...changes };
}

sqliteTest("new board dispatch and account changes require scoped authorization, continuation and release remain available", t => {
  const p = fixture(t);
  const ledger = new UsageLedger(p.ledgerDb);
  ledger.setBudget(host, 100, accountId);
  ledger.setBudget(host, 100, "account-b");
  importUsage(ledger, [request("account-b-spent", 100, { accountId: "account-b", timestamp: new Date().toISOString() })]);
  ledger.close();
  const a = boardFixture(p, "PLAN-A"), b = boardFixture(p, "PLAN-B");
  const month = ledgerMonth();
  const original = digest(b.file);
  const contract = board({ ...b, action: "hash" }).computed;
  assert.throws(() => board({ ...b, action: "register-session", expectedHash: original,
    session: { name: "standby", host, sessionId: "not-claimed", model: budget.model, effort: "medium",
      state: "dispatched", source: "unknown", accountId: "account-b" } }), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.equal(digest(b.file), original);
  assert.throws(() => board(start(a, 20)), /large_task_estimate/);
  const first = board(start(a, 80, { usageApprovals: [approval(month, { maxKnownProjectedUsd: 80 })] }));
  assert.ok(first.usageControl[0].warnings.includes("monthly_budget_near_limit"));
  assert.throws(() => board(start(b, 20)), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.equal(digest(b.file), original);
  assert.throws(() => board(start(b, 20, { usageApprovals: [approval("2026-01")] })), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.throws(() => board(start(b, 20, { usageApprovals: [approval(month, { claim: "different" })] })), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.throws(() => board(start(b, 20, { usageApprovals: [approval(month, { maxKnownProjectedUsd: 99 })] })), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.throws(() => board(start(b, 20, { usageApprovals: [approval(month, { allowUnknown: false })] })), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  const approved = board(start(b, 20, { usageApprovals: [approval(month)] }));
  assert.equal(approved.usageControl[0].authorizedOverage, true);
  assert.equal(board(b).tasks[0].usageApprovals.length, 1);
  assert.equal(board({ ...b, action: "hash" }).computed, contract);
  const register = (session, extra = {}) => board({ ...b, action: "register-session", expectedHash: digest(b.file), session, ...extra });
  const session = { name: "worker", host, sessionId: "thread-b", model: budget.model, effort: "medium", state: "dispatched", source: "host-report", accountId };
  assert.equal(register(session).usageControl[0].authorizedOverage, true);
  const child = register({ ...session, name: "child", sessionId: "child-b" });
  assert.equal(child.usageControl[0].knownReservedUsd, 100);
  const beforeChange = digest(b.file);
  assert.throws(() => register({ id: child.session.id, accountId: "account-b" }), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.equal(digest(b.file), beforeChange);
  const continuation = board({ ...b, action: "update", status: "in_progress", claim: "claim-a", expectedHash: digest(b.file), summary: "ongoing" });
  assert.equal(continuation.usageControl[0].requiresConfirmation, false);
  assert.ok(continuation.usageControl[0].warnings.includes("monthly_budget_limit"));
  board({ ...b, action: "update", status: "ready", claim: "claim-a", expectedHash: digest(b.file) });
  assert.equal(loadActiveUsageClaims(p.root).claims.length, 1);
  assert.throws(() => board(start(b, 20, { budgetReason: "fresh attempt" })), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.equal(board(b).tasks[0].usageApprovals.length, 1);
});

function runBoard(input) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ["skills/start-plan/scripts/plan-board.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", data => { output += data; });
    child.stderr.on("data", data => { output += data; });
    child.on("exit", code => resolve({ code, output }));
    child.stdin.end(JSON.stringify(input));
  });
}

sqliteTest("competing claims in one board root serialize reservation checks", async t => {
  const p = fixture(t);
  const ledger = new UsageLedger(p.ledgerDb);
  ledger.setBudget(host, 100, accountId);
  ledger.close();
  const a = boardFixture(p, "PLAN-A"), b = boardFixture(p, "PLAN-B");
  const claim60 = p => start(p, 60, { usageApprovals: [approval(ledgerMonth(), { maxKnownProjectedUsd: 60 })] });
  const results = await Promise.all([runBoard(claim60(a)), runBoard(claim60(b))]);
  assert.equal(results.filter(result => result.code === 0).length, 1);
  const failed = results[0].code ? a : b;
  const rejected = results.find(result => result.code !== 0);
  assert.match(rejected.output, /WRITE_LOCKED|MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
  assert.throws(() => board(claim60(failed)), /MONTHLY_BUDGET_CONFIRMATION_REQUIRED/);
});

sqliteTest("standalone preflight reports threshold, records explicit authorization and leaves inactive budgets optional", t => {
  const p = fixture(t);
  const ledger = new UsageLedger(p.ledgerDb);
  ledger.setBudget(host, 100, accountId);
  ledger.close();
  const base = ["scripts/usage-ledger.mjs", "dispatch-check", "--db", p.ledgerDb, "--board-root", p.root,
    "--host", host, "--account-id", accountId, "--remaining-usd", "100"];
  const first = spawnSync(process.execPath, base, { encoding: "utf8" });
  assert.equal(first.status, 2);
  assert.equal(JSON.parse(first.stdout).confirmationRequired, true);
  const next = spawnSync(process.execPath, [...base, "--dispatch-id", "fixture-dispatch", "--approval-reference", "explicit approval",
    "--approval-max-usd", "100", "--allow-unknown"], { encoding: "utf8" });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(next.stdout).authorizationRecorded, true);
  const audit = new UsageLedger(p.ledgerDb);
  try { assert.equal(audit.db.prepare("SELECT COUNT(*) AS count FROM ledger_settings WHERE key LIKE 'dispatch-approval:%'").get().count, 1); }
  finally { audit.close(); }
  const continuation = spawnSync(process.execPath, [...base, "--continuing"], { encoding: "utf8" });
  assert.equal(continuation.status, 0);
  assert.equal(JSON.parse(continuation.stdout).confirmationRequired, false);
  updateStandaloneBinding(standaloneBindingsPath(p.ledgerDb), { host, sessionId: "actual-thread", accountId, state: "start" });
  const selected = spawnSync(process.execPath, [...base, "--session-id", "actual-thread"], { encoding: "utf8" });
  assert.equal(selected.status, 2);
  const conflicting = spawnSync(process.execPath, [...base.slice(0, -4), "--account-id", "account-b", "--remaining-usd", "100",
    "--session-id", "actual-thread"], { encoding: "utf8" });
  assert.equal(conflicting.status, 0);
  assert.equal(JSON.parse(conflicting.stdout).evaluations[0].controlStatus, "unknown_account");
});
