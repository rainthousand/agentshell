#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const PROTOCOL_VERSION = "agentshell.agent-task-paired-eval.v1";
export const RUN_VERSION = "agentshell.agent-task-run.v1";
const CONDITIONS = ["model", "task", "initialState", "permissions", "agentConfig", "environment", "verifier"];
const METRICS = ["actualTokens", "wallTimeMs", "toolRounds"];
const NEXT = "node scripts/agent-task-paired-eval.js --input recorded-agent-runs.json --report agent-task-paired-report.json";
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const fail = field => { throw new Error(`Invalid recorded-run field: ${field}`); };
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const label = v => typeof v === "string" && v.trim().length > 0 && v.length <= 512 && !/[\r\n\x00]/.test(v);
function keys(value, allowed, field) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail(field);
}
function evidence(value, field, kind) {
  keys(value, ["kind", "ref"], field);
  if (value.kind !== kind || !label(value.ref)) fail(field);
}

function readInput(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile()) fail("input-not-regular-file");
    // Bound the read itself, including files that grow after fstat.
    const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > MAX_INPUT_BYTES) fail("input-too-large");
    return buffer.subarray(0, length);
  } finally { fs.closeSync(fd); }
}

export function validateRun(run) {
  keys(run, ["schemaVersion", "id", "pairId", "arm", "conditions", "status", "success", "metrics", "provenance"], "run");
  if (run.schemaVersion !== RUN_VERSION) fail("schemaVersion");
  for (const key of ["id", "pairId"]) if (!label(run[key])) fail(key);
  if (!["raw", "agentShell"].includes(run.arm)) fail("arm");
  if (!["completed", "partial", "failed"].includes(run.status)) fail("status");
  keys(run.conditions, CONDITIONS, "conditions");
  for (const key of CONDITIONS) if (run.conditions[key] !== null && !label(run.conditions[key])) fail(`conditions.${key}`);
  evidence(run.provenance, "provenance", "recorded-agent-run");
  keys(run.success, ["value", "provenance"], "success");
  if (run.success.value !== null && typeof run.success.value !== "boolean") fail("success.value");
  if (run.success.value !== null) evidence(run.success.provenance, "success.provenance", "external-verifier");
  else if (run.success.provenance !== null) fail("success.provenance");
  if (run.status !== "completed" && run.success.value === true) fail("success.status");
  keys(run.metrics, METRICS, "metrics");
  for (const key of METRICS) {
    const metric = run.metrics[key];
    if (metric === null) continue;
    keys(metric, ["value", "definition", "provenance"], `metrics.${key}`);
    if (!Number.isSafeInteger(metric.value) || metric.value < 0 || !label(metric.definition)) fail(`metrics.${key}`);
    evidence(metric.provenance, `metrics.${key}.provenance`, key === "actualTokens" ? "provider-usage" : "runtime-observation");
  }
  return run;
}

function compareMetric(a, b) {
  if (!a || !b) return { comparable: false, reason: "unknown", saved: null, savedPercent: null };
  if (a.definition !== b.definition) return { comparable: false, reason: "definition-mismatch", saved: null, savedPercent: null };
  const saved = a.value - b.value;
  return { comparable: true, definition: a.definition, raw: a.value, agentShell: b.value, saved, savedPercent: a.value === 0 ? null : saved / a.value * 100 };
}

export function evaluateRuns(input, { requiredMetrics = METRICS } = {}) {
  if (!Array.isArray(requiredMetrics) || !requiredMetrics.length || requiredMetrics.some(key => !METRICS.includes(key))) fail("requiredMetrics");
  keys(input, ["schemaVersion", "runs"], "input");
  if (input.schemaVersion !== PROTOCOL_VERSION || !Array.isArray(input.runs)) fail("input");
  const ids = new Set();
  const recordings = new Set();
  const groups = new Map();
  const runs = input.runs.map(validateRun);
  for (const run of runs) {
    if (ids.has(run.id)) fail("duplicate-id");
    ids.add(run.id);
    if (recordings.has(run.provenance.ref)) fail("duplicate-recording");
    recordings.add(run.provenance.ref);
    if (!groups.has(run.pairId)) groups.set(run.pairId, {});
    const group = groups.get(run.pairId);
    if (group[run.arm]) fail("duplicate-pair-arm");
    group[run.arm] = run;
  }
  const pairs = [...groups].map(([pairId, arms]) => {
    const { raw, agentShell } = arms;
    const blockers = [];
    if (!raw || !agentShell) blockers.push("unmatched-arm");
    else {
      for (const key of CONDITIONS) {
        if (raw.conditions[key] === null || agentShell.conditions[key] === null) blockers.push(`unknown-condition:${key}`);
        else if (raw.conditions[key] !== agentShell.conditions[key]) blockers.push(`mismatched-condition:${key}`);
      }
      if (raw.provenance.ref === agentShell.provenance.ref) blockers.push("same-recording");
    }
    const matched = blockers.length === 0;
    const successComparable = matched && raw.success.value !== null && agentShell.success.value !== null;
    const completed = matched && raw.status === "completed" && agentShell.status === "completed";
    const costEligible = completed && successComparable && raw.success.value && agentShell.success.value;
    const metrics = Object.fromEntries(METRICS.map(key => [key, costEligible
      ? compareMetric(raw.metrics[key], agentShell.metrics[key])
      : { comparable: false, reason: "requires-matched-successful-runs", saved: null, savedPercent: null }]));
    return { pairId, blockers, matched, completed, successComparable, costEligible: Boolean(costEligible),
      success: { raw: raw?.success.value ?? null, agentShell: agentShell?.success.value ?? null }, metrics };
  });
  const successPairs = pairs.filter(pair => pair.successComparable);
  const metrics = Object.fromEntries(METRICS.map(key => {
    const comparable = pairs.map(pair => pair.metrics[key]).filter(value => value.comparable);
    const definitions = [...new Set(comparable.map(value => value.definition))];
    const values = definitions.length > 1 ? [] : comparable;
    const total = arm => values.length ? values.reduce((sum, value) => sum + value[arm], 0) : null;
    const raw = total("raw");
    const agentShell = total("agentShell");
    if (raw !== null && (!Number.isSafeInteger(raw) || !Number.isSafeInteger(agentShell))) fail("metric-total-overflow");
    return [key, { definitions, aggregationBlocker: definitions.length > 1 ? "mixed-definitions" : null,
      pairedCount: values.length, excludedPairs: pairs.length - values.length, raw, agentShell,
      saved: raw === null ? null : raw - agentShell,
      savedPercent: raw === null || raw === 0 ? null : (raw - agentShell) / raw * 100,
      negativeBenefitPairs: values.filter(value => value.saved < 0).length }];
  }));
  const blockers = [];
  if (!runs.length) blockers.push("No recorded runs supplied; main coordinator must arrange authorized paired agent execution.");
  if (pairs.some(pair => !pair.matched)) blockers.push("Repair unmatched, unknown or mismatched pairing conditions.");
  if (pairs.some(pair => !pair.completed)) blockers.push("Some pairs contain incomplete runs; these are excluded from cost comparisons, not verified outcome counts.");
  if (successPairs.length < pairs.length) blockers.push("Obtain external success-verifier evidence for each matched pair; unknown outcomes remain unknown.");
  for (const key of requiredMetrics) if (!metrics[key].pairedCount) blockers.push(`No comparable successful-pair evidence for ${key}; retain unknown values rather than estimates.`);
  return { ok: blockers.length === 0, protocolVersion: PROTOCOL_VERSION, evidenceType: "imported-recorded-agent-summaries",
    trust: "Importer validates declarations, not source authenticity; evidence references are not fetched or replayed.",
    readiness: { ready: blockers.length === 0, requiredMetrics: [...requiredMetrics], blockers, nextCommand: NEXT },
    summary: { runs: runs.length, pairs: pairs.length, attemptedRuns: runs.length, attemptedPairs: pairs.length,
      completedRuns: runs.filter(run => run.status === "completed").length,
      failedRuns: runs.filter(run => run.status === "failed").length,
      partialRuns: runs.filter(run => run.status === "partial").length,
      unknownOutcomeRuns: runs.filter(run => run.success.value === null).length,
      matchedPairs: pairs.filter(pair => pair.matched).length,
      success: { pairedCount: successPairs.length,
        unknownOutcomePairs: pairs.filter(pair => pair.matched && !pair.successComparable).length,
        excludedUnmatchedPairs: pairs.filter(pair => !pair.matched).length,
        rawRate: successPairs.length ? successPairs.filter(pair => pair.success.raw).length / successPairs.length : null,
        agentShellRate: successPairs.length ? successPairs.filter(pair => pair.success.agentShell).length / successPairs.length : null }, metrics },
    pairs, runs };
}

export function main(argv = process.argv.slice(2)) {
  try {
    const options = {};
    for (let i = 0; i < argv.length; i++) {
      const flag = argv[i];
      if (!["--input", "--report", "--help"].includes(flag) || Object.hasOwn(options, flag)) fail("options");
      if (flag === "--help") options[flag] = true;
      else {
        const value = argv[++i];
        if (!value || value.startsWith("--")) fail("options");
        options[flag] = value;
      }
    }
    if (options["--help"]) { console.log(NEXT); return 0; }
    let bytes;
    if (options["--input"]) {
      if (options["--report"] && path.resolve(options["--input"]) === path.resolve(options["--report"])) fail("report-overwrites-input");
      bytes = readInput(options["--input"]);
    }
    const report = evaluateRuns(bytes ? JSON.parse(bytes.toString("utf8")) : { schemaVersion: PROTOCOL_VERSION, runs: [] });
    report.source = bytes ? { path: path.resolve(options["--input"]), sha256: crypto.createHash("sha256").update(bytes).digest("hex") } : null;
    const output = `${JSON.stringify(report, null, 2)}\n`;
    if (options["--report"]) fs.writeFileSync(options["--report"], output, { flag: "wx" });
    process.stdout.write(output);
    return report.ok ? 0 : 1;
  } catch (error) {
    // Do not echo malformed JSON or session content in diagnostics.
    const message = error instanceof SyntaxError ? "Invalid input JSON"
      : error.message?.startsWith("Invalid recorded-run field:") ? error.message : "Input/output failure";
    console.error(JSON.stringify({ ok: false, error: message }));
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
