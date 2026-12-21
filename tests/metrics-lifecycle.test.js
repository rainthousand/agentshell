import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectVerifiedSavingsContributions, aggregateVerifiedSavings } from "../src/core/verified-savings.js";
import { updateVerifiedSavingsLedger } from "../src/core/verified-savings-ledger.js";
import { createTestResultCacheContext, writeTestResultCacheFromContext, findTestResultCacheFromContext, findRelatedTestFilesCacheFromContext } from "../src/core/cache.js";
import { appendOperation, appendEvent, writeLog } from "../src/core/store.js";
import { metrics } from "../src/commands/metrics.js";

const at = "2026-08-24T00:00:00Z";
const incomplete = [
  { timedOut: true }, { cancelled: true }, { canceled: true },
  { truncated: true }, { outputTruncated: true }, { signal: "SIGTERM" },
  { spawnError: "ENOENT" }, { cleanupIncomplete: true }, { baselineComplete: false }
];

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-metrics-lifecycle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

for (const flag of incomplete) {
  for (const nested of [false, true]) {
    const lifecycle = nested ? { execution: flag } : flag;
    test(`incomplete ${JSON.stringify(lifecycle)} cannot contribute or poison baselines`, (t) => {
      const operations = Array.from({ length: 3 }, (_, index) => ({
        id: `miss-${index}`, type: "verify", cacheKey: "test", durationMs: 1000,
        rawOutputChars: 4000, createdAt: at, ...lifecycle
      }));
      operations.push({ id: "hit", type: "verify", cacheKey: "test", cacheHit: true, durationMs: 10, createdAt: at });
      const events = [{ operationIds: ["miss-0"], outputChars: 40, createdAt: at }];
      const contribution = collectVerifiedSavingsContributions([{ operations, events }], { hashKeys: true });
      assert.equal(contribution.operations.length, 1);
      assert.deepEqual(contribution.events, []);
      assert.deepEqual(contribution.time, []);
      const ledger = updateVerifiedSavingsLedger(contribution, { home: temporary(t), timeZone: "UTC" });
      assert.equal(ledger.allTime.contextTokens, 0);
      assert.equal(ledger.allTime.timeMs, 0);

      const clean = operations.map(({ execution, ...operation }) => {
        for (const key of Object.keys(flag)) delete operation[key];
        return { ...operation, exitCode: 1 };
      });
      clean[3] = { ...clean[3], ...lifecycle };
      const rejectedHit = collectVerifiedSavingsContributions([{ operations: clean, events: [] }]);
      assert.deepEqual(rejectedHit.time, []);
    });

    test(`test cache rejects ${JSON.stringify(lifecycle)} on writes and reads`, (t) => {
      const root = temporary(t);
      const packagePath = path.join(root, "package.json");
      fs.writeFileSync(packagePath, '{"name":"fixture"}');
      fs.writeFileSync(path.join(root, "test.js"), "throw new Error('complete failure');");
      writeLog(root, "failure", "failed", "");
      const context = createTestResultCacheContext(root, { type: "test", command: "node test.js", packagePath });
      const input = { result: { exitCode: 1, stdout: "failed", stderr: "", ...lifecycle }, summary: {}, relatedFiles: ["test.js"], logRef: "failure" };
      assert.equal(writeTestResultCacheFromContext(context, input), null);
      input.result = { exitCode: 1, stdout: "failed", stderr: "" };
      assert.ok(writeTestResultCacheFromContext(context, input));
      assert.equal(findTestResultCacheFromContext(context).cacheHit, true);
      Object.assign(context.entries[0], lifecycle);
      assert.equal(findTestResultCacheFromContext(context).cacheHit, false);
      assert.equal(findRelatedTestFilesCacheFromContext(context).cacheHit, false);
      const fresh = createTestResultCacheContext(root, { type: "test", command: "node test.js", packagePath });
      assert.equal(fresh.entries.length, 1);
    });
  }
}

test("complete failures retain context and cache time savings", () => {
  const operations = Array.from({ length: 4 }, (_, index) => ({
    id: String(index), type: "verify", exitCode: 1, ok: false, cacheKey: "test",
    cacheHit: index === 3, durationMs: index === 3 ? 10 : 1000,
    rawOutputChars: 4000, createdAt: at
  }));
  const values = collectVerifiedSavingsContributions([{ operations, events: [{ operationIds: ["3"], outputChars: 40, createdAt: at }] }]);
  assert.equal(values.time[0].savedMs, 990);
  assert.equal(aggregateVerifiedSavings(values).allTime.contextTokens, 990);
});

test("metrics preserve negative diagnostics without synthesizing read/search/exec baselines", async (t) => {
  const root = temporary(t);
  for (const command of ["read", "search", "exec"]) {
    appendOperation(root, { id: command, type: command, rawOutputChars: 9000 });
    appendEvent(root, { command, operationIds: [command], outputChars: 100 });
  }
  let report = await metrics(root);
  assert.equal(report.tokenAccounting.rawCommandBaseline.outputChars, null);
  assert.equal(report.tokenAccounting.verifiedContextSaved.outputChars, null);
  assert.deepEqual(report.tokenAccounting.unsupportedBaselineOperationTypes, ["exec", "read", "search"]);
  assert.equal(report.totals.agentShellOutputChars, 300);
  appendOperation(root, { id: "failure", type: "verify", exitCode: 1, rawOutputChars: 4 });
  appendEvent(root, { command: "verify", operationIds: ["failure"], outputChars: 40 });
  report = await metrics(root);
  assert.equal(report.savings.charsSavedVsRawVerify, -36);
  assert.equal(report.tokenAccounting.verifiedContextSaved.estimatedTokens, -9);
  appendOperation(root, { id: "timeout", type: "verify", rawOutputChars: 90000, execution: { timedOut: true } });
  appendEvent(root, { command: "verify", operationIds: ["timeout"], outputChars: 100 });
  report = await metrics(root);
  assert.equal(report.totals.verifyRawOutputChars, 4);
  assert.equal(report.savings.charsSavedVsRawVerify, -36);
});
