import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const cli = path.resolve("src/cli.js");

test("opt-in phase diagnostics preserve stdout and do not expose project paths", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-timing-private-"));
  try {
    fs.writeFileSync(path.join(fixture, "package.json"), '{"name":"private-fixture"}');
    const run = (enabled) => spawnSync(process.execPath, [cli, "read", "package.json", "--head", "1"], {
      cwd: fixture, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1", AGENTSHELL_TRACE_TIMING: enabled ? "1" : "0", NODE_DEBUG: "" }
    });
    const plain = run(false);
    const traced = run(true);
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(traced.status, 0, traced.stderr);
    assert.equal(plain.stdout, traced.stdout);
    assert.equal(plain.stderr, "");
    assert.doesNotMatch(traced.stderr, /private-fixture|timing-private|package\.json/);
    const report = JSON.parse(traced.stderr.trim().slice("AGENTSHELL_TIMING ".length));
    assert.equal(report.protocolVersion, "agentshell.runtime-timing.v1");
    assert.deepEqual(report.phases.map((phase) => phase.name), [
      "startup-and-runtime-import", "command-import", "command-execute", "compact-budget", "output-serialize-write", "dashboard-finalize"
    ]);
    assert.ok(report.phases.every((phase) => phase.durationMs >= 0));
    const total = report.phases.reduce((sum, phase) => sum + phase.durationMs, 0);
    assert.ok(Math.abs(report.totalMs - total) < 2);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("event persistence and fingerprint spans are diagnosed independently", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-timing-cache-"));
  try {
    fs.writeFileSync(path.join(fixture, "package.json"), '{"name":"timing","scripts":{"test":"node --test"}}');
    fs.writeFileSync(path.join(fixture, "index.js"), 'export const value = 1;\n');
    const result = spawnSync(process.execPath, [cli, "verify", "cache", "explain", "--compact"], {
      cwd: fixture, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "0", AGENTSHELL_TRACE_TIMING: "1", NODE_DEBUG: "" }
    });
    assert.equal(result.status, 0, result.stdout);
    const report = JSON.parse(result.stderr.trim().slice("AGENTSHELL_TIMING ".length));
    assert.ok(report.spans.some((span) => span.name === "cache-fingerprint"));
    assert.ok(report.spans.some((span) => span.name === "event-append"));
    assert.ok(report.phases.some((phase) => phase.name === "telemetry-write"));
    assert.ok(fs.existsSync(path.join(fixture, ".agentshell/events.jsonl")));
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
