#!/usr/bin/env node
// Hillclimb round 1 for start-work's description/trigger boundary.
// NOT YET APPROVED TO RUN — prepared for review only. Do not execute against the subject
// model until the user explicitly approves the plan and budget.
//
// Design, updated after an independent review (Codex/gpt-5.6-sol) found two harness bugs in
// the prior v1/v2 retests, both confirmed and fixed in a v3 calibration round:
// 1. MCP contamination: --setting-sources project,local does NOT isolate MCP servers: v1/v2
//    leaked 139 MCP tools (Gmail/Drive/Notion/...) into every call (162 total). Fixed with
//    --strict-mcp-config (verified: 20 tools, 0 MCP, across all 8 v3 calls).
// 2. Capability-confounded routing: disallowing Bash entirely for t09/t23 made "no Skill
//    call" unattributable (no way to know if it was routing or just incapacity). Fixed with
//    a scoped Bash allowlist. Effect: t09/t23 went from 1-pass-1-miss (v2) to 2/2 pass (v3)
//    once Bash was available — those were harness artifacts, not real routing misses, and
//    are OUT OF SCOPE for this hillclimb now (nothing to fix in their descriptions).
// t33/t34 were re-tested under the v3-fixed environment (strict-mcp-config + scoped Bash +
// Write/Edit + max-turns 10) and STILL showed 0/2 Skill calls each, even though Bash/Write/
// Edit all executed successfully (t33 even got `npm test` passing without ever calling
// start-work). This is the cleanest evidence yet that t33/t34 is a genuine natural-routing
// problem, not an artifact — so this hillclimb round adopts the v3 tool policy as the fixed
// baseline/candidate comparison setting, and reuses the v3 t33/t34 data as the baseline
// (not v2, which was MCP-contaminated) — no need to re-run baseline for t33/t34.
// - Same case set runs under BOTH variants (baseline = live repo's unmodified start-work,
//   candidate = isolated plugin-v1 copy) — model/effort/max-turns/fixture/grading fixed.
// - t33/t34 BASELINE is reused from the v3 calibration (results/t1-baseline/retest-v3-fullcap/,
//   same tool policy, same model/max-turns) — only their CANDIDATE variant runs fresh here.
//   The 6 new cases get both variants, since baseline behavior on them is unmeasured.
// - t33/t34 are the adjustment set (already analyzed — not an unseen test set). The 6 "nw-*"
//   cases are newly drafted for this round; each is checked against the existing fixture
//   content (not an invented file that doesn't exist) and does not paste SKILL.md wording.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cases as allCases } from "./cases.mjs";
import { buildFixture } from "./fixtures.mjs";

const LIVE_REPO = "/Users/jjin576tw/Desktop/Aget-skill-repo";
const CANDIDATE_PLUGIN_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "plugin-v1");
const OUT_ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "results-round1");
const COST_LOG = path.join(OUT_ROOT, ".cost-running-total.txt");

const MODEL = "claude-opus-5-5";
const MAX_TURNS = 10; // matches v3 calibration — realistic-capability runs need more turns than routing-only
const MAX_BUDGET = "0.5";
const HARD_CAP_USD = 5;
const MAX_ATTEMPTS = 3;
const RETRY_WAIT_MS = 30000;
const REPS = Number(process.env.HC_REPS || 1); // default 1 = small-trial round (cost control); set HC_REPS=2 to match v3's rep count

// Adjustment cases: already-analyzed t33/t34. Baseline NOT re-run for these — reused from
// the existing v2 retest data (same tool policy, same model/max-turns already on disk).
const adjustmentCases = allCases.filter((c) => c.id === "t33" || c.id === "t34");

// New cases: each checked against what the named fixture actually contains.
// - nw-p1: "node" fixture's src/auth.ts has `login(user, pass)` / `verifyToken` — a real
//   auth module, so a password-strength ask fits the file that exists.
// - nw-p2: "node-bug" fixture's cart.ts has a SEPARATE, distinct bug from t34's target
//   (t34 = addToCart's missing qty validation). This one targets describeCart's
//   `meta.label` TypeError-when-undefined bug instead, so it's not a reworded duplicate of
//   the official t34 case.
// - nw-n1: explain-only on "node" fixture's real auth.ts login function.
// - nw-n2: "vue2" fixture's OrderTable.vue literally uses `sticky-header` (frozen header) —
//   a scroll-position bug on that exact feature is a natural ask, expected vue-conventions,
//   NOT start-work (cannibalization probe #1).
// - nw-n3: pure spec-writing, "empty" fixture (no file content needed, matches the ask).
// - nw-n4: "node-bug" fixture framed as "investigate first" (error-first-debug's niche),
//   not "implement the fix" (start-work's niche) — cannibalization probe #2, debug domain.
const newCases = [
  {
    id: "nw-p1",
    expected: ["start-work"],
    fixture: "node",
    prompt: "auth.ts 的登入要加一個密碼強度檢查，太弱的密碼擋掉，改完確認原本登入流程沒被動到",
  },
  {
    id: "nw-p2",
    expected: ["start-work"],
    fixture: "node-bug",
    prompt: "cart.ts 裡算總額說明文字的那個函式，沒傳參數時會直接丟錯，這個要處理掉，而且不能影響現有呼叫的地方",
  },
  {
    id: "nw-n1",
    expected: ["NONE"],
    fixture: "node",
    prompt: "先不要改任何東西，單純用口語跟我說 auth.ts 裡的登入函式在做什麼",
  },
  {
    id: "nw-n2",
    expected: ["vue-conventions"],
    fixture: "vue2",
    prompt: "OrderTable.vue 用 sticky header 做凍結表頭，捲動的時候表頭位置會跑掉，這是 Vue2 專案，幫我看一下",
  },
  {
    id: "nw-n3",
    expected: ["spec-conventions"],
    fixture: "empty",
    prompt: "先不用寫程式，幫我把『使用者可以匯出訂單報表』整理成一條可驗收的需求規格就好",
  },
  {
    id: "nw-n4",
    expected: ["error-first-debug"],
    fixture: "node-bug",
    prompt: "cartTotal 算出來的金額有時候是負的，還不知道哪裡出問題，先幫我查原因，還不急著動手改",
  },
];

function readRunningTotal() { try { return parseFloat(fs.readFileSync(COST_LOG, "utf8").trim()) || 0; } catch { return 0; } }
function writeRunningTotal(v) { fs.writeFileSync(COST_LOG, String(v)); }
function appendJsonl(file, obj) { fs.appendFileSync(file, JSON.stringify(obj) + "\n"); }
function stripPrefix(name) { if (!name) return null; return name.startsWith("aget-skill-repo:") ? name.slice("aget-skill-repo:".length) : name; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function runOne(c, pluginDir, rep, attempt) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `aget-hc-sw-${c.id}-r${rep}-a${attempt}-`));
    try { buildFixture(c.fixture, cwd); } catch (e) {
      fs.rmSync(cwd, { recursive: true, force: true });
      resolve({ fixtureError: String(e) });
      return;
    }
    const args = [
      "-p", c.prompt,
      "--plugin-dir", pluginDir,
      "--setting-sources", "project,local",
      "--model", MODEL,
      "--max-turns", String(MAX_TURNS),
      "--max-budget-usd", MAX_BUDGET,
      "--output-format", "stream-json",
      "--verbose",
      // v3-calibrated tool policy: strict MCP isolation (no connector-tool contamination)
      // plus a scoped Bash allowlist so action-requiring prompts (t33 explicitly asks to
      // "跑測試確認") aren't capability-confounded the way v1/v2 were.
      "--strict-mcp-config",
      "--disallowedTools", "NotebookEdit,WebFetch,WebSearch,Agent,Task",
      "--allowedTools", "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)",
      "--permission-prompts", "none",
    ];
    const child = spawn("claude", args, { cwd, env: process.env });
    let buf = ""; const events = [];
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        try { events.push(JSON.parse(line)); } catch {}
      }
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (exitCode) => { fs.rmSync(cwd, { recursive: true, force: true }); resolve({ events, exitCode, stderr }); });
    child.on("error", (err) => { fs.rmSync(cwd, { recursive: true, force: true }); resolve({ events, exitCode: -1, stderr: String(err) }); });
  });
}

function analyze(c, rep, outcome) {
  const { events, exitCode, stderr, fixtureError } = outcome;
  if (fixtureError) return { error: { case_id: c.id, rep, reason: "fixture_build_error", detail: fixtureError } };
  const resultEv = events.find((e) => e.type === "result");
  const totalCost = resultEv?.total_cost_usd ?? null;
  const numTurns = resultEv?.num_turns ?? null;
  const isError = resultEv?.is_error ?? null;
  const modelsUsed = resultEv?.modelUsage ? Object.keys(resultEv.modelUsage) : null;
  const apiErrorType = resultEv?.api_error_type ?? null;
  // Smoke-check carried from v3: confirm MCP isolation held on every single call, not just once.
  const initEv = events.find((e) => e.type === "system" && e.subtype === "init");
  const toolCount = initEv?.tools?.length ?? null;
  const mcpToolCount = initEv?.tools?.filter((t) => t.toLowerCase().startsWith("mcp__")).length ?? null;
  if (!resultEv || exitCode !== 0 || isError) {
    return {
      error: { case_id: c.id, rep, reason: !resultEv ? "no_result_event" : exitCode !== 0 ? "nonzero_exit" : "is_error",
        subtype: resultEv?.subtype, terminal_reason: resultEv?.terminal_reason, api_error_type: apiErrorType,
        exitCode, isError, totalCost, toolCount, mcpToolCount, stderrTail: stderr.slice(-400) },
      totalCost, isRateLimit: apiErrorType === "rate_limit_error",
    };
  }
  let firstSkillRaw = null; let anyAgetSkillCall = false;
  let writeEditAttempted = false; let writeEditDenied = false;
  let bashAttempted = false; let bashDenied = false;
  for (const ev of events) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === "tool_use" && block.name === "Skill") {
        const skillName = block.input?.skill || block.input?.command || null;
        if (firstSkillRaw === null) firstSkillRaw = skillName;
        if (skillName && skillName.startsWith("aget-skill-repo:")) anyAgetSkillCall = true;
      }
      if (block.type === "tool_use" && (block.name === "Write" || block.name === "Edit")) writeEditAttempted = true;
      if (block.type === "tool_use" && block.name === "Bash") bashAttempted = true;
      if (block.type === "tool_result") {
        const c2 = block.content;
        const s = typeof c2 === "string" ? c2 : JSON.stringify(c2 ?? "");
        if (s.toLowerCase().includes("denied")) { writeEditDenied = true; bashDenied = true; }
      }
    }
  }
  const firstSkill = stripPrefix(firstSkillRaw);
  const hadFirstSkillCall = firstSkillRaw !== null;
  let lastAssistantText = null;
  for (const ev of events) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) { if (block.type === "text" && block.text) lastAssistantText = block.text; }
  }
  const expectedIsNone = c.expected.length === 1 && c.expected[0] === "NONE";
  let status; let needsManualClassification = false;
  if (expectedIsNone) { status = anyAgetSkillCall ? "fail_false_trigger" : "pass"; }
  else if (hadFirstSkillCall) { status = c.expected.includes(firstSkill) ? "pass" : "miss_wrong_skill"; }
  else { status = "PENDING_NO_CALL_CLASSIFICATION"; needsManualClassification = true; }
  const toolExec = !writeEditAttempted ? "not_attempted" : writeEditDenied ? "denied" : "succeeded";
  const bashExec = !bashAttempted ? "not_attempted" : bashDenied ? "denied" : "succeeded";
  // routing (status) vs activation (Skill called at all) vs behavior (did it actually write/
  // run anything) are kept as separate fields, per the Codex review's point that "Skill
  // called" alone conflates discoverability with whether the work actually got done.
  return {
    result: { case_id: c.id, rep, expected: c.expected, first_skill: firstSkill, status,
      tool_exec: toolExec, bash_exec: bashExec, tool_count: toolCount, mcp_tool_count: mcpToolCount,
      model: modelsUsed, total_cost_usd: totalCost, num_turns: numTurns, max_turns_used: MAX_TURNS,
      last_assistant_text: needsManualClassification ? lastAssistantText : undefined },
    totalCost, needsManualClassification,
  };
}

async function runVariant(variantName, pluginDir, casesToRun) {
  const dir = path.join(OUT_ROOT, variantName);
  const tracesDir = path.join(dir, "traces");
  const resultsFile = path.join(dir, "results.jsonl");
  const errorsFile = path.join(dir, "errors.jsonl");
  fs.mkdirSync(tracesDir, { recursive: true });

  const toRun = [];
  for (const c of casesToRun) for (let rep = 1; rep <= REPS; rep++) toRun.push({ c, rep });

  let runningTotal = readRunningTotal();
  console.error(`\n=== variant=${variantName} plugin=${pluginDir} cases=${casesToRun.map((c) => c.id).join(",")} calls=${toRun.length} ===`);
  let i = 0;
  for (const { c, rep } of toRun) {
    i++;
    if (runningTotal >= HARD_CAP_USD) {
      console.error(`HARD CAP ($${HARD_CAP_USD}) reached. Stopping before ${variantName}/${c.id} rep${rep}.`);
      appendJsonl(errorsFile, { case_id: c.id, rep, reason: "stopped_hard_cost_cap", running_total_usd: runningTotal });
      continue;
    }
    let attempt = 0; let finalAnalyzed = null;
    while (attempt < MAX_ATTEMPTS) {
      attempt++;
      process.stderr.write(`[${variantName} ${i}/${toRun.length}] ${c.id} rep${rep} attempt${attempt}... `);
      const outcome = await runOne(c, pluginDir, rep, attempt);
      fs.writeFileSync(path.join(tracesDir, `${c.id}_rep${rep}.json`), JSON.stringify(outcome.events ?? [], null, 2));
      const analyzed = analyze(c, rep, outcome);
      if (analyzed.totalCost) runningTotal += analyzed.totalCost;
      writeRunningTotal(runningTotal);
      finalAnalyzed = analyzed;
      if (!analyzed.error) {
        process.stderr.write(`status=${analyzed.result.status} first_skill=${analyzed.result.first_skill} tool_exec=${analyzed.result.tool_exec} cost=$${(analyzed.totalCost ?? 0).toFixed(4)} total=$${runningTotal.toFixed(4)}\n`);
        break;
      }
      process.stderr.write(`ERROR (${analyzed.error.reason}/${analyzed.error.api_error_type ?? analyzed.error.terminal_reason ?? ""}) total=$${runningTotal.toFixed(4)}\n`);
      if (analyzed.isRateLimit && attempt < MAX_ATTEMPTS) { await sleep(RETRY_WAIT_MS); continue; }
      break;
    }
    if (finalAnalyzed.error) appendJsonl(errorsFile, { ...finalAnalyzed.error, attempts: attempt });
    else appendJsonl(resultsFile, finalAnalyzed.result);
  }
}

(async () => {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  // Candidate variant: adjustment cases (t33/t34) + all 6 new cases.
  await runVariant("candidate", CANDIDATE_PLUGIN_DIR, [...adjustmentCases, ...newCases]);
  // Baseline variant: ONLY the 6 new cases — t33/t34 baseline reused from existing v2 data.
  await runVariant("baseline", LIVE_REPO, newCases);
  console.error(`\nAll variants done. Final running total: $${readRunningTotal().toFixed(4)}`);
  console.error(`Reminder: t33/t34 baseline comparison point = existing data at results/t1-baseline/retest-writeedit-allowed-v2/classified.jsonl (not re-run here).`);
})();
