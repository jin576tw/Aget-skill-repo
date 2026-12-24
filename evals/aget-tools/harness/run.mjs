#!/usr/bin/env node
// T1 full baseline runner: 62 cases x 2 reps = 124 calls.
// Isolated via --plugin-dir + --setting-sources project,local (no CLAUDE_CONFIG_DIR needed,
// confirmed in pilot). Disposable mkdtemp cwd per (case, rep). Hard cost cap enforced here.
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

const MODEL = "claude-opus-5-5";
const MAX_TURNS = 3;
const MAX_BUDGET = "0.5";
const REPS = 2;
const HARD_CAP_USD = 40;

const START_INDEX = Number(process.argv[2] ?? 0); // allow resuming by flat index
const END_INDEX = process.argv[3] ? Number(process.argv[3]) : cases.length * REPS;

fs.mkdirSync(TRACES_DIR, { recursive: true });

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

function runOne(c, rep) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `aget-t1-${c.id}-r${rep}-`));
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
        } catch {
          /* ignore partial line */
        }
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

function stripPrefix(name) {
  if (!name) return null;
  return name.startsWith("aget-skill-repo:") ? name.slice("aget-skill-repo:".length) : name;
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

  // Hard error / incomplete turn detection.
  if (!resultEv || exitCode !== 0 || isError) {
    return {
      error: {
        case_id: c.id,
        rep,
        reason: !resultEv ? "no_result_event" : exitCode !== 0 ? "nonzero_exit" : "is_error",
        exitCode,
        isError,
        totalCost,
        stderrTail: stderr.slice(-800),
      },
      totalCost,
    };
  }

  // Find first Skill tool_use across all assistant messages, in event order.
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

  // Last assistant text, for no-call classification.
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
      last_assistant_text: needsManualClassification ? lastAssistantText : undefined,
    },
    totalCost,
    needsManualClassification,
  };
}

(async () => {
  let runningTotal = readRunningTotal();
  console.error(`Starting run. Prior running total: $${runningTotal.toFixed(4)}`);
  let flatIndex = -1;
  outer: for (const c of cases) {
    for (let rep = 1; rep <= REPS; rep++) {
      flatIndex++;
      if (flatIndex < START_INDEX || flatIndex >= END_INDEX) continue;

      if (runningTotal >= HARD_CAP_USD) {
        console.error(`HARD CAP reached ($${runningTotal.toFixed(2)} >= $${HARD_CAP_USD}). Stopping before ${c.id} rep${rep}.`);
        appendJsonl(ERRORS_FILE, {
          case_id: c.id,
          rep,
          reason: "stopped_hard_cost_cap",
          running_total_usd: runningTotal,
        });
        break outer;
      }

      process.stderr.write(`[${flatIndex}] running ${c.id} rep${rep}... `);
      const outcome = await runOne(c, rep);
      fs.writeFileSync(
        path.join(TRACES_DIR, `${c.id}_rep${rep}.json`),
        JSON.stringify(outcome.events ?? [], null, 2),
      );
      const analyzed = analyze(c, rep, outcome);
      if (analyzed.totalCost) runningTotal += analyzed.totalCost;
      writeRunningTotal(runningTotal);

      if (analyzed.error) {
        appendJsonl(ERRORS_FILE, analyzed.error);
        process.stderr.write(`ERROR (${analyzed.error.reason}) total=$${runningTotal.toFixed(4)}\n`);
      } else {
        appendJsonl(RESULTS_FILE, analyzed.result);
        process.stderr.write(
          `status=${analyzed.result.status} first_skill=${analyzed.result.first_skill} cost=$${(analyzed.totalCost ?? 0).toFixed(4)} total=$${runningTotal.toFixed(4)}\n`,
        );
      }

      if (flatIndex % 10 === 9) {
        console.error(`--- checkpoint: ${flatIndex + 1} calls done, running total $${runningTotal.toFixed(4)} ---`);
      }
    }
  }
  console.error(`Done. Final running total: $${runningTotal.toFixed(4)}`);
})();
