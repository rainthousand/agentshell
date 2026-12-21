import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { evaluateRuns, PROTOCOL_VERSION, RUN_VERSION } from "../scripts/agent-task-paired-eval.js";

// Synthetic unit-test inputs are not evaluation evidence.
function run(arm, overrides = {}) {
  const metric = (value, definition, kind = "runtime-observation") => ({ value, definition, provenance: { kind, ref: `fixture:${arm}:${definition}` } });
  return { schemaVersion: RUN_VERSION, id: arm, pairId: "pair-1", arm,
    conditions: { model: "test-model", task: "task-digest", initialState: "tree-digest", permissions: "policy-digest", agentConfig: "config-digest", environment: "env-digest", verifier: "verifier-digest" },
    status: "completed", success: { value: true, provenance: { kind: "external-verifier", ref: `fixture:${arm}:verify` } },
    metrics: { actualTokens: metric(100, "input-plus-output-v1", "provider-usage"), wallTimeMs: metric(20, "task-start-to-final-v1"), toolRounds: metric(2, "assistant-tool-batches-v1") },
    provenance: { kind: "recorded-agent-run", ref: `fixture:${arm}` }, ...overrides };
}
const evaluate = runs => evaluateRuns({ schemaVersion: PROTOCOL_VERSION, runs });

test("explicit token/time studies preserve unknown tool rounds without weakening default gates", () => {
  const runs = [run("raw"), run("agentShell")];
  runs.forEach(value => { value.metrics.toolRounds = null; });
  const input = { schemaVersion: PROTOCOL_VERSION, runs };
  assert.equal(evaluateRuns(input).ok, false);
  const report = evaluateRuns(input, { requiredMetrics: ["actualTokens", "wallTimeMs"] });
  assert.equal(report.ok, true);
  assert.equal(report.summary.metrics.toolRounds.raw, null);
  assert.deepEqual(report.readiness.requiredMetrics, ["actualTokens", "wallTimeMs"]);
  assert.throws(() => evaluateRuns(input, { requiredMetrics: ["invented"] }), /requiredMetrics/);
});

test("paired evidence retains provenance and signed negative benefits", () => {
  const a = run("raw"), b = run("agentShell");
  b.metrics.actualTokens.value = 150;
  const report = evaluate([a, b]);
  assert.equal(report.ok, true);
  assert.equal(report.summary.metrics.actualTokens.saved, -50);
  assert.equal(report.summary.metrics.actualTokens.savedPercent, -50);
  assert.equal(report.summary.metrics.actualTokens.negativeBenefitPairs, 1);
  assert.deepEqual(report.runs[1].metrics.actualTokens.provenance, b.metrics.actualTokens.provenance);
});

test("missing usage stays unknown, zero baseline has unknown percentage", () => {
  const a = run("raw"), b = run("agentShell");
  a.metrics.actualTokens = null;
  a.metrics.toolRounds.value = 0;
  b.metrics.toolRounds.value = 1;
  const report = evaluate([a, b]);
  assert.equal(report.ok, false);
  assert.equal(report.summary.metrics.actualTokens.raw, null);
  assert.equal(report.summary.metrics.actualTokens.saved, null);
  assert.equal(report.summary.metrics.toolRounds.saved, -1);
  assert.equal(report.summary.metrics.toolRounds.savedPercent, null);
  assert.equal(report.summary.metrics.wallTimeMs.pairedCount, 1);
});

test("unmatched, partial and unknown outcomes cannot create savings", () => {
  for (const runs of [[run("raw")], [run("raw"), run("agentShell", { status: "partial", success: { value: null, provenance: null } })],
    [run("raw"), run("agentShell", { success: { value: null, provenance: null } })]]) {
    const report = evaluate(runs);
    assert.equal(report.ok, false);
    assert.equal(report.summary.metrics.actualTokens.saved, null);
    assert.equal(report.summary.success.rawRate, null);
  }
});

test("verified failed and timed-out runs prevent success-rate survivorship bias", () => {
  for (const status of ["failed", "partial"]) {
    const other = [run("raw"), run("agentShell")].map(r => {
      r.id += "-2"; r.pairId = "pair-2"; r.provenance.ref += "-2";
      return r;
    });
    other[1].status = status; other[1].success.value = false;
    const report = evaluate([run("raw"), run("agentShell"), ...other]);
    assert.equal(report.summary.attemptedRuns, 4);
    assert.equal(report.summary.attemptedPairs, 2);
    assert.equal(report.summary.matchedPairs, 2);
    assert.equal(report.summary.success.pairedCount, 2);
    assert.equal(report.summary.success.agentShellRate, 0.5);
    assert.equal(report.summary.metrics.actualTokens.pairedCount, 1);
    other[1].success = { value: null, provenance: null };
    const unknown = evaluate([run("raw"), run("agentShell"), ...other]);
    assert.equal(unknown.summary.unknownOutcomeRuns, 1);
    assert.equal(unknown.summary.success.unknownOutcomePairs, 1);
  }
});

test("completed unsuccessful runs count against success but not cost benefit", () => {
  const b = run("agentShell"); b.success.value = false;
  const report = evaluate([run("raw"), b]);
  assert.equal(report.summary.success.rawRate, 1);
  assert.equal(report.summary.success.agentShellRate, 0);
  assert.equal(report.summary.metrics.actualTokens.pairedCount, 0);
});

test("every condition must be known and identical", () => {
  for (const key of Object.keys(run("raw").conditions)) {
    for (const value of [null, "different"]) {
      const b = run("agentShell"); b.conditions[key] = value;
      const report = evaluate([run("raw"), b]);
      assert.equal(report.summary.matchedPairs, 0, key);
      assert.equal(report.summary.metrics.actualTokens.saved, null);
      assert.match(report.pairs[0].blockers[0], new RegExp(key));
    }
  }
});

test("metric definitions must match and same recording cannot pair with itself", () => {
  const b = run("agentShell"); b.metrics.actualTokens.definition = "output-only";
  assert.equal(evaluate([run("raw"), b]).pairs[0].metrics.actualTokens.reason, "definition-mismatch");
  b.provenance.ref = "fixture:raw";
  assert.throws(() => evaluate([run("raw"), b]), /duplicate-recording/);
});

test("reject malformed fields, estimated usage, raw replay, duplicates and unsafe numbers", () => {
  const mutations = [
    r => { r.metrics.actualTokens.value = -1; }, r => { r.metrics.toolRounds.value = 1.5; },
    r => { r.metrics.actualTokens.value = Number.MAX_SAFE_INTEGER + 1; },
    r => { r.metrics.actualTokens.provenance.kind = "estimate"; },
    r => { delete r.metrics.wallTimeMs; }, r => { delete r.conditions.model; },
    r => { r.messages = ["raw replay forbidden"]; }, r => { r.success.value = "true"; },
    r => { r.status = "partial"; }, r => { r.provenance = null; }, r => { r.arm = "other"; },
    r => { r.conditions = []; }, r => { r.metrics.actualTokens.provenance.ref = ""; }
  ];
  for (const mutate of mutations) { const r = run("raw"); mutate(r); assert.throws(() => evaluate([r]), /Invalid recorded-run/); }
  assert.throws(() => evaluate([run("raw"), run("raw")]), /duplicate-id/);
  assert.throws(() => evaluate([run("raw"), run("raw", { id: "other", provenance: { kind: "recorded-agent-run", ref: "other" } })]), /duplicate-pair-arm/);
  for (const bad of [null, [], {}, { schemaVersion: PROTOCOL_VERSION, runs: null }]) assert.throws(() => evaluateRuns(bad));
});

test("empty evidence and mixed coverage report denominators without manufactured zeros", () => {
  const empty = evaluate([]);
  assert.equal(empty.readiness.ready, false);
  assert.equal(empty.summary.success.rawRate, null);
  assert.match(empty.readiness.nextCommand, /--input recorded-agent-runs.json/);
  const report = evaluate([run("raw"), run("agentShell"), run("raw", { id: "extra", pairId: "extra", provenance: { kind: "recorded-agent-run", ref: "extra" } })]);
  assert.equal(report.summary.metrics.actualTokens.pairedCount, 1);
  assert.equal(report.summary.metrics.actualTokens.excludedPairs, 1);
});

test("different definitions across pairs do not silently aggregate", () => {
  const extra = [run("raw"), run("agentShell")].map(r => {
    r.id += "-2"; r.pairId = "pair-2"; r.provenance.ref += "-2";
    r.metrics.actualTokens.definition = "output-only";
    return r;
  });
  const report = evaluate([run("raw"), run("agentShell"), ...extra]);
  assert.equal(report.summary.metrics.actualTokens.aggregationBlocker, "mixed-definitions");
  assert.equal(report.summary.metrics.actualTokens.saved, null);
  assert.equal(report.summary.metrics.wallTimeMs.pairedCount, 2);
});

test("CLI imports summaries with digest, rejects malformed JSON without echo and never overwrites", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "paired-eval-test-"));
  const script = path.resolve(import.meta.dirname, "../scripts/agent-task-paired-eval.js");
  const cli = args => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  try {
    const input = path.join(dir, "runs.json"), output = path.join(dir, "report.json");
    fs.writeFileSync(input, JSON.stringify({ schemaVersion: PROTOCOL_VERSION, runs: [run("raw"), run("agentShell")] }));
    const result = cli(["--input", input, "--report", output]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).source.sha256, /^[a-f0-9]{64}$/);
    assert.equal(cli(["--input", input, "--report", output]).status, 2);
    assert.equal(cli(["--input", input, "--report", input]).status, 2);
    fs.writeFileSync(input, "secret raw session invalid JSON");
    const bad = cli(["--input", input]);
    assert.equal(bad.status, 2);
    assert.doesNotMatch(bad.stderr, /secret/);
    assert.equal(cli([]).status, 1);
    assert.equal(cli(["--input"]).status, 2);
    assert.equal(cli(["--unknown"]).status, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("CLI bounds oversized reads and rejects directories, FIFOs and private path errors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "paired-eval-bounds-"));
  const script = path.resolve(import.meta.dirname, "../scripts/agent-task-paired-eval.js");
  const cli = file => spawnSync(process.execPath, [script, "--input", file], { encoding: "utf8", timeout: 3000 });
  try {
    const oversized = path.join(dir, "oversized.json");
    const fd = fs.openSync(oversized, "w");
    try { fs.ftruncateSync(fd, 4 * 1024 * 1024 + 1); } finally { fs.closeSync(fd); }
    const large = cli(oversized);
    assert.equal(large.status, 2); assert.match(large.stderr, /input-too-large/);
    const directory = cli(dir);
    assert.equal(directory.status, 2); assert.match(directory.stderr, /input-not-regular-file/);
    const missing = cli(path.join(dir, "private-filename.json"));
    assert.equal(missing.status, 2); assert.doesNotMatch(missing.stderr, /private-filename|paired-eval-bounds/);
    if (process.platform !== "win32") {
      const fifo = path.join(dir, "input-fifo");
      const made = spawnSync("mkfifo", [fifo], { encoding: "utf8" });
      assert.equal(made.status, 0, made.stderr);
      const pipe = cli(fifo);
      assert.equal(pipe.error, undefined);
      assert.equal(pipe.status, 2); assert.match(pipe.stderr, /input-not-regular-file/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
