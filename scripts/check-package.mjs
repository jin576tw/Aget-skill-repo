#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { sourceRoot } from "./lib/setup.mjs";
import { bareMarkdownRefs, caseMismatch, existsExact, readmeCounts } from "./lib/doc-links.mjs";
const errors = [];
let count = 0;
function walk(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? ([".git", "node_modules", ".venv", "__pycache__"].includes(e.name) ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)],
    );
}
for (const file of walk(sourceRoot).filter(
  (p) =>
    !p.includes(path.sep + ".git" + path.sep) &&
    !p.includes(path.sep + "node_modules" + path.sep),
)) {
  if (file.endsWith(".ps1")) errors.push("Obsolete PowerShell: " + file);
  if (file.endsWith(".mjs")) {
    const r = spawnSync(process.execPath, ["--check", file], {
      encoding: "utf8",
    });
    if (r.status !== 0) errors.push(r.stderr);
  }
  if (file.endsWith(".xsd")) {
    const schema = fs.readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "");
    for (const [, , location] of schema.matchAll(/\bschemaLocation\s*=\s*(["'])([^"']+)\1/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(location) || path.isAbsolute(location))
        continue;
      const dependency = path.resolve(path.dirname(file), location);
      if (!fs.statSync(dependency, { throwIfNoEntry: false })?.isFile())
        errors.push(
          "Missing schema dependency: " + path.relative(sourceRoot, file) + " -> " + location,
        );
    }
  }
  if (!file.endsWith(".md")) continue;
  const text = fs.readFileSync(file, "utf8");
  if (path.basename(file) === "SKILL.md") {
    count++;
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
    if (!head || !/^name: .+/m.test(head) || !/^description: .+/m.test(head))
      errors.push("Invalid skill metadata: " + file);
  }
  const prose = text.replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
  for (const match of prose.matchAll(/\]\(([^)]+)\)/g)) {
    let link = match[1].replace(/^<|>$/g, "").split("#")[0];
    if (!link || /^[a-z]+:/i.test(link) || link.startsWith("/")) continue;
    if (!existsExact(sourceRoot, path.resolve(path.dirname(file), link)))
      errors.push(
        "Missing link: " + path.relative(sourceRoot, file) + " -> " + link,
      );
  }
  if (path.basename(file) === "SKILL.md") {
    const dir = path.dirname(file);
    for (const name of bareMarkdownRefs(prose)) {
      const actual = caseMismatch(dir, name);
      if (actual)
        errors.push("Case mismatch: " + path.relative(sourceRoot, file) + " -> " + name + " (actual " + actual + ")");
    }
    // Skill-root reference files must be reachable from SKILL.md (progressive disclosure).
    for (const name of fs.readdirSync(dir))
      if (name.endsWith(".md") && name !== "SKILL.md" && !text.includes(name))
        errors.push("Unreferenced skill file: " + path.relative(sourceRoot, path.join(dir, name)));
  }
}
for (const host of [".claude-plugin", ".codex-plugin"]) {
  const m = JSON.parse(
    fs.readFileSync(path.join(sourceRoot, host, "plugin.json")),
  );
  if (!m.name || !m.version) errors.push("Invalid manifest: " + host);
}
const market = JSON.parse(
  fs.readFileSync(path.join(sourceRoot, ".claude-plugin/marketplace.json")),
);
if (!market.name || !market.owner?.name || !Array.isArray(market.plugins))
  errors.push("Invalid marketplace manifest");
for (const entry of market.plugins ?? [])
  if (
    typeof entry.source !== "string" ||
    !fs.existsSync(
      path.join(sourceRoot, entry.source, ".claude-plugin/plugin.json"),
    )
  )
    errors.push("Marketplace plugin source missing: " + entry.name);
const pluginHooks = JSON.parse(
  fs.readFileSync(path.join(sourceRoot, "hooks/hooks.json")),
);
for (const entries of Object.values(pluginHooks.hooks))
  for (const { hooks } of entries)
    for (const { command } of hooks)
      for (const [, rel] of command.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/g))
        if (!fs.existsSync(path.join(sourceRoot, rel)))
          errors.push("Plugin hook script missing: " + rel);
const readme = fs.readFileSync(path.join(sourceRoot, "README.md"), "utf8");
// Each mod is its own plugin folder whose hooks.json names the modules the engine loads.
const modsRoot = path.join(sourceRoot, "mods");
for (const name of fs.existsSync(modsRoot) ? fs.readdirSync(modsRoot) : []) {
  const dir = path.join(modsRoot, name);
  if (!fs.statSync(dir).isDirectory()) continue;
  const manifest = path.join(dir, ".claude-plugin/plugin.json");
  if (!fs.existsSync(manifest) || JSON.parse(fs.readFileSync(manifest)).name !== name)
    errors.push("Invalid mod manifest: " + name);
  const hooksFile = path.join(dir, "hooks/hooks.json");
  const modules = fs.existsSync(hooksFile) ? JSON.parse(fs.readFileSync(hooksFile)).modules : null;
  if (!Array.isArray(modules) || modules.length === 0)
    errors.push("Mod hooks.json has no modules: " + name);
  for (const rel of modules ?? [])
    if (!fs.existsSync(path.join(dir, "hooks", rel)))
      errors.push("Mod module missing: " + name + "/" + rel);
  if (!readme.includes(`(mods/${name}/README.md)`)) errors.push("README missing mod: " + name);
}
// The README tool tables are the user-facing index, so every shipped skill and agent must appear there.
for (const name of fs.readdirSync(path.join(sourceRoot, "skills")))
  if (
    fs.existsSync(path.join(sourceRoot, "skills", name, "SKILL.md")) &&
    !readme.includes(`(skills/${name}/SKILL.md)`)
  )
    errors.push("README missing skill: " + name);
for (const name of fs.readdirSync(path.join(sourceRoot, "agents")))
  if (name.endsWith(".md") && !readme.includes(`(agents/${name})`))
    errors.push("README missing agent: " + name);
const actualCounts = {
  skills: fs.readdirSync(path.join(sourceRoot, "skills")).filter((n) => fs.existsSync(path.join(sourceRoot, "skills", n, "SKILL.md"))).length,
  agents: fs.readdirSync(path.join(sourceRoot, "agents")).filter((n) => n.endsWith(".md")).length,
};
const claimed = readmeCounts(readme);
if (!claimed) errors.push("README missing skill/agent count headline");
else
  for (const k of ["skills", "agents"])
    if (claimed[k] !== actualCounts[k])
      errors.push(`README claims ${claimed[k]} ${k}, found ${actualCounts[k]}`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `${count} skills; Node syntax, manifests, Markdown links, local XSD dependencies and PowerShell removal verified.`,
  );
