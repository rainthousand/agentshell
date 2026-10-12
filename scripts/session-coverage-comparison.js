#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditSessions } from "./session-command-audit.js";

const [sessionsDir, before, output] = process.argv.slice(2);
if (!sessionsDir || !before) throw new Error("Usage: node scripts/session-coverage-comparison.js <sessions-dir> <ISO-cutoff> [output.json]");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-classifier-baseline-"));
try {
  fs.cpSync(path.join(root, "src"), path.join(temporary, "src"), { recursive: true });
  fs.writeFileSync(path.join(temporary, "package.json"), '{"type":"module"}');
  const files = ["src/core/command-coverage.js", "src/core/high-noise-profiles.js"];
  for (const file of files) fs.writeFileSync(path.join(temporary, file), execFileSync("git", ["show", `HEAD:${file}`], { cwd: root }));
  const baselineCoverage = await import(pathToFileURL(path.join(temporary, files[0])));
  const baselineNoise = await import(pathToFileURL(path.join(temporary, files[1])));
  const options = { sessionsDir, before, excludeCwd: root };
  const baseline = await auditSessions({ ...options, classifiers: {
    coverage: baselineCoverage.classifyExternalCommand, highNoise: baselineNoise.classifyHighNoiseCommand
  } });
  const current = await auditSessions(options);
  if (baseline.total !== current.total || baseline.segments.total !== current.segments.total) throw new Error("Session sample changed; repeat comparison with an earlier cutoff");
  const report = {
    baselineCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    cutoff: before,
    scope: "Same scanner and time-bounded sample; compares HEAD coverage/high-noise classifiers with working tree. Shared unchanged Go classifiers are reused. Static opportunities, not measured runtime adoption or savings.",
    baseline, current,
    delta: { coveredInvocations: current.covered - baseline.covered, coveredSegments: current.segments.covered - baseline.segments.covered }
  };
  if (output) fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ baselineCommit: report.baselineCommit, cutoff: before, total: current.total,
    baseline: { covered: baseline.covered, unparseable: baseline.unparseable, segments: baseline.segments.covered },
    current: { covered: current.covered, unparseable: current.unparseable, segments: current.segments.covered },
    segmentTotal: current.segments.total, delta: report.delta }, null, 2));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
