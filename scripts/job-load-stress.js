#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { cancelJob, getJobStatus, jobPaths } from "../src/core/job-manager.js";

const { values } = parseArgs({ options: {
  jobs: { type: "string", default: "6" },
  concurrency: { type: "string", default: "2" },
  "deadline-ms": { type: "string", default: "45000" }
} });
const bounded = (name, min, max) => {
  const value = Number(values[name]);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be ${min}..${max}`);
  return value;
};
const count = bounded("jobs", 1, 24);
const concurrency = bounded("concurrency", 1, 2);
const budgetMs = bounded("deadline-ms", 5000, 120000);
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-job-stress-"));
const startedAt = Date.now();
const deadline = startedAt + budgetMs;
const liveCli = new Set();
const results = [];
let next = 0;
let interrupted = false;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isTerminal = (job) => job && !["starting", "running"].includes(job.status);
const stop = () => { interrupted = true; for (const child of liveCli) child.kill("SIGKILL"); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

function runCli(args) {
  return new Promise((resolve, reject) => {
    if (interrupted || Date.now() >= deadline) return reject(new Error("Stress deadline or interrupt"));
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: root, env: { ...process.env, AGENTSHELL_PACKAGE_ROOT: path.dirname(path.dirname(cli)) },
      stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true
    });
    liveCli.add(child);
    const chunks = [];
    let bytes = 0;
    let failure = null;
    const timer = setTimeout(() => { failure = new Error(`CLI deadline: ${args.slice(0, 2).join(" ")}`); child.kill("SIGKILL"); },
      Math.min(10000, Math.max(1, deadline - Date.now())));
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes <= 512 * 1024) chunks.push(chunk);
      else { failure = new Error("CLI output limit"); child.kill("SIGKILL"); }
    });
    child.stderr.resume();
    child.once("error", (error) => { failure = error; });
    child.once("close", (code) => {
      clearTimeout(timer);
      liveCli.delete(child);
      if (failure) return reject(failure);
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (code !== 0 || !result.ok) throw new Error(JSON.stringify(result));
        resolve(result);
      } catch (error) { reject(error); }
    });
  });
}

async function scenario(index) {
  const kinds = ["eof", "output", "cancel", "timeout", "failure", "short"];
  const kind = kinds[index % kinds.length];
  const scripts = {
    eof: "process.stdin.resume(); process.stdin.on('end',()=>console.log('eof'))",
    output: "process.stdout.write('x'.repeat(12288)); process.stderr.write('y'.repeat(12288))",
    cancel: "console.log('ready'); setTimeout(()=>{},5000)",
    timeout: "setTimeout(()=>{},5000)",
    failure: "process.exitCode=7",
    short: "console.log('short')"
  };
  const expected = { cancel: "cancelled", timeout: "timed_out", failure: "failed" }[kind] || "completed";
  const sample = { index, kind, expected, jobId: null, ok: false };
  const start = Date.now();
  try {
    const result = await runCli(["job", "start", "--max-jobs", String(concurrency), "--timeout-ms", kind === "timeout" ? "150" : "5000",
      "--segment-bytes", "1024", "--max-segments", "2", "--", process.execPath, "-e", scripts[kind]]);
    sample.startCallMs = Date.now() - start;
    sample.jobId = result.job.jobId;
    if (kind === "cancel") await runCli(["job", "cancel", sample.jobId]);
    let status = result;
    while (!isTerminal(status.job)) {
      await pause(50);
      status = await runCli(["job", "status", sample.jobId]);
    }
    sample.status = status.job.status;
    sample.diagnostics = status.job.diagnostics;
    sample.ok = sample.status === expected;
    if (kind === "eof" || kind === "output") {
      const delta = await runCli(["job", "delta", sample.jobId]);
      sample.bytesRead = delta.bytesRead;
      sample.truncated = delta.truncated;
      sample.ok &&= kind === "eof" ? delta.output.stdout === "eof\n"
        : delta.truncated && delta.bytesRead <= 4096 && /^x+$/u.test(delta.output.stdout) && /^y+$/u.test(delta.output.stderr);
    }
  } catch (error) { sample.error = error.message; }
  sample.elapsedMs = Date.now() - start;
  results.push(sample);
}

async function lane() {
  while (next < count && !interrupted && Date.now() < deadline) await scenario(next++);
}

async function cleanup() {
  // Only this invocation's private fixture is enumerated; never scan another workspace or signal stored PIDs.
  const directory = jobPaths(root).jobsDir;
  const ids = fs.existsSync(directory) ? fs.readdirSync(directory).filter((name) => /^job-[a-z0-9-]+$/u.test(name)) : [];
  for (const id of ids) await cancelJob(root, id);
  const cleanupDeadline = Date.now() + 5000;
  let retained = [];
  do {
    retained = [];
    for (const id of ids) {
      const status = await getJobStatus(root, id);
      let state;
      try { state = JSON.parse(fs.readFileSync(jobPaths(root, id).statePath)); } catch {}
      const live = [state?.pid, state?.workerPid].filter((pid) => Number.isInteger(pid) && pid > 1).some((pid) => {
        try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
      });
      if (!status.ok || !isTerminal(status.job) || status.job.status === "lost" || live) retained.push({ jobId: id, job: status.job, live });
    }
    if (retained.length === 0) break;
    await pause(50);
  } while (Date.now() < cleanupDeadline);
  if (retained.length === 0) fs.rmSync(root, { recursive: true, force: true });
  return { complete: retained.length === 0, retainedFixture: retained.length ? root : null, retained };
}

let cleanupResult;
try {
  // Two bounded lanes are the entire load; this is not a CPU or throughput benchmark.
  await Promise.all(Array.from({ length: concurrency }, lane));
} finally {
  cleanupResult = await cleanup();
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
const ok = results.length === count && results.every((sample) => sample.ok) && cleanupResult.complete && !interrupted;
console.log(JSON.stringify({ ok, sourceCli: cli, count, concurrency, budgetMs, elapsedMs: Date.now() - startedAt,
  results: results.sort((a, b) => a.index - b.index), cleanup: cleanupResult }, null, 2));
process.exitCode = ok ? 0 : 1;
