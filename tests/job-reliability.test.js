import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { cancelJob, getJobStatus, jobPaths, ownedProcessGroupMatches, readJobDelta, runJobWorker, startJob } from "../src/core/job-manager.js";

test("asynchronous worker launch failure is persisted without an unhandled error", async (t) => {
  const fixture = workspace(t);
  const result = await startJob(fixture.root, [process.execPath, "-e", "0"], {
    spawn: () => {
      const worker = new EventEmitter();
      process.nextTick(() => worker.emit("error", Object.assign(new Error("resource unavailable"), { code: "EAGAIN" })));
      return worker;
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "JOB_START_FAILED");
  const paths = jobPaths(fixture.root, result.error.details.jobId);
  const state = JSON.parse(fs.readFileSync(paths.statePath));
  assert.equal(state.status, "failed");
  assert.equal(state.spawnError, "EAGAIN");
  assert.equal(state.diagnostics.terminalFromPhase, "start");
  assert.equal(fs.existsSync(path.join(paths.jobDir, "command.json")), false);
});

test("EOF jobs expose admission, start, spawn, execution and persistence timestamps", async (t) => {
  const fixture = workspace(t);
  const result = await fixture.start([process.execPath, "-e",
    "process.stdin.resume(); process.stdin.on('end', () => { console.log('eof'); console.error('done'); })"]);
  const terminal = await waitFor(fixture.root, result.job.jobId, (job) => job.status === "completed");
  const delta = await readJobDelta(fixture.root, result.job.jobId);
  assert.deepEqual(delta.output, { stdout: "eof\n", stderr: "done\n" });
  assert.equal(terminal.diagnostics.phase, "terminal");
  const times = ["queuedAt", "admittedAt", "workerStartedAt", "spawnRequestedAt", "spawnedAt", "executionCompletedAt", "persistedAt"]
    .map((key) => Date.parse(terminal.diagnostics[key]));
  assert.equal(times.every(Number.isFinite), true, JSON.stringify(terminal));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.equal((await readJobDelta(fixture.root, result.job.jobId, delta.cursor)).bytesRead, 0);
});

test("command spawn failure and log setup failure are terminal, not lost workers", async (t) => {
  const fixture = workspace(t);
  const missing = await fixture.start([path.join(fixture.root, "does-not-exist")]);
  const failed = await waitFor(fixture.root, missing.job.jobId, (job) => job.status === "failed");
  assert.equal(failed.terminationReason, "spawn-failed");
  assert.equal(failed.diagnostics.spawnedAt, null);
  const local = await startJob(fixture.root, [process.execPath, "-e", "0"], {
    spawn: () => ({ pid: process.pid, unref() {} })
  });
  const state = JSON.parse(fs.readFileSync(jobPaths(fixture.root, local.job.jobId).statePath));
  await runJobWorker({ root: fixture.root, jobId: state.jobId, instanceId: state.instanceId,
    logWriterFactory() { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); }
  });
  const result = await getJobStatus(fixture.root, state.jobId);
  assert.equal(result.job.status, "failed");
  assert.equal(result.job.terminationReason, "worker-error");
});

test("terminal jobs cannot be restarted or changed by a late cancel", async (t) => {
  const fixture = workspace(t);
  const started = await fixture.start([process.execPath, "-e", "0"]);
  await waitFor(fixture.root, started.job.jobId, (job) => job.status === "completed");
  const paths = jobPaths(fixture.root, started.job.jobId);
  const state = JSON.parse(fs.readFileSync(paths.statePath));
  const cancelled = await cancelJob(fixture.root, state.jobId);
  assert.equal(cancelled.cancelled, false);
  // A terminal record must not be revived even by a duplicate worker entry.
  fs.writeFileSync(paths.statePath, JSON.stringify({ ...state, workerPid: process.pid }));
  await runJobWorker({ root: fixture.root, jobId: state.jobId, instanceId: state.instanceId });
  assert.equal(JSON.parse(fs.readFileSync(paths.statePath)).status, "completed");
});

test("cancel reports a failed final identity check and ESRCH without claiming a signal", async (t) => {
  const fixture = workspace(t);
  for (const failure of ["identity", "ESRCH"]) {
    const started = await startJob(fixture.root, [process.execPath, "-e", "0"], {
      spawn: () => ({ pid: process.pid, unref() {} })
    });
    const paths = jobPaths(fixture.root, started.job.jobId);
    const state = JSON.parse(fs.readFileSync(paths.statePath));
    fs.writeFileSync(paths.statePath, JSON.stringify({ ...state, status: "running" }));
    let checks = 0;
    let signals = 0;
    const result = await cancelJob(fixture.root, state.jobId, {
      verifyWorker: () => ++checks === 1 || failure === "ESRCH",
      signalWorker: (pid, signal) => {
        signals += 1;
        assert.equal(pid, process.pid);
        assert.equal(signal, "SIGTERM");
        throw Object.assign(new Error("worker exited"), { code: "ESRCH" });
      }
    });
    assert.equal(result.ok, true);
    assert.equal(result.instanceVerified, false);
    assert.equal(result.signalSent, false);
    assert.equal(result.pendingWorkerAcknowledgement, true);
    assert.equal(signals, failure === "ESRCH" ? 1 : 0);
    assert.equal(checks, 2);
    const persisted = JSON.parse(fs.readFileSync(paths.statePath));
    assert.equal(persisted.status, "running");
    assert.equal(persisted.cancelRequested, true);
    assert.equal(fs.existsSync(path.join(paths.jobDir, "reconcile.json")), true);
  }
});

test("concurrent cancel and exit never overwrite a terminal result", async (t) => {
  const fixture = workspace(t);
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const started = await fixture.start([process.execPath, "-e", "console.log('ready'); setTimeout(() => {}, 50)"]);
    const jobId = started.job.jobId;
    await waitFor(fixture.root, jobId, (job) => job.status === "running" || job.status === "completed");
    const cancellations = await Promise.all([cancelJob(fixture.root, jobId), cancelJob(fixture.root, jobId)]);
    const terminal = await waitFor(fixture.root, jobId, (job) => !active(job));
    assert.equal(["completed", "cancelled"].includes(terminal.status), true, JSON.stringify({ terminal, cancellations }));
    if (cancellations.some((result) => result.cancelled)) assert.equal(terminal.status, "cancelled");
    assert.equal((await cancelJob(fixture.root, jobId)).cancelled, false);
    assert.deepEqual((await getJobStatus(fixture.root, jobId)).job, terminal);
  }
});

test("repeated termination wins over a later execution timeout during escalation", { skip: process.platform === "win32" }, async (t) => {
  const fixture = workspace(t);
  const started = await startJob(fixture.root, [process.execPath, "-e",
    "process.on('SIGTERM', () => {}); console.log('ready'); setTimeout(() => {}, 10000)"],
  { timeoutMs: 600, spawn: () => ({ pid: process.pid, unref() {} }) });
  const state = JSON.parse(fs.readFileSync(jobPaths(fixture.root, started.job.jobId).statePath));
  let requested = false;
  await runJobWorker({ root: fixture.root, jobId: state.jobId, instanceId: state.instanceId,
    logWriterFactory: () => ({ totalBytes: 0, write() {
      if (requested) return;
      requested = true;
      process.emit("SIGTERM");
      process.emit("SIGTERM");
    } })
  });
  const terminal = (await getJobStatus(fixture.root, started.job.jobId)).job;
  assert.equal(requested, true);
  assert.equal(terminal.status, "cancelled", JSON.stringify(terminal));
  assert.equal(terminal.timedOut, false);
  assert.equal(terminal.terminationReason, "cancelled");
});

test("escalation removes owned descendants after leader exit and leaves an unrelated process alive", { skip: process.platform === "win32" }, async (t) => {
  const fixture = workspace(t);
  const unrelated = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore", detached: true });
  const unrelatedClosed = new Promise((resolve) => unrelated.once("close", resolve));
  t.after(async () => { unrelated.kill("SIGKILL"); await unrelatedClosed; });
  const descendant = "process.on('SIGTERM', () => {}); console.log('ready'); setTimeout(() => {}, 10000)";
  const script = `const {spawn}=require('node:child_process'); const child=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore','pipe','ignore']}); child.stdout.once('data',()=>console.log('descendant='+child.pid)); setInterval(()=>{},1000);`;
  const started = await fixture.start([process.execPath, "-e", script]);
  const output = await waitOutput(fixture.root, started.job.jobId, /descendant=(\d+)/u);
  const descendantPid = Number(/descendant=(\d+)/u.exec(output)[1]);
  const paths = jobPaths(fixture.root, started.job.jobId);
  const state = JSON.parse(fs.readFileSync(paths.statePath));
  // Forging a matching group ID is insufficient: its leader must be this worker's child.
  fs.writeFileSync(paths.statePath, JSON.stringify({ ...state, pid: unrelated.pid }));
  assert.equal(ownedProcessGroupMatches(paths.jobDir, state.instanceId, state.workerPid, unrelated.pid), false);
  fs.writeFileSync(paths.statePath, JSON.stringify(state));
  await cancelJob(fixture.root, started.job.jobId);
  const terminal = await waitFor(fixture.root, started.job.jobId, (job) => !active(job));
  assert.equal(terminal.status, "cancelled", JSON.stringify(terminal));
  await waitUntilGone(descendantPid);
  assert.doesNotThrow(() => process.kill(unrelated.pid, 0));
});

function active(job) { return ["starting", "running"].includes(job.status); }
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "as-job-reliability-"));
  const jobs = [];
  t.after(async () => {
    let clean = true;
    for (const jobId of jobs) {
      await cancelJob(root, jobId);
      try { await waitFor(root, jobId, (job) => !active(job)); } catch { clean = false; }
    }
    if (clean) fs.rmSync(root, { recursive: true, force: true });
    else t.diagnostic(`Retained job evidence at ${root}; no unverified process was signalled`);
  });
  return { root, async start(argv, options = {}) {
    const result = await startJob(root, argv, { timeoutMs: 5000, ...options });
    assert.equal(result.ok, true, JSON.stringify(result));
    jobs.push(result.job.jobId);
    return result;
  } };
}

async function waitFor(root, jobId, predicate) {
  const deadline = Date.now() + 5000;
  let last;
  do {
    last = await getJobStatus(root, jobId);
    if (last.ok && predicate(last.job)) return last.job;
    await pause(25);
  } while (Date.now() < deadline);
  throw new Error(`Job deadline exceeded: ${JSON.stringify(last)}`);
}

async function waitOutput(root, jobId, pattern) {
  const deadline = Date.now() + 4000;
  do {
    const result = await readJobDelta(root, jobId);
    if (pattern.test(result.output.stdout)) return result.output.stdout;
    await pause(25);
  } while (Date.now() < deadline);
  throw new Error(`Output deadline exceeded: ${JSON.stringify(await getJobStatus(root, jobId))}`);
}

async function waitUntilGone(pid) {
  const deadline = Date.now() + 2000;
  do {
    try { process.kill(pid, 0); } catch (error) { if (error.code === "ESRCH") return; throw error; }
    await pause(25);
  } while (Date.now() < deadline);
  assert.fail(`Owned descendant ${pid} still exists`);
}
