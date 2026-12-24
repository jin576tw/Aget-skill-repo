import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { UsageLedger, defaultLedgerPath } from "../scripts/lib/usage-ledger.mjs";
import { syncUsage, nativeRateWindows, syncStatus } from "../scripts/lib/usage-sync.mjs";
import { createUsageResolver, updateStandaloneBinding, standaloneBindingsPath } from "../scripts/lib/usage-bindings.mjs";

const at = str => new Date(str);
const month = "2026-12";
const date = "2026-12-10T00:00:00.000Z";
const before = "2026-12-09T00:00:00.000Z";
const root = fileURLToPath(new URL("..", import.meta.url));

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aget-sync-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
function write(home, relative, rows, append = false) {
  const file = path.join(home, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs[append ? "appendFileSync" : "writeFileSync"](file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  return file;
}
const claude = (id, output = 10) => ({
  type: "assistant", timestamp: date, sessionId: "claude-session", requestId: id,
  message: { id, model: "claude-sonnet-5-5", ignored: "omit-fixture-content", usage: {
    input_tokens: 100, output_tokens: output, cache_read_input_tokens: 20,
    cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
    service_tier: "standard", speed: "standard", inference_geo: "global",
  } },
});
const counters = { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10,
  reasoning_output_tokens: 0, total_tokens: 110 };
const codexMeta = { type: "session_meta", timestamp: before, payload: {
  id: "codex-session", model_provider: "openai",
} };
const context = { type: "turn_context", timestamp: before, payload: { model: "gpt-6.2-sol", effort: "medium" } };
const token = { type: "event_msg", timestamp: date, payload: { type: "token_count", info: {
  total_token_usage: counters, last_token_usage: counters,
} } };
const rate = { type: "event_msg", timestamp: date, payload: {
  type: "token_count", info: null, rate_limits: { plan_type: "plus",
    primary: { used_percent: 25, window_minutes: 300, resets_at: 1796875200, extra: "omit-fixture-content" },
    secondary: { used_percent: 50, window_minutes: 10080, resets_at: null },
  },
} };
function runCli(home, args) {
  const result = spawnSync(process.execPath, [path.join(root, "scripts/usage-ledger.mjs"), ...args, "--home", home],
    { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, MEMORY_VAULT: "" } });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("incremental sync reuses sanitized sources, reconciles changed duplicates and retains disappeared records", async t => {
  let ledger;
  t.after(() => ledger?.close());
  const home = tempHome(t);
  const source = ".claude/projects/example/one.jsonl";
  const other = ".claude/projects/example/two.jsonl";
  write(home, source, [claude("one")]);
  write(home, other, [claude("one")]);
  write(home, ".codex/sessions/rollout-codex-session.jsonl", [codexMeta, context, token, rate]);
  ledger = new UsageLedger(defaultLedgerPath(home));
  const first = await syncUsage(ledger, home, { now: at("2026-12-10T01:00:00Z") });
  assert.equal(first.fullReconcile, true);
  assert.equal(first.parsedSources, 3);
  assert.equal(ledger.listRecords().length, 2);
  const cacheRows = ledger.db.prepare("SELECT source_json FROM usage_parse_cache").all();
  assert.equal(cacheRows.some(row => row.source_json.includes("omit-fixture-content")), false);

  const again = await syncUsage(ledger, home, { now: at("2026-12-10T02:00:00Z") });
  assert.equal(again.fullReconcile, false);
  assert.equal(again.reusedSources, 3);
  assert.equal(again.recordsSeen, 0);
  write(home, source, [claude("one", 15), claude("two")], true);
  const update = await syncUsage(ledger, home, { now: at("2026-12-10T03:00:00Z") });
  assert.equal(update.parsedSources, 1);
  assert.equal(update.reusedSources, 2);
  assert.equal(ledger.listRecords().length, 3);
  assert.equal(ledger.listRecords().filter(record => record.host === "claude")
    .reduce((sum, record) => sum + record.usage.outputTokens, 0), 25);
  const normalized = ledger.listRecords();
  const reconcile = await syncUsage(ledger, home, { now: at("2026-12-11T01:00:00Z") });
  assert.equal(reconcile.fullReconcile, true);
  assert.equal(reconcile.parsedSources, 3);
  assert.deepEqual(ledger.listRecords(), normalized);

  fs.unlinkSync(path.join(home, source));
  const missing = await syncUsage(ledger, home, { now: at("2026-12-11T02:00:00Z") });
  assert.equal(missing.reusedSources, 2);
  assert.equal(ledger.listRecords().length, 3);
  assert.equal(ledger.monthlySummary(month).hosts.claude.coverage.missingSources, 1);
  const background = await syncUsage(ledger, home, { background: true, now: at("2026-12-11T02:01:00Z") });
  assert.equal(background.recordsSeen, 0);
  const throttled = await syncUsage(ledger, home, { background: true, now: at("2026-12-11T02:02:00Z") });
  assert.equal(throttled.skipped, "background_throttled");
});

test("native Codex rate windows are whitelisted and separate from equivalent and account budget", async t => {
  const home = tempHome(t);
  write(home, ".codex/sessions/rollout-codex-session.jsonl", [codexMeta, context, token, rate]);
  const file = defaultLedgerPath(home);
  const binding = { state: "start", host: "codex", sessionId: "codex-session", accountId: "account-one", accountClass: "plus" };
  updateStandaloneBinding(standaloneBindingsPath(file), binding, before);
  const ledger = new UsageLedger(file, { resolveAccount: createUsageResolver([]) });
  await syncUsage(ledger, home);
  ledger.setBudget("codex", 100, "account-one", "plus");
  ledger.setBudget("codex", 50, "account-two", "plus");
  const unknown = nativeRateWindows(ledger, createUsageResolver([]));
  assert.equal(unknown.unknown.planClass, "plus");
  assert.equal(unknown.unknown.windows[0].percentUsed, 25);
  ledger.close();

  const full = runCli(home, ["summary", "--month", month, "--host", "codex", "--account-id", "account-one"]);
  const selected = full.hosts.codex.selectedAccount;
  assert.equal(selected.budgetUsd, 100);
  assert.equal(selected.rateWindow.windows[0].percentUsed, 25);
  assert.equal(selected.rateWindow.windows[0].percentRemaining, 75);
  assert.equal(typeof selected.rateWindow.windows[0].resetsAt, "string");
  assert.equal(selected.rateWindow.planClass, "plus");
  assert.equal(selected.actualUsd, null);
  assert.notEqual(selected.knownEquivalentUsd, 25);
  assert.equal(full.hosts.codex.accounts["account-two"].rateWindow, null);
  assert.equal(JSON.stringify(full).includes("omit-fixture-content"), false);

  const dashboard = runCli(home, ["summary", "--dashboard", "--month", month, "--host", "codex", "--account-id", "account-one"]);
  assert.equal(dashboard.selectedAccount.budgetUsd, selected.budgetUsd);
  assert.equal(dashboard.selectedAccount.knownEquivalentUsd, selected.knownEquivalentUsd);
  assert.deepEqual(dashboard.selectedAccount.rateWindow, selected.rateWindow);
  assert.equal(Object.hasOwn(dashboard, "taskAttribution"), false);
  assert.equal(dashboard.bindingIssues.boardRootConfigured, false);
  const conflict = runCli(home, ["summary", "--dashboard", "--month", month, "--host", "codex", "--account-id", "account-two", "--session-id", "codex-session"]);
  assert.equal(conflict.selectedAccount, null);
});

test("initialized ledger hook queues deferred sync while preserving journal response", async t => {
  const home = tempHome(t);
  const source = ".claude/projects/example/one.jsonl";
  write(home, source, [claude("one")]);
  const db = defaultLedgerPath(home);
  const ledger = new UsageLedger(db);
  await syncUsage(ledger, home, { now: at("2026-12-10T01:00:00Z") });
  ledger.close();
  write(home, source, [claude("two")], true);
  const hook = spawnSync(process.execPath, [path.join(root, "hooks/record.mjs")], {
    input: JSON.stringify({ hook_event_name: "Stop", session_id: "claude-session", cwd: home }),
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home, MEMORY_VAULT: "" },
  });
  assert.equal(hook.status, 0, hook.stderr);
  assert.equal(JSON.parse(hook.stdout).systemMessage, "Memory 未更新：VAULT_NOT_CONFIGURED");
  let completed = false;
  for (let tries = 0; tries < 50; tries++) {
    await delay(200);
    const reader = new UsageLedger(db);
    completed = reader.listRecords().length === 2 && syncStatus(reader).lastSyncAt > "2026-12-10T01:00:00.000Z";
    reader.close();
    if (completed) break;
  }
  assert.equal(completed, true);
});

test("declared conflict suppresses incoming account identity", () => {
  const ledger = new UsageLedger(":memory:");
  const item = { id: "fixture-one", host: "claude", timestamp: date, accountId: "account-one", accountAttributionConflict: true };
  ledger.importUsage({ records: [item] });
  assert.equal(ledger.listRecords()[0].accountId, null);
  assert.equal(ledger.listRecords()[0].accountAttributionConflict, true);
  ledger.close();
});

const marker = (organizationUuid, timestamp, sessionId = "claude-session") => ({ type: "attachment", timestamp, sessionId,
  attachment: { type: "credential_org", organizationUuid } });
const reply = (id, timestamp, sessionId = "claude-session", extra = {}) => ({ ...claude(id), timestamp, sessionId, ...extra });
const COMPANY = "11111111-aaaa-4aaa-8aaa-111111111111", PERSONAL = "22222222-bbbb-4bbb-8bbb-222222222222";

test("switching Claude accounts on one machine attributes usage by paying organization", async t => {
  const home = tempHome(t);
  const day = n => `2026-12-${n}T00:00:00.000Z`;
  const projects = ".claude/projects/example/";
  write(home, projects + "company.jsonl", [marker(COMPANY, day(10), "company"), reply("c1", day(10), "company")]);
  write(home, projects + "personal.jsonl", [marker(PERSONAL, day(11), "personal"), reply("p1", day(11), "personal")]);
  // The marker changes inside a resumed session, and a child transcript carries its own marker.
  write(home, projects + "resumed.jsonl", [marker(COMPANY, day(12), "resumed"), reply("c2", day(12), "resumed"),
    marker(PERSONAL, day(13), "resumed"), reply("p2", day(13), "resumed")]);
  write(home, projects + "resumed/subagents/agent-child.jsonl", [marker(COMPANY, day(12), "resumed"),
    reply("c3", day(12), "resumed", { agentId: "child" })]);
  write(home, projects + "legacy.jsonl", [reply("u1", day(14), "legacy")]);
  // Copies of one request with contradicting markers stay unknown.
  write(home, projects + "copy-a.jsonl", [marker(COMPANY, day(15), "copy"), reply("x1", day(15), "copy")]);
  write(home, projects + "copy-b.jsonl", [marker(PERSONAL, day(15), "copy"), reply("x1", day(15), "copy")]);
  runCli(home, ["sync"]);
  const requests = () => {
    const { accounts } = runCli(home, ["summary", "--month", month]).hosts.claude;
    return Object.fromEntries(Object.entries(accounts).map(([id, item]) => [id, item.requests]));
  };
  assert.deepEqual(requests(), { unknown: 7 });
  assert.equal(runCli(home, ["bind-account", "--account-id", "company", "--session-id", "company"]).signal, "ACCOUNT_BOUND");
  assert.deepEqual(requests(), { company: 3, unknown: 4 });
  runCli(home, ["bind-account", "--account-id", "personal", "--session-id", "personal"]);
  runCli(home, ["sync", "--full"]);
  assert.deepEqual(requests(), { company: 3, personal: 2, unknown: 2 });

  runCli(home, ["set-budget", "--host", "claude", "--account-id", "company", "--usd", "0.0001"]);
  const cli = (args, env = {}) => {
    const result = spawnSync(process.execPath, [path.join(root, "scripts/usage-ledger.mjs"), ...args, "--home", home],
      { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, MEMORY_VAULT: "", CLAUDE_CODE_SESSION_ID: "", ...env } });
    return { status: result.status, output: JSON.parse(result.stdout) };
  };
  const check = (sessionId, ...args) => cli(["dispatch-check", "--host", "claude", "--remaining-usd", "1", ...args],
    { CLAUDE_CODE_SESSION_ID: sessionId });
  const company = check("company");
  assert.equal(company.status, 2);
  assert.equal(company.output.evaluations[0].accountId, "company");
  const personal = check("resumed");
  assert.equal(personal.status, 0);
  assert.equal(personal.output.evaluations[0].accountId, "personal");
  assert.equal(personal.output.evaluations[0].controlStatus, "inactive");
  assert.equal(check("legacy").output.evaluations[0].controlStatus, "unknown_account");
  // Naming another executor explicitly is allowed; contradicting a named session is not.
  assert.equal(check("personal", "--account-id", "company").output.evaluations[0].accountId, "company");
  assert.equal(check("", "--account-id", "company", "--session-id", "personal").output.evaluations[0].controlStatus, "unknown_account");
  assert.deepEqual(cli(["bind-account", "--account-id", "company", "--session-id", "legacy"]), { status: 1, output: { error: "ORGANIZATION_NOT_OBSERVED" } });

  updateStandaloneBinding(standaloneBindingsPath(defaultLedgerPath(home)), { state: "start", host: "claude",
    sessionId: "company", accountId: "personal" }, day(10));
  assert.deepEqual(requests(), { company: 2, personal: 2, unknown: 3 });
  const stored = fs.readFileSync(defaultLedgerPath(home)).toString("latin1");
  assert.equal(stored.includes(COMPANY) || stored.includes(PERSONAL), false);
});

test("an existing ledger gains organization evidence after the parser changes", async t => {
  const home = tempHome(t);
  const source = ".claude/projects/example/company.jsonl";
  const ledger = new UsageLedger(defaultLedgerPath(home));
  t.after(() => ledger.close());
  write(home, source, [reply("c1", date, "company")]);
  await syncUsage(ledger, home);
  write(home, source, [marker(COMPANY, before, "company"), reply("c1", date, "company")]);
  await syncUsage(ledger, home);
  assert.match(ledger.listRecords()[0].organizationKey, /^[0-9a-f]{64}$/);
});

test("ledger CLI falls back to the Node runtime recorded by setup when PATH provides an older one", t => {
  const home = tempHome(t);
  const old = (...args) => spawnSync(process.execPath, ["--no-experimental-sqlite", path.join(root, "scripts/usage-ledger.mjs"), ...args],
    { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, MEMORY_VAULT: "", AGET_LEDGER_RUNTIME: "" } });
  const unavailable = old("summary");
  assert.equal(unavailable.status, 1);
  assert.match(unavailable.stdout, /LEDGER_SQLITE_UNAVAILABLE/);
  const record = node => write(home, ".aget/installation.json", [{ node }]);
  record(path.join(home, "removed-node"));
  assert.equal(old("summary").status, 1);
  record(process.execPath);
  const summary = old("summary", "--host", "claude", "--dashboard");
  assert.equal(summary.status, 0, summary.stderr);
  assert.equal(JSON.parse(summary.stdout).host.budgetUsd, null);
  assert.equal(old("invalid-command").status, 1);
});
