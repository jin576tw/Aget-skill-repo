#!/usr/bin/env node
// start-work description hillclimb. Usage: node hc-start-work.mjs <variant> <pluginDir> <tmpBase> [id:reps ...]
// Tool policy identical to retest-v3-fullcap.mjs. Hard cap $5 across all variants. Fixture dirs are left in tmpBase.
import { spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/hc-start-work");
const COST = path.join(OUT, ".cost-total.txt"); const CAP = 5;
const [variant, pluginDir, tmpBase, ...specs] = process.argv.slice(2);
const total = () => { try { return parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch { return 0; } };
const desc = (fs.readFileSync(path.join(pluginDir, "skills/start-work/SKILL.md"), "utf8").match(/^description: (.*)$/m) || [])[1];
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });
function run(c) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `hcsw-${c.id}-`)); buildFixture(c.fixture, cwd);
  const ch = spawn("claude", ["-p", c.prompt, "--plugin-dir", pluginDir, "--setting-sources", "project,local",
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", "0.5", "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--disallowedTools", "NotebookEdit,WebFetch,WebSearch,Agent,Task",
    "--allowedTools", "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)", "--permission-prompts", "none"], { cwd, env: process.env });
  let buf = ""; const ev = [];
  ch.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.on("close", (code) => res({ ev, code }));
}); }
for (const s of specs) {
  const [id, reps] = s.split(":"); const c = cases.find((x) => x.id === id);
  for (let rep = 1; rep <= Number(reps || 1); rep++) {
    if (total() >= CAP) { console.error("HARD CAP reached"); process.exit(2); }
    const { ev, code } = await run(c);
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
    const ok = id === "t34" ? ["start-work", "error-first-debug"].includes(first)
      : exp[0] === "NONE" ? skills.length === 0 : exp.includes(first);
    const sw = skills.includes("start-work");
    const row = { variant, description: desc, case_id: id, rep, expected: exp, skills, first_skill: first, pass: ok,
      start_work_called: sw, over_trigger: !exp.includes("start-work") && sw, bash, edits,
      ran_tests: bash.some((b) => /npm (run )?test|node --test/.test(b || "")),
      tool_count: init.tools?.length, mcp_tools: init.tools?.filter((t) => t.startsWith("mcp__")).length,
      exit: code, is_error: r.is_error, num_turns: r.num_turns, cost: r.total_cost_usd, final_text: (text || "").slice(0, 600) };
    fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
    fs.writeFileSync(COST, String(total() + (r.total_cost_usd || 0)));
    console.log(`${variant} ${id} r${rep} skills=${skills.join(",") || "-"} pass=${ok} tests=${row.ran_tests} edits=${edits.length} turns=${r.num_turns} $${(r.total_cost_usd || 0).toFixed(3)} total=$${total().toFixed(3)}`);
  }
}
