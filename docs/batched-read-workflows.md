# Batched reads at known locations

Use the existing batch command when file locations are already known. Each
target keeps its own result or error, in request order; no shell batching is
needed. For example, from the checkout:

```sh
node src/cli.js read batch --target 'src/commands/read.js:30:75' --target 'src/commands/read-batch.js:1:25' --target 'tests/read-batch.test.js@around=partial failures'
```

Selectors remain `file:A:B`, `file@around=query`, `file@head=N`, and
`file@tail=N`. Search commands discover unknown locations; batch reads inspect
known locations without another search or a separate tool call for each file.

## Large files

Batch line-range targets can now succeed even when the file exceeds their
allocated byte budget, provided every requested line fits completely in the
bounded prefix. A newline must terminate the last requested line inside a
partial prefix. An incomplete line, including a split UTF-8 character or CRLF,
is never returned as a complete requested line. At actual EOF, existing range
clamping and unterminated-final-line behavior remain unchanged.

These results use `bounded: true`, `hashScope: "window"`, an explicit
`hashWindow`, `totalLines: null`, and truncation metadata. Absolute line numbers
are preserved. Only `hashScope: "full"` hashes are suitable for whole-file
`expectedHash` edits. A window hash does not establish the identity of the
unread suffix.

If the requested range extends beyond the prefix, that target reports
`FILE_TOO_LARGE`; other targets still run. This is not random access to arbitrary
late lines: locating them would require scanning bytes outside the budget.
Single-file reads and `around` scans retain their previous size policies.

## Bounds and security

- At most 20 targets, each returning at most 200 source lines: at most 4,000
  source lines per batch, before character clipping.
- At most 512 KiB read work per target and 4 MiB allocated across the batch.
  Remaining work is shared fairly across remaining valid targets. Failed reads
  still consume their allocation; `workBytes` summarizes successful reads while
  `workBudgetBytes` bounds all allocations, including failures.
- At most 12 Ki characters per result and 48 Ki characters across results;
  existing CLI content-limit flags can lower these limits.
- Existing workspace traversal, symlink containment, open-descriptor identity,
  and post-read mutation checks apply without bypasses.

No new command, flags, response fields, or schema version are required. CLI
routing and compact-output integration need no changes.
