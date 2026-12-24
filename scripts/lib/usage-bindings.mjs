import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomic, locked, read, safe, sha } from "./files.mjs";
import { ACCOUNT_CLASSES, HOSTS, validateAccountId } from "./usage-ledger.mjs";

const field = "- Usage-Bindings: ";
const unknown = value => !value || ["unknown", "unavailable"].includes(value);
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const label = value => typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\r\n|<>]/.test(value);

function account(input, prior = {}) {
  const accountId = input.accountId === undefined ? prior.accountId ?? null : input.accountId;
  const same = accountId === prior.accountId;
  const accountClass = input.accountClass ?? (same ? prior.accountClass : null) ?? "unknown";
  if (accountId !== null) validateAccountId(accountId);
  if (!ACCOUNT_CLASSES.includes(accountClass)) throw new Error("INVALID_ACCOUNT_CLASS");
  return { accountId, accountClass };
}

function validateBinding(binding) {
  const { host, sessionId, registrationId, startedAt, endedAt, classification } = binding ?? {};
  if (!HOSTS.includes(host) || !label(sessionId) || unknown(sessionId) || !label(registrationId) ||
      !stamp(startedAt) || (endedAt !== null && (!stamp(endedAt) || endedAt < startedAt)) ||
      !["task", "unplanned"].includes(classification)) throw new Error("INVALID_USAGE_BINDING");
  account(binding);
  if (classification === "task" && (!["workspaceKey", "taskId", "claim"].every(key => label(binding[key])) ||
    (binding.attemptStartedAt !== null && !stamp(binding.attemptStartedAt)))) throw new Error("INVALID_USAGE_BINDING");
  return binding;
}

function parseBindings(value) {
  const bindings = JSON.parse(value);
  if (!Array.isArray(bindings)) throw new Error("INVALID_USAGE_BINDING");
  return bindings.map(validateBinding);
}

export function parseUsageBindings(progress) {
  const matches = [...progress.matchAll(/^- Usage-Bindings: *(.*)$/gm)];
  if (matches.length > 1) throw new Error("INVALID_USAGE_BINDING");
  return matches.length ? parseBindings(matches[0][1]) : [];
}

export function bindingLine(bindings) {
  return bindings.length ? field + JSON.stringify(bindings) : "";
}

function endBinding(binding, now, closeReason) {
  return { ...binding, endedAt: now, closeReason };
}

/** Apply registry and interval changes in the same board write. */
export function registerUsageBinding(bindings, { session, input, task, plan, workspaceKey, now }) {
  const active = bindings.find(item => item.registrationId === session.id && item.endedAt === null);
  const identity = account(input, active);
  const model = /^[a-z0-9][a-z0-9_.-]{0,100}$/i.test(session.model) ? session.model : "unknown";
  const effort = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent", "n/a"].includes(session.effort)
    ? session.effort : "unknown";
  const eligible = task.status === "in_progress" && session.state === "dispatched" &&
    HOSTS.includes(session.host) && label(session.sessionId) && !unknown(session.sessionId) &&
    !session.sessionId.startsWith("/") && session.source !== "unknown";
  const same = active && eligible && active.claim === task.claim && active.accountId === identity.accountId &&
    active.accountClass === identity.accountClass && active.model === model && active.effort === effort;
  if (same) return bindings;
  const reason = !eligible ? session.state : active?.accountId !== identity.accountId || active?.accountClass !== identity.accountClass
    ? "account_changed" : "configuration_changed";
  const next = bindings.map(item => item === active ? endBinding(item, now, reason) : item);
  if (eligible) next.push(validateBinding({ classification: "task", workspaceKey, taskId: `${plan}:${task.task}`,
    claim: task.claim, attemptStartedAt: task.budget?.startedAt ?? null, registrationId: session.id,
    host: session.host, sessionId: session.sessionId, ...identity, model, effort,
    startedAt: now, endedAt: null }));
  return next;
}

export function transitionUsageBindings(bindings, task, status, claim, now) {
  if (status === "in_progress" && task.claim === claim) return bindings;
  return bindings.map(item => {
    if (item.claim !== task.claim || item.attemptStartedAt !== (task.budget?.startedAt ?? null)) return item;
    const closed = item.endedAt === null ? endBinding(item, now, `task_${status}`) : item;
    return { ...closed, claimOutcome: status, outcomeAt: now };
  });
}

export const standaloneBindingsPath = db => `${db}.bindings.json`;

/** Normal tasks have an explicit interval too; account identity is never guessed. */
export function updateStandaloneBinding(file, input, now = new Date().toISOString()) {
  const { host, sessionId, state } = input;
  if (!HOSTS.includes(host) || !label(sessionId) || unknown(sessionId) || sessionId.startsWith("/") ||
      !["start", "end"].includes(state) || !stamp(now)) throw new Error("INVALID_USAGE_BINDING");
  const root = path.dirname(path.resolve(file));
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return locked(root, () => {
    const target = safe(root, path.basename(file));
    const original = read(target);
    const bindings = original === null ? [] : parseBindings(original);
    const active = bindings.find(item => item.host === host && item.sessionId === sessionId && item.endedAt === null);
    const identity = account(input, active);
    if (state === "start" && active && active.accountId === identity.accountId && active.accountClass === identity.accountClass)
      return { signal: "UNPLANNED_BINDING_UNCHANGED" };
    const next = bindings.map(item => item === active ? endBinding(item, now, state === "end" ? "released" : "account_changed") : item);
    if (state === "start") next.push(validateBinding({ classification: "unplanned", registrationId: randomUUID(),
      host, sessionId, ...identity, startedAt: now, endedAt: null }));
    if (active || state === "start") atomic(target, JSON.stringify(next) + "\n", original === null ? "MISSING" : sha(original));
    return { signal: state === "start" ? "UNPLANNED_BINDING_STARTED" : "UNPLANNED_BINDING_ENDED" };
  });
}

/** Read-only, aggregate issues; old boards without intervals need no migration. */
export function loadUsageBindings({ boardRoot, standaloneFile, boardOverride } = {}) {
  const bindings = [];
  const issues = { boardRootConfigured: Boolean(boardRoot), boardRootUnavailable: false, invalidBoards: 0, invalidStandalone: false };
  if (boardRoot) {
    let entries;
    try { entries = fs.readdirSync(boardRoot, { withFileTypes: true }); }
    catch { issues.boardRootUnavailable = true; }
    for (const entry of entries ?? []) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      try {
        const file = safe(boardRoot, entry.name);
        if (boardOverride && file === boardOverride.file) continue;
        const text = read(file)?.replace(/\r\n?/g, "\n") ?? "";
        if (!text.includes("Handover-Type: plan-board")) continue;
        const plan = text.match(/^- Plan-ID: ([A-Z0-9-]+)$/m)?.[1];
        const found = [];
        for (const match of text.matchAll(/<!-- START-PLAN:PROGRESS:([A-Z0-9-]+):BEGIN -->([\s\S]*?)<!-- START-PLAN:PROGRESS:\1:END -->/g)) {
          for (const binding of parseUsageBindings(match[2])) {
            if (binding.classification !== "task" || binding.taskId !== `${plan}:${match[1]}`)
              throw new Error("INVALID_USAGE_BINDING");
            found.push(binding);
          }
        }
        bindings.push(...found);
      } catch { issues.invalidBoards++; }
    }
  }
  if (boardOverride) bindings.push(...boardOverride.bindings.map(validateBinding));
  if (standaloneFile) {
    try {
      const value = read(standaloneFile);
      if (value !== null) {
        const found = parseBindings(value);
        if (found.some(item => item.classification !== "unplanned")) throw new Error("INVALID_USAGE_BINDING");
        bindings.push(...found);
      }
    } catch { issues.invalidStandalone = true; }
  }
  return { bindings, issues };
}

const sessionKey = (host, sessionId) => JSON.stringify([host, sessionId]);
const taskKey = binding => binding.classification === "task" ? `${binding.workspaceKey}/${binding.taskId}` : null;
export const usageClaimKey = (workspaceKey, taskId, claim, attemptStartedAt) =>
  JSON.stringify([`${workspaceKey}/${taskId}`, claim, attemptStartedAt]);
const claimKey = binding => binding.classification === "task" ? usageClaimKey(binding.workspaceKey, binding.taskId, binding.claim, binding.attemptStartedAt) : null;
const empty = () => ({ classification: "unattributed", workspaceKey: null, taskId: null, taskKey: null, claim: null,
  claimKey: null, accountId: null, accountClass: "unknown", accountAttributionConflict: false });

/** Resolve exact child identity first, then a verified session/parent relation. */
export function createUsageResolver(bindings) {
  const index = new Map();
  for (const binding of bindings) {
    validateBinding(binding);
    const key = sessionKey(binding.host, binding.sessionId);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(binding);
  }
  return record => {
    const result = empty();
    if (typeof record.timestamp !== "string" || !Number.isFinite(Date.parse(record.timestamp))) return result;
    const timestamp = new Date(record.timestamp).toISOString();
    let candidates = [];
    const active = item => item.startedAt <= timestamp && (item.endedAt === null || timestamp < item.endedAt);
    const registered = [record.agentId, record.sessionId, record.parentSessionId].filter(Boolean)
      .map(sessionId => index.get(sessionKey(record.host, sessionId))).find(items => items?.length);
    if (registered) candidates = registered.filter(active);
    else candidates = (record.sessionIds ?? []).flatMap(sessionId => index.get(sessionKey(record.host, sessionId)) ?? []).filter(active);
    if (!candidates.length) return result;
    const accountIds = new Set(candidates.map(item => item.accountId ?? null));
    const classes = new Set(candidates.map(item => item.accountClass).filter(value => value !== "unknown"));
    result.accountAttributionConflict = accountIds.size > 1;
    result.accountId = accountIds.size === 1 ? [...accountIds][0] : null;
    result.accountClass = classes.size === 1 ? [...classes][0] : "unknown";
    if (record.accountAttributionConflict || (record.accountId && result.accountId && record.accountId !== result.accountId))
      result.accountAttributionConflict = true;
    if (result.accountAttributionConflict) return { ...result, accountId: null };
    const identities = new Set(candidates.map(item => JSON.stringify([item.classification, claimKey(item)])));
    if (identities.size !== 1) return result;
    const first = candidates[0];
    return { ...result, classification: first.classification, workspaceKey: first.workspaceKey ?? null,
      taskId: first.taskId ?? null, taskKey: taskKey(first), claim: first.claim ?? null, claimKey: claimKey(first),
      model: first.model ?? null, effort: first.effort ?? null, attemptStartedAt: first.attemptStartedAt ?? null,
      claimOutcome: first.claimOutcome ?? null, outcomeAt: first.outcomeAt ?? null };
  };
}

/** Partition every non-excluded ledger request exactly once; return only aggregates. */
export function summarizeTaskUsage(records, resolve) {
  const groups = new Map();
  for (const record of records) {
    if (record.excluded) continue;
    const attribution = resolve(record);
    const { classification, taskKey, taskId, claim, claimKey } = attribution;
    const accountId = record.accountId ?? null; // Already normalized by the ledger resolver.
    const key = JSON.stringify([record.host, accountId, classification, claimKey]);
    if (!groups.has(key)) groups.set(key, { host: record.host, accountId, classification, taskKey, taskId, claim, claimKey,
      requests: 0, pricedRequests: 0, unknownRequests: 0, knownEquivalentUsd: null });
    const group = groups.get(key);
    group.requests++;
    if (record.equivalentUsd === null) group.unknownRequests++;
    else {
      group.pricedRequests++;
      group.knownEquivalentUsd = (group.knownEquivalentUsd ?? 0) + record.equivalentUsd;
    }
  }
  return [...groups.values()];
}
