# AgentShell 1.0.2 Local Candidate

Status: locally validated candidate. No version tag or GitHub Release has
been created.

## Scope

This candidate follows the 1.0.1 local export/storage acceptance checkpoint. It
does not add command families, MCP services or new runtime dependencies.

- Dashboard reuse, replacement and stop operations require consistent owner
  records, process identity and a matching local health response.
- Health requests must remain on loopback HTTP and must not follow redirects.
- Changed, malformed or unverified live ownership records are preserved rather
  than being treated as permission to terminate a process.
- Native applications are not terminated merely because their process name
  matches AgentShell's window name.
- Service removal requires a matching managed receipt and unchanged regular
  plist. Modified, symlinked and unrecorded service files are preserved.
- A fresh install does not stop an existing same-label service; replacing a
  managed service requires a verified prior receipt and a successful stop.
- Setup rollback stops before restoring files if current service ownership cannot
  be verified; the recovery snapshot remains available.
- Uninstall also stops before deleting the CLI, plugin or recovery files when an
  unverified service may still depend on them.
- Metrics freshness is calculated iteratively so large command histories do not
  exceed the JavaScript function-argument limit.

## Upgrade Boundary

Old Dashboard state may not contain the stronger process identity and health
fields. A running legacy owner must not be force-killed based on that state.
Use the existing managed installation/update path when its service receipt still
matches, or resolve the legacy/unmanaged application manually. Identity inspection
failure must not be worked around by weakening permissions or trusting a PID.
Process fingerprints and immediate pre-signal checks mitigate stale-state errors;
they are not an operating-system atomic process-handle guarantee.

## Acceptance

Acceptance covers isolated stale/reused PID fixtures, health identity mismatches,
owner changes during validation, loopback/redirect rejection, healthy reuse and
replacement, managed versus unmanaged service removal, rollback preservation,
native build smoke checks and all local test tiers. Fixture subprocesses and
mocked service commands must not target the user's live Dashboard.

## Local Results

- All test tiers passed: 719 fast, 336 integration, 222 release and 39 benchmark
  checks; zero failures and one skipped release check.
- The version gate passed for `v1.0.2` as a validation argument; no tag was created.
- The native macOS arm64 Core executable was built and ad-hoc signature verified.
- Node 20 ownership, service and large-history checks passed 60 tests.
- A targeted independent review identified the uninstall dependency issue; the
  preservation guard and its regression cases were added before the final run.
- The product readiness structural gate passed 19 checks in heavy dry-run mode;
  dry-run output is not a substitute for a hosted release run.
- The pushed baseline `7ae5852` has incomplete hosted CI: five jobs passed and
  three macOS jobs were cancelled before execution due to runner capacity.
  Candidate-commit CI is a separate release gate; the local results above do not
  establish its hosted acceptance status.
