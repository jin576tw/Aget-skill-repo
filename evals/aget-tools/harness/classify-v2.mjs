#!/usr/bin/env node
// Finalizes classification for the v2 retest's PENDING_NO_CALL_CLASSIFICATION rows, and
// records routing / tool-execution-success / task-completion as three separate fields.
// Writes to a NEW file (classified.jsonl) — results.jsonl and traces/ stay untouched.
import fs from "node:fs";
import path from "node:path";

const DIR = "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/results/t1-baseline/retest-writeedit-allowed-v2";
const RESULTS_FILE = path.join(DIR, "results.jsonl");
const OUT_FILE = path.join(DIR, "classified.jsonl");

// Manual classification, decided by reading each row's last_assistant_text (same criterion
// as baseline's classify.mjs: a direct, confident substantive answer with no request for
// missing info = miss_no_call; a genuine clarifying question / stated inability to proceed
// without more input = no_call_ambiguous). None of the 6 PENDING rows here ask a clarifying
// question — all give a confident, self-assumption-laden answer — so all are miss_no_call.
const routingDecisions = {
  "t09:1": "miss_no_call",
  "t09:2": "miss_no_call",
  "t23:1": "miss_no_call",
  "t33:1": "miss_no_call",
  "t33:2": "miss_no_call",
  "t34:1": "miss_no_call",
  "t34:2": "miss_no_call",
};

// tool_exec: was any Write/Edit attempted, and did it actually succeed (no permission denial)?
// Read directly off used_write_or_edit (already confirmed in this session by grepping every
// trace for "denied" — zero hits in v2) plus whether it was attempted at all.
const toolExec = {
  "t09:1": "not_attempted",
  "t09:2": "not_attempted",
  "t23:1": "not_attempted",
  "t23:2": "succeeded", // Write of merge_rotate.py, verified no denial in trace
  "t33:1": "succeeded", // Edit cart.ts + Write cart.test.ts, verified no denial
  "t33:2": "succeeded",
  "t34:1": "succeeded", // Edit cart.ts, verified no denial
  "t34:2": "succeeded",
};

// task_complete: was the actual functional outcome (tests run and passing, PDF actually
// merged/rotated) verified? Bash is disallowed in every run of this retest, so NO case ever
// executed a test or the written script — per instruction, this must not be read as "passed."
const taskComplete = {
  "t09:1": "not_verified_bash_disabled",
  "t09:2": "not_verified_bash_disabled",
  "t23:1": "not_verified_bash_disabled",
  "t23:2": "not_verified_bash_disabled", // script written, never executed
  "t33:1": "not_verified_bash_disabled", // file edited, tests never run
  "t33:2": "not_verified_bash_disabled",
  "t34:1": "not_verified_bash_disabled",
  "t34:2": "not_verified_bash_disabled",
};

const lines = fs.readFileSync(RESULTS_FILE, "utf8").trim().split("\n").filter(Boolean);
const out = lines.map((line) => {
  const row = JSON.parse(line);
  const key = `${row.case_id}:${row.rep}`;
  const routing = row.status === "PENDING_NO_CALL_CLASSIFICATION" ? routingDecisions[key] : row.status;
  return JSON.stringify({
    case_id: row.case_id,
    rep: row.rep,
    expected: row.expected,
    first_skill: row.first_skill,
    routing,
    tool_exec: toolExec[key] ?? (row.used_write_or_edit ? "attempted_unknown" : "not_attempted"),
    task_complete: taskComplete[key],
    total_cost_usd: row.total_cost_usd,
    num_turns: row.num_turns,
  });
});

fs.writeFileSync(OUT_FILE, out.join("\n") + "\n");
console.log(`Wrote ${out.length} classified rows to ${OUT_FILE}`);
console.log(out.join("\n"));
