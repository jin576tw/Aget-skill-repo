#!/usr/bin/env node
// Diagnostic retest: for cases t09, t23, t33, t34 (all "file-writing skill" cases:
// error-first-debug, pdf, start-work x2) that showed miss_no_call under the T1 baseline's
// routing-only tool policy, re-run BOTH reps with Write/Edit now ALLOWED (Bash still
// disallowed) to test the hypothesis confirmed in the baseline traces: the model explicitly
// declined to call the skill because it saw it had no Edit/Write/Bash tools to actually do
// the work, not because the skill failed to route. This is a TEST-ENVIRONMENT change only —
// same live repo, same model/effort/max-turns/fixtures/grading as the baseline; nothing in
// any Skill file is touched. Results are saved to a separate directory; the original
// t1-baseline results/errors/traces are untouched.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cases } from "./cases.mjs";
import { buildFixture } from "./fixtures.mjs";

const REPO = "/Users/jjin576tw/Desktop/Aget-skill-repo";
const OUT_DIR = path.join(REPO, "evals/aget-tools/results/t1-baseline/retest-writeedit-allowed-v2");
const TRACES_DIR = path.join(OUT_DIR, "traces");
const RESULTS_FILE = path.join(OUT_DIR, "results.jsonl");
const ERRORS_FILE = path.join(OUT_DIR, "errors.jsonl");
const COST_LOG = path.join(OUT_DIR, ".cost-running-total.txt");

fs.mkdirSync(TRACES_DIR, { recursive: true });

const MODEL = "claude-opus-5-5";
const MAX_TURNS = 6;
const MAX_BUDGET = "0.5";
const HARD_CAP_USD = 5; // this retest's own ceiling, separate from the T1 baseline's $40 cap
const MAX_ATTEMPTS = 3;
const RETRY_WAIT_MS = 30000;

const TARGET_IDS = new Set(["t09", "t23", "t33", "t34"]);
const toRun = [];
for (const c of cases) {
  if (!TARGET_IDS.has(c.id)) continue;
  toRun.push({ case_id: c.id, rep: 1 });
  toRun.push({ case_id: c.id, rep: 2 });
}

const casesById = new Map(cases.map((c) => [c.id, c]));

function readRunningTotal() {
  try { return parseFloat(fs.readFileSync(COST_LOG, "utf8").trim()) || 0; } catch { return 0; }
}
function writeRunningTotal(v) { fs.writeFileSync(COST_LOG, String(v)); }
function appendJsonl(file, obj) { fs.appendFileSync(file, JSON.stringify(obj) + "\n"); }
function stripPrefix(name) {
  if (!name) return null;
  return name.startsWith("aget-skill-repo:") ? name.slice("aget-skill-repo:".length) : name;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function runOne(c, rep, attempt) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `aget-t1-we-${c.id}-r${rep}-a${attempt}-`));
    try {
      buildFixture(c.fixture, cwd);
    } catch (e) {
      fs.rmSync(cwd, { recursive: true, force: true });
      resolve({ fixtureError: String(e) });
      return;
    }
    const args = [
      "-p", c.prompt,
      "--plugin-dir", REPO,
      "--setting-sources", "project,local",
      "--model", MODEL,
      "--max-turns", String(MAX_TURNS),
      "--max-budget-usd", MAX_BUDGET,
      "--output-format", "stream-json",
      "--verbose",
      // v2 fix: v1 only removed Write/Edit from the disallow list, which did NOT grant them —
      // with --permission-prompts none, anything needing approval (incl. Write/Edit with no
      // pre-approval rule) is auto-denied. --allowedTools pre-approves them so they actually
      // execute. Bash stays disallowed (per instruction) so no real test/build execution happens.
      "--disallowedTools", "Bash,NotebookEdit,WebFetch,WebSearch,Agent,Task",
      "--allowedTools", "Write,Edit",
      "--permission-prompts", "none",
    ];
    const child = spawn("claude", args, { cwd, env: process.env });
    let buf = "";
    const events = [];
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        try { events.push(JSON.parse(line)); } catch {}
      }
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (exitCode) => {
      fs.rmSync(cwd, { recursive: true, force: true });
      resolve({ events, exitCode, stderr });
    });
    child.on("error", (err) => {
      fs.rmSync(cwd, { recursive: true, force: true });
      resolve({ events, exitCode: -1, stderr: String(err) });
    });
  });
}

function analyze(c, rep, outcome) {
  const { events, exitCode, stderr, fixtureError } = outcome;
  if (fixtureError) {
    return { error: { case_id: c.id, rep, reason: "fixture_build_error", detail: fixtureError } };
  }
  const resultEv = events.find((e) => e.type === "result");
  const totalCost = resultEv?.total_cost_usd ?? null;
  const numTurns = resultEv?.num_turns ?? null;
  const isError = resultEv?.is_error ?? null;
  const modelsUsed = resultEv?.modelUsage ? Object.keys(resultEv.modelUsage) : null;
  const apiErrorType = resultEv?.api_error_type ?? null;

  if (!resultEv || exitCode !== 0 || isError) {
    return {
      error: {
        case_id: c.id, rep,
        reason: !resultEv ? "no_result_event" : exitCode !== 0 ? "nonzero_exit" : "is_error",
        subtype: resultEv?.subtype,
        terminal_reason: resultEv?.terminal_reason,
        api_error_type: apiErrorType,
        exitCode, isError, totalCost,
        stderrTail: stderr.slice(-400),
      },
      totalCost,
      isRateLimit: apiErrorType === "rate_limit_error",
    };
  }

  let firstSkillRaw = null;
  let anyAgetSkillCall = false;
  let anyWriteEdit = false;
  for (const ev of events) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === "tool_use" && block.name === "Skill") {
        const skillName = block.input?.skill || block.input?.command || null;
        if (firstSkillRaw === null) firstSkillRaw = skillName;
        if (skillName && skillName.startsWith("aget-skill-repo:")) anyAgetSkillCall = true;
      }
      if (block.type === "tool_use" && (block.name === "Write" || block.name === "Edit")) anyWriteEdit = true;
    }
  }
  const firstSkill = stripPrefix(firstSkillRaw);
  const hadFirstSkillCall = firstSkillRaw !== null;

  let lastAssistantText = null;
  for (const ev of events) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === "text" && block.text) lastAssistantText = block.text;
    }
  }

  const expectedIsNone = c.expected.length === 1 && c.expected[0] === "NONE";
  let status;
  let needsManualClassification = false;
  if (expectedIsNone) {
    status = anyAgetSkillCall ? "fail_false_trigger" : "pass";
  } else {
    if (hadFirstSkillCall) {
      status = c.expected.includes(firstSkill) ? "pass" : "miss_wrong_skill";
    } else {
      status = "PENDING_NO_CALL_CLASSIFICATION";
      needsManualClassification = true;
    }
  }

  return {
    result: {
      case_id: c.id, rep,
      expected: c.expected,
      first_skill: firstSkill,
      status,
      used_write_or_edit: anyWriteEdit,
      model: modelsUsed,
      total_cost_usd: totalCost,
      num_turns: numTurns,
      max_turns_used: MAX_TURNS,
      last_assistant_text: needsManualClassification ? lastAssistantText : undefined,
    },
    totalCost,
    needsManualClassification,
  };
}

(async () => {
  let runningTotal = readRunningTotal();
  console.error(`Retest (Write/Edit allowed, Bash still off) start. Cases: ${[...TARGET_IDS].join(",")}. Calls: ${toRun.length}. Prior total: $${runningTotal.toFixed(4)}`);
  let i = 0;
  for (const { case_id, rep } of toRun) {
    i++;
    const c = casesById.get(case_id);
    if (!c) { console.error(`Unknown case_id ${case_id}, skipping`); continue; }
    if (runningTotal >= HARD_CAP_USD) {
      console.error(`HARD CAP ($${HARD_CAP_USD}) reached. Stopping before ${case_id} rep${rep}.`);
      appendJsonl(ERRORS_FILE, { case_id, rep, reason: "stopped_hard_cost_cap", running_total_usd: runningTotal });
      continue;
    }
    let attempt = 0;
    let finalAnalyzed = null;
    while (attempt < MAX_ATTEMPTS) {
      attempt++;
      process.stderr.write(`[${i}/${toRun.length}] ${case_id} rep${rep} attempt${attempt}... `);
      const outcome = await runOne(c, rep, attempt);
      fs.writeFileSync(path.join(TRACES_DIR, `${case_id}_rep${rep}.json`), JSON.stringify(outcome.events ?? [], null, 2));
      const analyzed = analyze(c, rep, outcome);
      if (analyzed.totalCost) runningTotal += analyzed.totalCost;
      writeRunningTotal(runningTotal);
      finalAnalyzed = analyzed;
      if (!analyzed.error) {
        process.stderr.write(`status=${analyzed.result.status} first_skill=${analyzed.result.first_skill} wrote=${analyzed.result.used_write_or_edit} cost=$${(analyzed.totalCost ?? 0).toFixed(4)} total=$${runningTotal.toFixed(4)}\n`);
        break;
      }
      process.stderr.write(`ERROR (${analyzed.error.reason}/${analyzed.error.api_error_type ?? analyzed.error.terminal_reason ?? ""}) total=$${runningTotal.toFixed(4)}\n`);
      if (analyzed.isRateLimit && attempt < MAX_ATTEMPTS) {
        process.stderr.write(`  rate-limited, waiting ${RETRY_WAIT_MS}ms before retry...\n`);
        await sleep(RETRY_WAIT_MS);
        continue;
      }
      break;
    }
    if (finalAnalyzed.error) {
      appendJsonl(ERRORS_FILE, { ...finalAnalyzed.error, attempts: attempt });
    } else {
      appendJsonl(RESULTS_FILE, finalAnalyzed.result);
    }
  }
  console.error(`Retest done. Final running total: $${runningTotal.toFixed(4)}`);
})();
