import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { board, contractHash, parseBoard } from "../scripts/lib/board.mjs";
import { digest, workspaceInfo } from "../scripts/lib/files.mjs";
const budget = { model: "claude-sonnet-5-5", effort: "medium", maxMinutes: 60,
  maxRepairRounds: 2, verification: "node --test", approval: "local checks authorized", tokenEstimate: "unknown", costEstimate: "unknown" };
function fixture(t, depends = "A") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aget-board-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "handovers");
  fs.mkdirSync(root);
  let text = `# Plan\n- Handover-Type: plan-board\n- Workspace: \`${dir}\`\n- Plan-ID: PLAN-P01\n- Plan-Status: active\n- Plan-Revision: 1\n- Updated: -\n\n| Done | Task | Status | Claim | Revision | Updated |\n|---|---|---|---|---|---|\n| [ ] | A | ready | - | 0 | - |\n| [ ] | B | waiting | - | 0 | - |\n`;
  for (const task of ["A", "B"]) {
    const contract = `- Objective: ${task}\n- Acceptance: verified\n- Priority: P1\n- Depends-On: ${task === "A" ? "NONE" : depends}\n`;
    text += `\n<!-- START-PLAN:TASK:${task}:BEGIN -->\n- Status: ${task === "A" ? "ready" : "waiting"}\n- Claim-ID: -\n- Task-Revision: 0\n- Contract-SHA256: ${contractHash(contract)}\n<!-- START-PLAN:CONTRACT:${task}:BEGIN -->\n${contract}<!-- START-PLAN:CONTRACT:${task}:END -->\n<!-- START-PLAN:PROGRESS:${task}:BEGIN -->\n- Summary: none\n- Evidence: none\n<!-- START-PLAN:PROGRESS:${task}:END -->\n<!-- START-PLAN:TASK:${task}:END -->\n`;
  }
  const file = path.join(root, workspaceInfo(dir).prefix + "--plan-p01.md");
  fs.writeFileSync(file, text);
  return { p: { workspace: dir, root, plan: "PLAN-P01" }, file, text };
}
test("old contract hashing matches normalized CRLF and trim", () => {
  assert.equal(
    contractHash(" \r\n- Objective: 中文\r\n"),
    contractHash("- Objective: 中文"),
  );
});
test("plan without forced INTEGRATION valid; runnable task uses dependencies", (t) => {
  const { p } = fixture(t);
  const x = board(p);
  assert.equal(x.signal, "PLAN_STATUS");
  assert.deepEqual(x.next_tasks, ["PLAN-P01:A"]);
});
test("claim, evidence, complete and immutable contract preserved", (t) => {
  const { p, file, text } = fixture(t);
  const hash = board({ ...p, action: "hash", task: "A" }).computed;
  board({
    ...p,
    action: "update",
    task: "A",
    status: "in_progress",
    claim: "worker",
    budget,
    expectedHash: digest(file),
  });
  assert.throws(
    () =>
      board({
        ...p,
        action: "update",
        task: "A",
        status: "completed",
        claim: "wrong",
        evidence: "test",
        expectedHash: digest(file),
      }),
    /CLAIMED/,
  );
  assert.throws(
    () =>
      board({
        ...p,
        action: "update",
        task: "A",
        status: "completed",
        claim: "worker",
        expectedHash: digest(file),
      }),
    /EVIDENCE/,
  );
  board({
    ...p,
    action: "update",
    task: "A",
    status: "completed",
    claim: "worker",
    evidence: "tests passed",
    expectedHash: digest(file),
  });
  assert.equal(board({ ...p, action: "hash", task: "A" }).computed, hash);
  assert.deepEqual(board(p).next_tasks, ["PLAN-P01:B"]);
  assert.throws(
    () =>
      board({
        ...p,
        action: "update",
        task: "A",
        status: "ready",
        expectedHash: digest(file),
      }),
    /ALREADY_COMPLETED/,
  );
});
test("stale version, dependency bypass and hash tampering rejected", (t) => {
  const { p, file } = fixture(t);
  assert.throws(
    () =>
      board({
        ...p,
        action: "update",
        task: "A",
        status: "in_progress",
        claim: "x",
        expectedHash: "wrong",
      }),
    /CONCURRENT/,
  );
  assert.throws(
    () =>
      board({
        ...p,
        action: "update",
        task: "B",
        status: "in_progress",
        claim: "x",
        expectedHash: digest(file),
      }),
    /DEPENDENCY/,
  );
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, "utf8")
      .replace("- Objective: A", "- Objective: changed"),
  );
  assert.throws(() => board(p), /hash/);
});
test("self dependency and row/block mismatch rejected", (t) => {
  const { p } = fixture(t, "B");
  assert.throws(() => board(p), /CYCLE/);
});
test("Windows-normalized legacy prefix resolved without renaming", (t) => {
  const { p, file } = fixture(t);
  const legacy = path.join(
    p.root,
    workspaceInfo(p.workspace, true).prefix + "--plan-p01.md",
  );
  fs.renameSync(file, legacy);
  assert.equal(board(p).path, fs.realpathSync(legacy));
});
function waveFixture(t, tasks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aget-wave-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "handovers");
  fs.mkdirSync(root);
  let text = `# Plan\n- Handover-Type: plan-board\n- Workspace: \`${dir}\`\n- Plan-ID: WAVE-P01\n- Plan-Status: active\n- Plan-Revision: 1\n- Updated: -\n\n| Done | Task | Status | Claim | Revision | Updated |\n|---|---|---|---|---|---|\n`;
  for (const x of tasks)
    text += `| [ ] | ${x.id} | ${x.status || "ready"} | ${x.claim || "-"} | 0 | - |\n`;
  for (const x of tasks) {
    const contract = `- Objective: ${x.id}\n- Acceptance: verified\n- Priority: P1\n- Depends-On: NONE\n${x.extra || ""}`;
    text += `\n<!-- START-PLAN:TASK:${x.id}:BEGIN -->\n- Status: ${x.status || "ready"}\n- Claim-ID: ${x.claim || "-"}\n- Task-Revision: 0\n- Contract-SHA256: ${contractHash(contract)}\n<!-- START-PLAN:CONTRACT:${x.id}:BEGIN -->\n${contract}<!-- START-PLAN:CONTRACT:${x.id}:END -->\n<!-- START-PLAN:PROGRESS:${x.id}:BEGIN -->\n${x.progress || "- Summary: none\n- Evidence: none\n"}<!-- START-PLAN:PROGRESS:${x.id}:END -->\n<!-- START-PLAN:TASK:${x.id}:END -->\n`;
  }
  const file = path.join(root, workspaceInfo(dir).prefix + "--wave-p01.md");
  fs.writeFileSync(file, text);
  return { p: { workspace: dir, root, plan: "WAVE-P01" }, file };
}
const free = (res) => `- Resources: ${res}\n- Sign-off: none\n`;
test("wave candidates include ready tasks with sign-off none and disjoint resources", (t) => {
  const { p } = waveFixture(t, [
    { id: "A", extra: free("docs/a.md") },
    { id: "B", extra: free("NONE") },
  ]);
  const x = board(p);
  assert.deepEqual(x.wave_candidates, ["WAVE-P01:A", "WAVE-P01:B"]);
  assert.deepEqual(x.wave_excluded, []);
});
test("wave excludes sign-off, unknown resources and legacy boards without new fields", (t) => {
  const { p } = waveFixture(t, [
    { id: "A", extra: "- Resources: NONE\n- Sign-off: user\n" },
    { id: "B", extra: "- Sign-off: none\n" },
    { id: "C" },
  ]);
  const x = board(p);
  assert.deepEqual(x.wave_candidates, []);
  assert.deepEqual(
    x.wave_excluded.map((e) => e.reason),
    ["sign_off:user", "resources_unknown", "sign_off:unknown"],
  );
  assert.deepEqual(x.next_tasks, ["WAVE-P01:A", "WAVE-P01:B", "WAVE-P01:C"]);
  const legacy = fixture(t);
  assert.deepEqual(board(legacy.p).wave_candidates, []);
});
test("wave separates shared resources and respects in-progress holders", (t) => {
  const shared = waveFixture(t, [
    { id: "A", extra: free("worktree:main") },
    { id: "B", extra: free("`worktree:main`, docs/b.md") },
    { id: "C", status: "in_progress", claim: "c1", extra: free("docs/c.md") },
    { id: "D", extra: free("docs/c.md") },
  ]);
  const x = board(shared.p);
  assert.deepEqual(x.wave_candidates, ["WAVE-P01:A"]);
  assert.deepEqual(x.wave_excluded, [
    { task: "WAVE-P01:B", reason: "resource_conflict:worktree:main@A" },
    { task: "WAVE-P01:D", reason: "resource_conflict:docs/c.md@C" },
  ]);
  const unknown = waveFixture(t, [
    { id: "A", extra: free("docs/a.md") },
    { id: "C", status: "in_progress", claim: "c1" },
  ]);
  const y = board(unknown.p);
  assert.deepEqual(y.wave_candidates, []);
  assert.deepEqual(y.wave_excluded, [
    { task: "WAVE-P01:A", reason: "in_progress_resources_unknown:C" },
  ]);
});
test("update keeps earlier progress as history without changing the contract", (t) => {
  const { p, file } = waveFixture(t, [
    {
      id: "A",
      extra: free("docs/a.md"),
      progress:
        "- Summary: manual note\n- Evidence: log.txt\n- Risk: flaky env\n",
    },
  ]);
  const hash = board({ ...p, action: "hash", task: "A" }).computed;
  const step = (status, summary, evidence) =>
    board({
      ...p,
      action: "update",
      task: "A",
      status,
      claim: "w1",
      ...(summary === "started" ? { budget } : {}),
      summary,
      evidence,
      expectedHash: digest(file),
    });
  step("in_progress", "started", "none");
  step("blocked", "waiting on env", "ci#1 red");
  step("in_progress", "resumed", "ci#2 green");
  const text = fs.readFileSync(file, "utf8");
  const history = text
    .split("- History:\n")[1]
    .split("<!--")[0]
    .trimEnd()
    .split("\n");
  assert.equal(history.length, 3);
  assert.match(
    history[0],
    /^ {2}- r2 blocked: .*waiting on env; Evidence: ci#1 red$/,
  );
  assert.match(history[1], /^ {2}- r1 in_progress: .*started/);
  assert.match(
    history[2],
    /^ {2}- r0 ready: Summary: manual note; Evidence: log.txt; Risk: flaky env$/,
  );
  assert.match(text, /- Summary: resumed\n- Evidence: ci#2 green\n- Budget: .*\n- History:/);
  assert.equal(board({ ...p, action: "hash", task: "A" }).computed, hash);
  assert.equal(board({ ...p, action: "validate" }).signal, "PLAN_BOARD_VALID");
});
test("tasks expose optional Model and Effort; legacy boards return null", (t) => {
  const { p } = waveFixture(t, [
    { id: "A", extra: free("NONE") + "- Model: claude-sonnet-5-5（balanced）\n- Effort: medium\n" },
    { id: "B", extra: free("NONE") },
  ]);
  const [a, b] = board({ ...p, action: "validate" }).tasks;
  assert.equal(a.model, "claude-sonnet-5-5（balanced）");
  assert.equal(a.effort, "medium");
  assert.equal(b.model, null);
  assert.equal(b.effort, null);
});

test("plan completion requires explicit acceptance after all tasks, for any executor", (t) => {
  const { p, file } = fixture(t);
  const complete = (extra = {}) => board({ ...p, action: "complete", expectedHash: digest(file), reviewer: "coord", evidence: "AC and sign-off checked; no waivers", inflight: [], ...extra });
  assert.throws(() => complete(), /TASKS_INCOMPLETE/);
  for (const [task, claim] of [["A", "session"], ["B", "subagent"]]) {
    board({ ...p, action: "update", task, claim, budget, status: "in_progress", expectedHash: digest(file) });
    assert.throws(() => board({ ...p, action: "update", task, claim, status: "completed", expectedHash: digest(file) }), /EVIDENCE/);
    board({ ...p, action: "update", task, claim, status: "completed", evidence: "AC observed on current version", expectedHash: digest(file) });
  }
  assert.equal(board(p).plan_status, "active");
  for (const extra of [{ reviewer: "" }, { evidence: "" }, { inflight: null }, { inflight: ["worker"] }])
    assert.throws(() => complete(extra), /ACCEPTANCE_REQUIRED/);
  assert.throws(() => complete({ expectedHash: "stale" }), /CONCURRENT/);
  const evidence = "Integration checked; user waived external scan: unavailable, risk accepted, approval recorded; scan remains unverified";
  assert.equal(complete({ evidence }).signal, "PLAN_COMPLETED");
  assert.equal(board(p).plan_status, "completed");
  assert.ok(fs.readFileSync(file, "utf8").includes(evidence));
  assert.throws(() => complete(), /ALREADY_COMPLETED/);
});

test("completed plan cannot contain unfinished tasks, including legacy boards", (t) => {
  const { p, file, text } = fixture(t);
  fs.writeFileSync(file, text.replace("- Plan-Status: active", "- Plan-Status: completed"));
  assert.throws(() => board(p), /PLAN_STATUS_MISMATCH/);
});

test("dispatch budget gate rejects missing or invalid budgets without changing board", (t) => {
  const { p, file } = fixture(t);
  const original = fs.readFileSync(file, "utf8");
  const update = (extra = {}) => board({ ...p, action: "update", task: "A", claim: "w1", status: "in_progress", expectedHash: digest(file), ...extra });
  const status = board({ ...p, action: "validate" });
  assert.equal(status.signal, "PLAN_BOARD_VALID");
  assert.equal(status.tasks[0].dispatch.budget_ready, false);
  for (const bad of [undefined, null, [], {}, { ...budget, maxMinutes: 0 }, { ...budget, maxMinutes: "60" }, { ...budget, maxRepairRounds: -1 }, { ...budget, approval: "" }, { ...budget, model: "" }]) {
    assert.throws(() => update({ budget: bad }), /DISPATCH_BUDGET_REQUIRED/);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  }
  update({ budget: { ...budget, maxRepairRounds: 0 } });
  const started = board(p).tasks[0];
  assert.equal(started.dispatch.budget_ready, true);
  assert.equal(started.budget.tokenEstimate, "unknown");
  assert.ok(Number.isFinite(Date.parse(started.budget.startedAt)));
});

test("budget persists, blocked resume keeps its clock, changes need a reason", (t) => {
  const { p, file } = fixture(t);
  const hash = board({ ...p, action: "hash", task: "A" }).computed;
  const step = (status, extra = {}) => board({ ...p, action: "update", task: "A", claim: "w1", status, expectedHash: digest(file), ...extra });
  step("in_progress", { budget });
  const startedAt = board(p).tasks[0].budget.startedAt;
  step("in_progress", { summary: "checkpoint" });
  step("blocked");
  step("in_progress");
  assert.equal(board(p).tasks[0].budget.startedAt, startedAt);
  assert.throws(() => step("in_progress", { budget: { ...budget, maxMinutes: 90 } }), /BUDGET_CHANGE_REASON_REQUIRED/);
  step("in_progress", { budget: { ...budget, maxMinutes: 90, approval: "user approved extension" }, budgetReason: "user extended time" });
  assert.equal(board(p).tasks[0].budget.startedAt, startedAt);
  const text = fs.readFileSync(file, "utf8");
  assert.equal((text.match(/^- Budget:/gm) || []).length, 1);
  assert.match(text, /Budget change: user extended time/);
  assert.match(text, /maxMinutes.*60/);
  assert.equal(board({ ...p, action: "hash", task: "A" }).computed, hash);
});

test("expired budget blocks resume, exposes warning and accepts authorized extension", (t) => {
  const startedAt = new Date(Date.now() - 61 * 60000).toISOString();
  const { p, file } = waveFixture(t, [{ id: "A", status: "blocked", claim: "w1", progress: '- Budget: ' + JSON.stringify({ ...budget, startedAt }) + '\n' }]);
  const step = (extra = {}) => board({ ...p, action: "update", task: "A", claim: "w1", status: "in_progress", expectedHash: digest(file), ...extra });
  assert.equal(board(p).tasks[0].dispatch.expired, true);
  assert.throws(() => step(), /budget_expired/);
  step({ budget: { ...budget, maxMinutes: 90, approval: "user approved extension" }, budgetReason: "authorized continuation" });
  assert.equal(board(p).tasks[0].budget.startedAt, startedAt);
  assert.equal(board(p).tasks[0].dispatch.expired, false);
});

test("legacy active claims can report and complete; malformed budget remains readable", (t) => {
  const { p, file } = waveFixture(t, [{ id: "A", status: "in_progress", claim: "legacy", progress: "- Budget: invalid json\n" }]);
  assert.equal(board({ ...p, action: "validate" }).signal, "PLAN_BOARD_VALID");
  assert.deepEqual(board(p).tasks[0].dispatch.reasons, ["budget_invalid_json"]);
  for (const status of ["in_progress", "completed"])
    board({ ...p, action: "update", task: "A", claim: "legacy", status, evidence: "local result", expectedHash: digest(file) });
  assert.equal(board(p).tasks[0].status, "completed");
});

test("wrong root reports the resolved path and plan-boards hint", (t) => {
  const { p } = fixture(t);
  assert.throws(() => board({ ...p, root: p.workspace }), e => /PLAN_NOT_FOUND/.test(e.message) && e.message.includes("plan-boards") && e.message.includes(p.workspace));
});

test("budget, claim and evidence preserve literal replacement characters", (t) => {
  const { p, file } = fixture(t);
  const literal = "$& $$ $' $" + String.fromCharCode(96);
  const claim = "$&";
  const special = { ...budget, verification: literal, approval: literal };
  board({ ...p, action: "update", task: "A", claim, status: "in_progress", budget: special, summary: literal, evidence: literal, expectedHash: digest(file) });
  const task = board(p).tasks[0];
  assert.equal(task.claim, claim);
  assert.equal(task.budget.verification, literal);
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.includes("- Summary: " + literal));
  assert.ok(text.includes("- Evidence: " + literal));
  board({ ...p, action: "update", task: "A", claim, status: "completed", evidence: literal, expectedHash: digest(file) });
  assert.equal(board(p).tasks[0].budget.approval, literal);
});

test("released claim requires explicit budget; blocked legacy cannot resume without one", (t) => {
  const startedAt = new Date(Date.now() - 60000).toISOString();
  const { p, file } = waveFixture(t, [
    { id: "A", status: "in_progress", claim: "w1", progress: "- Budget: " + JSON.stringify({ ...budget, startedAt }) + "\n" },
    { id: "B", status: "blocked", claim: "legacy" },
  ]);
  const step = (task, claim, status, extra = {}) => board({ ...p, action: "update", task, claim, status, expectedHash: digest(file), ...extra });
  step("A", "w1", "ready");
  assert.throws(() => step("A", "w2", "in_progress"), /fresh budget/);
  step("A", "w2", "in_progress", { budget });
  assert.notEqual(board(p).tasks[0].budget.startedAt, startedAt);
  assert.throws(() => step("B", "legacy", "in_progress"), /DISPATCH_BUDGET_REQUIRED/);
  step("B", "legacy", "in_progress", { budget });
});

test("legacy sessions migrate once; task and Session changes preserve the contract", (t) => {
  const { p, file, text } = fixture(t);
  const legacy = "## Session Registry\n\n| Plan-ID | Task-ID | Host | Session-ID | Model | State | Updated |\n" +
    "|---|---|---|---|---|---|---|\n| PLAN-P01 | B | claude-code | old | sonnet | released | - |\n\n";
  fs.writeFileSync(file, text.replace("| Done", legacy + "| Done").replaceAll("\n", "\r\n"));
  const before = board(p);
  assert.equal(before.sessions[0].effort, "unknown");
  const register = { ...p, task: "A", action: "register-session", expectedHash: before.hash,
    taskName: "資料核對", session: { name: "待命執行者", host: "codex", sessionId: "thread",
      model: "gpt-6.2-sol", effort: "xhigh", state: "standby", source: "host-report" } };
  const first = board(register);
  assert.equal(board(p).tasks[0].name, "資料核對");
  assert.equal(board(p).tasks[0].claim, "-");
  assert.equal(board(p).sessions.length, 2);
  assert.match(fs.readFileSync(file, "utf8"), /\r\n<!-- START-PLAN:TASK:/);
  assert.throws(() => board(register), /CONCURRENT_UPDATE/);
  assert.throws(() => board({ ...register, task: "B", expectedHash: first.hash }), /SESSION_CONFLICT/);
  const released = board({ ...register, expectedHash: first.hash,
    session: { id: first.session.id, state: "released" } });
  const reused = board({ ...register, task: "B", expectedHash: released.hash });
  assert.notEqual(first.session.id, reused.session.id);
  board({ ...p, task: "A", action: "update", status: "in_progress", claim: "worker",
    budget, expectedHash: reused.hash });
  assert.equal(board(p).sessions.length, 3);
  assert.equal(board(p).tasks[0].name, "資料核對");
  const hashes = board({ ...p, action: "hash", task: "A" });
  assert.equal(hashes.stored, hashes.computed);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /## Session Registry/);
});

test("usage intervals follow dispatch, account switches, released claims and reused sessions atomically", t => {
  const { p, file } = fixture(t);
  p.ledgerDb = path.join(p.workspace, "fixture-ledger.sqlite");
  const original = digest(file);
  const contract = board({ ...p, action: "hash", task: "A" }).computed;
  assert.deepEqual(board(p).tasks[0].usageBindings, []);
  assert.equal(digest(file), original);
  const step = (status, claim, extra = {}) => board({ ...p, action: "update", task: "A", status, claim,
    expectedHash: digest(file), ...extra });
  const register = session => board({ ...p, action: "register-session", task: "A", session, expectedHash: digest(file) });
  const first = register({ name: "worker", host: "codex", sessionId: "thread-a", model: "gpt-6.2-sol",
    effort: "medium", source: "host-report", state: "standby" });
  assert.deepEqual(board(p).tasks[0].usageBindings, []);
  step("in_progress", "claim-one", { budget });
  register({ id: first.session.id, state: "dispatched", accountId: "account-a", accountClass: "enterprise" });
  register({ id: first.session.id, state: "dispatched" });
  let intervals = board(p).tasks[0].usageBindings;
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].accountId, "account-a");
  register({ id: first.session.id, state: "dispatched", accountId: "account-b" });
  intervals = board(p).tasks[0].usageBindings;
  assert.equal(intervals.length, 2);
  assert.equal(intervals[0].endedAt, intervals[1].startedAt);
  assert.equal(intervals[1].accountClass, "unknown");
  step("ready", "claim-one");
  intervals = board(p).tasks[0].usageBindings;
  assert.equal(intervals[1].claimOutcome, "ready");
  assert.ok(intervals.every(item => item.endedAt !== null));
  register({ id: first.session.id, state: "released" });
  step("in_progress", "claim-two", { budget });
  const second = register({ name: "worker", host: "codex", sessionId: "thread-a", model: "gpt-6.2-sol",
    effort: "medium", source: "host-report", state: "dispatched", accountId: "account-b" });
  assert.notEqual(first.session.id, second.session.id);
  step("completed", "claim-two", { evidence: "fixture" });
  intervals = board(p).tasks[0].usageBindings;
  assert.equal(intervals.length, 3);
  assert.equal(intervals[2].claim, "claim-two");
  assert.equal(intervals[2].claimOutcome, "completed");
  assert.ok(intervals[2].endedAt);
  assert.equal(board({ ...p, action: "hash", task: "A" }).computed, contract);
});

const session = { name: "worker", host: "claude", sessionId: "session-0001", model: "claude-sonnet-5-5", effort: "medium", source: "host-report" };

test("claim saves ownership, budget and session in one call and returns the new hash", (t) => {
  const { p, file } = fixture(t);
  const result = board({ ...p, action: "claim", task: "A", claim: "worker-1", budget, session });
  assert.equal(result.signal, "TASK_CLAIMED");
  assert.equal(result.hash, digest(file));
  assert.equal(result.task.status, "in_progress");
  assert.equal(result.task.claim, "worker-1");
  assert.equal(result.task.dispatch.budget_ready, true);
  assert.equal(result.session.state, "dispatched");
  assert.equal(board(p).sessions.length, 1);
});

test("claim lists every missing input at once and leaves the board unchanged", (t) => {
  const { p, file, text } = fixture(t);
  assert.throws(() => board({ ...p, action: "claim", task: "B", budget: { model: "x" }, session: { host: "claude" } }), (error) => {
    assert.match(error.message, /^CLAIM_BLOCKED: /);
    for (const part of ["claim_missing", "dependency_incomplete:A", "budget_invalid:effort", "budget_invalid:maxMinutes",
      "budget_invalid:maxRepairRounds", "budget_invalid:verification", "budget_invalid:approval",
      "session_missing:name", "session_missing:sessionId"]) assert.ok(error.message.includes(part), part);
    return true;
  });
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

test("claim never takes over an owned task or revives an old budget", (t) => {
  const { p, file } = fixture(t);
  board({ ...p, action: "claim", task: "A", claim: "worker-1", budget });
  const owned = fs.readFileSync(file, "utf8");
  assert.throws(() => board({ ...p, action: "claim", task: "A", claim: "worker-2", budget }), /owned_by:worker-1/);
  assert.throws(() => board({ ...p, action: "claim", task: "A", claim: "worker-1", budget }), /status:in_progress/);
  assert.equal(fs.readFileSync(file, "utf8"), owned);
  board({ ...p, action: "update", task: "A", status: "ready", claim: "worker-1", expectedHash: digest(file) });
  assert.throws(() => board({ ...p, action: "claim", task: "A", claim: "worker-2" }), /budget_invalid:model/);
});

test("claim reports a failed session registration without hiding the saved claim", (t) => {
  const { p } = fixture(t);
  const result = board({ ...p, action: "claim", task: "A", claim: "worker-1", budget, session: { ...session, source: "guess" } });
  assert.equal(result.signal, "TASK_CLAIMED_SESSION_FAILED");
  assert.match(result.sessionError, /PLAN_SESSION_INVALID/);
  assert.equal(board(p).tasks[0].claim, "worker-1");
});

test("claim accepts account estimates without a timestamp and keeps every account's budget result", (t) => {
  const { p } = fixture(t);
  const accountEstimates = [{ host: "claude", accountId: "account-one", remainingUsd: 2 }, { host: "codex", accountId: "account-two", remainingUsd: null }];
  const result = board({ ...p, ledgerDb: path.join(p.workspace, "none.sqlite"), action: "claim", task: "A", claim: "worker-1",
    budget: { ...budget, accountEstimates }, session: { ...session, accountId: "account-one" } });
  assert.equal(result.signal, "TASK_CLAIMED");
  assert.deepEqual(result.usageControl.map((item) => item.host).sort(), ["claude", "codex"]);
});

test("claim still reports the saved claim when the final readback fails", (t) => {
  const { p, file } = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => { rename(from, to); if (path.basename(to) === path.basename(file)) fs.mkdirSync(path.join(p.root, ".aget-write.lock-other")); });
  const result = board({ ...p, action: "claim", task: "A", claim: "worker-1", budget });
  assert.equal(result.signal, "TASK_CLAIMED_READBACK_FAILED");
  assert.match(result.readbackError, /WRITE_LOCKED/);
  assert.equal(result.hash, digest(file));
});
