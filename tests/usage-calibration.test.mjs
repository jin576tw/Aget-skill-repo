import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { UsageLedger } from "../scripts/lib/usage-ledger.mjs";
import { bindingLine, createUsageResolver, usageClaimKey } from "../scripts/lib/usage-bindings.mjs";
import { calibrateUsage, calibrationTarget, normalizeCalibrationEvidence } from "../scripts/lib/usage-calibration.mjs";

const workspaceKey = "demo--fixture";
const stamp = minute => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
const asOf = stamp(200);
const config = { host: "codex", accountId: "account-a", model: "gpt-6.2-sol", effort: "medium" };
const coverage = { codex: { lastCompleteScanAt: asOf }, claude: { lastCompleteScanAt: asOf } };
const targetInput = { ...config, taskType: "implementation", size: "small" };
const root = fileURLToPath(new URL("..", import.meta.url));

function fixtures() {
  const bindings = [];
  const records = [];
  const evidence = [];
  function attempt(task, claim, start, end, outcome, cost, options = {}) {
    const host = options.host ?? config.host;
    const accountId = options.accountId ?? config.accountId;
    const model = options.model ?? config.model;
    const effort = options.effort === undefined ? config.effort : options.effort;
    const taskId = `PLAN-P01:${task}`;
    const sessionId = `fixture-session-${task}-${claim}`;
    const binding = { classification: "task", workspaceKey, taskId, claim, attemptStartedAt: stamp(start),
      registrationId: `fixture-reg-${task}-${claim}`, host, accountId, accountClass: "unknown", model, effort,
      sessionId, startedAt: stamp(start), endedAt: end === null ? null : stamp(end),
      ...(end === null ? {} : { outcomeAt: stamp(end), claimOutcome: outcome === "completed" ? "completed" : options.status ?? "ready" }),
    };
    bindings.push(binding);
    const claimKey = usageClaimKey(workspaceKey, taskId, claim, binding.attemptStartedAt);
    if (options.evidence !== false) evidence.push({ claimKey, taskType: options.taskType ?? "implementation",
      size: options.size ?? "small", repairRounds: options.repairRounds ?? 0, usageComplete: true,
      taskHistoryComplete: options.taskHistoryComplete ?? outcome === "completed", reference: "fixture-evidence",
      ...(["failed", "abandoned"].includes(outcome) ? { outcome } : {}), ...options.declaration });
    const record = { id: `fixture-request-${task}-${claim}`, host, accountId, model, effort,
      sessionId, timestamp: stamp(start + 1), equivalentUsd: cost };
    records.push(record);
    return { binding, record, claimKey };
  }
  return { bindings, records, evidence, attempt };
}

function successfulHistory() {
  const f = fixtures();
  for (let number = 1; number <= 5; number++)
    f.attempt(`TASK-${number}`, "final", number * 10, number * 10 + 5, "completed", number);
  f.attempt("TASK-6", "failed", 60, 62, "failed", 2, { repairRounds: 2 });
  const child = f.attempt("TASK-6", "final", 63, 68, "completed", 2);
  f.records.push({ ...child.record, id: "fixture-child-request", sessionId: "fixture-child-session",
    parentSessionId: child.binding.sessionId, equivalentUsd: 2 });
  f.records.push({ ...child.record, id: "fixture-excluded-request", equivalentUsd: 999, excluded: true });
  return f;
}

function report(f, options = {}) {
  const resolve = createUsageResolver(f.bindings);
  return calibrateUsage({ records: f.records, bindings: f.bindings, resolve,
    evidence: normalizeCalibrationEvidence({ attempts: f.evidence }), coverage, asOf, ...options });
}

test("completed task quantiles include prior failed attempts and child usage once; walk-forward has no future leakage", () => {
  const f = successfulHistory();
  f.attempt("ABANDONED", "first", 75, 79, "abandoned", 1);
  const output = report(f);
  const cohort = output.cohorts[0];
  assert.equal(cohort.sampleCount, 6);
  assert.equal(cohort.p50Usd, 3);
  assert.equal(cohort.p80Usd, 5);
  assert.equal(cohort.completedAttempts, 6);
  assert.equal(cohort.failedAttempts, 1);
  assert.equal(cohort.abandonedAttempts, 1);
  assert.deepEqual(cohort.backtest, { targetTasks: 6, testedTasks: 1, insufficientHistory: 5,
    meanAbsoluteErrorUsd: 3, meanAbsolutePercentageError: .5, percentageErrorSamples: 1, p80Coverage: 0 });
  assert.equal(output.requestTotals.requests, 9);
  assert.equal(output.requestTotals.knownEquivalentUsd, 22);
  assert.equal(output.requestGroups.filter(group => group.actor === "subagent")
    .reduce((sum, group) => sum + group.requests, 0), 1);
  assert.equal(output.attemptTotals.repairRoundsKnown, 2);
  assert.equal(output.attemptTotals.outcomeCounts.abandoned, 1);
  assert.equal(output.sampleQuality.eligibleCompletedTasks, 6);
  const shuffled = { ...f, records: [...f.records].reverse(), bindings: [...f.bindings].reverse(), evidence: [...f.evidence].reverse() };
  assert.deepEqual(report(shuffled), output);
});

test("mixed configurations, unknown evidence, unpriced costs, sparse accounts and unverified scans remain unknown", () => {
  const f = successfulHistory();
  f.attempt("OTHER-ACCOUNT", "final", 80, 84, "completed", 99, { accountId: "account-b" });
  f.attempt("MISSING", "final", 90, 94, "completed", 5, { evidence: false });
  f.attempt("EFFORT-UNKNOWN", "final", 95, 99, "completed", 5, { effort: null });
  f.attempt("UNPRICED", "final", 100, 104, "completed", null);
  f.attempt("BLOCKED", "first", 105, 109, "unknown", 2, { status: "blocked", evidence: false });
  const mixed = f.attempt("MIXED", "final", 110, 114, "completed", 3);
  f.records.push({ ...mixed.record, id: "fixture-mixed-model", model: "fixture-unknown-model", equivalentUsd: 2 });
  f.records.push({ ...mixed.record, id: "fixture-no-timestamp", sessionId: "fixture-unbound-session", timestamp: null, accountId: null, equivalentUsd: null });
  const output = report(f);
  assert.equal(output.sampleQuality.eligibleCompletedTasks, 7);
  assert.equal(output.cohorts.find(cohort => cohort.accountId === "account-a").sampleCount, 6);
  const sparse = output.cohorts.find(cohort => cohort.accountId === "account-b");
  assert.equal(sparse.sampleCount, 1);
  assert.equal(sparse.p50Usd, null);
  assert.equal(sparse.p80Usd, null);
  assert.ok(output.sampleQuality.excludedTaskReasons.usage_completeness_unverified >= 1);
  assert.ok(output.sampleQuality.excludedTaskReasons.mixed_or_unknown_configuration >= 1);
  assert.equal(output.sampleQuality.excludedTaskReasons.unpriced_requests, 1);
  assert.equal(output.attemptTotals.outcomeCounts.unknown, 1);
  assert.equal(output.requestTotals.unknownRequests, 2);
  assert.ok(output.requestGroups.some(group => group.effort === "unknown"));
  assert.ok(output.requestGroups.some(group => group.model === "unknown"));
  assert.equal(JSON.stringify(output).includes("fixture-unknown-model"), false);
  assert.ok(output.requestGroups.some(group => group.month === null && group.classification === "unattributed"));
  const incomplete = report(f, { issues: { boardRootUnavailable: true } });
  assert.equal(incomplete.sampleQuality.eligibleCompletedTasks, 0);
  const stale = report(f, { coverage: { codex: { lastCompleteScanAt: stamp(5) } } });
  assert.equal(stale.sampleQuality.eligibleCompletedTasks, 0);
  assert.ok(stale.sampleQuality.excludedTaskReasons.scan_before_outcome);
});

test("backtest excludes a task completed after the target started, even when it completed earlier than target", () => {
  const f = fixtures();
  for (let number = 1; number <= 4; number++)
    f.attempt(`TASK-${number}`, "final", number * 10, number * 10 + 2, "completed", number);
  f.attempt("LATE", "final", 45, 70, "completed", 10);
  f.attempt("OVERLAP", "final", 50, 80, "completed", 20);
  const output = report(f);
  assert.equal(output.cohorts[0].sampleCount, 6);
  assert.equal(output.cohorts[0].backtest.testedTasks, 0);
  assert.equal(output.cohorts[0].backtest.meanAbsoluteErrorUsd, null);
});

test("remaining budget estimate uses only attested spend for the active task and its selected account", () => {
  const f = successfulHistory();
  f.attempt("ACTIVE", "failed", 80, 82, "failed", .5);
  const active = f.attempt("ACTIVE", "current", 83, null, "active", 1.5, {
    taskHistoryComplete: true, declaration: { completeThrough: stamp(86) },
  });
  f.records.push({ ...active.record, id: "fixture-boundary", timestamp: stamp(86), equivalentUsd: .7 });
  f.records.push({ ...active.record, id: "fixture-newer", timestamp: stamp(88), equivalentUsd: 2 });
  f.attempt("OTHER-ACCOUNT", "final", 90, 94, "completed", 100, { accountId: "account-b" });
  const resolve = createUsageResolver(f.bindings);
  const target = calibrationTarget({ ...targetInput, sessionId: active.binding.sessionId }, resolve, asOf);
  const prediction = report(f, { target }).prediction;
  assert.equal(prediction.sampleCount, 6);
  assert.equal(prediction.minimumFeasibleUsd, 3);
  assert.equal(prediction.planningUsd, 5);
  assert.equal(prediction.knownSpentUsd, 2);
  assert.equal(prediction.remainingMinimumUsd, 1);
  assert.equal(prediction.remainingUsd, 3);
  assert.equal(prediction.estimateAt, stamp(86));
  assert.equal(prediction.alternatives.length, 1);
  const other = calibrationTarget({ ...targetInput, accountId: "account-b", sessionId: active.binding.sessionId }, resolve, asOf);
  assert.equal(report(f, { target: other }).prediction.remainingUsd, null);
  const attestation = f.evidence.find(entry => entry.claimKey === active.claimKey);
  attestation.usageComplete = false;
  assert.equal(report(f, { target }).prediction.remainingUsd, null);
  attestation.usageComplete = true;
  f.records.push({ ...active.record, id: "fixture-unknown", equivalentUsd: null });
  const incomplete = report(f, { target }).prediction;
  assert.equal(incomplete.remainingUsd, null);
  assert.ok(incomplete.reasons.includes("mixed_or_unknown_task_spend"));
});

test("unresolved request matching active account intervals blocks task cost and remaining estimates", () => {
  const f = successfulHistory();
  const active = f.attempt("ACTIVE", "run", 80, null, "active", 1, {
    taskHistoryComplete: true, declaration: { completeThrough: stamp(85) },
  });
  f.records.push({ ...active.record, id: "fixture-account-conflict", accountId: "account-b", equivalentUsd: 2 });
  const resolve = createUsageResolver(f.bindings);
  const target = calibrationTarget({ ...targetInput, sessionId: active.binding.sessionId }, resolve, asOf);
  const output = report(f, { target });
  assert.equal(output.prediction.remainingUsd, null);
  assert.ok(output.prediction.reasons.includes("mixed_or_unknown_task_spend"));
  assert.equal(output.sampleQuality.excludedTaskReasons.unresolved_attempt_requests, 1);
  assert.equal(output.requestGroups.filter(group => group.classification === "unattributed")
    .reduce((sum, group) => sum + group.requests, 0), 1);
});

test("new-dispatch target estimates and model options use only comparable account, size and observed effort", () => {
  const f = successfulHistory();
  const target = calibrationTarget(targetInput, createUsageResolver(f.bindings), asOf);
  const result = report(f, { target }).prediction;
  assert.equal(result.remainingUsd, 5);
  assert.equal(result.knownSpentUsd, 0);
  assert.equal(result.recommendation.model, config.model);
  assert.equal(result.recommendation.effort, config.effort);
  assert.equal(report(f, { target: { ...target, size: "large" } }).prediction.remainingUsd, null);
  assert.equal(report(f, { target: { ...target, accountId: "account-b" } }).prediction.remainingUsd, null);
  assert.equal(report(f, { target: { ...target, effort: "high" } }).prediction.remainingUsd, null);
});

test("explicit evidence validation rejects duplicate identity, guessed labels or unsupported fields", () => {
  const f = successfulHistory();
  const [item] = f.evidence;
  assert.throws(() => normalizeCalibrationEvidence({ attempts: [item, item] }), /INVALID_CALIBRATION_EVIDENCE/);
  assert.throws(() => normalizeCalibrationEvidence({ attempts: [{ ...item, size: "guess" }] }), /INVALID_CALIBRATION_EVIDENCE/);
  assert.throws(() => normalizeCalibrationEvidence({ attempts: [{ ...item, taskType: "fixture-private-label" }] }), /INVALID_CALIBRATION_EVIDENCE/);
  assert.throws(() => normalizeCalibrationEvidence({ attempts: [{ ...item, repairRounds: -1 }] }), /INVALID_CALIBRATION_EVIDENCE/);
  assert.throws(() => normalizeCalibrationEvidence({ attempts: [{ ...item, description: "ignored" }] }), /INVALID_CALIBRATION_EVIDENCE/);
});

test("calibrate CLI reads shared ledger and explicit evidence without returning task or request identifiers", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aget-calibration-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const boardRoot = path.join(directory, "boards");
  fs.mkdirSync(boardRoot);
  const f = successfulHistory();
  const taskIds = [...new Set(f.bindings.map(binding => binding.taskId))];
  const body = taskIds.map(taskId => {
    const task = taskId.split(":")[1];
    return `<!-- START-PLAN:PROGRESS:${task}:BEGIN -->\n${bindingLine(f.bindings.filter(binding => binding.taskId === taskId))}\n<!-- START-PLAN:PROGRESS:${task}:END -->`;
  }).join("\n");
  fs.writeFileSync(path.join(boardRoot, "fixture.md"), "- Handover-Type: plan-board\n- Plan-ID: PLAN-P01\n" + body);
  const evidencePath = path.join(directory, "evidence.json");
  fs.writeFileSync(evidencePath, "\uFEFF" + JSON.stringify({ attempts: f.evidence }));
  const db = path.join(directory, "ledger.sqlite");
  const ledger = new UsageLedger(db, { resolveAccount: createUsageResolver(f.bindings) });
  try {
    const records = f.records.filter(record => !record.excluded).map(record => ({
      ...record, aliases: [record.id], provider: "openai", quality: { status: "known", reasons: [] },
      usage: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 10, totalTokens: 1100 },
    }));
    ledger.importUsage({ records, coverage: { sources: [{ id: "fixture-source", host: "codex",
      usageSnapshots: records.length, format: "model_context", invalidLines: 0, error: null }] } },
      { scanStartedAt: asOf, completeHosts: ["codex"] });
  } finally { ledger.close(); }
  const result = spawnSync(process.execPath, [path.join(root, "scripts/usage-ledger.mjs"), "calibrate", "--db", db,
    "--home", directory, "--board-root", boardRoot, "--evidence", evidencePath, "--as-of", asOf,
    "--host", "codex", "--account-id", "account-a", "--task-type", "implementation", "--task-size", "small",
    "--model", config.model, "--effort", config.effort], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.sampleQuality.eligibleCompletedTasks, 6);
  assert.equal(output.prediction.sampleCount, 6);
  assert.ok(output.prediction.remainingUsd > 0);
  assert.equal(result.stdout.includes("fixture-session-"), false);
  assert.equal(result.stdout.includes("fixture-request-"), false);
  assert.equal(result.stdout.includes(workspaceKey), false);
  assert.equal(result.stdout.includes("fixture-evidence"), false);
});
