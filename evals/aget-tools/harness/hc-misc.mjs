#!/usr/bin/env node
// Misc description hillclimb (t10/t15/t20/n12 + near-miss). Based on hc-start-work.mjs; same claude CLI args.
// Usage: node hc-misc.mjs <variant> <pluginDir> <tmpBase> [id:reps ...]
// Child env drops MEMORY_VAULT / JIRA_TOKEN_FILE / SLIDES_OUT so eval runs cannot reach the real vault or tokens.
import { spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/hc-misc");
const COST = path.join(OUT, ".cost-total.txt"); const CAP = 3;
const TARGETS = ["error-first-debug", "java-explain", "llm-wiki-maintainer", "plan-coord"];
const [variant, pluginDir, tmpBase, ...specs] = process.argv.slice(2);
const total = () => { try { return parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch { return 0; } };
const descs = Object.fromEntries(TARGETS.map((s) => [s,
  (fs.readFileSync(path.join(pluginDir, `skills/${s}/SKILL.md`), "utf8").match(/^description: (.*)$/m) || [])[1]]));
const env = { ...process.env }; for (const k of ["MEMORY_VAULT", "JIRA_TOKEN_FILE", "SLIDES_OUT"]) delete env[k];
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });
function run(c) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `hcm-${c.id}-`)); buildFixture(c.fixture, cwd);
  const ch = spawn("claude", ["-p", c.prompt, "--plugin-dir", pluginDir, "--setting-sources", "project,local",
    "--model", "claude-opus-5-5", "--max-turns", "10", "--max-budget-usd", "0.5", "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--disallowedTools", "NotebookEdit,WebFetch,WebSearch,Agent,Task",
    "--allowedTools", "Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)", "--permission-prompts", "none"], { cwd, env });
  let buf = ""; const ev = []; let stderr = "";
  ch.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
  ch.stderr.on("data", (d) => (stderr += d));
  ch.on("close", (code) => res({ ev, code, stderr, cwd }));
}); }
for (const s of specs) {
  const [id, reps] = s.split(":"); const c = cases.find((x) => x.id === id);
  if (!c) { console.error(`unknown case ${id}`); process.exit(1); }
  for (let rep = 1; rep <= Number(reps || 1); rep++) {
    if (total() >= CAP) { console.error("HARD CAP reached"); process.exit(2); }
    const { ev, code, stderr, cwd } = await run(c);
    fs.writeFileSync(path.join(OUT, "traces", `${variant}_${id}_rep${rep}.json`), JSON.stringify(ev));
    const r = ev.find((e) => e.type === "result") || {}; const init = ev.find((e) => e.subtype === "init") || {};
    const skills = [], tools = []; let text = null;
    for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) {
      if (b.type === "tool_use") tools.push(b.name);
      if (b.type === "tool_use" && b.name === "Skill") skills.push(String(b.input?.skill || "").replace(/^aget-skill-repo:/, ""));
      if (b.type === "text") text = b.text;
    }
    const exp = c.expected; const first = skills[0] ?? null;
    const ok = exp[0] === "NONE" ? skills.length === 0 : exp.includes(first);
    const over = skills.filter((k) => TARGETS.includes(k) && !exp.includes(k));
    const initSkills = init.skills || [];
    const row = { variant, case_id: id, rep, expected: exp, skills, first_skill: first, pass: ok,
      over_trigger_targets: over, over_trigger: over.length > 0, tools_called: tools,
      init_skills: initSkills, init_skill_count: initSkills.length,
      init_non_plugin_aget: initSkills.filter((k) => /aget/i.test(k) && !k.startsWith("aget-skill-repo:")),
      tool_count: init.tools?.length, mcp_tools: init.tools?.filter((t) => t.startsWith("mcp__")).length,
      descriptions: descs, plugin_dir: pluginDir, cwd,
      exit: code, is_error: r.is_error, num_turns: r.num_turns, cost: r.total_cost_usd ?? 0,
      final_text: (text || "").slice(0, 600), stderr_tail: stderr.slice(-300) };
    fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
    fs.writeFileSync(COST, String(total() + (r.total_cost_usd || 0)));
    console.log(`${variant} ${id} r${rep} skills=${skills.join(",") || "-"} pass=${ok} over=${over.join(",") || "-"} dup_aget=${row.init_non_plugin_aget.length} mcp=${row.mcp_tools} turns=${r.num_turns} $${(r.total_cost_usd || 0).toFixed(3)} total=$${total().toFixed(3)}`);
  }
}
