# Session-driven coverage and runtime review

## Scope

Two rounds of local Codex session inspection informed this change. Session content
was treated as data and never executed. Stored reports contain only public command
families and aggregate counts, not original arguments, business code or credentials.
No repository commit, push or release is part of this iteration.

The review covers the CLI import graph and dispatch, command classification and
safe defaults, bounded execution, background jobs and daemon lifetime, caches,
verification state, savings ledger locks, log access, Skill routing, and test tiers.
This is a system-level review with targeted deep inspection and regression tests;
it is not a proof that every existing command is defect-free.

## Coverage evidence

The final comparison uses one scanner and the same cutoff, 2026-09-07T02:00:00Z,
comparing the classifiers at a54ef06 with the working tree. Shared Go classifier
implementations were unchanged. The sample excludes this project.

| Measure | Before | After |
| --- | ---: | ---: |
| Observed tool records | 1,101 | 1,101 |
| Recognized supported invocations | 209 | 225 |
| Unparseable records | 702 | 702 |
| Static shell segments | 1,459 | 1,459 |
| Recognized supported segments | 960 | 1,027 |

The 67 additional segments are potential coverage, not actual historical adoption
or verified savings. Static segments are not runtime executions: conditions,
branches and pipelines may change what executes. Unknown and custom commands
remain visible in the denominator. Existing `sed`, `cat`, `rg`, head/tail workflows
dominate the recognized sample; better routing matters as much as new commands.

Added through the existing exec protocol:

- jq JSON structure, record counts and bounded shape samples; raw/scalar outputs
  remain distinguishable, and jq -e exit 1 is preserved.
- wc counts without integer precision loss.
- Git show, ls-files, rev-parse and ls-tree read-oriented summaries.
- Conservative curl GET/HEAD response metadata, without changing HTTP failure or
  native exit-code behavior. Unknown syntax and writing requests are not classified.

Small outputs and data-producing intermediate pipeline stages should remain native.
Custom scripts, sort pipelines and write operations are not counted as newly solved
just because generic exec can launch them.

## Review fixes

- A noisy stdout could consume the entire capture limit and hide the final stderr
  failure. Fixed-size head/tail buffers now reserve space for both streams.
- Redaction appended regex match offsets as text and missed quoted JSON credential
  values. Redaction now preserves suffixes correctly and handles those JSON strings.
- Coverage confused scoped Git options with verbs and proposed read-only substitutes
  for sed in-place edits, find actions and branch mutations. Classification is now
  conservative and scoped commands retain original arguments.
- Safe-default injection could put options after a child-command separator, affect
  unrelated ruff subcommands, or misidentify kubectl verbs. Explicit argument intent
  is preserved; build/provider risks are no longer labelled universally low.
- Verification state uses the latest result. Post-repair verification runs uncached.
  A cache result is not stored if inputs change during execution; linked inputs
  disable caching when a reliable fingerprint cannot be established.
- Daemon shutdown closes active sockets; superseded or invalidated inflight reads
  cannot repopulate the cache. Savings ledger locks respect live owners.
- Log identifiers and incremental-log file types are validated before reads.
- Child-process-heavy fast and benchmark tiers have bounded concurrency.

## Token and speed evidence

Synthetic jq benchmark, 10 alternating runs per arm after two warm-ups. Tokens are
estimated as full CLI stdout characters / 4, not model billing measurements. Raw
output contains full values; compact output contains structure and a bounded preview,
with the original bounded output retained in a local log.

| Fixture | Raw tokens | AgentShell tokens | Reduction | Raw / AgentShell median ms |
| --- | ---: | ---: | ---: | ---: |
| Boolean scalar | 2 | 571 | negative | 43.19 / 108.09 |
| Array of 500 objects | 8,349 | 1,284 | 84.62% | 9.55 / 78.75 |
| 1,000 JSON records | 6,723 | 1,043 | 84.49% | 9.41 / 92.17 |

These results justify compact large JSON, not wrapping tiny outputs. They do not
measure model prefill, agent decision time, or end-to-end task completion time.

A capture-only microbenchmark (2 MiB input in 128-byte chunks, 512 KiB budget,
20 measured runs after five warm-ups) decreased median processing from 188.83 ms
to 2.36 ms. The old implementation kept a prefix; the new one keeps head and tail.
This is not an end-to-end speedup claim.

CLI dispatch now loads the selected action instead of the entire command family;
support export imports are lazy. See cli-startup-performance.md for import counts
and timing limitations. Main Skill content remains 546 estimated tokens.

## Reproduction

```bash
node scripts/session-command-audit.js --sessions-dir <local-sessions-dir> --before 2026-09-07T02:00:00Z
node scripts/session-coverage-comparison.js <local-sessions-dir> 2026-09-07T02:00:00Z <new-output.json>
node scripts/everyday-benchmark.js
node scripts/command-contract-audit.js
node scripts/compact-contract-audit.js
node scripts/skill-performance.js --gate
npm run test:all
```

## Validation

Final tiers: fast 555/555, integration 264/264, release 126 passed and one opt-in
native-build test skipped, benchmark 22/22. Total: 967 passed, zero failed, one
skipped. The native darwin-arm64 build and native jq smoke were separately executed
and passed. Security scan, Skill budget and compact/command contract audits passed.
Final AgentShell no-cache verification also passed in 18,417 ms with zero failed
tests. This run records current success in AgentShell's own operation state.

The first heavily concurrent runs had background-job timeouts; isolated repeated
job checks and the final bounded-concurrency fast tier passed. High-load timing
sensitivity remains a documented limit, rather than a claim of universal immunity.
