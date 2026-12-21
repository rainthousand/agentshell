# Native build provenance

After freezing runtime changes, build and record the native payload:

```sh
node scripts/build-standalone.js
```

Default builds automatically write `.codex-plugin/build.json`, which travels
with the plugin but is ignored by Git. Custom `--out` builds do not replace the
active receipt. Builds reject source or HEAD changes during compilation.
It identifies the base source commit, actual runtime source fingerprint, build
time and binary hash. Source archives without Git retain a null commit rather
than inventing a revision. The source fingerprint includes uncommitted runtime edits;
the base commit alone is not a claim that a build came from a clean checkout.
Deferred MCP directories are excluded consistently with the local plugin payload.

`plugin status` checks both runtime source and native binary against the record.
Changed source or binary blocks readiness. Older packages without a record
report `build.status: unavailable`; a matching package-content hash alone does
not establish that its native executable was built from that source.

Rebuild and record after runtime source changes, then install the completed
payload. Never regenerate the record for an old executable merely to clear a
stale-build warning. This is local provenance and integrity checking, not a
signed external build attestation.
