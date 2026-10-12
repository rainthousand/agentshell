import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { registerWorkspace, registryPath } from "../src/core/workspace-registry.js";

function fixture(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-heartbeat-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const root = path.join(homeDir, "project");
  fs.mkdirSync(root);
  const options = { homeDir, refreshIntervalMs: 15_000, lockTimeoutMs: 0 };
  const first = registerWorkspace(root, options);
  return { root, options, first, file: registryPath(options) };
}

test("recent valid heartbeat avoids writer lock and preserves bytes", (t) => {
  const { root, options, first, file } = fixture(t);
  const before = fs.readFileSync(file, "utf8");
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid }));
  assert.deepEqual(registerWorkspace(root, options), first);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.throws(() => registerWorkspace(root, { ...options, refreshIntervalMs: 0 }),
    { code: "WORKSPACE_REGISTRY_LOCK_TIMEOUT" });
});

for (const timestamp of ["2000-01-01T00:00:00.000Z", "2999-01-01T00:00:00.000Z", "invalid"]) {
  test(`stale, future or invalid heartbeat is refreshed: ${timestamp}`, (t) => {
    const { root, options, first, file } = fixture(t);
    fs.writeFileSync(file, JSON.stringify({ version: 1, workspaces: [{ ...first, lastSeenAt: timestamp }] }));
    const result = registerWorkspace(root, options);
    assert.notEqual(result.lastSeenAt, timestamp);
    assert.equal(JSON.parse(fs.readFileSync(file)).workspaces.length, 1);
  });
}

test("heartbeat repairs registry shape, duplicates, permissions and removal", (t) => {
  const { root, options, first, file } = fixture(t);
  for (const workspaces of [[first, first], [first, null], [{ ...first, id: "wrong" }]]) {
    fs.writeFileSync(file, JSON.stringify({ version: 1, workspaces }));
    registerWorkspace(root, options);
    const entries = JSON.parse(fs.readFileSync(file)).workspaces;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, first.id);
  }
  fs.chmodSync(file, 0o644);
  registerWorkspace(root, options);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.unlinkSync(file);
  registerWorkspace(root, options);
  assert.equal(JSON.parse(fs.readFileSync(file)).workspaces.length, 1);
});

test("heartbeat rejects invalid intervals and accepts symlink aliases", (t) => {
  const { root, options, first } = fixture(t);
  for (const refreshIntervalMs of [-1, 0.5, NaN, Infinity, 60001, "1000"]) {
    assert.throws(() => registerWorkspace(root, { ...options, refreshIntervalMs }), RangeError);
  }
  const alias = path.join(options.homeDir, "alias");
  fs.symlinkSync(root, alias);
  assert.deepEqual(registerWorkspace(alias, options), first);
});

test("source CLI reuses heartbeat without losing events or forced lifecycle registration", (t) => {
  const parent = path.resolve(".agentshell");
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, "heartbeat-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project");
  const homeDir = path.join(dir, "home");
  fs.mkdirSync(root);
  fs.mkdirSync(homeDir);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "heartbeat-fixture" }));
  const env = { ...process.env, HOME: homeDir, CODEX_HOME: path.join(homeDir, ".codex") };
  delete env.AGENTSHELL_DASHBOARD_GLOBAL_SERVICE;
  const invoke = args => {
    const result = spawnSync(process.execPath, [path.resolve("src/cli.js"), ...args], {
      cwd: root, env, encoding: "utf8", timeout: 15000
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, true);
  };
  invoke(["pwd", "--compact"]);
  const file = registryPath({ homeDir });
  const first = fs.readFileSync(file, "utf8");
  invoke(["pwd", "--compact"]);
  assert.equal(fs.readFileSync(file, "utf8"), first);
  const eventFile = path.join(root, ".agentshell", "events.jsonl");
  assert.equal(fs.readFileSync(eventFile, "utf8").trim().split("\n").length, 2);
  invoke(["start", "--compact"]);
  assert.notEqual(fs.readFileSync(file, "utf8"), first);
  assert.equal(fs.readFileSync(eventFile, "utf8").trim().split("\n").length, 3);
});
