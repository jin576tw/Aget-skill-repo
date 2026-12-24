import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { createHash } from "node:crypto";

// The parser retains only metering fields; never return transcript data or source paths.
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const label = value => typeof value === "string" && /^[a-zA-Z0-9_.:/-]{1,160}$/.test(value) ? value : null;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null;
const sortedUnique = values => [...new Set(values.filter(Boolean))].sort();

/** Undocumented transcript marker of the paying organization; only a digest leaves this module. */
function organizationMarker(row) {
  const marker = row?.type === "attachment" && row.attachment?.type === "credential_org" ? row.attachment : null;
  if (!marker) return undefined;
  const id = label(marker.organizationUuid);
  return id ? digest("claude-organization", id) : null;
}

/** Latest organization marker in one session transcript, or null without evidence. */
export function currentOrganization(home, sessionId) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId ?? "")) return null;
  const root = path.join(home, ".claude", "projects");
  let key = null;
  let latest = "";
  let projects = [];
  try { projects = fs.readdirSync(root); } catch { return null; }
  for (const project of projects) {
    let text;
    try { text = fs.readFileSync(path.join(root, project, `${sessionId}.jsonl`), "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.includes('"credential_org"')) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const marker = organizationMarker(row);
      const time = stamp(row.timestamp) ?? "";
      if (marker !== undefined && time >= latest) { key = marker; latest = time; }
    }
  }
  return key;
}

function discover(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) return discover(file);
    return entry.isFile() && entry.name.endsWith(".jsonl") ? [file] : [];
  });
}

export function discoverUsageFiles(home = os.homedir()) {
  return {
    claudeFiles: discover(path.join(home, ".claude", "projects")).sort(),
    codexFiles: [
      ...discover(path.join(home, ".codex", "sessions")),
      ...discover(path.join(home, ".codex", "archived_sessions")),
    ].sort(),
  };
}

async function scan(file, host, read) {
  const coverage = {
    id: digest(host, path.resolve(file)),
    host,
    format: "unknown",
    usageSnapshots: 0,
    invalidLines: 0,
    error: null,
  };
  try {
    const input = fs.createReadStream(file);
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    // readline forwards stream errors; handle both streams without logging their paths.
    input.on("error", () => {});
    for await (const line of lines) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        coverage.invalidLines++;
        continue;
      }
      if (!row || typeof row !== "object") {
        coverage.invalidLines++;
        continue;
      }
      read(row, coverage);
    }
  } catch {
    coverage.error = "unreadable_or_interrupted";
  }
  return coverage;
}

function quality(reasons) {
  reasons = sortedUnique(reasons);
  return { status: reasons.length ? "unknown" : "known", reasons };
}

function claudeCounters(value) {
  return {
    // Claude input_tokens excludes cache creation and cache read.
    inputTokens: number(value.input_tokens),
    cachedInputTokens: number(value.cache_read_input_tokens),
    outputTokens: number(value.output_tokens),
    cacheCreationInputTokens: number(value.cache_creation_input_tokens),
    cacheCreation5mInputTokens: number(value.cache_creation?.ephemeral_5m_input_tokens),
    cacheCreation1hInputTokens: number(value.cache_creation?.ephemeral_1h_input_tokens),
    webSearchRequests: number(value.server_tool_use?.web_search_requests),
    webFetchRequests: number(value.server_tool_use?.web_fetch_requests),
  };
}

/** Fill a missing cache TTL split from the per-iteration breakdown, only when the totals agree. */
function fillCacheSplit(usage, iterations) {
  const total = usage.cacheCreationInputTokens;
  if (!total || usage.cacheCreation5mInputTokens + usage.cacheCreation1hInputTokens === total) return;
  const parts = iterations.filter(item => item?.type === "message").map(claudeCounters);
  const sum = key => parts.reduce((value, part) => value + (part[key] ?? NaN), 0);
  const short = sum("cacheCreation5mInputTokens");
  const long = sum("cacheCreation1hInputTokens");
  if (short + long !== total) return;
  usage.cacheCreation5mInputTokens = short;
  usage.cacheCreation1hInputTokens = long;
}

/** Advisor calls bill at their own model and are absent from the top-level counters. */
function advisorSnapshots(main, iterations) {
  const owner = main.messageId ?? main.requestId;
  if (!owner) return [];
  return iterations.flatMap((item, index) => item?.type !== "advisor_message" ? [] : [{
    ...main,
    messageId: label(`${owner}:advisor:${index}`),
    requestId: null,
    model: label(item.model),
    effort: null,
    usage: claudeCounters(item),
  }]);
}

function claudeSnapshots(row) {
  const message = row.message;
  if (!message?.usage || typeof message.usage !== "object") return [];
  const value = message.usage;
  const usage = claudeCounters(value);
  if (message.model === "<synthetic>" && usage.inputTokens === 0 && usage.outputTokens === 0 &&
      Object.values(usage).every(count => count === null || count === 0)) return [];
  const iterations = Array.isArray(value.iterations) ? value.iterations : [];
  fillCacheSplit(usage, iterations);
  const main = {
    // Message identity survives streaming snapshots and copies across parent/child files.
    messageId: label(message.id),
    requestId: label(row.requestId),
    timestamp: stamp(row.timestamp),
    sessionId: label(row.sessionId),
    agentId: label(row.agentId),
    model: label(message.model),
    effort: label(message.effort ?? row.effort),
    serviceTier: label(value.service_tier),
    speed: label(value.speed),
    inferenceGeo: label(value.inference_geo),
    usage,
  };
  return [main, ...advisorSnapshots(main, iterations)];
}

function selectSnapshot(snapshots) {
  return snapshots.reduce((chosen, candidate) => {
    const outputA = chosen.usage.outputTokens ?? -1;
    const outputB = candidate.usage.outputTokens ?? -1;
    if (outputA !== outputB) return outputA > outputB ? chosen : candidate;
    const timeA = chosen.timestamp ?? "";
    const timeB = candidate.timestamp ?? "";
    if (timeA !== timeB) return timeA > timeB ? chosen : candidate;
    return JSON.stringify(chosen) >= JSON.stringify(candidate) ? chosen : candidate;
  });
}

function claudeRecord(id, snapshots) {
  const latest = selectSnapshot(snapshots);
  const reasons = [];
  const usage = { ...latest.usage };
  const required = ["inputTokens", "cachedInputTokens", "outputTokens", "cacheCreationInputTokens"];
  if (required.some(key => usage[key] === null)) reasons.push("missing_usage_counter");
  if (usage.cacheCreationInputTokens === 0) {
    if (usage.cacheCreation5mInputTokens === null) usage.cacheCreation5mInputTokens = 0;
    if (usage.cacheCreation1hInputTokens === null) usage.cacheCreation1hInputTokens = 0;
  }
  if (usage.cacheCreation5mInputTokens === null || usage.cacheCreation1hInputTokens === null ||
      usage.cacheCreation5mInputTokens + usage.cacheCreation1hInputTokens !== usage.cacheCreationInputTokens) {
    reasons.push("unknown_cache_creation_ttl");
  }
  if (!latest.model) reasons.push("missing_model");
  if (!latest.serviceTier) reasons.push("missing_service_tier");
  if (!latest.inferenceGeo) reasons.push("missing_inference_geo");
  const time = sortedUnique(snapshots.map(item => item.timestamp))[0] ?? null;
  if (!time) reasons.push("missing_timestamp");
  if (sortedUnique(snapshots.map(item => item.model)).length > 1 ||
      sortedUnique(snapshots.map(item => item.requestId)).length > 1) {
    reasons.push("conflicting_request_metadata");
  }
  const chronological = snapshots.filter(item => item.timestamp).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  if (chronological.some((item, index) => index > 0 &&
      chronological[index - 1].timestamp !== item.timestamp &&
      item.usage.outputTokens !== null && chronological[index - 1].usage.outputTokens !== null &&
      item.usage.outputTokens < chronological[index - 1].usage.outputTokens)) {
    reasons.push("nonmonotonic_stream_usage");
  }
  const organizations = sortedUnique(snapshots.map(item => item.organizationKey));
  const agents = sortedUnique(snapshots.map(item => item.agentId));
  const owners = sortedUnique(snapshots.filter(item => agents.length === 0 || item.agentId).map(item => item.sessionId));
  return {
    id,
    host: "claude",
    sessionId: owners.length === 1 ? owners[0] : null,
    ...(organizations.length === 1 ? { organizationKey: organizations[0] } : {}),
    ...(organizations.length > 1 ? { accountAttributionConflict: true } : {}),
    ...(owners.length > 1 ? { sessionIds: owners } : {}),
    parentSessionId: null,
    agentId: agents.length === 1 ? agents[0] : null,
    timestamp: time,
    model: latest.model,
    effort: latest.effort,
    provider: "anthropic",
    serviceTier: latest.serviceTier,
    speed: latest.speed,
    inferenceGeo: latest.inferenceGeo,
    usage,
    quality: quality(reasons),
  };
}

const CODEX_COUNTERS = {
  inputTokens: "input_tokens",
  cachedInputTokens: "cached_input_tokens",
  outputTokens: "output_tokens",
  reasoningOutputTokens: "reasoning_output_tokens",
  totalTokens: "total_tokens",
};
const ZERO = Object.fromEntries(Object.keys(CODEX_COUNTERS).map(key => [key, 0]));

function codexCounters(value) {
  if (!value || typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(CODEX_COUNTERS).map(([key, wire]) => [key, number(value[wire])]));
}
const complete = usage => usage && Object.values(usage).every(value => value !== null);
const equal = (a, b) => complete(a) && complete(b) && Object.keys(ZERO).every(key => a[key] === b[key]);
const difference = (a, b) => Object.fromEntries(Object.keys(ZERO).map(key => [
  key, a?.[key] === null || b?.[key] === null || a?.[key] === undefined || b?.[key] === undefined
    ? null : a[key] - b[key],
]));
const nonnegative = usage => complete(usage) && Object.values(usage).every(value => value >= 0);

function chronological(a, b) {
  if (a.timestamp !== b.timestamp) return (a.timestamp ?? "").localeCompare(b.timestamp ?? "");
  return a.index - b.index;
}

function codexRateWindow(value, timestamp) {
  if (!value || !timestamp) return null;
  const windows = [];
  for (const kind of ["primary", "secondary"]) {
    const limit = value[kind];
    if (!Number.isFinite(limit?.used_percent) || limit.used_percent < 0) continue;
    const minutes = limit.window_minutes;
    const rawReset = limit.resets_at;
    const reset = Number.isFinite(rawReset) ? new Date(rawReset < 1e12 ? rawReset * 1000 : rawReset) : null;
    windows.push({
      kind, percentUsed: limit.used_percent, percentRemaining: Math.max(0, 100 - limit.used_percent),
      windowMinutes: Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null,
      resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null,
    });
  }
  const plans = ["free", "plus", "pro", "team", "business", "enterprise", "edu"];
  const planClass = plans.includes(value.plan_type) ? value.plan_type : "unknown";
  return windows.length || planClass !== "unknown" ? { observedAt: timestamp, planClass, windows } : null;
}

async function codexSource(file) {
  const metadata = [];
  const contexts = [];
  const events = [];
  let index = 0;
  let nativeRateWindow = null;
  const coverage = await scan(file, "codex", (row, stats) => {
    const payload = row.payload;
    const base = { timestamp: stamp(row.timestamp), index: index++ };
    if (row.type === "session_meta" && payload) {
      metadata.push({
        ...base,
        id: label(payload.id),
        parentId: label(payload.parent_thread_id ?? payload.source?.subagent?.thread_spawn?.parent_thread_id),
        forkId: label(payload.forked_from_id),
        provider: label(payload.model_provider),
        model: label(payload.model),
      });
    } else if (row.type === "turn_context" && payload) {
      contexts.push({ ...base, model: label(payload.model), effort: label(payload.effort) });
    } else if (row.type === "event_msg" && payload?.type === "token_count") {
      // Native rate windows are observed separately from metering snapshots.
      const window = codexRateWindow(payload.rate_limits, base.timestamp);
      if (window && (!nativeRateWindow || window.observedAt >= nativeRateWindow.observedAt)) nativeRateWindow = window;
      if (!payload.info) return;
      stats.usageSnapshots++;
      events.push({
        ...base,
        total: codexCounters(payload.info.total_token_usage),
        last: codexCounters(payload.info.last_token_usage),
      });
    }
  });
  contexts.sort(chronological);
  events.sort(chronological);
  // A rollout begins with its own session header. Fork/history restoration can append
  // other sessions' metadata; the newest metadata is not the rollout's identity.
  const filename = path.basename(file);
  const meta = metadata.find(item => item.id && filename.endsWith(item.id + ".jsonl"))
    ?? metadata[0] ?? {};
  coverage.sessionId = meta.id ?? null;
  if (events.length && events.every(event => event.timestamp)) {
    const timestamps = sortedUnique(events.map(event => event.timestamp));
    coverage.usageRange = [timestamps[0], timestamps.at(-1)];
  }
  if (nativeRateWindow && !(meta.timestamp && nativeRateWindow.observedAt < meta.timestamp))
    coverage.nativeRateWindow = nativeRateWindow;
  let cursor = 0;
  let current = { model: meta.model ?? null, effort: null };
  for (const event of events) {
    while (cursor < contexts.length && chronological(contexts[cursor], event) <= 0) {
      current = contexts[cursor++];
    }
    event.model = current.model;
    event.effort = current.effort;
  }
  const withModel = events.filter(event => event.model).length;
  if (events.length === 0) coverage.format = metadata.length ? "no_usage" : "unknown";
  else if (withModel === 0) coverage.format = "legacy_model_missing";
  else coverage.format = withModel === events.length ? "model_context" : "mixed_model_context";
  return { meta, events, coverage };
}

function sequenceDisagreements(events) {
  let previous = null;
  let disagreements = 0;
  for (const event of events) {
    if (!complete(event.total)) continue;
    if (previous) {
      const delta = difference(event.total, previous);
      if (!equal(delta, ZERO) && (!nonnegative(delta) ||
          (complete(event.last) && !equal(delta, event.last)))) disagreements++;
    }
    previous = event.total;
  }
  return disagreements;
}

// Merge overlapping live and archived copies only when their cumulative sequence is coherent.
function mergeCodexSources(group) {
  const ordered = [...group].sort((a, b) =>
    b.events.length - a.events.length || a.coverage.id.localeCompare(b.coverage.id));
  const primary = ordered[0];
  const snapshots = new Map();
  const completeEvents = new Map();
  const contextsByObservation = new Map();
  for (const source of ordered) {
    for (const event of source.events) {
      if (!complete(event.last)) continue;
      const key = digest(event.timestamp, event.last);
      if (event.model) {
        if (!contextsByObservation.has(key)) contextsByObservation.set(key, []);
        contextsByObservation.get(key).push(event);
      }
      if (!complete(event.total)) continue;
      if (!completeEvents.has(key)) completeEvents.set(key, new Set());
      completeEvents.get(key).add(JSON.stringify(event.total));
    }
  }
  for (const source of ordered) {
    for (const event of source.events) {
      const observation = digest(event.timestamp, event.last);
      const alternatives = completeEvents.get(observation);
      // A richer snapshot can supply the missing cumulative count for the same event.
      if (!complete(event.total) && complete(event.last) && alternatives?.size === 1) continue;
      let enriched = event;
      if (complete(event.last) && alternatives?.size === 1) {
        const contexts = contextsByObservation.get(observation) ?? [];
        const models = sortedUnique(contexts.map(context => context.model));
        if (models.length === 1 && !event.model) {
          const context = contexts[0];
          enriched = { ...event, model: context.model, effort: context.effort };
        } else if (models.length > 1) {
          enriched = { ...event, model: null, conflictingContext: true };
        }
      }
      const key = digest(event.timestamp, event.total ?? event.last);
      const current = snapshots.get(key);
      if (!current) snapshots.set(key, enriched);
      else if (!complete(current.last) && complete(enriched.last)) {
        snapshots.set(key, { ...enriched, model: enriched.model ?? current.model, effort: enriched.effort ?? current.effort });
      } else if (!current.model && enriched.model) {
        snapshots.set(key, { ...current, model: enriched.model, effort: enriched.effort });
      }
    }
  }
  const events = [...snapshots.values()].sort(chronological);
  const before = ordered.reduce((count, source) => count + sequenceDisagreements(source.events), 0);
  if (ordered.length > 1 && sequenceDisagreements(events) > before) {
    // A reused session identity can contain divergent histories. Joining those sequences
    // manufactures resets and incorrect deltas; preserve each source with explicit uncertainty.
    for (const source of ordered) source.coverage.copyConflict = true;
    return ordered;
  }
  for (const source of ordered.slice(1)) {
    source.coverage.combinedWith = primary.coverage.id;
    source.coverage.inheritedSnapshots = 0;
    source.coverage.duplicateSnapshots = 0;
  }
  primary.coverage.mergedSnapshots = ordered.reduce((count, source) => count + source.events.length, 0) - snapshots.size;
  return [{ ...primary, events }];
}

function codexRecords(source, sourcesBySession) {
  const { meta, events, coverage } = source;
  const records = [];
  let previous = ZERO;
  let previousUnverified = false;
  let previousRecord = null;
  let inheritedBaseline = false;
  // An epoch distinguishes repeated cumulative totals after a verified counter reset.
  let epoch = coverage.copyConflict ? null : "initial";
  const original = sourcesBySession.get(meta.forkId);
  // A fork can begin with the parent's latest cumulative usage already reported.
  const parentEvents = original?.events ?? [];
  const eventObservations = new Map();
  for (const event of events) {
    if (!complete(event.last) || !complete(event.total)) continue;
    const key = digest(event.timestamp, event.last);
    if (!eventObservations.has(key)) eventObservations.set(key, new Set());
    eventObservations.get(key).add(JSON.stringify(event.total));
  }
  coverage.inheritedSnapshots = 0;
  coverage.duplicateSnapshots = 0;
  coverage.excludedRecordIds = [];
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    const identity = meta.id ?? coverage.id;
    const id = digest("codex", identity, event.timestamp, event.total ?? event.last);
    // Inherited history may appear before the fork's own session_meta timestamp.
    if (meta.forkId && event.timestamp && meta.timestamp && event.timestamp < meta.timestamp) {
      if (complete(event.total)) previous = event.total;
      inheritedBaseline = true;
      coverage.inheritedSnapshots++;
      coverage.excludedRecordIds.push(id);
      continue;
    }
    const reasons = [];
    if (coverage.copyConflict) reasons.push("conflicting_session_copies");
    let usage;
    if (complete(event.total)) {
      const parentMatches = index === 0 && meta.forkId
        ? parentEvents.filter(parent => equal(event.total, parent.total) && equal(event.last, parent.last))
        : [];
      const copiedParent = parentMatches.length > 0 &&
        (!event.model || parentMatches.some(parent => parent.timestamp === event.timestamp));
      if (copiedParent) {
        previous = event.total;
        inheritedBaseline = true;
        coverage.inheritedSnapshots++;
        coverage.excludedRecordIds.push(id);
        continue;
      }
      if (parentMatches.length > 0) {
        // A fresh context could mean a new request, so matching counts alone are inconclusive.
        epoch = null;
        reasons.push("fork_copy_ambiguous");
      }
      if (index === 0 && meta.forkId && !event.model) {
        epoch = null;
        reasons.push("fork_baseline_unverified");
      }
      if (index === 0 && !complete(event.last)) {
        reasons.push("initial_baseline_unverified");
        epoch = null;
      }
      if (index === 0 && !equal(event.total, event.last)) {
        const baseline = difference(event.total, event.last);
        if (meta.forkId && nonnegative(baseline) && parentEvents.some(parent => equal(baseline, parent.total))) {
          previous = baseline;
        } else if (nonnegative(baseline)) {
          // Preserve the observed last request without charging an unobserved prefix.
          previous = baseline;
          epoch = null;
          reasons.push(meta.forkId ? "fork_baseline_unverified" : "unobserved_initial_usage");
        }
      }
      const delta = difference(event.total, previous);
      if (equal(delta, ZERO)) {
        coverage.duplicateSnapshots++;
        if (previousRecord && (equal(previousRecord.observed.cumulative, event.total) ||
            (previousUnverified && equal(previousRecord.observed.last, event.last)))) {
          previousRecord.aliases = sortedUnique([...previousRecord.aliases, id]);
        } else if (inheritedBaseline) coverage.excludedRecordIds.push(id);
        continue;
      }
      if (!nonnegative(delta)) {
        usage = event.last ?? Object.fromEntries(Object.keys(ZERO).map(key => [key, null]));
        if (equal(event.total, event.last)) {
          epoch = coverage.copyConflict ? null : digest("codex-reset", event.timestamp, event.total);
        }
        else {
          epoch = null;
          reasons.push("counter_reset_unverified");
        }
      } else {
        usage = delta;
        if (complete(event.last) && !equal(delta, event.last)) reasons.push("cumulative_last_disagreement");
      }
      if (previousUnverified) reasons.push("preceding_usage_unverified");
      previous = event.total;
      previousUnverified = false;
    } else {
      // Older or incomplete formats may expose only last usage.
      usage = event.last ?? Object.fromEntries(Object.keys(ZERO).map(key => [key, null]));
      previousUnverified = true;
      epoch = null;
      if (!complete(event.last)) reasons.push("missing_usage_counter");
      // Advance the baseline when the request counts are reliable.
      if (complete(usage)) {
        previous = Object.fromEntries(Object.keys(ZERO).map(key => [key, previous[key] + usage[key]]));
      }
      reasons.push("missing_cumulative_usage");
    }
    if (!nonnegative(usage) || usage.cachedInputTokens > usage.inputTokens ||
        usage.reasoningOutputTokens > usage.outputTokens) reasons.push("invalid_usage_counter");
    if (complete(usage) && usage.inputTokens + usage.outputTokens !== usage.totalTokens) {
      reasons.push("reported_total_disagreement");
    }
    if (!event.model) reasons.push("missing_model");
    if (event.conflictingContext) reasons.push("conflicting_model_context");
    if (!meta.provider) reasons.push("missing_provider");
    if (!event.timestamp) reasons.push("missing_timestamp");
    if (!meta.id) reasons.push("missing_session");
    const aliases = [id];
    if (meta.id && event.timestamp && complete(event.last) &&
        (eventObservations.get(digest(event.timestamp, event.last))?.size ?? 0) <= 1) {
      aliases.push(digest("codex-event", identity, event.timestamp, event.last));
    }
    if (meta.id && epoch && complete(event.total)) {
      aliases.push(digest("codex-cumulative", identity, epoch, event.total));
    }
    const record = {
      id,
      aliases: sortedUnique(aliases),
      host: "codex",
      sessionId: meta.id ?? null,
      parentSessionId: meta.parentId ?? null,
      forkedFromSessionId: meta.forkId ?? null,
      agentId: null,
      timestamp: event.timestamp,
      model: event.model,
      effort: event.effort,
      provider: meta.provider ?? null,
      // Codex cached_input_tokens is included in input_tokens, reasoning in output_tokens.
      usage,
      observed: { cumulative: event.total, last: event.last },
      quality: quality(reasons),
    };
    records.push(record);
    previousRecord = record;
    inheritedBaseline = false;
  }
  coverage.excludedRecordIds = sortedUnique(coverage.excludedRecordIds);
  return records;
}

/**
 * Stream each JSONL file and retain only metering snapshots. The returned records
 * are deterministic across source order; coverage exposes unreadable, legacy and
 * no-usage sources for callers that need to distinguish unknown from zero.
 */
async function cachedSource(host, file, cache, readSource) {
  const id = digest(host, path.resolve(file));
  const signature = () => {
    try {
      const stat = fs.statSync(file);
      return JSON.stringify([stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino]);
    } catch { return null; }
  };
  const before = signature();
  const previous = before && cache?.get(id, before);
  if (previous) return structuredClone(previous);
  const source = await readSource();
  const after = signature();
  if (before !== after) source.coverage.error = "changed_during_scan";
  if (before && before === after && !source.coverage.error && !source.coverage.invalidLines)
    cache?.set(id, before, structuredClone(source));
  return source;
}

export async function collectUsage({ claudeFiles = [], codexFiles = [], cache } = {}) {
  const sources = [];
  const claudeGroups = new Map();
  const requestMessages = new Map();
  const codexSources = [];
  for (const file of sortedUnique(claudeFiles)) {
    const source = await cachedSource("claude", file, cache, async () => {
      const snapshots = [];
      let organizationKey = null;
      const coverage = await scan(file, "claude", (row, stats) => {
        const marker = organizationMarker(row);
        if (marker !== undefined) organizationKey = marker;
        if (row.type === "assistant") stats.format = "claude_jsonl";
        for (const snapshot of claudeSnapshots(row)) {
          stats.usageSnapshots++;
          snapshots.push(organizationKey ? { ...snapshot, organizationKey } : snapshot);
        }
      });
      return { coverage, snapshots };
    });
    sources.push(source.coverage);
    for (const [index, snapshot] of source.snapshots.entries()) {
      // Missing request and message identity cannot be safely deduplicated.
      const id = snapshot.messageId ? digest("claude-message", snapshot.messageId)
        : snapshot.requestId ? digest("claude-request", snapshot.requestId)
        : digest("claude-unidentified", source.coverage.id, index + 1);
      if (!claudeGroups.has(id)) claudeGroups.set(id, []);
      claudeGroups.get(id).push(snapshot);
      if (snapshot.messageId && snapshot.requestId) {
        if (!requestMessages.has(snapshot.requestId)) requestMessages.set(snapshot.requestId, new Set());
        requestMessages.get(snapshot.requestId).add(snapshot.messageId);
      }
    }
  }
  for (const file of sortedUnique(codexFiles)) {
    const source = await cachedSource("codex", file, cache, () => codexSource(file));
    codexSources.push(source);
    sources.push(source.coverage);
  }
  for (const [requestId, messageIds] of requestMessages) {
    if (messageIds.size !== 1) continue;
    const fallbackId = digest("claude-request", requestId);
    const messageId = digest("claude-message", [...messageIds][0]);
    if (fallbackId === messageId || !claudeGroups.has(fallbackId)) continue;
    const destination = claudeGroups.get(messageId);
    destination.push(...claudeGroups.get(fallbackId));
    claudeGroups.delete(fallbackId);
  }
  const records = new Map();
  for (const [id, snapshots] of claudeGroups) {
    const record = claudeRecord(id, snapshots);
    // A request-only import can be reconciled when a later snapshot supplies its message identity.
    const aliases = [id];
    for (const item of snapshots) {
      if (item.messageId) aliases.push(digest("claude-message", item.messageId));
      if (item.requestId && (requestMessages.get(item.requestId)?.size ?? 0) <= 1) {
        aliases.push(digest("claude-request", item.requestId));
      }
    }
    record.aliases = sortedUnique(aliases);
    if (!snapshots.some(item => item.messageId || item.requestId)) {
      record.quality = quality([...record.quality.reasons, "missing_request_identity"]);
    }
    if (snapshots.some(item => item.requestId && requestMessages.get(item.requestId)?.size > 1)) {
      record.quality = quality([...record.quality.reasons, "conflicting_request_identity"]);
    }
    records.set(id, record);
  }
  const groupedBySession = new Map();
  for (const source of codexSources) {
    const identity = source.meta.id ?? source.coverage.id;
    if (!groupedBySession.has(identity)) groupedBySession.set(identity, []);
    groupedBySession.get(identity).push(source);
  }
  const merged = [...groupedBySession.values()].flatMap(mergeCodexSources);
  const bySession = new Map();
  for (const source of merged) {
    if (!source.meta.id) continue;
    const prior = bySession.get(source.meta.id);
    if (!prior) bySession.set(source.meta.id, source);
    else bySession.set(source.meta.id, { ...prior, events: [...prior.events, ...source.events] });
  }
  for (const source of merged) {
    for (const record of codexRecords(source, bySession)) {
      const prior = records.get(record.id);
      if (!prior || prior.quality.reasons.length > record.quality.reasons.length ||
          (prior.quality.reasons.length === record.quality.reasons.length &&
            JSON.stringify(prior) < JSON.stringify(record))) records.set(record.id, record);
    }
  }
  const result = [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
  const owners = new Map();
  const ambiguous = new Set();
  for (const record of result) {
    for (const alias of record.aliases) {
      if (owners.has(alias) && owners.get(alias) !== record.id) ambiguous.add(alias);
      else owners.set(alias, record.id);
    }
  }
  for (const record of result) {
    if (record.aliases.some(alias => ambiguous.has(alias))) {
      record.aliases = record.aliases.filter(alias => alias === record.id || !ambiguous.has(alias));
      record.quality = quality([...record.quality.reasons, "ambiguous_record_alias"]);
    }
  }
  return {
    records: result,
    coverage: {
      sources: sources.sort((a, b) => a.id.localeCompare(b.id)),
      recordsWithIssues: result.filter(record => record.quality.status === "unknown").length,
    },
  };
}
