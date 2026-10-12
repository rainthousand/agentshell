# Foreground verification lifecycle incident

## Evidence and scope

The reported Codex thread (display title: `二期`) ran the installed
`1.0.0+codex.20260827083508` launcher with `verify test --compact`.
The recorded operation lasted 889448 ms (approximately 14 minutes 49 seconds)
and ended with exit status 130. Process snapshots still showed the native
AgentShell wrapper and `go test -json ./...` at approximately 11 minutes
46 seconds. A later search for `go test ./...` was not sufficient evidence of
termination because it omitted `-json` and the native wrapper name.

This confirms prolonged execution and interruption, not which business test
was stuck. The business repository's full suite was not rerun or modified.
No unrelated sessions or dashboard processes were terminated.

## Cause

Foreground verification used `src/core/run.js`, not the bounded generic exec
runner. It accumulated output until child `close`, without timeout, progress,
output bounds, explicit stdin EOF or owned process-group cancellation. A slow
test therefore remained invisible; descendants retaining inherited pipes
could prevent completion even after the parent exited.

The inherited-pipe case was reproduced with disposable Node fixtures. It is a
confirmed runner defect, not proof that it caused this particular Go run.

## Changes

- Default five-minute per-command deadline; CLI accepts a shorter deadline.
- Ten-second stderr progress counters without command/log content.
- Bounded stdout/stderr capture and explicit stdin EOF.
- POSIX original-group cancellation, escalation and bounded drain checks.
- Structured timeout/cancel/truncation/cleanup metadata and failure summaries.
- No success-cache writes or savings credit for incomplete verification.
- Benchmark rejects incomplete capture rather than reporting false savings.

See [verify-lifecycle.md](verify-lifecycle.md) for cleanup limitations and
separate runner boundaries. These controls do not replace selecting a focused
Go package/test set; full integration tests may require services or fixtures.

## Validation

Disposable fixtures cover normal EOF, startup failure, progress observer failure,
silent timeout, output overflow, cancellation, cancellation during cleanup,
inherited pipes, background workers and TERM-resistant descendants. CLI tests
cover single final JSON, timeout validation, SIGINT/SIGTERM exit status, privacy
of progress counters, cache exclusion and savings exclusion.

Local logs are under `.agentshell/reports/2026-10-12-verify-lifecycle/`.
The full regression run passed 1115 tests with zero failures and one skip.
After the final lifecycle/Go-quality adjustments, the targeted run passed all
47 tests. Source CLI `verify test --compact --no-cache` completed in 56275 ms,
emitted progress every ten seconds, and returned exit 0 with no timeout,
truncation or incomplete-cleanup flags. `git diff --check` passed.

No commit, push or plugin-cache replacement is part of this source repair.
The old installed native launcher must be rebuilt/replaced before other
sessions can use these changes.
