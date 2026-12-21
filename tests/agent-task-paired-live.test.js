import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { approvedRuntime, createCollector, inspectSource, runLive, runProcess } from "../scripts/agent-task-paired-live.js";

test("collector keeps provider counters separate and model/tool rounds unknown", () => {
  const c = createCollector();
  c.accept(JSON.stringify({ type: "thread.started", model: "not-authoritative" }));
  c.accept(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5, reasoning_output_tokens: 3 } }));
  c.accept("invalid");
  assert.equal(c.result.actualModel, null);
  assert.equal(c.result.providerCounters.input_tokens, 100);
  assert.equal(c.result.providerCounters.cache_write_input_tokens, null);
  assert.equal(c.result.invalidJsonLines, 1);
});

test("source bounds reject symlinks and freeze byte changes", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paired-source-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin/agentshell"), "fixture");
  const hash = inspectSource(root).sha256;
  fs.writeFileSync(path.join(root, "bin/agentshell"), "changed");
  assert.notEqual(inspectSource(root).sha256, hash);
  fs.symlinkSync("agentshell", path.join(root, "bin/link"));
  assert.throws(() => inspectSource(root), /symlink/);
});

test("approval prevents execution and unknown metadata stops serial probe", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paired-probe-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin/agentshell"), "fixture");
  const sha256 = inspectSource(root).sha256;
  let calls = 0;
  const options = { source: root, sha256, cli: process.execPath, execute: async (_cli, args, { cwd }) => {
    calls++;
    assert.ok(!args.includes("--model"));
    assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, "package.json"))).scripts.test, "node verify.cjs");
    fs.writeFileSync(path.join(cwd, "status.txt"), "ready\n");
    return { actualModel: null, providerCounters: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 8 }, completed: true, exitCode: 0, failure: null, wallTimeMs: 1 };
  } };
  await assert.rejects(runLive(options), /approval/);
  assert.equal(calls, 0);
  const report = await runLive({ ...options, approved: true, pairs: 3 });
  assert.equal(calls, 1);
  assert.equal(report.ok, false);
  assert.equal(report.liveReadiness.pairedExecutionReady, false);
  assert.equal(report.liveReadiness.completedPairs, 0);
  assert.equal(report.runs[0].metrics.actualTokens.value, 12);
  assert.equal(report.runs[0].metrics.toolRounds, null);
  assert.equal(report.summary.metrics.actualTokens.pairedCount, 0);
});

test("deadline and output cap return bounded summaries without transcripts", async () => {
  const deadline = await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], { cwd: os.tmpdir(), prompt: "", timeoutMs: 30 });
  assert.equal(deadline.failure, "deadline");
  assert.ok(deadline.wallTimeMs < 2000);
  const output = await runProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(3*1024*1024));setInterval(()=>{},1000)"], { cwd: os.tmpdir(), prompt: "", timeoutMs: 10000 });
  assert.ok(["line-limit", "output-limit"].includes(output.failure));
  assert.ok(output.wallTimeMs < 3000);
  assert.equal(Object.hasOwn(output, "stdout"), false);
});

test("diagnostics retain only fixed categories, event counts and relative stages", async () => {
  const c = createCollector(() => 7);
  for (const value of [null, [], "private", 42]) c.accept(JSON.stringify(value));
  c.accept(JSON.stringify({ type: "secret-token", message: "private" }));
  c.accept(JSON.stringify({ type: "turn.failed", error: { message: "401 private credential" } }));
  assert.equal(c.result.invalidJsonLines, 4);
  assert.equal(c.result.diagnostics.eventCounts.other, 1);
  assert.equal(c.result.diagnostics.firstStageMs["turn.failed"], 7);
  assert.equal(c.result.diagnostics.errorCategories.authentication, 1);
  assert.doesNotMatch(JSON.stringify(c.result), /private|secret-token|credential/);
  const result = await runProcess(process.execPath, ["-e", "process.stderr.write('proxy connection private credential');process.stdout.write('null\\n{bad\\n')"], { cwd: os.tmpdir(), prompt: "", cleanupGraceMs: 10 });
  assert.equal(result.diagnostics.errorCategories.transport, 1);
  assert.equal(result.invalidJsonLines, 2);
  assert.doesNotMatch(JSON.stringify(result), /private|credential/);
});

test("process bounds and missing executables settle without leaking error text", async () => {
  assert.throws(() => runProcess(process.execPath, [], { timeoutMs: NaN }), /bounds/);
  const result = await runProcess("/nonexistent/private-executable", [], { cwd: os.tmpdir(), prompt: "", timeoutMs: 1000, cleanupGraceMs: 10 });
  assert.equal(result.failure, "spawn-failed");
  assert.doesNotMatch(JSON.stringify(result), /private-executable/);
});

test("runtime equivalence requires approval and excludes context config keys", () => {
  const runtime = { approved: true, contextExcluded: true, nonsecretConfigSha256: "a".repeat(64), environment: { PATH: "/approved/bin", NO_PROXY: "private" }, overrides: { model: "declared-only", model_provider: "openai" } };
  const result = approvedRuntime(runtime);
  assert.equal(result.environment.NO_PROXY, "private");
  assert.equal(result.evidence.equivalenceVerified, true);
  assert.doesNotMatch(JSON.stringify(result.evidence), /private|declared-only/);
  assert.throws(() => approvedRuntime({ ...runtime, approved: false }), /approval|approved/);
  assert.throws(() => approvedRuntime({ ...runtime, overrides: { instructions: "private" } }), /not-allowed/);
  assert.throws(() => approvedRuntime({ ...runtime, loadCuratedConfig: true }), /isolated/);
  const curated = approvedRuntime({ ...runtime, loadCuratedConfig: true, environment: { HOME: "/isolated/home", CODEX_HOME: "/isolated/codex" } });
  assert.equal(curated.ignoreUserConfig, false);
});

test("resolved thread transport pairs without claiming provider actual model", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paired-resolved-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin/agentshell"), "fixture");
  const runtime = { approved: true, contextExcluded: true, nonsecretConfigSha256: "a".repeat(64), environment: { PATH: "/approved/bin" }, overrides: { model_provider: "openai" } };
  let calls = 0;
  const options = { source: root, sha256: inspectSource(root).sha256, approved: true, runtime, modelEvidence: "server-resolved-config", cli: process.execPath, execute: async (_cli, args, options) => {
    calls++;
    assert.equal(options.runtimeEnvironment.PATH, "/approved/bin");
    const noise = fs.readdirSync(path.join(options.cwd, "fixtures"));
    assert.equal(noise.length, 16);
    assert.equal(JSON.parse(fs.readFileSync(path.join(options.cwd, "fixtures", noise[0]))).length, 64);
    assert.ok(args.includes('model_provider="openai"'));
    fs.writeFileSync(path.join(options.cwd, "status.txt"), "ready\n");
    assert.equal(spawnSync(process.execPath, ["verify.cjs"], { cwd: options.cwd }).status, 0);
    return { actualModel: null, resolvedModel: "server-model", effectiveSettings: { model: "server-model", modelProvider: "openai", reasoningEffort: "xhigh", serviceTier: null }, completedCommandItems: 1, testInvocations: 1, successfulTestInvocations: 1, successfulAgentShellTestInvocations: 1, agentShellCommandItems: calls % 2 === 0 ? 1 : 0, completed: true, exitCode: 0, wallTimeMs: 1 };
  } };
  const report = await runLive(options);
  assert.equal(calls, 2);
  assert.equal(report.runs[0].conditions.model, "server-resolved-config:server-model");
  assert.equal(report.observations[0].actualModel, null);
  assert.equal(report.observations[0].verifierPassed, true);
  assert.equal(report.liveReadiness.pairedExecutionReady, true);
  const rejected = await runLive({ ...options, execute: async (...args) => ({ ...await options.execute(...args), rerouted: true }) });
  assert.match(rejected.orchestrationBlockers[0], /mismatch-or-reroute/);
  const unknown = await runLive({ ...options, execute: async (...args) => ({ ...await options.execute(...args), completedCommandItems: 0, agentShellCommandItems: 0 }) });
  assert.match(unknown.orchestrationBlockers[0], /adherence-unknown/);
  const tampered = await runLive({ ...options, execute: async (...args) => {
    const result = await options.execute(...args);
    fs.writeFileSync(path.join(args[2].cwd, "verify.cjs"), "");
    return { ...result, agentShellCommandItems: 0 };
  } });
  assert.equal(tampered.runs[0].success.value, false);
});
