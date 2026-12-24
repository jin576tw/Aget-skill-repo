#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { read, workspaceInfo } from "./lib/files.mjs";

const USAGE = "Usage: node scripts/session-brief.mjs [--workspace <directory>] [--vault <directory>]";
const MAX_ITEMS = 8;

function installedVault() {
  const manifest = read(path.join(os.homedir(), ".aget", "installation.json"));
  try { return manifest ? JSON.parse(manifest).vault : null; } catch { return null; }
}

function git(workspace, ...args) {
  const result = spawnSync("git", ["-C", workspace, ...args], { encoding: "utf8", timeout: 10000 });
  return result.status === 0 ? result.stdout.trimEnd() : null;
}

function gitLines(workspace) {
  const status = git(workspace, "status", "--porcelain", "--branch");
  if (status === null) return ["git: none"];
  const [branch, ...changes] = status.split("\n");
  const name = branch.replace(/^## (No commits yet on )?/, "");
  const log = git(workspace, "log", "-3", "--format=  %h %s");
  return [`git: ${name} | ${changes.length} changed`, ...(log ? [log] : [])];
}

function markdown(directory, prefixes) {
  const matches = (name) => prefixes.some((prefix) => name === `${prefix}.md` || (name.startsWith(`${prefix}--`) && name.endsWith(".md")));
  try { return fs.readdirSync(directory).filter(matches).sort(); }
  catch { return []; }
}

function handoverLines(file) {
  const text = read(file) ?? "";
  try {
    const data = JSON.parse(/```json\r?\n([\s\S]*?)\r?\n```/.exec(text)[1]);
    if (!Array.isArray(data.goals) || !data.goals.length || typeof data.status !== "string") throw new Error("invalid metadata");
    const open = data.goals.filter((goal) => goal.state !== "pass");
    return [`- ${file} | ${data.status} | goals ${data.goals.length - open.length}/${data.goals.length}`,
      ...open.slice(0, MAX_ITEMS).map((goal) => `    ${goal.id} ${goal.state}: ${goal.title.slice(0, 160)}`)];
  } catch {
    if (text.startsWith("<!-- aget-memory:")) return [`- ${file} | invalid metadata, read the file`];
    return [`- ${file} | ${(/^# (.+)$/m.exec(text)?.[1] ?? "no title").slice(0, 160)}`];
  }
}

function boardLines(file) {
  const text = read(file) ?? "";
  if (!/^- Plan-Status: active\s*$/m.test(text)) return [];
  const states = [...text.matchAll(/^\|\s*\[[ xX]\]\s*\|\s*[A-Z0-9-]+\s*\|\s*([a-z_]+)\s*\|/gm)].map((match) => match[1]);
  const counts = [...new Set(states)].map((state) => `${state} ${states.filter((item) => item === state).length}`);
  return [`- ${file} | ${counts.join(", ")}`];
}

const options = { workspace: process.cwd(), vault: process.env.MEMORY_VAULT || installedVault() };
const args = process.argv.slice(2);
let valid = args.length % 2 === 0;
for (let i = 0; i < args.length; i += 2) {
  if (["--workspace", "--vault"].includes(args[i])) options[args[i].slice(2)] = args[i + 1];
  else valid = false;
}
if (!valid || !fs.existsSync(options.workspace)) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  const { resolved, prefix } = workspaceInfo(options.workspace);
  // Older boards and handovers hashed the path with backslashes on every OS.
  const prefixes = [...new Set([prefix, workspaceInfo(options.workspace, true).prefix])];
  const output = [`workspace: ${resolved} (${prefix})`, ...gitLines(resolved)];
  if (!options.vault || !fs.existsSync(options.vault)) output.push("vault: unavailable");
  else {
    const list = (name, lines) => markdown(path.join(options.vault, name), prefixes).flatMap((file) => lines(path.join(options.vault, name, file)));
    const handovers = list("handovers", handoverLines);
    const boards = list("plan-boards", boardLines);
    output.push(...(handovers.length ? ["handovers:", ...handovers] : ["handovers: none"]));
    if (boards.length) output.push("active boards:", ...boards);
  }
  console.log(output.join("\n"));
}
