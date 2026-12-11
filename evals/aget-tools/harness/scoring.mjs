// T1 routing scoring rules, versioned so reruns and re-scoring use the same frozen judgement.
// v1 (until 2026-11-30): pass = first Aget Skill call is in `expected`; NONE cases pass with no Skill call.
// v2 (user-approved 2026-11-30, recorded in t1-eval-hillclimb handover, frozen here 2026-12-11):
//   - start-work first, then an expected domain skill later in the same run, passes
//     (only for cases whose expected list does not already contain start-work);
//   - a case with `acceptNone: true` also passes when no Skill is called (n12).
export const SCORING_VERSION = "t1-v2-2026-12-11";

export function scoreRouting(testCase, skills) {
  const exp = testCase.expected;
  const first = skills[0] ?? null;
  if (exp[0] === "NONE") return { pass: skills.length === 0, rule: "none" };
  if (exp.includes(first)) return { pass: true, rule: "first" };
  if (first === null && testCase.acceptNone) return { pass: true, rule: "accept-none" };
  if (first === "start-work" && !exp.includes("start-work") && skills.slice(1).some((k) => exp.includes(k)))
    return { pass: true, rule: "start-work-then-domain" };
  return { pass: false, rule: first === null ? "no-call" : "wrong-skill" };
}
