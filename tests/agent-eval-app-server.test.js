import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAppServer, classifyCommand } from "../scripts/agent-eval-app-server.js";

test("shell-wrapped fixture invocations are classified without executing their text", () => {
  assert.equal(classifyCommand("/bin/zsh -lc './tool/bin/agentshell verify test --compact'").agentShell, true);
  assert.equal(classifyCommand("/bin/bash -lc 'npm test'").test, true);
  assert.equal(classifyCommand("/bin/sh -c 'echo agentshell'").agentShell, false);
  assert.equal(classifyCommand("node verify.cjs").test, true);
  assert.equal(classifyCommand("/bin/bash -c 'env -i PATH=\"$PATH\" HOME=\"$PWD\" npm_config_offline=true npm test'").test, true);
  assert.equal(classifyCommand("/bin/bash -c 'npm test 2>&1'").test, true);
  assert.equal(classifyCommand("/bin/bash -c 'HOME=\"$PWD\" npm_config_offline=true npm test'").test, true);
  assert.equal(classifyCommand("/bin/sh -c 'echo $(agentshell)'").agentShell, false);
});

// Executable Node fixture: accepts the transport's CLI args but never loads Codex.
function fixture(t, mode = "success") {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "agent-app-server-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const executable = path.join(cwd, "fake-codex");
  fs.writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const mode = ${JSON.stringify(mode)};
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const ids = { threadId: 'synthetic-thread', turnId: 'synthetic-turn' };
const usage = { inputTokens: 100, cachedInputTokens: 70, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 105 };
fs.writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
fs.writeFileSync('pid', String(process.pid));
if (mode === 'resist-timeout' || mode === 'resist-success') process.on('SIGTERM', () => {});
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  const msg = JSON.parse(line);
  fs.appendFileSync('requests.jsonl', line + '\\n');
  if (mode === 'eof') return process.exit(0);
  if (mode === 'silent' || mode === 'resist-timeout') return;
  if (msg.method === 'initialize') emit({ id: msg.id, result: { userAgent: 'synthetic' } });
  if (msg.method === 'thread/start') {
    if (mode === 'malformed') return emit({ id: msg.id, result: { model: 'broken' } });
    if (mode === 'rpc-error') return emit({ id: msg.id, error: { code: -1, message: 'synthetic' } });
    emit({ id: msg.id, result: { thread: { id: ids.threadId }, model: 'synthetic-resolved', modelProvider: 'synthetic-provider' } });
    if (mode === 'duplicate') emit({ id: msg.id, result: { thread: { id: ids.threadId }, model: 'synthetic-resolved', modelProvider: 'synthetic-provider' } });
  }
  if (msg.method === 'turn/start') {
    emit({ id: msg.id, result: { turn: { id: ids.turnId, status: 'inProgress' } } });
    emit({ method: 'thread/tokenUsage/updated', params: { ...ids, threadId: 'foreign', tokenUsage: { total: { ...usage, inputTokens: 999 }, last: usage } } });
    emit({ method: 'thread/tokenUsage/updated', params: { ...ids, tokenUsage: { total: usage, last: usage } } });
    if (mode === 'approval') emit({ id: 99, method: 'item/commandExecution/requestApproval', params: ids });
    if (mode === 'foreign') {
      emit({ method: 'item/completed', params: { ...ids, turnId: 'foreign', item: { id: 'foreign', type: 'commandExecution', command: 'agentshell status' } } });
      emit({ method: 'turn/completed', params: { threadId: 'foreign', turn: { id: ids.turnId, status: 'completed' } } });
    }
    const item = { id: 'synthetic-command', type: 'commandExecution', command: mode.includes('test-command') ? './tool/bin/agentshell verify test --compact' : 'agentshell status', status: mode === 'failed-test-command' ? 'failed' : 'completed', exitCode: mode === 'failed-test-command' ? 1 : 0 };
    emit({ method: 'item/completed', params: { ...ids, item } });
    if (mode === 'ledger') {
      emit({ method: 'item/completed', params: { ...ids, item } });
      for (const [id, command] of [['echo', 'echo agentshell'], ['test', 'node --test tests/synthetic.test.js']])
        emit({ method: 'item/completed', params: { ...ids, item: { ...item, id, command } } });
    }
    emit({ method: 'turn/completed', params: { threadId: ids.threadId, turn: { id: ids.turnId, status: mode === 'failed' ? 'failed' : 'completed' } } });
  }
});
rl.on('close', () => { if (mode === 'resist-success') setInterval(() => {}, 1000); else process.exit(0); });
`, { mode: 0o755 });
  return { executable, cwd };
}

test("fake stdio handshake preserves resolved config and matched usage without model override", async t => {
  const f = fixture(t);
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic prompt", timeoutMs: 3000 });
  assert.equal(result.completed, true);
  assert.equal(result.failure, null);
  assert.equal(result.exitCode, 0);
  assert.equal(result.resolvedModel, "synthetic-resolved");
  assert.equal(result.actualModel, null);
  assert.equal(result.providerCounters.input_tokens, 100);
  assert.equal(result.providerCounters.reasoning_output_tokens, 0);
  assert.equal(result.completedCommandItems, 1);
  assert.equal(result.agentShellCommandItems, 1);
  assert.equal(result.effectiveSettings.model, "synthetic-resolved");
  const requests = fs.readFileSync(path.join(f.cwd, "requests.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(requests.map(r => r.method), ["initialize", "initialized", "thread/start", "turn/start"]);
  for (const request of requests) assert.equal(Object.hasOwn(request.params ?? {}, "model"), false);
  const args = JSON.parse(fs.readFileSync(path.join(f.cwd, "args.json"), "utf8"));
  assert.equal(args.some(arg => /^(--model|-m)$/.test(arg)), false);
  assert.equal(requests[2].params.ephemeral, true);
  assert.equal(requests[2].params.approvalPolicy, "never");
});

for (const mode of ["duplicate", "foreign", "resist-success"]) {
  test(mode + " cannot duplicate turns, pollute counts, or leave a live child", async t => {
    const f = fixture(t, mode);
    const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 6000 });
    assert.equal(result.completed, true);
    assert.equal(result.failure, null);
    assert.equal(result.completedCommandItems, 1);
    const requests = fs.readFileSync(path.join(f.cwd, "requests.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(requests.filter(r => r.method === "turn/start").length, 1);
    const pid = Number(fs.readFileSync(path.join(f.cwd, "pid"), "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });
}

for (const [mode, failure] of [["malformed", "malformed-rpc-response"], ["eof", "premature-eof"]]) {
  test(mode + " fails explicitly instead of reporting clean success", async t => {
    const f = fixture(t, mode);
    const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 3000 });
    assert.equal(result.failure, failure);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.completed, false);
  });
}

test("bounded command evidence uses invoked program, deduplicates items, and omits raw commands", async t => {
  const f = fixture(t, "ledger");
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 3000 });
  assert.equal(result.completedCommandItems, 3);
  assert.equal(result.agentShellCommandItems, 1);
  assert.equal(result.testInvocations, 1);
  assert.equal(result.commandLedger.length, 3);
  assert.equal(result.commandLedger[2].exitCode, 0);
  assert.equal(JSON.stringify(result.commandLedger).includes("synthetic.test.js"), false);
});

test("command classification distinguishes tool invocations from mentions", () => {
  for (const command of ["echo agentshell", 'echo "agentshell verify test"', "sh -c 'echo agentshell'", "/private/path/agentshell status"]) {
    assert.equal(classifyCommand(command).agentShell, false);
    assert.equal(classifyCommand(command).test, false);
  }
  for (const command of ["sh -c 'agentshell status'", "echo ok && agentshell status"]) assert.equal(classifyCommand(command).agentShell, true);
  for (const command of ["npm test", "node --test tests/a.js", "node scripts/verify.js", "./bin/agentshell verify test", "node src/cli.js verify test"]) assert.equal(classifyCommand(command).test, true);
});

test("only completed successful verification commands count as verification evidence", async t => {
  for (const mode of ["test-command", "failed-test-command"]) {
    const f = fixture(t, mode);
    const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 3000 });
    assert.equal(result.testInvocations, 1);
    assert.equal(result.successfulTestInvocations, mode === "test-command" ? 1 : 0);
    assert.equal(result.successfulAgentShellTestInvocations, mode === "test-command" ? 1 : 0);
  }
});

test("failed turn stops and retains independently observed provider usage", async t => {
  const f = fixture(t, "failed");
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 3000 });
  assert.equal(result.completed, false);
  assert.equal(result.failure, "turn-incomplete");
  assert.equal(result.providerCounters.input_tokens, 100);
});

test("RPC error stops without starting a provider turn", async t => {
  const f = fixture(t, "rpc-error");
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 3000 });
  assert.equal(result.failure, "rpc-error");
  assert.equal(result.completed, false);
  assert.equal(result.resolvedModel, null);
  const requests = fs.readFileSync(path.join(f.cwd, "requests.jsonl"), "utf8");
  assert.equal(requests.includes('"turn/start"'), false);
});

test("silent fake child has bounded deadline and restores parent signal listeners", async t => {
  const f = fixture(t, "silent");
  const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 150 });
  assert.equal(result.failure, "deadline");
  assert.equal(result.completed, false);
  assert.ok(result.wallTimeMs < 2500);
  assert.deepEqual([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")], before);
});

test("server approval request receives error, never approval", async t => {
  const f = fixture(t, "approval");
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 3000 });
  assert.ok(result.stderrCategories.includes("unsupported-server-request"));
  const requests = fs.readFileSync(path.join(f.cwd, "requests.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const response = requests.find(r => r.id === 99);
  assert.equal(response.error.code, -32601);
  assert.equal(response.result, undefined);
});

test("deadline escalates to SIGKILL for a TERM-resistant fake process", async t => {
  const f = fixture(t, "resist-timeout");
  const result = await runAppServer(f.executable, [], { cwd: f.cwd, prompt: "synthetic", timeoutMs: 1500 });
  assert.equal(result.failure, "deadline");
  assert.ok(result.wallTimeMs < 5000);
  const pid = Number(fs.readFileSync(path.join(f.cwd, "pid"), "utf8"));
  // SIGKILL delivery/reaping can trail the transport's hard-deadline callback.
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); } catch (error) {
      assert.equal(error.code, "ESRCH");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  try { process.kill(-pid, "SIGKILL"); } catch {}
  assert.fail("fake process survived hard cleanup deadline");
});
