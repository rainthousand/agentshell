#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-everyday-bench-"));
const samples = 10;
const cases = [
  { name: "scalar", query: "true" },
  { name: "array-500", query: '[range(500) | {id:., state:"ready", durationMs:42}]' },
  { name: "records-1000", query: 'range(1000) | {id:., state:"ready"}', compact: true }
];
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { medianMs: Number(((sorted[4] + sorted[5]) / 2).toFixed(2)), p95Ms: Number(sorted[9].toFixed(2)) };
};
try {
  const results = [];
  for (const fixture of cases) {
    const args = [fixture.compact ? "-nc" : "-n", fixture.query];
    const times = { raw: [], agentShell: [] };
    const outputs = {};
    for (let run = -2; run < samples; run++) {
      for (const arm of run % 2 ? ["raw", "agentShell"] : ["agentShell", "raw"]) {
        const start = performance.now();
        const result = spawnSync(arm === "raw" ? "jq" : process.execPath,
          arm === "raw" ? args : [path.join(root, "src/cli.js"), "exec", "--compact", "--", "jq", ...args],
          { cwd: temporary, encoding: "utf8", timeout: 30000, maxBuffer: 2 * 1024 * 1024,
            env: { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1" } });
        if (result.error || result.status !== 0) throw new Error(`Benchmark ${fixture.name}/${arm} failed`);
        if (run >= 0) times[arm].push(performance.now() - start);
        outputs[arm] = result.stdout;
      }
    }
    const response = JSON.parse(outputs.agentShell);
    const summary = response.highNoiseSummary;
    const tiny = response.mode === "tiny";
    if (tiny) {
      if (fixture.name !== "scalar" || response.summary?.stdout?.trim() !== "true" || response.truncated) {
        throw new Error("Benchmark tiny result lost the exact scalar answer");
      }
    } else if (!summary?.details?.complete) throw new Error("Benchmark output unexpectedly incomplete");
    const rawTokens = Math.ceil(outputs.raw.length / 4);
    const agentTokens = Math.ceil(outputs.agentShell.length / 4);
    results.push({ fixture: fixture.name, rawEstimatedTokens: rawTokens, agentShellEstimatedTokens: agentTokens,
      savedEstimatedTokens: rawTokens - agentTokens, reductionPercent: Number(((1 - agentTokens / rawTokens) * 100).toFixed(2)),
      raw: stats(times.raw), agentShell: stats(times.agentShell), mode: tiny ? "tiny" : "structured",
      status: tiny ? response.summary.status : summary.status,
      recordCount: tiny ? 1 : summary.details.recordCount, originalOutputRetainedInLocalLog: true });
  }
  console.log(JSON.stringify({ samples, warmups: 2, unit: "characters/4 estimate, full CLI stdout",
    scope: "Synthetic jq tasks; subprocess wall time, not model latency or real-user savings. Raw returns values; summary returns structure with bounded preview and local log.", results }, null, 2));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
