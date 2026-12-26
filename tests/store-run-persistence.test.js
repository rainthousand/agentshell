import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  appendRunCommandStats, appendRunNode, clearActiveRun, createRun,
  readActiveRun, readRuns
} from "../src/core/store.js";

const storeUrl = new URL("../src/core/store.js", import.meta.url).href;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-store-run-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function archive(root) {
  const file = path.join(root, ".agentshell/runs.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
}

test("updates stay active; switching and clearing archive exactly the final state", (t) => {
  const root = fixture(t);
  const first = createRun(root, { type: "plan" });
  appendRunNode(root, first.id, { type: "verify", ok: true, operationId: "op-one" });
  appendRunCommandStats(root, first.id, { command: "test", marker: 1 });
  assert.deepEqual(archive(root), []);
  const final = readActiveRun(root);
  assert.deepEqual(readRuns(root), [final]);
  const second = createRun(root, { type: "plan" });
  assert.deepEqual(archive(root), [final]);
  assert.deepEqual(readRuns(root).map((run) => run.id), [first.id, second.id]);
  assert.deepEqual(clearActiveRun(root), second);
  assert.equal(readActiveRun(root), null);
  assert.deepEqual(archive(root), [final, second]);
  assert.equal(clearActiveRun(root), null);
  assert.equal(archive(root).length, 2);
});

test("legacy dedupe keeps latest occurrence of every run and compacts only on mutation", (t) => {
  const root = fixture(t);
  const active = createRun(root, { type: "plan" });
  const file = path.join(root, ".agentshell/runs.jsonl");
  const values = [{ ...active, id: "old", status: "failing" }, active,
    { ...active, id: "other" }, { ...active, id: "old", status: "passed" }];
  const original = values.map(JSON.stringify).join("\n") + "\n";
  fs.writeFileSync(file, original);
  const runs = readRuns(root);
  assert.deepEqual(runs.map((run) => run.id), ["other", "old", active.id]);
  assert.equal(runs.find((run) => run.id === "old").status, "passed");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  appendRunCommandStats(root, active.id, { marker: "new" });
  assert.equal(archive(root).length, 3);
  clearActiveRun(root);
  assert.equal(archive(root).length, 3);
  assert.equal(archive(root).at(-1).commandStats[0].marker, "new");
});

test("read-only calls do not create or modify state or evidence", (t) => {
  const root = fixture(t);
  assert.deepEqual(readRuns(root), []);
  assert.equal(readActiveRun(root), null);
  assert.equal(clearActiveRun(root), null);
  assert.deepEqual(fs.readdirSync(root), []);
  createRun(root, { type: "plan" });
  const dir = path.join(root, ".agentshell");
  for (const name of ["events.jsonl", "history.jsonl", "snapshots/undo", "logs/evidence"]) {
    fs.writeFileSync(path.join(dir, name), "preserve\n");
  }
  const before = fs.readdirSync(dir, { recursive: true }).sort();
  const activeFile = path.join(dir, "active-run.json");
  const stat = fs.statSync(activeFile);
  readRuns(root);
  readActiveRun(root);
  assert.deepEqual(fs.readdirSync(dir, { recursive: true }).sort(), before);
  assert.equal(fs.statSync(activeFile).mtimeMs, stat.mtimeMs);
  clearActiveRun(root);
  for (const name of ["events.jsonl", "history.jsonl", "snapshots/undo", "logs/evidence"]) {
    assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), "preserve\n");
  }
});

test("concurrent subprocess stat updates do not lose updates or expose partial active JSON", async (t) => {
  const root = fixture(t);
  const run = createRun(root, { type: "plan" });
  const workers = Array.from({ length: 8 }, (_, worker) => new Promise((resolve, reject) => {
    const source = `import { appendRunCommandStats, readActiveRun } from ${JSON.stringify(storeUrl)};
      for (let i = 0; i < 30; i++) {
        appendRunCommandStats(${JSON.stringify(root)}, ${JSON.stringify(run.id)}, { marker: '${worker}-' + i });
        if (!readActiveRun(${JSON.stringify(root)})) throw new Error('missing active');
      }`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", source]);
    let stderr = "";
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(stderr)));
  }));
  await Promise.all(workers);
  const final = readActiveRun(root);
  assert.equal(final.commandStats.length, 240);
  assert.equal(new Set(final.commandStats.map((item) => item.marker)).size, 240);
  assert.deepEqual(archive(root), []);
  assert.equal(fs.readdirSync(path.join(root, ".agentshell")).some((name) => name.endsWith(".tmp") || name === "run.lock"), false);
});

test("dead stale owner is reclaimed; live and unknown owners fail closed", (t) => {
  const root = fixture(t);
  const run = createRun(root, { type: "plan" });
  const dead = spawnSync(process.execPath, ["-e", "" ]).pid;
  const lock = path.join(root, ".agentshell/run.lock");
  fs.mkdirSync(lock);
  const owner = path.join(lock, `${dead}-00000000-0000-0000-0000-000000000000`);
  fs.writeFileSync(owner, os.hostname());
  fs.utimesSync(owner, new Date(0), new Date(0));
  appendRunCommandStats(root, run.id, { marker: "recovered" });
  assert.equal(readActiveRun(root).commandStats.length, 1);
  for (const name of [`${process.pid}-00000000-0000-0000-0000-000000000000`, "unknown"]) {
    fs.mkdirSync(lock);
    const file = path.join(lock, name);
    fs.writeFileSync(file, os.hostname());
    fs.utimesSync(file, new Date(0), new Date(0));
    assert.throws(() => appendRunCommandStats(root, run.id, {}), /Timed out/);
    assert.equal(fs.existsSync(file), true);
    fs.rmSync(lock, { recursive: true });
  }
});

test("malformed legacy archive is never overwritten during migration", (t) => {
  const root = fixture(t);
  const run = createRun(root, { type: "plan" });
  const file = path.join(root, ".agentshell/runs.jsonl");
  fs.writeFileSync(file, '{"id":"keep"}\n{broken\n');
  assert.throws(() => appendRunNode(root, run.id, {}), SyntaxError);
  assert.equal(fs.readFileSync(file, "utf8"), '{"id":"keep"}\n{broken\n');
  assert.deepEqual(readActiveRun(root), run);
});
