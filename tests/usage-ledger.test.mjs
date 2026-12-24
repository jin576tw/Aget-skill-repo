import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { UsageLedger, ledgerMonth } from "../scripts/lib/usage-ledger.mjs";
import { PRICE_CATALOG, priceUsage } from "../scripts/lib/usage-pricing.mjs";

const run = promisify(execFile);
const require = createRequire(import.meta.url);
let sqliteAvailable = true;
try { require("node:sqlite"); } catch { sqliteAvailable = false; }
const sqliteTest = (name, fn) => test(name, { skip: sqliteAvailable ? false : "node:sqlite requires Node 22.13+" }, fn);
const date = "2026-12-20T00:00:00.000Z";
const nextDate = "2026-12-21T00:00:00.000Z";
const known = { status: "known", reasons: [] };
const closeEnough = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} differs from ${expected}`);

function claude(id, changes = {}) {
  return {
    id, aliases: [id], host: "claude", provider: "anthropic", timestamp: date,
    model: "claude-sonnet-5-5", serviceTier: "standard", speed: "standard", inferenceGeo: "global", quality: known,
    usage: { inputTokens: 1000, cachedInputTokens: 6000, outputTokens: 300,
      cacheCreationInputTokens: 3000, cacheCreation5mInputTokens: 2000, cacheCreation1hInputTokens: 1000 },
    ...changes,
  };
}

function codex(id, changes = {}) {
  const usage = { inputTokens: 10000, cachedInputTokens: 9000, outputTokens: 1000,
    reasoningOutputTokens: 500, totalTokens: 11000 };
  return {
    id, aliases: [id], host: "codex", provider: "openai", timestamp: date,
    model: "gpt-6.2-sol", quality: known, usage, observed: { cumulative: usage, last: usage }, ...changes,
  };
}

const source = (id, host, changes = {}) => ({ id, host, format: "model_context", usageSnapshots: 1,
  invalidLines: 0, error: null, ...changes });
const collection = (records, sources = []) => ({ records, coverage: { sources } });

function temporary(t, beforeRemove = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aget-ledger-test-"));
  t.after(() => {
    beforeRemove();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("pricing uses documented Claude TTL, cache price change, fast speed, geography and Haiku context", () => {
  const base = claude("a");
  closeEnough(priceUsage(base).equivalentUsd, (1000 * 2 + 6000 * .1 + 2000 * 2.5 + 1000 * 4 + 300 * 10) / 1e6);
  const before = priceUsage({ ...base, timestamp: "2026-10-06T23:59:59Z" });
  closeEnough(before.equivalentUsd, (1000 * 2 + 6000 * .2 + 2000 * 2.5 + 1000 * 4 + 300 * 10) / 1e6);
  assert.notEqual(before.priceVersionId, priceUsage(base).priceVersionId);
  assert.equal(priceUsage({ ...base, timestamp: "2026-10-07T12:00:00Z" }).equivalentUsd, null);
  const opus = claude("opus", { model: "claude-opus-5-5", speed: "fast", inferenceGeo: "us" });
  closeEnough(priceUsage(opus).equivalentUsd, (1000 * 4 + 6000 * .2 + 2000 * 5 + 1000 * 8 + 300 * 20) * 2 * 1.1 / 1e6);
  const haiku = claude("haiku", { model: "claude-haiku-5-5", usage: { ...base.usage, inputTokens: 91000 } });
  closeEnough(priceUsage(haiku).equivalentUsd, (91000 * .1 + 6000 * .01 + 2000 * .125 + 1000 * .2 + 300 * .5) / 1e6);
  closeEnough(priceUsage({ ...haiku, usage: { ...haiku.usage, inputTokens: 91001 } }).equivalentUsd,
    (91001 * .1 + 6000 * .01 + 2000 * .125 + 1000 * .2 + 300 * .5) * 5 / 1e6);
  assert.equal(priceUsage({ ...base, usage: { ...base.usage, cacheCreation5mInputTokens: null } }).equivalentUsd, null);
  assert.equal(priceUsage({ ...base, speed: null }).equivalentUsd, null);
});

test("Codex rates count cached input and reasoning once, apply long context and preserve promotion gaps", () => {
  const base = codex("a");
  closeEnough(priceUsage(base).equivalentUsd, (1000 * 2 + 9000 * .1 + 1000 * 10) / 1e6);
  const long = { ...base, usage: { ...base.usage, inputTokens: 272001, cachedInputTokens: 270000 } };
  closeEnough(priceUsage(long).equivalentUsd, ((2001 * 2 + 270000 * .1) * 2 + 1000 * 10 * 1.5) / 1e6);
  const promo = { ...base, model: "gpt-5.6-sol", timestamp: "2026-09-01T00:00:00Z" };
  closeEnough(priceUsage(promo).equivalentUsd, (1000 * 4 + 9000 * .4 + 1000 * 20) / 1e6);
  const listPrice = priceUsage({ ...promo, timestamp: "2026-12-23T00:00:00Z" });
  closeEnough(listPrice.equivalentUsd, (1000 * 5 + 9000 * .5 + 1000 * 30) / 1e6);
  assert.equal(priceUsage({ ...promo, timestamp: "2026-11-23T00:00:00Z" }).equivalentUsd, null);
  assert.equal(priceUsage({ ...base, model: "unknown-model" }).equivalentUsd, null);
  assert.equal(priceUsage({ ...base, quality: { status: "unknown", reasons: ["missing_model"] } }).equivalentUsd, null);
});

sqliteTest("zero-token rows without a model are not counted as unknown usage", t => {
  let ledger;
  const file = path.join(temporary(t, () => ledger?.close()), "ledger.sqlite");
  ledger = new UsageLedger(file);
  const zero = Object.fromEntries(Object.keys(claude("x").usage).map(key => [key, 0]));
  const blank = claude("blank", { model: null, serviceTier: null, inferenceGeo: null, usage: zero,
    quality: { status: "unknown", reasons: ["missing_model"] } });
  ledger.importUsage(collection([claude("real"), blank], [source("s", "claude")]));
  const summary = ledger.monthlySummary("2026-12").hosts.claude;
  assert.equal(summary.requests, 1);
  assert.equal(summary.unknownRequests, 0);
  assert.equal(summary.unknownAccountRequests, 1);
});

test("Taipei billing month crosses exactly at 16:00 UTC", () => {
  assert.equal(ledgerMonth("2026-11-30T15:59:59.999Z"), "2026-11");
  assert.equal(ledgerMonth("2026-11-30T16:00:00.000Z"), "2026-12");
  assert.equal(ledgerMonth(null), null);
});

sqliteTest("SQLite ledger deduplicates, bridges aliases, preserves source loss and suppresses verified fork copies", t => {
  let first;
  let ledger;
  const file = path.join(temporary(t, () => { first?.close(); ledger?.close(); }), "ledger.sqlite");
  first = new UsageLedger(file);
  const a = claude("request-a", { aliases: ["request-a"] });
  const b = claude("message-a", { aliases: ["message-a"] });
  const c = codex("fork-copy");
  const sourceA = source("source-a", "claude");
  const sourceB = source("source-b", "codex");
  first.importUsage(collection([a, b, c], [sourceA, sourceB]), { scanStartedAt: date, completeHosts: ["claude", "codex"] });
  assert.equal(first.listRecords().length, 3);
  first.importUsage(collection([claude("message-a", { aliases: ["request-a", "message-a"] })], [sourceA]),
    { scanStartedAt: nextDate, completeHosts: ["claude", "codex"] });
  assert.equal(first.listRecords().length, 2);
  assert.equal(first.monthlySummary("2026-12").hosts.codex.coverage.missingSources, 1);
  assert.equal(first.monthlySummary("2026-12").hosts.codex.knownEquivalentUsd, priceUsage(c).equivalentUsd);
  first.close();
  first = null;

  ledger = new UsageLedger(file);
  const excludedSource = source("source-b", "codex", { excludedRecordIds: ["fork-copy"] });
  ledger.importUsage(collection([a, c], [sourceA, excludedSource]), { scanStartedAt: "2026-12-22T00:00:00Z" });
  ledger.importUsage(collection([c], [sourceB]), { scanStartedAt: "2026-12-23T00:00:00Z" });
  assert.equal(ledger.listRecords().length, 1);
  assert.equal(ledger.listRecords({ includeExcluded: true }).length, 2);
  assert.equal(ledger.monthlySummary("2026-12").hosts.codex.excludedRequests, 1);
  assert.equal(ledger.monthlySummary("2026-12").hosts.codex.knownEquivalentUsd, null);
  const aliases = ledger.listRecords()[0].aliases;
  assert.deepEqual(aliases, ["message-a", "request-a"]);
});

sqliteTest("monthly totals separate provider and account budgets and never substitute zero for unknown", t => {
  const ledger = new UsageLedger(":memory:");
  t.after(() => ledger.close());
  const a = claude("a", { timestamp: "2026-11-30T16:00:00Z" });
  const b = codex("b");
  const c = codex("c", { timestamp: "2026-11-30T15:59:59Z" });
  const unknown = codex("unknown", { model: "unknown-model" });
  const unassigned = claude("unassigned", { timestamp: null });
  ledger.importUsage(collection([a, b, c, unknown, unassigned], [source("a", "claude"), source("b", "codex")]),
    { scanStartedAt: nextDate, completeHosts: ["claude", "codex"] });
  const summary = ledger.monthlySummary("2026-12");
  assert.equal(summary.hosts.claude.budgetUsd, null);
  assert.equal(summary.hosts.codex.budgetUsd, null);
  assert.equal(summary.hosts.claude.unknownMonthRequests, 1);
  assert.equal(summary.hosts.claude.equivalentUsd, null);
  assert.equal(summary.hosts.codex.equivalentUsd, null);
  assert.equal(summary.hosts.codex.unknownRequests, 1);
  assert.equal(summary.hosts.codex.unknownReasons.price_unavailable, 1);
  assert.equal(summary.hosts.claude.actualUsd, null);
  assert.equal(summary.hosts.codex.actualUsd, null);
  closeEnough(summary.combined.knownEquivalentUsd, priceUsage(a).equivalentUsd + priceUsage(b).equivalentUsd);
  assert.equal(summary.combined.equivalentUsd, null);
  assert.equal(summary.combined.budgetUsd, undefined);
  closeEnough(ledger.monthlySummary("2026-11").hosts.codex.equivalentUsd, priceUsage(c).equivalentUsd);
  assert.deepEqual(ledger.listMonths(), ["2026-11", "2026-12"]);
  assert.equal(ledger.monthlySummary("2026-12").hosts.claude.budgetUsd, null);
  ledger.setBudget("claude", 125, "work", "enterprise");
  assert.equal(ledger.getBudget("claude", "work"), 125);
  assert.equal(ledger.getBudget("claude", "personal"), null);
  ledger.setBudget("claude", null, "work");
  assert.equal(ledger.getBudget("claude", "work"), null);
});

sqliteTest("pricing catalog versions survive repricing of retained historical observations", t => {
  let first;
  let ledger;
  const file = path.join(temporary(t, () => { first?.close(); ledger?.close(); }), "ledger.sqlite");
  first = new UsageLedger(file);
  const record = codex("a");
  first.importUsage(collection([record]));
  const previous = first.listRecords()[0];
  const versionCount = first.db.prepare("SELECT COUNT(*) AS count FROM price_versions").get().count;
  first.close();
  first = null;
  const revised = PRICE_CATALOG.map(price => price.model === record.model ? { ...price, output: 12 } : price);
  ledger = new UsageLedger(file, { catalog: revised });
  const current = ledger.listRecords()[0];
  assert.notEqual(current.priceVersionId, previous.priceVersionId);
  closeEnough(current.equivalentUsd, previous.equivalentUsd + .002);
  assert.equal(ledger.db.prepare("SELECT COUNT(*) AS count FROM price_versions").get().count, versionCount + 1);
  assert.ok(ledger.db.prepare("SELECT id FROM price_versions WHERE id=?").get(previous.priceVersionId));
});

sqliteTest("failed writes roll back and later valid scans remain retryable", t => {
  const ledger = new UsageLedger(":memory:");
  t.after(() => ledger.close());
  assert.throws(() => ledger.importUsage(collection([claude("a")], [source("bad", "not-a-host")])), /INVALID_HOST/);
  assert.equal(ledger.listRecords().length, 0);
  ledger.importUsage(collection([claude("a")], [source("good", "claude")]));
  assert.equal(ledger.listRecords().length, 1);
  assert.throws(() => ledger.importUsage(collection([codex("cross", { aliases: ["a"] })])), /CROSS_HOST_ALIAS_CONFLICT/);
  assert.equal(ledger.listRecords().length, 1);
});

sqliteTest("parallel processes deduplicate and a terminated transaction leaves no partial row", async t => {
  let ledger;
  const file = path.join(temporary(t, () => ledger?.close()), "ledger.sqlite");
  const importCode = `import { UsageLedger } from './scripts/lib/usage-ledger.mjs';
    const ledger = new UsageLedger(process.argv[1]);
    ledger.importUsage(JSON.parse(process.argv[2])); ledger.close();`;
  const invoke = payload => run(process.execPath, ["--input-type=module", "-e", importCode, file, JSON.stringify(payload)],
    { cwd: new URL("..", import.meta.url) });
  await Promise.all([invoke(collection([claude("shared"), codex("first")])), invoke(collection([claude("shared"), codex("second")]))]);
  const crashCode = `import { UsageLedger } from './scripts/lib/usage-ledger.mjs';
    const ledger = new UsageLedger(process.argv[1]);
    ledger.transaction(() => { ledger.saveSetting('partial-write', true); process.exit(17); });`;
  await assert.rejects(run(process.execPath, ["--input-type=module", "-e", crashCode, file],
    { cwd: new URL("..", import.meta.url) }), { code: 17 });
  ledger = new UsageLedger(file);
  assert.equal(ledger.listRecords().length, 3);
  assert.equal(ledger.setting("partial-write"), null);
  ledger.importUsage(collection([codex("second"), claude("shared")]));
  assert.equal(ledger.listRecords().length, 3);
});

sqliteTest("JSON CLI does not expose request identifiers and reports separate account budget status", async t => {
  const dir = temporary(t);
  const file = path.join(dir, "ledger.sqlite");
  const ledger = new UsageLedger(file);
  ledger.importUsage(collection([claude("fixture-private-record")], [source("fixture-private-source", "claude")]),
    { scanStartedAt: nextDate, completeHosts: ["claude"] });
  ledger.close();
  const invoke = args => run(process.execPath, ["scripts/usage-ledger.mjs", ...args, "--db", file, "--month", "2026-12"],
    { cwd: new URL("..", import.meta.url) });
  const { stdout } = await invoke(["set-budget", "--host", "claude", "--account-id", "work", "--account-class", "enterprise", "--usd", "120"]);
  const summary = JSON.parse(stdout);
  assert.equal(summary.hosts.claude.selectedAccount.budgetUsd, 120);
  assert.equal(summary.hosts.claude.selectedAccount.knownEquivalentUsd, null);
  assert.equal(summary.hosts.claude.accounts.unknown.requests, 1);
  assert.equal(summary.hosts.codex.budgetUsd, null);
  assert.doesNotMatch(stdout, /fixture-private/);
  const unknown = JSON.parse((await invoke(["summary"])).stdout);
  assert.equal(unknown.hosts.claude.budgetUsd, null);
  assert.equal(unknown.hosts.claude.accounts.work.budgetUsd, 120);
  assert.equal(JSON.parse((await invoke(["summary", "--host", "claude", "--account-id", "work"])).stdout).hosts.claude.selectedAccount.budgetUsd, 120);
  await assert.rejects(invoke(["set-budget", "--host", "claude", "--account-class", "enterprise", "--usd", "120"]), { code: 1 });
});


sqliteTest("account aliases isolate same-class accounts, cross-host budgets and unknown usage across reopen", t => {
  let ledger;
  const file = path.join(temporary(t, () => ledger?.close()), "ledger.sqlite");
  ledger = new UsageLedger(file);
  const a = claude("a", { accountId: "work", accountClass: "enterprise" });
  const b = claude("b", { accountId: "personal", accountClass: "enterprise" });
  const c = codex("c", { accountId: "work", accountClass: "enterprise" });
  const unknown = claude("unknown", { accountClass: "enterprise" });
  const prior = claude("prior", { accountId: "personal", timestamp: "2026-11-30T15:59:59Z" });
  ledger.importUsage(collection([a, b, c, prior, unknown], [source("s1", "claude"), source("s2", "codex")]),
    { completeHosts: ["claude", "codex"] });
  ledger.saveSetting("budget:claude:enterprise", { usd: 100 });
  assert.equal(ledger.getBudget("claude", "enterprise"), null);
  assert.equal(ledger.monthlySummary("2026-12").hosts.claude.accounts.work.budgetUsd, null);
  ledger.setBudget("claude", 100, "work", "enterprise");
  ledger.setBudget("claude", 75, "personal", "enterprise");
  ledger.setBudget("codex", 50, "work", "enterprise");
  ledger.setBudget("claude", 80, "personal");
  ledger.close();
  ledger = new UsageLedger(file);
  const summary = ledger.monthlySummary("2026-12", { accountIds: { claude: "work", codex: "work" } });
  const claudeSummary = summary.hosts.claude;
  assert.equal(claudeSummary.accounts.work.budgetUsd, 100);
  assert.equal(claudeSummary.accounts.personal.budgetUsd, 80);
  assert.equal(claudeSummary.accounts.personal.accountClass, "enterprise");
  assert.equal(summary.hosts.codex.accounts.work.budgetUsd, 50);
  assert.equal(claudeSummary.accounts.unknown.budgetUsd, null);
  assert.equal(claudeSummary.accounts.unknown.requests, 1);
  assert.equal(claudeSummary.unknownAccountRequests, 1);
  assert.equal(claudeSummary.accounts.work.budgetRatio, null);
  closeEnough(claudeSummary.accounts.work.knownEquivalentUsd, priceUsage(a).equivalentUsd);
  closeEnough(claudeSummary.accounts.personal.knownEquivalentUsd, priceUsage(b).equivalentUsd);
  closeEnough(claudeSummary.accounts.unknown.knownEquivalentUsd, priceUsage(unknown).equivalentUsd);
  closeEnough(summary.hosts.codex.accounts.work.budgetRatio, priceUsage(c).equivalentUsd / 50);
  assert.equal(claudeSummary.selectedAccount.accountId, "work");
  closeEnough(Object.values(claudeSummary.accounts).reduce((sum, account) => sum + account.knownEquivalentUsd, 0),
    claudeSummary.knownEquivalentUsd);
  closeEnough(ledger.monthlySummary("2026-11").hosts.claude.accounts.personal.equivalentUsd, priceUsage(prior).equivalentUsd);
  ledger.setBudget("claude", null, "work");
  assert.equal(ledger.monthlySummary("2026-12").hosts.claude.accounts.work.budgetStatus, "inactive");
  assert.equal(ledger.getBudget("codex", "work"), 50);
  assert.throws(() => ledger.setBudget("claude", 10, "unknown"), /INVALID_ACCOUNT_ID/);
});

sqliteTest("query-time attribution can change without replacing raw evidence and conflicts stay unknown", t => {
  let assignment = { accountId: "work", accountClass: "enterprise" };
  const ledger = new UsageLedger(":memory:", { resolveAccount: record => record.sessionId === "bound" ? assignment : null });
  t.after(() => ledger.close());
  const records = [
    claude("observed", { accountId: "work", sessionId: "bound" }),
    claude("derived", { sessionId: "bound" }),
    claude("conflict", { accountId: "work" }),
  ];
  ledger.importUsage(collection(records));
  ledger.importUsage(collection([claude("conflict", { accountId: "personal" })]));
  ledger.importUsage(collection([claude("conflict"), claude("observed", { sessionId: "bound" })]));
  const byId = () => Object.fromEntries(ledger.listRecords().map(record => [record.id, record]));
  assert.equal(byId().conflict.accountId, null);
  assert.equal(byId().conflict.accountAttributionConflict, true);
  assert.equal(byId().observed.accountId, "work");
  assert.equal(byId().derived.accountId, "work");
  assignment = { accountId: "personal", accountClass: "enterprise" };
  assert.equal(byId().observed.accountId, null);
  assert.equal(byId().derived.accountId, "personal");
  assert.equal(ledger.monthlySummary("2026-12").hosts.claude.accounts.unknown.requests, 2);
  assignment = null;
  assert.equal(byId().observed.accountId, "work");
  assert.equal(byId().derived.accountId, null);
  assert.equal(byId().conflict.accountId, null);
});

sqliteTest("historical legacy coverage does not invalidate another month", t => {
  const ledger = new UsageLedger(":memory:");
  t.after(() => ledger.close());
  const older = "2026-11-12T00:00:00Z";
  ledger.importUsage(collection([], [
    source("archive", "codex"),
    source("legacy", "codex", { format: "legacy_model_missing", usageRange: [older, older] }),
  ]), { scanStartedAt: date, completeHosts: ["codex"] });
  ledger.importUsage(collection([codex("current")], [source("current", "codex")]),
    { scanStartedAt: nextDate, completeHosts: ["codex"] });
  const current = ledger.monthlySummary("2026-12").hosts.codex;
  assert.equal(current.coverage.missingSources, 2);
  assert.equal(current.incompleteCoverage, false);
  assert.equal(current.equivalentUsd, current.knownEquivalentUsd);
  assert.equal(ledger.monthlySummary("2026-11").hosts.codex.incompleteCoverage, true);
});
