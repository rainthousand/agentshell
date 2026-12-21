import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { readOperations } from "../src/core/store.js";
import { collectVerifiedSavingsContributions, aggregateVerifiedSavings } from "../src/core/verified-savings.js";

const verifyUrl = new URL("../src/commands/verify.js", import.meta.url);
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-verify-lifecycle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
  fs.writeFileSync(path.join(root, "check.cjs"), "console.log('ok');\n");
  return root;
}

async function fakeVerify(t, overrides = {}, quality = false) {
  const key = `verify-lifecycle-${Math.random()}`;
  t.after(() => delete globalThis[key]);
  const result = {
    exitCode: 0, stdout: "Error: example at check.cjs:1:1", stderr: "", durationMs: 10,
    timedOut: false, cancelled: false, signal: null, cleanupIncomplete: false,
    truncated: false, observedBytes: 40, capturedBytes: 40, outputLimitBytes: 1024,
    spawnError: null, ...overrides
  };
  let source = fs.readFileSync(verifyUrl, "utf8");
  const original = 'import { runShell } from "../core/run.js";';
  assert.ok(source.includes(original));
  source = source.replace(original, `const runShell = async (command, root, options) => {
    globalThis[${JSON.stringify(key)}] = options;
    options.onProgress?.({elapsedMs: 10000, observedBytes: 40});
    return ${JSON.stringify(result)};
  };`);
  if (quality) {
    source = source.replace('import { goQualityCommand, isGoQualityType, runGoQuality } from "../core/go-quality.js";',
      `import { goQualityCommand, isGoQualityType } from "../core/go-quality.js";
       const runGoQuality = async () => (${JSON.stringify(result)});`);
  }
  source = source.replace(/from "(\.\.?\/[^\"]+)"/g, (_, specifier) => `from ${JSON.stringify(new URL(specifier, verifyUrl).href)}`);
  const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  return { verify: module.verify, options: () => globalThis[key] };
}

test("quality metadata propagates lifecycle failures and aggregate timeout control", async t => {
  const root = fixture(t);
  fs.unlinkSync(path.join(root, "package.json"));
  fs.writeFileSync(path.join(root, "go.mod"), "module example.com/fake\n\ngo 1.22\n");
  for (const [flag, value] of [["timedOut", true], ["cancelled", true], ["truncated", true],
    ["cleanupIncomplete", true], ["signal", "SIGTERM"], ["spawnError", "ENOENT"]]) {
    const fake = await fakeVerify(t, { [flag]: value }, true);
    const output = await fake.verify(root, "format", { run: false });
    assert.equal(output.ok, false);
    assert.equal(output.cacheStored, false);
    assert.equal(output.execution.runner, "go-quality");
    assert.equal(output.execution.lifecycleControlled, true);
    assert.equal(output.execution.timeoutMs, 300000);
    assert.equal(output.execution[flag], value);
    assert.doesNotMatch(output.summary.mainError, /undefined/);
    const operation = readOperations(root).find(item => item.id === output.operationId);
    assert.equal(operation.cacheKey, null);
    assert.equal(operation.rawOutputChars, undefined);
    const explicit = await fake.verify(root, "format", { timeoutMs: 100 });
    assert.equal(explicit.execution.timeoutMs, 100);
  }
});

for (const [flag, value, message] of [
  ["timedOut", true, /timed out/],
  ["cancelled", true, /cancelled/],
  ["cleanupIncomplete", true, /cleanup incomplete/],
  ["truncated", true, /truncated/],
  ["signal", "SIGTERM", /SIGTERM/],
  ["spawnError", "ENOENT", /could not be started/]
]) {
  test(`${flag} cannot succeed, cache, or create savings evidence`, async t => {
    const root = fixture(t);
    const fake = await fakeVerify(t, { [flag]: value });
    const output = await fake.verify(root, "test", { timeoutMs: 50 });
    assert.equal(output.ok, false);
    assert.equal(output.cacheStored, false);
    assert.equal(output.execution[flag], value);
    assert.match(output.summary.mainError, message);
    const operations = readOperations(root);
    const operation = operations.find(item => item.id === output.operationId);
    assert.equal(operation.rawOutputChars, undefined);
    assert.equal(operation.rawEstimatedTokens, undefined);
    assert.equal(operation.cacheKey, null);
    assert.deepEqual(operation.execution, output.execution);
    const contributions = collectVerifiedSavingsContributions([{
      operations,
      events: [{ operationIds: [output.operationId], outputChars: 1 }]
    }]);
    assert.equal(contributions.time.length, 0);
    assert.equal(aggregateVerifiedSavings(contributions).allTime.contextTokens, 0);
    const failing = await fakeVerify(t, { exitCode: 1, [flag]: value });
    const again = await failing.verify(root, "test", { timeoutMs: 50 });
    assert.equal(again.cacheHit, false);
    assert.equal(again.cacheStored, false);
    const third = await failing.verify(root, "test", { timeoutMs: 50 });
    assert.equal(third.cacheHit, false);
    const baselineProbe = collectVerifiedSavingsContributions([{
      operations: [...readOperations(root), {
        type: "verify", id: "hypothetical-cache-hit", cacheHit: true,
        cacheKey: output.cacheKey, durationMs: 0, createdAt: "2099-01-01T00:00:00Z"
      }]
    }]);
    assert.equal(baselineProbe.time.length, 0);
  });
}

test("exhausted task budget returns timeout without spawning", async t => {
  const root = fixture(t);
  const fake = await fakeVerify(t);
  const output = await fake.verify(root, "test", { taskStartedAt: Date.now() - 1000, timeoutMs: 100 });
  assert.equal(output.ok, false);
  assert.equal(output.execution.timedOut, true);
  assert.equal(fake.options(), undefined);
  assert.equal(output.cacheStored, false);
});

test("shell options are forwarded and API progress is opt-in", async t => {
  const root = fixture(t);
  const fake = await fakeVerify(t);
  const output = await fake.verify(root, "test");
  assert.equal(output.ok, true);
  assert.ok(fake.options().timeoutMs > 0 && fake.options().timeoutMs <= 300000);
  assert.equal(fake.options().progressIntervalMs, 10000);
  assert.equal(fake.options().handleSignals, true);
  assert.equal(fake.options().onProgress, undefined);
  const progress = [];
  await fake.verify(root, "test", { timeoutMs: 123, progressIntervalMs: 45, handleSignals: false, onProgress: info => progress.push(info) });
  assert.ok(fake.options().timeoutMs > 0 && fake.options().timeoutMs <= 123);
  assert.equal(fake.options().progressIntervalMs, 45);
  assert.equal(fake.options().handleSignals, false);
  assert.equal(progress.length, 1);
  assert.ok(progress[0].elapsedMs >= 0);
  assert.equal(progress[0].observedBytes, 40);
});

test("API validates timeout before project discovery", async t => {
  const fake = await fakeVerify(t);
  for (const timeoutMs of [0, -1, 300001, 1.5, NaN, Infinity, "100"]) {
    const output = await fake.verify("/nonexistent/verify-lifecycle", "test", { timeoutMs });
    assert.equal(output.error.code, "INVALID_ARGUMENT");
  }
  assert.equal(fake.options(), undefined);
});

test("CLI rejects invalid timeout before running a script", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "check.cjs"), "require('fs').writeFileSync('ran', 'yes');\n");
  for (const args of [["0"], ["300001"], ["1.5"], ["1e3"], [""], ["12", "--timeout-ms", "13"]]) {
    const result = spawnSync(process.execPath, [cli, "verify", "test", "--timeout-ms", ...args], { cwd: root, encoding: "utf8", timeout: 15000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(JSON.parse(result.stdout).error.code, "INVALID_ARGUMENT");
    assert.equal(fs.existsSync(path.join(root, "ran")), false);
  }
});

test("CLI short timeout returns one final JSON response", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "check.cjs"), "setInterval(() => {}, 1000);\n");
  const result = spawnSync(process.execPath, [cli, "verify", "test", "--no-cache", "--timeout-ms=100", "--compact"], { cwd: root, encoding: "utf8", timeout: 15000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.execution.timedOut, true);
  assert.match(output.summary.mainError, /timed out/);
  assert.equal(output.cacheStored, false);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  test(`CLI cancellation preserves ${signal} status and private progress`, async t => {
    const root = fixture(t);
    fs.writeFileSync(path.join(root, "check.cjs"), "console.log('PRIVATE_LOG_CONTENT'); require('fs').writeFileSync('ready', 'yes'); setInterval(() => {}, 1000);\n");
    const child = spawn(process.execPath, [cli, "verify", "test", "--no-cache", "--timeout-ms", "20000"], {
      cwd: root, stdio: ["ignore", "pipe", "pipe"], timeout: 15000
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); });
    let stdout = "";
    let stderr = "";
    let sent = false;
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => {
      stderr += data;
      if (signal === "SIGINT" && stderr.includes("\n") && !sent) {
        sent = true;
        child.kill(signal);
      }
    });
    const timer = setInterval(() => {
      if (signal === "SIGTERM" && fs.existsSync(path.join(root, "ready")) && !sent) {
        sent = true;
        child.kill(signal);
      }
    }, 25);
    let status;
    try {
      status = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
    } finally {
      clearInterval(timer);
    }
    assert.equal(sent, true);
    assert.equal(status, signal === "SIGINT" ? 130 : 143, stderr);
    const output = JSON.parse(stdout);
    assert.equal(output.execution.cancelled, true);
    assert.equal(output.execution.signal, signal);
    assert.equal(output.ok, false);
    assert.equal(output.cacheStored, false);
    if (signal === "SIGINT") {
      const lines = stderr.trim().split("\n");
      assert.equal(lines.length, 1);
      assert.ok(lines[0].startsWith("AGENTSHELL_PROGRESS "));
      const progress = JSON.parse(lines[0].slice("AGENTSHELL_PROGRESS ".length));
      assert.deepEqual(Object.keys(progress).sort(), ["elapsedMs", "observedBytes"]);
      assert.ok(progress.elapsedMs >= 9000);
      assert.ok(progress.observedBytes > 0);
      assert.doesNotMatch(stderr, /PRIVATE_LOG_CONTENT|check\.cjs|node |agentshell-verify-lifecycle-/);
    }
  });
}
