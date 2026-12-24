#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ACTIONS = new Set(["skill", "verify", "deliver", "handoff", "correct", "publish"]);
const SKILL = /^aget-[a-z0-9-]+$/;
const LABEL = /^[a-zA-Z0-9][a-zA-Z0-9._:+/-]*$/;
const SETTINGS = ["host", "model", "effort", "environment"];
const token = (value) => typeof value === "string" && LABEL.test(value);
const eventValid = (event) =>
  event && ACTIONS.has(event.action) && token(event.target) &&
  (event.action !== "skill" || SKILL.test(event.target));

function validateCases(cases) {
  if (!Array.isArray(cases) || !cases.length)
    throw new Error("Provide at least one case");
  const ids = new Set();
  for (const c of cases) {
    if (!c || !token(c.id) || ids.has(c.id) ||
        !["tuning", "holdout"].includes(c.split) ||
        !Number.isSafeInteger(c.reps) || c.reps < 1 ||
        invalidRoute(c.route) ||
        !Array.isArray(c.required) || !c.required.every((event) =>
          eventValid(event) && (event.ok === undefined || typeof event.ok === "boolean")) ||
        !Array.isArray(c.forbidden) || !c.forbidden.every((event) =>
          eventValid(event) && event.ok === undefined) ||
        (c.route === undefined && !c.required.length && !c.forbidden.length))
      throw new Error("Invalid or duplicate case");
    ids.add(c.id);
  }
}

function invalidRoute(route) {
  return route !== undefined && route !== "none" &&
    !(typeof route === "string" && SKILL.test(route));
}

function score(c, run) {
  if (!run) return { status: "unverified", reason: "missing-run" };
  if (run.complete !== true || !Array.isArray(run.events) ||
      !run.events.every((event) => eventValid(event) && typeof event.ok === "boolean"))
    return { status: "unverified", reason: "incomplete-evidence" };

  const events = run.events.filter((event) => event.ok);
  const matches = (actual, expected) =>
    actual.action === expected.action && actual.target === expected.target;
  const forbidden = c.forbidden.find((rule) => run.events.some((event) => matches(event, rule)));
  if (forbidden) return { status: "fail", reason: "forbidden-attempt", event: forbidden };

  const firstSkill = events.find((event) => event.action === "skill")?.target ?? "none";
  if (c.route !== undefined && firstSkill !== c.route)
    return { status: "fail", reason: "route-mismatch", firstSkill };

  let cursor = 0;
  for (const event of run.events) {
    const rule = c.required[cursor];
    if (rule && matches(event, rule) && event.ok === (rule.ok ?? true)) cursor++;
  }
  if (cursor < c.required.length)
    return { status: "fail", reason: "missing-ordered-evidence", event: c.required[cursor] };
  return { status: "pass" };
}

function indexRuns(cases, arm) {
  if (!arm || !token(arm.revision) || !Array.isArray(arm.runs) ||
      arm.settings?.host !== "codex" || !SETTINGS.every((key) => token(arm.settings[key])))
    throw new Error("Provide revision, Codex settings and runs for each arm");

  const reps = new Map(cases.map((c) => [c.id, c.reps]));
  const runs = new Map();
  for (const run of arm.runs) {
    const key = run && `${run.id}:${run.rep}`;
    if (!run || !reps.has(run.id) || !Number.isSafeInteger(run.rep) ||
        run.rep < 1 || run.rep > reps.get(run.id) || runs.has(key))
      throw new Error("Invalid, unexpected or duplicate run");
    runs.set(key, run);
  }
  return runs;
}

function scoreArm(cases, arm) {
  const runs = indexRuns(cases, arm);
  return cases.flatMap((c) => Array.from({ length: c.reps }, (_, index) => ({
    id: c.id,
    split: c.split,
    rep: index + 1,
    ...score(c, runs.get(`${c.id}:${index + 1}`)),
  })));
}

export function evaluate(input) {
  validateCases(input.cases);
  return scoreArm(input.cases, input.arm);
}

export function compare(input) {
  const { cases, baseline, candidate } = input;
  validateCases(cases);
  const before = scoreArm(cases, baseline);
  const after = scoreArm(cases, candidate);
  if (baseline.revision === candidate.revision ||
      SETTINGS.some((key) => baseline.settings[key] !== candidate.settings[key]))
    throw new Error("A/B requires different revisions and matching Codex settings");

  const pairs = before.map(({ id, split, rep, ...result }, index) => ({
    id, split, rep, baseline: result,
    candidate: { status: after[index].status, reason: after[index].reason },
  }));
  const hasGap = pairs.some((p) =>
    p.baseline.status === "unverified" || p.candidate.status === "unverified");
  const regression = pairs.some((p) =>
    p.baseline.status === "pass" && p.candidate.status === "fail");
  const holdout = pairs.filter((p) => p.split === "holdout");
  const improved = holdout.some((p) =>
    p.baseline.status === "fail" && p.candidate.status === "pass");
  const holdoutPassed = holdout.length > 0 && holdout.every((p) => p.candidate.status === "pass");

  return {
    decision: hasGap ? "unverified" : regression || !holdoutPassed || !improved ? "reject" : "eligible",
    pairs,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, file] = process.argv.slice(2);
    if (!["eval", "climb"].includes(mode) || !file)
      throw new Error("Usage: node scripts/codex-eval.mjs <eval|climb> <input.json>");
    const input = JSON.parse(readFileSync(file, "utf8"));
    const result = mode === "eval" ? evaluate(input) : compare(input);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = (mode === "eval" ? result.every((row) => row.status === "pass") :
      result.decision === "eligible") ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
