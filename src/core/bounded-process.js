import { superviseProcess } from "./process-supervisor.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_OUTPUT_LIMIT_BYTES = 512 * 1024;
const MAX_TIMEOUT_MS = 5 * 60_000;
const MAX_OUTPUT_LIMIT_BYTES = 4 * 1024 * 1024;

export function boundedProcessOptions(options = {}) {
  return {
    timeoutMs: boundedInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, 1, MAX_TIMEOUT_MS),
    maxOutputBytes: boundedInteger(options.maxOutputBytes, DEFAULT_OUTPUT_LIMIT_BYTES, 256, MAX_OUTPUT_LIMIT_BYTES)
  };
}

export function runBoundedProcess(commandArgs, cwd, options = {}) {
  return superviseProcess(commandArgs[0], commandArgs.slice(1), cwd, {
    ...options, ...boundedProcessOptions(options), shell: false
  });
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(parsed)));
}
