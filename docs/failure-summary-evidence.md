# Failure Summary Evidence

## Scope

The generic verification parser now lives in `src/core/test-output.js`.
`src/commands/verify.js` uses it only when a specialized result or Go parser has
not supplied a main error. No protocol fields were added or removed. Success is
still determined by the process exit code, never by text that says "passed".

## Observed Failure

The `failure-log-followup` fixture writes a failure total to stdout and a concrete
error plus policy context to stderr. Verification concatenates stdout before
stderr. Previously the first matching line was `verification complete: 1 failures`,
which hid both the source location and the required policy value.

The dedicated regression asserts this complete summary, not merely its prefix:

```text
Error: refund eligibility mismatch at src/checkout.js:59:1
REPAIR_CONTEXT refundWindowDays=30 policy=standard-returns example=day-30
```

There is no special handling of the fixture name, policy key, numeric value, or
`REPAIR_CONTEXT` label. A separate case uses `Detail: limit=42`, and a source CLI
integration uses an unrelated limit mismatch and `Reason:` line.

## Selection Rules

- Rank explicit exceptions above source diagnostics, reasons, and generic failures.
- Ignore passing/test-count headers when selecting an error.
- Inspect at most 12 following lines and 6 preceding lines for local evidence.
- Keep at most 6 evidence lines and 1600 characters, with `[truncated]` when the
  selected evidence exceeds those limits. Prefer a nearby source location over
  a final detail line when the line budget is exhausted.
- Stop at a new test result, another explicit exception, or a diagnostic boundary.
- Reuse existing secret redaction before shortening; remove terminal and bidi
  formatting controls. No shared security or storage module was edited.
- Prioritize files from the chosen error before noise-file references.
- Retain the full log reference and log follow-up action.

## Focused Validation

```sh
node --test --test-concurrency=1 tests/failure-summary.test.js tests/verify-log.test.js tests/verify-cache-controls.test.js tests/go-verify.test.js
```

All 16 tests passed. Coverage includes noisy output, exact fixture evidence,
compiler diagnostics, TAP locations, assertion values separated by blank lines,
Chinese messages, ANSI/OSC/bidi/control inputs, secret redaction, bounded output,
unrelated failure boundaries, source CLI failures, cache reuse, log retrieval,
successful exit with historical error text, and existing Go/cache behavior.

The integration invokes `node src/cli.js verify test --compact` in an isolated
temporary fixture. It does not run the repository's full test script. No full
suite, task-benefit benchmark, performance benchmark, install, commit, or push was
performed.

## Limitations

This is a bounded excerpt, not a complete exception tree or a repair instruction.
Evidence beyond the local window requires the retained log. Unknown diagnostic
formats get a neutral failure message rather than a potentially misleading
passing footer. Specialized Go/quality summaries remain unchanged. Existing
cached failures retain their saved summaries; `--no-cache` gets fresh extraction.
The existing process-output capture and failed-test counting rules are unchanged.
No benefit/speedup claim is inferred from the focused tests.

## Java And Python Follow-Up

The same bounded extractor now recognizes Java `Exception` diagnostics and
`.java` locations, retains explicit `Caused by:` evidence, and keeps the nearest
Python traceback frame preceding the selected exception. Pytest `E`-prefixed
exceptions and assertions are recognized without substituting a test footer for
the actual failure. Pytest section headers and new traceback headers stop local
context collection. Existing redaction runs before all selection rules.

Follow-up validation: `node --test --test-concurrency=1 tests/failure-summary.test.js tests/verify-log.test.js`
passed all 11 tests, including exact workflow-fixture evidence, Java compiler and
exception diagnostics, bounded cause retention, Python frames, pytest assertion
values, separate-test boundaries, and secret redaction in all three new formats.
No CLI runtime changes, full suite, or performance benchmarks were needed.
