import { spawn, execFile } from "node:child_process";
import { BoundedCapture } from "./bounded-capture.js";

export const VERIFY_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const GRACE_MS = 250;
const DRAIN_MS = 500;

export function superviseProcess(command, args, cwd, options = {}) {
  const timeoutMs = limit(options.timeoutMs, VERIFY_TIMEOUT_MS, VERIFY_TIMEOUT_MS);
  const outputLimitBytes = limit(options.maxOutputBytes, MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES);
  const progressIntervalMs = limit(options.progressIntervalMs, 10_000, 60_000);
  if (options.signal && (typeof options.signal.addEventListener !== "function" || typeof options.signal.removeEventListener !== "function")) {
    throw new TypeError("signal must be an AbortSignal");
  }
  return new Promise((resolve) => {
    const started = Date.now();
    const env = { ...(options.env || process.env) };
    delete env.AGENTSHELL_PACKAGE_ROOT;
    const stdout = new BoundedCapture(Math.ceil(outputLimitBytes / 2));
    const stderr = new BoundedCapture(Math.floor(outputLimitBytes / 2));
    let child, timeout, progress, drain, drainArm, escalation, deadline;
    let settled = false, closed = false, exited = false, stopping = false;
    let escalationDone = false, timedOut = false, cancelled = false, cleanupIncomplete = false;
    let cleanupReason = null;
    let exitCode = null, signal = null, spawnError = null, cancellationSignal = null;
    let initialMembers = [];
    let processGroupInspection = "unavailable";
    const onInterrupt = () => stop("cancel", "SIGINT");
    const onTerminate = () => stop("cancel", "SIGTERM");
    const onAbort = () => stop("cancel", "SIGTERM");
    const snapshot = async () => {
      const members = await groupSnapshot(child?.pid);
      processGroupInspection = members === null ? "unavailable" : "available";
      return members;
    };

    function finish() {
      if (settled) return;
      settled = true;
      for (const timer of [timeout, progress, drain, escalation, deadline]) clearTimeout(timer);
      clearImmediate(drainArm);
      process.removeListener("SIGINT", onInterrupt);
      process.removeListener("SIGTERM", onTerminate);
      options.signal?.removeEventListener("abort", onAbort);
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      child?.unref();
      const out = stdout.buffer(), err = stderr.buffer();
      resolve({
        exitCode: spawnError ? 127 : cancelled ? (cancellationSignal === "SIGINT" ? 130 : 143)
          : timedOut ? 124 : cleanupIncomplete ? 125 : (Number.isInteger(exitCode) ? exitCode : 127),
        stdout: out.toString("utf8"), stderr: err.toString("utf8"),
        durationMs: Date.now() - started, timedOut, cancelled,
        signal: cancellationSignal || signal, cleanupIncomplete,
        cleanupReason: cleanupIncomplete ? (cleanupReason || "cleanup-unverified") : null,
        processGroupInspection,
        cleanupVerified: !cleanupIncomplete && processGroupInspection === "available",
        spawnError: spawnError?.code || null,
        truncated: stdout.observedBytes + stderr.observedBytes > out.length + err.length,
        observedBytes: stdout.observedBytes + stderr.observedBytes,
        capturedBytes: out.length + err.length, outputLimitBytes
      });
    }

    async function stop(reason, requestedSignal = "SIGTERM") {
      if (settled) return;
      if (reason === "cancel") {
        cancelled = true;
        cancellationSignal = requestedSignal;
      }
      if (stopping) return;
      stopping = true;
      timedOut = reason === "timeout";
      if (reason === "drain") {
        cleanupIncomplete = true;
        cleanupReason = closed ? "process-group-survived" : "drain-deadline";
      }
      clearTimeout(timeout);
      const members = await snapshot();
      const owned = members?.some(p => p.pid === child?.pid && p.parent === process.pid)
        || members?.some(p => initialMembers.some(old => old.pid === p.pid && old.birth === p.birth));
      if (!members) cleanupIncomplete = true;
      if (owned) {
        if (!signalGroup(child.pid, requestedSignal)) cleanupIncomplete = true;
      } else if (!exited && child?.pid) child.kill(requestedSignal);
      // Leader close must not cancel escalation: descendants may ignore TERM.
      escalation = setTimeout(async () => {
        const remaining = await snapshot();
        const matched = remaining?.some(p => members?.some(old => old.pid === p.pid && old.birth === p.birth));
        if (owned && matched) {
          if (!signalGroup(child.pid, "SIGKILL")) cleanupIncomplete = true;
        }
        else if (!exited && child?.pid) child.kill("SIGKILL");
        if (!remaining || ((!owned || !matched) && remaining.length > 0)) cleanupIncomplete = true;
        // Pipe closure alone is not proof that the process group was reaped.
        deadline = setTimeout(async () => {
          const survivors = await snapshot();
          if (!survivors || survivors.length > 0 || !closed) cleanupIncomplete = true;
          escalationDone = true;
          finish();
        }, DRAIN_MS);
      }, GRACE_MS);
    }

    try {
      child = spawn(command, args, { cwd, shell: options.shell === true, env, detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      spawnError = error;
      stderr.append(Buffer.from(String(error.message)));
      finish();
      return;
    }
    child.stdout?.on("data", chunk => stdout.append(chunk));
    child.stderr?.on("data", chunk => stderr.append(chunk));
    child.once("spawn", async () => {
      const members = await snapshot();
      if (settled) return;
      if (members?.some(p => p.pid === child.pid && p.parent === process.pid)) initialMembers = members;
    });
    child.once("error", error => {
      spawnError = error;
      stderr.append(Buffer.from(String(error.message)));
      if (!child.pid) finish();
    });
    child.once("exit", (code, exitSignal) => {
      exited = true;
      exitCode = code;
      signal = exitSignal;
      // Let pending stream/close events run before measuring post-exit drain time.
      if (!stopping) drainArm = setImmediate(() => {
        if (!settled && !stopping && !closed) drain = setTimeout(() => {
          // A busy event loop can delay close past this timer; process queued I/O first.
          drainArm = setImmediate(() => {
            if (!settled && !stopping && !closed) stop("drain");
          });
        }, DRAIN_MS);
      });
    });
    child.once("close", async (code, exitSignal) => {
      closed = true;
      exitCode = code;
      signal = exitSignal;
      if (!stopping) {
        const remaining = await snapshot();
        if (settled || stopping) return;
        if (remaining?.length) stop("drain");
        else {
          finish();
        }
      } else if (escalationDone) finish();
    });
    timeout = setTimeout(() => stop("timeout"), timeoutMs);
    if (typeof options.onProgress === "function") {
      progress = setInterval(() => {
        try { options.onProgress({ elapsedMs: Date.now() - started,
          observedBytes: stdout.observedBytes + stderr.observedBytes }); } catch { /* Progress cannot break execution. */ }
      }, progressIntervalMs);
    }
    if (options.handleSignals !== false) {
      process.on("SIGINT", onInterrupt);
      process.on("SIGTERM", onTerminate);
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
  });
}

async function groupSnapshot(pid) {
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 1) return null;
  const output = await new Promise(resolve => {
    execFile("ps", ["-axo", "pid=,ppid=,pgid=,lstart="], {
      encoding: "utf8", timeout: 1000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, windowsHide: true
    }, (error, stdout) => resolve(error ? null : stdout));
  });
  if (output === null) return null;
  return output.split("\n").flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return match && Number(match[3]) === pid
      ? [{ pid: Number(match[1]), parent: Number(match[2]), birth: match[4] }] : [];
  });
}

function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); return true; }
  catch (error) { return error.code === "ESRCH"; }
}

function limit(value, fallback, max) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError(`Limit must be an integer between 1 and ${max}`);
  return value;
}
