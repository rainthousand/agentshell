const enabled = process.env.AGENTSHELL_TRACE_TIMING === "1";
const phases = [];
const spans = [];
let previousMs = 0;
let written = false;

export function markRuntimePhase(name) {
  if (!enabled) return;
  const now = process.uptime() * 1000;
  phases.push({ name, durationMs: round(now - previousMs) });
  previousMs = now;
}

export function measureRuntimeSpan(name, callback) {
  if (!enabled) return callback();
  const started = process.hrtime.bigint();
  try {
    return callback();
  } finally {
    spans.push({ name, durationMs: round(Number(process.hrtime.bigint() - started) / 1e6) });
  }
}

export function writeRuntimeTiming() {
  if (!enabled || written) return;
  written = true;
  // Diagnostic-only stderr: never include argv, paths, output, or project data.
  process.stderr.write(`AGENTSHELL_TIMING ${JSON.stringify({
    protocolVersion: "agentshell.runtime-timing.v1",
    totalMs: round(process.uptime() * 1000),
    phases,
    spans,
    note: "Phases are sequential; spans are nested and must not be added to phase totals."
  })}\n`);
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}
