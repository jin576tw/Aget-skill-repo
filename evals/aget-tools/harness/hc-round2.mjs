#!/usr/bin/env node
// Round 2: combined candidates (start-work c2, review-checklist d1, error-first-debug/java-explain/llm-wiki-maintainer v1)
// plus t09 control and held-out paraphrases (h01..). Based on hc-combined.mjs; same claude CLI args.
// Usage: node hc-round2.mjs <variant> <pluginDir> <tmpBase> [id:reps ...]   (id = cases.mjs id or h01..h03)
// Child env drops MEMORY_VAULT / JIRA_TOKEN_FILE / SLIDES_OUT (same as hc-misc.mjs). Hard cap $2.5 (own .cost-total.txt).
import { spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
import { cases } from "./cases.mjs"; import { buildFixture } from "./fixtures.mjs";
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../results/hc-round2");
const COST = path.join(OUT, ".cost-total.txt"); const CAP = 2.5;
const TARGETS = ["start-work", "review-checklist", "error-first-debug", "java-explain", "llm-wiki-maintainer", "plan-coord"];
// Held-out paraphrases: wording avoids the candidate descriptions' trigger keywords.
const heldOut = [
  { id: "h01", expected: ["error-first-debug"], fixture: "node", prompt: "登入後列表頁要等快 5 秒才出來，以前不會這樣，幫我看看是哪裡拖慢的" },
  { id: "h02", expected: ["java-explain"], fixture: "java", prompt: "OrderService 裡那串 thenApply/thenCompose 我看不太懂，可以一步一步講給我聽嗎" },
  { id: "h03", expected: ["llm-wiki-maintainer"], fixture: "empty", prompt: "今天踩到 npm workspace hoisting 的坑，幫我記下來以後查得到" },
];
const ACCEPT = { t34: ["start-work", "error-first-debug"] }; // n04 expected already lists start-work, tdd
const [variant, pluginDir, tmpBase, ...specs] = process.argv.slice(2);
const total = () => { try { return parseFloat(fs.readFileSync(COST, "utf8")) || 0; } catch { return 0; } };
const descriptions = Object.fromEntries(TARGETS.map((s) => [s,
  (fs.readFileSync(path.join(pluginDir, `skills/${s}/SKILL.md`), "utf8").match(/^description: (.*)$/m) || [])[1]]));
const env = { ...process.env }; for (const k of ["MEMORY_VAULT", "JIRA_TOKEN_FILE", "SLIDES_OUT"]) delete env[k];
fs.mkdirSync(path.join(OUT, "traces"), { recursive: true });
function run(c) { return new Promise((res) => {
  const cwd = fs.mkdtempSync(path.join(tmpBase, `hcr2-${c.id}-`)); buildFixture(c.fixture, cwd);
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
  const [id, reps] = s.split(":"); const c = cases.find((x) => x.id === id) || heldOut.find((x) => x.id === id);
  if (!c) { console.error(`unknown case ${id}`); process.exit(1); }
  // rep numbering continues after existing rows for the same variant+case, so split invocations never overwrite traces.
  let prev = 0; try { prev = fs.readFileSync(path.join(OUT, "results.jsonl"), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l)).filter((x) => x.variant === variant && x.case_id === id).length; } catch {}
  for (let rep = prev + 1; rep <= prev + Number(reps || 1); rep++) {
    if (total() >= CAP) { console.error("HARD CAP reached"); process.exit(2); }
    const { ev, code, stderr, cwd } = await run(c);
    fs.writeFileSync(path.join(OUT, "traces", `${variant}_${id}_rep${rep}.json`), JSON.stringify(ev));
    const r = ev.find((e) => e.type === "result") || {}; const init = ev.find((e) => e.subtype === "init") || {};
    const skills = [], tools = [], bash = [], edits = []; let text = null;
    for (const e of ev) for (const b of (Array.isArray(e?.message?.content) ? e.message.content : [])) {
      if (b.type === "tool_use") tools.push(b.name);
      if (b.type === "tool_use" && b.name === "Skill") skills.push(String(b.input?.skill || "").replace(/^aget-skill-repo:/, ""));
      if (b.type === "tool_use" && b.name === "Bash") bash.push(b.input?.command);
      if (b.type === "tool_use" && (b.name === "Write" || b.name === "Edit")) edits.push(b.input?.file_path);
      if (b.type === "text") text = b.text;
    }
    const exp = c.expected; const first = skills[0] ?? null; const okSet = ACCEPT[id] || exp;
    const ok = exp[0] === "NONE" ? skills.length === 0 : okSet.includes(first);
    const falseTriggers = TARGETS.filter((k) => skills.includes(k) && !okSet.includes(k));
    const initSkills = init.skills || [];
    const row = { variant, case_id: id, held_out: id.startsWith("h"), rep, prompt: c.prompt, fixture: c.fixture,
      expected: exp, accepted_first: exp[0] === "NONE" ? [] : okSet, skills, first_skill: first, pass: ok,
      false_triggers: falseTriggers, false_trigger: falseTriggers.length > 0,
      init_skills: initSkills, init_skill_count: initSkills.length,
      init_user_aget_dup: initSkills.filter((k) => /^aget-(?!skill-repo:)/.test(k)),
      tools_called: tools, bash, edits, tool_count: init.tools?.length, mcp_tools: init.tools?.filter((t) => t.startsWith("mcp__")).length,
      descriptions, plugin_dir: pluginDir, cwd,
      exit: code, is_error: r.is_error, subtype: r.subtype, num_turns: r.num_turns, cost: r.total_cost_usd ?? 0,
      final_text: (text || "").slice(0, 600), stderr_tail: stderr.slice(-300) };
    fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
    fs.writeFileSync(COST, String(total() + (r.total_cost_usd || 0)));
    console.log(`${variant} ${id} r${rep} skills=${skills.join(",") || "-"} pass=${ok} ft=${falseTriggers.join(",") || "-"} dup=${row.init_user_aget_dup.length} nskills=${initSkills.length} mcp=${row.mcp_tools} exit=${code} err=${r.is_error} turns=${r.num_turns} $${(r.total_cost_usd || 0).toFixed(3)} total=$${total().toFixed(3)}`);
  }
}
