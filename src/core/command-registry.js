export const HELP_COMMANDS = Object.freeze([
  "agentshell --version",
  "agentshell manual [--full|--topic <repair|plugin|benchmark|profile|onboarding|log-triage|reference>]",
  "agentshell start [--compact] [--profile]",
  "agentshell entry [--compact] [--profile]",
  "agentshell doctor",
  "agentshell plugin status [--compact] [--home <home>] [--marketplace <path>] [--cache-root <path>]",
  "agentshell plugin validate [--compact] [--source-only] [--profile] [--home <home>] [--marketplace <path>] [--cache-root <path>]",
  "agentshell trial status [--project <path>]",
  "agentshell trial export [--verify] [--project <path>] [--out <file>] [--id <label>] [--fixture <label>] [--rating 1-5]",
  "agentshell support export --out <bundle.json|bundle.zip> [--format json|zip] [--dry-run]",
  "agentshell dashboard [--port N] [--menubar|--window|--browser] [--daemon] [--no-open|--status|--stop]",
  "agentshell setup codex [install|update|uninstall|doctor|rollback] [--channel stable|beta|--source <package>] [--home <path>] [--dry-run]",
  "agentshell update [--channel stable|beta|--source <package>] [--home <path>] [--dry-run]",
  "agentshell rollback [--home <path>] [--dry-run]",
  "agentshell understand [--compact]",
  "agentshell project health [--compact]",
  "agentshell find <query>",
  "agentshell find file --name <pattern> [--path <dir>] [--limit N] [--compact]",
  "agentshell grep <query> [--compact] [--limit N] [--per-file N] [--type <py|go|ts|js|java>] [--context N] [--files-with-matches]",
  "agentshell ls [path] [--compact] [--limit N]",
  "agentshell pwd [--compact]",
  "agentshell du [path] [--compact] [--limit N] [--max-depth N]",
  "agentshell which <command> [--compact]",
  "agentshell ps [--compact] [--limit N] [--all]",
  "agentshell port list [--compact] [--port N] [--limit N]",
  "agentshell kill suggest [--compact] (--pid N|--port N)",
  "agentshell tree [--compact] [--depth N] [--limit N]",
  "agentshell package scripts [--compact]",
  "agentshell package script <name> [--compact]",
  "agentshell package deps [--compact]",
  "agentshell files changed [--compact]",
  "agentshell changed impact [--compact]",
  "agentshell file info <path> [--compact]",
  "agentshell test list [--compact] [--max-files N]",
  "agentshell test command [--compact]",
  "agentshell errors from-log <file> [--compact]",
  "agentshell errors from-command [--compact] -- <command...>",
  "agentshell imports <file> [--compact]",
  "agentshell symbols <file> [--compact] [--max-symbols N]",
  "agentshell refs <symbol> [--compact] [--limit N]",
  "agentshell config list [--compact] [--max-configs N]",
  "agentshell git status [--compact] [--max-files N]",
  "agentshell git diff [--compact] [--staged]",
  "agentshell git log [--compact] [--limit N]",
  "agentshell git branch [--compact] [--max-branches N]",
  "agentshell read <file> --lines A:B",
  "agentshell read <file> --around <query>",
  "agentshell read <file> --head N",
  "agentshell read <file> --tail N",
  "agentshell read batch --target <file:A:B|file@around=query|file@head=N|file@tail=N> [--target ...] [--compact]",
  "agentshell head <file> [--lines N] [--compact]",
  "agentshell tail <file> [--lines N] [--compact]",
  "agentshell verify <test|build|lint|format|modules> [--tail N]",
  "agentshell verify test [--profile fast|race|coverage] [--compact] [--tail N] [--no-cache]",
  "agentshell verify cache <explain|clear> [--compact]",
  "agentshell verify <build|lint|format|modules|generate> [--compact] [--tail N]",
  "agentshell verify benchmark [--bench REGEX] [--compact] [--tail N]",
  "agentshell verify fuzz --fuzz TARGET [--duration DURATION] --package PACKAGE [--compact] [--tail N]",
  "agentshell verify go [--packages PACKAGES] [--run REGEX] [--tags TAGS] [--count N] [--timeout DURATION] [--mockey] [--compact]",
  "agentshell verify changed [--include-dependents] [--execute] [--continue-on-error] [--timeout-ms N] [--compact]",
  "agentshell workspace guard --root <repo-a> --root <repo-b> [--compact]",
  "agentshell workspace audit --root <repo-a> --root <repo-b> [--max-concurrency N] [--compact]",
  "agentshell compare-search <query> --root <repo-a> --root <repo-b> [--fixed-strings] [--ignore-case] [--compact]",
  "agentshell boundary check (--policy <file>|--deny <prefix> [--allow <prefix>]) [--compact]",
  "agentshell go locate <symbol|dependency|generated> [query] [--package IMPORT] [--kind KIND] [--timeout-ms N] [--max-results N] [--compact]",
  "agentshell job start [--timeout-ms N] [--compact] -- <executable> [args...]",
  "agentshell job status <job-id> [--compact]",
  "agentshell job delta <job-id> [--cursor CURSOR] [--max-bytes N] [--compact]",
  "agentshell job cancel <job-id> [--compact]",
  "agentshell change suggest [--dry-run] [--apply] [--compact]",
  "agentshell change fill <template.json> <fill.json> [--apply]",
  "agentshell change <change.json>",
  "agentshell undo [operationId]",
  "agentshell history",
  "agentshell log get <logRef> --tail N",
  "agentshell log delta <file> [--max-bytes N] [--reset] [--compact]",
  "agentshell exec [--timeout-ms N] [--max-output-bytes N] [--full] --compact -- <command...>",
  "agentshell metrics [--compact] [--limit N] [--since 24h|7d|all] [--scope workspace|global]",
  "agentshell metrics export --out <file> [--since 24h|7d|all] [--scope workspace|global]",
  "agentshell metrics reset --confirm",
  "agentshell benchmark test",
  "agentshell diagnose test [--compact] [--profile]",
  "agentshell fix test [--fast|--safe|--dry-run] [--compact] [--profile]",
  "agentshell run next",
  "agentshell run status [--compact]",
  "agentshell run latest [--compact]",
  "agentshell run clear",
  "agentshell coverage [status] [--compact] [--limit N]",
  "agentshell coverage candidates [--limit N]",
  "agentshell coverage observe [--source adapter] -- <command...>",
  "agentshell coverage ingest --input <payload.json> [--source adapter]",
  "agentshell coverage reset --confirm",
  "agentshell runtime <start|status|stop|request|invalidate> [--runtime-dir PATH] [--compact]",
  "agentshell schema list",
  "agentshell schema get <name>"
]);

export const SCHEMA_NAMES = Object.freeze([
  "common", "start", "understand", "project-health", "doctor", "plugin-status",
  "plugin-validate", "plugin-release-local", "plugin-smoke", "manual", "read", "grep",
  "find-file", "ls", "pwd", "du", "which", "ps", "port", "kill-suggest", "tree",
  "package-scripts", "package-script", "package-deps", "files-changed", "changed-impact",
  "file-info", "test-list", "test-command", "errors-from-log", "errors-from-command",
  "imports", "symbols", "refs", "config-list", "git-status", "git-diff", "git-log",
  "git-branch", "verify", "diagnose", "change", "change-fill", "change-suggest", "fix",
  "benchmark", "benchmark-suite", "strategy-coverage-matrix", "strategy-intake",
  "product-readiness", "codex-plugin-trial", "codex-plugin-trial-template",
  "codex-plugin-trial-plan", "codex-plugin-trial-suite", "trial-export", "trial-status",
  "beta-funnel", "dashboard", "cold-start-benchmark", "real-project-eval",
  "real-project-candidates", "adapter-trial", "adapter-trial-collect", "adapter-trial-suite",
  "metrics", "run", "run-next", "run-clear", "compact-budget", "command-coverage",
  "compact-semantic-corpus", "compact-semantic-report", "performance-sla", "exec",
  "log-delta", "high-noise-profile-summary", "adaptive-coverage", "runtime",
  "workspace-guard", "compare-search", "verify-go", "verify-changed", "boundary-check",
  "go-locate", "read-batch", "workspace-audit", "job"
]);

const COMMAND_FAMILY_SPECIFIERS = Object.freeze({
  setup: ["setup-codex"], update: ["setup-codex"], rollback: ["setup-codex"],
  start: ["start"], entry: ["start"], doctor: ["doctor", "setup-codex"],
  plugin: ["plugin-status", "plugin-validate"], trial: ["trial-export"], dashboard: ["dashboard"],
  understand: ["understand"], project: ["project-health"], find: ["find", "find-file"], grep: ["grep"],
  ls: ["ls"], pwd: ["pwd"], du: ["du"], which: ["which"], ps: ["ps"], port: ["port"],
  kill: ["kill-suggest"], tree: ["tree"], package: ["package-scripts", "package-script", "package-deps"],
  files: ["files-changed"], changed: ["changed-impact"], file: ["file-info"], test: ["test-list", "test-command"],
  errors: ["errors-from-log", "errors-from-command"], imports: ["imports"], symbols: ["symbols"], refs: ["refs"],
  config: ["config-list"], git: ["git-status", "git-diff", "git-log", "git-branch"],
  read: ["read", "read-batch"], head: ["read"], tail: ["read"], verify: ["verify", "verify-go", "verify-changed"],
  change: ["change"], undo: ["undo"], history: ["history"], log: ["log", "log-delta"], exec: ["exec"],
  metrics: ["metrics"], coverage: ["coverage"], runtime: ["runtime"], workspace: ["workspace-guard", "workspace-audit"],
  "compare-search": ["compare-search"], boundary: ["boundary-check"], go: ["go-locate"], job: ["job"],
  benchmark: ["benchmark"], schema: ["schema"], diagnose: ["diagnose"], fix: ["fix"], run: ["run-status"]
});

const COMMAND_ACTION_SPECIFIERS = Object.freeze({
  plugin: { status: "plugin-status", validate: "plugin-validate" },
  package: { scripts: "package-scripts", script: "package-script", deps: "package-deps" },
  test: { list: "test-list", command: "test-command" },
  errors: { "from-log": "errors-from-log", "from-command": "errors-from-command" },
  git: { status: "git-status", diff: "git-diff", log: "git-log", branch: "git-branch" },
  workspace: { guard: "workspace-guard", audit: "workspace-audit" },
  log: { get: "log", delta: "log-delta" }
});

export function commandFamilySpecifiers(command, argv) {
  if (!Object.hasOwn(COMMAND_FAMILY_SPECIFIERS, command)) return [];
  // Omitted argv retains the family-loading API for callers that need all exports.
  if (argv !== undefined) {
    const action = argv[0];
    if (command === "find") return [action === "file" ? "find-file" : "find"];
    if (command === "read") return [action === "batch" ? "read-batch" : "read"];
    if (command === "verify") {
      return [action === "go" ? "verify-go" : action === "changed" ? "verify-changed" : "verify"];
    }
    if (Object.hasOwn(COMMAND_ACTION_SPECIFIERS, command)) {
      const actions = COMMAND_ACTION_SPECIFIERS[command];
      const selected = command === "plugin" ? action || "status" : action;
      return Object.hasOwn(actions, selected) ? [actions[selected]] : [];
    }
  }
  return COMMAND_FAMILY_SPECIFIERS[command];
}

// Explicit import expressions preserve lazy runtime loading while allowing
// native single-file bundlers to discover every command module.
const COMMAND_MODULE_LOADERS = Object.freeze({
  "benchmark": () => import("../commands/benchmark.js"),
  "boundary-check": () => import("../commands/boundary-check.js"),
  "change": () => import("../commands/change.js"),
  "changed-impact": () => import("../commands/changed-impact.js"),
  "compare-search": () => import("../commands/compare-search.js"),
  "config-list": () => import("../commands/config-list.js"),
  "coverage": () => import("../commands/coverage.js"),
  "dashboard": () => import("../commands/dashboard.js"),
  "diagnose": () => import("../commands/diagnose.js"),
  "doctor": () => import("../commands/doctor.js"),
  "du": () => import("../commands/du.js"),
  "errors-from-command": () => import("../commands/errors-from-command.js"),
  "errors-from-log": () => import("../commands/errors-from-log.js"),
  "exec": () => import("../commands/exec.js"),
  "file-info": () => import("../commands/file-info.js"),
  "files-changed": () => import("../commands/files-changed.js"),
  "find": () => import("../commands/find.js"),
  "find-file": () => import("../commands/find-file.js"),
  "fix": () => import("../commands/fix.js"),
  "git-branch": () => import("../commands/git-branch.js"),
  "git-diff": () => import("../commands/git-diff.js"),
  "git-log": () => import("../commands/git-log.js"),
  "git-status": () => import("../commands/git-status.js"),
  "go-locate": () => import("../commands/go-locate.js"),
  "grep": () => import("../commands/grep.js"),
  "history": () => import("../commands/history.js"),
  "imports": () => import("../commands/imports.js"),
  "job": () => import("../commands/job.js"),
  "kill-suggest": () => import("../commands/kill-suggest.js"),
  "log": () => import("../commands/log.js"),
  "log-delta": () => import("../commands/log-delta.js"),
  "ls": () => import("../commands/ls.js"),
  "metrics": () => import("../commands/metrics.js"),
  "package-deps": () => import("../commands/package-deps.js"),
  "package-script": () => import("../commands/package-script.js"),
  "package-scripts": () => import("../commands/package-scripts.js"),
  "plugin-status": () => import("../commands/plugin-status.js"),
  "plugin-validate": () => import("../commands/plugin-validate.js"),
  "port": () => import("../commands/port.js"),
  "project-health": () => import("../commands/project-health.js"),
  "ps": () => import("../commands/ps.js"),
  "pwd": () => import("../commands/pwd.js"),
  "read": () => import("../commands/read.js"),
  "read-batch": () => import("../commands/read-batch.js"),
  "refs": () => import("../commands/refs.js"),
  "run-status": () => import("../commands/run-status.js"),
  "runtime": () => import("../commands/runtime.js"),
  "schema": () => import("../commands/schema.js"),
  "setup-codex": () => import("../commands/setup-codex.js"),
  "start": () => import("../commands/start.js"),
  "symbols": () => import("../commands/symbols.js"),
  "test-command": () => import("../commands/test-command.js"),
  "test-list": () => import("../commands/test-list.js"),
  "tree": () => import("../commands/tree.js"),
  "trial-export": () => import("../commands/trial-export.js"),
  "understand": () => import("../commands/understand.js"),
  "undo": () => import("../commands/undo.js"),
  "verify": () => import("../commands/verify.js"),
  "verify-changed": () => import("../commands/verify-changed.js"),
  "verify-go": () => import("../commands/verify-go.js"),
  "which": () => import("../commands/which.js"),
  "workspace-audit": () => import("../commands/workspace-audit.js"),
  "workspace-guard": () => import("../commands/workspace-guard.js")
});

export async function loadCommandFamilyModules(command, argv) {
  const modules = await Promise.all(commandFamilySpecifiers(command, argv).map((specifier) => {
    const loader = COMMAND_MODULE_LOADERS[specifier];
    if (!loader) throw new Error(`No command module loader registered for ${specifier}`);
    return loader();
  }));
  return Object.assign({}, ...modules);
}
