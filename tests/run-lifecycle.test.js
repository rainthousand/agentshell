import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChildProcess } from "node:child_process";
import { runShell as shellRunner } from "../src/core/run.js";
import { runBoundedProcess, boundedProcessOptions } from "../src/core/bounded-process.js";

const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const cwd = os.tmpdir();

test("parallel fast git commands survive an event-loop stall after exit", { skip: process.platform === "win32" }, async (t) => {
  const originalEmit = ChildProcess.prototype.emit;
  const root = fs.realpathSync(new URL("..", import.meta.url));
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  let exits = 0;
  const emitMock = t.mock.method(ChildProcess.prototype, "emit", function (event, ...args) {
    const emitted = originalEmit.call(this, event, ...args);
    if (event === "exit" && this.spawnargs?.[0] === "git"
        && this.spawnargs[1] === "rev-parse" && this.spawnargs[2] === "--is-inside-work-tree") {
      exits++;
      // Stall after the real exit handlers arm their drain deadline, before close.
      if (exits === 1) Atomics.wait(sleeper, 0, 0, 650);
    }
    return emitted;
  });
  try {
    const results = await Promise.all(Array.from({ length: 4 }, () =>
      runBoundedProcess(["git", "rev-parse", "--is-inside-work-tree"], root, { handleSignals: false })));
    assert.equal(exits, 4);
    for (const result of results) {
      const diagnostic = JSON.stringify(result);
      assert.equal(result.stdout, "true\n", diagnostic);
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(result.cleanupIncomplete, false, diagnostic);
      assert.equal(result.cleanupVerified, true, diagnostic);
    }
  } finally {
    emitMock.mock.restore();
  }
});

test("drain expiry yields to delayed close after a stall following drain arm", { skip: process.platform === "win32" }, async (t) => {
  const originalEmit = ChildProcess.prototype.emit;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const code = "console.log('main')";
  const timers = new Set();
  let child, stalled = false, closeHeld = false, closeDelivered = false;
  const later = (callback, delay) => {
    const timer = setTimeout(callback, delay);
    timers.add(timer);
  };
  const emitMock = t.mock.method(ChildProcess.prototype, "emit", function (event, ...args) {
    if (this.spawnargs?.[0] !== process.execPath || this.spawnargs[2] !== code) {
      return originalEmit.call(this, event, ...args);
    }
    child = this;
    if (event === "close") {
      closeHeld = true;
      later(() => {
        closeDelivered = true;
        originalEmit.call(this, event, ...args);
      }, 700);
      return true;
    }
    const emitted = originalEmit.call(this, event, ...args);
    if (event === "exit") {
      // Exit handlers queue drain arm first; this timer stalls only after that check phase.
      later(() => {
        stalled = true;
        Atomics.wait(sleeper, 0, 0, 650);
      }, 100);
    }
    return emitted;
  });
  try {
    const result = await runBoundedProcess([process.execPath, "-e", code], cwd, { handleSignals: false });
    const diagnostic = JSON.stringify(result);
    assert.equal(stalled, true, diagnostic);
    assert.equal(closeHeld, true, diagnostic);
    assert.equal(closeDelivered, true, diagnostic);
    assert.equal(child.stdout.readableEnded, true);
    assert.equal(child.stderr.readableEnded, true);
    assert.equal(result.stdout, "main\n", diagnostic);
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(result.cleanupIncomplete, false, diagnostic);
    assert.equal(result.cleanupVerified, true, diagnostic);
  } finally {
    for (const timer of timers) clearTimeout(timer);
    emitMock.mock.restore();
  }
});

for (const mode of ["shell", "argv"]) {
const runShell = mode === "shell" ? (command, cwd, options) => shellRunner(command, cwd, options) : runBoundedProcess;
const command = code => mode === "shell" ? `${quote(process.execPath)} -e ${quote(code)}` : [process.execPath, "-e", code];

test(`${mode}: restricted process inspection does not invalidate a completed test`, async () => {
  const oldPath = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
  const result = await runShell(command("console.log('passed')"), cwd, { env: { ...process.env, PATH: "/nonexistent" } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.cleanupIncomplete, false);
  assert.equal(result.processGroupInspection, "unavailable");
  assert.equal(result.cleanupVerified, false);
  } finally { process.env.PATH = oldPath; }
});

test(`${mode}: interruption still fails closed without process inspection`, async () => {
  const oldPath = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
  const result = await runShell(command("setTimeout(()=>{},1500)"), cwd, { env: { ...process.env, PATH: "/nonexistent" }, timeoutMs: 100 });
  assert.equal(result.timedOut, true);
  assert.equal(result.cleanupIncomplete, true);
  assert.equal(result.cleanupVerified, false);
  } finally { process.env.PATH = oldPath; }
});

test("runner closes stdin and preserves normal exit/output", async () => {
  const result = await runShell(command("process.stdin.resume();process.stdin.on('end',()=>console.log('eof'))"), cwd, { timeoutMs: 3000 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.trim(), "eof");
  assert.equal(result.cleanupIncomplete, false);
});

test("runner bounds silent commands and emits isolated progress", async () => {
  let ticks = 0;
  const listeners = process.listenerCount("SIGTERM");
  const result = await runShell(command("setInterval(()=>{},1000)"), cwd, {
    timeoutMs: 250, progressIntervalMs: 30,
    onProgress(info) { ticks++; assert.ok(info.elapsedMs >= 0); throw new Error("observer failure"); }
  });
  assert.equal(result.exitCode, 124);
  assert.equal(result.timedOut, true);
  assert.ok(ticks > 0);
  assert.ok(result.durationMs < 5000);
  assert.equal(process.listenerCount("SIGTERM"), listeners);
});

test("runner handles spawn errors and validates options before spawning", async () => {
  const result = await runShell(command("console.log('no')"), path.join(cwd, `absent-${process.pid}-${Date.now()}`));
  assert.equal(result.exitCode, 127);
  assert.equal(result.spawnError, "ENOENT");
  if (mode === "shell") assert.throws(() => runShell(command(""), cwd, { timeoutMs: 0 }), RangeError);
  assert.throws(() => runShell(command(""), cwd, { signal: {} }), TypeError);
});
test("runner bounds output and marks truncation", async () => {
  const result = await runShell(command("process.stdout.write('x'.repeat(100000))"), cwd, { maxOutputBytes: 1024 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.truncated, true);
  assert.equal(result.observedBytes, 100000);
  assert.ok(result.capturedBytes <= 1024);
});

test("runner abort cleans signal listeners", async () => {
  const controller = new AbortController();
  const before = process.listenerCount("SIGINT");
  const timer = setTimeout(() => controller.abort(), 100);
  try {
    const result = await runShell(command("setInterval(()=>{},1000)"), cwd, { signal: controller.signal });
    assert.equal(result.cancelled, true);
    assert.equal(result.exitCode, 143);
    assert.equal(process.listenerCount("SIGINT"), before);
  } finally { clearTimeout(timer); }
});

test("cancellation during timeout cleanup retains cancellation status", async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300);
  try {
    const result = await runShell(command("setInterval(()=>{},1000)"), cwd, { timeoutMs: 100, signal: controller.signal });
    assert.equal(result.timedOut, true);
    assert.equal(result.cancelled, true);
    assert.equal(result.exitCode, 143);
  } finally { clearTimeout(timer); }
});

test("runner bounds inherited pipes after leader exit", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(cwd, "as-pipe-lifecycle-"));
  const pidFile = path.join(dir, "pid");
  try {
    const code = `const {spawn}=require('node:child_process');const fs=require('node:fs');const p=spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:['ignore',1,2]});fs.writeFileSync(${JSON.stringify(pidFile)},String(p.pid));p.unref();`;
    const result = await runShell(command(code), cwd, { timeoutMs: 5000 });
    assert.equal(result.cleanupIncomplete, true);
    assert.equal(result.exitCode, 125);
    assert.ok(result.durationMs < 4000);
  } finally {
    if (fs.existsSync(pidFile)) { try { process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGKILL"); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("runner escalates descendants even when TERM closes leader pipes", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(cwd, "as-term-lifecycle-"));
  const pidFile = path.join(dir, "pid");
  try {
    const worker = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`;
    const parent = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(worker)}],{stdio:'ignore'});process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`;
    const result = await runShell(command(parent), cwd, { timeoutMs: 1000 });
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, 124);
    assert.equal(result.cleanupIncomplete, false);
    assert.ok(fs.existsSync(pidFile));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally {
    if (fs.existsSync(pidFile)) { try { process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGKILL"); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runner does not report successful cleanup for background workers with closed pipes", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(cwd, "as-background-lifecycle-"));
  const pidFile = path.join(dir, "pid");
  try {
    const parent = `const p=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:'ignore'});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(p.pid));p.unref();`;
    const result = await runShell(command(parent), cwd, { timeoutMs: 5000 });
    assert.equal(result.cleanupIncomplete, true);
    assert.equal(result.exitCode, 125);
    assert.ok(result.durationMs < 4000);
  } finally {
    if (fs.existsSync(pidFile)) { try { process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGKILL"); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
}

test("argv runner retains clamped option defaults", () => {
  assert.deepEqual(boundedProcessOptions(), { timeoutMs: 30000, maxOutputBytes: 524288 });
  assert.deepEqual(boundedProcessOptions({ timeoutMs: 0, maxOutputBytes: 0 }), { timeoutMs: 1, maxOutputBytes: 256 });
});
