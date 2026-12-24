import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("trigger evaluation cases load and only expect shipped skills", async () => {
  const { cases } = await import("../evals/aget-tools/harness/cases.mjs");
  const skills = new Set(fs.readdirSync(new URL("../skills/", import.meta.url)));
  for (const item of cases) for (const name of item.expected) assert.ok(name === "NONE" || skills.has(name), `${item.id}: ${name}`);
});
