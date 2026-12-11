#!/usr/bin/env node
// Recomputes results/t1-full-ab/summary.json from results.jsonl only (no traces needed).
// Row selection per (arm, case): latest non-error row, else latest error row. Cost totals include every row.
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs";
import { SCORING_VERSION, scoreRouting } from "./scoring.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/t1-full-ab");
const all = fs.readFileSync(path.join(OUT, "results.jsonl"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
const TARGETS = ["start-work", "review-checklist", "error-first-debug", "java-explain", "llm-wiki-maintainer", "plan-coord", "pdf"];
const ARMS = ["head", "cand"];
const pick = (arm, id) => { const rs = all.filter((r) => r.arm === arm && r.case_id === id);
  return rs.filter((r) => r.status !== "error").at(-1) || rs.at(-1) || null; };
const sel = Object.fromEntries(ARMS.map((a) => [a, Object.fromEntries(cases.map((c) => [c.id, pick(a, c.id)]))]));
const paired = cases.filter((c) => ARMS.every((a) => sel[a][c.id] && sel[a][c.id].status !== "error")).map((c) => c.id);
const brief = (r) => r && { status: r.status, first_skill: r.first_skill, first_tool: r.first_tool, skills: r.skills,
  subtype: r.subtype, num_turns: r.num_turns, denials: r.permission_denials.length };
const round = (x) => Math.round(x * 10000) / 10000;
const arms = {};
for (const a of ARMS) {
  const rows = Object.values(sel[a]).filter(Boolean);
  const pr = rows.filter((r) => paired.includes(r.case_id));
  arms[a] = {
    rows_total: all.filter((r) => r.arm === a).length,
    selected: rows.length,
    pass_paired: pr.filter((r) => r.status === "pass").length,
    status_paired: pr.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {}),
    pass_positive_paired: pr.filter((r) => r.expected[0] !== "NONE" && r.status === "pass").length,
    // secondary (not the scoring rule): an expected skill called at any position
    expected_called_any_position_positive: pr.filter((r) => r.expected[0] !== "NONE" && r.skills.some((k) => r.expected.includes(k))).map((r) => r.case_id).length,
    positive_paired: pr.filter((r) => r.expected[0] !== "NONE").length,
    pass_negative_paired: pr.filter((r) => r.expected[0] === "NONE" && r.status === "pass").length,
    negative_paired: pr.filter((r) => r.expected[0] === "NONE").length,
    cost_all_rows: round(all.filter((r) => r.arm === a).reduce((s, r) => s + r.cost, 0)),
    subtypes: rows.reduce((m, r) => ((m[r.subtype] = (m[r.subtype] || 0) + 1), m), {}),
    rows_with_permission_denials: rows.filter((r) => r.permission_denials.length).map((r) => r.case_id),
  };
}
const diff = []; const bothFail = [];
for (const id of paired) {
  const h = sel.head[id], c = sel.cand[id];
  if (h.pass !== c.pass) diff.push({ case_id: id, expected: h.expected, change: c.pass ? "fixed" : "regressed", head: brief(h), cand: brief(c) });
  else if (!h.pass) bothFail.push({ case_id: id, expected: h.expected, head: { ...brief(h), final_text: h.final_text.slice(0, 200) },
    cand: { ...brief(c), final_text: c.final_text.slice(0, 200) } });
}
const steal = paired.map((id) => sel.cand[id]).filter((r) => r.first_skill === "start-work" && !r.expected.includes("start-work"))
  .map((r) => ({ case_id: r.case_id, expected: r.expected, cand_skills: r.skills,
    kind: r.skills.some((k) => r.expected.includes(k)) ? "start-work_then_domain" : "start-work_only",
    head: brief(sel.head[r.case_id]) }));
const stealHead = paired.map((id) => sel.head[id]).filter((r) => r.first_skill === "start-work" && !r.expected.includes("start-work")).map((r) => r.case_id);
const skillNames = [...new Set([...cases.flatMap((c) => c.expected), ...all.flatMap((r) => r.skills)])].filter((k) => k !== "NONE").sort();
const perSkill = {};
for (const k of skillNames) {
  const pos = paired.filter((id) => cases.find((c) => c.id === id).expected.includes(k));
  perSkill[k] = { target: TARGETS.includes(k), positive_cases: pos.length };
  for (const a of ARMS) {
    const pr = paired.map((id) => sel[a][id]);
    perSkill[k][a] = {
      hits_first: pos.filter((id) => sel[a][id].first_skill === k).length,
      false_trigger_any: pr.filter((r) => r.skills.includes(k) && !r.expected.includes(k)).map((r) => r.case_id),
      false_trigger_first: pr.filter((r) => r.first_skill === k && !r.expected.includes(k)).map((r) => r.case_id),
    };
  }
}
const covered = cases.filter((c) => ARMS.some((a) => sel[a][c.id])).length;
let costFile = null; try { costFile = parseFloat(fs.readFileSync(path.join(OUT, ".cost-total.txt"), "utf8")); } catch {}
const summary = {
  generated: new Date().toISOString(), cases_total: cases.length, cases_with_any_row: covered, cases_paired: paired.length,
  unpaired: cases.filter((c) => !paired.includes(c.id)).map((c) => ({ case_id: c.id, head: sel.head[c.id]?.status ?? null, cand: sel.cand[c.id]?.status ?? null })),
  arms, cost_total_rows: round(all.reduce((s, r) => s + r.cost, 0)), cost_file: costFile,
  isolation: { dup_rows: all.filter((r) => r.init_user_aget_dup.length).length, missing_target_rows: all.filter((r) => r.valid && r.init_missing_targets.length).length,
    mcp_tool_rows: all.filter((r) => r.mcp_tools).length, init_skill_counts: [...new Set(all.map((r) => r.init_skill_count))] },
  changed: diff, fixed: diff.filter((d) => d.change === "fixed").map((d) => d.case_id), regressed: diff.filter((d) => d.change === "regressed").map((d) => d.case_id),
  both_fail: bothFail, cand_start_work_steal: steal, head_start_work_steal: stealHead,
  t34_error_first_debug_first: ARMS.filter((a) => sel[a].t34?.first_skill === "error-first-debug"),
  per_skill: perSkill,
  // Recorded `pass` keeps the v1 rule used at run time; this block re-scores the same rows with the frozen current rules.
  rescored: { scoring_version: SCORING_VERSION, ...Object.fromEntries(ARMS.map((a) => {
    const rows = paired.map((id) => ({ r: sel[a][id], v: scoreRouting(cases.find((c) => c.id === id), sel[a][id].skills) }));
    return [a, { pass_paired: rows.filter((x) => x.v.pass).length,
      changed_vs_recorded: rows.filter((x) => x.v.pass !== x.r.pass).map((x) => `${x.r.case_id}:${x.v.rule}`) }];
  })) },
};
fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ paired: paired.length, head: arms.head.pass_paired, cand: arms.cand.pass_paired, fixed: summary.fixed, regressed: summary.regressed,
  both_fail: bothFail.map((b) => b.case_id), rescored: summary.rescored, steal: steal.map((s) => `${s.case_id}:${s.kind}`), cost: summary.cost_total_rows, costFile }, null, 1));
