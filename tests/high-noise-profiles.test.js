import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  applyHighNoiseSafeDefaults,
  classifyHighNoiseCommand,
  listHighNoiseProfiles,
  summarizeHighNoiseOutput
} from "../src/core/high-noise-profiles.js";
import { GO_COMMAND_PROFILES } from "../src/core/go-command-profiles.js";
import { listEverydayProfiles } from "../src/core/everyday-command-profiles.js";

const cases = JSON.parse(fs.readFileSync("tests/fixtures/high-noise-profiles/cases.json", "utf8"));

test("classifies every supported high-noise command family", () => {
  assert.equal(listHighNoiseProfiles().length, 14 + GO_COMMAND_PROFILES.length + listEverydayProfiles().length);
  for (const fixture of cases) {
    assert.equal(classifyHighNoiseCommand(fixture.command)?.id, fixture.id, fixture.id);
  }
  assert.equal(classifyHighNoiseCommand("git status"), null);
  assert.equal(classifyHighNoiseCommand([]), null);
});

test("safe defaults are argv-only, idempotent, and preserve explicit user choices", () => {
  const planned = applyHighNoiseSafeDefaults(["docker", "logs", "--tail", "50", "api"]);
  assert.equal(planned.matched, true);
  assert.deepEqual(planned.argv, ["docker", "logs", "--tail", "50", "api"]);
  assert.deepEqual(planned.appliedDefaults, []);

  const terraform = applyHighNoiseSafeDefaults(["terraform", "plan", "-input=true"]);
  assert.equal(terraform.argv.includes("-input=false"), false);
  assert.equal(terraform.argv.includes("-no-color"), true);
  assert.equal(terraform.argv.includes("-detailed-exitcode"), false);

  const first = applyHighNoiseSafeDefaults(["mypy", "src"]);
  const second = applyHighNoiseSafeDefaults(first.argv, first.profile);
  assert.deepEqual(second.argv, first.argv);
  assert.deepEqual(second.appliedDefaults, []);
  assert.equal(applyHighNoiseSafeDefaults("git status").matched, false);
});

test("ruff defaults apply only to an unambiguous check command", () => {
  for (const argv of [["ruff"], ["ruff", "format", "."], ["ruff", "rule", "F401"],
    ["ruff", "version"], ["ruff", "--config", "check", "format", "."], ["ruff", "path/check"]]) {
    const result = applyHighNoiseSafeDefaults(argv);
    assert.equal(result.profile.id, "ruff");
    assert.deepEqual(result.argv, argv);
    assert.deepEqual(result.profile.safeDefaults, []);
  }
  assert.deepEqual(applyHighNoiseSafeDefaults(["ruff", "check", "."]).argv,
    ["ruff", "check", ".", "--output-format", "concise"]);
});

test("argument boundaries and informational invocations are never rewritten", () => {
  for (const fixture of cases) {
    const base = Array.isArray(fixture.command) ? fixture.command : fixture.command.split(" ");
    for (const suffix of [["--", "--color", "always", ""], ["--help"], ["--version"]]) {
      const argv = [...base, ...suffix];
      const result = applyHighNoiseSafeDefaults(argv);
      assert.deepEqual(result.argv, argv, fixture.id);
      assert.deepEqual(result.appliedDefaults, [], fixture.id);
    }
  }
  const cargo = ["cargo", "test", "--", "--exact", "test_name"];
  assert.deepEqual(applyHighNoiseSafeDefaults(cargo).argv, cargo);
});

test("explicit flags, aliases, values and empty arguments survive defaults", () => {
  const commands = [
    ["docker", "logs", "-n50", "api"],
    ["make", "--print-directory"],
    ["make", "-w"],
    ["cargo", "test", "--color=always", "--message-format=json"],
    ["dotnet", "test", "--nologo", "-vnormal"],
    ["mvn", "test", "-ntp", "--color=always"],
    ["mvn", "test", "-ntp", "-D", "style.color=always"],
    ["mvn", "test", "--no-transfer-progress", "-Dstyle.color=always"],
    ["gradle", "test", "--console=rich", "--warning-mode=all"],
    ["ruff", "check", "--output-format", "json"],
    ["mypy", "--pretty", "--color-output", "--hide-error-codes", ""]
  ];
  for (const argv of commands) assert.deepEqual(applyHighNoiseSafeDefaults(argv).argv, argv);
});

test("defaults do not alter terraform interaction, exit codes or kubectl timeouts", () => {
  assert.deepEqual(applyHighNoiseSafeDefaults(["terraform", "plan"]).argv,
    ["terraform", "plan", "-no-color"]);
  for (const action of ["get", "describe"]) {
    const argv = ["kubectl", action, "pods"];
    assert.deepEqual(applyHighNoiseSafeDefaults(argv).argv, argv);
  }
  assert.equal(applyHighNoiseSafeDefaults(["kubectl", "logs", "pod"]).argv.some(
    (arg) => arg.startsWith("--request-timeout")), false);
});

test("kubectl matches only the verb after known global option values", () => {
  for (const executable of ["kubectl", "oc", "/usr/bin/kubectl"]) {
    for (const action of ["logs", "get", "describe"]) {
      assert.equal(classifyHighNoiseCommand([executable, "--context", "get", "-n", "logs", action, "pod"])?.id,
        `kubectl-${action}`);
      assert.equal(classifyHighNoiseCommand([executable, "--namespace=prod", action, "pod"])?.id,
        `kubectl-${action}`);
      for (const args of [["delete", "pod", action], ["exec", "pod", "--", action],
        ["--context", action], ["--unknown", action], ["--", action], ["--namespace", "--", action]]) {
        const argv = [executable, ...args];
        assert.equal(classifyHighNoiseCommand(argv), null, JSON.stringify(argv));
        assert.deepEqual(applyHighNoiseSafeDefaults(argv).argv, argv);
      }
    }
  }
});

test("a supplied profile cannot rewrite an unrelated command", () => {
  const argv = ["git", "status"];
  const result = applyHighNoiseSafeDefaults(argv, "cargo-test");
  assert.equal(result.matched, false);
  assert.deepEqual(result.argv, argv);
  assert.equal(classifyHighNoiseCommand(["cargo", "path/test"]), null);
});

test("general risk metadata is conservative and cannot be mutated by callers", () => {
  for (const profile of listHighNoiseProfiles().filter((entry) => entry.family === "general")) {
    assert.deepEqual(profile.risk, { level: "high", mutatesWorkspace: true, network: true, interactive: true });
    profile.risk.level = "low";
    assert.equal(listHighNoiseProfiles().find((entry) => entry.id === profile.id).risk.level, "high");
  }
  for (const argv of [["make", "deploy"], ["mvn", "deploy"], ["gradle", "publish"],
    ["terraform", "plan", "-out=plan.bin"], ["ruff", "check", "--fix"], ["ruff", "format", "."]]) {
    assert.equal(classifyHighNoiseCommand(argv).risk.level, "high");
    assert.equal(applyHighNoiseSafeDefaults(argv).profile.risk.mutatesWorkspace, true);
  }
});

for (const fixture of cases) {
  test(`extracts bounded key failures for ${fixture.id}`, () => {
    const result = summarizeHighNoiseOutput(fixture.command, fixture.output, { exitCode: fixture.exitCode });
    assert.equal(result.profileId, fixture.id);
    assert.equal(result.status, "failed");
    assert.match(result.mainError, new RegExp(escapeRegex(fixture.message), "i"));
    assert.equal(result.failures.length <= 8, true);
    assert.equal(result.locations.length <= 8, true);
    assert.equal(result.failures.every((entry) => entry.message.length <= 240), true);
    assert.equal(result.suggestedNextActions.length, 1);
    if (fixture.file) {
      assert.ok(result.locations.some((entry) => entry.file === fixture.file && entry.line === fixture.line));
    }
  });
}

test("terraform plan exit 2 is a successful changed result", () => {
  const command = ["terraform", "plan", "-detailed-exitcode"];
  const result = summarizeHighNoiseOutput(command, "Plan: 2 to add, 0 to change, 0 to destroy.", { exitCode: 2 });
  assert.equal(result.status, "changed");
  assert.equal(result.mainError, null);
  const prepared = applyHighNoiseSafeDefaults(command);
  assert.deepEqual(prepared.profile.successExitCodes, [0, 2]);
  assert.equal(summarizeHighNoiseOutput(prepared.profile, "Plan: 2 to add.", { exitCode: 2 }).status, "changed");
  for (const input of ["terraform-plan", ["terraform", "plan"],
    ["terraform", "plan", "-detailed-exitcode=false"],
    ["terraform", "plan", "-detailed-exitcode", "-detailed-exitcode=false"],
    ["terraform", "plan", "--", "-detailed-exitcode"]]) {
    assert.equal(summarizeHighNoiseOutput(input, "Plan: 2 to add.", { exitCode: 2 }).status, "failed");
  }
  assert.deepEqual(classifyHighNoiseCommand(["terraform", "plan"]).successExitCodes, [0]);
  assert.deepEqual(listHighNoiseProfiles().find((entry) => entry.id === "terraform-plan").successExitCodes, [0]);
});

test("unknown exit status remains explicit instead of claiming success", () => {
  const result = summarizeHighNoiseOutput("docker-logs", "service ready");
  assert.equal(result.status, "unknown");
  assert.equal(result.exitCode, null);
});

test("captures both ends of oversized output and reports truncation", () => {
  const noise = "noise\n".repeat(100000);
  const result = summarizeHighNoiseOutput("mypy", {
    stdout: `src/first.py:1: error: first failure [name-defined]\n${noise}`,
    stderr: "src/last.py:2: error: last failure [return-value]\n"
  }, { exitCode: 1 });

  assert.equal(result.truncated, true);
  assert.ok(result.failures.some((entry) => entry.message.includes("first failure")));
  assert.ok(result.failures.some((entry) => entry.message.includes("last failure")));
});

test("deduplicates and caps repeated failures and locations", () => {
  const output = Array.from({ length: 20 }, (_, index) =>
    `src/file${index}.py:${index + 1}: error: failure ${index} [misc]`
  ).join("\n");
  const result = summarizeHighNoiseOutput("mypy", output, { exitCode: 1 });

  assert.equal(result.failures.length, 8);
  assert.equal(result.locations.length, 8);
  assert.equal(result.counts.detectedFailures, 20);
  assert.equal(result.truncated, true);
});

test("schema describes the bounded summary contract", () => {
  const schema = JSON.parse(fs.readFileSync("schemas/high-noise-profile-summary.schema.json", "utf8"));
  assert.equal(schema.title, "AgentShell High-noise Profile Summary");
  assert.equal(schema.properties.failures.maxItems, 8);
  assert.equal(schema.$defs.failure.properties.message.maxLength, 240);
  assert.deepEqual(schema.properties.status.enum, ["passed", "failed", "changed", "unknown"]);
  assert.equal(schema.properties.details.maxProperties, 8);
});

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
