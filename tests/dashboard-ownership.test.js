import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { once } from "node:events";
import { pathToFileURL } from "node:url";

import { dashboardStatus, startDashboard, stopDashboard } from "../src/commands/dashboard.js";

const moduleUrl = pathToFileURL(path.resolve(import.meta.dirname, "../src/commands/dashboard.js")).href;
const childSource = `
  import { startDashboard } from ${JSON.stringify(moduleUrl)};
  import fs from 'node:fs';
  import path from 'node:path';
  const [root, runtimeDir, packageRoot] = process.argv.slice(1);
  const session = await startDashboard(root, {
    runtimeDir, home: runtimeDir, packageRoot, port: 0, open: false, monitorParent: false
  });
  process.on('SIGTERM', async () => { await session.close(); process.exit(0); });
  process.send(JSON.parse(fs.readFileSync(path.join(runtimeDir, 'dashboard.json'), 'utf8')));
`;

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-dashboard-owner-"));
  const runtimeDir = path.join(root, "runtime");
  const packageRoot = path.join(root, "package");
  fs.mkdirSync(path.join(packageRoot, ".codex-plugin"), { recursive: true });
  fs.writeFileSync(path.join(packageRoot, ".codex-plugin/plugin.json"), JSON.stringify({ name: "agentshell", version: "fixture-v1" }));
  const options = { runtimeDir, home: runtimeDir, packageRoot, port: 0, open: false, monitorParent: false };
  const child = spawn(process.execPath, ["--input-type=module", "-e", childSource, root, runtimeDir, packageRoot], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "0" }
  });
  const exited = once(child, "exit");
  let stderr = "";
  child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-4000); });
  t.after(async () => {
    // Only terminate the child created by this fixture, never a PID from records.
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = await Promise.race([
    once(child, "message").then(([message]) => message),
    exited.then(() => { throw new Error(`Dashboard fixture exited before ready: ${stderr}`); })
  ]);
  assert.ok(state.processIdentity, "test host must support process start identity");
  const files = [path.join(runtimeDir, "dashboard.json"), path.join(runtimeDir, "dashboard.lock")];
  const write = (nextState = state, owner = nextState) => {
    fs.writeFileSync(files[0], JSON.stringify(nextState));
    fs.writeFileSync(files[1], JSON.stringify({
      pid: owner.pid, instanceId: owner.instanceId, processIdentity: owner.processIdentity
    }));
  };
  const records = () => files.map((file) => fs.readFileSync(file, "utf8"));
  return { root, options, child, exited, state, files, write, records };
}

async function healthServer(t, handler) {
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    handler(request, response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${server.address().port}/`, requests: () => requests };
}

function health(state) {
  return { ok: true, protocolVersion: "agentshell.dashboard.v1", pid: state.pid,
    instanceId: state.instanceId, processIdentity: state.processIdentity };
}

async function assertRefused(action, f) {
  if (action === "claim") {
    await assert.rejects(startDashboard(f.root, f.options), /instance-unverified|owner records changed/);
  } else if (action === "status") {
    assert.equal((await dashboardStatus(f.options)).running, false);
  } else {
    const result = await stopDashboard(f.options);
    assert.equal(result.ok, false);
    assert.equal(result.stopped, false);
  }
  assert.equal(f.child.exitCode, null);
  assert.equal(f.child.signalCode, null);
}

test("unverified live owners never authorize reuse, replacement, status or stop", async (t) => {
  const f = await fixture(t);
  for (const action of ["claim", "status", "stop"]) {
    for (const defect of ["pid", "instanceId", "protocolVersion", "ok", "processIdentity", "legacy", "pid-reuse", "lock-mismatch"]) {
      await t.test(`${action}: ${defect}`, async (t) => {
        const payload = health(f.state);
        let record = { ...f.state };
        if (defect === "legacy") delete record.processIdentity;
        else if (defect === "pid-reuse") record.processIdentity = "previous-process-start";
        else if (defect !== "lock-mismatch") payload[defect] = defect === "pid" ? process.pid : defect === "ok" ? false : "wrong";
        const endpoint = await healthServer(t, (_request, response) => response.end(JSON.stringify(payload)));
        record.url = endpoint.url;
        f.write(record, defect === "lock-mismatch" ? { ...record, instanceId: "different-owner" } : record);
        const before = f.records();
        await assertRefused(action, f);
        assert.deepEqual(f.records(), before);
      });
    }
  }
});

test("health URLs are literal loopback HTTP only and never follow redirects", async (t) => {
  const f = await fixture(t);
  const target = await healthServer(t, (_request, response) => response.end(JSON.stringify(health(f.state))));
  const redirect = await healthServer(t, (_request, response) => {
    response.writeHead(302, { location: target.url + "api/health" });
    response.end();
  });
  const port = new URL(target.url).port;
  for (const action of ["claim", "status", "stop"]) {
    for (const url of [redirect.url, `http://localhost:${port}/`, `http://192.0.2.1:${port}/`,
      `http://127.1:${port}/`, `http://2130706433:${port}/`,
      `https://127.0.0.1:${port}/`, `http://user@127.0.0.1:${port}/`, target.url + "extra"]) {
      f.write({ ...f.state, url });
      const before = f.records();
      await assertRefused(action, f);
      assert.deepEqual(f.records(), before);
    }
  }
  assert.equal(target.requests(), 0);
  assert.equal(redirect.requests(), 3);
});

test("another healthy dashboard endpoint cannot authorize signaling the victim fixture PID", async (t) => {
  const victim = await fixture(t);
  const endpoint = await fixture(t);
  victim.write({ ...victim.state, url: endpoint.state.url });
  const before = victim.records();
  for (const action of ["claim", "status", "stop"]) {
    await assertRefused(action, victim);
    assert.deepEqual(victim.records(), before);
    assert.equal(endpoint.child.exitCode, null);
    assert.equal(endpoint.child.signalCode, null);
  }
});

test("both runtime records are revalidated after an in-flight health request", async (t) => {
  const f = await fixture(t);
  for (const action of ["claim", "status", "stop"]) {
    for (const file of f.files) {
      await t.test(`${action}: ${path.basename(file)}`, async (t) => {
        let after;
        const endpoint = await healthServer(t, (_request, response) => {
          const changed = { ...JSON.parse(fs.readFileSync(file, "utf8")), instanceId: "new-owner" };
          fs.writeFileSync(file, JSON.stringify(changed));
          after = f.records();
          response.end(JSON.stringify(health(f.state)));
        });
        f.write({ ...f.state, url: endpoint.url });
        await assertRefused(action, f);
        assert.deepEqual(f.records(), after);
      });
    }
  }
});

test("healthy identity supports reuse, status and version replacement", async (t) => {
  const f = await fixture(t);
  const reused = await startDashboard(f.root, f.options);
  assert.equal(reused.report.reused, true);
  assert.equal(reused.report.pid, f.child.pid);
  assert.equal((await dashboardStatus(f.options)).running, true);
  fs.writeFileSync(path.join(f.options.packageRoot, ".codex-plugin/plugin.json"), JSON.stringify({ name: "agentshell", version: "fixture-v2" }));
  const replacement = await startDashboard(f.root, f.options);
  try {
    await f.exited;
    assert.equal(replacement.report.reused, false);
    assert.equal(replacement.report.pid, process.pid);
    assert.equal((await dashboardStatus(f.options)).running, true);
  } finally {
    await replacement.close();
  }
});

test("verified stop only signals the fixture owner and cleans dead records", async (t) => {
  const f = await fixture(t);
  const result = await stopDashboard(f.options);
  await f.exited;
  assert.equal(result.ok, true);
  assert.equal(result.stopped, true);
  for (const file of f.files) assert.equal(fs.existsSync(file), false);
});

test("dead legacy state and lock can be cleaned without a health handshake", async (t) => {
  const f = await fixture(t);
  f.child.kill("SIGKILL");
  await f.exited;
  const legacy = { ...f.state };
  delete legacy.processIdentity;
  f.write(legacy);
  const session = await startDashboard(f.root, f.options);
  await session.close();
  for (const file of f.files) assert.equal(fs.existsSync(file), false);
  f.write(legacy);
  assert.equal((await stopDashboard(f.options)).ok, true);
  for (const file of f.files) assert.equal(fs.existsSync(file), false);
});

test("an old live lock without state is never aged out", async (t) => {
  const f = await fixture(t);
  fs.rmSync(f.files[0]);
  fs.utimesSync(f.files[1], new Date(0), new Date(0));
  const before = fs.readFileSync(f.files[1], "utf8");
  await assert.rejects(startDashboard(f.root, f.options), /singleton lock/);
  assert.equal(fs.readFileSync(f.files[1], "utf8"), before);
  assert.equal((await stopDashboard(f.options)).ok, false);
  assert.equal(f.child.signalCode, null);
});

test("open:false lifecycle has no native launch or global name-based termination", async (t) => {
  const f = await fixture(t);
  const source = fs.readFileSync(new URL(moduleUrl), "utf8");
  assert.doesNotMatch(source, /pkill|killall|stopNativeWindows/);
  const reused = await startDashboard(f.root, f.options);
  assert.equal(reused.report.opened, false);
  assert.equal(reused.report.surface, "none");
  await reused.close();
  assert.equal((await dashboardStatus(f.options)).running, true);
  assert.equal((await stopDashboard(f.options)).ok, true);
  await f.exited;
});

test("unavailable process inspection refuses singleton before persisting, but permits ephemeral use", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-dashboard-no-identity-"));
  const runtimeDir = path.join(root, "runtime");
  const options = { runtimeDir, home: runtimeDir, port: 0, open: false, monitorParent: false };
  const originalRead = fs.readFileSync;
  const originalSpawn = childProcess.spawnSync;
  let denied = 0;
  t.mock.method(fs, "readFileSync", function(file, ...args) {
    if (String(file).startsWith("/proc/")) {
      denied += 1;
      throw Object.assign(new Error("fixture permission denied"), { code: "EACCES" });
    }
    return originalRead.call(this, file, ...args);
  });
  t.mock.method(childProcess, "spawnSync", function(command, ...args) {
    if (command === "/bin/ps") {
      denied += 1;
      return { status: null, error: Object.assign(new Error("fixture permission denied"), { code: "EPERM" }) };
    }
    return originalSpawn.call(this, command, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(startDashboard(root, options), /identity unavailable.*refusing persistent singleton/);
    assert.equal(fs.existsSync(runtimeDir), false);
    const ephemeral = await startDashboard(root, { ...options, singleton: false });
    try {
      assert.equal(ephemeral.report.opened, false);
      const payload = await (await fetch(new URL("/api/health", ephemeral.report.url))).json();
      assert.equal(payload.processIdentity, null);
      for (const file of ["dashboard.json", "dashboard.lock"]) {
        assert.equal(fs.existsSync(path.join(runtimeDir, file)), false);
      }
      assert.equal(fs.existsSync(runtimeDir), false);
    } finally {
      await ephemeral.close();
    }
    if (["darwin", "linux"].includes(process.platform)) assert.equal(denied, 2);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
