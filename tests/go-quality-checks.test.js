import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { verify } from "../src/commands/verify.js";
import { runGoQuality } from "../src/core/go-quality.js";

const goAvailable = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;

for (const [flag, value] of [
  ["timedOut", true], ["cancelled", true], ["truncated", true],
  ["cleanupIncomplete", true], ["signal", "SIGTERM"], ["spawnError", "ENOENT"]
]) {
  test(`quality format stops batches on ${flag} despite zero exit`, async t => {
    const root = moduleFixture("format-lifecycle");
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (let index = 0; index < 101; index++) {
      fs.writeFileSync(path.join(root, `file${index}.go`), "package fixture\n");
    }
    let calls = 0;
    const output = await runGoQuality({ root, manifest: "go.mod" }, "format", {
      runShell: async () => {
        calls++;
        return { exitCode: 0, stdout: "partial unrecognizable diff", stderr: "", durationMs: 1,
          observedBytes: 100, capturedBytes: 20, [flag]: value };
      }
    });
    assert.equal(calls, 1);
    assert.equal(output.exitCode, 1);
    assert.equal(output[flag], value);
    assert.equal(output.observedBytes, 100);
    assert.equal(output.capturedBytes, 20);
  });

  for (const failureStep of [1, 2]) {
    test(`quality modules stops at step ${failureStep} on ${flag}`, async t => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-quality-lifecycle-"));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const modules = [moduleFixtureAt(root, "first"), moduleFixtureAt(root, "second")];
      const before = workspaceBytes(root);
      let calls = 0;
      let temporaryMod;
      const output = await runGoQuality({ root, manifest: "go.work", modules: modules.map(root => ({ root, valid: true })) }, "modules", {
        runShell: async command => {
          calls++;
          if (command.includes("-modfile=")) temporaryMod = command.match(/-modfile='([^']+)'/)[1];
          return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, observedBytes: 8, capturedBytes: 4,
            ...(calls === failureStep ? { [flag]: value } : {}) };
        }
      });
      assert.equal(calls, failureStep);
      assert.equal(output.exitCode, 1);
      assert.equal(output[flag], value);
      assert.equal(output.observedBytes, 8 * failureStep);
      assert.equal(output.capturedBytes, 4 * failureStep);
      assert.deepEqual(workspaceBytes(root), before);
      if (temporaryMod) assert.equal(fs.existsSync(path.dirname(temporaryMod)), false);
    });
  }
}

test("verify format reports gofmt differences without changing source bytes", { skip: !goAvailable }, async () => {
  const root = moduleFixture("format");
  const source = path.join(root, "main.go");
  fs.writeFileSync(source, "package main\n\nfunc main(){println(\"hello\")}\n");
  const before = fs.readFileSync(source);

  const output = await verify(root, "format", { run: false });

  assert.equal(output.ok, false);
  assert.equal(output.command, "gofmt -d <go files>");
  assert.match(output.summary.mainError, /gofmt differences/);
  assert.deepEqual(output.relatedFiles, ["main.go"]);
  assert.deepEqual(fs.readFileSync(source), before);
});

test("verify format accepts formatted Go files and leaves Node behavior unchanged", { skip: !goAvailable }, async () => {
  const root = moduleFixture("formatted");
  fs.writeFileSync(path.join(root, "main.go"), "package main\n\nfunc main() {\n\tprintln(\"hello\")\n}\n");

  const output = await verify(root, "format", { run: false });
  assert.equal(output.ok, true);
  assert.equal(output.summary.failedTests, 0);

  const nodeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-node-format-"));
  fs.writeFileSync(path.join(nodeRoot, "package.json"), JSON.stringify({ name: "node-format" }));
  const nodeOutput = await verify(nodeRoot, "format", { run: false });
  assert.equal(nodeOutput.ok, false);
  assert.equal(nodeOutput.error.code, "SCRIPT_NOT_FOUND");
});

test("verify modules detects tidy drift while preserving go.mod and go.sum bytes", { skip: !goAvailable }, async () => {
  const root = moduleFixture("tidy-drift");
  const dependency = path.join(root, "dependency");
  fs.mkdirSync(dependency);
  fs.writeFileSync(path.join(dependency, "go.mod"), "module example.com/dependency\n\ngo 1.22\n");
  fs.writeFileSync(path.join(dependency, "dep.go"), "package dependency\n");
  fs.appendFileSync(
    path.join(root, "go.mod"),
    "\nrequire example.com/dependency v0.0.0\n\nreplace example.com/dependency => ./dependency\n"
  );
  fs.writeFileSync(path.join(root, "main.go"), "package main\n\nfunc main() {}\n");
  fs.writeFileSync(path.join(root, "go.sum"), "");
  const before = workspaceBytes(root);

  const output = await verify(root, "modules", { run: false });

  assert.equal(output.ok, false);
  assert.equal(output.command, "go mod verify && go mod tidy -modfile=<temporary>");
  assert.match(output.summary.mainError, /module verification failed/);
  assert.ok(output.relatedFiles.includes("go.mod"), JSON.stringify(output, null, 2));
  assert.deepEqual(workspaceBytes(root), before);
  assert.deepEqual(findTidyArtifacts(root), []);
});

test("verify modules checks every valid go.work module without workspace mutation", { skip: !goAvailable }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-go-quality-work-"));
  fs.writeFileSync(path.join(root, "go.work"), "go 1.22\n\nuse (\n ./api\n ./worker\n)\n");
  const api = moduleFixtureAt(root, "api");
  const worker = moduleFixtureAt(root, "worker");
  fs.writeFileSync(path.join(api, "api.go"), "package api\n");
  fs.writeFileSync(path.join(worker, "worker.go"), "package worker\n");
  const before = workspaceBytes(root);

  const output = await verify(root, "modules", { run: false });

  assert.equal(output.ok, true, JSON.stringify(output, null, 2));
  assert.equal(output.summary.failedTests, 0);
  assert.deepEqual(workspaceBytes(root), before);
  assert.deepEqual(findTidyArtifacts(root), []);
});

test("verify modules surfaces malformed module metadata and preserves files", { skip: !goAvailable }, async () => {
  const root = moduleFixture("verify-failure");
  fs.writeFileSync(path.join(root, "go.sum"), "invalid checksum line\n");
  const before = workspaceBytes(root);

  const output = await verify(root, "modules", { run: false });

  assert.equal(output.ok, false);
  assert.ok(output.relatedFiles.includes("go.sum"));
  assert.deepEqual(workspaceBytes(root), before);
  assert.deepEqual(findTidyArtifacts(root), []);
});

test("quality batches share a deadline and report aggregate progress", async t => {
  const root = moduleFixture("budget");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let index = 0; index < 101; index++) fs.writeFileSync(path.join(root, `file${index}.go`), "package fixture\n");
  let calls = 0;
  const progress = [];
  const output = await runGoQuality({ root, manifest: "go.mod" }, "format", {
    timeoutMs: 100, onProgress: info => progress.push(info),
    runShell: async (_command, _cwd, options) => {
      calls++;
      assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 100);
      options.onProgress({ elapsedMs: 1, observedBytes: 10 });
      await new Promise(resolve => setTimeout(resolve, 120));
      return { exitCode: 0, stdout: "", stderr: "", durationMs: 120, observedBytes: 10, capturedBytes: 0 };
    }
  });
  assert.equal(calls, 1);
  assert.equal(output.timedOut, true);
  assert.equal(output.exitCode, 1);
  assert.equal(progress.length, 1);
  assert.equal(progress[0].observedBytes, 10);
});

function moduleFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `agentshell-go-quality-${name}-`));
  fs.writeFileSync(path.join(root, "go.mod"), `module example.com/${name}\n\ngo 1.22\n`);
  return root;
}

function moduleFixtureAt(root, relative) {
  const moduleRoot = path.join(root, relative);
  fs.mkdirSync(moduleRoot, { recursive: true });
  fs.writeFileSync(path.join(moduleRoot, "go.mod"), `module example.com/${relative}\n\ngo 1.22\n`);
  return moduleRoot;
}

function workspaceBytes(root) {
  const values = {};
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".agentshell") continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      if (entry.isFile()) values[path.relative(root, absolute)] = fs.readFileSync(absolute).toString("base64");
    }
  }
  return values;
}

function findTidyArtifacts(root) {
  const matches = [];
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      if (entry.isFile() && entry.name.startsWith(".agentshell-tidy-")) matches.push(absolute);
    }
  }
  return matches;
}
