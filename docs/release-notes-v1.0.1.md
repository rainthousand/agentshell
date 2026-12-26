# AgentShell 1.0.1 Local Candidate

Status: local candidate. No version tag or GitHub Release has been created.

## Scope

- Default trial exports stay in `~/.agentshell/exports/`, not the Desktop.
- Explicit `--out` still creates a reviewable sharing artifact at the chosen path.
- Active workflow updates use atomic replacement and a per-project lock.
- Historical workflows retain one latest archived state per run; legacy duplicate
  snapshots are compacted during mutation, not by read-only commands.
- Unchanged savings contributions do not rewrite the global ledger.
- Managed marketplace backups have a bounded retention policy and preserve the
  current rollback references.

## Compatibility And Data

CLI commands and JSON protocol versions are unchanged. Daily and lifetime savings,
operation journals, undo snapshots, active jobs, installation receipts and current
rollback backups must remain intact. Existing Desktop exports are not deleted by
an upgrade. Published evidence remains separate from disposable development files.

Raw event/operation journals, completed jobs and cursor identities do not yet have
a unified retention policy. See [Local Data](local-data.md).

## Acceptance

Required checks are version consistency, default and explicit export destinations,
legacy run migration, concurrent run updates, unchanged-ledger writes, installer
rollback, complete local test tiers and the committed baseline's GitHub CI. Tests
of native packaging use the Core distribution and do not require Apple credentials.

No external-user performance guarantee or additional savings claim is introduced.

## Local Verification

- Version gate passed for the proposed `v1.0.1` tag (validation only; no tag created).
- 54 export, state, ledger and CLI contract checks passed.
- Nine native launcher and isolated package lifecycle checks passed, covering
  install, doctor, update and uninstall.
- The native Core executable was built and its ad-hoc signature verified.
- Committed functional baseline: `7ae5852`. Five GitHub jobs passed; three macOS
  jobs were cancelled before executing steps because hosted runners were not
  acquired. GitHub reported macOS arm64 capacity constraints. This is incomplete
  CI coverage, not a passing release gate; a successful CI retry is still needed.
