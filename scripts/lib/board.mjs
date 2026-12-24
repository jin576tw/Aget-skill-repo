import {
  read,
  sha,
  atomic,
  locked,
  workspaceInfo,
  foreignWorkspaceInfo,
  safe,
  fail,
} from "./files.mjs";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { registerSession, renderSessionTable, sessionTable } from "./board-sessions.mjs";
import { bindingLine, parseUsageBindings, registerUsageBinding, transitionUsageBindings } from "./usage-bindings.mjs";
import { defaultLedgerPath } from "./usage-ledger.mjs";
import { acceptMonthlyApprovals, activeUsageClaim, approvalLine, checkMonthlyControl, dispatchTargets,
  normalizeAccountEstimates, parseUsageApprovals } from "./usage-control.mjs";
export const contractHash = (s) => sha(s.replace(/\r\n?/g, "\n").trim());
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function field(s, k, optional = false) {
  const m = [...s.matchAll(new RegExp("^- " + esc(k) + ": *([^\\n]+)$", "gm"))];
  if (m.length !== 1) {
    if (optional && m.length === 0) return null;
    fail("PLAN_BOARD_INVALID: " + k);
  }
  return m[0][1].trim().replace(/^`|`$/g, "");
}
function block(s, type, id) {
  const re = new RegExp(
    "<!-- START-PLAN:" +
      type +
      ":" +
      esc(id) +
      ":BEGIN -->([\\s\\S]*?)<!-- START-PLAN:" +
      type +
      ":" +
      esc(id) +
      ":END -->",
    "g",
  );
  const m = [...s.matchAll(re)];
  if (m.length !== 1) fail("TASK_CONTRACT_BLOCKED: " + id + " " + type);
  return { raw: m[0][0], body: m[0][1] };
}
// Budget lives in mutable progress; historical contracts remain unchanged.
const budgetKeys = ["model", "effort", "maxMinutes", "maxRepairRounds", "verification", "approval", "tokenEstimate", "costEstimate", "accountEstimates"];
function budgetReasons(budget) {
  if (!budget) return ["budget_missing"];
  if (typeof budget !== "object" || Array.isArray(budget)) return ["budget_invalid"];
  const reasons = [];
  for (const key of ["model", "effort", "verification", "approval"])
    if (typeof budget[key] !== "string" || !budget[key].trim()) reasons.push("budget_invalid:" + key);
  if (!Number.isSafeInteger(budget.maxMinutes) || budget.maxMinutes <= 0)
    reasons.push("budget_invalid:maxMinutes");
  if (!Number.isSafeInteger(budget.maxRepairRounds) || budget.maxRepairRounds < 0)
    reasons.push("budget_invalid:maxRepairRounds");
  if (budget.accountEstimates !== undefined) {
    try { normalizeAccountEstimates(budget.accountEstimates, new Date().toISOString()); }
    catch { reasons.push("budget_invalid:accountEstimates"); }
  }
  return reasons;
}
function progressBudget(body) {
  const matches = [...body.matchAll(/^- Budget: *(.*)$/gm)];
  let budget = null, reasons;
  try {
    if (matches.length > 1) throw new Error();
    budget = matches.length ? JSON.parse(matches[0][1]) : null;
    reasons = budgetReasons(budget);
  } catch { reasons = ["budget_invalid_json"]; }
  const elapsed = budget?.startedAt ? (Date.now() - Date.parse(budget.startedAt)) / 60000 : null;
  if (elapsed !== null && (!Number.isFinite(elapsed) || elapsed < 0)) reasons.push("budget_invalid:startedAt");
  const expired = Number.isFinite(elapsed) && elapsed >= budget?.maxMinutes;
  if (expired) reasons.push("budget_expired");
  return { budget, dispatch: { budget_ready: reasons.length === 0, reasons, expired,
    near_limit: Number.isFinite(elapsed) && elapsed >= budget?.maxMinutes * 0.8 } };
}
const states = [
  "ready",
  "waiting",
  "in_progress",
  "blocked",
  "completed",
  "superseded",
];
export function parseBoard(input, workspace, identifyWorkspace = workspaceInfo) {
  const text = input.replace(/\r\n?/g, "\n");
  if (field(text, "Handover-Type") !== "plan-board") fail("PLAN_BOARD_INVALID");
  const plan = field(text, "Plan-ID");
  if (!/^[A-Z0-9][A-Z0-9-]*$/.test(plan)) fail("INVALID_PLAN_ID");
  if (
    identifyWorkspace(field(text, "Workspace")).normalized !==
    identifyWorkspace(workspace).normalized
  )
    fail("TASK_WORKSPACE_MISMATCH");
  const revision = Number(field(text, "Plan-Revision"));
  if (!Number.isSafeInteger(revision) || revision < 0) fail("INVALID_REVISION");
  const rows = [
    ...text.matchAll(
      /^\|\s*(\[[ xX]\])\s*\|\s*([A-Z0-9-]+)\s*\|\s*([a-z_]+)\s*\|\s*([^|]*)\|\s*(\d+)\s*\|\s*([^|]*)\|(?:([^\n]+\|))?[ \t]*$/gm,
    ),
  ].map((m) => ({
    raw: m[0],
    task: m[2],
    status: m[3],
    claim: m[4].trim(),
    revision: Number(m[5]),
    updated: m[6].trim(),
    extra: m[7],
    done: m[1].toLowerCase() === "[x]",
  }));
  if (!rows.length || new Set(rows.map((r) => r.task)).size !== rows.length)
    fail("PLAN_BOARD_INVALID: rows");
  const markers = [
    ...text.matchAll(/<!-- START-PLAN:TASK:([^:]+):BEGIN -->/g),
  ].map((m) => m[1]);
  if (
    markers.length !== rows.length ||
    markers.some((x) => !rows.some((r) => r.task === x))
  )
    fail("PLAN_BOARD_INVALID: orphan task");
  for (const r of rows) {
    r.block = block(text, "TASK", r.task);
    r.contract = block(r.block.body, "CONTRACT", r.task);
    const progress = block(r.block.body, "PROGRESS", r.task).body;
    Object.assign(r, progressBudget(progress));
    r.usageBindings = parseUsageBindings(progress);
    r.usageApprovals = parseUsageApprovals(progress);
    if (r.usageBindings.some(item => item.taskId !== `${plan}:${r.task}` || item.classification !== "task"))
      fail("INVALID_USAGE_BINDING");
    if (
      field(r.block.body, "Contract-SHA256").toLowerCase() !==
      contractHash(r.contract.body)
    )
      fail("TASK_CONTRACT_BLOCKED: hash");
    if (
      !states.includes(r.status) ||
      field(r.block.body, "Status") !== r.status ||
      field(r.block.body, "Claim-ID") !== r.claim ||
      Number(field(r.block.body, "Task-Revision")) !== r.revision ||
      r.done !== (r.status === "completed")
    )
      fail("PLAN_BOARD_INVALID: row/block");
    if (r.status === "in_progress" && r.claim === "-") fail("CLAIM_REQUIRED");
    field(r.contract.body, "Objective");
    field(r.contract.body, "Acceptance");
    r.depends = field(r.contract.body, "Depends-On")
      .toUpperCase()
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "NONE");
    r.priority = field(r.contract.body, "Priority", true) || "P1";
    if (!["P0", "P1", "P2"].includes(r.priority)) fail("INVALID_PRIORITY");
    // Optional wave fields: missing means unknown, so the task never enters a wave automatically.
    const resources = field(r.contract.body, "Resources", true);
    r.resources =
      resources === null
        ? null
        : /^none$/i.test(resources)
          ? []
          : resources
              .split(",")
              .map((s) => s.trim().replace(/^`|`$/g, ""))
              .filter(Boolean);
    r.signOff = field(r.contract.body, "Sign-off", true);
    // Optional dispatch hints: COORD's chosen model and suggested effort; null means not yet assigned.
    r.model = field(r.contract.body, "Model", true);
    r.effort = field(r.contract.body, "Effort", true);
  }
  const visit = (r, trail = new Set()) => {
    if (trail.has(r.task)) fail("DEPENDENCY_CYCLE");
    const next = new Set([...trail, r.task]);
    for (const dep of r.depends) {
      const other = rows.find((x) => x.task === dep);
      if (!other) fail("TASK_DEPENDENCY_MISSING");
      visit(other, next);
    }
  };
  for (const r of rows) visit(r);
  const status = field(text, "Plan-Status");
  if (
    !["active", "completed"].includes(status) ||
    (status === "completed" && !rows.every((r) => r.status === "completed"))
  )
    fail("PLAN_STATUS_MISMATCH");
  return { text, plan, revision, status, rows, ...sessionTable(text, plan, rows) };
}

/** Called under the board-root write lock on mutations; readers report all missing inputs. */
export function loadActiveUsageClaims(root, now = new Date().toISOString(), override) {
  const claims = [];
  const issues = { rootUnavailable: false, invalidClaimBoards: 0 };
  let entries = [];
  if (root) {
    try { entries = fs.readdirSync(root, { withFileTypes: true }); }
    catch { issues.rootUnavailable = true; }
  } else issues.rootUnavailable = true;
  const add = (parsed, workspaceKey) => {
    for (const row of parsed.rows) {
      const claim = activeUsageClaim(row, workspaceKey, parsed.plan, now);
      if (claim) claims.push(claim);
    }
  };
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    try {
      const file = safe(root, entry.name);
      if (file === override?.file) continue;
      const data = read(file)?.replace(/\r\n?/g, "\n");
      if (!data?.includes("Handover-Type: plan-board")) continue;
      const workspace = field(data, "Workspace");
      const identify = value => foreignWorkspaceInfo(value) ?? workspaceInfo(value);
      const parsed = parseBoard(data, workspace, identify);
      if (parsed.status !== "completed") add(parsed, identify(workspace).prefix);
    } catch { issues.invalidClaimBoards++; }
  }
  if (override) add(override.board, override.workspaceKey);
  return { claims, issues };
}

function setProgressLine(text, task, key, value) {
  if (!value) return text;
  const progress = block(text, "PROGRESS", task);
  const pattern = new RegExp("^- " + key + ":.*$", "m");
  const updated = pattern.test(progress.raw) ? progress.raw.replace(pattern, () => value)
    : progress.raw.replace(`<!-- START-PLAN:PROGRESS:${task}:BEGIN -->\n`, match => match + value + "\n");
  return text.replace(progress.raw, () => updated);
}

function controlBoardDispatch({ p, file, workspaceKey, parsed, task, targets, now }) {
  const row = parsed.rows.find(item => item.task === task);
  const claim = activeUsageClaim(row, workspaceKey, parsed.plan, now);
  const db = p.ledgerDb ?? defaultLedgerPath();
  const known = targets.some(target => target.accountId) && fs.existsSync(db);
  const active = known ? loadActiveUsageClaims(p.root, now, { file, board: parsed, workspaceKey }) : { claims: [], issues: {} };
  const evaluations = checkMonthlyControl({ db, boardRoot: p.root,
    claims: active.claims, targets: targets.map(target => ({ ...target, taskUsd: claim?.accounts.find(item =>
      item.host === target.host && item.accountId === target.accountId)?.remainingUsd })), now, claimIssues: active.issues,
    bindingOverride: { file, bindings: parsed.rows.flatMap(item => item.usageBindings) } });
  if (!claim) {
    const missing = evaluations.map(result => ({ ...result, warnings: [...result.warnings, "dispatch_claim_missing"] }));
    if (missing.some(result => result.requiresConfirmation)) fail("MONTHLY_BUDGET_CONFIRMATION_REQUIRED: " + JSON.stringify(missing));
    return { evaluations: missing, approvals: row.usageApprovals };
  }
  const accepted = acceptMonthlyApprovals({ evaluations, previous: row.usageApprovals, provided: p.usageApprovals ?? [],
    claim: row.claim, claimKey: claim?.claimKey, now });
  if (accepted.unresolved.length) fail("MONTHLY_BUDGET_CONFIRMATION_REQUIRED: " + JSON.stringify(accepted.unresolved));
  return accepted;
}
// Mechanical wave candidates only; COORD still judges checkpoints, isolation and evidence.
function waves(rows, eligible) {
  const occupied = new Map();
  const excluded = [];
  for (const r of rows.filter((x) => x.status === "in_progress")) {
    if (r.resources === null)
      return {
        candidates: [],
        excluded: eligible
          .filter((x) => x.status === "ready")
          .map((x) => ({
            task: x.task,
            reason: "in_progress_resources_unknown:" + r.task,
          })),
      };
    for (const res of r.resources) occupied.set(res, r.task);
  }
  const candidates = [];
  for (const r of eligible) {
    let reason = null;
    if (r.status !== "ready") reason = "status:" + r.status;
    else if (!/^none$/i.test(r.signOff || ""))
      reason = "sign_off:" + (r.signOff || "unknown");
    else if (r.resources === null) reason = "resources_unknown";
    else {
      const hit = r.resources.find((res) => occupied.has(res));
      if (hit) reason = "resource_conflict:" + hit + "@" + occupied.get(hit);
    }
    if (reason) excluded.push({ task: r.task, reason });
    else {
      candidates.push(r.task);
      for (const res of r.resources) occupied.set(res, r.task);
    }
  }
  return { candidates, excluded };
}
const sessionFields = ["name", "host", "sessionId", "model", "effort", "source"];

/** Claim, budget and optional session registration in one call; every missing input is reported together. */
function claimTask(p) {
  const current = board({ ...p, action: "status" });
  const id = (p.taskId?.split(":")[1] ?? p.task)?.toUpperCase();
  if (!id) fail("TASK_NAME_REQUIRED");
  const task = current.tasks.find((r) => r.task === id);
  if (!task) fail("TASK_NOT_FOUND");
  const problems = [];
  if (typeof p.claim !== "string" || !p.claim.trim() || p.claim === "-" || /[\r\n|]/.test(p.claim)) problems.push("claim_missing");
  if (task.claim !== "-" && task.claim !== p.claim) problems.push("owned_by:" + task.claim);
  if (!["ready", "waiting", "blocked"].includes(task.status)) problems.push("status:" + task.status);
  for (const dep of task.depends)
    if (current.tasks.find((r) => r.task === dep).status !== "completed") problems.push("dependency_incomplete:" + dep);
  // A released claim cannot reuse the budget clock of its previous owner.
  const saved = task.claim === "-" && task.budget?.startedAt ? null : task.budget;
  let budget = p.budget ?? saved ?? {};
  if (budget.accountEstimates !== undefined) {
    // Same normalization as update: a caller may omit estimateAt. Invalid input is reported by budgetReasons.
    try { budget = { ...budget, accountEstimates: normalizeAccountEstimates(budget.accountEstimates, new Date().toISOString(), true) }; }
    catch { /* Reported below with the other problems. */ }
  }
  problems.push(...budgetReasons(budget));
  if (p.session && !p.session.id)
    for (const key of sessionFields)
      if (typeof p.session[key] !== "string" || !p.session[key].trim()) problems.push("session_missing:" + key);
  if (problems.length) fail("CLAIM_BLOCKED: " + problems.join(", "));
  const updated = board({ ...p, action: "update", status: "in_progress", expectedHash: current.hash });
  let registered = {};
  if (p.session) {
    try {
      registered = board({ ...p, action: "register-session", expectedHash: updated.hash, session: { state: "dispatched", ...p.session } });
    } catch (error) { registered = { error: error.message }; }
  }
  // The claim is already saved here, so later failures are reported instead of thrown.
  let result = {};
  try {
    const readback = board({ ...p, action: "validate" });
    result = { hash: readback.hash, task: readback.tasks.find((r) => r.task === id) };
  } catch (error) { result = { hash: registered.hash ?? updated.hash, readbackError: error.message }; }
  const controls = new Map([...(updated.usageControl ?? []), ...(registered.usageControl ?? [])]
    .map((item) => [JSON.stringify([item.host, item.accountId]), item]));
  return {
    signal: registered.error ? "TASK_CLAIMED_SESSION_FAILED"
      : result.readbackError ? "TASK_CLAIMED_READBACK_FAILED" : "TASK_CLAIMED",
    ...result,
    ...(registered.session ? { session: registered.session } : {}),
    ...(registered.error ? { sessionError: registered.error } : {}),
    ...(controls.size ? { usageControl: [...controls.values()] } : {}),
  };
}
export function board(p) {
  if (p.action?.toLowerCase() === "claim") return claimTask(p);
  const workspace = p.workspace || process.cwd();
  const w = workspaceInfo(workspace);
  let plan = p.plan?.toUpperCase(),
    task = p.task?.toUpperCase();
  if (p.taskId) {
    const m = /^([a-z0-9-]+):([a-z0-9-]+)$/i.exec(p.taskId);
    if (!m) fail("INVALID_TASK_ID");
    if (
      (plan && plan !== m[1].toUpperCase()) ||
      (task && task !== m[2].toUpperCase())
    )
      fail("TASK_ID_MISMATCH");
    plan = m[1].toUpperCase();
    task = m[2].toUpperCase();
  }
  if (!p.root) fail("HANDOVER_ROOT_REQUIRED");
  let name = p.file;
  if (name) {
    name = path.relative(p.root, path.resolve(name)).split(path.sep).join("/");
  } else {
    if (!plan) fail("PLAN_ID_REQUIRED");
    name = `${w.prefix}--${plan.toLowerCase()}.md`;
    if (read(safe(p.root, name)) === null) {
      const legacy = `${workspaceInfo(workspace, true).prefix}--${plan.toLowerCase()}.md`;
      if (read(safe(p.root, legacy)) !== null) name = legacy;
    }
  }
  const file = safe(p.root, name),
    action = (p.action || "status").toLowerCase();
  return locked(p.root, () => {
    const original = read(file);
    if (original === null) fail("PLAN_NOT_FOUND: " + file + "; root must be the board directory (usually <vault>/plan-boards), not the vault parent");
    if (action === "hash") {
      if (!task) fail("TASK_NAME_REQUIRED");
      const b = block(original.replace(/\r\n?/g, "\n"), "TASK", task),
        c = block(b.body, "CONTRACT", task);
      return {
        signal: "CONTRACT_HASH",
        computed: contractHash(c.body),
        stored: field(b.body, "Contract-SHA256"),
      };
    }
    const b = parseBoard(original, workspace);
    if (plan && b.plan !== plan) fail("PLAN_ID_MISMATCH");
    const eligible = b.rows
      .filter(
        (r) =>
          ["ready", "waiting"].includes(r.status) &&
          r.depends.every(
            (d) => b.rows.find((x) => x.task === d).status === "completed",
          ),
      )
      .sort((a, b) => a.priority.localeCompare(b.priority));
    if (["status", "validate", "resolve"].includes(action)) {
      const wave = waves(b.rows, eligible);
      return {
        signal:
          action === "validate"
            ? "PLAN_BOARD_VALID"
            : action === "resolve"
              ? "PLAN_RESOLVED"
              : "PLAN_STATUS",
        path: file,
        hash: sha(original),
        plan_id: b.plan,
        revision: b.revision,
        plan_status: b.status,
        tasks: b.rows.map(({ raw, block, contract, done, extra, ...r }) => r),
        sessions: b.sessions,
        next_tasks: eligible
          .filter((r) => r.priority === eligible[0]?.priority)
          .map((r) => `${b.plan}:${r.task}`),
        wave_candidates: wave.candidates.map((t) => `${b.plan}:${t}`),
        wave_excluded: wave.excluded.map((x) => ({
          ...x,
          task: `${b.plan}:${x.task}`,
        })),
      };
    }
    if (action === "register-session") {
      if (sha(original) !== p.expectedHash) fail("PLAN_CONCURRENT_UPDATE");
      const now = new Date().toISOString();
      const registration = registerSession(b, task, p, now, randomUUID);
      const entry = b.rows.find(row => row.task === task);
      const bindings = registerUsageBinding(entry.usageBindings, { session: registration.session,
        input: p.session, task: entry, plan: b.plan, workspaceKey: w.prefix, now });
      const updated = setProgressLine(registration.text, task, "Usage-Bindings", bindingLine(bindings));
      let next = updated
        .replace(/^- Plan-Revision:.*$/m, `- Plan-Revision: ${b.revision + 1}`)
        .replace(/^- Updated:.*$/m, `- Updated: ${now}`);
      const parsed = parseBoard(next, workspace);
      let usageControl;
      if (registration.session.state === "dispatched") {
        const previous = entry.usageBindings.find(item => item.registrationId === registration.session.id && item.endedAt === null);
        const current = bindings.find(item => item.registrationId === registration.session.id && item.endedAt === null);
        const accountId = current ? current.accountId : p.session?.accountId ?? null;
        const targets = [{ host: current?.host ?? registration.session.host, accountId,
          ...(!current && accountId ? { additionalUsd: null } : {}),
          newDispatch: !previous || previous.accountId !== accountId }];
        const result = controlBoardDispatch({ p, file, workspaceKey: w.prefix, parsed, task, targets, now });
        usageControl = result.evaluations;
        next = setProgressLine(next, task, "Usage-Approvals", approvalLine(result.approvals));
      }
      parseBoard(next, workspace);
      const output = original.includes("\r\n") ? next.replace(/\n/g, "\r\n") : next;
      atomic(file, output, sha(original));
      return { signal: "SESSION_REGISTERED", hash: sha(output), session: registration.session, ...(usageControl ? { usageControl } : {}) };
    }
    if (action === "complete") {
      if (sha(original) !== p.expectedHash) fail("PLAN_CONCURRENT_UPDATE");
      if (b.status === "completed") fail("PLAN_ALREADY_COMPLETED");
      if (!b.rows.every((r) => r.status === "completed")) fail("PLAN_TASKS_INCOMPLETE");
      if (typeof p.reviewer !== "string" || !p.reviewer.trim() ||
          typeof p.evidence !== "string" || !p.evidence.trim() ||
          !Array.isArray(p.inflight) || p.inflight.length !== 0)
        fail("PLAN_ACCEPTANCE_REQUIRED");
      const now = new Date().toISOString();
      const clean = (v) => v.replace(/[\r\n|]/g, " ");
      const next = b.text
        .replace(/^- Plan-Status:.*$/m, "- Plan-Status: completed")
        .replace(/^- Plan-Revision:.*$/m, `- Plan-Revision: ${b.revision + 1}`)
        .replace(/^- Updated:.*$/m, `- Updated: ${now}`)
        + `\n## Plan acceptance\n- Reviewer: ${clean(p.reviewer)}\n- Evidence: ${clean(p.evidence)}\n- Inflight: []\n- Completed: ${now}\n`;
      parseBoard(next, workspace);
      const migrated = b.summary && !b.rows[0].extra
        ? renderSessionTable(parseBoard(next, workspace))
        : next;
      atomic(file, migrated, sha(original));
      return { signal: "PLAN_COMPLETED", hash: sha(migrated), plan_id: b.plan };
    }
    if (action !== "update") fail("UNSUPPORTED_ACTION");
    if (sha(original) !== p.expectedHash) fail("PLAN_CONCURRENT_UPDATE");
    const r = b.rows.find((r) => r.task === task);
    if (!r) fail("TASK_NOT_FOUND");
    if (r.status === "completed") fail("TASK_ALREADY_COMPLETED");
    if (!states.includes(p.status)) fail("INVALID_STATUS");
    if (r.claim !== "-" && r.claim !== p.claim) fail("TASK_ALREADY_CLAIMED");
    if (
      ["in_progress", "completed"].includes(p.status) &&
      r.depends.some(
        (d) => b.rows.find((x) => x.task === d).status !== "completed",
      )
    )
      fail("TASK_DEPENDENCY_BLOCKED");
    if (
      p.status === "completed" &&
      (r.status !== "in_progress" ||
        typeof p.evidence !== "string" ||
        !p.evidence.trim())
    )
      fail("COMPLETION_EVIDENCE_REQUIRED");
    const claim = ["ready", "waiting"].includes(p.status)
      ? "-"
      : p.claim || r.claim;
    if (
      p.status === "in_progress" &&
      (!claim || claim === "-" || /[\n|]/.test(claim))
    )
      fail("CLAIM_REQUIRED");
    const clean = (s) => String(s || "none").replace(/[\r\n|]/g, " ");
    const now = new Date().toISOString();
    const progressBefore = block(r.block.body, "PROGRESS", task);
    let budgetLine = progressBefore.body.split("\n").filter(l => /^- Budget:/.test(l)).join("\n");
    let budget = r.budget;
    if (p.budget !== undefined) {
      const inputBudget = { ...p.budget };
      if (inputBudget.accountEstimates !== undefined) {
        try { inputBudget.accountEstimates = normalizeAccountEstimates(inputBudget.accountEstimates, now, true); }
        catch { fail("DISPATCH_BUDGET_REQUIRED: budget_invalid:accountEstimates"); }
      } else if (r.claim !== "-" && r.claim === claim && r.budget?.accountEstimates !== undefined) {
        inputBudget.accountEstimates = r.budget.accountEstimates;
      }
      const reasons = budgetReasons(inputBudget);
      if (reasons.length) fail("DISPATCH_BUDGET_REQUIRED: " + reasons.join(", "));
      budget = Object.fromEntries(budgetKeys.filter(k => inputBudget[k] !== undefined).map(k => [k, inputBudget[k]]));
      const oldConfig = r.budget && Object.fromEntries(budgetKeys.filter(k => r.budget[k] !== undefined).map(k => [k, r.budget[k]]));
      if (budgetLine && JSON.stringify(oldConfig) !== JSON.stringify(budget) &&
          (typeof p.budgetReason !== "string" || !p.budgetReason.trim()))
        fail("BUDGET_CHANGE_REASON_REQUIRED");
      if (r.budget?.startedAt) budget.startedAt = r.budget.startedAt;
    }
    if (p.status === "in_progress" && r.status !== "in_progress") {
      // A released claim needs an explicit fresh budget; resuming blocked keeps its clock.
      if (r.claim === "-" && r.budget?.startedAt && p.budget === undefined)
        fail("DISPATCH_BUDGET_REQUIRED: new claim requires a fresh budget");
      const reasons = budgetReasons(budget);
      if (reasons.length) fail("DISPATCH_BUDGET_REQUIRED: " + reasons.join(", "));
      budget = { ...budget, startedAt: r.claim === "-" ? now : budget.startedAt || now };
      const check = progressBudget("- Budget: " + JSON.stringify(budget));
      if (!check.dispatch.budget_ready) fail("DISPATCH_BUDGET_REQUIRED: " + check.dispatch.reasons.join(", "));
    }
    if (p.budget !== undefined || (p.status === "in_progress" && r.status !== "in_progress"))
      budgetLine = "- Budget: " + JSON.stringify(budget);
    let changed = r.block.raw
      .replace(/^- Status:.*$/m, `- Status: ${p.status}`)
      .replace(/^- Claim-ID:.*$/m, () => `- Claim-ID: ${claim}`)
      .replace(/^- Task-Revision:.*$/m, `- Task-Revision: ${r.revision + 1}`);
    const progress = block(changed, "PROGRESS", task);
    // Keep earlier progress as one-line history entries so evidence is never overwritten.
    const lines = progress.body.split("\n").filter((l) => l.trim());
    const at = lines.findIndex((l) => /^- History:/.test(l));
    const history = at < 0 ? [] : lines.slice(at + 1);
    const current = (at < 0 ? lines : lines.slice(0, at))
      .filter(l => !/^- Usage-Bindings:/.test(l))
      .filter(l => !/^- Usage-Approvals:/.test(l))
      .filter(l => !/^- Budget:/.test(l) || l !== budgetLine)
      .map((l) => l.replace(/^\s*-\s*/, "").trim())
      .join("; ");
    if (p.budget !== undefined && p.budgetReason)
      history.unshift(`  - Budget change: ${clean(p.budgetReason)}`);
    if (current)
      history.unshift(`  - r${r.revision} ${r.status}: ${clean(current)}`);
    const usageLine = bindingLine(transitionUsageBindings(r.usageBindings, r, p.status, claim, now));
    const approvalsLine = approvalLine(r.usageApprovals);
    changed = changed.replace(
      progress.raw,
      () => `<!-- START-PLAN:PROGRESS:${task}:BEGIN -->\n- Updated: ${now}\n- Summary: ${clean(p.summary)}\n- Evidence: ${clean(p.evidence)}\n${budgetLine ? budgetLine + "\n" : ""}${usageLine ? usageLine + "\n" : ""}${approvalsLine ? approvalsLine + "\n" : ""}${history.length ? "- History:\n" + history.join("\n") + "\n" : ""}<!-- START-PLAN:PROGRESS:${task}:END -->`,
    );
    let next = b.text
      .replace(r.block.raw, () => changed)
      .replace(
        r.raw,
        () => `| ${p.status === "completed" ? "[x]" : "[ ]"} | ${task} | ${p.status} | ${claim} | ${r.revision + 1} | ${now} |${r.extra || ""}`,
      );
    next = next
      .replace(/^- Plan-Revision:.*$/m, `- Plan-Revision: ${b.revision + 1}`)
      .replace(
        /^- Plan-Status:.*$/m,
        "- Plan-Status: active",
      )
      .replace(/^- Updated:.*$/m, `- Updated: ${now}`);
    const updated = parseBoard(next, workspace);
    if (b.summary && !r.extra) next = renderSessionTable(updated);
    let usageControl;
    if (p.status === "in_progress") {
      const proposed = activeUsageClaim(updated.rows.find(row => row.task === task), w.prefix, b.plan, now);
      const prior = dispatchTargets(activeUsageClaim(r, w.prefix, b.plan, now));
      const targets = dispatchTargets(proposed).map(target => ({ ...target,
        newDispatch: r.status !== "in_progress" || !prior.some(item => item.host === target.host && item.accountId === target.accountId) }));
      const result = controlBoardDispatch({ p, file, workspaceKey: w.prefix, parsed: updated, task, targets, now });
      usageControl = result.evaluations;
      next = setProgressLine(next, task, "Usage-Approvals", approvalLine(result.approvals));
    }
    parseBoard(next, workspace);
    atomic(file, next, sha(original));
    return {
      signal: "TASK_STATUS_UPDATED",
      hash: sha(next),
      task_id: `${b.plan}:${task}`,
      status: p.status,
      claim_id: claim,
      ...(usageControl ? { usageControl } : {}),
    };
  });
}
