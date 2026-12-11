#!/usr/bin/env node
// Round 3: finish remaining validation of description candidates + hillclimb (max 2 rounds).
// Based on hc-round2.mjs (default profile) and hc-pdf-ab.mjs (pdf profile, variant name starting with "pdf").
// Usage: node hc-round3.mjs <variant> <pluginDir> <tmpBase> [id:reps ...]   (id = cases.mjs id or h01..h03)
// Differences from hc-round2.mjs:
//  - OUT results/hc-round3/, own .cost-total.txt, CAP $4 (checked before every run).
//  - n03 runs on new fixture "node-submit" (node + src/SubmitButton.js containing 「送出」 exactly once);
//    fixtures.mjs is not modified.
//  - h02 prompt mentions thenCompose only (java fixture has no thenApply).
//  - variant "pdf*" uses hc-pdf-ab.mjs allowlist / blocklist / --add-dir.
//  - first run of each invocation stops (exit 3) if init skills contain un-prefixed aget-* or miss a target skill.
//  - rows without a result event are marked valid=false (not a fail).
import { spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/hc-round3");
const COST = path.join(OUT, ".cost-total.txt"); const CAP = 4;
const TARGETS = ["start-work", "review-checklist", "error-first-debug", "java-explain", "llm-wiki-maintainer", "plan-coord", "pdf"];
const heldOut = [
  { id: "h01", expected: ["error-first-debug"], fixture: "node", prompt: "登入後列表頁要等快 5 秒才出來，以前不會這樣，幫我看看是哪裡拖慢的" },
  { id: "h02", expected: ["java-explain"], fixture: "java", prompt: "OrderService 裡那段 thenCompose 串接我看不太懂，可以一步一步講給我聽嗎" },
  { id: "h03", expected: ["llm-wiki-maintainer"], fixture: "empty", prompt: "今天踩到 npm workspace hoisting 的坑，幫我記下來以後查得到" },
];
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
const ACCEPT = { t34: ["start-work", "error-first-debug"] }; // n04 expected already lists start-work, tdd
const [variant, pluginDir, tmpBase, ...specs] = process.argv.slice(2);
const PDF = variant.startsWith("pdf");
const total = () => { try { return parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch { return 0; } };
const descriptions = Object.fromEntries(TARGETS.map((s) => [s,
  (fs.readFileSync(path.join(pluginDir, `skills/${s}/SKILL.md`), "utf8").match(/^description: "?(.*?)"?$/m) || [])[1]]));
const env = { ...process.env }; for (const k of ["MEMORY_VAULT", "JIRA_TOKEN_FILE", "SLIDES_OUT"]) delete env[k];
const ALLOWED = PDF ? ["Write", "Edit", "Bash(npm *)", "Bash(python3 *)", "Bash(node *)",
  "Bash(ls)", "Bash(ls *)", "Bash(cat *)", "Bash(head *)", "Bash(tail *)", "Bash(wc *)", "Bash(grep *)",
  "Bash(which *)", "Bash(command -v *)", "Bash(file *)", "Bash(fc-list *)", "Bash(unzip *)", "Bash(swift *)"].join(",")
  : "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)";
const DISALLOWED = PDF ? ["NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task",
  "Bash(pip *)", "Bash(pip3 *)", "Bash(python3 -m pip *)", "Bash(brew *)"].join(",") : "NotebookEdit,WebFetch,WebSearch,Agent,Task";
const ADD_DIRS = PDF ? ["/System/Library/Fonts", "/Library/Fonts"] : [];
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });
function run(c) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `hcr3-${c.id}-`)); buildFx(c.fixture, cwd);
  const ch = spawn("claude", ["-p", c.prompt, "--plugin-dir", pluginDir, "--setting-sources", "project,local",
    ...ADD_DIRS.flatMap((d) => ["--add-dir", d]),
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", "0.5", "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--disallowedTools", DISALLOWED,
    "--allowedTools", ALLOWED, "--permission-prompts", "none"], { cwd, env });
  let buf = ""; const ev = []; let stderr = "";
  ch.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.stderr.on("data", (d) => (stderr += d));
  ch.on("close", (code) => res({ ev, code, stderr, cwd }));
}); }
let firstRun = true;
for (const s of specs) {
  const [id, reps] = s.split(":"); const base = cases.find((x) => x.id === id) || heldOut.find((x) => x.id === id);
  if (!base) { console.error(`unknown case ${id}`); process.exit(1); }
  const c = { ...base, fixture: FIXTURE_OVERRIDE[id] || base.fixture };
  let prev = 0; try { prev = fs.readFileSync(path.join(OUT, "results.jsonl"), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l)).filter((x) => x.variant === variant && x.case_id === id).length; } catch {}
  for (let rep = prev + 1; rep <= prev + Number(reps || 1); rep++) {
    if (total() >= CAP) { console.error(`HARD CAP $${CAP} reached before ${variant} ${id} r${rep}`); process.exit(2); }
    const { ev, code, stderr, cwd } = await run(c);
    fs.writeFileSync(path.join(OUT, "traces", `${variant}_${id}_rep${rep}.json`), JSON.stringify(ev));
    const r = ev.find((e) => e.type === "result"); const init = ev.find((e) => e.subtype === "init") || {};
    const skills = [], tools = [], bash = [], edits = []; let text = null;
    for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) {
      if (b.type === "tool_use") tools.push(b.name === "Skill" ? `Skill(${b.input?.skill})` : b.name);
      if (b.type === "tool_use" && b.name === "Skill") skills.push(String(b.input?.skill || "").replace(/^aget-skill-repo:/, ""));
      if (b.type === "tool_use" && b.name === "Bash") bash.push(b.input?.command);
      if (b.type === "tool_use" && (b.name === "Write" || b.name === "Edit")) edits.push(b.input?.file_path);
      if (b.type === "text") text = b.text;
    }
    const exp = c.expected; const first = skills[0] ?? null; const okSet = ACCEPT[id] || exp;
    const ok = exp[0] === "NONE" ? skills.length === 0 : okSet.includes(first);
    const falseTriggers = TARGETS.filter((k) => skills.includes(k) && !okSet.includes(k));
    const initSkills = init.skills || [];
    const dup = initSkills.filter((k) => /^aget-(?!skill-repo:)/.test(k));
    const missingTargets = TARGETS.filter((k) => !initSkills.includes(`aget-skill-repo:${k}`));
    const row = { variant, case_id: id, held_out: id.startsWith("h"), rep, prompt: c.prompt, fixture: c.fixture,
      expected: exp, accepted_first: exp[0] === "NONE" ? [] : okSet, skills, first_skill: first, first_tool: tools[0] ?? null,
      valid: Boolean(r), pass: ok, false_triggers: falseTriggers, false_trigger: falseTriggers.length > 0,
      init_skills: initSkills, init_skill_count: initSkills.length, init_user_aget_dup: dup, init_missing_targets: missingTargets,
      tools_called: tools, bash, edits, tool_count: init.tools?.length, mcp_tools: init.tools?.filter((t) => t.startsWith("mcp__")).length,
      profile: PDF ? "pdf-ab" : "round2", add_dir: ADD_DIRS,
      permission_denials: (r?.permission_denials || []).map((d) => d.tool_input?.command || d.tool_name),
      descriptions, plugin_dir: pluginDir, cwd,
      exit: code, is_error: r?.is_error, subtype: r?.subtype, num_turns: r?.num_turns, cost: r?.total_cost_usd ?? 0,
      final_text: (text || "").slice(0, 600), stderr_tail: stderr.slice(-300) };
    fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
    fs.writeFileSync(COST, String(total() + (r?.total_cost_usd || 0)));
    console.log(`${variant} ${id} r${rep} fx=${c.fixture} skills=${skills.join(",") || "-"} pass=${ok} valid=${row.valid} ft=${falseTriggers.join(",") || "-"} dup=${dup.length} miss=${missingTargets.length} nskills=${initSkills.length} mcp=${row.mcp_tools} deny=${row.permission_denials.length} exit=${code} ${r?.subtype} turns=${r?.num_turns} $${(r?.total_cost_usd || 0).toFixed(3)} total=$${total().toFixed(3)}`);
    if (firstRun && (dup.length || missingTargets.length)) { console.error(`isolation check failed: dup=${dup.join(",")} missing=${missingTargets.join(",")}`); process.exit(3); }
    firstRun = false;
  }
}
