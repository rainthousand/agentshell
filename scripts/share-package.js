#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { auditReleaseSource } from "./release-source-audit.js";

const root = path.resolve(import.meta.dirname, "..");
const SHARE_PACKAGE_PROTOCOL_VERSION = "agentshell.share-package.v1";
const DEFAULT_NAME = "agentshell-share";
const DEFAULT_OUT_DIR = path.join(root, "artifacts", "share-package");

const EXCLUDED_NAMES = new Set([
  ".agentshell",
  ".git",
  ".DS_Store",
  "artifacts",
  "node_modules"
]);

const args = parseArgs(process.argv.slice(2));

if (process.argv[1] === import.meta.filename) {
  try {
    if (args.help) {
      console.log(formatHelp());
      process.exit(0);
    }
    const report = buildSharePackage(root, args);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

export function buildSharePackage(projectRoot = root, options = {}) {
  const packageName = sanitizePackageName(options.name || DEFAULT_NAME);
  const outDir = path.resolve(options.outDir || DEFAULT_OUT_DIR);
  const packageDir = path.join(outDir, packageName);
  const zipPath = path.join(outDir, `${packageName}.zip`);

  ensureSafeOutputPath(projectRoot, packageDir);
  const allowTestWorktree = process.env.NODE_TEST_CONTEXT
    && process.env.AGENTSHELL_TEST_ALLOW_UNTRACKED_RELEASE_SOURCE === "1";
  const sourceAudit = auditReleaseSource(projectRoot, {
    ...options.auditOptions,
    allowUntracked: options.auditOptions?.allowUntracked || allowTestWorktree
  });
  if (!sourceAudit.ok) {
    return {
      ok: false,
      protocolVersion: SHARE_PACKAGE_PROTOCOL_VERSION,
      packageName,
      packageDir,
      zipPath: null,
      summary: { copiedFiles: 0, excludedPresent: 0, zipCreated: false },
      includedPaths: [],
      excludedNames: [...EXCLUDED_NAMES].sort(),
      excludedPresent: [],
      sourceAudit,
      zip: null
    };
  }
  fs.rmSync(packageDir, { recursive: true, force: true });
  fs.mkdirSync(packageDir, { recursive: true });

  const copied = [];
  for (const entry of sourceAudit.deliveryFiles) {
    const source = path.join(projectRoot, entry);
    copyFile(source, path.join(packageDir, entry), copied, entry);
  }

  const startHerePath = path.join(packageDir, "START-HERE.md");
  fs.writeFileSync(startHerePath, renderStartHere(packageName), "utf8");
  const installCommandPath = path.join(packageDir, "install.command");
  fs.writeFileSync(installCommandPath, renderInstallCommand(), "utf8");
  fs.chmodSync(installCommandPath, 0o755);
  const checkInstallCommandPath = path.join(packageDir, "check-install.command");
  fs.writeFileSync(checkInstallCommandPath, renderCheckInstallCommand(), "utf8");
  fs.chmodSync(checkInstallCommandPath, 0o755);
  const updateCommandPath = path.join(packageDir, "update.command");
  fs.writeFileSync(updateCommandPath, renderLifecycleCommand("update"), "utf8");
  fs.chmodSync(updateCommandPath, 0o755);
  const uninstallCommandPath = path.join(packageDir, "uninstall.command");
  fs.writeFileSync(uninstallCommandPath, renderLifecycleCommand("uninstall"), "utf8");
  fs.chmodSync(uninstallCommandPath, 0o755);
  copied.push("START-HERE.md", "install.command", "check-install.command", "update.command", "uninstall.command");

  const excludedPresent = findExcludedPaths(packageDir);
  const zip = options.zip ? writeZip(outDir, packageName, zipPath) : null;
  const ok = excludedPresent.length === 0 && (!options.zip || zip.ok);

  return {
    ok,
    protocolVersion: SHARE_PACKAGE_PROTOCOL_VERSION,
    packageName,
    packageDir,
    zipPath: zip?.path || null,
    summary: {
      copiedFiles: copied.length,
      excludedPresent: excludedPresent.length,
      zipCreated: Boolean(zip?.ok)
    },
    includedPaths: sourceAudit.deliveryFiles,
    excludedNames: [...EXCLUDED_NAMES].sort(),
    excludedPresent,
    sourceAudit,
    zip
  };
}

function parseArgs(argv) {
  const parsed = {
    name: DEFAULT_NAME,
    outDir: DEFAULT_OUT_DIR,
    zip: false,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--name") {
      parsed.name = requireValue(argv, index, arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("--name=")) {
      parsed.name = requireInlineValue(arg, "--name");
      continue;
    }
    if (arg === "--out-dir") {
      parsed.outDir = requireValue(argv, index, arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("--out-dir=")) {
      parsed.outDir = requireInlineValue(arg, "--out-dir");
      continue;
    }
    if (arg === "--zip") {
      parsed.zip = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return parsed;
}

function requireValue(argv, index, flag) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function requireInlineValue(arg, flag) {
  const value = arg.slice(`${flag}=`.length);
  if (!value) throw new Error(`${flag} requires a value`);
  return value;
}

function sanitizePackageName(value) {
  const name = String(value).trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) {
    throw new Error("--name may only contain letters, numbers, dots, underscores, and dashes");
  }
  if (name === "." || name === "..") {
    throw new Error("--name must be a directory name");
  }
  return name;
}

function ensureSafeOutputPath(projectRoot, packageDir) {
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedPackageDir = path.resolve(packageDir);
  if (resolvedPackageDir === resolvedRoot) {
    throw new Error("Refusing to overwrite the project root");
  }
  if (resolvedRoot.startsWith(`${resolvedPackageDir}${path.sep}`)) {
    throw new Error("Refusing to write a share package around the project root");
  }
}

function copyFile(source, target, copied, relativePath) {
  const stat = fs.statSync(source);
  if (!stat.isFile()) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  preserveExecutableMode(stat, target);
  copied.push(relativePath);
}

function preserveExecutableMode(stat, target) {
  if ((stat.mode & 0o111) !== 0) {
    fs.chmodSync(target, stat.mode);
  }
}

function findExcludedPaths(packageDir) {
  const found = [];
  walk(packageDir, null, (entryPath, dirent) => {
    if (entryPath === packageDir) return true;
    if (EXCLUDED_NAMES.has(dirent.name)) {
      found.push(path.relative(packageDir, entryPath));
      return false;
    }
    return true;
  });
  return found.sort();
}

function walk(current, dirent, visit) {
  const currentDirent = dirent || {
    name: path.basename(current),
    isDirectory: () => fs.statSync(current).isDirectory()
  };
  if (visit(current, currentDirent) === false) return;
  if (!fs.statSync(current).isDirectory()) return;
  for (const child of fs.readdirSync(current, { withFileTypes: true })) {
    walk(path.join(current, child.name), child, visit);
  }
}

export function writeZip(outDir, packageName, zipPath) {
  fs.rmSync(zipPath, { force: true });
  const result = spawnSync("zip", ["-9qr", zipPath, packageName], {
    cwd: outDir,
    encoding: "utf8"
  });
  const verification = result.status === 0
    ? spawnSync("zip", ["-T", zipPath], { cwd: outDir, encoding: "utf8" })
    : null;
  const ok = result.status === 0 && verification?.status === 0;
  return {
    ok,
    path: zipPath,
    bytes: ok ? fs.statSync(zipPath).size : null,
    compressionLevel: 9,
    command: `zip -9qr ${path.basename(zipPath)} ${packageName}`,
    status: result.status,
    stdout: trim(result.stdout),
    stderr: trim(result.stderr),
    error: result.error?.message,
    verification: {
      command: `zip -T ${path.basename(zipPath)}`,
      ok: verification?.status === 0,
      status: verification?.status ?? null,
      stdout: trim(verification?.stdout),
      stderr: trim(verification?.stderr),
      error: verification?.error?.message
    }
  };
}

function renderStartHere(packageName) {
  return `# AgentShell Share Package

This folder contains the AgentShell Core package for Codex users. Official
release copies are accompanied by a SHA-256 checksum and release audit report.

## Install For Codex

Requirements:

- Apple silicon Mac (the V1.0 Core build target)
- Codex CLI available on PATH

Easiest path on macOS:

1. Double-click \`install.command\`.
2. Wait for "AgentShell is installed and configured for Codex."
3. Quit and reopen Codex, then start a new task.

If installation fails or you want to confirm it later, double-click
\`check-install.command\`. It writes \`agentshell-install-check.json\` to the
Desktop. Send that small JSON file to the AgentShell maintainer when asking for
help.

Use \`update.command\` for a staged, rollback-aware update and
\`uninstall.command\` to remove only AgentShell-managed files and settings.

Terminal fallback from this folder:

\`\`\`bash
bin/agentshell-darwin-arm64 setup codex install --source "$PWD"
bin/agentshell-darwin-arm64 setup codex update --source "$PWD"
bin/agentshell-darwin-arm64 setup codex doctor --source "$PWD"
bin/agentshell-darwin-arm64 setup codex uninstall --source "$PWD"
\`\`\`

When the installer succeeds, open a new Codex task and a new Terminal window. The installer places the native \`agentshell\` command in \`~/.local/bin\`, safely adds that directory to supported shell profiles when needed, installs the local Codex plugin copy, writes AgentShell guidance into \`~/.codex/AGENTS.md\`, starts the managed macOS menu-bar Dashboard, and runs smoke checks. End users do not need Node.js or npm.

After Codex completes and verifies a real task, ask it:

> Please run \`agentshell trial export --verify --rating 5\` in this project and tell me where the exported file is.

The default export is \`~/.agentshell/exports/agentshell-trial-<timestamp>.json\`.
For sharing, choose an explicit destination with \`agentshell trial export --verify --rating 5 --out ./trial-evidence.json\`.
Review the exported JSON, then send it to the AgentShell maintainer.

## Try The CLI

\`\`\`bash
bin/agentshell-darwin-arm64 start --compact
bin/agentshell-darwin-arm64 manual
bin/agentshell-darwin-arm64 manual --topic onboarding
\`\`\`

## What Is Included

The package contains only the version-controlled runtime manifest plus the verified native executable. Development fixtures, deferred MCP files, and repository state such as \`.git\`, \`.agentshell\`, \`artifacts\`, and \`node_modules\` are excluded.

Package directory name: \`${packageName}\`
`;
}

function renderInstallCommand() {
  return `#!/bin/bash
set -uo pipefail
cd "$(dirname "$0")"
LOG_FILE="$PWD/agentshell-install.log"
echo "Installing AgentShell for Codex..."
echo "A local log will be written to: $LOG_FILE"
echo
if [ -x "$PWD/bin/agentshell-darwin-arm64" ]; then
  "$PWD/bin/agentshell-darwin-arm64" setup codex install --source "$PWD" 2>&1 | tee "$LOG_FILE"
else
  npm run install:codex 2>&1 | tee "$LOG_FILE"
fi
STATUS=\${PIPESTATUS[0]}
echo
if [ "$STATUS" -eq 0 ]; then
  echo "AgentShell is installed and configured for Codex."
  echo "Quit and reopen Codex, then start a new task. Open a new Terminal before typing agentshell."
else
  echo "AgentShell installation did not finish."
  echo "Keep this folder and send agentshell-install.log when asking for help."
fi
read -r -p "Press Enter to close this window..." _
exit "$STATUS"
`;
}

function renderCheckInstallCommand() {
  return `#!/bin/bash
set -uo pipefail
cd "$(dirname "$0")"
if [ -d "$HOME/Desktop" ]; then
  REPORT_FILE="$HOME/Desktop/agentshell-install-check.json"
else
  REPORT_FILE="$PWD/agentshell-install-check.json"
fi
echo "Checking AgentShell installation..."
if [ -x "$PWD/bin/agentshell-darwin-arm64" ]; then
  "$PWD/bin/agentshell-darwin-arm64" setup codex doctor --source "$PWD" 2>/dev/null | tee "$REPORT_FILE"
else
  npm run doctor:codex 2>/dev/null | tee "$REPORT_FILE"
fi
STATUS=\${PIPESTATUS[0]}
echo
if [ "$STATUS" -eq 0 ]; then
  echo "AgentShell installation is healthy."
else
  echo "AgentShell needs attention."
fi
echo "Diagnostic report: $REPORT_FILE"
echo "Review this JSON before sending it to the AgentShell maintainer."
read -r -p "Press Enter to close this window..." _
exit "$STATUS"
`;
}

function renderLifecycleCommand(action) {
  return `#!/bin/bash
set -uo pipefail
cd "$(dirname "$0")"
LOG_FILE="$PWD/agentshell-${action}.log"
echo "Running AgentShell ${action}..."
if [ -x "$PWD/bin/agentshell-darwin-arm64" ]; then
  "$PWD/bin/agentshell-darwin-arm64" setup codex ${action} --source "$PWD" 2>&1 | tee "$LOG_FILE"
else
  npm run ${action}:codex 2>&1 | tee "$LOG_FILE"
fi
STATUS=\${PIPESTATUS[0]}
echo
if [ "$STATUS" -eq 0 ]; then
  echo "AgentShell ${action} completed. Quit and reopen Codex."
else
  echo "AgentShell ${action} needs attention. See: $LOG_FILE"
fi
read -r -p "Press Enter to close this window..." _
exit "$STATUS"
`;
}

function formatHelp() {
  return JSON.stringify({
    ok: true,
    usage: "node scripts/share-package.js [--out-dir <dir>] [--name <name>] [--zip]",
    defaultOutDir: DEFAULT_OUT_DIR,
    defaultName: DEFAULT_NAME,
    output: "Prints agentshell.share-package.v1 JSON."
  });
}

function trim(text = "") {
  return String(text).trim().slice(0, 2000);
}
