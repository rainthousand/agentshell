# Task Benefit Evaluator

This local evaluator compares four complete, deterministic scripted workflows using raw commands and the current `node src/cli.js`. It measures full workflow responses and checks identical exact final files and semantic answers. It is **not** a model-agent end-to-end benchmark, a model token bill, or evidence of external-user success.

## Run

From the repository root:

```bash
node scripts/task-benefit-evaluator.js --repetitions 1
node scripts/task-benefit-evaluator.js --repetitions 5 --report /tmp/task-benefit-new.json
node scripts/task-benefit-evaluator.js --repetitions 1 --scenario tiny-output,failure-log-followup
node scripts/task-benefit-evaluator.js --repetitions 1 --session-audit /tmp/agentshell-session-adoption-20260912.json
node --test --test-concurrency=1 tests/task-benefit-evaluator.test.js
```

The default is three repetitions of all four cases. Repetitions are limited to 1..50, timeout to 1..60000 ms per subprocess (default 15000), and captured output to 256..4194304 bytes per subprocess (default 1048576), configured with `--timeout-ms` and `--max-output-bytes`. Cases run serially, and the fixture test driver is serial. No full repository suite runs.

Stdout is always JSON. `--report` also writes the same JSON to a **new** file; existing files are never overwritten and parent directories must exist. Exit 0 means all paired workflows are complete, correct and source-stable, not that AgentShell saved tokens or time. Exit 1 means an invalid option, setup failure, incomplete/incorrect pair or source change. A failed pair remains visible with a bounded failure code and event measurements.

## Four Cases

| Case | Complete scripted task |
| --- | --- |
| `search-read-edit-verify` | Inspect project entry, locate invoice calculation with scoped search, read implementation and tests, apply a fixed rounding repair, run noisy verification. |
| `noisy-verification` | Inspect project entry and the test driver, run all 576 catalog checks and boundary assertions. |
| `tiny-output` | Inspect project entry and obtain the exact `READY` output line through a raw command or public AgentShell exec response. Negative-control case for wrapper overhead. |
| `failure-log-followup` | Inspect entry, reproduce a refund failure, recover the required policy detail from a bounded local log if absent, search/read implementation and rules, patch configuration, reverify. |

Both arms use the same fixture files, task, deterministic edit operation and `npm run test` driver. Raw search/read uses scoped `rg` and `sed`, not whole-repository dumps. AgentShell uses `start`, `grep`, `read`, `verify test --no-cache`, `exec`, and a conditional `log get --tail 8`. Every arm includes project-entry cost: raw reads the manifest, AgentShell runs compact start. Both use the same plain Node edit helper so editing machinery is held constant. These are pre-authored policies, not model-generated decisions or repairs.

The test driver is a dependency-free synthetic checkout application. No package install, network request, original session command, `agentshell fix`, Git checkout, commit or push is performed. Node, npm, rg, sed and cat must already be on PATH; the raw workflow targets a POSIX environment.

## Isolation And Correctness

Each arm/repetition receives a fresh temporary workspace and private HOME, npm cache and configuration. Inherited credentials and Node preload options are not forwarded. Global AgentShell dashboard registration is disabled. Only the current source CLI is used; no installed/native launcher is consulted. Temporary fixtures and logs are removed in `finally` after the run.

To honor the no-commit constraint, fixture identity is a SHA-256 content snapshot rather than a newly created Git commit. Each pair records its identical initial snapshot and expected final snapshot. The existing source HEAD is read only; hashes of `src/**`, the evaluator and the package manifest detect dirty-source changes during the evaluation. A source change invalidates every pair for benefit aggregation so mixed versions cannot be mistaken for a comparison.

The independent harness oracle checks exact final file contents (all fixture files, ignoring only AgentShell state) and actual invoice values `[51,149,99]`, refund eligibility `[false,true,true,false]`, catalog size `48`, and status output `READY\n`. Both observed answers and expected answers appear in the report. Equal exit statuses or equal wrong answers do not establish correctness. A correct oracle cannot rescue a worker that failed to retrieve required evidence, exceeded a limit, or stopped before completion.

Worker evidence checks consume public JSON, accepting additional/adaptive exec fields. The tiny-output check requires an exact line, not a `READY` substring or merely `ok:true`. Missing required evidence triggers at most one local log probe. The log reference must match a bounded safe identifier; suggested command strings are never executed. Failure-context reads and extra log probes are charged to their own arm.

## Report Semantics

`pairs` retains every attempted repetition, execution order, initial/final hashes, exact oracle answers, outcome and per-call measurements. It does not retain command arguments, stdout/stderr bodies, local fixture paths or environment values. `scenarios` and `summary` aggregate **only** complete, correct, source-stable pairs. Invalid attempts are counted separately, and remain inspectable rather than disappearing as apparent savings.

- `estimatedOutputTokens`: sum of `ceil((stdout.length + stderr.length) / 4)` for **each** workflow tool invocation. This counts the full public JSON response, stderr, start overhead, shared edit acknowledgments and all additional log/read probes. It is a UTF-16-code-unit heuristic consistent with existing local benchmarks, not a tokenizer or billing measurement.
- `toolCalls` and `rounds`: one per sequential scripted invocation. They are not model reasoning turns. `followUpReads` counts recovery log reads and post-failure implementation/configuration reads; `logFollowUpReads` isolates the log subset.
- `wallTimeMs`: whole-workflow monotonic elapsed time, including command startup, orchestration and follow-ups. p50 is the median (average of the middle pair for even counts); p95 is nearest rank. Per-call elapsed measurements are also retained. Paired saved time is raw minus AgentShell.
- `negativeBenefit.outputTokens`, `.wallTime`, `.toolCalls`: proportion of eligible pairs where the AgentShell cost is strictly greater than raw. Ties are not negative; empty denominators return `null`. There is no blended token/time score. Aggregate token reduction uses sums, not an average of percentage reductions.
- Bounded capture failures and CLI truncation invalidate the workflow. Partial output is retained as charged attempt measurements, but it cannot produce a savings claim. The report never silently measures a clipped preview as the full response.

The measurement excludes fixture creation/cleanup, source fingerprinting, the harness-only correctness oracle, report serialization, host-specific tool envelopes, model prompts, reasoning and decisions. Oracle output is not shown to the scripted worker and does not guide its policy. No model is invoked. Fresh fixtures disable verification-cache reuse; OS/filesystem caches remain uncontrolled. Pair order alternates by repetition, with no warmups. Small-sample p50/p95 values are descriptive, not population estimates.

## Optional Adoption Context

`--session-audit` accepts an existing aggregate JSON report from `scripts/session-command-audit.js`, currently version 2. It does not open session files, add a parser for original commands, or replay anything. Input is capped at 1 MiB and aggregate totals must reconcile. Only validated counts, normalized cutoff time, basic audit-health counts and a fixed allowlist of candidate command families enter the evaluator output.

The categories remain separate:

- `observedRecognizedAgentShellInvocations`: the audit's direct `agentshell` / `ashell` family observations, including launcher forms already recognized by that audit.
- `otherCoveredInvocations`: covered commands minus those recognized invocations. These are **capability candidates**, not demonstrated AgentShell use or successful conversions.
- `uncoveredInvocations` and `unparseableInvocations`: explicit residual categories, not assumed failures or opportunities.

`recognizedInvocationShare` uses all included audit observations, including unknowns, as its denominator. Wrapped commands, source CLI calls via `node`, and dynamic invocations can be missed; recognized invocations do not prove successful execution. Known raw supported families are shown as candidates only, not a blanket recommendation to wrap every sed/rg/cat call. Audit counts are contextual observations, never weights for synthetic savings, unique-user counts, causal adoption estimates or model task outcomes.

The supplied September 12 aggregate can therefore be interpreted as 389 recognized invocations, 583 other covered candidates, 458 uncovered and 2455 unparseable out of 3885 observations. The 972 covered count includes those 389 invocations. The audit describes 162 files with a 06:00Z cutoff; it does not establish success for any of those calls. Final integrated benefit measurements belong in the main evaluation report, not in these usage counts.
