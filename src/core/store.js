import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { operationIdsForRun } from "./attribution.js";

export function stateDir(root) {
  return path.join(root, ".agentshell");
}

export function ensureState(root) {
  const primary = stateDir(root);
  try {
    prepareStateDir(primary);
    return primary;
  } catch {
    const fallback = fallbackStateDir(root);
    prepareStateDir(fallback);
    return fallback;
  }
}

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function appendOperation(root, operation) {
  const dir = ensureState(root);
  const line = JSON.stringify({
    ...operation,
    createdAt: new Date().toISOString()
  });
  fs.appendFileSync(path.join(dir, "history.jsonl"), `${line}\n`);
}

export function appendEvent(root, event) {
  const dir = ensureState(root);
  const line = JSON.stringify({
    ...event,
    createdAt: new Date().toISOString()
  });
  fs.appendFileSync(path.join(dir, "events.jsonl"), `${line}\n`);
}

export function createRun(root, node) {
  return withRunLock(root, () => {
    const previous = readActiveRun(root);
    archiveRun(root, previous);
    const run = {
      id: newId("run"),
      status: "in_progress",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nodes: [withTimestamp(node)],
      commandStats: [],
      operationIds: []
    };
    run.operationIds = operationIdsForRun(run);
    run.status = statusFor(run);
    writeActiveRun(root, run);
    return run;
  });
}

export function readActiveRun(root) {
  const file = path.join(readableState(root), "active-run.json");
  try {
    return withRunAttribution(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function clearActiveRun(root) {
  if (!fs.existsSync(path.join(readableState(root), "active-run.json"))) return null;
  return withRunLock(root, () => {
    const file = path.join(readableState(root), "active-run.json");
    if (!fs.existsSync(file)) return null;
    const run = withRunAttribution(JSON.parse(fs.readFileSync(file, "utf8")));
    archiveRun(root, run);
    fs.unlinkSync(file);
    return run;
  });
}

export function readRuns(root) {
  const runs = latestRuns(readArchivedRuns(root));
  const active = readActiveRun(root);
  if (active) {
    runs.delete(active.id);
    runs.set(active.id, active);
  }
  return [...runs.values()];
}

function readArchivedRuns(root) {
  const file = path.join(readableState(root), "runs.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => withRunAttribution(JSON.parse(line)));
}

export function appendRunNode(root, runId, node) {
  return withRunLock(root, () => {
    const run = readActiveRun(root);
    if (!run || run.id !== runId) return null;
    run.nodes.push(withTimestamp(node));
    run.operationIds = operationIdsForRun(run);
    run.updatedAt = new Date().toISOString();
    run.status = statusFor(run);
    writeActiveRun(root, run);
    return run;
  });
}

export function appendRunCommandStats(root, runId, stats) {
  return withRunLock(root, () => {
    const run = readActiveRun(root);
    if (!run || run.id !== runId) return null;
    run.commandStats.push(withTimestamp(stats));
    run.operationIds = operationIdsForRun(run);
    run.updatedAt = new Date().toISOString();
    run.status = statusFor(run);
    writeActiveRun(root, run);
    return run;
  });
}

export function readEvents(root) {
  const file = path.join(readableState(root), "events.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function readOperations(root) {
  const file = path.join(readableState(root), "history.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function snapshotRoot(root, snapshotId) {
  return path.join(ensureState(root), "snapshots", snapshotId);
}

export function snapshotFilePath(root, snapshotId, relativeFile) {
  return path.join(snapshotRoot(root, snapshotId), relativeFile);
}

export function logPath(root, logRef, stream) {
  validateLogRef(logRef);
  if (!["stdout", "stderr"].includes(stream)) throw new Error("Invalid log stream");
  return path.join(ensureState(root), "logs", `${logRef}.${stream}.log`);
}

function validateLogRef(logRef) {
  if (typeof logRef !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,255}$/.test(logRef)) {
    const error = new Error("Log reference must be a bounded identifier, not a path");
    error.code = "INVALID_LOG_REF";
    throw error;
  }
}

export function writeLog(root, logRef, stdout, stderr) {
  validateLogRef(logRef);
  ensureState(root);
  fs.writeFileSync(logPath(root, logRef, "stdout"), stdout);
  fs.writeFileSync(logPath(root, logRef, "stderr"), stderr);
}

export function readLog(root, logRef) {
  validateLogRef(logRef);
  const dir = readableState(root);
  const stdoutPath = path.join(dir, "logs", `${logRef}.stdout.log`);
  const stderrPath = path.join(dir, "logs", `${logRef}.stderr.log`);
  return {
    stdout: fs.existsSync(stdoutPath) ? fs.readFileSync(stdoutPath, "utf8") : null,
    stderr: fs.existsSync(stderrPath) ? fs.readFileSync(stderrPath, "utf8") : null
  };
}

function prepareStateDir(dir) {
  fs.mkdirSync(path.join(dir, "snapshots"), { recursive: true });
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "change-templates"), { recursive: true });
}

function readableState(root) {
  const primary = stateDir(root);
  if (fs.existsSync(primary)) return primary;
  const fallback = fallbackStateDir(root);
  return fs.existsSync(fallback) ? fallback : primary;
}

function writeActiveRun(root, run) {
  atomicWrite(path.join(ensureState(root), "active-run.json"), `${JSON.stringify(run)}\n`);
}

function latestRuns(runs) {
  const latest = new Map();
  for (const run of runs) {
    latest.delete(run.id);
    latest.set(run.id, run);
  }
  return latest;
}

function archiveRun(root, run) {
  const archived = readArchivedRuns(root);
  const latest = latestRuns(archived);
  if (run) {
    latest.delete(run.id);
    latest.set(run.id, run);
  }
  if (run || latest.size !== archived.length) {
    atomicWrite(path.join(ensureState(root), "runs.jsonl"),
      [...latest.values()].map((value) => `${JSON.stringify(value)}\n`).join(""));
  }
}

function atomicWrite(file, content) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function withRunLock(root, callback) {
  const lock = path.join(ensureState(root), "run.lock");
  const owner = `${process.pid}-${crypto.randomUUID()}`;
  const started = Date.now();
  while (true) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      reapRunLock(lock);
      if (Date.now() - started >= 5_000) throw new Error("Timed out waiting for run lock");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      continue;
    }
    try {
      fs.writeFileSync(path.join(lock, owner), os.hostname(), { flag: "wx", mode: 0o600 });
    } catch (error) {
      fs.rmdirSync(lock);
      throw error;
    }
    break;
  }
  try {
    // Migration is write-only and shares the read/modify/write critical section.
    archiveRun(root, null);
    return callback();
  } finally {
    fs.unlinkSync(path.join(lock, owner));
    fs.rmdirSync(lock);
  }
}

function reapRunLock(lock) {
  try {
    const owners = fs.readdirSync(lock);
    if (owners.length !== 1 || !/^[1-9]\d*-[0-9a-f-]{36}$/.test(owners[0])) return;
    const file = path.join(lock, owners[0]);
    if (fs.readFileSync(file, "utf8") !== os.hostname()
      || Date.now() - fs.statSync(file).mtimeMs < 30_000) return;
    const pid = Number(owners[0].split("-")[0]);
    if (!Number.isSafeInteger(pid)) return;
    try { process.kill(pid, 0); return; } catch (error) {
      if (error.code !== "ESRCH") return;
    }
    // Only the reaper that removes this exact owner may remove the directory.
    fs.unlinkSync(file);
    fs.rmdirSync(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

function withRunAttribution(run) {
  return {
    ...run,
    nodes: Array.isArray(run?.nodes) ? run.nodes : [],
    commandStats: Array.isArray(run?.commandStats) ? run.commandStats : [],
    operationIds: operationIdsForRun(run)
  };
}

function withTimestamp(value) {
  return {
    ...value,
    createdAt: new Date().toISOString()
  };
}

function statusFor(run) {
  const verifyNodes = run.nodes.filter((node) => node.type === "verify");
  const latestVerify = verifyNodes.at(-1);
  if (latestVerify?.ok === true) return "passed";
  if (latestVerify?.ok === false) return "failing";
  if (run.nodes.some((node) => node.type === "diagnose" && node.verificationOk === false)) return "failing";
  return "in_progress";
}

function fallbackStateDir(root) {
  const key = crypto.createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 16);
  return path.join(os.tmpdir(), "agentshell-state", key);
}
