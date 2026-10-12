# Conservative Fix Transactions

`agentshell fix test` previews the existing suggestion strategy, applies only the
captured diagnosis target, and accepts the repair only after full, uncached test
verification. `--safe` and `--dry-run` remain previews; `--fast` does not broaden
suggestion confidence or file scope. Unsupported suggestions remain unsupported.

## Apply Scope

- The preview must match this diagnosis's run ID, template path, file and range.
- Only that target is materialized. Extra edits in a shared template are not
  applied, and a different active run cannot redirect the repair.
- The target's diagnosis hash must still match. The file must be valid UTF-8,
  regular, and have no symlink components or additional hard links.
- Bytes before and after the diagnosed range are preserved, including mixed
  newline endings and a missing final newline. New lines inside the replacement
  use the target line's newline style, falling back to the first existing style.
- Apply checks file identity, metadata, content and newly recorded operations
  before replacing the target. Uncommitted content is the rollback baseline;
  Git is not used to restore files.

## Existing History

The transaction uses `store.js` snapshot paths and the existing `change` and
`undo` history record shapes. There is no separate journal. The existing
unconditional change/undo command implementation is not used for automatic
restoration because it does not provide these content guards.

The operation and snapshot IDs belong to this repair. A `change` record describes
only the file actually installed, with `beforeHash` and `afterHash`. Failure
before installation records no changed files and never falls back to undoing
the latest operation. A prepared snapshot may remain for inspection. If history
recording fails after installation, rollback attempts to record that installed
change with `ok: false` before restoring it. Persistent journal failures are
reported, not treated as successful audit persistence.

## Verification And Rollback

Final verification still calls `verify(root, "test", { noCache: true })` without
related-file selection. Initial diagnosis may use its existing result cache;
final acceptance neither reads nor writes test results to that cache.

Failed verification or a caught apply/verification exception triggers rollback
of this transaction only. Restoration requires all of the following:

- The original snapshot still matches the captured bytes.
- The current target matches the expected post-apply bytes and file identity,
  size, timestamps and mode, with no newly introduced aliases.
- No other operation recorded since apply began lists this target in its
  changed or restored files, even when its content is identical.

A conflicting file is left untouched. Deletions, atomic saves, changed snapshots,
and unreadable history are conflicts rather than reasons to force restoration.
An operation on an unrelated file does not prevent restoration of this repair.

Automatic rollback appends an `undo` record with `revertedOperation` equal to
this repair's ID, `restoredFiles`, conflicts and `automatic: true`. History's
`ok` describes whether restoration succeeded. Repeated explicit undo of a
successfully undone change is a no-op; default undo skips already-undone
changes. Undo refuses a recorded automatic conflict rather than overwriting
the concurrent edits. The same store API appends an automatic undo node only to
this transaction's run, with the undo operation ID for attribution. If another
run becomes active, that run is left untouched.

`summarizeRun(run)` honors these undo nodes without reading full history, so
doctor, metrics, trial export and run status/next suppress stale rollback
commands and request a fresh diagnosis. Callers can also supply history as the
optional second argument. The run schema accepts additive undo-node fields.

## Compatible Output

The protocol remains `agentshell.fix.v1`; status values remain `passed`,
`previewed`, and `failing`. Optional additions to compact and full results are:

- `changeOperationId`: the installed repair, or null before installation.
- `rollback`: `ok`, `status` (`not-needed`, `restored`, `conflict`), operation
  IDs, restored files, conflict details, and optional `journalError`.
- `error`: `FIX_TRANSACTION_FAILED` with the caught cause code/message.
- `rollbackCommand`: null after failure or rollback; a successful fix references
  its own operation explicitly, never whichever operation happens to be latest.

`changedFiles` remains the applied-file list, even after restoration. Inspect
`rollback.restoredFiles` for the final rollback outcome. A thrown verification
has no final verification result. Full results retain the diagnosis and
suggestion for inspection.

## Boundaries

The pre-rename hash/inode/metadata guard is **not a kernel compare-and-swap**.
An arbitrary uncooperative external writer can still change a path between the
last check and `rename`. The checks protect detected intervening edits during
verification; they do not provide absolute concurrency immunity. Atomic rename
avoids partial target writes, but portable Node filesystem APIs do not provide
atomic conditional replacement or a lock respected by arbitrary editors.

This is an in-process transaction, not crash recovery: process termination,
machine failure, persistent I/O errors and the check/rename race can require
manual inspection. Ordinary file permissions are preserved; atomic replacement
does not promise to retain platform-specific extended metadata. Legacy manual
undo for changes without an automatic rollback remains unconditional.

## Focused Tests

Run from the checkout, with all repair fixtures isolated in temporary folders:

```sh
node --test --test-concurrency=2 tests/fix.test.js tests/fix-transaction.test.js tests/change-undo.test.js tests/run-status.test.js
```

Coverage includes full/no-cache acceptance, scope binding, CRLF and mixed-ending
byte preservation, failed apply, verification exceptions, concurrent edits,
unrelated and same-file operations, deleted/symlink targets, snapshot conflicts,
idempotent undo, and stale run-status rollback guidance. The complete repository
suite is intentionally left to the coordinating batch.
