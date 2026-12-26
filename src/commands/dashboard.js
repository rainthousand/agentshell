import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

import { metrics } from "./metrics.js";
import { resolvePackageRoot } from "../core/package-root.js";
import { readDashboardSnapshotAggregate } from "../core/dashboard-snapshot.js";

const PROTOCOL_VERSION = "agentshell.dashboard.v1";
const DEFAULT_PORT = 4317;
const ASSETS = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
]);

export async function startDashboard(root, options = {}) {
  const instanceId = options.instanceId || crypto.randomUUID();
  options = { ...options, instanceId, processIdentity: processIdentity(process.pid) };
  const singleton = options.singleton !== false;
  if (singleton && !options.processIdentity) {
    throw new Error("Dashboard process identity unavailable; refusing persistent singleton (process inspection may be denied)");
  }
  const runtime = singleton ? runtimePaths(options) : null;
  if (singleton) {
    const existing = await claimDashboard(root, runtime, options);
    if (existing) {
      const launch = launchSurface(existing.url, options);
      return dashboardSession(null, existing, launch, true, async () => {}, options);
    }
  }

  const requestedPort = parsePort(options.port);
  const server = createServer(root, options);
  let address;
  try {
    address = await listen(server, requestedPort);
  } catch (error) {
    if (singleton) releaseRuntime(runtime, process.pid, instanceId);
    throw error;
  }
  const url = `http://127.0.0.1:${address.port}/`;
  const metadata = {
    pid: process.pid,
    instanceId,
    processIdentity: options.processIdentity,
    root: path.resolve(root),
    version: pluginVersion(options),
    globalService: options.globalService === true || process.env.AGENTSHELL_DASHBOARD_GLOBAL_SERVICE === "1",
    port: address.port,
    url,
    startedAt: new Date().toISOString()
  };
  if (singleton) writeJsonAtomic(runtime.state, metadata);
  const launch = launchSurface(url, options);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await closeServer(server);
    if (singleton) releaseRuntime(runtime, process.pid, instanceId);
    if (launch.stop) launch.stop();
  };
  if (singleton && options.monitorParent !== false) monitorParent(close);

  return dashboardSession(server, metadata, launch, false, close, options);
}

export async function dashboardStatus(options = {}) {
  const runtime = runtimePaths(options);
  const records = runtimeRecords(runtime);
  const state = records.state.value;
  const healthy = await verifiedOwner(runtime, records) && ownerStillVerified(runtime, records);
  return {
    ok: true,
    protocolVersion: "agentshell.dashboard-control.v1",
    running: healthy,
    state: healthy ? state : null
  };
}

export async function stopDashboard(options = {}) {
  const runtime = runtimePaths(options);
  const records = runtimeRecords(runtime);
  const state = records.state.value;
  let stopped = true;
  let reason = null;
  if (state?.pid && isProcessAlive(state.pid)) {
    if (state.pid === process.pid || !await verifiedOwner(runtime, records)
      || !ownerStillVerified(runtime, records)) {
      stopped = false;
      reason = "instance-unverified";
    } else {
      try { process.kill(state.pid, "SIGTERM"); } catch {}
      await waitForExit(state.pid, 1500);
      stopped = !isProcessAlive(state.pid);
      if (!stopped) reason = "process-did-not-exit";
    }
  }
  if (stopped && !deadRecords(records)) {
    stopped = false;
    reason = "instance-unverified";
  }
  if (stopped) {
    stopped = removeRecords(runtime, records, true);
    if (!stopped) reason = "owner-records-changed";
  }
  return {
    ok: stopped,
    protocolVersion: "agentshell.dashboard-control.v1",
    stopped: Boolean(state) && stopped,
    previousPid: state?.pid || null,
    ...(reason ? { reason } : {})
  };
}

function dashboardSession(server, metadata, launch, reused, close, options) {
  return {
    server,
    close,
    report: {
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      url: metadata.url,
      host: "127.0.0.1",
      port: metadata.port,
      pid: metadata.pid,
      reused,
      opened: launch.opened,
      surface: launch.surface,
      nativeAppAvailable: fs.existsSync(dashboardApp(options)),
      nativeAppCleanup: launch.stop ? "owned-child"
        : ["menu-bar", "desktop-window"].includes(launch.surface) ? "manual-quit" : "none",
      readOnly: true,
      privacy: {
        localOnly: true,
        networkUpload: false,
        servesFileContents: false,
        servesCommandOutput: false
      },
      nextAction: reused ? "Reused the healthy AgentShell dashboard." : "Dashboard is running as the user-level singleton."
    }
  };
}

function launchSurface(url, options) {
  if (options.open === false) return { opened: false, surface: "none" };
  const preferred = options.surface || (process.platform === "darwin" ? "menubar" : "browser");
  const app = dashboardApp(options);
  if (["menubar", "window"].includes(preferred) && process.platform === "darwin" && fs.existsSync(app)) {
    // Apps launched via `open` are untracked: preserve them for manual Quit.
    if (process.env.AGENTSHELL_DASHBOARD_GLOBAL_SERVICE === "1") {
      return launchManagedNativeApp(app, url, preferred === "window");
    }
    const appArgs = [app, "--args", "--url", url];
    if (preferred === "window") appArgs.push("--show-window");
    const result = spawnSync("open", appArgs, {
      encoding: "utf8"
    });
    if (result.status === 0) return { opened: true, surface: preferred === "window" ? "desktop-window" : "menu-bar" };
  }
  return {
    opened: openUrl(url),
    surface: ["menubar", "window"].includes(preferred) ? "browser-fallback" : "browser"
  };
}

function launchManagedNativeApp(app, url, showWindow) {
  const executable = path.join(app, "Contents", "MacOS", "AgentShellDashboard");
  const args = ["--url", url, ...(showWindow ? ["--show-window"] : [])];
  let stopping = false;
  try {
    const child = spawn(executable, args, { stdio: "ignore" });
    child.once("error", () => {
      if (!stopping) process.exit(1);
    });
    child.once("exit", (code, signal) => {
      if (!stopping && (signal || code !== 0)) process.exit(1);
    });
    return {
      opened: true,
      surface: showWindow ? "desktop-window" : "menu-bar",
      stop() {
        stopping = true;
        if (!child.killed) child.kill("SIGTERM");
      }
    };
  } catch {
    return { opened: false, surface: "browser-fallback" };
  }
}

function runtimePaths(options) {
  const dir = path.resolve(options.runtimeDir || path.join(os.homedir(), ".agentshell"));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    dir,
    lock: path.join(dir, "dashboard.lock"),
    state: path.join(dir, "dashboard.json")
  };
}

async function claimDashboard(root, runtime, options) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const records = runtimeRecords(runtime);
    const state = records.state.value;
    if (state && isProcessAlive(state.pid)) {
      if (!await verifiedOwner(runtime, records) || !ownerStillVerified(runtime, records)) {
        throw new Error("Existing Dashboard instance-unverified; preserving runtime owner records");
      }
      if ((state.globalService || state.root === path.resolve(root)) && state.version === pluginVersion(options)) return state;
      // No await may separate the final record/process check from the signal.
      if (state.pid === process.pid || !ownerStillVerified(runtime, records)) {
        throw new Error("Existing Dashboard instance-unverified; refusing replacement");
      }
      try { process.kill(state.pid, "SIGTERM"); } catch {}
      await waitForExit(state.pid, 1500);
      if (isProcessAlive(state.pid)) {
        throw new Error("Existing AgentShell Dashboard did not stop; refusing to start a competing singleton");
      }
      if (!removeRecords(runtime, records, true)) throw new Error("Dashboard owner records changed during replacement");
    } else if (records.state.exists || records.lock.exists) {
      if (!deadRecords(records)) {
        // A live lock without state may still be starting. Never age out its PID.
        if (!records.state.exists && records.lock.value && isProcessAlive(records.lock.value.pid)) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        throw new Error("Existing Dashboard instance-unverified; preserving runtime owner records");
      }
      if (!removeRecords(runtime, records)) throw new Error("Dashboard owner records changed during cleanup");
    }

    try {
      acquireLock(runtime.lock, { pid: process.pid, instanceId: options.instanceId, processIdentity: options.processIdentity });
      return null;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("Dashboard singleton lock could not be acquired");
}

function acquireLock(file, owner) {
  const descriptor = fs.openSync(file, "wx", 0o600);
  fs.writeFileSync(descriptor, `${JSON.stringify(owner)}\n`);
  fs.closeSync(descriptor);
}

function releaseRuntime(runtime, expectedPid, instanceId) {
  const records = runtimeRecords(runtime);
  const owned = (record) => !record.exists || (record.value?.pid === expectedPid && record.value?.instanceId === instanceId);
  if (owned(records.state) && owned(records.lock)) removeRecords(runtime, records);
}

function runtimeRecords(runtime) {
  return { state: ownerRecord(runtime.state), lock: ownerRecord(runtime.lock) };
}

function ownerRecord(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const stat = fs.statSync(file, { bigint: true });
    const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    let value = null;
    try { value = JSON.parse(raw); } catch {}
    return { exists: true, raw, stamp, value };
  } catch (error) {
    return { exists: error.code !== "ENOENT", raw: null, stamp: null, value: null };
  }
}

function recordsUnchanged(runtime, records, allowMissing = false) {
  const current = runtimeRecords(runtime);
  return ["state", "lock"].every((key) => (allowMissing && !current[key].exists)
    || (current[key].exists === records[key].exists
      && current[key].raw === records[key].raw && current[key].stamp === records[key].stamp));
}

function removeRecords(runtime, records, allowMissing = false) {
  if (!recordsUnchanged(runtime, records, allowMissing)) return false;
  fs.rmSync(runtime.state, { force: true });
  fs.rmSync(runtime.lock, { force: true });
  return true;
}

function deadRecords(records) {
  return [records.state, records.lock].every((record) => !record.exists
    || (Number.isInteger(record.value?.pid) && record.value.pid > 0 && !isProcessAlive(record.value.pid)));
}

function ownerStillVerified(runtime, records) {
  const state = records.state.value;
  const owner = records.lock.value;
  return Boolean(state && owner && typeof state.instanceId === "string" && state.instanceId.length > 0
    && typeof state.processIdentity === "string" && state.processIdentity.length > 0
    && owner.pid === state.pid && owner.instanceId === state.instanceId
    && owner.processIdentity === state.processIdentity && isProcessAlive(state.pid)
    && processIdentity(state.pid) === state.processIdentity && recordsUnchanged(runtime, records));
}

async function verifiedOwner(runtime, records) {
  if (!ownerStillVerified(runtime, records)) return false;
  if (!await healthReady(records.state.value)) return false;
  return ownerStillVerified(runtime, records);
}

function processIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
      const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return start && boot ? `linux:${boot}:${start}` : null;
    }
    if (process.platform === "darwin") {
      const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
        encoding: "utf8", timeout: 500, env: { ...process.env, LC_ALL: "C" }
      });
      const start = result.stdout?.trim();
      return result.status === 0 && start ? `darwin:${start}` : null;
    }
  } catch {}
  return null;
}

function writeJsonAtomic(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function pluginVersion(options) {
  try {
    const manifest = path.join(packageRoot(options), ".codex-plugin", "plugin.json");
    return JSON.parse(fs.readFileSync(manifest, "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

async function healthReady(state) {
  if (typeof state.url !== "string") return false;
  try {
    const url = new URL(state.url);
    if (state.url !== url.href || url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return false;
    const response = await fetch(new URL("/api/health", url), {
      signal: AbortSignal.timeout(500), redirect: "error"
    });
    const payload = await response.json();
    return response.ok && payload.ok === true && payload.protocolVersion === PROTOCOL_VERSION
      && payload.pid === state.pid && payload.instanceId === state.instanceId
      && payload.processIdentity === state.processIdentity;
  } catch { return false; }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve) => server.close(resolve));
}

function monitorParent(close) {
  const parentPid = process.ppid;
  if (parentPid <= 1) return;
  const timer = setInterval(() => {
    if (isProcessAlive(parentPid)) return;
    clearInterval(timer);
    close().finally(() => process.exit(0));
  }, 5000);
  timer.unref();
}

function createServer(root, options) {
  return http.createServer(async (request, response) => {
    setSecurityHeaders(response);
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      if (request.method !== "GET") return sendJson(response, 405, { ok: false, error: "METHOD_NOT_ALLOWED" });
      if (url.pathname === "/api/health") {
        const managedGlobal = options.globalService === true
          || process.env.AGENTSHELL_DASHBOARD_GLOBAL_SERVICE === "1";
        const snapshotLifecycle = managedGlobal
          ? readDashboardSnapshotAggregate({ home: options.home }).diagnostics
          : null;
        return sendJson(response, 200, {
          ok: true,
          protocolVersion: PROTOCOL_VERSION,
          pid: process.pid,
          processIdentity: options.processIdentity,
          instanceId: options.instanceId,
          ...(snapshotLifecycle ? { snapshotLifecycle } : {})
        });
      }
      if (url.pathname === "/api/metrics") {
        const scope = url.searchParams.get("scope") || "global";
        if (!["global", "workspace"].includes(scope)) {
          return sendJson(response, 400, { ok: false, error: "INVALID_SCOPE", allowed: ["global", "workspace"] });
        }
        const managedGlobal = scope === "global"
          && (options.globalService === true || process.env.AGENTSHELL_DASHBOARD_GLOBAL_SERVICE === "1");
        const aggregate = managedGlobal
          ? readDashboardSnapshotAggregate({ home: options.home })
          : null;
        const report = aggregate
          ? aggregate.report
          : await metrics(root, {
            compact: true,
            limit: url.searchParams.get("limit") || 500,
            scope
          });
        if (aggregate) setSnapshotHeaders(response, aggregate.diagnostics);
        return sendJson(response, 200, {
          ...report,
          dashboard: { ...report.dashboard, scope }
        });
      }
      const asset = ASSETS.get(url.pathname);
      if (!asset) return sendJson(response, 404, { ok: false, error: "NOT_FOUND" });
      return sendAsset(response, asset[0], asset[1], options);
    } catch (error) {
      return sendJson(response, 500, { ok: false, error: "DASHBOARD_ERROR", message: error.message });
    }
  });
}

function setSnapshotHeaders(response, diagnostics) {
  response.setHeader("X-AgentShell-Snapshots-Discovered", diagnostics.discovered);
  response.setHeader("X-AgentShell-Snapshots-Refreshed", diagnostics.refreshed);
  response.setHeader("X-AgentShell-Snapshots-Stale", diagnostics.stale);
  response.setHeader("X-AgentShell-Snapshots-Ignored", diagnostics.ignored);
}

function listen(server, requestedPort) {
  return new Promise((resolve, reject) => {
    let port = requestedPort;
    const tryListen = () => {
      const onError = (error) => {
        server.off("listening", onListening);
        if (error.code === "EADDRINUSE" && requestedPort !== 0 && port < requestedPort + 10) {
          port += 1;
          tryListen();
          return;
        }
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve(server.address());
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    };
    tryListen();
  });
}

function sendAsset(response, fileName, contentType, options) {
  const file = path.join(packageRoot(options), "src", "dashboard", fileName);
  if (!fs.existsSync(file)) return sendJson(response, 404, { ok: false, error: "ASSET_NOT_FOUND" });
  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": "no-store"
  });
  response.end(fs.readFileSync(file));
}

function packageRoot(options = {}) {
  return resolvePackageRoot({
    packageRoot: options.packageRoot,
    root: options.packageRoot,
    homeDir: options.home,
    codexHome: options.codexHome,
    env: options.env,
    executablePath: options.executablePath,
    sourceRoot: options.sourceRoot,
    installedCandidates: options.installedCandidates
  });
}

function dashboardApp(options) {
  return path.join(packageRoot(options), "desktop", "macos", "dist", "AgentShell Dashboard.app");
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(`${JSON.stringify(value)}\n`);
}

function setSecurityHeaders(response) {
  response.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
}

function parsePort(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Dashboard port must be an integer from 0 to 65535");
  return port;
}

function openUrl(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
