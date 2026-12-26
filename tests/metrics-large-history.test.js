import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { metrics } from "../src/commands/metrics.js";

test("metrics freshness handles histories beyond the function argument limit", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-large-history-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, ".agentshell");
  fs.mkdirSync(state);
  const latestAt = new Date().toISOString();
  const count = 200_000;
  const event = JSON.stringify({ command: "read", ok: true, outputChars: 1, createdAt: "2020-01-01T00:00:00Z" });
  fs.writeFileSync(path.join(state, "events.jsonl"), `${event}\n`.repeat(count));
  fs.writeFileSync(path.join(state, "history.jsonl"), `${JSON.stringify({
    id: "latest-operation", type: "verify", createdAt: "2021-01-01T00:00:00Z"
  })}\n`);
  fs.writeFileSync(path.join(state, "active-run.json"), JSON.stringify({
    id: "latest-run", status: "in_progress", startedAt: latestAt, updatedAt: latestAt,
    nodes: [], commandStats: [], operationIds: []
  }));
  const report = await metrics(root, { compact: true });
  assert.equal(report.ok, true);
  assert.equal(report.window.events, count);
  assert.equal(report.dashboard.freshness.status, "fresh");
  assert.equal(report.dashboard.freshness.latestAt, latestAt);
});
