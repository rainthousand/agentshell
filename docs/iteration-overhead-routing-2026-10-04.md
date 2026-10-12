# Routing, overhead and workflow iteration

Status: implementation and local integration complete. A reliable live-agent
paired comparison remains blocked as documented below. No commit, push,
installation or remote repository change.

| Track | Owner | State |
| --- | --- | --- |
| Short-command policy | Harvey | Complete; shared policy 188 tokens, main skill 655, focused checks passed |
| Fixed invocation overhead | Main | Registration heartbeat reuse implemented; event-preservation tests passed |
| Batch known-location reads | Banach | Implemented; paired-read evaluator and focused tests passed |
| Failure evidence | Pasteur | Implemented; Java/Python, boundary and redaction tests passed |
| Actual agent evidence | Dewey | Importer implemented; live probe succeeded, reliable paired comparison blocked by missing model identity |

Local evidence directory: `.agentshell/reports/2026-10-04-optimization/`.
The `before/` copy preserves src, schemas and package.json before this round's
runtime changes. Do not substitute the older Git HEAD for this dirty-source
baseline. Measurements run serially after integration. Static policy tests,
scripted workflow comparisons and actual model-agent trials are separate evidence
categories; output-character estimates are not actual model token usage.

## Scope

- Raw short-command routing is a narrow opt-in policy gate, not host interception
  or an excuse to bypass secret handling, audit requirements, or failed commands.
- The 15-second registration heartbeat only coalesces registry lastSeenAt writes.
  Events, operations, forced lifecycle registration and dashboard refresh remain.
- Batched large-file prefix ranges preserve byte limits, complete-line checks and
  window hashes. They do not authorize full-file edits with a window hash.
- Failure summaries remain bounded excerpts; full evidence remains in logs.
- Live agent evaluation must preserve the model, task, initial contents, permission
  settings and independent correctness checks across arms, and retain unknown usage.

## Agent Evidence Status

The recorded-pair importer is complete, with bounded regular-file input,
independent success provenance, matched conditions, and signed regressions.
Verified failed attempts remain in success-rate denominators; only completed,
successful pairs can contribute cost savings. Unknown outcomes remain explicit.

One live synthetic raw-arm probe completed successfully in 26,911 ms. Provider
usage counters were captured, but the event stream did not expose a resolved
model ID; tool rounds and hidden-instruction equivalence also remain unknown.
Consequently no paired benefit claim is valid. The full live comparison is NOT
complete. This limitation is not substituted with synthetic script results.
See `agent-task-paired-eval.md` and the ignored local `live-agent-probe.json`.

The probe used standard workspace-write controls, disabled shell network, ignored
user configuration/rules, and did not copy credentials or store raw transcripts.
Broader filesystem read visibility remains a limitation, not strict read isolation.

## Final Checks

| Check | Result | Local evidence |
| --- | --- | --- |
| Fast | 661 passed | tests-all.log |
| Integration | 264 passed | tests-all.log |
| Release | 129 passed, 1 skipped | tests-all.log |
| Benchmark | 38 passed | tests-all.log |
| Total | 1,092 passed, 0 failed, 1 skipped | tests-all.log |
| Native build and built-in smoke checks | Passed | build.log |
| Skill budget | Main 655 estimated tokens; shared supplementary policy 188 | skill.json and routing tests |
| Security scan and command-contract audit | Passed | security.json, contracts.json |
| Source verify test --compact --no-cache | Passed, exit 0, cache disabled | verify.json |
| Source run status --compact | Completed | run-status.json |
| Diff whitespace | Passed | git diff --check |

All evidence names resolve under the local evidence directory above. Full-suite
execution preceded the timed comparisons. Four implementation agents worked on
disjoint files; the coordinator integrated, reviewed and measured serially.

## Invocation Latency

Ten alternating before/after samples after two warmups per scenario. These are
small descriptive samples, not statistically established universal improvements.
The before source is this iteration's preserved working-tree baseline, not HEAD.
Registered fixtures use a private HOME outside the OS temporary directory, so
registration and dashboard work are included without changing the user's registry.

Warm registered source CLI results (milliseconds):

| Command | Before p50 / p95 | After p50 / p95 | p50 reduction |
| --- | --- | --- | --- |
| pwd | 41.34 / 44.98 | 40.51 / 42.24 | 2.01% |
| read | 35.43 / 42.13 | 34.77 / 36.22 | 1.86% |
| cache explain | 82.63 / 84.73 | 83.57 / 87.23 | -1.14% |
| small exec | 63.89 / 70.42 | 62.61 / 64.23 | 2.00% |

Fresh local-state registered reads were 70.57 -> 67.67 ms p50 (4.11%);
fresh-state small exec regressed by 0.54%. Fresh state resets local `.agentshell`,
not OS caches or the isolated global registry. The cache-explain command still
forces lifecycle refresh, so the heartbeat optimization does not target it.

Standalone warm registered read p50 was 40.80 -> 39.45 ms (3.31%). Other standalone
results were mixed, including pwd 46.76 -> 46.82 and cache explain 84.21 -> 84.86.
Comparing current source to current native separately, native was slower in these
samples (warm read 34.88 vs 40.73 ms). Bundling is not evidence of a speedup.

All results, including regressions and unregistered controls, are retained in
source-temporary.json, source-registered.json, native-registered.json, and
current-source-vs-native.json. Changes of a few percent may include host noise.

## Complete Scripted Workflows

Five repetitions of four scenarios: 20/20 valid pairs, exact final-file and
semantic-answer correctness. Source fingerprint stayed stable:
`50c9b4030fd20e9a5664dc75de2e39c63f8cdc6fa093bbf6eabd930a81a16b60`.

| Scenario | Raw / AS output-token estimate | Raw / AS median ms |
| --- | --- | --- |
| Search/read/edit/verify | 11,792 / 1,871 | 186.288 / 392.179 |
| Noisy verification | 11,612 / 824 | 133.623 / 278.985 |
| Tiny status task | 36 / 276 | 29.719 / 123.624 |
| Failure and follow-up | 22,934 / 1,815 | 313.644 / 583.407 |

Full output estimates total 231,870 -> 23,930 (89.68% reduction; 207,940 saved).
Tool calls are 90 vs 90. Local wall time totals 3,406.346 vs 6,821.982 ms: all
20 AgentShell scripted arms remained slower than raw. This excludes model latency
and cannot establish an end-to-end user speedup. Evidence: task-benefit.json.

Compared with the prior same-day fixed-fixture report, the failure scenario now
needs no extra log read (five extra reads -> zero), reducing per-task output
estimates 2,164 -> 1,815 and calls 8 -> 7. Overall AgentShell estimates reduced
25,675 -> 23,930. Do not attribute wall-time differences between separate runs to
the optimization; host conditions differ. The alternating CLI comparison above
is the controlled latency measurement.

The tiny case intentionally still forces wrapping as a negative control. It does
not exercise the new policy or prove that real agents will choose raw execution.
Policy selection remains statically evaluated; no automatic host interceptor was
added. Intentional raw bypass supplies no verified AgentShell savings record.

## Batch Read Tradeoff

Exact answer comparisons include file content, line locations, full/window hash
semantics and per-file errors. Measured existing route, not a newly invented
batch command:

| Case | Separate / batch calls | Separate / batch full bytes | Exact-equivalent |
| --- | --- | --- | --- |
| Three valid locations | 3 / 1 | 1,681 / 2,585 | Yes |
| One missing file | 3 / 1 | 1,282 / 2,103 | Yes |
| Both reads fail | 2 / 1 | 315 / 864 | Yes |
| Large-file prefix | 2 / 1 | 1,137 / 1,931 | No: hash scope differs |

Batch metadata currently costs more output bytes. It reduces tool calls, not
necessarily tokens or observed agent rounds. The new range-window support makes
previously budget-rejected large-file prefixes readable; a window hash is not
interchangeable with a full hash. The evaluator correctly refuses equivalence
for that case. Evidence: batch-read.json.
