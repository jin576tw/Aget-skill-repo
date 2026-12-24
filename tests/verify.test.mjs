import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/verify.mjs", import.meta.url));

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "aget-verify-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

function command(cwd, name, source) {
  fs.writeFileSync(path.join(cwd, name), source);
  return `"${process.execPath}" ${name}`;
}

function verify(cwd, ...args) {
  const result = spawnSync(process.execPath, [script, "--cwd", cwd, ...args], { encoding: "utf8", timeout: 30000 });
  const logs = /^logs: (.+)$/m.exec(result.stdout)?.[1];
  return { ...result, logs };
}

test("verify runs every command, hides passing output and fails when one command fails", (t) => {
  const cwd = fixture(t);
  const noisy = command(cwd, "noisy.mjs", 'for (let i = 0; i < 500; i++) console.log("noise " + i); console.log("# tests 3\\n# skipped 1");');
  const broken = command(cwd, "broken.mjs", 'console.log("working"); console.error("Error: expected 1 to equal 2"); process.exit(3);');
  const last = command(cwd, "last.mjs", 'import fs from "node:fs"; fs.writeFileSync("ran", "yes");');
  const result = verify(cwd, broken, noisy, last);
  t.after(() => fs.rmSync(result.logs, { recursive: true, force: true }));

  assert.equal(result.status, 1);
  assert.equal(fs.readFileSync(path.join(cwd, "ran"), "utf8"), "yes");
  assert.match(result.stdout, /^FAIL .*broken\.mjs.*exit 3/m);
  assert.match(result.stdout, /Error: expected 1 to equal 2/);
  assert.match(result.stdout, /^PASS .*noisy\.mjs/m);
  assert.match(result.stdout, /skipped 1/);
  assert.doesNotMatch(result.stdout, /noise 499/);
  assert.match(fs.readFileSync(path.join(result.logs, "2.log"), "utf8"), /noise 499/);
});

test("verify keeps long failures short", (t) => {
  const cwd = fixture(t);
  const failing = command(cwd, "many.mjs", 'for (let i = 0; i < 500; i++) console.log("Error: case " + i + "x".repeat(900)); process.exit(1);');
  const result = verify(cwd, failing);
  t.after(() => fs.rmSync(result.logs, { recursive: true, force: true }));

  assert.equal(result.status, 1);
  assert.ok(result.stdout.trim().split("\n").length <= 30);
  assert.ok(result.stdout.length < 6000);
});

test("verify stops a command and its children at the timeout", async (t) => {
  const cwd = fixture(t);
  command(cwd, "child.mjs", 'import fs from "node:fs"; setTimeout(() => fs.writeFileSync("late", "yes"), 2500);');
  const parent = command(cwd, "parent.mjs", 'import { spawn } from "node:child_process"; spawn(process.execPath, ["child.mjs"], { stdio: "inherit" }); setInterval(() => {}, 1000);');
  const result = verify(cwd, "--timeout", "1", parent);
  t.after(() => fs.rmSync(result.logs, { recursive: true, force: true }));

  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FAIL .*timeout after 1s/m);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(fs.existsSync(path.join(cwd, "late")), false);
});

test("verify succeeds with exit 0 and rejects invalid usage without running anything", (t) => {
  const cwd = fixture(t);
  const good = command(cwd, "good.mjs", 'import fs from "node:fs"; fs.writeFileSync("ran", "yes");');
  for (const args of [[], ["--timeout", "0", good], ["--unknown", good]]) assert.equal(verify(cwd, ...args).status, 2);
  assert.equal(fs.existsSync(path.join(cwd, "ran")), false);

  const result = verify(cwd, good);
  t.after(() => fs.rmSync(result.logs, { recursive: true, force: true }));
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^PASS /m);
});

test("verify fails when a command leaves a background process running", { skip: process.platform === "win32" }, (t) => {
  const cwd = fixture(t);
  const slow = command(cwd, "slow.mjs", "setTimeout(() => {}, 1500);");
  const result = verify(cwd, `${slow} &`);
  t.after(() => fs.rmSync(result.logs, { recursive: true, force: true }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FAIL .*background process still running/m);
});
