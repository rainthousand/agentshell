# Reliability and benefit iteration

Status: implemented and integrated. Final revalidation: October 4, 2026
(Asia/Shanghai). No commit, push, installation, or release performed in this batch.

| Track | Owner | Status |
| --- | --- | --- |
| Repair transactions | Herschel | Complete: scoped apply/rollback, concurrent-change guards, regression tests |
| Adaptive exec output | Rawls | Complete: tagged tiny output, full-format escape hatch, signed accounting |
| Background jobs | Euclid | Complete: serialized terminal state, owned cancellation, phase diagnostics |
| CLI latency | Main | Complete: lazy imports, opt-in timing spans, comparative benchmark harness |
| Workflow benefits | Lovelace | Complete: four paired workflows, exact correctness oracle, negative controls |

Earlier uncommitted September 7 work is retained. Implementation was split among
four subagents and the main agent; final validation is integrated. Timing
evaluations ran after the full suite, separately from one another.

Synthetic workflows are not live-model agent trials, and character-based token
estimates are not billing measurements. The current source fingerprint is
`a6308af24d7b52fb9da7c4116174e62b5dcf53a81c522512ad465920940100ed`
(src/**, package.json, evaluator). It stayed unchanged throughout all 20 pairs.
The recorded Git revision is the base commit, not a commit of these dirty changes.

## Final Verification

Durable local evidence is under `.agentshell/reports/2026-10-04-final/`, ignored
by Git. Unlike the earlier temporary reports, these survive normal /tmp cleanup.

| Check | Result | Evidence file |
| --- | --- | --- |
| Fast tests | 604 passed | tests.log |
| Integration tests | 264 passed | tests.log |
| Release tests | 126 passed, 1 skipped | tests.log |
| Benchmark tests | 34 passed | tests.log |
| Total | 1,028 passed, 0 failed, 1 skipped | tests.log |
| Native build and built-in smoke | Passed, local ad-hoc signing | build.log |
| Native tiny/full compatibility | Both passed | native-smoke.json |
| Six jobs, concurrency two | 6/6, 1,466 ms, complete cleanup | jobs.json |
| Security scan | No findings | security.json |
| Skill budget gate | Passed; main router 546 estimated tokens | skill.json |
| Source CLI verify test --compact --no-cache | Passed, exit 0, cache disabled | verify.json |
| Source CLI run status --compact | Completed successfully | run-status.json |
| Whitespace check | git diff --check passed | Local check |

## Whole Workflow Measurements

Five repetitions per scenario, 20 valid pairs, zero invalid pairs. Each pair
checks identical initial and exact final files. Values below are medians; output
tokens include full stdout/stderr, project entry and follow-up log reads.

| Scenario | Raw / AS output tokens | Reduction | Raw / AS wall time (ms) |
| --- | --- | --- | --- |
| Search, read, edit, verify | 11,792 / 1,871 | 84.13% | 270.51 / 523.43 |
| Noisy verification | 11,612 / 824 | 92.90% | 209.05 / 368.28 |
| Tiny status task | 36 / 276 | -666.67% | 34.87 / 144.27 |
| Failure and log follow-up | 22,934 / 2,164 | 90.56% | 466.61 / 857.80 |

Aggregate estimated output tokens: 231,870 -> 25,675, saving 206,195 (88.927%).
Total local workflow wall time: 5,397.235 -> 9,765.742 ms. AgentShell was slower
in 19/20 pairs. Tool calls increased from 90 to 95 due to five explicit log
follow-ups. All five tiny-task pairs used more output tokens than raw commands.

This establishes a strong output reduction for these noisy fixtures, not a model
latency improvement. No model inference, prompt ingestion, reasoning, or host tool
transport envelope is measured. Current-source Node CLI results do not measure
the installed plugin or native binary performance. Full evidence: task-benefit.json.

## Everyday Output Measurements

Ten alternating samples after two warmups; synthetic jq tasks, full stdout.

| Case | Raw / AS estimated tokens | Reduction | Raw / AS median ms |
| --- | --- | --- | --- |
| Scalar | 2 / 60 | -2,900% | 3.63 / 50.00 |
| Array with 500 objects | 8,349 / 1,261 | 84.90% | 4.47 / 50.92 |
| 1,000 JSON records | 6,723 / 987 | 85.32% | 4.86 / 51.35 |

Structured large-output summaries retain a bounded preview and local raw log;
they are not lossless replacements for every raw value. The scalar tiny response
retains the exact answer but still costs more than raw text. Avoid wrapping every
tiny native command merely to claim coverage. Evidence: everyday.json.

## Limits And Historical Evidence

The September 12 latency baseline and temporary reports were removed by temporary
file cleanup before this resume. Historical warm-read p50 was 37.12 -> 35.53 ms
(about 4.3%); this was not reproduced as a fresh before/after result on October 4.
Read import count was reduced from 17 to 11. Do not generalize either observation
to all commands or advertise a universal speedup.

Initial read-only loading probe: 17 modules before, 11 after. Ten alternating
samples had median 229.85/178.08 ms and p95 576.86/15302.35 ms respectively. This
large tail is retained as a limitation; no stable latency improvement is inferred
from this initial loaded-host probe.

The historical September 12 privacy-safe session audit contained 3,885 records
(972 statically covered, 458 uncovered, 2,455
unparseable), including 389 recognized direct AgentShell invocations. The 583
other covered invocations are replacement candidates, not missed verified savings.
Its temporary artifact is no longer available; these are historical observations,
not a new audit or a global adoption claim.

Repair guards are check-and-rename, not kernel compare-and-swap or crash recovery.
Job process inspection and signalling are not atomic; ambiguous ownership fails
closed and may leave lost work for investigation. See fix-transaction.md and
job-reliability.md for the precise guarantees. No MCP work was added.
