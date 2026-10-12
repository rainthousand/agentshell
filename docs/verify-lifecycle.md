# Verify lifecycle

Shell-backed verification uses `runShell(command, root, options)`. Each shell
execution defaults to a 300000 ms deadline, with a maximum of 300000 ms.
`verify test --timeout-ms 5000 --compact` sets a shorter deadline; CLI and API
reject non-integers and values outside 1..300000 before project work. A related
test and subsequent full verification each receive their own deadline.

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
fails closed instead of killing unrelated processes or waiting indefinitely.
The deadline covers child execution, not project discovery/cache hashing, and
cleanup adds bounded grace plus process-inspection time.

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

Go quality verification still calls `runGoQuality`, not `runShell`. It reports
`runner: "go-quality"` and `lifecycleControlled: false` in execution metadata. Explicit
`--timeout-ms` is rejected for this path rather than silently ignored. This
Each quality subprocess inherits the runner's default deadline, but there is no
single aggregate deadline or CLI progress callback. Quality stops further batches
or modules on timeout, cancellation, signal, spawn error, truncation, or incomplete
cleanup. It propagates these flags and cumulative observed/captured byte counts to
verify, so incomplete quality execution cannot succeed or earn savings credit.
Its aggregate output cap is unknown (`outputLimitBytes: null`), not a global cap.
This change does not promise a shared lifecycle controller for Go quality or the separate
`verify go` / `verify changed` commands. Cache management has no process to time.

## Integration boundary

`src/core/run.js` owns supervision, process cleanup and progress scheduling.
`verify` consumes its result without a second timer or competing signal handler.
The savings collector currently accepts all verify operations; the omitted
counters/null baseline key prevent positive credit here. A defense-in-depth
collector guard rejecting incomplete `operation.execution` remains advisable
for other producers. The generic cache writer should likewise reject incomplete
execution independently of verify's call-site guard.

Focused tests use fake shell results and disposable Node fixtures, not a real Go
repository. Run `node --test tests/verify-lifecycle.test.js`.
