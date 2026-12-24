#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const USAGE = 'Usage: node scripts/verify.mjs [--cwd <directory>] [--timeout <seconds per command>] "<command>" ["<command>" ...]';
const FAILURE = /^\s*not ok\b|✖|✗|\bFAIL(ED|URE)?\b|\bERROR\b|\b\w*(Error|Exception)\b|\berror\b[ :]/;
const COUNTS = /^\W*(tests|pass|fail|skipped|todo) \d+$|Tests run:|^Tests?:\s|\b\d+ (passed|failed|skipped)\b/;
const MAX_LINES = 18;

function parse(args) {
  const options = { cwd: process.cwd(), timeout: 600, commands: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cwd") options.cwd = path.resolve(args[++i] ?? "");
    else if (args[i] === "--timeout") options.timeout = Number(args[++i]);
    else if (args[i].startsWith("--")) return null;
    else options.commands.push(args[i]);
  }
  const valid = options.commands.length && options.timeout > 0 && fs.existsSync(options.cwd);
  return valid ? options : null;
}

function stopTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { timeout: 10000 });
  else try { process.kill(-child.pid, "SIGKILL"); } catch { /* The group already exited. */ }
}

// A shell that ends with "&" exits early, so its exit code says nothing about the background work.
function leftRunning(child) {
  if (process.platform === "win32") return false;
  try { process.kill(-child.pid, 0); return true; } catch { return false; }
}

function run(command, { cwd, timeout }, log) {
  return new Promise((resolve) => {
    const output = fs.openSync(log, "w", 0o600);
    const started = Date.now();
    let timedOut = false;
    // A separate process group lets a timeout stop the children of this command only.
    const child = spawn(command, { cwd, shell: true, detached: process.platform !== "win32", stdio: ["ignore", output, output] });
    let stuck;
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree(child);
      // Cleanup can fail; report it instead of waiting for a process that never exits.
      stuck = setTimeout(() => { child.unref(); finish(`timeout after ${timeout}s, process still running`); }, 5000);
    }, timeout * 1000);
    let finished = false;
    const finish = (reason) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(stuck);
      fs.closeSync(output);
      resolve({ reason, seconds: ((Date.now() - started) / 1000).toFixed(1) });
    };
    child.once("error", (error) => finish(error.message));
    child.once("exit", async (code, signal) => {
      if (timedOut) return finish(`timeout after ${timeout}s`);
      if (code !== 0) return finish(`exit ${code ?? signal}`);
      // Children that are just closing get a moment before the result is called incomplete.
      if (leftRunning(child)) await new Promise((done) => setTimeout(done, 500));
      finish(leftRunning(child) ? "background process still running, result incomplete" : null);
    });
  });
}

function readLines(log) {
  return fs.readFileSync(log, "utf8").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean);
}

const options = parse(process.argv.slice(2));
if (!options) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "aget-verify-"));
  let failed = 0;
  const perFailure = Math.max(3, Math.floor(MAX_LINES / options.commands.length));
  for (const [index, command] of options.commands.entries()) {
    const log = path.join(logs, `${index + 1}.log`);
    const { reason, seconds } = await run(command, options, log);
    const lines = readLines(log);
    const counts = [...new Set(lines.filter((line) => COUNTS.test(line)))].slice(-5).map((line) => line.trim().slice(0, 100)).join("; ");
    console.log(`${reason ? "FAIL" : "PASS"} ${command.slice(0, 160)} (${reason ? `${reason}, ` : ""}${seconds}s)${counts ? ` | ${counts}` : ""}`);
    if (!reason) continue;
    failed++;
    const matches = [...new Set(lines.filter((line) => FAILURE.test(line)))];
    for (const line of matches.length ? matches.slice(0, perFailure) : lines.slice(-perFailure)) console.log(`  ${line.trim().slice(0, 200)}`);
  }
  console.log(`logs: ${logs}`);
  process.exitCode = failed ? 1 : 0;
}
