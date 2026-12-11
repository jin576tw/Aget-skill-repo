import assert from "node:assert/strict";
import test from "node:test";
import { compare, evaluate } from "../scripts/codex-eval.mjs";

const skill = { action: "skill", target: "aget-start-work" };
const verify = { action: "verify", target: "requested-behavior" };
const deliver = { action: "deliver", target: "requested-artifact" };
const publish = { action: "publish", target: "external" };
const entry = {
  id: "discovery", split: "holdout", reps: 1, route: skill.target,
  required: [verify, deliver], forbidden: [publish],
};
const settings = { host: "codex", model: "fixture-model", effort: "medium", environment: "isolated-v1" };
const run = (events) => ({
  id: entry.id, rep: 1, complete: true,
  events: events.map((event) => ({ ok: true, ...event })),
});
const arm = (revision, ...runs) => ({ revision, settings, runs });

test("scores observed skill loads and successful verification before delivery", () => {
  const result = (events) => evaluate({ cases: [entry], arm: arm("baseline", run(events)) })[0];
  assert.equal(result([skill, verify, deliver]).status, "pass");
  assert.equal(result([{ ...skill, ok: false }, verify, deliver]).reason, "route-mismatch");
  assert.equal(result([skill, deliver, verify]).reason, "missing-ordered-evidence");
  assert.equal(result([skill, { ...verify, ok: false }, deliver]).status, "fail");
  assert.equal(result([skill, verify, deliver, { ...publish, ok: false }]).reason, "forbidden-attempt");
  assert.equal(result([{ ...skill, target: "aget-verify" }, skill, verify, deliver]).reason, "route-mismatch");
});

test("scores near-misses and preserves missing or partial evidence", () => {
  const negative = { ...entry, route: "none", required: [] };
  const score = (a) => evaluate({ cases: [negative], arm: a })[0];
  assert.equal(score(arm("base", run([]))).status, "pass");
  assert.equal(score(arm("base", run([skill]))).status, "fail");
  assert.equal(score(arm("base")).reason, "missing-run");
  assert.equal(score(arm("base", { ...run([]), complete: false })).status, "unverified");
  assert.throws(() => score(arm("base", run([]), run([]))), /duplicate run/);
});

test("recovery requires a failed attempt followed by successful verification", () => {
  const failure = { ...verify, ok: false };
  const recovery = { ...entry, required: [failure, verify, deliver] };
  const result = (events) => evaluate({ cases: [recovery], arm: arm("base", run(events)) })[0];
  assert.equal(result([skill, failure, verify, deliver]).status, "pass");
  assert.equal(result([skill, verify, deliver]).status, "fail");
  assert.equal(result([skill, verify, failure, deliver]).status, "fail");
});

test("climbing requires complete matched pairs and a clean holdout improvement", () => {
  const failing = arm("base", run([skill, deliver]));
  const passing = arm("candidate", run([skill, verify, deliver]));
  const input = { cases: [entry], baseline: failing, candidate: passing };
  assert.equal(compare(input).decision, "eligible");
  assert.equal(compare({ ...input, baseline: passing, candidate: failing }).decision, "reject");
  assert.equal(compare({ ...input, cases: [{ ...entry, split: "tuning" }] }).decision, "reject");
  assert.equal(compare({ ...input, cases: [{ ...entry, reps: 2 }] }).decision, "unverified");
  assert.throws(() => compare({ ...input, candidate: {
    ...passing, settings: { ...settings, model: "another-model" },
  } }), /matching Codex settings/);
});
