# Everyday Command Profiles

Profiles for the everyday-command gap found in real sessions
(first sample jq: 16; second compound-segment sample jq: 60, wc: 7, sort: 11,
curl: 9). These profiles are integrated with `high-noise-profiles.js` and
`exec.js`. These historical samples are not a current global coverage claim.

## API

`classifyEverydayCommand(argv)` accepts an argument array and returns null for
unsupported syntax, or the existing public profile shape:

```js
{ id, category, safeDefaults: [], successExitCodes: [0],
  nativeNextAction, risk, family: "everyday" }
```

Supported IDs: `jq`, `wc`, `curl`, `git-show`, `git-ls-files`, `git-rev-parse`,
`git-ls-tree`. No argv mutation, shell evaluation, subprocess, file access, or
remote operation occurs in either API. Suggestions are inert templates.

`summarizeEverydayOutput(profile, output, options)` accepts a public profile,
profile ID, or `{profileId}`. Output may be a string, Buffer, or
`{stdout, stderr, truncated}`. Options are `{exitCode, argv, truncated}`.
Unknown profiles return null. Pass the original argv to identify jq raw modes.

The summary retains the high-noise schema: `profileId`, `category`, `status`,
`exitCode`, `mainError`, `failures`, `locations`, `counts`, `truncated`,
`summaryKind`, `details`, `suggestedNextActions`. Missing exit code means
`unknown`; only exit 0 passes. In particular, jq `-e` producing false or null
with exit 1 remains failed, regardless of JSON validity.

## Structure And Bounds

- At most 64 KiB of stdout is analyzed. Input capture truncation always prevents
  claiming a complete JSON result, even when the captured prefix parses.
- jq validates JSON values with JSON.parse, supporting pretty JSON and streams.
  It returns value counts, type frequencies, and four structural samples.
  Each shape has depth at most two, eight object fields or four array items,
  and keys limited to 80 characters. Scalar values are never returned, including
  password/token values, numbers, and booleans. String lengths are metadata.
- Keys can themselves contain sensitive information. All output must still pass
  through the common redactor; this module is not a replacement for redaction.
  jq failure diagnostics expose only the exit code, never JSON or stderr values.
  Other failure diagnostics are limited to 240 characters and require redaction.
- Raw jq output, invalid JSON, or mixed diagnostic text falls back conservatively
  without inferred JSON completeness. Empty output has zero JSON records.
- wc returns up to eight count rows; counts stay decimal strings to avoid integer
  precision loss. Names are limited to 120 characters. Without recognized short
  flags, column labels are unknown. Exotic/localized formats can be unparsed.
- Git returns at most eight 160-character records, including NUL-delimited
  records. `git show` reports text-line counts, not inferred commit/file counts.
- `details.complete` describes source parsing/capture, not lossless reproduction.
  `details.omitted` describes structural/sample omissions. Top-level `truncated`
  is true for either capture truncation or omitted samples.
- Outputs up to 512 bytes explicitly report `none-small-output`. Larger outputs
  compare serialized summary bytes to captured stdout bytes, returning
  `smaller-summary` or `none-summary-overhead`. This is not a token, latency,
  runtime-speed, or end-to-end savings claim.

## Git Safety Boundary

Only the four explicit Git verbs and their small option allowlists match.
Known `-C`, `--git-dir`, `--work-tree`, `--no-pager`, and
`--no-optional-locks` globals are accepted. Unknown globals, config overrides,
aliases, modifying verbs, `--output`, `--ext-diff`, and `--textconv` are rejected.
Arguments after `--` are paths, not options. No arbitrary Git command is labeled
read-only merely because a later argument contains `show` or `ls-files`.

This is output classification, not execution authorization. Git config, pagers,
external tools enabled by local configuration, and partial-clone lazy fetches
are not sandboxed. Git risk therefore conservatively permits network and
interactive behavior and reports `mutatesWorkspace: true`, including possible
writes to internal caches or object databases.

## Second-Round Curl And Sort

curl matches one explicit HTTP(S) URL with default GET or explicit GET/HEAD,
and a conservative option allowlist. Data/upload, other methods, config files,
output files, method-override headers, multiple transfers, and unknown options
return null; generic exec remains available manually. Network risk is true.
Neither API performs requests, changes argv, nor adds `-f`. HTTP 404 with exit 0
stays passed; exit 22 remains failed. This classification is not a guarantee
that a server implements GET without side effects.

The curl summary exposes leading HTTP header-block status codes (up to eight)
and JSON body structure, never response header values or scalar body samples.
Without captured headers, status is unknown unless argv specifies a supported
standalone `%{http_code}` write-out suffix (optional newlines). Capture truncation
makes final HTTP status unknown. Use separate stdout/stderr; verbose stderr is
not parsed as a response. HTTP/JSON completeness is distinct from process status.

sort is intentionally not classified: short pipeline intermediates have no
demonstrated compression benefit and must retain their exact data for consumers.
These summary APIs describe final output only; they do not replace pipeline data.

## Adaptive Exec And Compatibility

`agentshell exec --compact -- <command...>` may return the additive
`agentshell.exec.v1` schema variant tagged `mode: "tiny"`. Its fields are
`ok`, `protocolVersion`, `compact`, `mode`, `exitCode`, `truncated: false`,
`logRef`, and `summary: {status, stdout, stderr?}`. Nonempty diagnostic evidence
retains the existing `evidence` array shape. Empty evidence and stderr are omitted;
empty stdout is the empty string. Streams retain whitespace after common-secret
redaction and control-character filtering. This is not a raw pipeline transport.

Tiny mode requires complete capture and redacted streams totaling at most 512
UTF-8 bytes, no timeout/signal/spawn error, and a smaller serialized response than
the structured variant. It supports generic execution such as
`node -e 'console.log(true)'` and low-risk everyday profiles such as jq and wc.
Explicit shell executables, Go/high-noise profiles, and profiles with non-low risk,
network, interaction, or workspace mutation remain structured. In particular,
curl and Git retain their profile risk metadata even for one-line output.

`agentshell exec --compact --full -- <command...>` explicitly retains the existing
structured fields, including `highNoiseSummary`, `profile.risk`, and `privacy`.
Unflagged exec also retains that contract. `--full` does not disable capture limits,
redaction, or the existing final compact budget. Programmatic callers can pass
`{full: true}` to `execCommand`.

Consumers must branch on `mode === "tiny"`; absence of mode means the existing
structured contract. For JSON benchmarks, parse `summary.stdout` in tiny mode;
otherwise use `highNoiseSummary.details.complete`. Complete capture does not
assert JSON validity, successful jq `-e` evaluation, or HTTP success. `ok` and
`exitCode` retain native exit semantics, including jq false/null exiting 1.
No retry, subprocess, or argv rewrite is introduced by adaptive selection.

Exec passes separate redacted stdout/stderr and truncation state to profile
summaries. Large jq/curl stdout is represented structurally without a duplicate
stdout preview; stderr diagnostics and local logs remain available. Retrieve
logs with `agentshell log get <logRef> --tail 120`.

Redaction may expand into unused capture capacity. If redacted streams cannot
fit the total byte budget, `redactionTruncated: true` and `truncated: true` are
returned in the structured variant, and profile parsing cannot claim completeness.
Capture byte counters describe the process capture before redaction. Common-secret
redaction is not a guarantee that arbitrary unnamed sensitive values are detected.

Only `--compact`, `--full`, `--timeout-ms N`, and `--max-output-bytes N` are accepted
before `--`. Valued options require positive safe integers. Unknown or incomplete
options fail before launching a child; arguments after `--` stay literal.

## Output Accounting

Exec records counts in local operation telemetry, not in the response envelope.
`outputChars` includes the final two-space JSON serialization, compact-budget
metadata when present, and trailing newline. The non-enumerable operation ID
lets the CLI attribute its emitted event without adding wire fields. Both paths
use the same final compact-budget rules.

The baseline is captured, unredacted stdout plus stderr, with no synthetic join
separator. `rawEstimatedTokens` and `estimatedTokens` use `ceil(chars / 4)`;
these are estimates, not tokenizer measurements. `savedChars` and
`savedEstimatedTokens` are signed baseline-minus-full-response differences.
Empty/scalar results therefore report negative savings, not a compression win.
Capture truncation, spawn errors, timeouts, or signals make `baselineComplete` false and baseline
savings null; observed bytes are not substituted for unavailable character counts.
Standalone `details.compressionBenefit` remains a summary-only byte comparison,
not full-response savings. No latency or global coverage claim follows from it.

## Verification

```sh
node --test --test-concurrency=2 tests/everyday-command-profiles.test.js tests/exec.test.js
```

Tests use isolated local fixtures: no jq installation, remote access, or real Git
command execution is needed. They exercise profiles, unsafe Git rejection, schema,
JSON streams, secrets, raw output, missing/failing exits, capture truncation,
metadata limits, exact large counts, small-output overhead and NUL records.
Exec regressions cover empty/scalar output, native failures and evidence, exactly
one execution, literal argv, full-mode compatibility, risk retention, short-secret
expansion, redaction/capture truncation, and current-source CLI envelope accounting.
