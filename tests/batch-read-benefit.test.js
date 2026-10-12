import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { compareAnswers, isolatedCliEnv, measureBatchReadBenefit } from "../scripts/batch-read-benefit.js";

test("CLI environment isolates home without disabling events or changing temp policy", () => {
  const inherited = {
    HOME: "/real-home", CODEX_HOME: "/real-codex", USERPROFILE: "/real-profile",
    PATH: "/bin", TMPDIR: "/tmp/unchanged", AGENTSHELL_HOME: "/not-canonical",
    AGENTSHELL_PACKAGE_ROOT: "/stale-plugin", AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1",
    AGENTSHELL_RUNTIME_DIR: "/shared-runtime", AGENTSHELL_TRACE_TIMING: "1",
    NODE_OPTIONS: "--require=/injected.js", NODE_PATH: "/shared-modules", NODE_DEBUG: "*",
    DEBUG: "*", DEBUG_COLORS: "1", VSCODE_INSPECTOR_OPTIONS: "inherited"
  };
  const env = isolatedCliEnv("/fixture", inherited);
  assert.equal(env.HOME, path.join("/fixture", ".isolated-home"));
  assert.equal(env.CODEX_HOME, path.join(env.HOME, ".codex"));
  assert.equal(env.USERPROFILE, env.HOME);
  assert.equal(env.PATH, inherited.PATH);
  assert.equal(env.TMPDIR, inherited.TMPDIR);
  assert.ok(!Object.keys(env).some((key) => /^(AGENTSHELL_|NODE_|DEBUG)/.test(key)));
  assert.equal(env.VSCODE_INSPECTOR_OPTIONS, undefined);
  assert.equal(inherited.AGENTSHELL_DASHBOARD_GLOBAL_SERVICE, "1");
});

test("source CLI batch benefit measures complete output and equivalent known locations", (t) => {
  const report = measureBatchReadBenefit();
  t.diagnostic(JSON.stringify(report.cases.map((item) => ({
    name: item.name, equivalent: item.comparison.equivalent,
    separateToolCalls: item.separate.toolCalls, batchToolCalls: item.batch.toolCalls,
    separateOutputBytes: item.separate.fullSerializedOutputBytes,
    batchOutputBytes: item.batch.fullSerializedOutputBytes
  }))));
  assert.equal(report.ok, true);
  assert.equal(report.recordedCliEvents, report.cases.reduce((sum, item) => sum + item.separate.toolCalls + item.batch.toolCalls, 0));
  for (const item of report.cases) {
    assert.equal(item.separate.toolCalls, item.locations.length);
    assert.equal(item.batch.toolCalls, 1);
    for (const side of [item.separate, item.batch]) {
      assert.equal(side.fullSerializedOutputBytes, side.stdoutBytes + side.stderrBytes);
      assert.equal(side.stdoutBytes, side.calls.reduce((sum, call) => sum + call.stdoutBytes, 0));
      assert.ok(side.fullSerializedOutputBytes > 0);
    }
    assert.equal(item.outputBytesSaved, item.separate.fullSerializedOutputBytes - item.batch.fullSerializedOutputBytes);
    assert.equal(item.batch.calls[0].exitCode, 0);
  }
  for (const name of ["complete", "partial", "failed"]) {
    const item = report.cases.find((entry) => entry.name === name);
    assert.equal(item.status, name);
    assert.equal(item.comparison.equivalent, true);
    assert.equal(item.equivalentToolCallsSaved, item.locations.length - 1);
  }
  const partial = report.cases.find((item) => item.name === "partial");
  assert.deepEqual(partial.separate.calls.map((call) => call.exitCode), [0, 1, 0]);
  const failed = report.cases.find((item) => item.name === "failed");
  assert.deepEqual(failed.separate.calls.map((call) => call.exitCode), [1, 1]);
  const different = report.cases.find((item) => item.name === "hash-scope-difference");
  assert.equal(different.comparison.equivalent, false);
  assert.equal(different.equivalentToolCallsSaved, 0);
  assert.deepEqual(different.hashScopes, { separate: ["full", "full"], batch: ["window", "full"] });
  assert.ok(different.comparison.differences.some((item) => item.field === "hashScope"));
  assert.ok(!different.comparison.differences.some((item) => item.field === "content"));
});

test("comparison detects changed answers, errors, order, and aggregate status", () => {
  const separate = [{ ok: true, content: "1 | alpha", hashScope: "full" }, { ok: false, error: { code: "FILE_NOT_FOUND", message: "missing" } }];
  const batch = { ok: true, status: "partial", results: separate.map((item, index) => ({ ...item, index })) };
  assert.equal(compareAnswers(batch, separate).equivalent, true);
  for (const [index, field, value] of [[0, "content", "1 | beta"], [0, "hashScope", "window"], [0, "hash", "different"], [1, "error", { code: "INVALID_RANGE", message: "missing" }], [1, "error", { code: "FILE_NOT_FOUND", message: "different" }], [0, "index", 1], [1, "ok", true]]) {
    const changed = structuredClone(batch);
    changed.results[index][field] = value;
    assert.equal(compareAnswers(changed, separate).equivalent, false);
  }
  assert.equal(compareAnswers({ ...batch, status: "complete" }, separate).equivalent, false);
  assert.equal(compareAnswers({ ...batch, results: [] }, separate).equivalent, false);
});

test("fixture is cleaned even when a CLI invocation fails", () => {
  let fixture;
  assert.throws(() => measureBatchReadBenefit({ invoke(args, root) {
    fixture = root;
    assert.ok(fs.existsSync(root));
    throw new Error("injected failure");
  } }), /injected failure/);
  assert.equal(fs.existsSync(fixture), false);
});
