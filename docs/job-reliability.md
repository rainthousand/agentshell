# Background Job Reliability

This change addresses observed lifecycle hazards and adds phase evidence. It does
not establish the root cause of the previous integrated-suite load timeouts, nor
prove those timeouts eliminated. The modest scenario below is not a throughput
benchmark or a substitute for the main task's integrated suite.

## Lifecycle Changes

- Worker launch waits for Node's `spawn` or `error` event. Asynchronous launch
  failures become `JOB_START_FAILED`, persist failure, and remove the private
  one-time command payload.
- State read/modify/rename operations use a per-job `.state.lock`, reusing the
  existing bounded admission-lock mechanism. Terminal records are immutable.
  Cancellation accepted before terminal persistence cannot restore stale
  `running` state or lose the persisted cancellation flag.
- Worker signal handlers are installed before advertising `running` and remain
  installed through escalation. The first termination reason wins; a timeout
  also honors an already-persisted cancellation request. A later cancel does
  not change an already-started timeout into cancellation.
- Cancellation reports actual `signalSent` and `instanceVerified` results after
  the final ownership check. Failed verification or ESRCH reports no signal and
  enters grace-based reconciliation; injected tests never signal real processes.
- Child error/close handlers are attached before awaiting PID persistence, so a
  short child cannot close unnoticed while another process holds the state lock.
- Log-writer initialization errors are caught. Cleanup escalation is awaited
  before final persistence; it is not cleared merely because the leader closed.
- The existing September 7 stdin fix remains: commands receive EOF through
  `stdio: ["ignore", "pipe", "pipe"]`.
- Status/admission recovery checks the existing two-second settle grace before
  spawning `ps`. Polling newly updated jobs therefore avoids redundant process
  inspection without changing the grace duration.

## Phase Diagnostics

The existing statuses and protocol version are unchanged. `job.diagnostics` is
additive; old records return `null` until updated.
The strict public job schema declares these fields. Contract assertions check
real start/status/delta/late-cancel job properties and diagnostics types/enums.

| Evidence | Meaning |
| --- | --- |
| `queuedAt`, `admittedAt` | Request arrival and admission-lock completion; rejected admission reports `phase: queued` |
| `phase: start`, `workerStartedAt` | Worker launch/bootstrap; missing worker timestamp localizes pre-worker delay |
| `phase: spawn`, `spawnRequestedAt`, `spawnedAt` | Command launch requested and PID obtained; `spawnedAt: null` indicates no successful spawn |
| `phase: execution` | Command PID recorded and output being captured |
| `phase: persistence`, `executionCompletedAt` | Command close observed; cleanup or terminal write remains; null completion time for spawn failure |
| `phase: terminal`, `persistedAt`, `terminalFromPhase` | Terminal record written atomically; not an fsync/durability guarantee |
| `failurePhase` | Command spawn or output-write failure location, when applicable |
| `JOB_PERSISTENCE_BUSY` | Bounded state-lock acquisition failed; distinct from admission contention |

Timestamps use wall-clock ISO strings, not CPU measurements. Persistence-phase
elapsed time can include the existing 750ms cancellation escalation grace.

## Process Ownership

Cancellation verifies worker PID plus job/instance arguments before signalling
the worker. Command-group signalling additionally checks the persisted instance
and worker, positive PID greater than one, group leadership, and parent PID.
Only a worker with the actual spawned child may allow an as-yet-unpersisted child
PID during failure cleanup; another recorded PID fails closed.

Before TERM, the worker captures bounded `ps` evidence for its owned group. After
the leader exits, KILL requires an observed member with the same PID, group and
process birth string to still exist. This preserves escalation for descendants
that ignore TERM without signalling a bare stale negative PID. An unchanged live
leader must still be a direct child of this worker.

Limitations: POSIX process inspection and signalling are separate operations,
not atomic pidfd/job-object primitives. Birth strings have platform precision;
this is defensive ownership checking, not a proof against every possible
PID-reuse interleaving. A worker already dead, a leader gone before membership
capture, descendants that leave the group, or failed/oversized process inspection
cannot justify a group kill. Recovery remains fail-closed and may leave `lost`
work for investigation. Windows does not gain POSIX descendant guarantees.

## Focused Verification

Run current source, never the stale installed native plugin:

```sh
node --test --test-concurrency=1 tests/job-manager.test.js tests/job-command.test.js tests/job-reliability.test.js
node scripts/job-load-stress.js --jobs 6 --concurrency 2
```

Tests use temporary workspaces. Regression coverage includes async launch error,
stdin EOF, ordered phase timestamps, missing executable, log initialization
failure, late/duplicate worker entry, concurrent cancel/exit, repeated termination
before timeout, leader-exit descendant cleanup, and unrelated-process survival.
The timeout-order test drives signals from observed child output rather than
assuming an external CLI can cancel within a subsecond scheduling window.
Fixture teardown cancels registered jobs before removing their state, and retains
evidence when completion cannot be established. Existing test deadlines were not
increased. Only job-specific tests are run in this batch.

The stress tool runs six deterministic cases initially: EOF, bounded output,
cancel, timeout, nonzero exit, and short success. All CLI invocations use
`node src/cli.js` from a private temporary workspace. Inputs are bounded to 1-24
jobs, 1-2 lanes, and a 5-120 second work budget. Each CLI call has a ten-second
maximum and 512KiB stdout cap; fixture commands also have finite lifetimes.
The work budget is cooperative; ownership-checked cleanup has its own bounded
polling window and underlying operation limits.

Cleanup enumerates only this invocation's fixture. It uses the job cancellation
API and owned CLI child handles, never process-name searches or raw stored-PID
kills. Recorded PIDs are probed only for liveness. Ambiguous/live/lost state
retains the fixture, reports evidence, and fails the run instead of deleting it.

Observed modest run on September 12, 2026:

```json
{"ok":true,"count":6,"concurrency":2,"elapsedMs":2281,"cleanup":{"complete":true,"retainedFixture":null,"retained":[]}}
```

All six expected terminal outcomes matched. EOF returned exactly 4 bytes;
rotating stdout/stderr retained 4096 bytes with `truncated: true`. No full suite,
CPU benchmark, install, repair command, commit, push, or remote change was run by
this batch. The main task owns integrated-load validation.

After the cancellation-reporting and schema corrections, the combined focused
command passed 29/29 tests at concurrency 1 (40.707 seconds). The six-job stress
sample above preceded those reporting/schema corrections and was not repeated;
the final tests cover the corrected public responses.
