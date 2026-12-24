#!/usr/bin/env node
// pdf-case environment re-test. Usage: node hc-pdf.mjs [id:reps ...]   (default: t23:2 n05:2 n07:2)
// Based on hc-start-work.mjs: same claude CLI args (strict MCP, project/local settings, opus-5-5,
// max-turns 10, $0.5 per run). Differences, all motivated by results/t1-v4-327341c traces:
//  - plugin-dir = fresh `git archive HEAD` copy (descriptions unchanged), created per invocation.
//  - allowedTools widened with read-only probe commands that were auto-denied before
//    (ls / fc-list / grep / head / unzip / which ...), so probing no longer truncates the run.
//  - swift allowed (attempt1: model used PDFKit via swift, the only PDF engine on this host).
//  - package installs explicitly disallowed (pip / python3 -m pip) - no network side effects.
//  - per-row: full init skills, first tool, Skill call index, permission denials, stop reason.
//  - aborts (exit 3) if any init skill is an un-namespaced user-scope aget-* duplicate.
import { spawn, execSync } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
const REPO = "/Users/jjin576tw/Desktop/Aget-skill-repo";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/hc-pdf");
const COST = path.join(OUT, ".cost-total.txt"); const CAP = 2;
const specs = process.argv.slice(2).length ? process.argv.slice(2) : ["t23:2", "n05:2", "n07:2"];
const total = () => { try { return parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch { return 0; } };
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "hc-pdf-"));
const pluginDir = path.join(tmpBase, "plugin"); fs.mkdirSync(pluginDir);
execSync(`git -C "${REPO}" archive HEAD | tar -x -C "${pluginDir}"`);
const commit = execSync(`git -C "${REPO}" rev-parse --short HEAD`).toString().trim();
const desc = (fs.readFileSync(path.join(pluginDir, "skills/pdf/SKILL.md"), "utf8").match(/^description: (.*)$/m) || [])[1];
console.log(`plugin copy ${pluginDir} @ ${commit}`);

const ALLOWED = ["Write", "Edit", "Bash(npm *)", "Bash(python3 *)", "Bash(node *)",
  "Bash(ls)", "Bash(ls *)", "Bash(cat *)", "Bash(head *)", "Bash(tail *)", "Bash(wc *)", "Bash(grep *)",
  "Bash(which *)", "Bash(command -v *)", "Bash(file *)", "Bash(fc-list *)", "Bash(unzip *)", "Bash(swift *)"].join(",");
const DISALLOWED = ["NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task",
  "Bash(pip *)", "Bash(pip3 *)", "Bash(python3 -m pip *)", "Bash(brew *)"].join(",");

function run(c) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `${c.id}-`)); buildFixture(c.fixture, cwd);
  const ch = spawn("claude", ["-p", c.prompt, "--plugin-dir", pluginDir, "--setting-sources", "project,local",
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", "0.5", "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--disallowedTools", DISALLOWED,
    "--allowedTools", ALLOWED, "--permission-prompts", "none"], { cwd, env: process.env });
  let buf = ""; const ev = [];
  ch.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.on("close", (code) => res({ ev, code }));
}); }

for (const s of specs) {
  const [id, reps] = s.split(":"); const c = cases.find((x) => x.id === id);
  for (let rep = 1; rep <= Number(reps || 1); rep++) {
    if (total() >= CAP) { console.error(`HARD CAP $${CAP} reached before ${id} r${rep}`); process.exit(2); }
    const { ev, code } = await run(c);
    fs.writeFileSync(path.join(OUT, "traces", `${id}_rep${rep}.json`), JSON.stringify(ev));
    const r = ev.find((e) => e.type === "result") || {}; const init = ev.find((e) => e.subtype === "init") || {};
    const initSkills = init.skills || [];
    const dup = initSkills.filter((k) => /^aget-/.test(k) && !k.includes(":")); // un-namespaced user-scope copies
    const tools = [], skills = [], bash = []; let text = null;
    for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) {
      if (b.type === "tool_use") {
        tools.push(b.name === "Skill" ? `Skill(${b.input?.skill})` : b.name);
        if (b.name === "Skill") skills.push(String(b.input?.skill || "").replace(/^[^:]+:/, ""));
        if (b.name === "Bash") bash.push(b.input?.command);
      }
      if (b.type === "text") text = b.text;
    }
    const exp = c.expected; const first = skills[0] ?? null;
    const pass = exp.includes(first);
    const denials = (r.permission_denials || []).map((d) => d.tool_input?.command || d.tool_name);
    const stopped = r.subtype && r.subtype !== "success" ? r.subtype : null; // error_max_turns / error_max_budget...
    const firstDenyId = (r.permission_denials || [])[0]?.tool_use_id;
    const toolIds = []; for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) if (b.type === "tool_use") toolIds.push(b.id);
    const toolsBeforeFirstDenial = firstDenyId ? toolIds.indexOf(firstDenyId) : null;
    const status = pass ? "pass" : (denials.length || stopped ? "confounded_no_call" : "real_miss");
    const row = { case_id: id, rep, expected: exp, plugin_commit: commit, pdf_description: desc,
      first_skill: first, skills, first_tool: tools[0] ?? null,
      skill_call_index: tools.findIndex((t) => t.startsWith("Skill(")), tools_called: tools, pass, status,
      permission_denials: denials, tools_before_first_denial: toolsBeforeFirstDenial, stop_subtype: r.subtype, exit: code, is_error: r.is_error,
      num_turns: r.num_turns, cost: r.total_cost_usd, bash, init_skills: initSkills,
      final_text: (text || "").slice(0, 600) };
    fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
    fs.writeFileSync(COST, String(total() + (r.total_cost_usd || 0)));
    console.log(`${id} r${rep} first_tool=${row.first_tool} skills=${skills.join(",") || "-"} idx=${row.skill_call_index} ${status} denials=${denials.length} turns=${r.num_turns} ${r.subtype} $${(r.total_cost_usd || 0).toFixed(3)} total=$${total().toFixed(3)}`);
    if (dup.length) { console.error(`USER-SCOPE DUPLICATE skills present: ${dup.join(",")} - stopping`); process.exit(3); }
    if (!initSkills.some((k) => k.startsWith("aget-skill-repo:"))) { console.error("plugin namespace aget-skill-repo:* missing in init skills - stopping"); process.exit(3); }
  }
}
console.log(`done; tmp kept at ${tmpBase}`);
