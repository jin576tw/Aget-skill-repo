import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectUsage, discoverUsageFiles } from "../scripts/lib/usage-meter.mjs";

const at = second => new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString();
const counters = (input, cached, output, reasoning = 0) => ({
  input_tokens: input, cached_input_tokens: cached, output_tokens: output,
  reasoning_output_tokens: reasoning, total_tokens: input + output,
});
const meta = (id, second, parent) => ({
  type: "session_meta", timestamp: at(second),
  payload: { id, model_provider: "openai", forked_from_id: parent, parent_thread_id: parent },
});
const context = (second, model, effort = "medium") => ({
  type: "turn_context", timestamp: at(second), payload: { model, effort },
});
const token = (second, total, last) => ({
  type: "event_msg", timestamp: at(second),
  payload: { type: "token_count", info: { total_token_usage: total, last_token_usage: last } },
});
const claude = (second, output, options = {}) => ({
  type: "assistant", timestamp: at(second), sessionId: options.sessionId ?? "parent",
  requestId: options.requestId === null ? undefined : options.requestId ?? "request-one",
  agentId: options.agentId,
  message: {
    id: options.messageId === null ? undefined : options.messageId ?? "message-one",
    model: options.model ?? "claude-sonnet-example",
    usage: {
      input_tokens: 10, output_tokens: output, cache_read_input_tokens: 3,
      cache_creation_input_tokens: 10,
      cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 },
      service_tier: "standard", inference_geo: "global", ...options.usage,
    },
  },
});
function fixtures(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aget-meter-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return (name, rows) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n") + "\n");
    return file;
  };
}
const byHost = (result, host) => result.records.filter(record => record.host === host);

test("Claude streaming snapshots and cross-parent/child copies deduplicate by request/message identity", async t => {
  const file = fixtures(t);
  const snapshots = [
    claude(1, 2),
    claude(3, 8, { sessionId: "child-owner", agentId: "child" }),
    claude(2, 5, { messageId: null }),
    claude(2, 5, { requestId: null }),
  ];
  const a = file("a.jsonl", [snapshots[0], snapshots[3]]);
  const b = file("b.jsonl", [snapshots[1], snapshots[2], snapshots[0]]);
  const original = await collectUsage({ claudeFiles: [a, b] });
  assert.deepEqual(original, await collectUsage({ claudeFiles: [b, a, a] }));
  const shuffled = file("shuffled.jsonl", snapshots.slice().reverse());
  assert.deepEqual(original.records, (await collectUsage({ claudeFiles: [shuffled] })).records);
  const [record] = original.records;
  assert.equal(original.records.length, 1);
  assert.equal(record.timestamp, at(1));
  assert.equal(record.sessionId, "child-owner");
  assert.equal(record.agentId, "child");
  assert.equal(record.usage.outputTokens, 8);
  assert.equal(record.usage.inputTokens, 10);
  assert.equal(record.usage.cachedInputTokens, 3);
  assert.equal(record.usage.cacheCreation5mInputTokens, 4);
  assert.equal(record.usage.cacheCreation1hInputTokens, 6);
  assert.equal(record.quality.status, "known");
  assert.deepEqual(original.coverage.sources.map(source => source.usageSnapshots).sort(), [2, 3]);
});

test("Claude unknown TTL, malformed rows and absent usage remain visible", async t => {
  const file = fixtures(t);
  const source = file("old.jsonl", [
    claude(1, 2, { usage: { cache_creation: undefined } }),
    claude(2, 3, { messageId: "message-two", requestId: "request-two", usage: {
      cache_creation_input_tokens: 0, cache_creation: undefined,
    }}),
    "{invalid",
    { type: "assistant", message: {} },
  ]);
  const missing = path.join(path.dirname(source), "missing.jsonl");
  const result = await collectUsage({ claudeFiles: [source, missing] });
  assert.equal(result.records.length, 2);
  assert.equal(result.coverage.recordsWithIssues, 1);
  const unknown = result.records.find(record => record.quality.status === "unknown");
  assert.equal(unknown.usage.cacheCreationInputTokens, 10);
  assert.equal(unknown.usage.cacheCreation5mInputTokens, null);
  assert.deepEqual(unknown.quality.reasons, ["unknown_cache_creation_ttl"]);
  const known = result.records.find(record => record.quality.status === "known");
  assert.equal(known.usage.cacheCreation1hInputTokens, 0);
  assert.ok(result.coverage.sources.some(source => source.invalidLines === 1));
  assert.ok(result.coverage.sources.some(source => source.error === "unreadable_or_interrupted"));
});

test("Claude advisor iterations become their own records at the advisor model, once per call", async t => {
  const file = fixtures(t);
  const usage = { iterations: [
    { type: "message", cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 } },
    { type: "advisor_message", model: "claude-opus-example", input_tokens: 900, output_tokens: 70,
      cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  ] };
  const row = claude(1, 8, { usage });
  const result = await collectUsage({ claudeFiles: [file("a.jsonl", [row, row]), file("b.jsonl", [row])] });
  assert.equal(result.records.length, 2);
  const advisor = result.records.find(record => record.model === "claude-opus-example");
  assert.equal(advisor.usage.inputTokens, 900);
  assert.equal(advisor.usage.outputTokens, 70);
  assert.equal(advisor.sessionId, "parent");
  assert.equal(advisor.serviceTier, "standard");
  assert.equal(advisor.quality.status, "known");
  const main = result.records.find(record => record !== advisor);
  assert.equal(main.usage.inputTokens, 10);
  assert.equal(main.quality.status, "known");
});

test("Claude cache TTL split is recovered from iterations only when the totals agree", async t => {
  const file = fixtures(t);
  const iteration = (short, long) => ({ cache_creation: undefined, iterations: [
    { type: "message", cache_creation: { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long } },
  ] });
  const result = await collectUsage({ claudeFiles: [file("a.jsonl", [
    claude(1, 2, { usage: iteration(3, 7) }),
    claude(2, 3, { messageId: "message-two", requestId: "request-two", usage: iteration(1, 2) }),
  ])] });
  const [known, unknown] = result.records.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  assert.equal(known.usage.cacheCreation5mInputTokens, 3);
  assert.equal(known.usage.cacheCreation1hInputTokens, 7);
  assert.equal(known.quality.status, "known");
  assert.deepEqual(unknown.quality.reasons, ["unknown_cache_creation_ttl"]);
});

test("Codex cumulative requests, duplicate rate-window updates and model changes", async t => {
  const file = fixtures(t);
  const first = counters(100, 80, 10, 3);
  const second = counters(160, 130, 15, 5);
  const rows = [
    meta("session", 0), context(1, "model-a"),
    token(2, first, first), token(3, first, first),
    { type: "event_msg", timestamp: at(4), payload: { type: "token_count", info: null } },
    context(5, "model-b"), token(6, second, counters(60, 50, 5, 2)),
  ];
  const a = file("a.jsonl", rows);
  const b = file("copy.jsonl", rows.slice().reverse());
  const one = await collectUsage({ codexFiles: [a] });
  const both = await collectUsage({ codexFiles: [b, a] });
  assert.deepEqual(one.records, both.records);
  const [r1, r2] = one.records.sort((x, y) => x.timestamp.localeCompare(y.timestamp));
  assert.equal(one.records.length, 2);
  assert.equal(r1.model, "model-a");
  assert.equal(r2.model, "model-b");
  assert.equal(r2.effort, "medium");
  assert.deepEqual(r2.usage, {
    inputTokens: 60, cachedInputTokens: 50, outputTokens: 5,
    reasoningOutputTokens: 2, totalTokens: 65,
  });
  assert.equal(r2.observed.cumulative.totalTokens, 175);
  assert.equal(r2.quality.status, "known");
  assert.equal(one.coverage.sources[0].duplicateSnapshots, 1);
});

test("Codex forks skip copied baselines and independently attribute child increments", async t => {
  const file = fixtures(t);
  const baseline = counters(100, 80, 10);
  const parent = file("parent.jsonl", [
    meta("parent", 0), context(1, "model-a"), token(2, baseline, baseline),
    token(3, counters(120, 100, 20), counters(20, 20, 10)),
  ]);
  const child = file("child.jsonl", [
    meta("child", 4, "parent"), token(5, baseline, baseline),
    context(6, "model-b"), token(7, counters(150, 90, 20), counters(50, 10, 10)),
  ]);
  const result = await collectUsage({ codexFiles: [child, parent] });
  assert.deepEqual(result, await collectUsage({ codexFiles: [parent, child] }));
  const own = result.records.filter(record => record.sessionId === "child");
  assert.equal(own.length, 1);
  assert.equal(own[0].parentSessionId, "parent");
  assert.equal(own[0].usage.inputTokens, 50);
  assert.equal(own[0].quality.status, "known");
  assert.equal(result.coverage.sources.reduce((n, item) => n + item.inheritedSnapshots, 0), 1);
  const childOnly = await collectUsage({ codexFiles: [child] });
  const inheritedUnknown = childOnly.records.find(record => record.timestamp === at(5));
  assert.ok(inheritedUnknown.quality.reasons.includes("fork_baseline_unverified"));
  assert.ok(result.coverage.sources.some(source => source.excludedRecordIds?.includes(inheritedUnknown.id)));
  const direct = file("direct.jsonl", [
    meta("direct", 4, "parent"), context(5, "model-b"),
    token(6, counters(150, 90, 20), counters(50, 10, 10)),
  ]);
  const directResult = await collectUsage({ codexFiles: [direct, parent] });
  const directRecord = directResult.records.find(record => record.sessionId === "direct");
  assert.equal(directRecord.usage.inputTokens, 50);
  assert.equal(directRecord.quality.status, "known");
  const ambiguous = file("ambiguous.jsonl", [
    meta("ambiguous", 4, "parent"), context(5, "model-b"), token(6, baseline, baseline),
  ]);
  const ambiguousResult = await collectUsage({ codexFiles: [ambiguous, parent] });
  const ambiguousRecord = ambiguousResult.records.find(record => record.sessionId === "ambiguous");
  assert.ok(ambiguousRecord.quality.reasons.includes("fork_copy_ambiguous"));
  const copied = file("copied.jsonl", [
    meta("copied", 0, "parent"), context(1, "model-a"), token(2, baseline, baseline),
  ]);
  const copiedResult = await collectUsage({ codexFiles: [copied, parent] });
  assert.ok(!copiedResult.records.some(record => record.sessionId === "copied"));
});

test("Codex incomplete format, uncertain initial baseline, counter resets and disagreements", async t => {
  const file = fixtures(t);
  const first = counters(100, 80, 10);
  const legacy = file("legacy.jsonl", [
    meta("legacy", 0), token(1, first, counters(20, 10, 2)),
    token(2, undefined, counters(30, 20, 3)),
    token(3, counters(165, 120, 20), counters(35, 20, 7)),
  ]);
  const reset = file("reset.jsonl", [
    meta("reset", 0), context(1, "model-a"), token(2, first, first),
    token(3, counters(10, 5, 1), counters(10, 5, 1)),
    token(4, counters(40, 20, 5), counters(20, 10, 2)),
  ]);
  const noUsage = file("empty.jsonl", [meta("empty", 0)]);
  const unknown = file("unknown.jsonl", [{ type: "unrecognized" }]);
  const result = await collectUsage({ codexFiles: [legacy, reset, noUsage, unknown] });
  assert.equal(byHost(result, "codex").length, 6);
  const old = result.records.filter(record => record.sessionId === "legacy").sort((a,b) => a.timestamp.localeCompare(b.timestamp));
  assert.equal(old[0].usage.inputTokens, 20);
  assert.ok(old[0].quality.reasons.includes("unobserved_initial_usage"));
  assert.ok(old[0].quality.reasons.includes("missing_model"));
  assert.ok(old[1].quality.reasons.includes("missing_cumulative_usage"));
  assert.ok(old[2].quality.reasons.includes("preceding_usage_unverified"));
  const resetRows = result.records.filter(record => record.sessionId === "reset").sort((a,b) => a.timestamp.localeCompare(b.timestamp));
  assert.equal(resetRows[1].usage.inputTokens, 10);
  assert.equal(resetRows[1].quality.status, "known");
  assert.equal(resetRows[2].usage.inputTokens, 30);
  assert.ok(resetRows[2].quality.reasons.includes("cumulative_last_disagreement"));
  for (const format of ["legacy_model_missing", "no_usage", "unknown", "model_context"]) {
    assert.ok(result.coverage.sources.some(source => source.format === format));
  }
});

test("discovery is restricted to session JSONL trees", t => {
  const file = fixtures(t);
  const claudePath = file(".claude/projects/example/session.jsonl", []);
  const codexPath = file(".codex/sessions/example/rollout.jsonl", []);
  const archivedPath = file(".codex/archived_sessions/example.jsonl", []);
  file(".claude/other.jsonl", []);
  file(".codex/sessions/config.json", []);
  const home = path.resolve(claudePath, "../../../..");
  assert.deepEqual(discoverUsageFiles(home), {
    claudeFiles: [claudePath], codexFiles: [archivedPath, codexPath].sort(),
  });
});

test("aliases reconcile a request-only Claude import with a later message snapshot", async t => {
  const file = fixtures(t);
  const old = file("old.jsonl", [claude(1, 2, { messageId: null })]);
  const later = file("later.jsonl", [claude(2, 5)]);
  const [first] = (await collectUsage({ claudeFiles: [old] })).records;
  const [last] = (await collectUsage({ claudeFiles: [later] })).records;
  assert.notEqual(first.id, last.id);
  assert.ok(first.aliases.some(alias => last.aliases.includes(alias)));
  const all = await collectUsage({ claudeFiles: [later, old] });
  assert.equal(all.records.length, 1);
  assert.equal(all.records[0].aliases.length, 2);
  assert.equal(all.records[0].usage.outputTokens, 5);
});

test("overlapping Codex sources reconcile duplicate cumulative snapshots and incomplete copies", async t => {
  const file = fixtures(t);
  const first = counters(100, 80, 10);
  const full = file("full.jsonl", [
    meta("session", 0), context(1, "model-a"),
    token(2, first, first), token(4, counters(160, 130, 15), counters(60, 50, 5)),
    token(5, first, first),
  ]);
  const duplicateTime = file("copy.jsonl", [
    meta("session", 0), context(1, "model-a"), token(3, first, first),
  ]);
  const incomplete = file("incomplete.jsonl", [
    meta("session", 0), context(1, "model-a"), token(2, undefined, first),
  ]);
  const complete = await collectUsage({ codexFiles: [full] });
  const duplicate = await collectUsage({ codexFiles: [duplicateTime] });
  const partial = await collectUsage({ codexFiles: [incomplete] });
  const original = complete.records.find(record => record.timestamp === at(2));
  const reset = complete.records.find(record => record.timestamp === at(5));
  assert.ok(original.aliases.some(alias => duplicate.records[0].aliases.includes(alias)));
  assert.ok(original.aliases.some(alias => partial.records[0].aliases.includes(alias)));
  assert.ok(!original.aliases.some(alias => reset.aliases.includes(alias)));
  const combined = await collectUsage({ codexFiles: [duplicateTime, full, incomplete] });
  const withoutAliases = records => records.map(({ aliases, ...record }) => record);
  assert.deepEqual(withoutAliases(combined.records), withoutAliases(complete.records));
  assert.ok(combined.records.find(record => record.id === original.id).aliases.includes(duplicate.records[0].id));
  assert.equal(combined.coverage.sources.reduce((sum, source) => sum + (source.mergedSnapshots ?? 0), 0), 1);
  assert.equal(combined.coverage.sources.reduce((sum, source) => sum + source.duplicateSnapshots, 0), 1);
});

test("divergent copies of a reused Codex session identity retain separate deltas and uncertainty", async t => {
  const file = fixtures(t);
  const firstA = counters(100, 80, 10);
  const firstB = counters(500, 400, 50);
  const a = file("a.jsonl", [
    meta("shared", 0), context(1, "model-a"), token(2, firstA, firstA),
    token(4, counters(200, 160, 20), firstA),
  ]);
  const b = file("b.jsonl", [
    meta("shared", 0), context(1, "model-a"), token(3, firstB, firstB),
    token(5, counters(600, 480, 60), firstA),
  ]);
  const result = await collectUsage({ codexFiles: [a, b] });
  assert.equal(result.records.length, 4);
  assert.equal(result.records.reduce((n, record) => n + record.usage.inputTokens, 0), 800);
  assert.ok(result.records.every(record => record.quality.reasons.includes("conflicting_session_copies")));
  assert.ok(result.records.every(record => !record.quality.reasons.includes("cumulative_last_disagreement")));
  assert.ok(result.coverage.sources.every(source => source.copyConflict));
  const aliases = result.records.flatMap(record => record.aliases);
  assert.equal(new Set(aliases).size, aliases.length);
});

test("Codex rollout retains its canonical header when copied history contains other session metadata", async t => {
  const file = fixtures(t);
  const total = counters(100, 80, 10);
  const rows = [meta("canonical", 0), meta("copied", 1, "unrelated"), context(2, "model-a"), token(3, total, total)];
  const named = file("rollout-canonical.jsonl", rows);
  const shuffled = file("shuffled-canonical.jsonl", rows.slice().reverse());
  const renamed = file("renamed.jsonl", rows);
  const result = await collectUsage({ codexFiles: [named, shuffled, renamed] });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].sessionId, "canonical");
  assert.equal(result.records[0].forkedFromSessionId, null);
  assert.equal(result.records[0].quality.status, "known");
});

test("Claude branch copies retain owner candidates and zero-use synthetic rows are skipped", async t => {
  const file = fixtures(t)("branch.jsonl", [
    claude(1, 2, { sessionId: "parent" }),
    claude(1, 2, { sessionId: "branch" }),
    claude(2, 0, { model: "<synthetic>", messageId: "synthetic", requestId: "synthetic",
      usage: { input_tokens: 0, cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0, cache_creation: undefined } }),
    claude(3, 1, { model: "<synthetic>", messageId: "nonzero", requestId: "nonzero" }),
  ]);
  const { records } = await collectUsage({ claudeFiles: [file] });
  assert.equal(records.length, 2);
  assert.deepEqual(records.find(record => record.usage.outputTokens === 2).sessionIds, ["branch", "parent"]);
  assert.equal(records.find(record => record.usage.outputTokens === 1).quality.status, "unknown");
});
