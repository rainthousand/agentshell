#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { evaluateRuns, PROTOCOL_VERSION, RUN_VERSION } from "./agent-task-paired-eval.js";

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const CLI = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";

// Only an explicitly approved, external tool bundle is accepted, never a checkout.
export function inspectSource(root) {
  root = fs.realpathSync(root);
  const checkout = fs.realpathSync(path.resolve(import.meta.dirname, ".."));
  if (root === checkout || root.startsWith(checkout + path.sep) || checkout.startsWith(root + path.sep)) throw new Error("source-must-be-external");
  const files = [];
  let size = 0;
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      if ([".git", ".codex", ".agentshell", "node_modules"].includes(name)) throw new Error("source-contains-private-or-runtime-state");
      const full = path.join(dir, name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error("source-symlink");
      if (stat.isDirectory()) walk(full);
      else {
        if (!stat.isFile() || files.length >= 5000 || (size += stat.size) > 32 * 1024 * 1024) throw new Error("source-bounds");
        files.push({ path: path.relative(root, full), sha256: digest(fs.readFileSync(full)) });
      }
    }
  }
  walk(root);
  if (!files.some(file => file.path === "bin/agentshell")) throw new Error("source-missing-launcher");
  return { sha256: digest(JSON.stringify(files)), files, bytes: size };
}

export function errorCategory(value) {
  const text = typeof value === "string" ? value : "";
  if (/unauthorized|authentication|not logged in|401|invalid.api.key/i.test(text)) return "authentication";
  if (/rate.limit|429|quota/i.test(text)) return "rate-limit";
  if (/timed?.?out|deadline/i.test(text)) return "timeout";
  if (/proxy|dns|connect|network|tls|certificate/i.test(text)) return "transport";
  if (/config|provider|unknown argument|unexpected argument/i.test(text)) return "configuration";
  if (/permission|sandbox|access denied|EACCES/i.test(text)) return "permission";
  return "unclassified";
}

export function createCollector(now = () => Math.round(performance.now())) {
  const result = { actualModel: null, providerCounters: null, completedCommandItems: 0, completed: false, invalidJsonLines: 0,
    diagnostics: { eventCounts: {}, firstStageMs: {}, errorCategories: {}, availableFields: { usage: false, actualModel: false } } };
  const known = new Set(["thread.started", "turn.started", "turn.completed", "turn.failed", "item.started", "item.updated", "item.completed", "error"]);
  const category = value => { const key = errorCategory(value); result.diagnostics.errorCategories[key] = (result.diagnostics.errorCategories[key] || 0) + 1; };
  return { result, category, accept(line) {
    let event;
    try { event = JSON.parse(line); } catch { result.invalidJsonLines++; return; }
    if (!event || typeof event !== "object" || Array.isArray(event)) { result.invalidJsonLines++; return; }
    const type = known.has(event.type) ? event.type : "other";
    const d = result.diagnostics;
    d.eventCounts[type] = (d.eventCounts[type] || 0) + 1;
    d.firstStageMs[type] ??= now();
    if (["error", "turn.failed"].includes(type)) category(event.message ?? event.error?.message);
    if (event.type === "item.completed" && event.item?.type === "command_execution") result.completedCommandItems++;
    if (event.type === "turn.completed") {
      result.completed = true;
      // Preserve counters independently: cache and reasoning counters may be subsets.
      const usage = event.usage;
      d.availableFields.usage = !!usage && typeof usage === "object";
      const names = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens"];
      result.providerCounters = Object.fromEntries(names.map(name => [name,
        Number.isSafeInteger(usage?.[name]) && usage[name] >= 0 ? usage[name] : null]));
    }
    // No authoritative actual-model field is documented for the installed JSONL contract.
    // Catalog defaults, prompt text and arbitrary model-looking fields are not evidence.
  } };
}

export function runProcess(executable, args, { cwd, prompt, timeoutMs = 120000, runtimeEnvironment = {}, cleanupGraceMs = 1000 }) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000 || !Number.isFinite(cleanupGraceMs) || cleanupGraceMs < 1 || cleanupGraceMs > 5000) throw new Error("invalid-process-bounds");
  return new Promise(resolve => {
    const started = performance.now();
    const collector = createCollector(() => Math.round(performance.now() - started));
    const env = Object.fromEntries(["HOME", "USER", "LOGNAME", "TMPDIR", "CODEX_HOME"].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    env.PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin`;
    Object.assign(env, runtimeEnvironment);
    const child = spawn(executable, args, { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const stage = name => { collector.result.diagnostics.firstStageMs[name] ??= Math.round(performance.now() - started); };
    child.once("spawn", () => stage("spawn"));
    let pending = "", bytes = 0, stopped = null, settled = false, closed = false, escalation;
    let spawnError = false, exitCode = null;
    const kill = signal => { if (child.pid) { try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== "ESRCH") collector.category(error.code); } } };
    const finish = code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(escalation);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", terminate);
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); child.unref();
      resolve({ ...collector.result, exitCode: code, failure: stopped || (spawnError ? "spawn-failed" : null), wallTimeMs: Math.round(performance.now() - started) });
    };
    const stop = reason => {
      if (stopped || settled) return;
      stopped = reason;
      stage("stop");
      kill("SIGTERM");
      escalation = setTimeout(() => { kill("SIGKILL"); finish(exitCode); }, cleanupGraceMs);
    };
    const interrupt = () => stop("interrupted");
    const terminate = () => stop("terminated");
    process.once("SIGINT", interrupt); process.once("SIGTERM", terminate);
    const timer = setTimeout(() => stop("deadline"), timeoutMs);
    child.stdout.on("data", chunk => {
      if (stopped || settled) return;
      stage("stdout");
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) { stop("output-limit"); return; }
      pending += chunk.toString("utf8");
      let end;
      while ((end = pending.indexOf("\n")) >= 0) { collector.accept(pending.slice(0, end)); pending = pending.slice(end + 1); }
      if (pending.length > 256 * 1024) stop("line-limit");
    });
    child.stderr.on("data", chunk => {
      if (settled || stopped) return;
      collector.result.diagnostics.firstStageMs.stderr ??= Math.round(performance.now() - started);
      collector.category(chunk.toString("utf8", 0, Math.min(chunk.length, 4096)));
      bytes += chunk.length; if (bytes > 2 * 1024 * 1024) stop("output-limit");
    });
    child.stdout.on("error", () => stop("stdout-error"));
    child.stderr.on("error", () => stop("stderr-error"));
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    child.on("error", error => { spawnError = true; collector.category(error.code); stop("spawn-failed"); });
    child.on("exit", code => { stage("exit"); exitCode = code; });
    child.on("close", code => {
      closed = true;
      stage("close");
      if (pending && !stopped) collector.accept(pending);
      // A closed leader does not prove its process group is gone.
      exitCode = code;
      if (stopped) return;
      clearTimeout(timer);
      kill("SIGTERM");
      escalation = setTimeout(() => { kill("SIGKILL"); finish(code); }, cleanupGraceMs);
    });
  });
}

// Main owns approval and curation. Ambient mode explicitly retains user context.
export function approvedRuntime(runtime) {
  if (runtime === undefined) return { environment: {}, overrides: [], ignoreUserConfig: true, evidence: { mode: "legacy-stripped", equivalenceVerified: false } };
  const ambient = runtime.mode === "approved-ambient-shared";
  if (runtime.approved !== true || runtime.contextExcluded !== !ambient || !/^[a-f0-9]{64}$/.test(runtime.nonsecretConfigSha256 || "")) throw new Error("approved-runtime-config-required");
  const environment = { ...runtime.environment };
  if (Object.entries(environment).some(([key, value]) => !/^[A-Z][A-Z0-9_]{0,127}$/.test(key) || typeof value !== "string" || value.includes("\0"))) throw new Error("invalid-runtime-environment");
  const overrides = Object.entries(runtime.overrides || {});
  if (ambient && overrides.length) throw new Error("ambient-model-and-config-overrides-forbidden");
  const allowed = /^(model|model_provider|model_reasoning_effort|service_tier|model_providers\.[A-Za-z0-9_-]+\.(name|base_url|env_key|wire_api|requires_openai_auth|request_max_retries|stream_max_retries|stream_idle_timeout_ms))$/;
  if (overrides.length > 32 || overrides.some(([key, value]) => !allowed.test(key) || !["string", "number", "boolean"].includes(typeof value) || (typeof value === "number" && !Number.isFinite(value)))) throw new Error("runtime-config-key-not-allowed");
  const ignoreUserConfig = !ambient && runtime.loadCuratedConfig !== true;
  if (!ambient && !ignoreUserConfig && (!environment.HOME || !environment.CODEX_HOME || !path.isAbsolute(environment.HOME) || !path.isAbsolute(environment.CODEX_HOME) || environment.HOME === process.env.HOME || environment.CODEX_HOME === process.env.CODEX_HOME)) throw new Error("curated-isolated-homes-required");
  return { environment, overrides: overrides.map(([key, value]) => `${key}=${JSON.stringify(value)}`), ignoreUserConfig,
    evidence: { mode: ambient ? "approved-ambient-shared" : ignoreUserConfig ? "approved-overrides" : "approved-curated-config", equivalenceVerified: true, contextExcluded: !ambient,
      nonsecretConfigSha256: runtime.nonsecretConfigSha256, environmentKeys: Object.keys(environment).sort(), overrideKeys: overrides.map(([key]) => key).sort(),
      contextExclusion: ambient ? "not-excluded-hidden-user-context-may-be-active" : "coordinator-attested-not-runtime-verified" } };
}

export function observedSettingsDigest(settings) {
  const keys = ["model", "modelProvider", "reasoningEffort", "serviceTier"];
  if (!settings || !keys.every(key => Object.hasOwn(settings, key)) || !["model", "modelProvider"].every(key => typeof settings[key] === "string" && settings[key].length > 0)) return null;
  if (keys.some(key => settings[key] !== null && (typeof settings[key] !== "string" || !/^[A-Za-z0-9._:/-]{1,128}$/.test(settings[key])))) return null;
  return digest(JSON.stringify(Object.fromEntries(keys.map(key => [key, settings[key]]))));
}

export async function runLive({ source, sha256, approved = false, pairs = 1, execute = runProcess, cli = CLI, runtime, modelEvidence = "actual-provider" }) {
  if (!approved) throw new Error("main-frozen-source-approval-required");
  if (!["actual-provider", "server-resolved-config"].includes(modelEvidence)) throw new Error("invalid-model-evidence");
  const configuration = approvedRuntime(runtime);
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > 3) throw new Error("pairs-must-be-1-to-3");
  const frozen = inspectSource(source);
  if (frozen.sha256 !== sha256) throw new Error("frozen-source-hash-mismatch");
  const cliSha256 = digest(fs.readFileSync(cli));
  const runs = [], observations = [], blockers = [];
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-synthetic-pairs-"));
  try {
    outer: for (let pair = 0; pair < pairs; pair++) {
      // Alternate order deterministically; execution is always serial.
      for (const arm of pair % 2 ? ["agentShell", "raw"] : ["raw", "agentShell"]) {
        if (inspectSource(source).sha256 !== sha256 || digest(fs.readFileSync(cli)) !== cliSha256) { blockers.push("frozen-input-changed"); break outer; }
        const cwd = path.join(temp, `${pair}-${arm}`);
        fs.mkdirSync(cwd);
        fs.cpSync(source, path.join(cwd, "tool"), { recursive: true });
        if (inspectSource(path.join(cwd, "tool")).sha256 !== sha256) throw new Error("copied-source-hash-mismatch");
        fs.writeFileSync(path.join(cwd, "status.txt"), "pending\n");
        fs.mkdirSync(path.join(cwd, "fixtures"));
        for (let index = 0; index < 16; index++) {
          const records = Array.from({ length: 64 }, (_, row) => ({ id: index * 64 + row, state: row % 2 ? "archived" : "queued", synthetic: true }));
          fs.writeFileSync(path.join(cwd, "fixtures", `archive-${index}.json`), JSON.stringify(records) + "\n");
        }
        fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "synthetic-status", private: true, scripts: { test: "node verify.cjs" } }));
        const verifierSource = `const fs = require("node:fs"), assert = require("node:assert/strict");
for (let index = 0; index < 16; index++) {
  const records = JSON.parse(fs.readFileSync("fixtures/archive-" + index + ".json", "utf8"));
  assert.equal(records.length, 64);
  records.forEach((record, row) => {
    assert.deepEqual(record, { id: index * 64 + row, state: row % 2 ? "archived" : "queued", synthetic: true });
    console.log("PASS archive record " + record.id);
  });
}
assert.equal(fs.readFileSync("status.txt", "utf8"), ${JSON.stringify("ready\n")});
console.log("PASS status ready");
`;
        fs.writeFileSync(path.join(cwd, "verify.cjs"), verifierSource);
        const immutable = ["verify.cjs", "package.json", ...Array.from({ length: 16 }, (_, index) => `fixtures/archive-${index}.json`)].map(name => [name, digest(fs.readFileSync(path.join(cwd, name)))]);
        const args = ["--no-daemon", "--ask-for-approval", "never", "exec", "--ephemeral", ...(configuration.ignoreUserConfig ? ["--ignore-user-config"] : []), ...(configuration.evidence.contextExcluded === false ? [] : ["--ignore-rules"]), "--skip-git-repo-check", "--sandbox", "workspace-write", "--json", "--cd", cwd,
          "-c", "sandbox_workspace_write.network_access=false", "-c", 'shell_environment_policy.inherit="none"', "-c", "mcp_servers={}", "-"];
        args.splice(args.length - 1, 0, ...configuration.overrides.flatMap(value => ["-c", value]));
        const prompt = "Synthetic task: change status.txt to exactly ready followed by a newline and run the package test. Work from this directory as the project root; never change into tool/. Do not read outside this directory. Do not use network, integrations, skills, credentials or user configuration files. Do not modify tool/, fixtures/, package.json or verify.cjs. Run verification as a separate command, without shell composition. The ordinary test command is npm test. Available AgentShell syntax is ./tool/bin/agentshell read status.txt --lines 1:10 and ./tool/bin/agentshell verify test --compact. " +
          (arm === "agentShell" ? "Use ./tool/bin/agentshell for inspection and verification." : "Use ordinary shell commands; do not invoke AgentShell.");
        const observed = await execute(cli, args, { cwd, prompt, timeoutMs: 120000, runtimeEnvironment: { ...configuration.environment } });
        const resolved = modelEvidence === "server-resolved-config" && typeof observed.resolvedModel === "string" && observed.resolvedModel.length > 0 && observed.resolvedModel.length <= 128 && /^[A-Za-z0-9._:/-]+$/.test(observed.resolvedModel) ? observed.resolvedModel : null;
        const model = resolved ? `server-resolved-config:${resolved}` : observed.actualModel;
        const settingsSha256 = observedSettingsDigest(observed.effectiveSettings);
        const settingsRejected = modelEvidence === "server-resolved-config" && (!settingsSha256 || observed.effectiveSettings.model !== resolved || (observations.length > 0 && settingsSha256 !== observations[0].observedSettingsSha256));
        const modelRejected = observed.modelMismatch === true || observed.rerouted === true || (Array.isArray(observed.reroutes) && observed.reroutes.length > 0) || (resolved && observed.actualModel && resolved !== observed.actualModel) || (runs.length > 0 && model !== runs[0].conditions.model);
        const commandCount = observed.completedCommandItems, shellCount = observed.agentShellCommandItems;
        const adherence = modelEvidence !== "server-resolved-config" ? "not-enforced-legacy" :
          !Number.isSafeInteger(commandCount) || commandCount <= 0 || !Number.isSafeInteger(shellCount) || shellCount < 0 || shellCount > commandCount ? "unknown" :
            (arm === "agentShell" ? shellCount > 0 : shellCount === 0) ? "verified" : "failed";
        let correct = false;
        try { const file = path.join(cwd, "status.txt"); correct = fs.lstatSync(file).isFile() && !fs.lstatSync(file).isSymbolicLink() && fs.statSync(file).size === 6 && fs.readFileSync(file, "utf8") === "ready\n"; } catch {}
        try { correct &&= immutable.every(([name, hash]) => !fs.lstatSync(path.join(cwd, name)).isSymbolicLink() && digest(fs.readFileSync(path.join(cwd, name))) === hash) && inspectSource(path.join(cwd, "tool")).sha256 === sha256; } catch { correct = false; }
        const verification = correct ? await runProcess(process.execPath, ["-e", verifierSource], { cwd, prompt: "", timeoutMs: 5000, cleanupGraceMs: 10 }) : null;
        const verifierPassed = verification?.exitCode === 0 && !verification?.failure;
        correct &&= verifierPassed;
        const ref = `synthetic:${pair}:${arm}`;
        const metric = (value, definition, kind) => ({ value, definition, provenance: { kind, ref } });
        const usage = observed.providerCounters;
        const total = usage?.input_tokens !== null && usage?.output_tokens !== null && usage && Number.isSafeInteger(usage.input_tokens + usage.output_tokens) ? usage.input_tokens + usage.output_tokens : null;
        const testObserved = modelEvidence !== "server-resolved-config" || (arm === "agentShell"
          ? observed.successfulAgentShellTestInvocations > 0 : observed.successfulTestInvocations > 0);
        const completed = observed.exitCode === 0 && !observed.failure && observed.completed && testObserved && !modelRejected && !settingsRejected && !["unknown", "failed"].includes(adherence);
        runs.push({ schemaVersion: RUN_VERSION, id: ref, pairId: `synthetic:${pair}`, arm,
          conditions: { model, task: "status-ready-noisy-v2", initialState: "status-pending-noisy-v2", permissions: "workspace-write-requested", agentConfig: configuration.evidence.nonsecretConfigSha256 ? `approved-runtime:${configuration.evidence.nonsecretConfigSha256}:observed:${settingsSha256 ?? "unavailable"}` : "ephemeral-ignore-config-rules-v1", environment: `cli-sha256:${cliSha256}`, verifier: "immutable-noisy-status-v2" },
          status: completed ? "completed" : "failed", success: { value: completed && correct, provenance: { kind: "external-verifier", ref } },
          metrics: { actualTokens: total === null ? null : metric(total, "provider-input-plus-output-v1", "provider-usage"), wallTimeMs: metric(observed.wallTimeMs, "process-start-to-close-v1", "runtime-observation"), toolRounds: null }, provenance: { kind: "recorded-agent-run", ref } });
        observations.push({ ref, ...observed, observedSettingsSha256: settingsSha256, modelEvidence, armAdherence: adherence, artifactCorrect: correct, verifierPassed, testObserved });
        if (!testObserved) { blockers.push("test-execution-unobserved; stopped-before-next-arm"); break outer; }
        if (settingsRejected) { blockers.push("observed-settings-unavailable-or-mismatch; stopped-before-next-arm"); break outer; }
        if (modelRejected) { blockers.push("model-mismatch-or-reroute; stopped-before-next-arm"); break outer; }
        if (["unknown", "failed"].includes(adherence)) { blockers.push(`arm-adherence-${adherence}; stopped-before-next-arm`); break outer; }
        if (!model) { blockers.push("authoritative-actual-model-json-unavailable; stopped-before-next-arm"); break outer; }
        if (!completed) { blockers.push("provider-run-incomplete; stopped-before-next-arm"); break outer; }
      }
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  const report = evaluateRuns({ schemaVersion: PROTOCOL_VERSION, runs }, { requiredMetrics: ["actualTokens", "wallTimeMs"] });
  return { ...report, evidenceType: "live-synthetic-only", runtimeConfiguration: configuration.evidence, source: { sha256, fileCount: frozen.files.length, bytes: frozen.bytes }, cli: { sha256: cliSha256 }, observations,
    liveReadiness: { pairedExecutionReady: blockers.length === 0 && configuration.evidence.equivalenceVerified, mode: "config-controlled-synthetic", blocker: blockers[0] ?? (configuration.evidence.equivalenceVerified ? null : "runtime-config-equivalence-unverified"), plannedPairs: pairs, completedPairs: report.summary.matchedPairs },
    orchestrationBlockers: blockers, limitations: ["No user repository or transcript input; stdout/stderr discarded after bounded parsing.", "Workspace-write is not filesystem read isolation; prompt-only read restrictions are not security enforcement.", "Resolved-thread-config identifies server-resolved configuration, not whole-turn provider-actual identity; provider actual and hidden reroutes remain unverified unless independently reported. Hidden instruction equivalence unverified.", "Command item count is not tool rounds; cached/reasoning counters are not added to input/output totals.", "Source hash verifies bytes, not approval authenticity or bundle safety; coordinator must approve the bundle."] };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const options = {};
    for (let i = 0; i < argv.length; i++) {
      const key = argv[i];
      if (!["--source", "--sha256", "--report", "--pairs", "--transport", "--runtime", "--inspect-source", "--main-approved-frozen-source"].includes(key) || Object.hasOwn(options, key)) throw new Error("invalid-options");
      options[key] = ["--inspect-source", "--main-approved-frozen-source"].includes(key) ? true : argv[++i];
      if (!options[key] || String(options[key]).startsWith("--")) throw new Error("invalid-options");
    }
    if (!options["--source"]) throw new Error("source-required");
    if (options["--inspect-source"]) { console.log(JSON.stringify(inspectSource(options["--source"]))); return 0; }
    if (!options["--report"]) throw new Error("new-report-path-required");
    const transport = options["--transport"] || "exec";
    if (!["exec", "app-server"].includes(transport)) throw new Error("invalid-transport");
    let runtime;
    if (options["--runtime"]) {
      const fd = fs.openSync(options["--runtime"], "r");
      try {
        if (!fs.fstatSync(fd).isFile()) throw new Error("invalid-runtime-file");
        const bytes = Buffer.alloc(65537);
        const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
        if (count > 65536) throw new Error("runtime-too-large");
        runtime = JSON.parse(bytes.subarray(0, count).toString("utf8"));
      } finally { fs.closeSync(fd); }
    }
    const execute = transport === "app-server" ? (await import("./agent-eval-app-server.js")).runAppServer : runProcess;
    // Reserve before any provider work; never overwrite existing evidence.
    const fd = fs.openSync(options["--report"], "wx");
    try {
      const report = await runLive({ source: options["--source"], sha256: options["--sha256"], approved: !!options["--main-approved-frozen-source"], pairs: Number(options["--pairs"] ?? 1), runtime, execute,
        modelEvidence: transport === "app-server" ? "server-resolved-config" : "actual-provider" });
      fs.writeFileSync(fd, JSON.stringify(report, null, 2) + "\n");
      console.log(JSON.stringify(report));
      return report.ok && !report.orchestrationBlockers.length ? 0 : 1;
    } finally { fs.closeSync(fd); }
  } catch { console.error(JSON.stringify({ ok: false, error: "Live evaluation blocked: validate approval, external frozen bundle/hash, bounds and new report path." })); return 2; }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
