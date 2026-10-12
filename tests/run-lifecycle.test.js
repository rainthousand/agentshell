import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runShell } from "../src/core/run.js";

const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const command = code => `${quote(process.execPath)} -e ${quote(code)}`;
const cwd = os.tmpdir();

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
  const result = await runShell("echo no", path.join(cwd, `absent-${process.pid}-${Date.now()}`));
  assert.equal(result.exitCode, 127);
  assert.equal(result.spawnError, "ENOENT");
  assert.throws(() => runShell("echo no", cwd, { timeoutMs: 0 }), RangeError);
  assert.throws(() => runShell("echo no", cwd, { signal: {} }), TypeError);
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
