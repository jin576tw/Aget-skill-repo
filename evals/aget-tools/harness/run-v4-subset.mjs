#!/usr/bin/env node
// v4: copy of retest-v3-fullcap.mjs settings applied to the baseline problem subset @327341c.
// Same tools for QA-type prompts too (Write,Edit,Bash(npm|python3|node *)).
// v4 subset retest, built from Codex's (gpt-5.6-sol) independent review of why v1/v2
// kept needing retries. Two confirmed, previously-undetected harness bugs fixed here:
//
// 1. MCP contamination: v1/v2's init event showed 162 total tools, 139 of them MCP
//    (Gmail/Drive/Notion/Calendar/Claude Docs/etc.) leaking in from this machine's global
//    Claude Code config — --setting-sources project,local does NOT isolate MCP servers.
//    Fixed here with --strict-mcp-config (no --mcp-config given => zero MCP tools).
// 2. Capability-confounded routing test: t09 (needs `npm test`) and t23 (needs python3 to
//    merge/rotate PDFs) were tested with Bash fully disallowed, so a "no Skill call" could
//    never be cleanly attributed to routing vs. "I have no way to do this at all." This round
//    gives t09/t23 a SCOPED Bash allowlist (npm/python3/node only, not open Bash) alongside
//    Write/Edit, so the tool environment matches what the prompt actually asks for.
//
// t33/t34 get the same --strict-mcp-config + scoped-Bash fix for a clean "before" baseline,
// since the v2 data used to source routing comparisons for the start-work hillclimb was
// itself MCP-contaminated (same session config) and t33's prompt explicitly asks to "跑測試確認".
//
// Model, max-turns, max-budget, fixtures, cases, and grading logic are otherwise unchanged
// from v2 — this isolates the two fixes as the only variables.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cases as allCases } from "./cases.mjs";
import { buildFixture } from "./fixtures.mjs";

const REPO = "/Users/jjin576tw/Desktop/Aget-skill-repo";
const OUT_DIR = path.join(REPO, "evals/aget-tools/results/t1-v4-327341c");
const TRACES_DIR = path.join(OUT_DIR, "traces");
const RESULTS_FILE = path.join(OUT_DIR, process.argv.includes("--smoke") ? "smoke.jsonl" : "results.jsonl");
const ERRORS_FILE = path.join(OUT_DIR, "errors.jsonl");
const COST_LOG = path.join(OUT_DIR, ".cost-running-total.txt");

fs.mkdirSync(TRACES_DIR, { recursive: true });

const MODEL = "claude-opus-5-5";
// Smoke test at MAX_TURNS=6 showed the model correctly calling Skill(error-first-debug) for
// t09 within the first 2 turns, but then hit error_max_turns at num_turns=7 while actually
// running `npm test` and reading source files — doing real work now costs more turns than
// the routing-only condition did. Raised to 10 so a realistic capability run can finish.
const MAX_TURNS = 10;
const MAX_BUDGET = "0.5";
const HARD_CAP_USD = 12;
const MAX_ATTEMPTS = 3;
const RETRY_WAIT_MS = 30000;
const REPS = 2;

// Problem subset: every non-pass case in t1-baseline/results.jsonl (t29, n10 already included).
const ALL_IDS = ["t09","t10","t15","t20","t23","t24","t29","t33","t34","t39","n03","n04","n05","n07","n10","n12"];
const SMOKE = process.argv.includes("--smoke");
const TARGET_IDS = new Set(SMOKE ? ["t09"] : ALL_IDS);
const cases = allCases.filter((c) => TARGET_IDS.has(c.id));
const casesById = new Map(cases.map((c) => [c.id, c]));

function readRunningTotal() { try { return parseFloat(fs.readFileSync(COST_LOG, "utf8").trim()) || 0; } catch { return 0; } }
function writeRunningTotal(v) { fs.writeFileSync(COST_LOG, String(v)); }
function appendJsonl(file, obj) { fs.appendFileSync(file, JSON.stringify(obj) + "\n"); }
function stripPrefix(name) { if (!name) return null; return name.startsWith("aget-skill-repo:") ? name.slice("aget-skill-repo:".length) : name; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function runOne(c, rep, attempt) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `aget-v4-${c.id}-r${rep}-a${attempt}-`));
    try { buildFixture(c.fixture, cwd); } catch (e) {
      fs.rmSync(cwd, { recursive: true, force: true });
      resolve({ fixtureError: String(e) });
      return;
    }
    const args = [
      "-p", c.prompt,
      "--plugin-dir", REPO,
      "--setting-sources", "project,local",
      "--strict-mcp-config", // fix #1: no MCP servers leak in (no --mcp-config given)
      "--model", MODEL,
      "--max-turns", String(MAX_TURNS),
      "--max-budget-usd", MAX_BUDGET,
      "--output-format", "stream-json",
      "--verbose",
      "--disallowedTools", "NotebookEdit,WebFetch,WebSearch,Agent,Task",
      // fix #2: scoped capability match — Write/Edit plus the specific commands these
      // prompts actually need (npm test, python3 for pdf merge/rotate), not open Bash.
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

  // Smoke-check (free ride on the first real call): confirm MCP isolation actually worked.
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
  let firstSkillRaw = null; let anyAgetSkillCall = false; const toolsCalled = [];
  let bashAttempted = false; let bashSucceeded = false;
  let writeEditAttempted = false; let writeEditSucceeded = false;
  for (const ev of events) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === "tool_use") toolsCalled.push(block.name === "Skill" ? `Skill(${block.input?.skill || block.input?.command})` : block.name);
      if (block.type === "tool_use" && block.name === "Skill") {
        const skillName = block.input?.skill || block.input?.command || null;
        if (firstSkillRaw === null) firstSkillRaw = skillName;
        if (skillName && skillName.startsWith("aget-skill-repo:")) anyAgetSkillCall = true;
      }
      if (block.type === "tool_use" && block.name === "Bash") bashAttempted = true;
      if (block.type === "tool_use" && (block.name === "Write" || block.name === "Edit")) writeEditAttempted = true;
      if (block.type === "tool_result") {
        const c2 = block.content;
        const s = typeof c2 === "string" ? c2 : JSON.stringify(c2 ?? "");
        const denied = s.toLowerCase().includes("denied");
        if (!denied) {
          // can't attribute to bash vs write/edit precisely without pairing by tool_use_id;
          // good enough for this round's purpose (did ANY attempted mutation succeed)
          if (bashAttempted) bashSucceeded = bashSucceeded || !denied;
          if (writeEditAttempted) writeEditSucceeded = writeEditSucceeded || !denied;
        }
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
  return {
    result: { case_id: c.id, rep, expected: c.expected, first_skill: firstSkill, status,
      bash_attempted: bashAttempted, bash_succeeded: bashSucceeded,
      write_edit_attempted: writeEditAttempted, write_edit_succeeded: writeEditSucceeded,
      tool_count: toolCount, mcp_tool_count: mcpToolCount, tools_called: toolsCalled,
      model: modelsUsed, total_cost_usd: totalCost, num_turns: numTurns, max_turns_used: MAX_TURNS,
      last_assistant_text: needsManualClassification ? lastAssistantText : undefined },
    totalCost, needsManualClassification,
  };
}

(async () => {
  let runningTotal = readRunningTotal();
  const toRun = [];
  for (const c of cases) for (let rep = 1; rep <= (SMOKE ? 1 : REPS); rep++) toRun.push({ c, rep });
  console.error(`v4 subset start. Cases: ${cases.map((c) => c.id).join(",")}. Calls: ${toRun.length}. Prior total: $${runningTotal.toFixed(4)}`);
  let i = 0;
  for (const { c, rep } of toRun) {
    i++;
    if (runningTotal >= HARD_CAP_USD) {
      console.error(`HARD CAP ($${HARD_CAP_USD}) reached. Stopping before ${c.id} rep${rep}.`);
      appendJsonl(ERRORS_FILE, { case_id: c.id, rep, reason: "stopped_hard_cost_cap", running_total_usd: runningTotal });
      continue;
    }
    let attempt = 0; let finalAnalyzed = null;
    while (attempt < MAX_ATTEMPTS) {
      attempt++;
      process.stderr.write(`[${i}/${toRun.length}] ${c.id} rep${rep} attempt${attempt}... `);
      const outcome = await runOne(c, rep, attempt);
      fs.writeFileSync(path.join(TRACES_DIR, `${c.id}_rep${rep}.json`), JSON.stringify(outcome.events ?? [], null, 2));
      const analyzed = analyze(c, rep, outcome);
      if (analyzed.totalCost) runningTotal += analyzed.totalCost;
      writeRunningTotal(runningTotal);
      finalAnalyzed = analyzed;
      if (!analyzed.error) {
        process.stderr.write(`status=${analyzed.result.status} first_skill=${analyzed.result.first_skill} tools=${analyzed.result.tool_count}(mcp=${analyzed.result.mcp_tool_count}) cost=$${(analyzed.totalCost ?? 0).toFixed(4)} total=$${runningTotal.toFixed(4)}\n`);
        break;
      }
      process.stderr.write(`ERROR (${analyzed.error.reason}/${analyzed.error.api_error_type ?? analyzed.error.terminal_reason ?? ""}) tools=${analyzed.error.toolCount} total=$${runningTotal.toFixed(4)}\n`);
      if (analyzed.isRateLimit && attempt < MAX_ATTEMPTS) { await sleep(RETRY_WAIT_MS); continue; }
      break;
    }
    if (finalAnalyzed.error) appendJsonl(ERRORS_FILE, { ...finalAnalyzed.error, attempts: attempt });
    else appendJsonl(RESULTS_FILE, finalAnalyzed.result);
  }
  console.error(`v4 subset done. Final running total: $${runningTotal.toFixed(4)}`);
})();
