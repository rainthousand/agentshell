# Generic Execution

Use dedicated AgentShell commands when available, except for the explicit short-command gate below. Use generic execution as a bounded escape hatch, not as a default shell replacement.

## Short-Command Gate

Decide before execution. Raw execution is allowed only when every required fact below is known true or false as specified. Unknown facts deny this exception. These are conservative policy ceilings, not CLI defaults: combined stdout/stderr must be predictably at most 1024 bytes and 20 lines, and the host must enforce capture and duration limits at or below these ceilings. Do not probe by running twice or truncate an unbounded producer to manufacture eligibility.

The following JSON is the static routing contract used by the focused evaluation, not executable host configuration:

```json
{
  "kind": "agent-policy",
  "automaticHostInterception": false,
  "requiredFacts": {
    "knownSafeLocalReadOnly": true,
    "trustedExecutable": true,
    "boundedHostCapture": true,
    "boundedHostDuration": true,
    "summaryRequired": false,
    "auditRequired": false,
    "recordRequired": false,
    "structuredResultRequired": false,
    "sensitiveOutputPossible": false,
    "failureInvestigation": false,
    "pipelineOrShellComposition": false,
    "higherPriorityWrapperRequired": false
  },
  "ceilings": { "outputBytes": 1024, "outputLines": 20, "durationMs": 2000 }
}
```

- Eligible examples, subject to all gates: `pwd` in a non-sensitive workspace, `git rev-parse --is-inside-work-tree`, `git rev-parse --short HEAD`, and `wc -l -- README.md` for a known small local file. Command names alone never confer eligibility; executable provenance, arguments, cwd, input size, and host limits matter.
- Deny this exception for `git status --short` in an unknown worktree, `git show`, recursive listings, arbitrary `jq` output, tests/builds, network requests (even HEAD), dependency installation, writes, watches, or process termination. Quiet output does not imply safe execution. A scalar query is eligible only when its input, computation, and output are also bounded and non-sensitive.
- Summary, audit, record, or structured-result requirements override tiny output. Preserve required verification/failure workflows and risk metadata. Redaction requirements also deny raw bypass: never print secrets, credentials, environment dumps, or sensitive paths. A wrapper is not permission to execute an unsafe command or a guarantee of redaction; inspect and redact evidence before sharing.
- Preserve the native exit status and distinguish stdout from stderr. On failure, report the failure and keep bounded diagnostic evidence; use the dedicated diagnosis/verification workflow or bounded `exec` for necessary follow-up. Do not silently retry, suppress stderr, infer success from short output, or rerun only to obtain a wrapper record.
- If the gate is denied, prefer a dedicated AgentShell command, then bounded `exec` when supported. Unsupported fallback remains subject to the existing safety rules; denial does not authorize execution. Do not change an intermediate pipeline stage to summarized output.

This is agent policy, not automatic host interception or a runtime command classifier. Raw commands have no AgentShell `logRef`, audit record, or verified savings unless a separate integration actually records them. Do not count intentional bypass as unsupported coverage or verified savings. The exception qualifies only the wrapper-first rule in the main skill and safety/fallback reference; it never overrides higher-priority instructions, permissions, security, or failure handling.

## Environment And Processes

- `agentshell which <command> --compact`: executable path and safe version discovery.
- `agentshell ps --compact`: focused development-process summary.
- `agentshell port list --compact [--port N]`: listening ports and relevant processes.
- `agentshell kill suggest --pid N --compact` or `--port N --compact`: preview a stop command and its risk; it does not silently terminate a process.
- `agentshell du --compact`: bounded disk usage with generated and noisy-directory hints.
- `agentshell job start --timeout-ms N -- <executable> [args...]`: run a long task as an owned background process. Poll with `job status`, consume only new output with `job delta`, and stop it with `job cancel`.

Job state and rotating logs remain under `<workspace>/.agentshell/jobs`. Keep the returned job ID and cursor; never infer or edit state files directly.

## Bounded Escape Hatch

`agentshell exec --compact -- <command...>` executes without shell interpolation, caps time and output, and returns a local `logRef` instead of unbounded stdout or stderr. Profiles recognize common build, test, Docker, Kubernetes, infrastructure, and language-tool commands.

For noisy JSON queries, use `agentshell exec --compact -- jq <original-args...>`; the summary reports structure and truncation without dumping values. Profiles also summarize `wc`, read-only Git `show`/`ls-files`/`rev-parse`/`ls-tree`, and curl GET/HEAD. Preserve native arguments and exit codes. A short scalar or count often costs less as raw output; do not wrap tiny outputs just to increase coverage. Pipe consumers need the original data, not a summary: never replace an intermediate pipeline stage automatically.

Small complete results may return `mode: "tiny"` with `summary.stdout` and optional
`summary.stderr`; inspect `ok` and `exitCode` in either mode. Use `--full` before `--`
when an integration requires the full structured exec contract. Do not run a command
twice to choose an output format. Reduced wrapper overhead is not the same as a
positive saving over the original tiny output.

Before execution:

1. Inspect the returned or documented risk category.
2. Prefer previews or read-only subcommands.
3. Surface network access, filesystem mutation, dependency changes, arbitrary code execution, long-running watches, debugger waits, and process termination.
4. Retrieve a bounded `logRef` tail only when the compact result is insufficient.

## Coverage Feedback

- `agentshell coverage --compact`: measured command hit rate and common replacement opportunities.
- `agentshell coverage observe --source codex -- <command...>`: record only an unsupported fallback command family. AgentShell must not retain arguments, paths, output, or event identifiers.
- Adapter integrations may batch privacy-safe fallback families through `npm run coverage:adapter:ingest` when developing AgentShell itself.

Ordinary shell commands are allowed when the short-command gate passes or AgentShell cannot express the action. Keep their scope, output, and duration bounded, and do not represent fallback execution as verified AgentShell savings.
