import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../skills/spec-conventions/scripts/check-markdown.mjs", import.meta.url));

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "aget-spec-check-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return {
    write: (name, content) => {
      const file = path.join(cwd, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    },
    run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" }),
  };
}

test("counts CRLF Markdown fences without counting nested examples or archived files", (t) => {
  const { write, run } = fixture(t);
  write("api.md", ["\uFEFF# API", "````text", "```json", "invalid", "```", "````", "~~~JSON", "{}", "~~~", "```mermaid", "flowchart TD", "```"].join("\r\n"));
  write("notes.txt", "```json\ninvalid\n```\n");
  write("archive/old.md", "```json\ninvalid\n```\n");
  const result = run(".", "api.md");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Markdown files: 1 \| JSON blocks: 1 \| Mermaid blocks: 1 \| Issues: 0/);
});

test("reports failed and unclosed blocks by line without emitting example content", (t) => {
  const { write, run } = fixture(t);
  write("api.md", "# API\n```json\n{\"sample\": sample-only-marker}\n```\n\n~~~mermaid\n");
  const result = run("api.md");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /api\.md:2: invalid JSON block/);
  assert.match(result.stderr, /api\.md:6: unclosed mermaid fence/);
  assert.doesNotMatch(result.stderr + result.stdout, /sample-only-marker/);
});

test("allows bare value placeholders only when requested and still rejects malformed JSON", (t) => {
  const { write, run } = fixture(t);
  write("api.md", '```json\n{"value": ${sample}, "literal": "${sample}"}\n```');
  write("bad.md", '```json\n{"value": ${sample},}\n```');
  assert.equal(run("api.md").status, 1);
  assert.equal(run("--allow-placeholders", "api.md").status, 0);
  assert.equal(run("--allow-placeholders", "bad.md").status, 1);
  assert.equal(run("missing.md").status, 2);
});
