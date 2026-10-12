# CLI latency diagnostics

Normal CLI behavior is unchanged. Set `AGENTSHELL_TRACE_TIMING=1` to emit one
`AGENTSHELL_TIMING` JSON line on stderr after command finalization:

```bash
AGENTSHELL_TRACE_TIMING=1 agentshell read package.json --head 2
AGENTSHELL_TRACE_TIMING=1 agentshell verify cache explain --compact
```

No arguments, paths, command output, or project metadata are included in that line.
Tracing is off by default and adds no fields to the command's stdout contract.
The lightweight version/help/manual entry points do not load this diagnostic.

## Measurements

- `startup-and-runtime-import`: process uptime through initial CLI runtime imports,
  including Node startup. This is not solely JavaScript execution time.
- `command-import`: loading the selected command implementation.
- `command-execute`: project work through the result presented to `emit`.
- `compact-budget`: enforcing the public response budget.
- `output-serialize-write`: JSON serialization and submission to stdout, not the
  downstream consumer's read time.
- `telemetry-write`: event, workspace registration, and run-state recording when
  enabled. Individual persistence spans are also reported.
- `dashboard-finalize`: optional metrics/snapshot refresh after output. Lifecycle
  commands that bypass `emit` also include their remaining work in this phase.
- `cache-input-scan` and `cache-fingerprint`: nested synchronous spans inside
  command execution. Do not add these spans to the sequential phase totals.

`totalMs` is process uptime before the diagnostic is emitted. It does not include
stderr/stdout draining, process shutdown, tool transport, or model inference.
Use an external timer for complete subprocess wall time.

## Paired benchmark

```bash
node scripts/cli-latency-benchmark.js <before-root> <after-root> 10 /tmp/latency.json
```

Each arm launches a new Node process. Execution order alternates. The same fixture
contains one manifest and 100 source files. Fresh-state samples remove local
AgentShell state before every call; warm-state samples retain it. Neither mode is
a cold filesystem benchmark or a persistent-process benchmark. No daemon is
automatically started. Existing runtime metadata APIs are not replaced or expanded.

Wall-time samples run without diagnostics. Separate diagnostic probes produce a
phase breakdown and Node ESM module counts; their times are not pooled into the
p50/p95 samples. Events remain enabled, but temporary fixtures intentionally do not
register as user workspaces or update the global dashboard. Measure those phases
in a real project with the opt-in trace rather than extrapolating from this fixture.

The report records Node/platform, sample sizes, state modes, and host load. Small
samples on a loaded host are descriptive, not proof of a universal speed increase.

## Scoped optimization

The CLI runtime now loads coverage-candidate analysis only for that action, support
package resolution only during support export, and dashboard snapshot aggregation
only when a refresh is due. This avoids importing unrelated aggregation and command
classification modules on ordinary read commands. Event recording and snapshot
freshness policies remain intact; no metric is dropped to manufacture a speedup.

## Repeated Workspace Registration

Ordinary CLI calls now reuse a valid workspace registration heartbeat for up to
15 seconds without taking the global writer lock. `start`, `verify`, `diagnose`,
`fix`, and `run` still force registration. Each event and operation remains
persisted individually, and dashboard refresh timing is unchanged. This only
bounds the freshness of the registry's `lastSeenAt`, not the savings ledger.
Missing, malformed, duplicate, future-dated, stale or incorrectly permissioned
registry data takes the normal locked repair/write path. Direct API callers keep
the prior always-refresh behavior unless `refreshIntervalMs` is explicitly set.

The benchmark API accepts `fixtureParent` to measure registration and dashboard
costs outside the OS temporary directory, with an isolated HOME. It also accepts
`beforeExecutable`/`afterExecutable` absolute paths for standalone binaries.
Omitting them measures Node source. Compare equal runtimes for an optimization
claim; source-versus-native is a separate deployment comparison. ESM module counts
are not meaningful for bundled native executables. Samples still alternate order
and capture complete subprocess lifetime; use identical fixtures and binaries
built from the corresponding source roots.
