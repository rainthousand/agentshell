import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { fix } from "../src/commands/fix.js";
import { readOperations } from "../src/core/store.js";

const cli = path.resolve("src/cli.js");

test("fix final acceptance executes the full suite without reading or writing result cache", (t) => {
  const dir = makeDemo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = fs.readFileSync(path.join(dir, "src", "user.js"), "utf8");
  fs.appendFileSync(path.join(dir, "test", "user.test.js"), "assert.equal(user.name, 'Grace');\n");
  const result = run(dir, ["fix", "test", "--compact"]);
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "failing");
  assert.equal(output.verification.cacheHit, false);
  assert.equal(output.verification.verificationMode, "full");
  assert.equal(output.rollback.status, "restored");
  assert.equal(output.rollback.revertedOperation, output.changeOperationId);
  assert.equal(output.rollbackCommand, null);
  assert.equal(fs.readFileSync(path.join(dir, "src", "user.js"), "utf8"), original);
  const status = JSON.parse(run(dir, ["run", "status", "--compact"]).stdout);
  assert.equal(status.summary.rollbackCommand, null);
  assert.equal(status.summary.nextBestAction, "agentshell diagnose test --compact");
  const next = JSON.parse(run(dir, ["run", "next"]).stdout);
  assert.equal(next.rollbackCommand, null);
  assert.equal(next.command, "agentshell diagnose test --compact");
  const cache = JSON.parse(fs.readFileSync(path.join(dir, ".agentshell", "test-result-cache.json"), "utf8"));
  assert.equal(cache.entries.length, 1, "only the initial diagnosis may write a failure cache");
});

test("failed final verification preserves a writer's edits on the repaired file", (t) => {
  const dir = makeDemo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.appendFileSync(path.join(dir, "test/user.test.js"), [
    "import fs from 'node:fs';",
    "fs.appendFileSync('src/user.js', '// concurrent user edit\\n');",
    "assert.fail('remaining failure');"
  ].join("\n"));
  const result = run(dir, ["fix", "test", "--compact"]);
  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "failing");
  assert.equal(output.rollback.status, "conflict");
  assert.equal(output.rollback.conflicts[0].code, "FIX_CONTENT_CONFLICT");
  assert.deepEqual(output.rollback.restoredFiles, []);
  assert.equal(output.rollbackCommand, null);
  assert.equal(Object.hasOwn(output, "nextBestAction"), false);
  assert.match(fs.readFileSync(path.join(dir, "src/user.js"), "utf8"), /concurrent user edit/);
  assert.match(fs.readFileSync(path.join(dir, "src/user.js"), "utf8"), /id: `user_/);
  assert.equal(JSON.parse(run(dir, ["run", "status", "--compact"]).stdout).summary.rollbackCommand, null);
});

test("CLI repair preserves CRLF outside and inside the diagnosed function", (t) => {
  const dir = makeDemo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "src/user.js");
  const prefix = "// unrelated prefix\r\n";
  const suffix = "// unrelated suffix\r\n";
  fs.writeFileSync(source, prefix + fs.readFileSync(source, "utf8").replaceAll("\n", "\r\n") + suffix);
  const result = run(dir, ["fix", "test", "--compact"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const repaired = fs.readFileSync(source, "utf8");
  assert.equal(repaired.startsWith(prefix), true);
  assert.equal(repaired.endsWith(suffix), true);
  assert.equal(/(?<!\r)\n/.test(repaired), false);
  assert.match(repaired, /id: `user_/);
});

test("final verification can append another change without fix undoing that operation", (t) => {
  const dir = makeDemo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = fs.readFileSync(path.join(dir, "src/user.js"), "utf8");
  const changeModule = pathToFileURL(path.resolve("src/commands/change.js")).href;
  const hashModule = pathToFileURL(path.resolve("src/core/hash.js")).href;
  fs.writeFileSync(path.join(dir, "src/other.js"), "before\n");
  fs.appendFileSync(path.join(dir, "test/user.test.js"), [
    "import fs from 'node:fs';",
    `const { change } = await import(${JSON.stringify(changeModule)});`,
    `const { sha256 } = await import(${JSON.stringify(hashModule)});`,
    "fs.writeFileSync('other-change.json', JSON.stringify({ edits: [{ file: 'src/other.js', expectedHash: sha256('before\\n'), range: { start: 1, end: 1 }, replacement: 'after' }] }));",
    "assert.equal((await change(process.cwd(), 'other-change.json')).ok, true);",
    "assert.fail('remaining failure');"
  ].join("\n"));
  const result = run(dir, ["fix", "test", "--compact"]);
  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.rollback.status, "restored");
  assert.equal(output.rollback.revertedOperation, output.changeOperationId);
  assert.equal(fs.readFileSync(path.join(dir, "src/user.js"), "utf8"), original);
  assert.equal(fs.readFileSync(path.join(dir, "src/other.js"), "utf8"), "after\n");
  const operations = readOperations(dir);
  const other = operations.find((operation) => operation.changedFiles?.includes("src/other.js"));
  assert.ok(other);
  assert.notEqual(other.id, output.changeOperationId);
  assert.equal(operations.some((operation) => operation.revertedOperation === other.id), false);
});

test("verification exceptions roll back only unchanged repair content", async (t) => {
  for (const concurrentEdit of [false, true]) {
    const dir = makeDemo();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const source = path.join(dir, "src/user.js");
    const original = fs.readFileSync(source, "utf8");
    const append = fs.appendFileSync;
    let thrown = false;
    const mock = t.mock.method(fs, "appendFileSync", (...args) => {
      if (!thrown && String(args[0]).endsWith("history.jsonl")
          && JSON.parse(String(args[1])).type === "verify"
          && fs.readFileSync(source, "utf8").includes("id: `user_")) {
        thrown = true;
        if (concurrentEdit) append(source, "// user edit before exception\n");
        throw new Error("injected final verification exception");
      }
      return append(...args);
    });
    const output = await fix(dir, "test", { compact: concurrentEdit });
    mock.mock.restore();
    assert.equal(thrown, true);
    assert.equal(output.ok, false);
    assert.equal(output.status, "failing");
    assert.equal(output.error.code, "FIX_TRANSACTION_FAILED");
    assert.equal(output.rollback.status, concurrentEdit ? "conflict" : "restored");
    assert.equal(output.rollback.revertedOperation, output.changeOperationId);
    assert.equal(output.rollbackCommand, null);
    if (concurrentEdit) {
      assert.match(fs.readFileSync(source, "utf8"), /user edit before exception/);
      assert.equal(output.verification, null);
    } else {
      assert.equal(fs.readFileSync(source, "utf8"), original);
      assert.equal(output.finalVerification, null);
    }
  }
});

test("fix test previews and applies a supported failing test fix", () => {
  const previewDir = makeDemo();
  const preview = run(previewDir, ["fix", "test", "--dry-run", "--compact"]);
  assert.equal(preview.status, 0);
  const previewOutput = JSON.parse(preview.stdout);
  assert.equal(previewOutput.ok, true);
  assert.equal(previewOutput.protocolVersion, "agentshell.fix.v1");
  assert.equal(previewOutput.compact, true);
  assert.equal(previewOutput.dryRun, true);
  assert.equal(Object.hasOwn(previewOutput, "policy"), false);
  assert.equal(previewOutput.status, "previewed");
  assert.equal(previewOutput.preview.strategy, "missing-object-property");
  assert.equal(previewOutput.verification, null);
  assert.equal(Object.hasOwn(previewOutput, "suggestion"), false);
  assert.match(fs.readFileSync(path.join(previewDir, "src", "user.js"), "utf8"), /name: input\.name/);

  const applyDir = makeDemo();
  const fixed = run(applyDir, ["fix", "test", "--compact"]);
  assert.equal(fixed.status, 0);
  const fixedOutput = JSON.parse(fixed.stdout);
  assert.equal(fixedOutput.ok, true);
  assert.equal(fixedOutput.protocolVersion, "agentshell.fix.v1");
  assert.equal(fixedOutput.compact, true);
  assert.equal(fixedOutput.dryRun, false);
  assert.equal(Object.hasOwn(fixedOutput, "policy"), false);
  assert.equal(fixedOutput.status, "passed");
  assert.equal(fixedOutput.verification.ok, true);
  assert.equal(fixedOutput.verification.cacheHit, false);
  assert.match(fixedOutput.verification.cacheKey, /^sha256:/);
  for (const key of ["fullCommand", "relatedTestFile", "relatedTestFileVerification"]) {
    assert.notEqual(fixedOutput.verification[key], null);
  }
  assert.equal(fixedOutput.target.file, "src/user.js");
  assert.deepEqual(fixedOutput.changedFiles, ["src/user.js"]);
  assert.match(fixedOutput.rollbackCommand, /^agentshell undo op_/);
  assert.match(fixedOutput.suggestedNextActions[0].command, /^agentshell undo op_/);
  assert.match(fs.readFileSync(path.join(applyDir, "src", "user.js"), "utf8"), /id: `user_\$\{input\.email\}`/);

  const status = run(applyDir, ["run", "status", "--compact"]);
  assert.equal(status.status, 0);
  const statusOutput = JSON.parse(status.stdout);
  assert.equal(statusOutput.summary.status, "passed");
  assert.equal(statusOutput.summary.commandCount, 1);
});

test("fix test policy modes select preview or apply behavior", () => {
  const safeDir = makeDemo();
  const safe = run(safeDir, ["fix", "test", "--safe", "--compact"]);
  assert.equal(safe.status, 0);
  const safeOutput = JSON.parse(safe.stdout);
  assert.equal(safeOutput.ok, true);
  assert.equal(safeOutput.policy, "safe");
  assert.equal(safeOutput.dryRun, true);
  assert.equal(safeOutput.status, "previewed");
  assert.equal(safeOutput.preview.strategy, "missing-object-property");
  assert.equal(safeOutput.verification, null);
  assert.match(safeOutput.suggestedNextActions[0].command, /--fast --compact/);
  assert.match(fs.readFileSync(path.join(safeDir, "src", "user.js"), "utf8"), /name: input\.name/);

  const fastDir = makeDemo();
  const fast = run(fastDir, ["fix", "test", "--fast", "--compact"]);
  assert.equal(fast.status, 0);
  const fastOutput = JSON.parse(fast.stdout);
  assert.equal(fastOutput.ok, true);
  assert.equal(fastOutput.policy, "fast");
  assert.equal(fastOutput.dryRun, false);
  assert.equal(fastOutput.status, "passed");
  assert.equal(fastOutput.verification.ok, true);
  assert.match(fs.readFileSync(path.join(fastDir, "src", "user.js"), "utf8"), /id: `user_\$\{input\.email\}`/);
});

test("fix test --profile reports one-command repair phase timing", () => {
  const dir = makeDemo();
  const result = run(dir, ["fix", "test", "--fast", "--compact", "--profile"]);
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, true);
  assert.equal(output.profile.totalMs >= 0, true);
  assert.equal(typeof output.profile.subprocessMs, "number");
  const phaseNames = output.profile.phases.map((phase) => phase.name);
  assert.ok(phaseNames.includes("diagnose-test"));
  assert.ok(phaseNames.includes("suggest-apply"));
  assert.ok(phaseNames.includes("verify-final"));
});

test("fix test rejects conflicting policy modes", () => {
  const dir = makeDemo();
  const result = run(dir, ["fix", "test", "--fast", "--safe", "--compact"]);
  assert.equal(result.status, 2);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.error.code, "INVALID_ARGUMENT");
  assert.match(output.error.message, /Choose one fix policy/);
});

test("fix test reports unsupportedReason when no safe automatic fix is available", () => {
  const dir = makeUnsupportedDemo();

  const fixed = run(dir, ["fix", "test", "--compact"]);
  assert.equal(fixed.status, 1);
  const fixedOutput = JSON.parse(fixed.stdout);
  assert.equal(fixedOutput.ok, false);
  assert.equal(fixedOutput.error.code, "FIX_SUGGESTION_UNAVAILABLE");
  assert.equal(fixedOutput.error.details.unsupportedReason, "unsupported-pattern");
  assert.equal(fixedOutput.error.details.suggestionError.code, "SUGGESTION_UNAVAILABLE");
  assert.equal(fixedOutput.error.details.suggestionError.details.unsupportedReason, "unsupported-pattern");
  assert.match(fixedOutput.error.suggestedNextActions[0].command, /change fill .* <fill\.json> --apply/);
});

function makeDemo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-fix-"));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
    name: "fix-demo",
    type: "module",
    scripts: {
      test: "node test/user.test.js"
    }
  }, null, 2));
  fs.writeFileSync(path.join(dir, "src", "user.js"), [
    "export function createUser(input) {",
    "  return {",
    "    name: input.name,",
    "    email: input.email",
    "  };",
    "}",
    ""
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "test", "user.test.js"), [
    "import assert from 'node:assert/strict';",
    "import { createUser } from '../src/user.js';",
    "const user = createUser({ name: 'Ada', email: 'ada@example.com' });",
    "assert.ok(user.id, 'Expected user.id to be present');",
    ""
  ].join("\n"));
  return dir;
}

function makeUnsupportedDemo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-fix-"));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
    name: "fix-unsupported-demo",
    type: "module",
    scripts: {
      test: "node test/math.test.js"
    }
  }, null, 2));
  fs.writeFileSync(path.join(dir, "src", "math.js"), [
    "export function total() {",
    "  return 2 + 2;",
    "}",
    ""
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "test", "math.test.js"), [
    "import assert from 'node:assert/strict';",
    "import { total } from '../src/math.js';",
    "assert.equal(total(), 5);",
    ""
  ].join("\n"));
  return dir;
}

function run(cwd, args) {
  return spawnSync("node", [cli, ...args], {
    cwd,
    encoding: "utf8"
  });
}
