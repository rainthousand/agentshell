import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runBoundedProcess } from "../src/core/bounded-process.js";
import {
  categorizeSessionAudit, distribution, inspectCommandResult, parseOptions,
  responseHasExactLine, runTaskBenefitEvaluation, summarizePairs
} from "../scripts/task-benefit-evaluator.js";

const script = path.resolve("scripts/task-benefit-evaluator.js");
const execution = (overrides = {}) => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false, truncated: false, signal: null, ...overrides });
const metrics = (tokens, wallTimeMs, calls = 2, followUpReads = 0) => ({ estimatedOutputTokens: tokens, outputChars: tokens * 4, wallTimeMs, toolCalls: calls, rounds: calls, followUpReads, logFollowUpReads: followUpReads });
const pair = (raw, agentShell, valid = true) => ({ valid, raw: { metrics: raw }, agentShell: { metrics: agentShell } });

test("options bound repetitions, time, output and scenario selection", () => {
  const options = parseOptions(["--repetitions", "1", "--scenario", "tiny-output,failure-log-followup", "--max-output-bytes", "4096"]);
  assert.equal(options.repetitions, 1);
  assert.equal(options.maxOutputBytes, 4096);
  assert.deepEqual(options.scenarios, ["tiny-output", "failure-log-followup"]);
  assert.equal(parseOptions([]).scenarios.length, 4);
  for (const args of [
    ["--repetitions", "0"], ["--repetitions", "51"], ["--repetitions", "1.5"],
    ["--timeout-ms", "60001"], ["--max-output-bytes", "255"],
    ["--max-output-bytes", "4194305"], ["--scenario", "unknown"],
    ["--scenario", "tiny-output,tiny-output"], ["--repetitions"],
    ["--repetitions", "1", "--repetitions", "2"], ["--command", "curl"]
  ]) assert.throws(() => parseOptions(args), /invalid-/);
});

test("quantiles use the median and nearest-rank p95, with explicit empty values", () => {
  assert.deepEqual(distribution([]), { count: 0, total: 0, p50: null, p95: null });
  assert.deepEqual(distribution([20, 1, 10, 2]), { count: 4, total: 33, p50: 6, p95: 20 });
  assert.equal(distribution(Array.from({ length: 20 }, (_, i) => i + 1)).p95, 19);
});

test("benefit excludes invalid pairs, counts negative pairs and charges follow-up reads", () => {
  const summary = summarizePairs([
    pair(metrics(100, 10), metrics(40, 20, 3, 1)),
    pair(metrics(10, 20), metrics(30, 10)),
    pair(metrics(10, 5), metrics(10, 5)),
    pair(metrics(9999, 1), metrics(1, 100), false)
  ]);
  assert.equal(summary.attemptedPairs, 4);
  assert.equal(summary.eligiblePairs, 3);
  assert.equal(summary.invalidPairs, 1);
  assert.equal(summary.estimatedOutputTokensSaved, 40);
  assert.equal(summary.raw.estimatedOutputTokens.total, 120);
  assert.equal(summary.agentShell.estimatedOutputTokens.total, 80);
  assert.deepEqual(summary.negativeBenefit.outputTokens, { count: 1, denominator: 3, rate: 0.333 });
  assert.equal(summary.negativeBenefit.wallTime.count, 1);
  assert.equal(summary.negativeBenefit.toolCalls.count, 1);
  assert.equal(summary.agentShell.followUpReads.total, 1);
  assert.equal(summary.agentShell.rounds.total, 7);
  assert.equal(summary.pairedWallTimeSavedMs.total, 0);
  const empty = summarizePairs([pair(metrics(1, 1), metrics(0, 0), false)]);
  assert.equal(empty.negativeBenefit.outputTokens.rate, null);
  assert.equal(empty.estimatedOutputTokensSaved, null);
  assert.equal(empty.outputTokenReductionPercent, null);
  assert.equal(summarizePairs([pair(metrics(0, 1), metrics(1, 1))]).outputTokenReductionPercent, null);
});

test("public CLI outcomes tolerate adaptive fields but reject incomplete or contradictory responses", () => {
  for (const value of [
    { ok: true, summary: { preview: "READY" } },
    { ok: true, exitCode: 0, output: { stdout: "READY\n" }, adaptive: { mode: "passthrough" } },
    { ok: false, exitCode: 1, summary: { mainError: "fixture failure" }, logRef: "log_fixture" }
  ]) {
    const expectedExitCode = value.ok ? 0 : 1;
    assert.deepEqual(inspectCommandResult(execution({ stdout: JSON.stringify(value), exitCode: expectedExitCode }), { json: true, expectedExitCode }), value);
  }
  for (const [result, code] of [
    [execution({ timedOut: true }), "command-timeout"],
    [execution({ truncated: true }), "output-limit-exceeded"],
    [execution({ spawnError: "ENOENT" }), "command-spawn-failed"],
    [execution({ signal: "SIGTERM" }), "command-signaled"],
    [execution({ exitCode: 7 }), "unexpected-exit-code"],
    [execution({ stdout: "not json" }), "invalid-cli-json"],
    [execution({ stdout: "[]" }), "invalid-cli-json"],
    [execution({ stdout: '{"ok":true,"exitCode":1}' }), "cli-outcome-mismatch"],
    [execution({ stdout: '{"ok":true,"truncated":true}' }), "cli-output-truncated"],
    [execution({ stdout: '{"ok":true,"truncated":{"value":true}}' }), "cli-output-truncated"],
    [execution({ stdout: '{"ok":false,"error":{"code":"BROKEN"}}', exitCode: 1 }), "cli-outcome-mismatch"]
  ]) assert.throws(() => inspectCommandResult(result, { json: true, expectedExitCode: result.exitCode === 1 ? 1 : 0 }), new RegExp(code));
});

test("tiny-output evidence matches an exact output line, not a success status or substring", () => {
  assert.equal(responseHasExactLine({ text: "READY\n" }, "READY"), true);
  assert.equal(responseHasExactLine({ text: "NOT_READY\n" }, "READY"), false);
  assert.equal(responseHasExactLine({ parsed: { ok: true, summary: { preview: "READY" } } }, "READY"), true);
  assert.equal(responseHasExactLine({ parsed: { ok: true, output: { stdout: "READY\n" } } }, "READY"), true);
  assert.equal(responseHasExactLine({ parsed: { ok: true, summary: { status: "passed" } } }, "READY"), false);
});

function auditFixture() {
  return {
    version: 2, unit: "tool-invocation-or-unparseable-exec-envelope",
    total: 10, covered: 5, uncovered: 2, unparseable: 3, files: 2,
    snapshot: { before: "2026-09-12T06:00:00Z" },
    families: [
      { family: "agentshell", count: 2, covered: 2, uncovered: 0 },
      { family: "sed", count: 3, covered: 3, uncovered: 0 },
      { family: "/private/secret-project", count: 2, covered: 0, uncovered: 2 }
    ],
    commands: ["curl https://private.example --header secret"], cwd: "/private/secret-project"
  };
}

test("aggregate audit distinguishes recognized use from capability and strips untrusted details", () => {
  const result = categorizeSessionAudit(auditFixture());
  assert.equal(result.observedRecognizedAgentShellInvocations, 2);
  assert.equal(result.otherCoveredInvocations, 3);
  assert.equal(result.uncoveredInvocations, 2);
  assert.equal(result.unparseableInvocations, 3);
  assert.equal(result.recognizedInvocationShare, 0.2);
  assert.deepEqual(result.rawSupportedCandidatesByFamily, [{ family: "sed", candidates: 3 }]);
  assert.equal(result.snapshot.before, "2026-09-12T06:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(result), /private|curl|secret-project/);
  for (const mutation of [
    { covered: 6 }, { total: -1 }, { version: 1 },
    { families: [{ family: "agentshell", count: 7, covered: 5, uncovered: 2 }] },
    { families: [...auditFixture().families, auditFixture().families[0]] }
  ]) assert.throws(() => categorizeSessionAudit({ ...auditFixture(), ...mutation }), /invalid-session-audit/);
});

test("failed workflow pairs retain charged output, remain ineligible, and clean isolated fixtures", async () => {
  const directories = [];
  const report = await runTaskBenefitEvaluation({ repetitions: 1, scenarios: ["tiny-output"] }, {
    runCommand: async (_argv, cwd, options) => {
      directories.push(cwd);
      assert.ok(cwd.startsWith(os.tmpdir()));
      assert.notEqual(options.env.HOME, os.homedir());
      assert.equal(options.env.NODE_OPTIONS, undefined);
      assert.notEqual(options.env.npm_config_userconfig, options.env.npm_config_globalconfig);
      return execution({ stdout: "one", stderr: "two", exitCode: 9 });
    }
  });
  assert.equal(report.ok, false);
  assert.equal(report.summary.eligiblePairs, 0);
  assert.equal(report.summary.negativeBenefit.outputTokens.rate, null);
  for (const arm of ["raw", "agentShell"]) {
    assert.equal(report.pairs[0][arm].failure, "unexpected-exit-code");
    assert.equal(report.pairs[0][arm].metrics.outputChars, 6);
    assert.equal(report.pairs[0][arm].metrics.estimatedOutputTokens, 2);
    assert.equal(report.pairs[0][arm].metrics.toolCalls, 1);
  }
  assert.ok(directories.every(directory => !fs.existsSync(directory)));
  assert.equal(report.methodology.modelAgentEndToEnd, false);
  assert.equal(report.configuration.workflowConcurrency, 1);
});

test("missing failure detail requires a validated log reference, never suggested command execution", async () => {
  const seen = [];
  const report = await runTaskBenefitEvaluation({ repetitions: 1, scenarios: ["failure-log-followup"] }, {
    runCommand: async (argv, _cwd, _options, { arm, step }) => {
      seen.push(argv);
      if (arm === "raw") return execution({ exitCode: 9 });
      if (step === "entry") return execution({ stdout: '{"ok":true}' });
      return execution({ exitCode: 1, stdout: JSON.stringify({ ok: false, exitCode: 1, logRef: "../../private", suggestedNextActions: [{ command: "DO_NOT_EXECUTE" }] }) });
    }
  });
  assert.equal(report.pairs[0].agentShell.failure, "required-evidence-without-log");
  assert.equal(report.pairs[0].agentShell.metrics.toolCalls, 2);
  assert.ok(seen.every(argv => !argv.includes("DO_NOT_EXECUTE") && !argv.includes("../../private")));
});

test("four-case isolated smoke compares exact semantic answers and all responses", { timeout: 90000 }, async t => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "task-benefit-path-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const locate = name => {
    const found = spawnSync("which", [name], { encoding: "utf8", timeout: 2000 });
    assert.equal(found.status, 0, `benchmark requires ${name}: ${found.stderr}`);
    return found.stdout.trim();
  };
  // Model a fresh runner without developer-installed tools on its PATH.
  for (const name of ["node", "npm", "cat", "sed", "sh", "git"]) {
    fs.symlinkSync(name === "node" ? process.execPath : locate(name), path.join(bin, name));
  }
  const runCommand = (argv, cwd, options) => runBoundedProcess(argv, cwd, {
    ...options, env: { ...options.env, PATH: bin }
  });
  const missing = await runTaskBenefitEvaluation({ repetitions: 1, scenarios: ["search-read-edit-verify"] }, { runCommand });
  assert.equal(missing.ok, false);
  assert.equal(missing.summary.eligiblePairs, 0);
  assert.equal(missing.pairs[0].raw.failure, "command-spawn-failed");
  assert.equal(missing.pairs[0].raw.events.at(-1).step, "search");
  fs.symlinkSync(locate("rg"), path.join(bin, "rg"));
  const report = await runTaskBenefitEvaluation({ repetitions: 1 }, { runCommand });
  assert.equal(report.pairs.length, 4);
  for (const sample of report.pairs) {
    assert.equal(sample.sameInitialSnapshot, true, sample.scenario);
    assert.equal(sample.sameFinalCorrectness, true, `${sample.scenario}: ${JSON.stringify({ raw: sample.raw.failure, agentShell: sample.agentShell.failure })}`);
    assert.equal(sample.raw.ok, true);
    assert.equal(sample.agentShell.ok, true);
    assert.deepEqual(sample.raw.oracle.answer, sample.agentShell.oracle.answer);
    assert.equal(sample.agentShell.oracle.answer.statusOutput, "READY\n");
    for (const arm of ["raw", "agentShell"]) {
      const result = sample[arm];
      assert.equal(result.metrics.estimatedOutputTokens, result.events.reduce((total, event) => total + event.estimatedOutputTokens, 0));
      assert.equal(result.metrics.outputChars, result.events.reduce((total, event) => total + event.outputChars, 0));
      assert.equal(result.metrics.rounds, result.events.length);
    }
  }
  const recovery = report.pairs.find(sample => sample.scenario === "failure-log-followup");
  assert.equal(recovery.raw.metrics.followUpReads, 2);
  assert.ok(recovery.agentShell.metrics.followUpReads >= 2);
  // Other authorized batches may change source while this focused test runs.
  assert.equal(report.ok, report.source.stable);
});

test("CLI reports bounded errors without leaking paths or overwriting an existing report", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-benefit-cli-test-"));
  try {
    const destination = path.join(directory, "existing.json");
    fs.writeFileSync(destination, "KEEP");
    const run = args => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 65536 });
    const invalid = run(["--command", "DO_NOT_EXECUTE"]);
    assert.equal(invalid.status, 1);
    assert.equal(JSON.parse(invalid.stdout).error, "invalid-options");
    const existing = run(["--report", destination]);
    assert.equal(existing.status, 1);
    assert.equal(JSON.parse(existing.stdout).error, "invalid-report-destination");
    assert.equal(fs.readFileSync(destination, "utf8"), "KEEP");
    assert.doesNotMatch(existing.stdout, new RegExp(directory));
    const missingAudit = run(["--session-audit", path.join(directory, "private-missing.json")]);
    assert.equal(missingAudit.status, 1);
    assert.equal(JSON.parse(missingAudit.stdout).error, "invalid-session-audit");
    assert.doesNotMatch(missingAudit.stdout, /private-missing/);
    const failedReport = path.join(directory, "failed.json");
    const failure = run(["--report", failedReport, "--session-audit", path.join(directory, "missing.json")]);
    assert.equal(failure.status, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(failedReport, "utf8")), JSON.parse(failure.stdout));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
