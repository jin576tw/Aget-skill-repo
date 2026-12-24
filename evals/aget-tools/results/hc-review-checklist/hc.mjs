// usage: node hc.mjs <label> <description-file>
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { cases as allCases } from "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/harness/cases.mjs";
import { buildFixture } from "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/harness/fixtures.mjs";
const [label, descFile] = process.argv.slice(2);
const PLUGIN = path.resolve("plugin-copy");
const OUT = "/Users/jjin576tw/Desktop/Aget-skill-repo/evals/aget-tools/results/hc-review-checklist";
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });
const COST = path.join(OUT, ".cost-running-total.txt");
const skill = path.join(PLUGIN, "skills/review-checklist/SKILL.md");
const desc = fs.readFileSync(descFile, "utf8").trim();
fs.writeFileSync(skill, fs.readFileSync(skill, "utf8").replace(/^description: .*$/m, "description: " + desc));
const plan = [["t29",2],["n10",2],["t31",1],["t37",1],["t09",1],["t34",1]];
let total = parseFloat(fs.existsSync(COST) ? fs.readFileSync(COST,"utf8") : "0") || 0;
function run(c, rep) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `hc-rc-${c.id}-`)); buildFixture(c.fixture, cwd);
  const args = ["-p", c.prompt, "--plugin-dir", PLUGIN, "--setting-sources", "project,local", "--strict-mcp-config",
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", "0.5", "--output-format", "stream-json", "--verbose",
    "--disallowedTools", "NotebookEdit,WebFetch,WebSearch,Agent,Task",
    "--allowedTools", "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)", "--permission-prompts", "none"];
  const ch = spawn("claude", args, { cwd, env: process.env }); let buf = ""; const ev = [];
  ch.stdout.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.on("close", () => { fs.rmSync(cwd, { recursive: true, force: true }); res(ev); }); }); }
for (const [id, reps] of plan) for (let rep = 1; rep <= reps; rep++) {
  if (total >= 4.8) { console.error("cap"); process.exit(0); }
  const c = allCases.find(x => x.id === id); const ev = await run(c, rep);
  fs.writeFileSync(path.join(OUT, "traces", `${label}_${id}_rep${rep}.json`), JSON.stringify(ev));
  const r = ev.find(e => e.type === "result"); total += r?.total_cost_usd ?? 0; fs.writeFileSync(COST, String(total));
  const skills = []; for (const e of ev) for (const b of e?.message?.content || []) if (b.type === "tool_use" && b.name === "Skill") skills.push(String(b.input?.skill).replace("aget-skill-repo:", ""));
  const first = skills[0] ?? null; const target = id === "t29" || id === "n10";
  const status = target ? (first === "review-checklist" ? "pass" : first ? "miss_wrong_skill" : "miss_no_call") : (skills.includes("review-checklist") ? "fail_false_trigger" : "pass");
  const row = { label, case_id: id, rep, expected: c.expected, first_skill: first, skills, status, is_error: r?.is_error, subtype: r?.subtype, cost: r?.total_cost_usd, num_turns: r?.num_turns };
  fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n"); console.error(JSON.stringify(row), "total", total.toFixed(3));
}
