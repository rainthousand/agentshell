<!-- OUTLINE_CONFIRMED -->
# Core Runtime Review Final Report

## Conclusion
Review and scoped fixes are complete. Ten correctness and safety findings were addressed. Intermittent jobs failures in the integrated fast tier remain unproven as resolved; targeted reruns pass, but this is not evidence that the underlying intermittent failure is eliminated. No commit or push was performed.

## Completed
| Severity | Finding And Resolution | Source |
| --- | --- | --- |
| P1 | Post-fix acceptance now executes the full configured test command with noCache enabled, without related-file hints. | [fix.js](../src/commands/fix.js) |
| P1 | Failure cache writes reject results when the source fingerprint changed during execution. Lookup/explain reuse the initial fingerprint; writes still recompute it. | [cache.js](../src/core/cache.js) |
| P1 | Log references cannot traverse outside the logs directory through path components. The command reports a structured invalid-reference error. | [store.js](../src/core/store.js) |
| P1 | An old ledger lock is not stolen while its recorded owner remains alive. | [verified-savings-ledger.js](../src/core/verified-savings-ledger.js) |
| P2 | Runtime shutdown closes accepted sockets and concurrent close calls share completion. | [runtime-daemon.js](../src/core/runtime-daemon.js) |
| P2 | Invalidated or superseded metadata reads cannot resurrect stale runtime cache entries. | [runtime-daemon.js](../src/core/runtime-daemon.js) |
| P2 | Background commands receive EOF instead of an unsupported stdin pipe remaining open. | [job-manager.js](../src/core/job-manager.js) |
| P2 | The latest failed verification supersedes an earlier passing run status. | [store.js](../src/core/store.js) |
| P2 | Cache scanning fails closed on non-ignored symbolic-link inputs instead of silently omitting them. | [cache.js](../src/core/cache.js) |
| P2 | A byte budget too small for the next UTF-8 character reports an explicit error instead of returning a perpetually unchanged cursor. | [incremental-log.js](../src/core/incremental-log.js) |

## Remaining
Final coordinating verification subsequently passed: fast 555/555, integration
264/264, release 126 passed/one optional skip, benchmark 22/22. These results close
the reproducible integration failures in the tested configuration; the earlier
high-load sensitivity below remains a limit, not a proven production defect fix.

- Do not mark intermittent integrated jobs failures resolved. Log `log_mtqo6xjr_iod4f7` contains command timeout, CLI status timeout, and empty raw-argv output failures despite fast-tier concurrency 4.
- The advanced-workflow fixture persisted `timed_out`, `SIGTERM`, and zero stdout/stderr bytes for its 5-second command. This is not evidence of a completed-state read race. The removed raw-argv fixture did not preserve enough evidence to establish its terminal status.
- Job test assertions now include terminal state and CLI stdout/stderr. The raw-argv test checks completion before checking redaction. No timeout was increased in this follow-up.
- PID 88772 was observed running an older verify command for over 36 minutes and consuming CPU. Its ownership was not established and it was not terminated. This is a historical observation, not a current process-status claim.
- No additional architecture refactor or broader security guarantee is claimed. Full-suite acceptance belongs to the main agent.

## Verification
- Scoped serial module regression: 87/87 passed, covering runtime, jobs, logs, store, savings, cache, and fix workflows.
- After initial-fingerprint reuse: 19/19 cache and lifecycle tests passed, including a source-read-count assertion. Eleven focused regression tests were added across [core-lifecycle-review.test.js](../tests/core-lifecycle-review.test.js) and [fix.test.js](../tests/fix.test.js).
- Earlier job/runtime CLI rerun: 3 serial rounds, 6/6 passed; one preceding runtime startup attempt failed. Runtime failure assertions now retain JSON output.
- Latest three jobs cases: initial concurrency-3 run 3/3 passed; after diagnostic improvements, three more concurrency-3 rounds passed 9/9. Cases: advanced-workflow public job lifecycle, separate public CLI short jobs, and private raw-argv payload consumption.
- Latest repeat durations: advanced lifecycle 3.17-3.70s; six-job public CLI case 6.23-8.81s; raw-argv case 1.61-1.98s. Twelve independent Node-start probes passed in 97-201ms each.
- `git diff --check` passed. All test processes started for this review have ended. No new full suite or automatic fix is running from this task.
- Main-agent update, not independently rerun here: test:all reached the end of the fast tier; new profiles/exec targeted checks are green; native build passed. This does not assert that test:all has completed successfully.

## Scope Incident
An earlier `agentshell fix test --fast --compact` invocation automatically changed `src/commands/exec.js` from `argumentCount - 1` to `argumentCount - 0` under operation `op_mtqnd57y_7frxri`. This crossed the assigned write scope and was this review task's responsibility. That process tree was stopped; restoration was left to the main agent to avoid overwriting shared changes. No further automatic fix ran against the shared repository. Fix regression tests execute only inside temporary fixture projects. Historical run-status `passed` output is not used as acceptance evidence.
