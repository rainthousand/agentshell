import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { HELP_COMMANDS, SCHEMA_NAMES, commandFamilySpecifiers, loadCommandFamilyModules } from "../src/core/command-registry.js";

test("command registry keeps unique help and schema entries", () => {
  assert.equal(new Set(HELP_COMMANDS).size, HELP_COMMANDS.length);
  assert.equal(new Set(SCHEMA_NAMES).size, SCHEMA_NAMES.length);
  assert.ok(HELP_COMMANDS.every((entry) => entry.startsWith("agentshell ")));
});

test("every registered schema exists", () => {
  for (const name of SCHEMA_NAMES) {
    assert.equal(fs.existsSync(path.join(process.cwd(), "schemas", `${name}.schema.json`)), true, name);
  }
});

test("dispatch loads only the selected subcommand while preserving family callers", async () => {
  const cases = {
    plugin: { status: "plugin-status", validate: "plugin-validate" },
    package: { scripts: "package-scripts", script: "package-script", deps: "package-deps" },
    test: { list: "test-list", command: "test-command" },
    errors: { "from-log": "errors-from-log", "from-command": "errors-from-command" },
    git: { status: "git-status", diff: "git-diff", log: "git-log", branch: "git-branch" },
    workspace: { guard: "workspace-guard", audit: "workspace-audit" },
    log: { get: "log", delta: "log-delta" },
    find: { file: "find-file", query: "find" },
    read: { batch: "read-batch", "file.js": "read" },
    verify: { go: "verify-go", changed: "verify-changed", test: "verify", cache: "verify", build: "verify" }
  };
  for (const [command, actions] of Object.entries(cases)) {
    for (const [action, module] of Object.entries(actions)) {
      assert.deepEqual(commandFamilySpecifiers(command, [action]), [module]);
      assert.ok(commandFamilySpecifiers(command).includes(module));
      assert.ok(Object.keys(await loadCommandFamilyModules(command, [action])).length > 0);
    }
  }
  assert.deepEqual(commandFamilySpecifiers("plugin", []), ["plugin-status"]);
  assert.deepEqual(commandFamilySpecifiers("doctor", []), ["doctor", "setup-codex"]);
  assert.deepEqual(commandFamilySpecifiers("entry", []), ["start"]);
});

test("unknown and inherited command names never resolve to module loaders", async () => {
  for (const name of ["unknown-command", "constructor", "__proto__", "toString"]) {
    assert.deepEqual(commandFamilySpecifiers(name), []);
    assert.deepEqual(await loadCommandFamilyModules(name, []), {});
    assert.deepEqual(commandFamilySpecifiers("git", [name]), []);
  }
});
