import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bareMarkdownRefs, caseMismatch, existsExact, readmeCounts } from "../scripts/lib/doc-links.mjs";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doc-links-"));
  fs.mkdirSync(path.join(root, "skills", "pdf"), { recursive: true });
  fs.writeFileSync(path.join(root, "skills", "pdf", "reference.md"), "x");
  return root;
}

test("existsExact rejects a link whose case differs from the file on disk", () => {
  const root = fixture();
  assert.equal(existsExact(root, path.join(root, "skills/pdf/reference.md")), true);
  assert.equal(existsExact(root, path.join(root, "skills/pdf/REFERENCE.md")), false);
  assert.equal(existsExact(root, path.join(root, "skills/PDF/reference.md")), false);
  assert.equal(existsExact(root, path.join(root, "skills/pdf/missing.md")), false);
});

test("bareMarkdownRefs finds plain-text file names but not links or inline code", () => {
  const refs = bareMarkdownRefs("see REFERENCE.md. read [forms](forms.md), run `notes.md`, path a/b.md");
  assert.deepEqual(refs, ["REFERENCE.md"]);
});

test("caseMismatch reports the real name only when the exact name is absent", () => {
  const dir = path.join(fixture(), "skills", "pdf");
  assert.equal(caseMismatch(dir, "REFERENCE.md"), "reference.md");
  assert.equal(caseMismatch(dir, "reference.md"), null);
  assert.equal(caseMismatch(dir, "other.md"), null);
});

test("readmeCounts reads the skill and agent headline", () => {
  assert.deepEqual(readmeCounts("工具庫：36 個 skills、5 個 Agents、Node 腳本"), { skills: 36, agents: 5 });
  assert.equal(readmeCounts("no counts here"), null);
});
