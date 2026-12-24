import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const directory = new URL("../agents/", import.meta.url);
const READ_ONLY = ["Read", "Glob", "Grep"];
const expected = {
  "code-reader": READ_ONLY,
  reviewer: READ_ONLY,
  worker: [...READ_ONLY, "Write", "Edit", "Bash"],
};

test("agents keep their names and least-privilege tool lists", () => {
  const actual = Object.fromEntries(fs.readdirSync(directory).filter((name) => name.endsWith(".md")).map((name) => {
    const text = fs.readFileSync(new URL(name, directory), "utf8");
    assert.equal(/^name: (.+)$/m.exec(text)[1], name.slice(0, -3));
    return [name.slice(0, -3), /^tools: (.+)$/m.exec(text)[1].split(", ")];
  }));
  assert.deepEqual(actual, expected);
});
