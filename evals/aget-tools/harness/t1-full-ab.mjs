#!/usr/bin/env node
// T1 full A/B: all 62 cases.mjs cases, 1 run per arm (head = git archive HEAD, cand = final-cand).
// Based on hc-round3.mjs. Usage: node t1-full-ab.mjs <headDir> <candDir> <tmpBase> [caseId ...]
// Same CLI args as hc-round3 (claude-opus-5-5, --strict-mcp-config, --setting-sources project,local,
// max-turns 10, --max-budget-usd 0.5, Agent/Task disallowed; env drops MEMORY_VAULT, JIRA_TOKEN_FILE, SLIDES_OUT).
// Differences from hc-round3.mjs:
//  - tool profile chosen per CASE (fixture "pdfs" -> pdf profile incl. --add-dir font dirs), identical for both arms.
//  - n03 uses hc-round3's "node-submit" fixture (both arms). No ACCEPT override: scoring follows cases.mjs expected.
//  - unit of work = case: both arms back to back in random (recorded) order; 3 cases in parallel in ONE process,
//    one in-process cost counter; before each run: total + $0.5 per in-flight run must stay below CAP.
//  - first run of each arm runs alone; init isolation check (no un-prefixed aget-*, 7 targets present) -> exit 3.
//  - status: pass / miss_no_call / miss_wrong_skill / false_trigger / error. error = no result event, or
//    API-level failure (is_error with subtype "success"). error_max_turns / error_max_budget_usd are scored by routing.
//  - resumable: (arm, case) with a non-error row is skipped; rows are appended only.
//  - circuit breaker: 4 consecutive error rows -> stop (exit 4).
//  - child stdin is ignored (avoids the CLI's 3 s stdin wait; not a CLI flag difference).
import { spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
import { SCORING_VERSION, scoreRouting } from "./scoring.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/t1-full-ab");
const RES = path.join(OUT, "results.jsonl"); const COST = path.join(OUT, ".cost-total.txt");
const CAP = 32; const PER_RUN = 0.5; const CONC = 3;
const TARGETS = ["start-work", "review-checklist", "error-first-debug", "java-explain", "llm-wiki-maintainer", "plan-coord", "pdf"];
const FIXTURE_OVERRIDE = { n03: "node-submit" };
function buildFx(tag, dir) {
  if (tag === "node-submit") {
    buildFixture("node", dir);
    fs.writeFileSync(path.join(dir, "src/SubmitButton.js"), `export function SubmitButton({ onClick }) {
  const button = document.createElement('button');
  button.type = 'submit';
  button.textContent = '送出';
  button.addEventListener('click', onClick);
  return button;
}
`);
    return;
  }
  buildFixture(tag, dir);
}
const PROFILES = {
  general: { allowed: "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)",
    disallowed: "NotebookEdit,WebFetch,WebSearch,Agent,Task", addDirs: [] },
  pdf: { allowed: ["Write", "Edit", "Bash(npm *)", "Bash(python3 *)", "Bash(node *)",
    "Bash(ls)", "Bash(ls *)", "Bash(cat *)", "Bash(head *)", "Bash(tail *)", "Bash(wc *)", "Bash(grep *)",
    "Bash(which *)", "Bash(command -v *)", "Bash(file *)", "Bash(fc-list *)", "Bash(unzip *)", "Bash(swift *)"].join(","),
    disallowed: ["NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task",
      "Bash(pip *)", "Bash(pip3 *)", "Bash(python3 -m pip *)", "Bash(brew *)"].join(","),
    addDirs: ["/System/Library/Fonts", "/Library/Fonts"] },
};
const [headDir, candDir, tmpBase, ...only] = process.argv.slice(2);
if (!headDir || !candDir || !tmpBase) { console.error("usage: t1-full-ab.mjs <headDir> <candDir> <tmpBase> [caseId ...]"); process.exit(1); }
const ARMS = { head: headDir, cand: candDir };
const desc = (dir) => Object.fromEntries(TARGETS.map((s) => [s,
  (fs.readFileSync(path.join(dir, `skills/${s}/SKILL.md`), "utf8").match(/^description: "?(.*?)"?$/m) || [])[1]]));
const DESCRIPTIONS = { head: desc(headDir), cand: desc(candDir) };
const env = { ...process.env }; for (const k of ["MEMORY_VAULT", "JIRA_TOKEN_FILE", "SLIDES_OUT"]) delete env[k];
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });

let total = 0; try { total = parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch {}
const prior = fs.existsSync(RES) ? fs.readFileSync(RES, "utf8").split("\n").filter(Boolean).map(JSON.parse) : [];
const done = new Set(prior.filter((r) => r.status !== "error").map((r) => `${r.arm}:${r.case_id}`));
const attempts = {}; for (const r of prior) attempts[`${r.arm}:${r.case_id}`] = (attempts[`${r.arm}:${r.case_id}`] || 0) + 1;
let inflight = 0, consecutiveErr = 0, stop = null; const checked = new Set();
// deterministic per-case arm order (mulberry32 seeded by case index)
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function spawnRun(c, arm, profile) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `t1ab-${arm}-${c.id}-`)); buildFx(c.fixture, cwd);
  const P = PROFILES[profile];
  const ch = spawn("claude", ["-p", c.prompt, "--plugin-dir", ARMS[arm], "--setting-sources", "project,local",
    ...P.addDirs.flatMap((d) => ["--add-dir", d]),
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", String(PER_RUN), "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--disallowedTools", P.disallowed,
    "--allowedTools", P.allowed, "--permission-prompts", "none"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let buf = ""; const ev = []; let stderr = "";
  ch.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.stderr.on("data", (d) => (stderr += d));
  ch.on("close", (code) => res({ ev, code, stderr, cwd }));
}); }

async function runOne(base, arm, order) {
  const key = `${arm}:${base.id}`;
  if (done.has(key)) return "skip";
  if (stop) return "stopped";
  if (total + (inflight + 1) * PER_RUN > CAP) { console.error(`CAP $${CAP}: skip ${key} (total $${total.toFixed(3)}, inflight ${inflight})`); return "cap"; }
  const c = { ...base, fixture: FIXTURE_OVERRIDE[base.id] || base.fixture };
  const profile = c.fixture === "pdfs" ? "pdf" : "general";
  inflight++; const t0 = Date.now();
  const { ev, code, stderr, cwd } = await spawnRun(c, arm, profile);
  inflight--;
  const attempt = (attempts[key] = (attempts[key] || 0) + 1);
  fs.writeFileSync(path.join(OUT, "traces", `${arm}_${c.id}${attempt > 1 ? `_a${attempt}` : ""}.json`), JSON.stringify(ev));
  const r = ev.find((e) => e.type === "result"); const init = ev.find((e) => e.subtype === "init") || {};
  const skills = [], tools = [], bash = [], edits = []; let text = null;
  for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) {
    if (b.type === "tool_use") tools.push(b.name === "Skill" ? `Skill(${b.input?.skill})` : b.name);
    if (b.type === "tool_use" && b.name === "Skill") skills.push(String(b.input?.skill || "").replace(/^aget-skill-repo:/, ""));
    if (b.type === "tool_use" && b.name === "Bash") bash.push(b.input?.command);
    if (b.type === "tool_use" && (b.name === "Write" || b.name === "Edit")) edits.push(b.input?.file_path);
    if (b.type === "text") text = b.text;
  }
  const exp = c.expected; const isNone = exp[0] === "NONE"; const first = skills[0] ?? null;
  const { pass, rule } = scoreRouting(c, skills);
  const apiError = !r || (r.is_error && r.subtype === "success");
  const status = apiError ? "error" : isNone ? (pass ? "pass" : "false_trigger")
    : pass ? "pass" : first === null ? "miss_no_call" : "miss_wrong_skill";
  const falseTriggers = TARGETS.filter((k) => skills.includes(k) && !exp.includes(k));
  const otherWrongSkills = [...new Set(skills.filter((k) => !exp.includes(k)))];
  const initSkills = init.skills || [];
  const dup = initSkills.filter((k) => /^aget-(?!skill-repo:)/.test(k));
  const missingTargets = TARGETS.filter((k) => !initSkills.includes(`aget-skill-repo:${k}`));
  const row = { arm, case_id: c.id, attempt, order, prompt: c.prompt, fixture: c.fixture, profile, add_dir: PROFILES[profile].addDirs,
    expected: exp, skills, first_skill: first, first_tool: tools[0] ?? null, pass: status === "error" ? null : pass, status, scoring_version: SCORING_VERSION, scoring_rule: rule,
    valid: Boolean(r), false_triggers: falseTriggers, wrong_skills_called: otherWrongSkills,
    permission_denials: (r?.permission_denials || []).map((d) => d.tool_input?.command || d.tool_input?.file_path || d.tool_name),
    cost: r?.total_cost_usd ?? 0, num_turns: r?.num_turns, subtype: r?.subtype, is_error: r?.is_error, terminal_reason: r?.terminal_reason,
    exit: code, duration_s: Math.round((Date.now() - t0) / 1000),
    init_skill_count: initSkills.length, init_user_aget_dup: dup, init_missing_targets: missingTargets,
    tool_count: init.tools?.length, mcp_tools: init.tools?.filter((t) => t.startsWith("mcp__")).length,
    tools_called: tools, bash, edits, final_text: (text || "").slice(0, 600), stderr_tail: stderr.slice(-300),
    descriptions: DESCRIPTIONS[arm], plugin_dir: ARMS[arm], cwd };
  fs.appendFileSync(RES, JSON.stringify(row) + "\n");
  total += row.cost; fs.writeFileSync(COST, String(total));
  console.log(`${arm.padEnd(4)} ${c.id} ${profile} skills=${skills.join(",") || "-"} ${status} ft=${falseTriggers.join(",") || "-"} nsk=${initSkills.length} mcp=${row.mcp_tools} deny=${row.permission_denials.length} ${r?.subtype} turns=${r?.num_turns} $${row.cost.toFixed(3)} total=$${total.toFixed(3)}`);
  if (!checked.has(arm)) {
    if (dup.length || missingTargets.length) { console.error(`isolation check failed (${arm}): dup=${dup.join(",")} missing=${missingTargets.join(",")}`); process.exit(3); }
    if (r) checked.add(arm);
  }
  if (status === "error") { if (++consecutiveErr >= 4) stop = "4 consecutive errors"; } else consecutiveErr = 0;
  if (status !== "error") done.add(key);
  return status;
}

const list = cases.filter((c) => !only.length || only.includes(c.id));
const queue = list.map((c) => ({ c, order: rng(cases.indexOf(c) + 1)() < 0.5 ? ["head", "cand"] : ["cand", "head"] }));
// isolation gate: first run of each arm alone
for (const arm of ["head", "cand"]) {
  if (checked.has(arm)) continue;
  const job = queue.find((j) => !done.has(`${arm}:${j.c.id}`)); if (!job) continue;
  await runOne(job.c, arm, job.order.join(">"));
}
async function worker() {
  while (queue.length && !stop) {
    const { c, order } = queue.shift();
    for (const arm of order) await runOne(c, arm, order.join(">"));
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
const rows = fs.readFileSync(RES, "utf8").split("\n").filter(Boolean).map(JSON.parse);
const cov = list.filter((c) => ["head", "cand"].every((a) => rows.some((r) => r.arm === a && r.case_id === c.id && r.status !== "error"))).length;
console.log(`done: ${cov}/${list.length} cases with both arms scored; total $${total.toFixed(3)}${stop ? `; STOPPED: ${stop}` : ""}`);
if (stop) process.exit(4);
