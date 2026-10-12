import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { startRuntimeDaemon, requestRuntime } from "../src/core/runtime-daemon.js";
import { startJob, getJobStatus, cancelJob } from "../src/core/job-manager.js";
import { withVerifiedSavingsLedgerLock } from "../src/core/verified-savings-ledger.js";
import { createRun, appendRunNode, writeLog } from "../src/core/store.js";
import { getLog } from "../src/commands/log.js";
import { createTestResultCacheContext, currentTestResultCacheInput, findTestResultCacheFromContext, writeTestResultCacheFromContext } from "../src/core/cache.js";
import { readIncrementalBytes } from "../src/core/incremental-log.js";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "as-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("runtime close releases clients that never finish their request", async (t) => {
  const root = fixture(t);
  const session = await startRuntimeDaemon({ runtimeDir: path.join(root, "rt") });
  let accepted;
  session.server.once("connection", (socket) => { accepted = socket; });
  const client = net.createConnection(session.report.socketPath);
  client.on("error", () => {});
  await new Promise((resolve) => client.once("connect", resolve));
  const closing = session.close();
  try {
    assert.equal(await Promise.race([closing.then(() => true), delay(150).then(() => false)]), true);
  } finally {
    client.destroy();
    accepted?.destroy();
    await closing;
  }
});

test("runtime invalidation detaches pending reads and prevents stale cache resurrection", async (t) => {
  const root = fixture(t);
  const options = { runtimeDir: path.join(root, "rt") };
  let release;
  let began;
  const started = new Promise((resolve) => { began = resolve; });
  let reads = 0;
  const session = await startRuntimeDaemon({ ...options, metadataReader: async () => {
    reads += 1;
    if (reads === 1) {
      began();
      return new Promise((resolve) => { release = () => resolve({ name: "old" }); });
    }
    return { name: "new" };
  } });
  t.after(() => session.close());
  const first = requestRuntime({ action: "metadata.get", root }, options);
  await started;
  await requestRuntime({ action: "cache.invalidate", root }, options);
  const second = requestRuntime({ action: "metadata.get", root }, options);
  await delay(30);
  release();
  await first;
  assert.equal((await second).metadata.name, "new");
  assert.equal((await requestRuntime({ action: "metadata.get", root }, options)).metadata.name, "new");
  assert.equal(reads, 2);
});

test("background commands receive EOF on unsupported stdin", async (t) => {
  const root = fixture(t);
  const started = await startJob(root, [process.execPath, "-e", "process.stdin.resume(); process.stdin.on('end', () => console.log('done'))"], { timeoutMs: 5000 });
  assert.equal(started.ok, true);
  const id = started.job.jobId;
  try {
    let status;
    for (let i = 0; i < 400; i += 1) {
      status = await getJobStatus(root, id);
      if (!["starting", "running"].includes(status.job.status)) break;
      await delay(30);
    }
    assert.equal(status.job.status, "completed");
  } finally {
    await cancelJob(root, id);
  }
});

test("ledger lock age does not permit stealing a live owner's lock", (t) => {
  const root = fixture(t);
  const file = path.join(root, ".agentshell", "verified-savings-ledger.json");
  const lock = `${file}.lock`;
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, "owner"), `${process.pid}\n`);
  fs.utimesSync(lock, new Date(0), new Date(0));
  assert.throws(() => withVerifiedSavingsLedgerLock({ homeDir: root, lockTimeoutMs: 30, staleLockMs: 1 }, () => {}), /Timed out/);
  assert.equal(fs.existsSync(lock), true);
});

test("a later failed verification supersedes an earlier success", (t) => {
  const root = fixture(t);
  const run = createRun(root, { type: "verify", ok: true });
  const failed = appendRunNode(root, run.id, { type: "verify", ok: false });
  assert.equal(failed.status, "failing");
});

test("log references cannot escape the logs directory", async (t) => {
  const root = fixture(t);
  writeLog(root, "valid", "ok", "");
  fs.writeFileSync(path.join(root, ".agentshell", "private.stdout.log"), "secret");
  const result = await getLog(root, "../private");
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_LOG_REF");
  assert.throws(() => writeLog(root, "../private", "overwritten", ""), { code: "INVALID_LOG_REF" });
  assert.equal(fs.readFileSync(path.join(root, ".agentshell", "private.stdout.log"), "utf8"), "secret");
});

test("cache fails closed when source inputs include a symlinked directory", (t) => {
  const root = fixture(t);
  const external = fixture(t);
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(path.join(root, "test.js"), "import './linked/input.js';");
  fs.writeFileSync(path.join(external, "input.js"), "export default 1;");
  fs.symlinkSync(external, path.join(root, "linked"));
  const context = createTestResultCacheContext(root, { type: "test", command: "node test.js", packagePath: path.join(root, "package.json") });
  assert.equal(currentTestResultCacheInput(context).ok, false);
});

test("an undersized UTF-8 read budget fails explicitly instead of looping forever", (t) => {
  const root = fixture(t);
  const file = path.join(root, "utf8.log");
  fs.writeFileSync(file, "\u4f60");
  assert.throws(() => readIncrementalBytes(root, file, { maxBytes: 1 }), { code: "INVALID_MAX_BYTES" });
  assert.equal(readIncrementalBytes(root, file, { maxBytes: 4 }).buffer.toString(), "\u4f60");
});

test("cache never labels a pre-edit test result with post-edit source fingerprints", (t) => {
  const root = fixture(t);
  const source = path.join(root, "test.js");
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(source, "throw new Error('before');");
  const context = createTestResultCacheContext(root, { type: "test", command: "node test.js", packagePath: path.join(root, "package.json") });
  fs.writeFileSync(source, "console.log('after');");
  const stored = writeTestResultCacheFromContext(context, {
    result: { exitCode: 1, stdout: "", stderr: "before" }, summary: {}, relatedFiles: ["test.js"], logRef: "previous"
  });
  assert.equal(stored, null);
});

test("cache lookup reuses the initial source fingerprint", (t) => {
  const root = fixture(t);
  const source = path.join(root, "test.js");
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(source, "console.log('test');");
  const originalRead = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", function (file, ...args) {
    if (file === source) reads += 1;
    return originalRead.call(this, file, ...args);
  });
  const context = createTestResultCacheContext(root, { type: "test", command: "node test.js", packagePath: path.join(root, "package.json") });
  assert.equal(findTestResultCacheFromContext(context).cacheHit, false);
  assert.equal(reads, 1);
});
