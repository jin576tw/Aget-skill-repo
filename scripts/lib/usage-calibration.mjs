import { HOSTS, ledgerMonth, validateAccountId } from "./usage-ledger.mjs";
import { usageClaimKey } from "./usage-bindings.mjs";
import { canonicalUsageModel, PRICE_CATALOG } from "./usage-pricing.mjs";

const MIN_SAMPLES = 5;
const SIZES = ["small", "medium", "large"];
const TASK_TYPES = ["implementation", "bugfix", "review", "research", "documentation", "testing", "planning", "maintenance", "analysis", "other"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent", "n/a"];
const TERMINAL = ["completed", "failed", "abandoned"];
const iso = value => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const amount = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const neutralLabel = value => typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,99}$/i.test(value);
const modelLabel = (host, value) => {
  const model = canonicalUsageModel(host, value);
  return PRICE_CATALOG.some(price => price.host === host && price.model === model) ? model : "unknown";
};
const effortLabel = value => EFFORTS.includes(value) ? value : "unknown";
const key = value => JSON.stringify(value);
const distinct = values => [...new Set(values)];
const sumRepairs = attempts => {
  const known = attempts.filter(item => item.repairRounds !== null);
  return known.length ? known.reduce((sum, item) => sum + item.repairRounds, 0) : null;
};
const reasonCounts = (rows, reasons) => {
  const counts = {};
  for (const row of rows) for (const reason of reasons(row)) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
};

function claimIdentity(value) {
  if (typeof value !== "string" || value.length > 700) return false;
  try {
    const parts = JSON.parse(value);
    return Array.isArray(parts) && parts.length === 3 && typeof parts[0] === "string" &&
      typeof parts[1] === "string" && (parts[2] === null || iso(parts[2])) && key(parts) === value;
  } catch { return false; }
}

/** Labels and completion attestations are explicitly supplied, never inferred from task prose. */
export function normalizeCalibrationEvidence(input = { attempts: [] }) {
  if (!input || !Array.isArray(input.attempts) || Object.keys(input).some(name => name !== "attempts"))
    throw new Error("INVALID_CALIBRATION_EVIDENCE");
  const entries = new Map();
  const allowed = ["claimKey", "taskType", "size", "repairRounds", "outcome", "usageComplete",
    "completeThrough", "taskHistoryComplete", "reference"];
  for (const item of input.attempts) {
    if (!item || typeof item !== "object" || Object.keys(item).some(name => !allowed.includes(name)) ||
        !claimIdentity(item.claimKey) || entries.has(item.claimKey) || !neutralLabel(item.reference) ||
        (item.taskType !== undefined && !TASK_TYPES.includes(item.taskType)) ||
        (item.size !== undefined && !SIZES.includes(item.size)) ||
        (item.repairRounds !== undefined && (!Number.isSafeInteger(item.repairRounds) || item.repairRounds < 0)) ||
        (item.outcome !== undefined && !TERMINAL.includes(item.outcome)) ||
        (item.usageComplete !== undefined && typeof item.usageComplete !== "boolean") ||
        (item.taskHistoryComplete !== undefined && typeof item.taskHistoryComplete !== "boolean") ||
        (item.completeThrough !== undefined && !iso(item.completeThrough)))
      throw new Error("INVALID_CALIBRATION_EVIDENCE");
    entries.set(item.claimKey, { ...item });
  }
  return entries;
}

function costTotals(records) {
  const priced = records.filter(record => amount(record.equivalentUsd));
  const knownEquivalentUsd = priced.length ? priced.reduce((sum, record) => sum + record.equivalentUsd, 0) : null;
  return { requests: records.length, pricedRequests: priced.length,
    unknownRequests: records.length - priced.length, knownEquivalentUsd };
}

function configuration(records) {
  const configurations = distinct(records.map(record => key([
    record.host, record.accountId ?? null, modelLabel(record.host, record.model), effortLabel(record.effort),
  ])));
  if (configurations.length !== 1) return null;
  const [host, accountId, model, effort] = JSON.parse(configurations[0]);
  if (!HOSTS.includes(host) || !accountId || model === "unknown" || effort === "unknown") return null;
  return { host, accountId, model, effort };
}

function classifyOutcome(intervals, evidence, asOf) {
  if (intervals.some(item => item.startedAt <= asOf && (!item.endedAt || item.endedAt > asOf))) return { outcome: "active", outcomeAt: null };
  const statuses = distinct(intervals.map(item => item.claimOutcome).filter(Boolean));
  const times = distinct(intervals.map(item => item.outcomeAt).filter(iso));
  if (statuses.length !== 1 || times.length !== 1 || times[0] > asOf ||
      intervals.some(item => item.claimOutcome !== statuses[0] || item.outcomeAt !== times[0] || !item.endedAt))
    return { outcome: "unknown", outcomeAt: null };
  if (statuses[0] === "completed")
    return evidence?.outcome && evidence.outcome !== "completed"
      ? { outcome: "unknown", outcomeAt: times[0] } : { outcome: "completed", outcomeAt: times[0] };
  if (["ready", "waiting", "blocked", "superseded"].includes(statuses[0]) && ["failed", "abandoned"].includes(evidence?.outcome))
    return { outcome: evidence.outcome, outcomeAt: times[0] };
  return { outcome: "unknown", outcomeAt: times[0] };
}

function collectAttempts(records, bindings, resolve, evidence, coverage, asOf) {
  const attempts = new Map();
  const identityIndex = new Map();
  const orderedBindings = [...bindings].sort((a, b) => key([a.workspaceKey, a.taskId, a.claim, a.attemptStartedAt,
    a.startedAt, a.registrationId]).localeCompare(key([b.workspaceKey, b.taskId, b.claim, b.attemptStartedAt,
    b.startedAt, b.registrationId])));
  for (const binding of orderedBindings) {
    if (binding.startedAt > asOf) continue;
    const identity = key([binding.host, binding.sessionId]);
    if (!identityIndex.has(identity)) identityIndex.set(identity, []);
    identityIndex.get(identity).push(binding);
    if (binding.classification !== "task") continue;
    const claimKey = usageClaimKey(binding.workspaceKey, binding.taskId, binding.claim, binding.attemptStartedAt);
    if (!attempts.has(claimKey)) {
      attempts.set(claimKey, { claimKey, taskKey: key([binding.workspaceKey, binding.taskId]),
        startedAt: binding.attemptStartedAt, intervals: [], records: [], unresolvedRequests: 0, evidence: evidence.get(claimKey) });
    }
    attempts.get(claimKey).intervals.push(binding);
  }
  for (const record of records) {
    const attribution = resolve(record);
    if (attempts.has(attribution.claimKey)) {
      attempts.get(attribution.claimKey).records.push(record);
      continue;
    }
    if (attribution.classification !== "unattributed") continue;
    // An ambiguous request matching an execution interval prevents a complete task cost.
    for (const sessionId of distinct([record.agentId, record.sessionId, record.parentSessionId].filter(Boolean))) {
      const candidates = identityIndex.get(key([record.host, sessionId])) ?? [];
      if (!candidates.length) continue;
      const claims = new Set(candidates.filter(binding => binding.classification === "task" &&
        (!iso(record.timestamp) || (binding.startedAt <= record.timestamp &&
          (!binding.endedAt || record.timestamp < binding.endedAt))))
        .map(binding => usageClaimKey(binding.workspaceKey, binding.taskId, binding.claim, binding.attemptStartedAt)));
      for (const claimKey of claims) {
        if (attempts.has(claimKey)) attempts.get(claimKey).unresolvedRequests++;
      }
      break;
    }
  }
  for (const attempt of attempts.values()) {
    const { evidence: declared, intervals, records: usage } = attempt;
    Object.assign(attempt, classifyOutcome(intervals, declared, asOf), costTotals(usage));
    attempt.taskType = declared?.taskType ?? "unknown";
    attempt.size = declared?.size ?? "unknown";
    attempt.repairRounds = declared?.repairRounds ?? null;
    attempt.config = configuration(usage);
    attempt.taskHistoryComplete = declared?.taskHistoryComplete === true;
    const reasons = [];
    if (!iso(attempt.startedAt)) reasons.push("attempt_start_unknown");
    if (!TERMINAL.includes(attempt.outcome)) reasons.push("attempt_outcome_unknown");
    if (!declared?.usageComplete) reasons.push("usage_completeness_unverified");
    if (declared?.completeThrough && attempt.outcomeAt && declared.completeThrough < attempt.outcomeAt)
      reasons.push("usage_attestation_before_outcome");
    if (attempt.unknownRequests) reasons.push("unpriced_requests");
    if (attempt.unresolvedRequests) reasons.push("unresolved_attempt_requests");
    if (!usage.length) reasons.push("no_observed_requests");
    if (attempt.outcomeAt && intervals.some(interval => !coverage[interval.host]?.lastCompleteScanAt ||
        coverage[interval.host].lastCompleteScanAt < attempt.outcomeAt)) reasons.push("scan_before_outcome");
    if (iso(attempt.startedAt) && intervals.some(interval => interval.startedAt < attempt.startedAt ||
        (attempt.outcomeAt && interval.endedAt > attempt.outcomeAt))) reasons.push("invalid_attempt_window");
    attempt.completeUsd = reasons.length ? null : attempt.knownEquivalentUsd;
    if (!attempt.config) reasons.push("mixed_or_unknown_configuration");
    if (attempt.taskType === "unknown" || attempt.size === "unknown") reasons.push("task_classification_unknown");
    attempt.reasons = distinct(reasons);
  }
  return attempts;
}

function aggregateRequests(records, attempts, resolve) {
  const groups = new Map();
  for (const record of records) {
    const attribution = resolve(record);
    const attempt = attempts.get(attribution.claimKey);
    const dimensions = {
      month: ledgerMonth(record.timestamp ?? null), host: HOSTS.includes(record.host) ? record.host : "unknown",
      accountId: record.accountId ?? null, model: modelLabel(record.host, record.model), effort: effortLabel(record.effort),
      classification: ["task", "unplanned", "unattributed"].includes(attribution.classification)
        ? attribution.classification : "unattributed",
      taskType: attempt?.taskType ?? "unknown", size: attempt?.size ?? "unknown",
      actor: [record.agentId, record.parentSessionId].some(id => id && !["unknown", "unavailable"].includes(id))
        ? "subagent" : "unknown",
      attemptRework: attempt?.repairRounds == null ? "unknown" : attempt.repairRounds > 0 ? "yes" : "no",
    };
    const id = key(dimensions);
    if (!groups.has(id)) groups.set(id, { dimensions, records: [] });
    groups.get(id).records.push(record);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => ({
    ...group.dimensions, ...costTotals(group.records),
  }));
}

function aggregateAttempts(attempts) {
  const groups = new Map();
  for (const attempt of attempts.values()) {
    const dimensions = {
      host: attempt.config?.host ?? "unknown", accountId: attempt.config?.accountId ?? null,
      model: attempt.config?.model ?? "unknown", effort: attempt.config?.effort ?? "unknown",
      taskType: attempt.taskType, size: attempt.size, outcome: attempt.outcome,
      rework: attempt.repairRounds === null ? "unknown" : attempt.repairRounds > 0 ? "yes" : "no",
    };
    const id = key(dimensions);
    if (!groups.has(id)) groups.set(id, { dimensions, attempts: [] });
    groups.get(id).attempts.push(attempt);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => ({
    ...group.dimensions, attempts: group.attempts.length,
    completeCostAttempts: group.attempts.filter(item => item.completeUsd !== null).length,
    attemptsWithUnresolvedRequests: group.attempts.filter(item => item.unresolvedRequests > 0).length,
    repairRoundsKnown: sumRepairs(group.attempts),
    repairRoundsUnknown: group.attempts.filter(item => item.repairRounds === null).length,
    ...costTotals(group.attempts.flatMap(item => item.records)),
  }));
}

const cohortKey = (config, taskType, size) => key([config.host, config.accountId, config.model, config.effort, taskType, size]);

function collectTasks(attempts) {
  const groups = new Map();
  for (const attempt of attempts.values()) {
    if (!groups.has(attempt.taskKey)) groups.set(attempt.taskKey, []);
    groups.get(attempt.taskKey).push(attempt);
  }
  const tasks = [];
  for (const [taskKey, items] of groups) {
    const ordered = [...items].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
    const final = ordered.at(-1);
    const first = ordered[0];
    const reasons = distinct(ordered.flatMap(item => item.reasons));
    if (final.outcome !== "completed" || ordered.slice(0, -1).some(item => !["failed", "abandoned"].includes(item.outcome)))
      reasons.push("task_completion_or_prior_outcome_unknown");
    if (!final.taskHistoryComplete) reasons.push("task_history_unverified");
    if (ordered.some(item => !item.config || key(item.config) !== key(final.config) ||
        item.taskType !== final.taskType || item.size !== final.size))
      reasons.push("mixed_or_unknown_task_configuration");
    if (ordered.some((item, index) => index > 0 && (!ordered[index - 1].outcomeAt ||
        ordered[index - 1].outcomeAt > item.startedAt))) reasons.push("overlapping_attempts");
    tasks.push({
      taskKey, config: final.config, taskType: final.taskType, size: final.size,
      startedAt: first.startedAt, completedAt: final.outcome === "completed" ? final.outcomeAt : null,
      attempts: ordered, reasons: distinct(reasons),
      totalUsd: reasons.length ? null : ordered.reduce((sum, item) => sum + item.completeUsd, 0),
    });
  }
  return tasks;
}

function percentile(values, percentile) {
  if (values.length < MIN_SAMPLES) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(percentile * sorted.length) - 1];
}

/** Walk-forward predictions use only tasks completed before the target began. */
function backtest(samples) {
  let tested = 0, absoluteError = 0, percentageError = 0, percentageSamples = 0, withinP80 = 0;
  for (const target of samples) {
    const prior = samples.filter(sample => sample.completedAt < target.startedAt).map(sample => sample.totalUsd);
    const p50 = percentile(prior, .5);
    const p80 = percentile(prior, .8);
    if (p50 === null || p80 === null) continue;
    tested++;
    const error = Math.abs(target.totalUsd - p50);
    absoluteError += error;
    if (target.totalUsd > 0) {
      percentageSamples++;
      percentageError += error / target.totalUsd;
    }
    if (target.totalUsd <= p80) withinP80++;
  }
  return { targetTasks: samples.length, testedTasks: tested, insufficientHistory: samples.length - tested,
    meanAbsoluteErrorUsd: tested ? absoluteError / tested : null,
    meanAbsolutePercentageError: percentageSamples ? percentageError / percentageSamples : null,
    percentageErrorSamples: percentageSamples, p80Coverage: tested ? withinP80 / tested : null };
}

function buildCohorts(tasks, attempts) {
  const groups = new Map();
  for (const task of tasks) {
    if (!task.config || task.taskType === "unknown" || task.size === "unknown") continue;
    const id = cohortKey(task.config, task.taskType, task.size);
    if (!groups.has(id)) groups.set(id, { ...task.config, taskType: task.taskType, size: task.size, tasks: [] });
    groups.get(id).tasks.push(task);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([id, group]) => {
    const { tasks, ...dimensions } = group;
    const samples = tasks.filter(task => task.totalUsd !== null);
    const costs = samples.map(task => task.totalUsd);
    const outcomes = [...attempts.values()].filter(attempt => attempt.config &&
      cohortKey(attempt.config, attempt.taskType, attempt.size) === id);
    return {
      ...dimensions, sampleCount: samples.length, candidateTasks: tasks.length, excludedTasks: tasks.length - samples.length,
      p50Usd: percentile(costs, .5), p80Usd: percentile(costs, .8),
      attempts: outcomes.length, completedAttempts: outcomes.filter(item => item.outcome === "completed").length,
      failedAttempts: outcomes.filter(item => item.outcome === "failed").length,
      abandonedAttempts: outcomes.filter(item => item.outcome === "abandoned").length,
      unknownOutcomeAttempts: outcomes.filter(item => !TERMINAL.includes(item.outcome)).length,
      backtest: backtest(samples),
    };
  });
}

function predictionFor(target, cohorts, tasks, coverage, asOf) {
  if (!target) return null;
  if (!HOSTS.includes(target.host) || !SIZES.includes(target.size) || !TASK_TYPES.includes(target.taskType) ||
      (target.effort && effortLabel(target.effort) === "unknown"))
    throw new Error("INVALID_CALIBRATION_TARGET");
  const requestedModel = target.model ? modelLabel(target.host, target.model) : null;
  if (target.accountId) validateAccountId(target.accountId);
  const comparable = cohorts.filter(cohort => target.accountId && cohort.host === target.host &&
    cohort.accountId === target.accountId && cohort.taskType === target.taskType && cohort.size === target.size);
  const options = comparable.filter(cohort => cohort.p80Usd !== null).map(cohort => ({
    model: cohort.model, effort: cohort.effort, sampleCount: cohort.sampleCount, p50Usd: cohort.p50Usd, p80Usd: cohort.p80Usd,
    completedAttempts: cohort.completedAttempts, failedAttempts: cohort.failedAttempts, abandonedAttempts: cohort.abandonedAttempts,
    unknownOutcomeAttempts: cohort.unknownOutcomeAttempts,
  })).sort((a, b) => a.p80Usd - b.p80Usd || b.sampleCount - a.sampleCount ||
    key([a.model, a.effort]).localeCompare(key([b.model, b.effort])));
  const selected = target.model && target.effort ? comparable.find(cohort =>
    cohort.model === requestedModel && cohort.effort === target.effort) : null;
  const minimumFeasibleUsd = selected?.p50Usd ?? null;
  const planningUsd = selected?.p80Usd ?? null;
  const result = { host: target.host, accountId: target.accountId ?? null, taskType: target.taskType, size: target.size,
    model: requestedModel, effort: target.effort ?? null, sampleCount: selected?.sampleCount ?? 0,
    minimumFeasibleUsd, planningUsd, alternatives: options, recommendation: options[0] ?? null,
    knownSpentUsd: target.continuing ? null : 0, remainingMinimumUsd: target.continuing ? null : minimumFeasibleUsd,
    remainingUsd: target.continuing ? null : planningUsd, estimateAt: target.continuing ? null : asOf, reasons: [] };
  if (!target.accountId) result.reasons.push("account_unknown");
  if (!target.model || !target.effort) result.reasons.push("configuration_not_selected");
  else if (requestedModel === "unknown") result.reasons.push("model_unknown");
  else if (!selected || planningUsd === null) result.reasons.push("insufficient_comparable_samples");
  if (!target.continuing) return result;

  const task = target.taskKey ? tasks.find(item => item.taskKey === target.taskKey) : null;
  const current = task?.attempts.find(attempt => attempt.claimKey === target.claimKey);
  if (!current || current.outcome !== "active") {
    result.reasons.push("active_attempt_unknown");
    return result;
  }
  const through = current.evidence?.completeThrough;
  // CONTROL deducts usage at or after estimateAt; this snapshot includes only earlier requests.
  const actual = task.attempts.flatMap(attempt => attempt.records).filter(record => record.timestamp < (through ?? asOf));
  result.knownSpentUsd = costTotals(actual.filter(record => record.host === target.host &&
    record.accountId === target.accountId)).knownEquivalentUsd;
  if (!current.evidence?.usageComplete || !current.taskHistoryComplete || !iso(through) || through > asOf ||
      !iso(current.startedAt) || through < current.startedAt || !coverage[target.host]?.lastCompleteScanAt ||
      coverage[target.host].lastCompleteScanAt < through) {
    result.reasons.push("current_spend_completeness_unverified");
    return result;
  }
  const prior = task.attempts.filter(attempt => attempt !== current);
  if (prior.some(attempt => !["failed", "abandoned"].includes(attempt.outcome) ||
      attempt.completeUsd === null || attempt.outcomeAt > current.startedAt) ||
      current.taskType !== target.taskType || current.size !== target.size || current.unresolvedRequests > 0 ||
      current.intervals.some(interval => interval.startedAt <= asOf && (!interval.endedAt || interval.endedAt > through) &&
        (interval.host !== target.host || interval.accountId !== target.accountId ||
          (modelLabel(interval.host, interval.model) !== "unknown" && modelLabel(interval.host, interval.model) !== requestedModel) ||
          (effortLabel(interval.effort) !== "unknown" && interval.effort !== target.effort))) ||
      actual.some(record => record.host !== target.host || record.accountId !== target.accountId ||
        modelLabel(record.host, record.model) !== requestedModel || effortLabel(record.effort) !== target.effort || !amount(record.equivalentUsd)) ||
      task.attempts.some(attempt => attempt.taskType !== target.taskType || attempt.size !== target.size) ||
      task.attempts.flatMap(attempt => attempt.records).some(record => !iso(record.timestamp))) {
    result.reasons.push("mixed_or_unknown_task_spend");
    return result;
  }
  result.knownSpentUsd = actual.reduce((sum, record) => sum + record.equivalentUsd, 0);
  result.estimateAt = through;
  if (planningUsd !== null) {
    result.remainingUsd = Math.max(0, planningUsd - result.knownSpentUsd);
    result.remainingMinimumUsd = Math.max(0, minimumFeasibleUsd - result.knownSpentUsd);
  }
  return result;
}

/** Aggregate-only historical analysis; task identities and request records never leave the report. */
export function calibrateUsage({ records, bindings, resolve, evidence = new Map(), coverage = {},
  issues = {}, asOf = new Date().toISOString(), target = null }) {
  if (!iso(asOf)) throw new Error("INVALID_CALIBRATION_TIME");
  const observed = records.map(record => ({ ...record, timestamp: typeof record.timestamp === "string" && Number.isFinite(Date.parse(record.timestamp)) ? new Date(record.timestamp).toISOString() : record.timestamp })).filter(record => !record.excluded && (!iso(record.timestamp) || record.timestamp <= asOf))
    .sort((a, b) => String(a.ledgerId ?? a.id).localeCompare(String(b.ledgerId ?? b.id)));
  const attempts = collectAttempts(observed, bindings, resolve, evidence, coverage, asOf);
  const tasks = collectTasks(attempts);
  const bindingIncomplete = issues.boardRootConfigured === false || issues.boardRootUnavailable ||
    issues.invalidBoards || issues.invalidStandalone;
  if (bindingIncomplete) for (const task of tasks) {
    task.totalUsd = null;
    task.reasons = distinct([...task.reasons, "binding_sources_incomplete"]);
  }
  const cohorts = buildCohorts(tasks, attempts);
  return {
    asOf, pricingBasis: "api_token_equivalent", sampleUnit: "completed_task_including_prior_attempts",
    minimumSampleCount: MIN_SAMPLES, issues, coverage,
    requestTotals: costTotals(observed), requestGroups: aggregateRequests(observed, attempts, resolve),
    attemptTotals: { attempts: attempts.size, outcomeCounts: reasonCounts([...attempts.values()], item => [item.outcome]),
      unknownRepairCounts: [...attempts.values()].filter(item => item.repairRounds === null).length,
      repairRoundsKnown: sumRepairs([...attempts.values()]),
      completeCostAttempts: [...attempts.values()].filter(item => item.completeUsd !== null).length },
    attemptGroups: aggregateAttempts(attempts),
    sampleQuality: { tasks: tasks.length, eligibleCompletedTasks: tasks.filter(task => task.totalUsd !== null).length,
      lastAttemptOutcomes: reasonCounts(tasks, task => [task.attempts.at(-1).outcome]),
      excludedTaskReasons: reasonCounts(tasks, task => task.reasons),
      matchedEvidence: [...evidence.keys()].filter(id => attempts.has(id)).length,
      unmatchedEvidence: [...evidence.keys()].filter(id => !attempts.has(id)).length },
    cohorts, prediction: predictionFor(target, cohorts, tasks, coverage, asOf),
  };
}

export function calibrationTarget(input, resolve, asOf) {
  if (!input) return null;
  const active = input.sessionId ? resolve({ host: input.host, sessionId: input.sessionId, timestamp: asOf }) : null;
  const conflict = active?.accountAttributionConflict ||
    (active?.accountId && input.accountId && active.accountId !== input.accountId);
  return {
    host: input.host, accountId: conflict ? null : input.accountId ?? active?.accountId ?? null,
    taskType: input.taskType, size: input.size, model: input.model, effort: input.effort,
    continuing: Boolean(input.sessionId), claimKey: conflict ? null : active?.claimKey,
    taskKey: !conflict && active?.workspaceKey && active?.taskId ? key([active.workspaceKey, active.taskId]) : null,
  };
}
