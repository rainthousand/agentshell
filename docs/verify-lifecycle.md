# Verify lifecycle

Shell-backed verification uses `runShell(command, root, options)`. Verification
defaults to a shared 300000 ms deadline, with a maximum of 300000 ms.
`verify test --timeout-ms 5000 --compact` sets a shorter deadline; CLI and API
reject non-integers and values outside 1..300000 before project work. A related
test and subsequent full verification consume the same remaining budget.

The CLI writes `AGENTSHELL_PROGRESS {"elapsedMs":10000,"observedBytes":0}`
to stderr at a default interval of 10000 ms while the shell is running. Progress
contains only counters, never paths, commands or log contents. Stdout remains
one final JSON response. API callers get no progress output unless they provide
`onProgress`; `progressIntervalMs` and `handleSignals` are forwarded to the
runner, defaulting to 10000 and true respectively.
CLI cancellation preserves exit status 130 for SIGINT and 143 for SIGTERM.

Capture is bounded to 4 MiB total (2 MiB per stream, head and tail retained).
Stdin is closed. POSIX children run in their own process group. Timeout and
cancellation send TERM (or the requested signal), then escalate after 250 ms
when process identities still establish group ownership. A subsequent bounded
check verifies the original group is gone; pipe closure alone is insufficient.
Leader exit with inherited pipes has a 500 ms drain grace. Unverifiable cleanup
after interruption or retained pipes fails closed. A normal completed child with
closed pipes does not fail solely because sandbox policy denies `ps`.
`processGroupInspection: unavailable` and `cleanupVerified: false` disclose that
the original process group could not be independently inspected; this is not a
claim of process-tree cleanup. This keeps successful tests usable in Codex's
workspace-write sandbox without hiding interrupted-cleanup uncertainty.
Project discovery/cache hashing consume the remaining verification budget, but
synchronous filesystem inspection cannot be interrupted by this child supervisor.
Cleanup adds bounded grace plus process-inspection time.

This is original-process-group supervision, not OS-wide containment: children
deliberately escaping through `setsid`/daemonization and SIGKILL of AgentShell
itself are outside the guarantee. Windows cannot verify a POSIX process group
and interrupted runs report incomplete cleanup. Identity checks and signals
are separate OS calls, not an atomic operation.

Fresh responses include additive `execution` metadata: timeout, cancellation,
signal, cleanup status, truncation, byte counts, output cap, and spawn error.
Timeout, cancellation, signal termination, spawn failure, incomplete cleanup,
and truncation fail verification even when the process exits zero. The summary
states lifecycle failures before any test diagnostic. Such executions are not
cached. Operation/run history keeps execution metadata but omits raw output
savings counters and uses a null cache baseline key, preventing token savings
and cache-time baseline credit from incomplete runs. Complete test failures
retain the existing failure-cache behavior. Cache hits do not run a process and
do not claim fresh execution metadata.

## Separate runners

Go quality verification calls `runGoQuality` with a shared remaining deadline
and cumulative progress counters. It reports `runner: "go-quality"` and
`lifecycleControlled: true`. Explicit `--timeout-ms` is supported. Quality stops further batches
or modules on timeout, cancellation, signal, spawn error, truncation, or incomplete
cleanup. It propagates these flags and cumulative observed/captured byte counts to
verify, so incomplete quality execution cannot succeed or earn savings credit.
Its aggregate output cap is unknown (`outputLimitBytes: null`), not a global cap.
Focused Go verification uses the same argv supervisor with cancellation and
progress callbacks. Background jobs retain their separate managed-worker
lifecycle; they have not been migrated to this foreground supervisor.
Cache management has no process to time.

## Integration boundary

`src/core/process-supervisor.js` owns shared supervision, cleanup and progress.
`run.js` and `bounded-process.js` are shell and argv adapters respectively.
`verify` consumes its result without a second timer or competing signal handler.
The savings collector, ledger and generic cache writer independently reject
incomplete lifecycle evidence, in addition to verify's call-site guard.

Focused tests use fake shell results and disposable Node fixtures, not a real Go
repository. Run `node --test tests/verify-lifecycle.test.js`.
