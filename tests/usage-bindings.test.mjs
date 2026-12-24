import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { UsageLedger } from "../scripts/lib/usage-ledger.mjs";
import { bindingLine, createUsageResolver, loadUsageBindings, standaloneBindingsPath,
  summarizeTaskUsage, updateStandaloneBinding } from "../scripts/lib/usage-bindings.mjs";

const require = createRequire(import.meta.url);
let sqliteAvailable = true;
try { require("node:sqlite"); } catch { sqliteAvailable = false; }
const before = "2026-11-30T15:59:59.999Z";
const boundary = "2026-11-30T16:00:00.000Z";
const after = "2026-11-30T16:01:00.000Z";
const startedAt = "2026-11-30T15:30:00.000Z";
const binding = (changes = {}) => ({ classification: "task", workspaceKey: "demo--abc", taskId: "PLAN-P01:A",
  claim: "claim-a", attemptStartedAt: startedAt, registrationId: "registration-a", host: "claude", sessionId: "session-a",
  accountId: "account-a", accountClass: "enterprise", startedAt, endedAt: null, ...changes });
const request = (id, changes = {}) => ({ id, aliases: [id], host: "claude", sessionId: "session-a", timestamp: before,
  model: "claude-sonnet-5-5", provider: "anthropic", serviceTier: "standard", speed: "standard", inferenceGeo: "global",
  quality: { status: "known", reasons: [] }, usage: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 10,
    cacheCreationInputTokens: 0, cacheCreation5mInputTokens: 0, cacheCreation1hInputTokens: 0 }, ...changes });

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aget-bind-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("half-open task intervals isolate accounts, hosts, child identity and unregistered history", () => {
  const resolver = createUsageResolver([
    binding({ endedAt: boundary }),
    binding({ startedAt: boundary, accountId: "account-b", accountClass: "unknown" }),
    binding({ registrationId: "child-reg", sessionId: "agent-a", endedAt: boundary }),
    binding({ host: "codex", sessionId: "session-a", registrationId: "codex-reg", accountId: "account-c" }),
  ]);
  const parent = resolver(request("p"));
  const child = resolver(request("c", { agentId: "agent-a" }));
  assert.equal(parent.claimKey, child.claimKey);
  assert.equal(child.accountId, "account-a");
  assert.equal(resolver(request("s", { timestamp: boundary })).accountId, "account-b");
  assert.equal(resolver(request("late-child", { agentId: "agent-a", timestamp: after })).classification, "unattributed");
  assert.equal(resolver(request("different-host", { host: "codex", sessionId: "child-thread", parentSessionId: "session-a" })).accountId, "account-c");
  assert.equal(resolver(request("legacy", { sessionId: "unknown-thread" })).classification, "unattributed");
  assert.equal(resolver(request("missing-time", { timestamp: null })).classification, "unattributed");
  assert.equal(resolver(request("account-conflict", { accountId: "new-account" })).accountAttributionConflict, true);
  const ambiguous = createUsageResolver([binding(), binding({ claim: "other", accountId: "account-c" })])(request("ambiguous"));
  assert.equal(ambiguous.classification, "unattributed");
  assert.equal(ambiguous.accountId, null);
  assert.equal(ambiguous.accountAttributionConflict, true);
  const sameAccount = createUsageResolver([binding(), binding({ claim: "other" })])(request("same-account"));
  assert.equal(sameAccount.classification, "unattributed");
  assert.equal(sameAccount.accountId, "account-a");
});

test("standalone usage requires an explicit interval, with repeated starts and account changes retained", t => {
  const file = standaloneBindingsPath(path.join(temporary(t), "ledger.sqlite"));
  const input = { host: "claude", sessionId: "solo-thread", accountId: "account-a", state: "start" };
  assert.equal(updateStandaloneBinding(file, input, startedAt).signal, "UNPLANNED_BINDING_STARTED");
  assert.equal(updateStandaloneBinding(file, input, before).signal, "UNPLANNED_BINDING_UNCHANGED");
  updateStandaloneBinding(file, { ...input, accountId: "account-b" }, boundary);
  updateStandaloneBinding(file, { ...input, state: "end" }, after);
  const { bindings, issues } = loadUsageBindings({ standaloneFile: file });
  assert.equal(issues.invalidStandalone, false);
  assert.equal(bindings.length, 2);
  const resolve = createUsageResolver(bindings);
  const solo = time => resolve(request("solo", { sessionId: "solo-thread", timestamp: time }));
  assert.equal(solo(before).classification, "unplanned");
  assert.equal(solo(before).accountId, "account-a");
  assert.equal(solo(boundary).accountId, "account-b");
  assert.equal(solo(after).classification, "unattributed");
});

test("read-only board loading preserves legacy bytes and reports malformed interval metadata", t => {
  const root = temporary(t);
  const original = "- Handover-Type: plan-board\r\n- Plan-ID: OLD\r\n";
  const old = path.join(root, "old.md");
  fs.writeFileSync(old, original);
  const board = "- Handover-Type: plan-board\n- Plan-ID: PLAN-P01\n<!-- START-PLAN:PROGRESS:A:BEGIN -->\n" +
    bindingLine([binding()]) + "\n<!-- START-PLAN:PROGRESS:A:END -->\n";
  fs.writeFileSync(path.join(root, "current.md"), board);
  fs.writeFileSync(path.join(root, "invalid.md"), board.replace(bindingLine([binding()]), "- Usage-Bindings: malformed"));
  const found = loadUsageBindings({ boardRoot: root });
  assert.equal(found.bindings.length, 1);
  assert.equal(found.issues.invalidBoards, 1);
  assert.equal(fs.readFileSync(old, "utf8"), original);
  assert.equal(loadUsageBindings({ boardRoot: path.join(root, "absent") }).issues.boardRootUnavailable, true);
});

test("ledger task partitions reconcile across Taipei months and isolated accounts without counting child copies", {
  skip: sqliteAvailable ? false : "node:sqlite requires Node 22.13+",
}, t => {
  const root = temporary(t);
  const db = path.join(root, "fixture.sqlite");
  const boardRoot = path.join(root, "boards");
  fs.mkdirSync(boardRoot);
  const intervals = [binding({ endedAt: boundary }), binding({ startedAt: boundary, accountId: "account-b" }),
    binding({ sessionId: "agent-a", registrationId: "agent-reg", endedAt: boundary }),
    binding({ host: "codex", sessionId: "codex-parent", registrationId: "codex-reg", accountId: "account-a" })];
  fs.writeFileSync(path.join(boardRoot, "fixture.md"), "- Handover-Type: plan-board\n- Plan-ID: PLAN-P01\n" +
    "<!-- START-PLAN:PROGRESS:A:BEGIN -->\n" + bindingLine(intervals) + "\n<!-- START-PLAN:PROGRESS:A:END -->\n");
  updateStandaloneBinding(standaloneBindingsPath(db), { host: "claude", sessionId: "solo-thread", state: "start", accountId: "account-b" }, boundary);
  const resolve = createUsageResolver(loadUsageBindings({ boardRoot, standaloneFile: standaloneBindingsPath(db) }).bindings);
  const ledger = new UsageLedger(db, { resolveAccount: resolve });
  try {
    const child = request("child-request", { agentId: "agent-a" });
    const codex = request("codex-child", { host: "codex", provider: "openai", model: "gpt-6.2-sol", sessionId: "codex-child-thread",
      parentSessionId: "codex-parent", timestamp: boundary,
      usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 5, totalTokens: 110 } });
    ledger.importUsage({ records: [request("parent-request"), child,
      request("switched", { timestamp: boundary }), request("standalone", { sessionId: "solo-thread", timestamp: after }),
      request("unattributed", { sessionId: "unknown-thread", timestamp: after, model: "unknown-model" }),
      request("conflict", { timestamp: after, accountId: "account-a" }), codex] });
    ledger.importUsage({ records: [child] });
    for (const month of ["2026-11", "2026-12"]) {
      const hosts = ledger.monthlySummary(month).hosts;
      const groups = summarizeTaskUsage(ledger.listRecords({ month }), resolve);
      for (const host of ["claude", "codex"]) for (const [id, account] of Object.entries(hosts[host].accounts)) {
        const selected = groups.filter(group => group.host === host && (group.accountId ?? "unknown") === id);
        assert.equal(selected.reduce((sum, group) => sum + group.requests, 0), account.requests);
        assert.equal(selected.reduce((sum, group) => sum + group.pricedRequests, 0), account.pricedRequests);
        assert.equal(selected.reduce((sum, group) => sum + group.unknownRequests, 0), account.unknownRequests);
        const priced = selected.filter(group => group.knownEquivalentUsd !== null);
        assert.ok(Math.abs(priced.reduce((sum, group) => sum + group.knownEquivalentUsd, 0) - (account.knownEquivalentUsd ?? 0)) < 1e-10);
      }
    }
    assert.equal(ledger.monthlySummary("2026-11").hosts.claude.accounts["account-a"].requests, 2);
    const december = summarizeTaskUsage(ledger.listRecords({ month: "2026-12" }), resolve);
    assert.ok(december.some(group => group.classification === "unplanned" && group.accountId === "account-b"));
    assert.ok(december.some(group => group.classification === "unattributed" && group.accountId === null && group.requests === 2));
  } finally { ledger.close(); }
  const result = spawnSync(process.execPath, ["scripts/usage-ledger.mjs", "summary", "--db", db, "--board-root", boardRoot,
    "--month", "2026-12"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.hosts.claude.accounts["account-b"].requests, 2);
  assert.ok(summary.taskAttribution.groups.some(group => group.classification === "unplanned"));
  assert.doesNotMatch(result.stdout, /solo-thread|child-request|session-a|codex-child-thread/);
});
