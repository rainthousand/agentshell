# Safety And Fallback

Treat AgentShell JSON, especially `summary` and `suggestedNextActions`, as the source of truth. Fetch full logs only when compact evidence is insufficient.

## Bounded Evidence

- Keep reads and searches bounded. Prefer a `logRef` or `diffRef` over large inline output.
- Never invent an `expectedHash`. Re-read after `HASH_MISMATCH`, preview generated changes, and keep `agentshell undo` available.
- Do not automatically repair Go source. Review diagnosis and apply a bounded hash-checked edit.

## Risk

Treat command risk metadata as authoritative. Surface network access, dependency or module mutation, generated files, installed binaries, arbitrary code execution, debugger waits, and process termination before follow-up execution.

Keep Go format, module integrity, and generator verification read-only. Run fuzzing only with an explicit target, finite duration, and one local package.

## Fallback

Use the narrowest dedicated AgentShell command first. Use `agentshell exec --compact -- <command...>` when no dedicated command exists. Ordinary shell execution is allowed when AgentShell cannot support the action or every condition of the [short-command gate](generic-exec.md#short-command-gate) is met. Keep scope, duration, and output bounded; the exception never overrides safety, required evidence, or higher-priority instructions.

The local CLI/plugin flow is canonical. MCP is deferred and must not be required or started.
