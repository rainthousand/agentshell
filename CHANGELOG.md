# Changelog

All notable changes to AgentShell are documented here.

## Unreleased

- Allow supported standalone builds on Node.js `>=20 <23` and Bun `>=1.2 <1.4`
  while retaining Node.js `20.20.2` and Bun `1.2.20` as the reproducible GitHub
  Release CI baseline; build reports distinguish actual versions, supported
  ranges, and baseline versions.

## 1.0.2 - Local Candidate

- Bind Dashboard control to process identity, matching runtime ownership records
  and a loopback health handshake instead of trusting a recorded PID alone.
- Preserve unverified live owners and refuse destructive replacement or shutdown.
- Avoid process-name-based native window termination.
- Check managed service ownership before stopping a service; preserve modified,
  missing-receipt and otherwise unmanaged service files.
- Block setup rollback before restoring files when service ownership is unverified.
- Preserve installation dependencies when an unverified service prevents safe
  uninstall, instead of leaving a retained service with a missing executable.
- Compute metrics freshness without expanding large histories into function
  arguments, avoiding stack overflow in long-lived global dashboards.

## 1.0.1 - Local Candidate

- Store default trial exports under `~/.agentshell/exports/`; explicit `--out`
  remains available for sharing.
- Keep active workflow updates atomic and locked; archive final workflow states
  instead of repeatedly appending complete intermediate snapshots.
- Avoid rewriting the verified-savings ledger when no contribution, migration or
  retention change occurs.
- Bound managed marketplace backups while protecting current rollback references.
- Document local data ownership, cleanup boundaries and retained evidence.

## 1.0.0 - 2026-07-16

- Freeze the first stable local CLI and Codex plugin product contract.
- Define a checksum-verified Core release path that does not require Apple credentials; defer native PKG and App Store distribution.
- Add stable-channel installation, atomic upgrades, clean-machine acceptance, and privacy-safe support diagnostics.

## 0.25.3 - 2026-07-16

- Remove a redundant schema subprocess assertion from the run-status integration test; the same schema contract remains covered by the CLI schema smoke suite.

## 0.25.2 - 2026-07-16

- Publish the standalone macOS executable as a verified GitHub Release Asset instead of tracking the 85 MB build output in Git.
- Make clean-clone CI use an explicit test-only launcher while delivery and release jobs continue to build and verify the real Node SEA executable.

## 0.25.1 - 2026-07-15

- Move the native Dashboard into an installer-managed, crash-recovering menu-bar service.
- Aggregate verified savings through permission-independent, path-free workspace snapshots.
- Add bounded snapshot retention, corruption quarantine, lifecycle diagnostics, and migration seeding.
- Establish and attest Node 20.20.2/Bun 1.2.20 as the reproducible release
  baseline and verify delivery artifacts in CI.
- Harden install, update, rollback, doctor, packaged lifecycle, checksums, and release size budgets.

## 0.25.0 - 2026-07-14

- Add a user-level singleton lifecycle for the native Dashboard.
- Add operation-linked metrics attribution, measurement windows, reset, and export.
- Add atomic install/update, automatic rollback, doctor, and precise uninstall flows.
- Add cross-platform CI, release gates, reproducible share archives, and checksums.
- Add redacted external Beta evidence export, funnel aggregation, and workspace-wide verified metrics.
- Add a standalone macOS arm64 CLI and Codex setup flow that does not depend on a source checkout.

## 0.24.0 - 2026-07-13

- Initial private GitHub release of the AgentShell CLI and Codex plugin.
