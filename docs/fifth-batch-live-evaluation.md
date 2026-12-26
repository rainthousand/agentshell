# Live agent pilot

The fifth-batch evaluation path now completes real model-driven tasks and records
provider usage, elapsed time, server-resolved model configuration, command
adherence and independent correctness checks. This is a synthetic pilot, not an
external-user study or a general product performance guarantee.

## Final Pilot

Two paired trials used fresh threads and fixtures, with order raw/AgentShell then
AgentShell/raw. All four attempts completed, passed the frozen verifier and
performed a successful observed test invocation. Treatment attempts used
AgentShell verification. No reroutes were observed. The serving provider's
physical model identity is not independently attested.

| Metric | Ordinary CLI | AgentShell | Difference |
| --- | ---: | ---: | ---: |
| Provider input plus output tokens, including cached input | 381651 | 207801 | 45.55% lower |
| Uncached input plus output tokens | 21863 | 20299 | 7.15% lower |
| Process wall time, milliseconds | 68269 | 38435 | 43.70% lower |
| Correct completed attempts | 2/2 | 2/2 | Both passed |

The machine-readable, sanitized evidence is
[live-agent-pilot.json](evaluations/live-agent-pilot.json). Cached-input and
reasoning counters remain subsets, not additions to token totals. Neither token
metric is a currency estimate. Tool rounds are unknown; command items are not
substituted for rounds. The study explicitly requires tokens and elapsed time;
the general importer still requires all metrics by default.

## What Was Fixed

- Removing normal runtime configuration reproduced stalled turns without usage.
  A normal configured runtime completed and returned usage. An isolated Codex home
  remains unsupported by the tested account/runtime combination; no universal
  bootstrap fix is claimed. The accepted mode explicitly retains shared ambient
  context and reports that it is not excluded.
- App-server thread-start responses expose resolved configuration. Matched usage
  snapshots are replaced rather than summed; reroutes and settings mismatches
  reject a pair. Requested/resolved/provider-actual identity stay separate.
- Process shutdown has finite escalation, lifecycle state checks and filtered
  thread/turn events. Premature EOF cannot become a successful run.
- A structured shell parser recognizes shell wrappers and environment prefixes,
  while tool-name mentions and dynamic substitutions do not become invocation
  evidence. Only successful observed verification commands satisfy acceptance.
- Codex's sandbox denies process inspection on this device. The previous runner
  misreported successful tests as cleanup failures and induced repeated agent
  verification. Normal completed tests now report inspection unavailability
  without failing; interrupted cleanup still fails closed.
- Post-pilot CI follow-up reproduced a separate false-drain race: an event-loop
  stall after child exit could expire the drain deadline before close processing.
  Drain timing now starts after a pending I/O opportunity. A deterministic
  regression fails on the previous runner and passes on the corrected runner;
  inherited-pipe and descendant-leak checks remain fail-closed. This was not
  established as the cause of the original intermittent CI audit failure.
  Further CI diagnostics identified the same drain-deadline class for successful
  Git branch reads. Process inspection now uses bounded asynchronous subprocesses
  so parallel inspections do not block stream and close-event processing.

## Limits

This repeats one small workload: change a status file and execute a deterministic
1024-record noisy test. N=2 does not establish statistical significance. The raw
baseline used standalone, unfiltered `npm test`; optimized filtering was not
evaluated. Agents chose different inspection and environment-cleanup steps, so
the outcome includes workflow behavior, not only log compression. Shared device
load, cache state and hidden ambient context were not fully controlled. Wall time
excludes fixture construction and the independent final verifier.
The treatment used an approved frozen Node source bundle, not the installed
standalone executable. Native delivery is separately built and smoke-verified;
this pilot does not isolate native-launcher performance.

Earlier probes and admission failures were moved to a recoverable local
development-artifact archive during data cleanup. The final raw pilot remains
in `.agentshell/fifth-batch-live-sandbox-fixed.json`.
They are not pooled across changing instrumentation or the sandbox fix. One
earlier admitted-looking pilot lacked successful verification evidence and is
superseded by the final stricter protocol. Negative and failed attempts were not
converted into savings.

## Reproduction

Freeze an approved external source bundle and inspect its hash, then use the
evaluation-only app-server transport with an explicitly reviewed runtime record:

```sh
node scripts/agent-task-paired-live.js --inspect-source --source /path/to/frozen-tool
node scripts/agent-task-paired-live.js --source /path/to/frozen-tool --sha256 HASH --main-approved-frozen-source --transport app-server --runtime runtime.json --pairs 2 --report new-report.json
```

An ambient record explicitly sets `mode: "approved-ambient-shared"` and
`contextExcluded: false`; it must never be described as an isolated environment.
Runtime values and credentials must not be included in published evidence.
The app-server transport is a test harness, not an AgentShell MCP server.
