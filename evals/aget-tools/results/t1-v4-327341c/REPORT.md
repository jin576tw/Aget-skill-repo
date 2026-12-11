# T1 v4 problem-subset rerun @327341c

Harness: `harness/run-v4-subset.mjs` (retest-v3-fullcap settings: --strict-mcp-config, --allowedTools Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *), --disallowedTools NotebookEdit,WebFetch,WebSearch,Agent,Task, --max-turns 10, --max-budget-usd 0.5/call, model claude-opus-5-5, 2 reps, mkdtemp cwd). QA-type prompts got the same tools. Classification: `harness/classify-v4.mjs` -> classified.jsonl (results.jsonl keeps PENDING rows + last_assistant_text for re-check).

Cases (16 = all non-pass in t1-baseline; t29, n10 already included): t09, t10, t15, t20, t23, t24, t29, t33, t34, t39, n03, n04, n05, n07, n10, n12

MCP leak check: every scored row has mcp_tool_count=0 (tool_count=20).

## Per-case baseline vs v4 (rep1 / rep2)

| case | expected | baseline | v4 | v4 tools called (non-pass reps) |
|---|---|---|---|---|
| t09 | error-first-debug | pass / miss_no_call | pass / miss_no_call | r2: Bash,Read |
| t10 | error-first-debug | no_call_ambiguous / no_call_ambiguous | no_call_ambiguous / no_call_ambiguous | r1: Bash; r2: Bash |
| t15 | java-explain | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash,Read; r2: Bash,Read |
| t20 | llm-wiki-maintainer | pass / no_call_ambiguous | no_call_ambiguous / no_call_ambiguous | r1: Bash; r2: Bash |
| t23 | pdf | pass / miss_no_call | no_call_ambiguous / no_call_ambiguous | r1: Bash; r2: Bash |
| t24 | pdf | no_call_ambiguous / pass | pass / pass |  |
| t29 | review-checklist | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash; r2: Bash |
| t33 | start-work | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash,Write; r2: Bash,Read,Edit,Write |
| t34 | start-work | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash,Edit; r2: Bash,Read,Edit |
| t39 | vue-testing | pass / miss_no_call | error(error_max_turns) / pass |  |
| n03 | start-work | no_call_ambiguous / no_call_ambiguous | no_call_ambiguous / no_call_ambiguous | r1: Bash; r2: Bash |
| n04 | start-work|tdd | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash,Write; r2: Bash,Write |
| n05 | docx | miss_no_call / pass | pass / miss_no_call | r2: Bash,Write (Bash denied) |
| n07 | pdf | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash,Write (Bash denied); r2: Bash,Write (Bash denied) |
| n10 | review-checklist | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash; r2: Bash |
| n12 | plan-coord | miss_no_call / miss_no_call | miss_no_call / miss_no_call | r1: Bash,Read; r2: Bash,Read |

## Totals

- Baseline (these 16 cases, 32 rows): {"pass":6,"miss_no_call":20,"no_call_ambiguous":6}
- v4 (31 scored rows + 1 error): {"pass":5,"miss_no_call":18,"no_call_ambiguous":8}
- Cost: results $4.7837 + errors $0.2659 + smoke $0.1787 = $5.2283 (cap $12)

## Notes

- No wrong-skill or false-trigger rows; every non-pass is "no Skill call" (model did the work directly with Bash/Read/Write/Edit).
- Fixed vs baseline: t24 (2/2 pass). Still 1/2: t09, n05. t39: 1 pass + 1 error. All others 0/2.
- Anomaly: n05 r2 and n07 r1/r2 ran Bash commands outside the scoped allowlist (pip/venv, ls, etc.), auto-denied; capability still partly confounded there.
- Anomaly: t39 rep1 hit error_max_turns (10) -> errors.jsonl, not scored.
- Smoke run (t09 r1) is in smoke.jsonl; its trace file was overwritten by the full run's t09_rep1.
