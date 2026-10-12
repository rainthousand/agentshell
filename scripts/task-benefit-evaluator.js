#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { runBoundedProcess } from "../src/core/bounded-process.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "src/cli.js");
const SCENARIOS = Object.freeze({
  "search-read-edit-verify": "Locate invoice rounding, inspect implementation and tests, patch, verify.",
  "noisy-verification": "Inspect and run the complete local catalog verification task.",
  "tiny-output": "Read project entry and obtain the exact READY status value.",
  "failure-log-followup": "Recover refund policy detail, inspect and repair configuration, reverify."
});
const DEFAULTS = Object.freeze({ repetitions: 3, maxOutputBytes: 1024 * 1024, timeoutMs: 15000 });
const LIMITS = { repetitions: [1, 50], maxOutputBytes: [256, 4 * 1024 * 1024], timeoutMs: [1, 60000] };
const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");
const round = value => Number(value.toFixed(3));
const sum = values => values.reduce((total, value) => total + value, 0);

class EvaluationError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function parseOptions(args) {
  const options = {};
  const names = { "--repetitions": "repetitions", "--max-output-bytes": "maxOutputBytes", "--timeout-ms": "timeoutMs", "--scenario": "scenarios", "--report": "report", "--session-audit": "sessionAudit" };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help") { options.help = true; continue; }
    const key = names[args[i]];
    const value = args[++i];
    if (!key || value === undefined || value.startsWith("--") || Object.hasOwn(options, key)) throw new EvaluationError("invalid-options");
    options[key] = Object.hasOwn(LIMITS, key) ? Number(value) : key === "scenarios" ? value.split(",") : value;
  }
  return validateOptions(options);
}

function validateOptions(options) {
  if (Object.keys(options).some(key => ![...Object.keys(DEFAULTS), "scenarios", "report", "sessionAudit", "help"].includes(key))) throw new EvaluationError("invalid-options");
  const result = { ...DEFAULTS, scenarios: Object.keys(SCENARIOS), ...options };
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    if (!Number.isSafeInteger(result[key]) || result[key] < min || result[key] > max) throw new EvaluationError("invalid-options");
  }
  if (!Array.isArray(result.scenarios) || !result.scenarios.length || new Set(result.scenarios).size !== result.scenarios.length || result.scenarios.some(id => !Object.hasOwn(SCENARIOS, id))) throw new EvaluationError("invalid-scenario");
  for (const key of ["report", "sessionAudit"]) {
    if (result[key] !== undefined && (typeof result[key] !== "string" || !result[key].trim() || result[key].includes("\0"))) throw new EvaluationError("invalid-options");
  }
  return result;
}

export function distribution(values) {
  if (!values.length) return { count: 0, total: 0, p50: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    count: values.length,
    total: round(sum(values)),
    p50: round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2),
    p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1])
  };
}

export function summarizePairs(pairs) {
  const eligible = pairs.filter(pair => pair.valid);
  const metricNames = ["estimatedOutputTokens", "outputChars", "toolCalls", "rounds", "wallTimeMs", "followUpReads", "logFollowUpReads"];
  const arms = {};
  for (const arm of ["raw", "agentShell"]) {
    arms[arm] = Object.fromEntries(metricNames.map(key => [key, distribution(eligible.map(pair => pair[arm].metrics[key]))]));
  }
  const negative = key => {
    const count = eligible.filter(pair => pair.agentShell.metrics[key] > pair.raw.metrics[key]).length;
    return { count, denominator: eligible.length, rate: eligible.length ? round(count / eligible.length) : null };
  };
  const rawTokens = arms.raw.estimatedOutputTokens.total;
  const saved = rawTokens - arms.agentShell.estimatedOutputTokens.total;
  return {
    attemptedPairs: pairs.length, eligiblePairs: eligible.length, invalidPairs: pairs.length - eligible.length,
    raw: arms.raw, agentShell: arms.agentShell,
    estimatedOutputTokensSaved: eligible.length ? saved : null,
    outputTokenReductionPercent: eligible.length && rawTokens > 0 ? round(saved / rawTokens * 100) : null,
    pairedWallTimeSavedMs: distribution(eligible.map(pair => pair.raw.metrics.wallTimeMs - pair.agentShell.metrics.wallTimeMs)),
    negativeBenefit: {
      definition: "AgentShell cost strictly exceeds raw cost on a correct, complete, source-stable pair; ties are not negative.",
      outputTokens: negative("estimatedOutputTokens"), wallTime: negative("wallTimeMs"), toolCalls: negative("toolCalls")
    }
  };
}

// Accept public JSON fields, not a particular exec preview or profile layout.
export function inspectCommandResult(result, { json = false, expectedExitCode = 0 } = {}) {
  if (result.timedOut) throw new EvaluationError("command-timeout");
  if (result.truncated) throw new EvaluationError("output-limit-exceeded");
  if (result.spawnError) throw new EvaluationError("command-spawn-failed");
  if (result.signal) throw new EvaluationError("command-signaled");
  if (result.exitCode !== expectedExitCode) throw new EvaluationError("unexpected-exit-code");
  if (!json) return null;
  let value;
  try { value = JSON.parse(result.stdout); } catch { throw new EvaluationError("invalid-cli-json"); }
  if (!value || Array.isArray(value) || typeof value !== "object" || typeof value.ok !== "boolean") throw new EvaluationError("invalid-cli-json");
  if (value.error || value.ok !== (expectedExitCode === 0) || (value.exitCode !== undefined && value.exitCode !== expectedExitCode)) throw new EvaluationError("cli-outcome-mismatch");
  if (value.timedOut === true) throw new EvaluationError("command-timeout");
  if (value.truncated === true || value.truncated?.value === true) throw new EvaluationError("cli-output-truncated");
  return value;
}

export function responseHasExactLine(response, expected) {
  const strings = value => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  const values = response.parsed ? strings(response.parsed) : [response.text];
  return values.some(value => value.split(/\r?\n/).some(line => line === expected));
}

function fixtureFiles(id) {
  const rounding = id === "search-read-edit-verify" ? "floor" : "round";
  const refundWindowDays = id === "failure-log-followup" ? 14 : 30;
  return {
    "package.json": `${JSON.stringify({ name: "checkout-fixture", private: true, type: "module", scripts: { test: "node test/checkout.test.js" } }, null, 2)}\n`,
    "src/checkout.js": [
      'import fs from "node:fs";',
      'const rules = JSON.parse(fs.readFileSync(new URL("../config/rules.json", import.meta.url), "utf8"));',
      "export const catalog = [",
      ...Array.from({ length: 48 }, (_, i) => `  { sku: "SKU-${String(i + 1).padStart(3, "0")}", priceCents: ${199 + i * 25}, taxable: ${i % 3 !== 0} },`),
      "];", "",
      "export function calculateInvoice(subtotalCents, discountPercent) {",
      `  return Math.${rounding}(subtotalCents * (100 - discountPercent) / 100);`,
      "}", "",
      "export function canRefund(ageDays) {",
      "  return ageDays >= 0 && ageDays <= rules.refundWindowDays;",
      "}", ""
    ].join("\n"),
    "config/rules.json": `${JSON.stringify({ refundWindowDays, currency: "USD" }, null, 2)}\n`,
    "test/checkout.test.js": [
      'import { calculateInvoice, canRefund, catalog } from "../src/checkout.js";',
      "let failures = 0;",
      "for (let pass = 0; pass < 12; pass++) {",
      "  for (const item of catalog) {",
      '    console.log(`ok catalog sku=${item.sku} pass=${pass} priceCents=${item.priceCents} taxable=${item.taxable} inventory=available`);',
      "    if (calculateInvoice(item.priceCents, 0) !== item.priceCents) failures++;",
      "  }",
      "}",
      "if (calculateInvoice(101, 50) !== 51) {",
      '  console.error("Error: invoice rounding mismatch at src/checkout.js:55:1");',
      "  failures++;",
      "}",
      "if (!canRefund(30) || canRefund(31)) {",
      '  console.error("Error: refund eligibility mismatch at src/checkout.js:59:1");',
      '  console.error("REPAIR_CONTEXT refundWindowDays=30 policy=standard-returns example=day-30");',
      "  failures++;",
      "}",
      'console.log(`verification complete: ${failures} failures`);',
      "process.exitCode = failures ? 1 : 0;", ""
    ].join("\n"),
    "scripts/status.js": 'console.log("READY");\n'
  };
}

function snapshot(files) {
  return sha256(JSON.stringify(Object.keys(files).sort().map(name => [name, files[name]])));
}

function writeFixture(directory, files) {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(directory, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { flag: "wx" });
  }
}

function readFixture(directory) {
  const files = {};
  function visit(relative = "") {
    for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      if (relative === "" && entry.name === ".agentshell") continue;
      const name = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files[name] = fs.readFileSync(path.join(directory, name), "utf8");
      else throw new EvaluationError("unexpected-fixture-entry");
    }
  }
  visit();
  return files;
}

function fixtureEnvironment(home) {
  const temp = path.join(home, "tmp");
  fs.mkdirSync(temp, { recursive: true });
  return {
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ""}`,
    HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    LANG: "C", LC_ALL: "C", TZ: "UTC", CI: "1", NO_COLOR: "1",
    CODEX_HOME: path.join(home, ".codex"), XDG_CONFIG_HOME: path.join(home, ".config"),
    AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1",
    npm_config_cache: path.join(home, ".npm"), npm_config_userconfig: path.join(home, "npm-user.conf"),
    npm_config_globalconfig: path.join(home, "npm-global.conf"), npm_config_offline: "true", npm_config_update_notifier: "false",
    npm_config_audit: "false", npm_config_fund: "false"
  };
}

function expectedFiles(id, initial) {
  const files = { ...initial };
  if (id === "search-read-edit-verify") files["src/checkout.js"] = files["src/checkout.js"].replace("Math.floor", "Math.round");
  if (id === "failure-log-followup") files["config/rules.json"] = files["config/rules.json"].replace('"refundWindowDays": 14', '"refundWindowDays": 30');
  return files;
}

async function runArm({ arm, id, directory, home, files, options, runCommand }) {
  const env = fixtureEnvironment(home);
  const events = [];
  const start = performance.now();
  const initialSnapshot = snapshot(readFixture(directory));
  const result = { ok: false, initialSnapshot, finalSnapshot: null, oracle: { ok: false, expectedSnapshot: snapshot(expectedFiles(id, files)) }, events };

  async function invoke(step, argv, { json = false, expectedExitCode = 0, followUp = false, logRead = false, sharedEdit = false } = {}) {
    const before = performance.now();
    let execution;
    try {
      execution = await runCommand(argv, directory, { env, timeoutMs: options.timeoutMs, maxOutputBytes: options.maxOutputBytes }, { arm, step });
    } catch {
      execution = { stdout: "", stderr: "", exitCode: null, spawnError: "runner-threw" };
    }
    const stdout = String(execution.stdout || "");
    const stderr = String(execution.stderr || "");
    events.push({
      step, interface: sharedEdit ? "shared-fixture-edit" : json ? "agentshell-cli" : "raw-command",
      exitCode: execution.exitCode ?? null, expectedExitCode,
      outputChars: stdout.length + stderr.length, outputBytes: Buffer.byteLength(stdout) + Buffer.byteLength(stderr),
      estimatedOutputTokens: Math.ceil((stdout.length + stderr.length) / 4), wallTimeMs: round(performance.now() - before),
      followUp, logRead, timedOut: execution.timedOut === true, truncated: execution.truncated === true
    });
    const parsed = inspectCommandResult({ ...execution, stdout, stderr }, { json, expectedExitCode });
    return { text: `${stdout}\n${stderr}`, parsed };
  }

  const agent = (step, args, settings) => invoke(step, [process.execPath, cli, ...args], { ...settings, json: true });
  const command = (step, rawArgs, agentArgs, settings) => arm === "agentShell" ? agent(step, agentArgs, settings) : invoke(step, rawArgs, settings);

  async function requireEvidence(response, needles, step, exactLine = null) {
    const sufficient = value => exactLine === null ? needles.every(needle => value.text.includes(needle)) : responseHasExactLine(value, exactLine);
    if (sufficient(response)) return response;
    if (arm !== "agentShell") throw new EvaluationError("required-evidence-missing");
    // Never execute suggested command strings or derive filesystem paths from them.
    const logRef = response.parsed?.logRef;
    if (typeof logRef !== "string" || !/^log_[A-Za-z0-9_-]{1,160}$/.test(logRef)) throw new EvaluationError("required-evidence-without-log");
    const detail = await agent(step, ["log", "get", logRef, "--tail", "8"], { followUp: true, logRead: true });
    if (!sufficient(detail)) throw new EvaluationError("required-evidence-missing");
    return detail;
  }

  async function search(needle) {
    const response = await command("search", ["rg", "--line-number", "--fixed-strings", needle, "src", "test"], ["grep", needle, "--compact", "--limit", "12"]);
    await requireEvidence(response, ["src/checkout.js", needle], "search-detail");
  }

  async function read(file, range, needles, followUp = false) {
    const response = await command("read", ["sed", "-n", `${range.replace(":", ",")}p`, file], ["read", file, "--lines", range], { followUp });
    await requireEvidence(response, needles, "read-detail");
  }

  async function edit(file, before, after) {
    const script = 'const fs=require("node:fs");const [file,before,after]=process.argv.slice(1);const text=fs.readFileSync(file,"utf8");if(text.split(before).length!==2)process.exit(2);fs.writeFileSync(file,text.replace(before,after));console.log("PATCH_APPLIED");';
    const response = await invoke("edit", [process.execPath, "-e", script, file, before, after], { sharedEdit: true });
    await requireEvidence(response, ["PATCH_APPLIED"], "edit-detail");
  }

  const verify = expectedExitCode => command("verify", ["npm", "run", "test"], ["verify", "test", "--compact", "--no-cache"], { expectedExitCode });
  try {
    if (initialSnapshot !== snapshot(files)) throw new EvaluationError("initial-fixture-mismatch");
    await command("entry", ["cat", "package.json"], ["start", "--compact"]);
    if (id === "search-read-edit-verify") {
      await search("calculateInvoice");
      await read("src/checkout.js", "50:60", ["Math.floor"]);
      await read("test/checkout.test.js", "1:19", ["calculateInvoice(101, 50) !== 51"]);
      await edit("src/checkout.js", "Math.floor", "Math.round");
      await verify(0);
    } else if (id === "noisy-verification") {
      await read("test/checkout.test.js", "1:19", ["calculateInvoice", "canRefund"]);
      await verify(0);
    } else if (id === "tiny-output") {
      const response = await command("status", [process.execPath, "scripts/status.js"], ["exec", "--compact", "--", process.execPath, "scripts/status.js"]);
      await requireEvidence(response, [], "status-detail", "READY");
    } else {
      const response = await verify(1);
      await requireEvidence(response, ["refundWindowDays=30", "policy=standard-returns"], "failure-detail");
      await search("canRefund");
      await read("src/checkout.js", "54:60", ["rules.refundWindowDays"], true);
      await read("config/rules.json", "1:4", ['refundWindowDays', "14"], true);
      await edit("config/rules.json", '"refundWindowDays": 14', '"refundWindowDays": 30');
      await verify(0);
    }
    result.ok = true;
  } catch (error) {
    result.failure = error instanceof EvaluationError ? error.code : "workflow-failed";
  }
  result.metrics = {
    wallTimeMs: round(performance.now() - start),
    outputChars: sum(events.map(event => event.outputChars)),
    estimatedOutputTokens: sum(events.map(event => event.estimatedOutputTokens)),
    toolCalls: events.length, rounds: events.length,
    followUpReads: events.filter(event => event.followUp).length,
    logFollowUpReads: events.filter(event => event.logRead).length
  };
  if (!result.ok) {
    result.oracle.skipped = "workflow-incomplete";
    return result;
  }

  // This harness-only oracle is not visible to the scripted worker or its policy.
  try {
    result.finalSnapshot = snapshot(readFixture(directory));
    const oracle = await runBoundedProcess([process.execPath, "--input-type=module", "-e", [
      'import { execFileSync } from "node:child_process";',
      'import { calculateInvoice, canRefund, catalog } from "./src/checkout.js";',
      'console.log(JSON.stringify({invoices:[calculateInvoice(101,50),calculateInvoice(199,25),calculateInvoice(99,0)],',
      'refunds:[canRefund(-1),canRefund(0),canRefund(30),canRefund(31)],catalogCount:catalog.length,',
      'statusOutput:execFileSync(process.execPath,["scripts/status.js"],{encoding:"utf8"})}));'
    ].join("")], directory, { env, timeoutMs: options.timeoutMs, maxOutputBytes: options.maxOutputBytes });
    inspectCommandResult(oracle);
    const answer = JSON.parse(oracle.stdout);
    const expectedAnswer = { invoices: [51, 149, 99], refunds: [false, true, true, false], catalogCount: 48, statusOutput: "READY\n" };
    result.oracle.answer = answer;
    result.oracle.expectedAnswer = expectedAnswer;
    result.oracle.ok = JSON.stringify(answer) === JSON.stringify(expectedAnswer) && result.finalSnapshot === result.oracle.expectedSnapshot;
  } catch {
    result.oracle.ok = false;
  }
  result.ok = result.ok && result.oracle.ok;
  if (!result.ok && !result.failure) result.failure = "correctness-oracle-failed";
  return result;
}

function sourceFingerprint() {
  const files = {};
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files[path.relative(root, full)] = fs.readFileSync(full).toString("base64");
    }
  }
  visit(path.join(root, "src"));
  for (const name of ["package.json", "scripts/task-benefit-evaluator.js"]) files[name] = fs.readFileSync(path.join(root, name)).toString("base64");
  return snapshot(files);
}

// Only fixed aggregate fields from session-command-audit are admitted to this report.
export function categorizeSessionAudit(audit) {
  const count = value => Number.isSafeInteger(value) && value >= 0;
  if (!audit || audit.version !== 2 || audit.unit !== "tool-invocation-or-unparseable-exec-envelope" || !Array.isArray(audit.families)) throw new EvaluationError("invalid-session-audit");
  if (!["total", "covered", "uncovered", "unparseable"].every(key => count(audit[key])) || audit.total !== audit.covered + audit.uncovered + audit.unparseable) throw new EvaluationError("invalid-session-audit");
  let observed = 0;
  let covered = 0;
  let uncovered = 0;
  const seen = new Set();
  for (const family of audit.families) {
    if (!family || typeof family.family !== "string" || seen.has(family.family) || !["count", "covered", "uncovered"].every(key => count(family[key])) || family.count !== family.covered + family.uncovered) throw new EvaluationError("invalid-session-audit");
    seen.add(family.family);
    covered += family.covered;
    uncovered += family.uncovered;
    if (["agentshell", "ashell"].includes(family.family)) {
      if (family.uncovered !== 0) throw new EvaluationError("invalid-session-audit");
      observed += family.count;
    }
  }
  if (covered !== audit.covered || uncovered !== audit.uncovered) throw new EvaluationError("invalid-session-audit");
  return {
    provenance: "existing-session-command-audit-v2-aggregate; commands not replayed",
    snapshot: {
      before: typeof audit.snapshot?.before === "string" && Number.isFinite(Date.parse(audit.snapshot.before)) ? new Date(audit.snapshot.before).toISOString() : null,
      files: count(audit.files) ? audit.files : null,
      malformedRecords: count(audit.malformedRecords) ? audit.malformedRecords : null,
      unreadableFiles: count(audit.unreadableFiles) ? audit.unreadableFiles : null
    },
    unit: audit.unit,
    observedRecognizedAgentShellInvocations: observed,
    otherCoveredInvocations: audit.covered - observed,
    uncoveredInvocations: audit.uncovered,
    unparseableInvocations: audit.unparseable,
    total: audit.total,
    recognizedInvocationShare: audit.total ? round(observed / audit.total) : null,
    rawSupportedCandidatesByFamily: audit.families
      .filter(family => ["sed", "rg", "cat", "git", "node", "npm", "go", "jq", "ls", "find", "head", "tail"].includes(family.family) && family.covered > 0)
      .map(family => ({ family: family.family, candidates: family.covered }))
      .sort((a, b) => b.candidates - a.candidates || a.family.localeCompare(b.family)),
    limitation: "Coverage is static capability, not actual adoption. Recognized invocations are not proof of successful execution; wrapped/source-CLI and dynamic calls can be missed. No user counts or workflow savings are inferred."
  };
}

function readSessionAudit(file) {
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw Error();
    return categorizeSessionAudit(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch { throw new EvaluationError("invalid-session-audit"); }
}

export async function runTaskBenefitEvaluation(input = {}, { runCommand = runBoundedProcess } = {}) {
  const options = validateOptions(input);
  const sessionAudit = options.sessionAudit ? readSessionAudit(options.sessionAudit) : null;
  const sourceBefore = sourceFingerprint();
  const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", timeout: 2000, maxBuffer: 4096 });
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-task-benefit-"));
  const pairs = [];
  try {
    for (const id of options.scenarios) {
      const files = fixtureFiles(id);
      for (let repetition = 0; repetition < options.repetitions; repetition++) {
        const order = repetition % 2 ? ["agentShell", "raw"] : ["raw", "agentShell"];
        const pair = { scenario: id, repetition: repetition + 1, order, fixtureSnapshot: snapshot(files) };
        for (const arm of order) {
          const base = path.join(temporary, id, String(repetition), arm === "raw" ? "raw" : "ash");
          const directory = path.join(base, "workspace");
          writeFixture(directory, files);
          pair[arm] = await runArm({ arm, id, directory, home: path.join(base, "home"), files, options, runCommand });
        }
        pair.sameInitialSnapshot = pair.raw.initialSnapshot === pair.fixtureSnapshot && pair.agentShell.initialSnapshot === pair.fixtureSnapshot;
        pair.sameFinalCorrectness = pair.raw.oracle.ok && pair.agentShell.oracle.ok && pair.raw.finalSnapshot === pair.agentShell.finalSnapshot && JSON.stringify(pair.raw.oracle.answer) === JSON.stringify(pair.agentShell.oracle.answer);
        pair.valid = pair.sameInitialSnapshot && pair.sameFinalCorrectness && pair.raw.ok && pair.agentShell.ok;
        pairs.push(pair);
      }
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  const sourceAfter = sourceFingerprint();
  const sourceStable = sourceBefore === sourceAfter;
  if (!sourceStable) for (const pair of pairs) { pair.valid = false; pair.invalidReason = "source-changed-during-evaluation"; }
  return {
    protocolVersion: "agentshell.task-benefit.v1", ok: sourceStable && pairs.every(pair => pair.valid),
    methodology: {
      kind: "deterministic-scripted-paired-workflows", modelAgentEndToEnd: false,
      tokenEstimate: "sum over tool calls of ceil((stdout.length + stderr.length) / 4); UTF-16 code units, not tokenizer counts",
      outputScope: "Full captured stdout and stderr from entry, search, reads, shared edits, verification, exec, and conditional log reads. Truncated pairs are ineligible; no post-capture clipping or summary-only accounting.",
      exclusions: ["model prompts, reasoning, decisions and token bills", "host tool envelopes", "fixture setup and cleanup", "source fingerprinting", "harness-only correctness oracle", "report serialization"],
      rounds: "Sequential scripted tool invocations; one call per round, not model reasoning turns.",
      wallTime: "Monotonic elapsed whole-workflow time including orchestration and follow-ups; p50 median, p95 nearest rank; fresh fixtures, no warmups, alternating pair order.",
      fairness: "Same initial files/task and exact expected final snapshot per pair; same edit and npm test command. Raw uses scoped rg/sed and full output, AgentShell uses public JSON and evidence-triggered log tails.",
      fixtureIdentity: "Content-addressed immutable fixture snapshot, not a new Git commit; no commits, checkout, install, network, or session-command replay.",
      limitations: ["Four synthetic local tasks, not external-user evidence or an adaptive model agent.", "No universal benefit claim; tiny outputs and log recovery can cost more.", "PATH-provided local Node/npm/rg/sed/cat and OS cache contention affect wall time.", "Timing quantiles from small repetition counts are descriptive only."]
    },
    configuration: { repetitions: options.repetitions, scenarios: options.scenarios, timeoutMs: options.timeoutMs, maxOutputBytes: options.maxOutputBytes, workflowConcurrency: 1, testConcurrency: 1 },
    source: { entrypoint: "node src/cli.js", revision: revision.status === 0 && /^[0-9a-f]{40,64}$/.test(revision.stdout.trim()) ? revision.stdout.trim() : null, before: sourceBefore, after: sourceAfter, stable: sourceStable, fingerprintScope: "src/**, package.json, evaluator source" },
    environment: { node: process.version, platform: process.platform, architecture: process.arch },
    sessionAudit,
    summary: summarizePairs(pairs),
    scenarios: options.scenarios.map(id => ({ id, description: SCENARIOS[id], summary: summarizePairs(pairs.filter(pair => pair.scenario === id)) })),
    pairs
  };
}

export async function main(args = process.argv.slice(2)) {
  const options = parseOptions(args);
  if (options.help) {
    process.stdout.write(`${JSON.stringify({ usage: "node scripts/task-benefit-evaluator.js [--repetitions 1..50] [--scenario id,id] [--timeout-ms 1..60000] [--max-output-bytes 256..4194304] [--session-audit aggregate.json] [--report new-report.json]", scenarios: SCENARIOS, defaults: DEFAULTS }, null, 2)}\n`);
    return;
  }
  // Reserve with exclusive creation before any work; never overwrite existing evidence.
  let fd;
  try {
    if (options.report) {
      try { fd = fs.openSync(options.report, "wx", 0o600); } catch { throw new EvaluationError("invalid-report-destination"); }
    }
    const report = await runTaskBenefitEvaluation(options);
    const output = `${JSON.stringify(report, null, 2)}\n`;
    if (fd !== undefined) fs.writeFileSync(fd, output);
    process.stdout.write(output);
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    if (fd !== undefined) fs.writeFileSync(fd, `${JSON.stringify(failureReport(error))}\n`);
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function failureReport(error) {
  return { protocolVersion: "agentshell.task-benefit.v1", ok: false, error: error instanceof EvaluationError ? error.code : "evaluation-failed" };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stdout.write(`${JSON.stringify(failureReport(error))}\n`);
    process.exitCode = 1;
  });
}
