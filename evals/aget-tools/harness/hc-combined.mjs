#!/usr/bin/env node
// c2 (start-work) + d1 (review-checklist) applied together. Usage: node hc-combined.mjs <variant> <pluginDir> <tmpBase> [id:reps ...]
// CLI args identical to hc-start-work.mjs. Hard cap $4 (own .cost-total.txt). Fixture dirs are left in tmpBase.
import { spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/hc-combined");
const COST = path.join(OUT, ".cost-total.txt"); const CAP = 4;
const [variant, pluginDir, tmpBase, ...specs] = process.argv.slice(2);
const total = () => { try { return parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch { return 0; } };
const descOf = (s) => (fs.readFileSync(path.join(pluginDir, `skills/${s}/SKILL.md`), "utf8").match(/^description: (.*)$/m) || [])[1];
const descriptions = { "start-work": descOf("start-work"), "review-checklist": descOf("review-checklist") };
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });
function run(c) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `hccb-${c.id}-`)); buildFixture(c.fixture, cwd);
  const ch = spawn("claude", ["-p", c.prompt, "--plugin-dir", pluginDir, "--setting-sources", "project,local",
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", "0.5", "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--disallowedTools", "NotebookEdit,WebFetch,WebSearch,Agent,Task",
    "--allowedTools", "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)", "--permission-prompts", "none"], { cwd, env: process.env });
  let buf = ""; const ev = []; let stderr = "";
  ch.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.stderr.on("data", (d) => { stderr += d; });
  ch.on("close", (code) => res({ ev, code, stderr: stderr.slice(-500) }));
}); }
for (const s of specs) {
  const [id, reps] = s.split(":"); const c = cases.find((x) => x.id === id);
  for (let rep = 1; rep <= Number(reps || 1); rep++) {
    if (total() >= CAP) { console.error("HARD CAP reached"); process.exit(2); }
    const { ev, code, stderr } = await run(c);
    fs.writeFileSync(path.join(OUT, "traces", `${variant}_${id}_rep${rep}.json`), JSON.stringify(ev));
    const r = ev.find((e) => e.type === "result") || {}; const init = ev.find((e) => e.subtype === "init") || {};
    const skills = [], bash = [], edits = []; let text = null;
    for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) {
      if (b.type === "tool_use" && b.name === "Skill") skills.push(String(b.input?.skill || "").replace(/^aget-skill-repo:/, ""));
      if (b.type === "tool_use" && b.name === "Bash") bash.push(b.input?.command);
      if (b.type === "tool_use" && (b.name === "Write" || b.name === "Edit")) edits.push(b.input?.file_path?.split("/").slice(-2).join("/"));
      if (b.type === "text") text = b.text;
    }
    const exp = c.expected; const first = skills[0] ?? null;
    const okSet = id === "t34" ? ["start-work", "error-first-debug"] : exp;
    const ok = exp[0] === "NONE" ? skills.length === 0 : okSet.includes(first);
    const sw = skills.includes("start-work"), rc = skills.includes("review-checklist");
    const initSkills = init.skills || [];
    const row = { variant, descriptions, case_id: id, rep, expected: exp, skills, first_skill: first, pass: ok,
      start_work_called: sw, review_checklist_called: rc,
      sw_false_trigger: sw && !okSet.includes("start-work"), rc_false_trigger: rc && !okSet.includes("review-checklist"),
      init_skills: initSkills, init_user_aget_dup: initSkills.filter((k) => /^aget-(?!skill-repo:)/.test(k)),
      bash, edits, ran_tests: bash.some((b) => /npm (run )?test|node --test/.test(b || "")),
      tool_count: init.tools?.length, mcp_tools: init.tools?.filter((t) => t.startsWith("mcp__")).length,
      exit: code, is_error: r.is_error, subtype: r.subtype, num_turns: r.num_turns, cost: r.total_cost_usd,
      stderr_tail: code ? stderr : undefined, final_text: (text || "").slice(0, 600) };
    fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
    fs.writeFileSync(COST, String(total() + (r.total_cost_usd || 0)));
    console.log(`${variant} ${id} r${rep} skills=${skills.join(",") || "-"} pass=${ok} swFT=${row.sw_false_trigger} rcFT=${row.rc_false_trigger} dup=${row.init_user_aget_dup.length} exit=${code} err=${r.is_error} turns=${r.num_turns} $${(r.total_cost_usd || 0).toFixed(3)} total=$${total().toFixed(3)}`);
  }
}
