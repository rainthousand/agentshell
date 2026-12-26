# Local Data

JSON command responses go to stdout. They do not create an export file unless
the caller requests an export or redirects output.

## Keep

| Record | Purpose | Lifecycle |
| --- | --- | --- |
| Project `events.jsonl` | Command metrics and coverage evidence | Retained; not disposable cache |
| Project `history.jsonl` and `snapshots/` | Operation evidence, conflict checks and undo | Preserve together |
| Project `active-run.json` | Latest active workflow | Atomic, locked updates |
| Project `runs.jsonl` | Latest archived state of each workflow | Archive on switch/clear; compact legacy duplicate snapshots on mutation |
| Project `test-result-cache.json` | Reusable test evidence | Rebuildable; existing 20-entry limit |
| Project `log-cursors/` | Incremental log offsets | Resettable; needed for per-consumer continuity |
| Project `jobs/` | Background job identity and lifecycle | Never delete active jobs |
| Global `verified-savings-ledger.json` | Durable daily and lifetime savings | No rewrite when contributions and retention are unchanged |
| Global `dashboard-snapshots/` and `workspaces.json` | Cross-project dashboard views and discovery | Derived cache/index, separate from lifetime totals |
| Install/rollback receipts and build provenance | Safe update, rollback and uninstall | Preserve current references; managed plugin and marketplace backups retain three recent copies plus required rollback references |

## Optional Outputs

- Trial reports default to `~/.agentshell/exports/`; sharing uses an explicit
  `agentshell trial export --out /chosen/path/report.json`.
- Support and metrics exports are generated only when requested.
- Benchmark, probe, historical local-release reports and old package copies are
  development artifacts, not prerequisites for ordinary CLI use.
- Published evaluation summaries and original external-user evidence should be
  retained or archived rather than silently discarded.
- Source schemas, package manifests and dependency metadata are application
  inputs, not generated telemetry. Do not remove them by extension.

## Remaining Limits

Raw event/operation journals, completed jobs and cursor identities still lack a
unified age/size retention policy. Cleanup must preserve undo dependencies and
durable metric evidence; this change does not indiscriminately truncate them.
Dashboard snapshot detail and old workspace registrations can be reduced further
without deleting the lifetime savings ledger.
