# Product core iteration

## Delivery

The native CLI was rebuilt and installed through the existing transactional
`setup codex update` flow. Plugin version:
`1.0.0+codex.20261219194258` for the initial four-batch checkpoint. Runtime source
and binary provenance matched at that checkpoint. The source commit in the build record is the base
commit; the source fingerprint identifies the uncommitted changes as well.

## Runtime

Shell and argv foreground execution share `process-supervisor.js`. Shell
composition is not enabled for argv execution. Stdin EOF, bounded capture,
timeout, cancellation, escalation and pipe-drain behavior share one implementation.
Related/full verification and Go quality batches consume remaining task budgets.
Focused Go verification forwards progress/cancellation and rejects incomplete
output. Background jobs retain their separate managed-worker lifecycle.

## Output cost

Opt-in compact batch reads omit successful target echoes while preserving
content, errors, hash scope and read bounds. A fixed two-file fixture measured
2322 to 2138 UTF-8 bytes (7.9% reduction), not an end-to-end agent speed claim.
The CLI avoids applying the general destructive summary budget to bounded file
content. Small exec output accounting now measures UTF-8 bytes consistently.
Short raw-command routing remains an agent policy, not host interception.
Compact repair verification also omits empty optional fields. The existing
280-token repair benchmark ceiling is retained rather than raised.

## Measurement integrity

Cache, savings collection and ledger independently reject interrupted or
incomplete lifecycle evidence. Complete test failures retain their existing
semantics. Diagnostic output deltas may be negative. Unsupported operation
baseline types are explicit; search/read/exec do not receive invented verified
savings. Output estimates, cache baselines and provider usage remain distinct.

The compact metrics budget preserves current run/task state under metadata
pressure, with regression coverage.

## Real-agent evaluation

The live runner accepts an external frozen tool bundle, verifies its fingerprint,
runs synthetic fixtures serially and independently checks the result. It bounds
process time/output and retains summarized counters rather than raw transcripts.

The initial probe was blocked by timeout and missing model metadata. The final
app-server path completed two paired synthetic tasks, with provider counters,
matched resolved settings, successful test invocations and immutable verification.
The pilot's token/time results and substantial limitations are in
[Live Agent Pilot](fifth-batch-live-evaluation.md). This completes the fifth batch's
token/time evidence path, not external-user validation or a universal speed claim.

Local coverage candidates reported zero observations. No new command priority
list was inferred from that empty dataset.

## Evidence

Local reports are in `.agentshell/product-five-batches-*`. Intermediate failed
test logs are retained alongside final runs; do not treat an intermediate failure
as a passing result. The following counts describe the earlier four-batch run;
the final five-batch regression is recorded separately in the final release report.

Final verification: fast tier 670 passed; integration tier 283 passed; release
tier 200 passed with one skip. The initial benchmark tier passed 37/39; two
token-budget failures were fixed by reducing empty output fields. All five tests
in the affected benchmark-suite file passed on rerun. The installed CLI's actual
project verification completed successfully in 49609 ms with progress output and
no timeout, truncation or incomplete cleanup. Installed plugin status is ready.
