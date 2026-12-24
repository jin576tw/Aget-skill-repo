#!/usr/bin/env node
// Post-processing: finds PENDING_NO_CALL_CLASSIFICATION rows in results.jsonl and prints
// them with their last_assistant_text, so the orchestrating agent can manually classify
// each as no_call_ambiguous vs miss_no_call, then patch results.jsonl.
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/results/t1-baseline";
const RESULTS_FILE = path.join(OUT_DIR, "results.jsonl");

const lines = fs.readFileSync(RESULTS_FILE, "utf8").trim().split("\n").filter(Boolean);
const rows = lines.map((l) => JSON.parse(l));

const pending = rows.filter((r) => r.status === "PENDING_NO_CALL_CLASSIFICATION");
console.log(`Total rows: ${rows.length}, pending manual classification: ${pending.length}\n`);
for (const r of pending) {
  console.log(`=== ${r.case_id} rep${r.rep} (expected=${JSON.stringify(r.expected)}) ===`);
  console.log(r.last_assistant_text?.slice(0, 1500));
  console.log();
}
