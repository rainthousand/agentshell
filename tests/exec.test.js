import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { execCommand, parseExecCommandArgs } from "../src/commands/exec.js";
import { adaptiveExecOutput, measureExecOutput } from "../src/core/adaptive-exec-output.js";

test("exec accounting measures UTF-8 bytes separately from character estimates", () => {
  const execution = { stdout: "\u4e2d\n", stderr: "\u6587", truncated: false };
  const response = { ok: true, summary: { stdout: execution.stdout, stderr: execution.stderr } };
  const accounting = measureExecOutput(response, execution);
  assert.equal(accounting.capturedOutputBytes, 7);
  assert.equal(accounting.rawOutputBytes, 7);
  assert.equal(accounting.outputBytes, Buffer.byteLength(JSON.stringify(response, null, 2)) + 1);
  assert.equal(accounting.savedBytes, 7 - accounting.outputBytes);
  assert.ok(accounting.outputBytes > accounting.outputChars);
  for (const incomplete of [{ truncated: true }, { timedOut: true }, { spawnError: "failed" }, { signal: "SIGTERM" }]) {
    const result = measureExecOutput(response, { ...execution, ...incomplete });
    assert.equal(result.rawOutputBytes, null);
    assert.equal(result.savedBytes, null);
    assert.equal(result.capturedOutputBytes, 7);
  }
});
import { findCompactBudgetViolations } from "../src/core/compact-budget.js";
import { readEvents, readLog, readOperations } from "../src/core/store.js";

test("exec runs literal arguments without shell interpolation", async () => {
  const root = tempProject();
  const marker = path.join(root, "must-not-exist");
  const literal = `$HOME; touch ${marker}`;
  const result = await execCommand(root, ["--", process.execPath, "-e", "console.log(process.argv[1])", literal]);

  assert.equal(result.ok, true);
  assert.equal(result.command.shellInterpolation, false);
  assert.equal(result.command.argumentCount, 3);
  assert.match(result.summary.preview, /\$HOME; touch/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(JSON.stringify(result.command).includes(marker), false);
});

test("exec returns bounded file-line failure evidence and structured actions", async () => {
  const root = tempProject();
  const source = path.join(root, "src", "broken.js");
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source, "throw new Error('broken');\n");
  const script = `console.error('TypeError: broken\\n    at run (${source}:1:7)'); process.exit(9)`;
  const result = await execCommand(root, ["--", process.execPath, "-e", script]);

  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 9);
  assert.equal(result.summary.status, "failed");
  assert.equal(result.evidence[0].file, "src/broken.js");
  assert.equal(result.evidence[0].line, 1);
  assert.match(result.suggestedNextActions[0].command, /agentshell read src\/broken\.js --lines 1:1/);
  assert.match(result.suggestedNextActions.at(-1).command, new RegExp(result.logRef));
});

test("exec caps captured output and stores only the bounded log", async () => {
  const root = tempProject();
  const result = await execCommand(
    root,
    ["--", process.execPath, "-e", "process.stdout.write('x'.repeat(20000)); process.stderr.write('y'.repeat(20000))"],
    { maxOutputBytes: 1024 }
  );
  const log = readLog(root, result.logRef);

  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.summary.outputLimitBytes, 1024);
  assert.ok(result.summary.observedBytes >= 40000);
  assert.ok(Buffer.byteLength(log.stdout + log.stderr, "utf8") <= 1024);
  assert.ok((result.summary.preview || "").length <= 900);
});

test("exec terminates a timed-out process and returns a narrower next action", async () => {
  const root = tempProject();
  const result = await execCommand(
    root,
    ["--", process.execPath, "-e", "setInterval(() => {}, 1000)"],
    { timeoutMs: 40 }
  );

  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 124);
  assert.equal(result.timedOut, true);
  assert.equal(result.summary.status, "timeout");
  assert.ok(result.suggestedNextActions.some((action) => action.reason.includes("timeout")));
});

test("exec redacts common secrets from compact output and local logs", async () => {
  const root = tempProject();
  const script = "console.log('authorization: Bearer abc123'); console.error('API_KEY=super-secret')";
  const result = await execCommand(root, ["--", process.execPath, "-e", script]);
  const serialized = JSON.stringify({ result, log: readLog(root, result.logRef) });

  assert.equal(result.privacy.commandArgumentsReturned, false);
  assert.equal(result.privacy.environmentReturned, false);
  assert.equal(result.privacy.rawOutputInline, false);
  assert.equal(result.privacy.commonSecretsRedacted, true);
  assert.equal(serialized.includes("abc123"), false);
  assert.equal(serialized.includes("super-secret"), false);
  assert.match(serialized, /REDACTED/);
});

test("exec reports missing executable and invalid separators without throwing", async () => {
  const root = tempProject();
  const invalid = parseExecCommandArgs([process.execPath, "-v"]);
  const missing = await execCommand(root, ["--", `missing-executable-${Date.now()}`]);

  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_ARGUMENT");
  assert.equal(missing.ok, false);
  assert.equal(missing.exitCode, 127);
  assert.ok(missing.summary.headline.includes("exit code 127"));
});

test("exec applies a matching high-noise profile and accepts its semantic success code", async () => {
  const root = tempProject();
  const terraform = path.join(root, "terraform");
  fs.writeFileSync(terraform, "#!/usr/bin/env node\nconsole.log('Plan: 1 to add, 0 to change, 0 to destroy');\nprocess.exit(2);\n");
  fs.chmodSync(terraform, 0o755);

  const result = await execCommand(root, ["--", terraform, "plan", "-detailed-exitcode"]);

  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 2);
  assert.equal(result.profile.id, "terraform-plan");
  assert.deepEqual(result.profile.appliedDefaults, [["-no-color"]]);
  assert.equal(result.highNoiseSummary.status, "changed");
});

test("exec returns structured Go details without inlining environment values", async () => {
  const root = tempProject();
  const go = path.join(root, "go");
  fs.writeFileSync(go, "#!/usr/bin/env node\nconsole.log('GOMOD=/private/customer/go.mod');\n");
  fs.chmodSync(go, 0o755);

  const result = await execCommand(root, ["--", go, "env", "GOMOD"]);

  assert.equal(result.ok, true);
  assert.equal(result.profile.id, "go-env");
  assert.equal(result.profile.family, "go");
  assert.equal(result.summary.preview, null);
  assert.deepEqual(result.highNoiseSummary.details.environmentKeys, ["GOMOD"]);
  assert.equal(JSON.stringify(result.highNoiseSummary).includes("/private/customer"), false);
});

test("exec schema defines bounded compact and privacy contracts", () => {
  const schema = JSON.parse(fs.readFileSync("schemas/exec.schema.json", "utf8"));
  const success = schema.oneOf[0];

  assert.equal(success.properties.protocolVersion.const, "agentshell.exec.v1");
  assert.equal(success.properties.summary.properties.preview.maxLength, 900);
  assert.equal(success.properties.evidence.maxItems, 5);
  assert.equal(schema.$defs.privacy.properties.shellInterpolation.const, false);
  assert.equal(schema.$defs.privacy.properties.commandArgumentsReturned.const, false);
  assert.deepEqual(schema.$defs.risk.required, ["level", "mutatesWorkspace", "network", "interactive"]);
  assert.ok(success.properties.profile.oneOf[0].properties.family.enum.includes("everyday"));
  assert.equal(schema.$defs.tiny.properties.mode.const, "tiny");
  assert.equal(schema.$defs.tiny.properties.summary.properties.stdout.maxLength, 512);
  assert.equal(schema.$defs.tiny.properties.truncated.const, false);
});

test("compact exec adapts empty and scalar output without positive savings claims", async (t) => {
  const root = tempProject(t);
  for (const stdout of ["", "true\n", "2\n", "null\n", " 2\r\n"]) {
    const result = await execCommand(root, ["--compact", "--", process.execPath, "-e", `process.stdout.write(${JSON.stringify(stdout)})`]);
    assert.equal(result.mode, "tiny");
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.summary, { status: "passed", stdout });
    assert.deepEqual(Object.keys(result).sort(), ["ok", "protocolVersion", "compact", "mode", "exitCode", "truncated", "logRef", "summary"].sort());
    assert.equal(result.protocolVersion, "agentshell.exec.v1");
    assert.equal(result.compact, true);
    assert.equal(readLog(root, result.logRef).stdout, stdout);
    const operation = readOperations(root).find((entry) => entry.id === result.operationId);
    assert.equal(operation.rawOutputChars, stdout.length);
    assert.equal(operation.outputChars, JSON.stringify(result, null, 2).length + 1);
    assert.equal(operation.rawEstimatedTokens, Math.ceil(stdout.length / 4));
    assert.ok(operation.estimatedTokens < 100, JSON.stringify(operation));
    assert.equal(operation.savedEstimatedTokens, operation.rawEstimatedTokens - operation.estimatedTokens);
    assert.ok(operation.savedEstimatedTokens < 0);
    assert.equal(operation.baselineComplete, true);
    assert.deepEqual(findCompactBudgetViolations(result), []);
  }
});

test("tiny exec keeps jq exit 1, literal argv, and executes only once", async (t) => {
  const root = tempProject(t);
  const marker = path.join(root, "executions.jsonl");
  const jq = fixtureExecutable(root, "jq", `
    require('node:fs').appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)) + '\\n');
    process.stdout.write('false\\n'); process.exit(1);
  `);
  const argv = ["-e", ".", "$HOME; $(touch forbidden)"];
  const result = await execCommand(root, ["--compact", "--", jq, ...argv]);
  assert.equal(result.mode, "tiny");
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, { status: "failed", stdout: "false\n" });
  assert.equal(fs.readFileSync(marker, "utf8"), `${JSON.stringify(argv)}\n`);
  assert.equal(fs.existsSync(path.join(root, "forbidden")), false);
});

test("tiny failure keeps separate stderr and file-line evidence", async (t) => {
  const root = tempProject(t);
  const source = path.join(root, "broken.js");
  fs.writeFileSync(source, "throw new Error('broken');\n");
  const stderr = `TypeError: broken\n    at run (${source}:1:7)\n`;
  const script = `process.stdout.write('null\\n'); process.stderr.write(${JSON.stringify(stderr)}); process.exit(1)`;
  const result = await execCommand(root, ["--compact", "--", process.execPath, "-e", script]);
  assert.equal(result.mode, "tiny");
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, { status: "failed", stdout: "null\n", stderr });
  assert.equal(result.evidence[0].file, "broken.js");
  assert.equal(result.evidence[0].line, 1);
  assert.equal(readLog(root, result.logRef).stderr, stderr);
  const operation = readOperations(root).at(-1);
  assert.equal(operation.rawOutputChars, "null\n".length + stderr.length);
});

test("tiny success retains stderr diagnostics without converting success to failure", async (t) => {
  const root = tempProject(t);
  const result = await execCommand(root, ["--compact", "--", process.execPath, "-e", "console.log(true); console.error('warning: deprecated')"]);
  assert.equal(result.mode, "tiny");
  assert.equal(result.ok, true);
  assert.deepEqual(result.summary, { status: "passed", stdout: "true\n", stderr: "warning: deprecated\n" });
});

test("compact truncated JSON stays structured and cannot claim exact savings", async (t) => {
  const root = tempProject(t);
  const jq = fixtureExecutable(root, "jq", "process.stdout.write('null\\n'.repeat(1000));");
  const result = await execCommand(root, ["--compact", "--", jq, "."], { maxOutputBytes: 256 });
  assert.equal(result.mode, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.highNoiseSummary.details.complete, false);
  assert.equal(result.highNoiseSummary.details.recordCount, null);
  assert.ok(Buffer.byteLength(readLog(root, result.logRef).stdout) <= 256);
  const operation = readOperations(root).at(-1);
  assert.equal(operation.baselineComplete, false);
  assert.equal(operation.rawOutputChars, null);
  assert.equal(operation.savedChars, null);
  assert.equal(operation.savedEstimatedTokens, null);
});

test("large JSON retains its structural contract without a duplicate stdout preview", async (t) => {
  const root = tempProject(t);
  const jq = fixtureExecutable(root, "jq", "console.log(JSON.stringify(Array.from({length: 500}, () => ({name: 'example', count: 42}))));");
  const result = await execCommand(root, ["--compact", "--", jq, "."]);
  assert.equal(result.mode, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.profile.family, "everyday");
  assert.deepEqual(result.profile.appliedDefaults, []);
  assert.equal(result.summary.preview, null);
  assert.equal(result.highNoiseSummary.summaryKind, "json-structure");
  assert.equal(result.highNoiseSummary.details.complete, true);
  assert.equal(result.highNoiseSummary.details.samples[0].type, "array");
  const operation = readOperations(root).at(-1);
  assert.equal(operation.outputChars, JSON.stringify(result, null, 2).length + 1);
  assert.ok(operation.savedEstimatedTokens > 0);
});

test("tiny output and accounting do not expose common secrets or argv", async (t) => {
  const root = tempProject(t);
  const script = "console.log('{\"token\":\"secret-value-123456789\"}'); console.error('authorization: Bearer private-bearer-123456789')";
  const result = await execCommand(root, ["--compact", "--", process.execPath, "-e", script]);
  assert.equal(result.mode, "tiny");
  assert.match(result.summary.stdout, /REDACTED/);
  assert.match(result.summary.stderr, /REDACTED/);
  const serialized = JSON.stringify({ result, log: readLog(root, result.logRef), operations: readOperations(root) });
  assert.ok(!serialized.includes("secret-value-123456789"));
  assert.ok(!serialized.includes("private-bearer-123456789"));
  assert.ok(!serialized.includes(script));
});

test("short secrets can expand into the total output budget without clipped markers", async (t) => {
  const root = tempProject(t);
  const result = await execCommand(root, ["--compact", "--", process.execPath, "-e", "process.stdout.write('API_KEY=x'); process.stderr.write('secret=y')"]);
  assert.equal(result.mode, "tiny");
  assert.equal(result.ok, true);
  assert.equal(result.summary.stdout, "API_KEY=[REDACTED]");
  assert.equal(result.summary.stderr, "secret=[REDACTED]");
  assert.equal(readLog(root, result.logRef).stdout, "API_KEY=[REDACTED]");
});

test("redaction exceeding the total budget is explicitly truncated and never tiny", async (t) => {
  const root = tempProject(t);
  const script = "process.stdout.write('secret=x\\n'.repeat(14)); process.stderr.write('secret=y\\n'.repeat(14))";
  const jq = fixtureExecutable(root, "jq", script);
  const result = await execCommand(root, ["--compact", "--", jq, "."], { maxOutputBytes: 256 });
  assert.equal(result.mode, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.redactionTruncated, true);
  assert.equal(result.highNoiseSummary.details.complete, false);
  const log = readLog(root, result.logRef);
  assert.ok(Buffer.byteLength(log.stdout + log.stderr) <= 256);
  assert.ok(!JSON.stringify({ result, log }).includes("secret=x"));
  assert.ok(!JSON.stringify({ result, log }).includes("secret=y"));
  assert.equal(readOperations(root).at(-1).baselineComplete, true);
});

test("unflagged everyday exec preserves the structured response even for a scalar", async (t) => {
  const root = tempProject(t);
  const jq = fixtureExecutable(root, "jq", "console.log(true);");
  const result = await execCommand(root, ["--", jq, "."]);
  assert.equal(result.mode, undefined);
  assert.equal(result.profile.id, "jq");
  assert.equal(result.highNoiseSummary.details.complete, true);
  assert.equal(result.highNoiseSummary.details.compressionBenefit, "none-small-output");
  assert.equal(result.privacy.rawOutputInline, false);
});

test("full mode explicitly preserves the structured scalar contract", async (t) => {
  const root = tempProject(t);
  const jq = fixtureExecutable(root, "jq", "console.log(true);");
  for (const [prefix, options] of [[["--compact", "--full"], {}], [["--compact"], { full: true }]]) {
    const result = await execCommand(root, [...prefix, "--", jq, "."], options);
    assert.equal(result.mode, undefined);
    assert.equal(result.profile.id, "jq");
    assert.equal(result.highNoiseSummary.details.complete, true);
    assert.equal(result.privacy.rawOutputInline, false);
  }
});

test("tiny output cannot hide risky curl or Git profiles or explicit shells", async (t) => {
  const root = tempProject(t);
  for (const [name, argv] of [["curl", ["https://example.test"]], ["git", ["rev-parse", "HEAD"]]]) {
    const executable = fixtureExecutable(root, name, "console.log(true);");
    const result = await execCommand(root, ["--compact", "--", executable, ...argv]);
    assert.equal(result.mode, undefined);
    assert.equal(result.profile.risk.level, "high");
    assert.equal(result.profile.risk.network, true);
    assert.equal(result.profile.risk.mutatesWorkspace, true);
    assert.equal(result.profile.risk.interactive, true);
    assert.ok(result.highNoiseSummary);
  }
  const shell = fixtureExecutable(root, "sh", "console.log(true);");
  const result = await execCommand(root, ["--compact", "--", shell, "-c", "ignored"]);
  assert.equal(result.mode, undefined);
  assert.equal(result.command.explicitShellExecutable, true);
});

test("invalid pre-separator options fail before executing the command", async (t) => {
  const root = tempProject(t);
  const marker = path.join(root, "must-not-run");
  const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`;
  for (const prefix of [["--unknown"], ["--timeout-ms"], ["--max-output-bytes"], ["--timeout-ms", "--full"], ["--timeout-ms", "0"], ["--max-output-bytes", "NaN"], ["--timeout-ms", "9007199254740992"]]) {
    const result = await execCommand(root, [...prefix, "--", process.execPath, "-e", script]);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "INVALID_ARGUMENT");
  }
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(path.join(root, ".agentshell")), false);
  assert.deepEqual(parseExecCommandArgs(["--compact", "--full", "--timeout-ms", "5", "--max-output-bytes", "256", "--", "node", "--unknown"]).value, ["node", "--unknown"]);
});

test("adaptive accounting includes the final compact budget envelope and newline", () => {
  const execution = { stdout: "true\n", stderr: "", truncated: false, spawnError: null };
  const result = adaptiveExecOutput({ ok: true, compact: true, summary: { status: "passed" }, large: "x".repeat(20000) }, execution, execution, false);
  assert.ok(result.compactBudget);
  assert.deepEqual(findCompactBudgetViolations(result), []);
  const accounting = measureExecOutput(result, execution);
  assert.equal(accounting.outputChars, JSON.stringify(result, null, 2).length + 1);
  assert.equal(accounting.rawOutputChars, 5);
  assert.equal(accounting.savedEstimatedTokens, 2 - Math.ceil(accounting.outputChars / 4));
});

test("interrupted executions never establish a comparable raw savings baseline", () => {
  for (const interruption of [{ timedOut: true }, { signal: "SIGTERM" }, { signal: "SIGKILL", timedOut: true }]) {
    const accounting = measureExecOutput({ ok: false, summary: { status: "failed" } }, {
      stdout: "partial\n", stderr: "", truncated: false, spawnError: null, ...interruption
    });
    assert.equal(accounting.baselineComplete, false);
    assert.equal(accounting.capturedOutputChars, 8);
    assert.equal(accounting.rawOutputChars, null);
    assert.equal(accounting.rawEstimatedTokens, null);
    assert.equal(accounting.savedChars, null);
    assert.equal(accounting.savedEstimatedTokens, null);
    assert.ok(accounting.outputChars > 0);
  }
});

test("current-source CLI emits the measured tiny envelope and attributes its operation", (t) => {
  const root = tempProject(t);
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "exec", "--compact", "--", process.execPath, "-e", "console.log(true)"], {
    cwd: root, encoding: "utf8", timeout: 30000,
    env: { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "0" }
  });
  assert.equal(result.status, 0, result.stderr);
  const response = JSON.parse(result.stdout);
  assert.equal(response.mode, "tiny");
  assert.equal(response.summary.stdout, "true\n");
  const operation = readOperations(root).find((entry) => entry.type === "exec");
  const event = readEvents(root).find((entry) => entry.command === "exec");
  assert.equal(operation.outputChars, result.stdout.length);
  assert.equal(event.outputChars, result.stdout.length);
  assert.deepEqual(event.operationIds, [operation.id]);
  assert.equal(operation.rawEstimatedTokens, 2);
  assert.ok(operation.savedEstimatedTokens < 0);
  assert.equal(response.operationId, undefined);
});

function fixtureExecutable(root, name, script) {
  const file = path.join(root, name);
  fs.writeFileSync(file, `#!${process.execPath}\n${script}\n`, { mode: 0o755 });
  return file;
}

function tempProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-exec-"));
  t?.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
