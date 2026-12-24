#!/usr/bin/env node
// Classifies v4 PENDING rows (same criterion as classify.mjs/classify-v2.mjs: clarifying question or
// stated inability to proceed without more input = no_call_ambiguous; confident substantive answer =
// miss_no_call), writes classified.jsonl and REPORT.md. results.jsonl is left untouched.
import fs from "node:fs";
const D = "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/results";
const V4 = `${D}/t1-v4-327341c`;
const AMB = new Set(["t10:1", "t10:2", "t20:1", "t20:2", "t23:1", "t23:2", "n03:1", "n03:2"]);
const PERM_DENIED = new Set(["n05:2", "n07:1", "n07:2"]); // Bash cmds outside allowlist auto-denied
const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : []);
const rows = rd(`${V4}/results.jsonl`).map((r) => {
  const k = `${r.case_id}:${r.rep}`;
  const status = r.status === "PENDING_NO_CALL_CLASSIFICATION" ? (AMB.has(k) ? "no_call_ambiguous" : "miss_no_call") : r.status;
  return { ...r, status, perm_denied_note: PERM_DENIED.has(k) || undefined, last_assistant_text: undefined };
});
const errs = rd(`${V4}/errors.jsonl`);
fs.writeFileSync(`${V4}/classified.jsonl`, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const ids = [...new Set(rows.map((r) => r.case_id).concat(errs.map((e) => e.case_id)))];
const base = rd(`${D}/t1-baseline/results.jsonl`).filter((r) => ids.includes(r.case_id));
const fmt = (arr, id, isV4) => [1, 2].map((rep) => {
  const r = arr.find((x) => x.case_id === id && x.rep === rep);
  if (r) return r.status;
  const e = errs.find((x) => x.case_id === id && x.rep === rep);
  return isV4 && e ? `error(${e.subtype})` : "-";
}).join(" / ");
const cnt = (a) => a.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});
const sumRes = rows.reduce((s, r) => s + r.total_cost_usd, 0);
const sumErr = errs.reduce((s, e) => s + (e.totalCost || 0), 0);
const smoke = rd(`${V4}/smoke.jsonl`).reduce((s, r) => s + r.total_cost_usd, 0);
let md = `# T1 v4 problem-subset rerun @327341c

Harness: \`harness/run-v4-subset.mjs\` (retest-v3-fullcap settings: --strict-mcp-config, --allowedTools Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *), --disallowedTools NotebookEdit,WebFetch,WebSearch,Agent,Task, --max-turns 10, --max-budget-usd 0.5/call, model claude-opus-5-5, 2 reps, mkdtemp cwd). QA-type prompts got the same tools. Classification: \`harness/classify-v4.mjs\` -> classified.jsonl (results.jsonl keeps PENDING rows + last_assistant_text for re-check).

Cases (16 = all non-pass in t1-baseline; t29, n10 already included): ${ids.join(", ")}

MCP leak check: every scored row has mcp_tool_count=0 (tool_count=20).

## Per-case baseline vs v4 (rep1 / rep2)

| case | expected | baseline | v4 | v4 tools called (non-pass reps) |
|---|---|---|---|---|
`;
for (const id of ids) {
  const exp = (rows.find((r) => r.case_id === id) || base.find((r) => r.case_id === id)).expected.join("|");
  const tc = rows.filter((r) => r.case_id === id && r.status !== "pass")
    .map((r) => `r${r.rep}: ${[...new Set(r.tools_called)].join(",")}${r.perm_denied_note ? " (Bash denied)" : ""}`).join("; ");
  md += `| ${id} | ${exp} | ${fmt(base, id, false)} | ${fmt(rows, id, true)} | ${tc} |\n`;
}
md += `
## Totals

- Baseline (these 16 cases, 32 rows): ${JSON.stringify(cnt(base))}
- v4 (${rows.length} scored rows + ${errs.length} error): ${JSON.stringify(cnt(rows))}
- Cost: results $${sumRes.toFixed(4)} + errors $${sumErr.toFixed(4)} + smoke $${smoke.toFixed(4)} = $${(sumRes + sumErr + smoke).toFixed(4)} (cap $12)

## Notes

- No wrong-skill or false-trigger rows; every non-pass is "no Skill call" (model did the work directly with Bash/Read/Write/Edit).
- Fixed vs baseline: t24 (2/2 pass). Still 1/2: t09, n05. t39: 1 pass + 1 error. All others 0/2.
- Anomaly: n05 r2 and n07 r1/r2 ran Bash commands outside the scoped allowlist (pip/venv, ls, etc.), auto-denied; capability still partly confounded there.
- Anomaly: t39 rep1 hit error_max_turns (10) -> errors.jsonl, not scored.
- Smoke run (t09 r1) is in smoke.jsonl; its trace file was overwritten by the full run's t09_rep1.
`;
fs.writeFileSync(`${V4}/REPORT.md`, md);
