import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { workspaceInfo } from "../scripts/lib/files.mjs";

const script = fileURLToPath(new URL("../scripts/session-brief.mjs", import.meta.url));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aget-brief-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = path.join(dir, "Project One"), vault = path.join(dir, "vault");
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.join(vault, "handovers"), { recursive: true });
  const prefix = workspaceInfo(workspace).prefix;
  const write = (name, text) => fs.writeFileSync(path.join(vault, "handovers", name), text);
  const run = (...args) => spawnSync(process.execPath, [script, "--workspace", workspace, "--vault", vault, ...args], { encoding: "utf8" });
  return { workspace, vault, prefix, write, run };
}

test("brief lists only this workspace's handovers with open goals, not their body", (t) => {
  const { prefix, write, run } = fixture(t);
  const data = { status: "paused", goals: [{ id: "G1", title: "done part", state: "pass" }, { id: "G2", title: "open part", state: "pending" }] };
  write(`${prefix}--feature.md`, "<!-- aget-memory:v1 -->\n```json\n" + JSON.stringify(data) + "\n```\n\nPRIVATE_BODY\n");
  write(`${prefix}--legacy.md`, "# Legacy handover title\n\nPRIVATE_BODY\n");
  write("other--00000000--feature.md", "# Other workspace\n");
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /feature\.md.*paused.*1\/2/);
  assert.match(result.stdout, /G2.*open part/);
  assert.doesNotMatch(result.stdout, /done part|PRIVATE_BODY|Other workspace/);
  assert.match(result.stdout, /Legacy handover title/);
});

test("brief reports git changes and works without a repository, handover or vault", (t) => {
  const { workspace, run } = fixture(t);
  assert.match(run().stdout, /git: none[\s\S]*handovers: none/);
  const git = (...args) => assert.equal(spawnSync("git", ["-C", workspace, ...args]).status, 0);
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(workspace, "a.txt"), "a");
  const result = run("--vault", path.join(workspace, "missing"));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /git: main.*1 changed/);
  assert.match(result.stdout, /vault: unavailable/);
});

test("brief matches exact names, finds legacy-key boards and flags broken metadata", (t) => {
  const { workspace, vault, prefix, write, run } = fixture(t);
  write(`${prefix}-copy.md`, "# Unrelated copy\n");
  write(`${prefix}--broken.md`, "<!-- aget-memory:v1 -->\n```json\n{\"status\":\"completed\",\"goals\":[]}\n```\n");
  fs.mkdirSync(path.join(vault, "plan-boards"));
  const legacy = workspaceInfo(workspace, true).prefix;
  fs.writeFileSync(path.join(vault, "plan-boards", `${legacy}--plan-p01.md`), "- Plan-Status: active\n\n| [ ] | A | ready | - | 0 | - |\n");
  const { stdout } = run();
  assert.doesNotMatch(stdout, /Unrelated copy|completed/);
  assert.match(stdout, /broken\.md \| invalid metadata/);
  assert.match(stdout, /plan-p01\.md \| ready 1/);
});
