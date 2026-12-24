#!/usr/bin/env node
// Round 3: rerun the 25 cases that failed with rate_limit_error in round 2 (zero cost,
// --max-turns 6 unchanged per coordinator). Up to 2 retries per case with a short wait if
// it hits rate_limit_error again; after 3 total attempts still failing, leave it in
// errors.jsonl and move on (never spin indefinitely).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cases } from "./cases.mjs";
import { buildFixture } from "./fixtures.mjs";

const REPO = "/Users/jjin576tw/Desktop/Aget-skill-repo";
const OUT_DIR = path.join(REPO, "evals/aget-tools/results/t1-baseline");
const TRACES_DIR = path.join(OUT_DIR, "traces");
const RESULTS_FILE = path.join(OUT_DIR, "results.jsonl");
const ERRORS_FILE = path.join(OUT_DIR, "errors.jsonl");
const COST_LOG = path.join(OUT_DIR, ".cost-running-total.txt");
const RERUN_LIST = path.join(path.dirname(new URL(import.meta.url).pathname), "errors-round2-backup.jsonl");

const MODEL = "claude-opus-5-5";
const MAX_TURNS = 6;
const MAX_BUDGET = "0.5";
const HARD_CAP_USD = 40;
const MAX_ATTEMPTS = 3;
const RETRY_WAIT_MS = 30000;

const casesById = new Map(cases.map((c) => [c.id, c]));
const toRerun = fs
  .readFileSync(RERUN_LIST, "utf8")
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .map((e) => ({ case_id: e.case_id, rep: e.rep }));

function readRunningTotal() {
  try {
    return parseFloat(fs.readFileSync(COST_LOG, "utf8").trim()) || 0;
  } catch {
    return 0;
  }
}
function writeRunningTotal(v) {
  fs.writeFileSync(COST_LOG, String(v));
}
function appendJsonl(file, obj) {
  fs.appendFileSync(file, JSON.stringify(obj) + "\n");
}
function stripPrefix(name) {
  if (!name) return null;
  return name.startsWith("aget-skill-repo:") ? name.slice("aget-skill-repo:".length) : name;
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runOne(c, rep, attempt) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `aget-t1r3-${c.id}-r${rep}-a${attempt}-`));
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
      "--disallowedTools", "Bash,Write,Edit,NotebookEdit,WebFetch,WebSearch,Agent,Task",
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
        try {
          events.push(JSON.parse(line));
        } catch {}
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
        case_id: c.id,
        rep,
        reason: !resultEv ? "no_result_event" : exitCode !== 0 ? "nonzero_exit" : "is_error",
        subtype: resultEv?.subtype,
        terminal_reason: resultEv?.terminal_reason,
        api_error_type: apiErrorType,
        exitCode,
        isError,
        totalCost,
        stderrTail: stderr.slice(-400),
      },
      totalCost,
      isRateLimit: apiErrorType === "rate_limit_error",
    };
  }

  let firstSkillRaw = null;
  let anyAgetSkillCall = false;
  for (const ev of events) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === "tool_use" && block.name === "Skill") {
        const skillName = block.input?.skill || block.input?.command || null;
        if (firstSkillRaw === null) firstSkillRaw = skillName;
        if (skillName && skillName.startsWith("aget-skill-repo:")) anyAgetSkillCall = true;
      }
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
      case_id: c.id,
      rep,
      expected: c.expected,
      first_skill: firstSkill,
      status,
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
  console.error(`Rerun3 start. Prior running total: $${runningTotal.toFixed(4)}. To rerun: ${toRerun.length}`);
  fs.writeFileSync(ERRORS_FILE, "");
  let i = 0;
  for (const { case_id, rep } of toRerun) {
    i++;
    const c = casesById.get(case_id);
    if (!c) {
      console.error(`Unknown case_id ${case_id}, skipping`);
      continue;
    }
    if (runningTotal >= HARD_CAP_USD) {
      console.error(`HARD CAP reached. Stopping before ${case_id} rep${rep}.`);
      appendJsonl(ERRORS_FILE, { case_id, rep, reason: "stopped_hard_cost_cap", running_total_usd: runningTotal });
      continue;
    }

    let attempt = 0;
    let finalAnalyzed = null;
    while (attempt < MAX_ATTEMPTS) {
      attempt++;
      process.stderr.write(`[${i}/${toRerun.length}] rerun ${case_id} rep${rep} attempt${attempt}... `);
      const outcome = await runOne(c, rep, attempt);
      fs.writeFileSync(path.join(TRACES_DIR, `${case_id}_rep${rep}.json`), JSON.stringify(outcome.events ?? [], null, 2));
      const analyzed = analyze(c, rep, outcome);
      if (analyzed.totalCost) runningTotal += analyzed.totalCost;
      writeRunningTotal(runningTotal);
      finalAnalyzed = analyzed;
      if (!analyzed.error) {
        process.stderr.write(`status=${analyzed.result.status} first_skill=${analyzed.result.first_skill} cost=$${(analyzed.totalCost ?? 0).toFixed(4)} total=$${runningTotal.toFixed(4)}\n`);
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
    if (i % 10 === 0) console.error(`--- checkpoint: ${i}/${toRerun.length} done, running total $${runningTotal.toFixed(4)} ---`);
  }
  console.error(`Rerun3 done. Final running total: $${runningTotal.toFixed(4)}`);
})();
