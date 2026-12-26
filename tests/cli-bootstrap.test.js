import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const packageVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function run(...args) {
  return spawnSync(process.execPath, ["src/cli.js", ...args], {
    cwd: process.cwd(),
    encoding: "utf8"
  });
}

test("lightweight bootstrap preserves version, help, and manual contracts", () => {
  const version = run("--version");
  const help = run("--help");
  const manual = run("manual");

  assert.equal(version.status, 0, version.stderr);
  assert.equal(help.status, 0, help.stderr);
  assert.equal(manual.status, 0, manual.stderr);
  assert.equal(JSON.parse(version.stdout).protocolVersion, "agentshell.version.v1");
  assert.ok(JSON.parse(help.stdout).commands.includes("agentshell start [--compact] [--profile]"));
  assert.equal(JSON.parse(manual.stdout).protocolVersion, "agentshell.manual.v1");
  for (const result of [version, help, manual, run("-v"), run("version"), run("manual", "--full"), run("manual", "--topic", "reference")]) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).version, packageVersion);
  }
});

test("bootstrap defers the full runtime and still dispatches project commands", () => {
  const source = fs.readFileSync("src/cli.js", "utf8");
  const pwd = run("pwd", "--compact");

  assert.match(source, /await import\("\.\/cli-runtime\.js"\)/);
  assert.doesNotMatch(source, /^import .*cli-runtime/m);
  assert.equal(pwd.status, 0, pwd.stderr);
  assert.equal(JSON.parse(pwd.stdout).protocolVersion, "agentshell.pwd.v1");
});

test("runtime avoids unrelated command modules on read and invalid subcommands", () => {
  for (const args of [["read", "package.json", "--head", "1"], ["plugin", "invalid-action"]]) {
    const result = spawnSync(process.execPath, ["src/cli.js", ...args], {
      cwd: process.cwd(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, NODE_DEBUG: "esm", AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1" }
    });
    assert.equal(result.status, args[0] === "read" ? 0 : 2, result.stdout);
    assert.doesNotMatch(result.stderr, /Translating StandardModule .*\/(support-bundle|read-batch|plugin-validate|plugin-status|dashboard-snapshot|adaptive-coverage|verified-savings-ledger)\.js/);
    if (args[0] === "read") {
      assert.match(result.stderr, /Translating StandardModule .*\/commands\/read\.js/);
    } else {
      assert.equal(JSON.parse(result.stdout).error.code, "INVALID_ARGUMENT");
    }
  }
});

test("support export still loads its deferred implementation", () => {
  const result = run("support", "export", "--dry-run");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).protocolVersion, "agentshell.support-bundle.v1");
});

test("inherited object names receive the unknown-command contract", () => {
  for (const name of ["constructor", "__proto__", "toString"]) {
    const result = run(name);
    assert.equal(result.status, 2, result.stdout);
    assert.equal(JSON.parse(result.stdout).error.code, "UNKNOWN_COMMAND");
  }
});
