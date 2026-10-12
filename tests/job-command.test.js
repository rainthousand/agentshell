import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { jobCommand, parseJobArgs } from "../src/commands/job.js";
import { JOB_PROTOCOL_VERSION } from "../src/core/job-manager.js";

test("job command parser requires an explicit argv separator", () => {
  const missing = parseJobArgs("start", ["node", "script.js"]);
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "INVALID_ARGUMENT");
  assert.equal(missing.error.details.shellInterpolation, false);

  const parsed = parseJobArgs("start", ["--timeout-ms", "5000", "--", "node", "script.js", "value with spaces"]);
  assert.deepEqual(parsed, {
    ok: true,
    value: {
      argv: ["node", "script.js", "value with spaces"],
      options: { timeoutMs: 5000 }
    }
  });
});

test("job command parser handles status, delta, cancel, and invalid options", () => {
  assert.deepEqual(parseJobArgs("status", ["job-12345678", "--compact"]), { ok: true, value: { jobId: "job-12345678" } });
  assert.deepEqual(parseJobArgs("cancel", ["job-12345678"]), { ok: true, value: { jobId: "job-12345678" } });
  assert.deepEqual(parseJobArgs("delta", ["job-12345678", "--cursor", "abc", "--max-bytes", "4096"]), {
    ok: true,
    value: { jobId: "job-12345678", cursor: "abc", options: { maxBytes: 4096 } }
  });
  assert.equal(parseJobArgs("start", ["--shell", "bash", "--", "echo"]).ok, false);
  assert.equal(parseJobArgs("unknown", []).ok, false);
});

test("job command exposes the four lifecycle actions without public CLI wiring", async (t) => {
  const base = fs.mkdtempSync("/tmp/as-job-command-");
  const root = `${base}/workspace`;
  fs.mkdirSync(root);
  const jobs = [];
  t.after(() => cleanupFixture(t, base, root, jobs));

  const started = await jobCommand(root, "start", ["--timeout-ms", "15000", "--", process.execPath, "-e", "console.log('command-ok')"]);
  assert.equal(started.ok, true);
  assert.equal(started.protocolVersion, JOB_PROTOCOL_VERSION);
  assertPublicJobSchema(started.job);
  const jobId = started.job.jobId;
  jobs.push(jobId);

  let status;
  for (let attempt = 0; attempt < 600; attempt += 1) {
    status = await jobCommand(root, "status", [jobId]);
    if (status.ok && ["completed", "failed"].includes(status.job.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (status?.job?.status === "running") await jobCommand(root, "cancel", [jobId]);
  assert.equal(status.ok, true);
  assert.equal(status.job.status, "completed");
  assertPublicJobSchema(status.job);

  const delta = await jobCommand(root, "delta", [jobId]);
  assert.equal(delta.ok, true);
  assertPublicJobSchema(delta.job);
  assert.match(delta.output.stdout, /command-ok/u);
  const empty = await jobCommand(root, "delta", [jobId, "--cursor", delta.cursor]);
  assert.equal(empty.bytesRead, 0);
  const cancelled = await jobCommand(root, "cancel", [jobId]);
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.cancelled, false);
  assertPublicJobSchema(cancelled.job);
});

test("job schema fixes protocol version and lifecycle states", () => {
  const schema = JSON.parse(fs.readFileSync(new URL("../schemas/job.schema.json", import.meta.url), "utf8"));
  assert.equal(schema.$defs.base.properties.protocolVersion.const, JOB_PROTOCOL_VERSION);
  assert.equal(schema.$defs.base.properties.schemaVersion.const, 1);
  assert.deepEqual(schema.$defs.base.properties.action.enum, ["start", "status", "delta", "cancel"]);
  assert.equal(schema.$defs.job.properties.status.enum.includes("timed_out"), true);
  assert.equal(schema.$defs.job.properties.diagnostics.$ref, "#/$defs/diagnostics");
  assert.deepEqual(schema.$defs.diagnostics.type, ["object", "null"]);
  assert.deepEqual(schema.$defs.diagnostics.required, ["phase"]);
  assert.equal(schema.$defs.diagnostics.additionalProperties, false);
  assert.equal(schema.$defs.cancel.allOf[1].properties.signalSent.type, "boolean");
});

function assertPublicJobSchema(job) {
  const schema = JSON.parse(fs.readFileSync(new URL("../schemas/job.schema.json", import.meta.url), "utf8"));
  assert.equal(schema.$defs.job.additionalProperties, false);
  for (const key of Object.keys(job)) assert.ok(Object.hasOwn(schema.$defs.job.properties, key), `Undeclared job property: ${key}`);
  for (const key of schema.$defs.job.required) assert.ok(Object.hasOwn(job, key), `Missing job property: ${key}`);
  const diagnostics = schema.$defs.diagnostics;
  if (job.diagnostics === null) return;
  for (const key of diagnostics.required) assert.ok(Object.hasOwn(job.diagnostics, key));
  for (const [key, value] of Object.entries(job.diagnostics)) {
    const field = diagnostics.properties[key];
    assert.ok(field, `Undeclared diagnostics property: ${key}`);
    if (field.enum) assert.ok(field.enum.includes(value), `Invalid diagnostics.${key}: ${value}`);
    if (field.type) assert.ok([field.type].flat().includes(value === null ? "null" : typeof value), `Invalid diagnostics.${key} type`);
    if (field.format === "date-time" && value !== null) assert.ok(Number.isFinite(Date.parse(value)), `Invalid diagnostics.${key} date`);
  }
}

test("separate public CLI processes never report short-lived jobs as lost", async (t) => {
  const base = fs.mkdtempSync("/tmp/as-job-cli-race-");
  const root = `${base}/workspace`;
  fs.mkdirSync(root);
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const cli = path.join(packageRoot, "src", "cli.js");
  const env = { ...process.env, AGENTSHELL_PACKAGE_ROOT: packageRoot };
  const jobIds = [];
  t.after(() => cleanupFixture(t, base, root, jobIds));

  for (let iteration = 0; iteration < 6; iteration += 1) {
    const started = runCli(cli, root, env, [
      "job", "start", "--timeout-ms", "15000", "--",
      process.execPath, "-e", `console.log('ready-${iteration}')`
    ]);
    assert.equal(started.ok, true);
    const jobId = started.job.jobId;
    jobIds.push(jobId);
    let terminal = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const status = runCli(cli, root, env, ["job", "status", jobId]);
      assert.notEqual(status.job?.status, "lost", `iteration ${iteration} reported lost on poll ${attempt}`);
      if (["completed", "failed", "cancelled", "timed_out"].includes(status.job?.status)) {
        terminal = status;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(terminal?.job?.status, "completed");
    assert.equal(terminal.job.exitCode, 0);
  }
});

async function cleanupFixture(t, base, root, jobIds) {
  let clean = true;
  for (const jobId of jobIds) {
    await jobCommand(root, "cancel", [jobId]);
    const deadline = Date.now() + 3000;
    let terminal = false;
    do {
      const result = await jobCommand(root, "status", [jobId]);
      terminal = result.ok && ["completed", "failed", "cancelled", "timed_out"].includes(result.job.status);
      if (terminal) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    clean &&= terminal;
  }
  if (clean) fs.rmSync(base, { recursive: true, force: true });
  else t.diagnostic(`Retained job fixture for ownership-safe cleanup: ${base}`);
}

function runCli(cli, cwd, env, args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 10_000,
    shell: false,
    windowsHide: true
  });
  let persistedState = null;
  if (result.error && args[0] === "job" && args[1] === "status") {
    try { persistedState = JSON.parse(fs.readFileSync(path.join(cwd, ".agentshell", "jobs", args[2], "state.json"), "utf8")); } catch {}
  }
  assert.equal(result.error, undefined, JSON.stringify({
    error: result.error?.message, stdout: result.stdout, stderr: result.stderr, persistedState
  }));
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
