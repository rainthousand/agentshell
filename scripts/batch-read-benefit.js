#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const answerFields = [
  "file", "content", "range", "matchedLine", "totalLines", "lineNumbering",
  "hash", "hashScope", "hashBytes", "hashWindow", "mode", "byteSize", "bounded", "truncated"
];

export function compareAnswers(batch, separate) {
  const differences = [];
  const expectedStatus = separate.every((item) => item.ok) ? "complete"
    : separate.every((item) => !item.ok) ? "failed" : "partial";
  if (batch.ok !== true) differences.push({ field: "ok" });
  if (batch.status !== expectedStatus) differences.push({ field: "status" });
  if (batch.results?.length !== separate.length) differences.push({ field: "results.length" });
  separate.forEach((item, index) => {
    const actual = batch.results?.[index];
    if (actual?.index !== index) differences.push({ index, field: "index" });
    if (actual?.ok !== item.ok) {
      differences.push({ index, field: "ok" });
      return;
    }
    // Batch failures intentionally omit single-read details and suggested actions.
    const fields = item.ok ? answerFields : ["error.code", "error.message"];
    for (const field of fields) {
      const value = (result) => field.startsWith("error.") ? result?.error?.[field.slice(6)] : result?.[field];
      if (!isDeepStrictEqual(value(actual), value(item))) differences.push({ index, field });
    }
  });
  return { equivalent: differences.length === 0, expectedStatus, differences };
}

export function isolatedCliEnv(cwd, inherited = process.env) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    if (/^(AGENTSHELL_|NODE_|DEBUG(?:_|$))/.test(key) || key === "VSCODE_INSPECTOR_OPTIONS") delete env[key];
  }
  const home = path.join(cwd, ".isolated-home");
  return { ...env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, ".codex") };
}

function invokeCli(args, cwd) {
  const env = isolatedCliEnv(cwd);
  fs.mkdirSync(env.CODEX_HOME, { recursive: true });
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", timeout: 15000, maxBuffer: 1024 * 1024,
    env
  });
  if (result.error || result.signal) throw result.error ?? new Error(`CLI terminated by ${result.signal}`);
  return result;
}

function execute(invoke, args, root, batch) {
  const result = invoke(args, root);
  const payload = JSON.parse(result.stdout);
  const expectedExit = payload.ok ? 0 : 1;
  if (result.status !== expectedExit) throw new Error(`Unexpected CLI exit ${result.status} for ${args.join(" ")}`);
  if (batch && payload.ok !== true) throw new Error("Batch request failed before per-file execution");
  return {
    args, exitCode: result.status, payload,
    stdoutBytes: Buffer.byteLength(result.stdout),
    stderrBytes: Buffer.byteLength(result.stderr ?? "")
  };
}

function totals(calls) {
  const stdoutBytes = calls.reduce((sum, call) => sum + call.stdoutBytes, 0);
  const stderrBytes = calls.reduce((sum, call) => sum + call.stderrBytes, 0);
  return {
    toolCalls: calls.length, stdoutBytes, stderrBytes,
    fullSerializedOutputBytes: stdoutBytes + stderrBytes,
    calls: calls.map(({ payload, ...call }) => call)
  };
}

export function measureBatchReadBenefit({ invoke = invokeCli } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-batch-benefit-"));
  try {
    fs.writeFileSync(path.join(root, "a.txt"), "alpha\nbeta\ngamma\ndelta\n");
    fs.writeFileSync(path.join(root, "b.txt"), "red\ngreen\nblue\n");
    fs.writeFileSync(path.join(root, "wide.txt"), "first\nsecond\n" + "x".repeat(600000));
    const definitions = [
      { name: "complete", locations: [["a.txt", "1:2"], ["b.txt", "2:3"], ["a.txt", "3:4"]] },
      { name: "partial", locations: [["a.txt", "1:2"], ["missing.txt", "1:2"], ["b.txt", "2:3"]] },
      { name: "failed", locations: [["missing.txt", "1:2"], ["a.txt", "99:100"]] },
      { name: "hash-scope-difference", locations: [["wide.txt", "1:2"], ["a.txt", "1:2"]], expectedEquivalent: false }
    ];
    const cases = definitions.map(({ name, locations, expectedEquivalent = true }) => {
      const separateCalls = locations.map(([file, lines]) => execute(invoke, ["read", file, "--lines", lines], root, false));
      const batchCall = execute(invoke, ["read", "batch", ...locations.flatMap(([file, lines]) => ["--target", `${file}:${lines}`])], root, true);
      const comparison = compareAnswers(batchCall.payload, separateCalls.map((call) => call.payload));
      const separate = totals(separateCalls);
      const batch = totals([batchCall]);
      return {
        name, locations, expectedEquivalent, comparison,
        status: batchCall.payload.status,
        hashScopes: {
          separate: separateCalls.map((call) => call.payload.hashScope ?? null),
          batch: batchCall.payload.results.map((item) => item.hashScope ?? null)
        },
        separate, batch,
        toolCallsSaved: separate.toolCalls - batch.toolCalls,
        equivalentToolCallsSaved: comparison.equivalent ? separate.toolCalls - batch.toolCalls : 0,
        outputBytesSaved: separate.fullSerializedOutputBytes - batch.fullSerializedOutputBytes
      };
    });
    return {
      ok: cases.every((item) => item.comparison.equivalent === item.expectedEquivalent),
      measurement: "Sequential source CLI invocations, one command per tool call; not observed agent scheduling or latency. Negative byte savings mean batch output is larger.",
      attribution: "Round savings measure the existing read batch route, not a newly added batch feature. The new benefit is bounded line-range reads; the hash-scope-difference case demonstrates their distinct hash semantics and is not credited as equivalent savings.",
      isolation: "Temporary HOME and CODEX_HOME; inherited AgentShell, Node, and debug overrides removed. Events remain enabled and the normal temporary-workspace registry policy is unchanged.",
      recordedCliEvents: fs.existsSync(path.join(root, ".agentshell", "events.jsonl"))
        ? fs.readFileSync(path.join(root, ".agentshell", "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).length : 0,
      outputAccounting: "Full emitted stdout and stderr UTF-8 bytes, including wrappers, errors, formatting and final newlines; excludes tool transport envelopes and this report.",
      answerSemantics: { exactFields: answerFields, errorFields: ["error.code", "error.message"], note: "Exact deep equality; same text with different hash scope is not equivalent. Work counters and protocol wrappers are excluded from answer equality but included in output bytes." },
      errorSemantics: "Batch outer ok/exit 0 means request execution, not all targets succeeded. Compare ordered per-target ok, error code/message, and aggregate complete/partial/failed status.",
      cases
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = measureBatchReadBenefit();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
}
