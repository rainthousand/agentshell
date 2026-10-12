#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CASES = [
  { name: "pwd", args: ["pwd", "--compact"] },
  { name: "read", args: ["read", "package.json", "--head", "2"] },
  { name: "cache-explain", args: ["verify", "cache", "explain", "--compact"] },
  { name: "small-exec", args: ["exec", "--compact", "--", process.execPath, "-e", "console.log(true)"] }
];

export function latencyStats(values) {
  if (!values.length || values.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error("Latency samples must be finite nonnegative numbers");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    samples: sorted.length,
    p50Ms: round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2),
    p95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1])
  };
}

export function runLatencyBenchmark({ before = ROOT, after = ROOT, samples = 10, warmups = 2, cases = CASES,
  fixtureParent = os.tmpdir(), beforeExecutable = null, afterExecutable = null } = {}) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 100
    || !Number.isInteger(warmups) || warmups < 0 || warmups > 10) {
    throw new Error("Use 1-100 samples and 0-10 warmups");
  }
  const fixture = fs.mkdtempSync(path.join(path.resolve(fixtureParent), "agentshell-latency-"));
  const roots = { before: path.resolve(before), after: path.resolve(after) };
  const executables = { before: beforeExecutable, after: afterExecutable };
  const env = { ...process.env, HOME: fixture, CODEX_HOME: path.join(fixture, ".codex") };
  for (const key of ["NODE_DEBUG", "NODE_OPTIONS", "AGENTSHELL_DASHBOARD_GLOBAL_SERVICE", "AGENTSHELL_TRACE_TIMING", "AGENTSHELL_PACKAGE_ROOT"]) delete env[key];
  const results = [];
  try {
    for (const mode of ["fresh-state", "warm-state"]) {
      for (const scenario of cases) {
        const times = { before: [], after: [] };
        const contracts = {};
        for (const arm of ["before", "after"]) {
          const cwd = path.join(fixture, arm);
          fs.mkdirSync(cwd, { recursive: true });
          fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "latency-fixture", scripts: { test: "node --test" } }));
          for (let index = 0; index < 100; index += 1) {
            fs.writeFileSync(path.join(cwd, `module-${index}.js`), `export const value = ${index};\n`);
          }
        }
        for (let index = -warmups; index < samples; index += 1) {
          for (const arm of index % 2 === 0 ? ["before", "after"] : ["after", "before"]) {
            const cwd = path.join(fixture, arm);
            if (mode === "fresh-state") fs.rmSync(path.join(cwd, ".agentshell"), { recursive: true, force: true });
            const result = invoke(roots[arm], scenario.args, cwd, env, executables[arm]);
            contracts[arm] = result.contract;
            if (index >= 0) times[arm].push(result.durationMs);
          }
          if (JSON.stringify(contracts.before) !== JSON.stringify(contracts.after)) {
            throw new Error(`Contract mismatch for ${scenario.name}`);
          }
        }
        const diagnostic = invoke(roots.after, scenario.args, path.join(fixture, "after"), {
          ...env, AGENTSHELL_TRACE_TIMING: "1", NODE_DEBUG: "esm"
        }, executables.after);
        const baselineModules = invoke(roots.before, scenario.args, path.join(fixture, "before"), { ...env, NODE_DEBUG: "esm" }, executables.before).modules;
        const baseline = latencyStats(times.before);
        const current = latencyStats(times.after);
        results.push({ command: scenario.name, mode, before: { ...baseline, modules: baselineModules },
          after: { ...current, modules: diagnostic.modules },
          p50ReductionPercent: round((1 - current.p50Ms / baseline.p50Ms) * 100),
          contract: contracts.after, diagnostic: diagnostic.timing });
      }
    }
    return {
      protocolVersion: "agentshell.cli-latency-benchmark.v1", samples, warmups,
      environment: { node: process.version, platform: `${process.platform}/${process.arch}`, loadAverage: os.loadavg() },
      scope: "New CLI process per call; fresh/warm local state, not cold filesystem or persistent-process latency.",
      telemetry: "Events enabled. Global workspace registration follows CLI path policy; HOME is isolated. Non-temporary fixtureParent includes registration and dashboard costs.",
      runtime: { before: beforeExecutable ? "standalone" : "node-source", after: afterExecutable ? "standalone" : "node-source" },
      timing: "Wall-clock samples exclude diagnostics. Separate traced probes include instrumentation overhead.",
      results
    };
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

function invoke(root, args, cwd, env, executable = null) {
  const started = performance.now();
  const child = spawnSync(executable ? path.resolve(executable) : process.execPath,
    executable ? args : [path.join(root, "src/cli.js"), ...args], {
    cwd, env: { ...env, AGENTSHELL_PACKAGE_ROOT: root }, encoding: "utf8", timeout: 30_000, maxBuffer: 8 * 1024 * 1024
  });
  const durationMs = performance.now() - started;
  if (child.error || child.signal) throw child.error || new Error(`CLI terminated: ${child.signal}`);
  const output = JSON.parse(child.stdout);
  if (child.status !== 0 || output.ok !== true || !output.protocolVersion) {
    throw new Error(`Unexpected CLI outcome for ${args[0]}: ${child.status}`);
  }
  const timingLine = child.stderr.split("\n").find((line) => line.startsWith("AGENTSHELL_TIMING "));
  return {
    durationMs,
    contract: { status: child.status, ok: output.ok, protocolVersion: output.protocolVersion },
    modules: new Set([...child.stderr.matchAll(/Translating StandardModule (file:\/\/\S+)/g)].map((match) => match[1])).size,
    timing: timingLine ? JSON.parse(timingLine.slice("AGENTSHELL_TIMING ".length)) : null
  };
}

function round(value) { return Math.round(value * 100) / 100; }

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [before, after, count = "10", output] = process.argv.slice(2);
    const report = runLatencyBenchmark({ before: before || ROOT, after: after || ROOT, samples: Number(count) });
    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (output) fs.writeFileSync(path.resolve(output), text, { mode: 0o600 });
    else process.stdout.write(text);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
