import test from "node:test";
import assert from "node:assert/strict";
import { latencyStats, runLatencyBenchmark } from "../scripts/cli-latency-benchmark.js";

test("latency percentiles use all samples and reject invalid measurements", () => {
  assert.deepEqual(latencyStats([4, 1, 3, 2]), { samples: 4, p50Ms: 2.5, p95Ms: 4 });
  assert.throws(() => latencyStats([]));
  assert.throws(() => latencyStats([NaN]));
  assert.throws(() => runLatencyBenchmark({ samples: 0 }));
  assert.throws(() => runLatencyBenchmark({ warmups: -1 }));
});

test("paired CLI probe separates state modes, timing and contract checks", () => {
  const report = runLatencyBenchmark({ samples: 1, warmups: 0, cases: [{ name: "pwd", args: ["pwd", "--compact"] }] });
  assert.equal(report.protocolVersion, "agentshell.cli-latency-benchmark.v1");
  assert.equal(report.results.length, 2);
  assert.deepEqual(report.results.map((result) => result.mode), ["fresh-state", "warm-state"]);
  for (const result of report.results) {
    assert.equal(result.before.samples, 1);
    assert.equal(result.after.samples, 1);
    assert.equal(result.contract.ok, true);
    assert.equal(result.contract.protocolVersion, "agentshell.pwd.v1");
    assert.ok(result.diagnostic.totalMs > 0);
  }
});
