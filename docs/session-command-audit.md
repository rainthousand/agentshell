# Local Session Command Audit

Run from the repository root with Node.js 20 or newer:

```sh
node scripts/session-command-audit.js --sessions-dir ~/.codex/sessions/2026/09 --exclude-cwd "$PWD" --before 2026-09-07T00:00:00Z --output /tmp/session-command-audit-before.json
node --test tests/session-command-audit.test.js
```

The default input is `~/.codex/sessions/2026/09`. The default exclusion is this
repository and its descendants. Omit `--output` for aggregate JSON on stdout.
An output file must be new and outside the input directory; it is created with
mode 0400 (owner read-only). Existing files are never overwritten. Failures emit a fixed error,
without input data or filesystem paths.

## Input and Safety

Reads JSONL incrementally, using only `session_meta` / `turn_context` cwd metadata
and `response_item` tool calls. It never consumes tool results as commands.
Supported call shapes:

- `custom_tool_call`, name `exec` or `functions.exec`, JavaScript in `input`.
- `function_call`, name `exec` or `functions.exec`, JavaScript in `arguments`.
- Direct `function_call` named `exec_command` or `functions.exec_command`, with
  JSON arguments containing a string `cmd`.

The JavaScript lexer supports literal single/double-quoted strings and template
literals without interpolation in `tools.exec_command({cmd: ...})`. No eval,
Function constructor, subprocess, imports from session text, or execution of
session content occurs. Comments and strings containing fake calls are ignored.
Dynamic cmd values, spreads, duplicate properties and unsupported JavaScript
are explicitly unparseable. Unsupported lexical syntax makes the whole exec
envelope one unparseable observation; it is not an estimate of runtime calls.
The audit measures syntactic call sites, not loop iterations or branch execution.
Aliases and indirect calls are outside the supported call shape.

Shell parsing intentionally accepts only simple literal argv. Pipelines,
redirection, substitutions, compound statements, globs, heredocs and assignment
prefixes are unparseable, not silently counted as covered. This conservative
boundary avoids interpreting embedded source as shell commands. Wrappers and
git flags in accepted argv are passed unchanged to the existing classifiers.

## Aggregates

`total = covered + uncovered + unparseable`; `rates` are percentages of this
denominator, rounded to two decimals (zero for an empty input). Covered means
AgentShell itself, a `command-coverage` supported replacement, or a recognized
`high-noise` profile. It does not assert semantic equivalence or actual adoption.
Neither classifier is modified and neither observation persistence API is used.

Family labels come from a fixed public executable/builtin allowlist; all custom names
collapse to `other`. Known AgentShell platform binaries and semantic-version
launcher basenames normalize to `agentshell`; this is lexical recognition, not
proof of the executable's identity. Cache directory names are not inspected or
reported. `recognition` counters independently report known platform/version
launchers, common builtins, and remaining `other`, at both tool and segment level.
No argv, cwd, raw executable names, session IDs, session-content hashes,
snippets, secret values, session timestamps or business code are emitted. Family counts
include only statically parsed simple commands, grouped by the outer executable.

An explicit workdir overrides session cwd; relative workdirs resolve against it.
Excluded invocations do not enter the denominator. Missing/dynamic cwd is counted
as unparseable and also reported in `unknownCwd`, never guessed to be another
project. Malformed JSON records and unreadable files have separate counters and
do not masquerade as known shell invocations. Directory traversal skips symlinks.
Comparisons are lexical, so alternate symlink spellings of cwd are not resolved.

The preliminary frequency sample reported during implementation used a broader
first-token approximation. Its counts are not comparable to this conservative
simple-command coverage denominator.

## Independent Segment Counts

Version 2 adds `segments` without splitting or increasing top-level `total`.
For each statically extracted, in-scope cmd, it conservatively recognizes
unquoted `;`, newline, `&&`, `||` and `|` separators. Quoted separators stay in
their argument. Simple commands contribute one segment. `eligible` means a
segment can be parsed to literal argv, not that AgentShell covers it.

- `segments.total = eligible + unparseable`.
- `eligible = covered + uncovered`.
- `rejectedTools` counts entire commands whose segmentation cannot be trusted.
  Their unknown number of segments is excluded from the segment denominator.
- `segments.rates` uses only known segments; always inspect `rejectedTools`
  alongside these percentages. Top-level tool coverage remains the broad measure.

Heredocs, substitutions, control-flow bodies, subshells, comments and background
operators reject the whole compound. Simple redirection or unsupported argv
syntax makes that segment unparseable. No shell bodies inside `bash -c`, Python,
Node or other interpreters are traversed. Segment counts are syntactic command
sites, not a claim that conditional/pipeline commands ran or that replacements
are interchangeable. Builtins remain uncovered unless a classifier supports them.
Cwd exclusion is still at the original tool workdir: `cd`, aliases, exports and
other shell state are not simulated for later segments.

## Frozen Comparisons

Use the same explicit `--before` ISO timestamp and `--exclude-cwd` in both runs:

```sh
node scripts/session-command-audit.js --before 2026-09-07T00:00:00Z --output /tmp/audit-before.json
# After classifier changes, use the exact same cutoff and a new output filename.
node scripts/session-command-audit.js --before 2026-09-07T00:00:00Z --output /tmp/audit-after.json
```

Only records timestamped at or before the cutoff are included, including cwd
metadata. `afterCutoff` and `missingTimestamp` explain skipped records. Without
`--before`, the scan captures its start time once and records it in
`snapshot.before`. Reuse that exact value for subsequent comparisons; do not
let the baseline and current runs choose separate start times. A null cutoff
is rejected. Use an explicit timezone (`Z` or an ISO numeric offset).
The script never changes input records, coverage observations, or classifier files.

Snapshots record the chosen cutoff and SHA-256 fingerprints of this audit script
and the two classifier source files, not session content or filesystem paths.
These fingerprints identify the direct implementations, not all their transitive
dependencies. Keep the audit fingerprint, cutoff, input directory and exclusion
policy unchanged when measuring classifier-only improvements. Compare `total`,
`unparseable`, segment totals and family counts first; then compare covered counts.
Newer records can increase `afterCutoff` or file counters without changing the
eligible cohort. Historical edits/deletions or backdated records are not prevented
by a cutoff; retain the original input corpus locally if exact replay is required.

## Injecting Classifiers

`auditSessions(options)` accepts optional synchronous functions under
`classifiers.coverage` and `classifiers.highNoise`. Each omitted function uses
the existing default. The interfaces match `classifyExternalCommand(argv)` and
`classifyHighNoiseCommand(argv)`. Each callback receives its own frozen argv copy;
coverage returns an object with `supportedReplacement`, highNoise returns a
profile object or `null`. Tool and segment classification use the same callbacks.

Example with caller-provided, already imported baseline modules:

```js
const options = {
  sessionsDir: frozenSessionsDirectory,
  excludeCwd: excludedProjectDirectory,
  before: '2026-09-07T00:00:00Z',
};
const head = await auditSessions({
  ...options,
  classifiers: {
    coverage: baselineCoverage.classifyExternalCommand,
    highNoise: baselineNoise.classifyHighNoiseCommand,
  },
});
const current = await auditSessions(options);
// Check head.total === current.total and segment totals before coverage deltas.
```

The caller owns baseline module preparation; this script does not invoke git or
load module paths from CLI/session content. Callbacks are trusted local code:
they receive original argv in memory and must not log, persist or execute it.
Classifier output fields are not serialized; only coverage booleans are consumed.
An injected classifier has mode `injected` and a null source fingerprint instead
of a misleading fingerprint of the current file. Exceptions and invalid/async
results fail with a fixed `classifier-failed` error, not an unreadable-file count.
No callback error message or stack is copied into CLI output.
