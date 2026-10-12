#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const [before, after, count = "30", filter = ""] = process.argv.slice(2);
const samples = Number(count);
if (!before || !after || !Number.isInteger(samples) || samples < 1) {
  throw new Error("Usage: node scripts/cli-loading-benchmark.js <before-root> <after-root> [samples=30] [command-prefix]");
}
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-loading-bench-"));
const roots = { before: path.resolve(before), after: path.resolve(after) };
const env = { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1" };
delete env.NODE_DEBUG;
delete env.NODE_OPTIONS;
const cases = [
  ["--version"], ["manual"], ["pwd", "--compact"],
  ["start", "--compact", "--profile"],
  ["read", "package.json", "--head", "2"],
  ["test", "command", "--compact"],
  ["verify", "cache", "explain", "--compact"],
  ["plugin", "status", "--compact", "--home", fixture, "--cache-root", fixture, "--marketplace", fixture]
].filter((args) => args.join(" ").startsWith(filter));
function run(root, args, debug = false) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [path.join(root, "src/cli.js"), ...args], {
    cwd: fixture, encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...env, AGENTSHELL_PACKAGE_ROOT: root, ...(debug ? { NODE_DEBUG: "esm" } : {}) }
  });
  const ms = performance.now() - started;
  if (result.error || result.signal) throw result.error || new Error(result.signal);
  const output = JSON.parse(result.stdout);
  if (!output.protocolVersion) throw new Error(`Missing command protocol: ${result.stdout}`);
  return { ms, status: result.status, protocol: output.protocolVersion, ok: output.ok,
    modules: new Set([...result.stderr.matchAll(/Translating StandardModule (file:\/\/\S+)/g)].map((m) => m[1])).size };
}
function stats(values) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return { medianMs: Number((values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2).toFixed(2)),
    p95Ms: Number(values[Math.ceil(values.length * 0.95) - 1].toFixed(2)) };
}
try {
  fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name: "loading-benchmark", scripts: { test: "node --test" } }));
  const results = [];
  for (const args of cases) {
    const times = { before: [], after: [] };
    const contracts = {};
    for (let index = -5; index < samples; index += 1) {
      // Alternate execution order to reduce drift bias on a shared host.
      for (const label of index % 2 === 0 ? ["before", "after"] : ["after", "before"]) {
        const result = run(roots[label], args);
        const contract = { status: result.status, protocol: result.protocol, ok: result.ok };
        contracts[label] = contract;
        if (index >= 0) times[label].push(result.ms);
      }
      if (JSON.stringify(contracts.before) !== JSON.stringify(contracts.after)) {
        throw new Error(`Contract mismatch for ${args.join(" ")}: ${JSON.stringify(contracts)}`);
      }
    }
    const result = { command: args.slice(0, args.indexOf("--home") < 0 ? args.length : args.indexOf("--home")).join(" "),
      before: { ...stats(times.before), modules: run(roots.before, args, true).modules },
      after: { ...stats(times.after), modules: run(roots.after, args, true).modules }, contract: contracts.after };
    results.push(result);
    process.stderr.write(`${JSON.stringify(result)}\n`);
  }
  console.log(JSON.stringify({ node: process.version, platform: `${process.platform}/${process.arch}`, samples,
    warmups: 5, telemetry: false, results }, null, 2));
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
