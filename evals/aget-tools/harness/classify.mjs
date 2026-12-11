#!/usr/bin/env node
// Applies manual classification (done by reading each PENDING row's last_assistant_text)
// to results.jsonl, replacing status with either "no_call_ambiguous" or "miss_no_call".
import fs from "node:fs";

const RESULTS_FILE = "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/results/t1-baseline/results.jsonl";

// key: `${case_id}:${rep}` -> final status
const decisions = {
  "t09:2": "miss_no_call",
  "t10:1": "no_call_ambiguous",
  "t10:2": "no_call_ambiguous",
  "t15:1": "miss_no_call",
  "t15:2": "miss_no_call",
  "t20:2": "no_call_ambiguous",
  "t23:2": "miss_no_call",
  "t24:1": "no_call_ambiguous",
  "t29:1": "miss_no_call",
  "t29:2": "miss_no_call",
  "t33:1": "miss_no_call",
  "t33:2": "miss_no_call",
  "t34:1": "miss_no_call",
  "t34:2": "miss_no_call",
  "t39:2": "miss_no_call",
  "n03:1": "no_call_ambiguous",
  "n03:2": "no_call_ambiguous",
  "n04:1": "miss_no_call",
  "n04:2": "miss_no_call",
  "n05:1": "miss_no_call",
  "n07:1": "miss_no_call",
  "n07:2": "miss_no_call",
  "n10:1": "miss_no_call",
  "n10:2": "miss_no_call",
  "n12:1": "miss_no_call",
  "n12:2": "miss_no_call",
};

const lines = fs.readFileSync(RESULTS_FILE, "utf8").trim().split("\n").filter(Boolean);
let applied = 0;
let stillPending = 0;
const out = lines.map((line) => {
  const row = JSON.parse(line);
  if (row.status === "PENDING_NO_CALL_CLASSIFICATION") {
    const key = `${row.case_id}:${row.rep}`;
    const decision = decisions[key];
    if (!decision) {
      console.error(`NO DECISION for ${key}, leaving as-is`);
      stillPending++;
      return line;
    }
    row.status = decision;
    delete row.last_assistant_text;
    applied++;
  }
  return JSON.stringify(row);
});

fs.writeFileSync(RESULTS_FILE, out.join("\n") + "\n");
console.log(`Applied ${applied} classifications. Still pending: ${stillPending}. Total rows: ${out.length}`);
