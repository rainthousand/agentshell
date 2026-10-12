import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { extractMainError } from "../src/core/test-output.js";

test("specific errors outrank noisy stdout totals and retain adjacent policy evidence", () => {
  const summary = extractMainError([
    ...Array.from({ length: 600 }, (_, i) => `ok item=${i}`),
    "verification complete: 1 failures", "",
    "Error: refund eligibility mismatch at src/checkout.js:59:1",
    "REPAIR_CONTEXT refundWindowDays=30 policy=standard-returns example=day-30"
  ].join("\n"));
  assert.equal(summary, "Error: refund eligibility mismatch at src/checkout.js:59:1\nREPAIR_CONTEXT refundWindowDays=30 policy=standard-returns example=day-30");
  assert.equal(extractMainError("3 failed\nTypeError: invalid input\nDetail: limit=42\nok next case"),
    "TypeError: invalid input\nDetail: limit=42");
});

test("compiler, assertion, and TAP diagnostics preserve reasons and locations", () => {
  assert.equal(extractMainError("FAIL build\nsrc/main.ts:12:4: error TS2322: incompatible type"),
    "src/main.ts:12:4: error TS2322: incompatible type");
  assert.equal(extractMainError("not ok 1 - validates\n---\nlocation: 'tests/a.js:8:2'\nfailureType: 'testCodeFailure'\nerror: 'Expected 3, received 2'\ncode: ERR_ASSERTION\n...\nok 2 - fine"),
    "error: 'Expected 3, received 2'\nlocation: 'tests/a.js:8:2'\ncode: ERR_ASSERTION");
  assert.match(extractMainError("AssertionError: mismatch\nExpected: 3\nActual: 2\nat run (test/a.js:4:2)"), /Actual: 2\nat run/);
  const assertion = extractMainError("AssertionError [ERR_ASSERTION]: Expected equal values\n\nfalse !== true\n\n+ actual - expected\n+ false\n- true\ndetail: assertion failed\ncode: ERR_ASSERTION\nat run (test/a.js:4:2)");
  assert.match(assertion, /false !== true/);
  assert.match(assertion, /test\/a.js:4:2/);
  assert.match(assertion, /\[truncated\]/);
});

test("Java exceptions keep causes and source locations without crossing tests", () => {
  const summary = extractMainError([
    "1 failed", "java.lang.RuntimeException: could not load settings",
    "at app.Loader.load(Loader.java:42)",
    "Caused by: java.lang.IllegalArgumentException: password=private-java invalid setting",
    "at app.Config.parse(Config.java:19)",
    "FAIL next test", "java.lang.RuntimeException: unrelated"
  ].join("\n"));
  assert.equal(summary, "java.lang.RuntimeException: could not load settings\nat app.Loader.load(Loader.java:42)\nCaused by: java.lang.IllegalArgumentException: password=[REDACTED] invalid setting\nat app.Config.parse(Config.java:19)");
  const deep = extractMainError(["java.lang.RuntimeException: wrapper", ...Array.from({ length: 7 }, () => "at app.Loader.load(Loader.java:42)"), "Caused by: java.io.IOException: disk unavailable"].join("\n"));
  assert.match(deep, /Caused by: java.io.IOException: disk unavailable/);
  assert.match(deep, /Loader.java:42/);
  assert.match(deep, /\[truncated\]/);
  assert.equal(extractMainError("Main.java:8: error: cannot find symbol\nsymbol: variable missing"), "Main.java:8: error: cannot find symbol\nsymbol: variable missing");
});

test("Python traceback selects the exception with its nearest source frame", () => {
  const summary = extractMainError('Traceback (most recent call last):\n  File "tests/test_config.py", line 12, in test_config\n    load()\n  File "app/config.py", line 34, in load\n    raise ValueError("invalid configuration")\nValueError: invalid configuration password=private-python\nTraceback (most recent call last):\n  File "other.py", line 9\nTypeError: unrelated');
  assert.equal(summary, 'ValueError: invalid configuration password=[REDACTED]\nFile "app/config.py", line 34, in load');
});

test("pytest E diagnostics retain assertion specificity and stop at a separate test", () => {
  const summary = extractMainError("___ test_first ___\n> assert result == 30\nE assert 14 == 30\nE  + where 14 = result\ntests/test_policy.py:18: AssertionError\n___ test_second ___\nE ValueError: unrelated password=other-private");
  assert.equal(summary, "E assert 14 == 30\nE  + where 14 = result\ntests/test_policy.py:18: AssertionError");
  const error = extractMainError("E RuntimeError: request failed\nE password=pytest-private\ntests/test_api.py:8: RuntimeError\n=== short test summary info ===\nFAILED tests/test_api.py");
  assert.equal(error, "E RuntimeError: request failed\nE password=[REDACTED]\ntests/test_api.py:8: RuntimeError");
});

test("multilingual evidence survives controls while secrets remain redacted", () => {
  const summary = extractMainError("\u001b[31mError: \u914d\u7f6e\u9519\u8bef\u001b[0m\n\u539f\u56e0: \u671f\u671b 30 \u5929\npassword=hunter2\n\u001b]8;;https://example.com\u0007src/a.js:3:1\u001b]8;;\u0007\u202e\u0000");
  assert.match(summary, /\u914d\u7f6e\u9519\u8bef/);
  assert.match(summary, /\u671f\u671b 30 \u5929/);
  assert.match(summary, /password=\[REDACTED\]/);
  assert.match(summary, /src\/a.js:3:1/);
  assert.doesNotMatch(summary, /hunter2|example.com|[\u0000\u001b\u202e]/);
});

test("bounded evidence marks omissions and never substitutes a passing footer", () => {
  const long = extractMainError(`Error: ${"x".repeat(4000)}\nreason: other`);
  assert.ok(long.length <= 1600);
  assert.match(long, /\[truncated\]$/);
  assert.match(extractMainError(["Error: mismatch", ...Array.from({ length: 20 }, (_, i) => `detail ${i}`)].join("\n")), /\[truncated\]$/);
  assert.equal(extractMainError("all tests passed"), "Verification failed; inspect log for details");
  assert.equal(extractMainError(""), null);
  assert.equal(extractMainError("Error: first\nreason: wrong\nnot ok 2 - separate\nother details"), "Error: first\nreason: wrong");
  assert.equal(extractMainError("Error: first\nreason: wrong\nTypeError: separate\nother details"), "Error: first\nreason: wrong");
});

test("source CLI preserves failure evidence, related files, cache and success protocol", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-failure-summary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
  for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(root, `noise${i}.js`), "");
  fs.writeFileSync(path.join(root, "check.cjs"), [
    "for (let i = 0; i < 12; i++) console.log(`ok noise${i}.js:1:1`);",
    "console.log('verification complete: 1 failures');",
    "console.error('Error: limit mismatch at check.cjs:2:1');",
    "console.error('Reason: expected=30 actual=14 password=private-value');",
    "process.exitCode = 1;"
  ].join("\n"));
  const cli = path.resolve("src/cli.js");
  function run(args) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", timeout: 30000 });
    assert.equal(result.error, undefined);
    return { status: result.status, output: JSON.parse(result.stdout) };
  }
  const first = run(["verify", "test", "--compact"]);
  assert.equal(first.status, 1);
  assert.equal(first.output.ok, false);
  assert.equal(first.output.protocolVersion, "agentshell.verify.v1");
  assert.match(first.output.summary.mainError, /Error: limit mismatch at check.cjs:2:1\nReason: expected=30 actual=14/);
  assert.doesNotMatch(first.output.summary.mainError, /private-value/);
  assert.ok(first.output.relatedFiles.includes("check.cjs"));
  assert.equal(first.output.relatedFiles[0], "check.cjs");
  const cached = run(["verify", "test", "--compact"]);
  assert.equal(cached.status, 1);
  assert.equal(cached.output.cacheHit, true);
  assert.deepEqual(cached.output.summary, first.output.summary);
  const log = run(["log", "get", first.output.logRef, "--tail", "20"]);
  assert.match(log.output.combined, /expected=30 actual=14/);
  fs.writeFileSync(path.join(root, "check.cjs"), "console.error('Error: historical message');\nprocess.exitCode = 0;");
  const success = run(["verify", "test", "--no-cache", "--compact"]);
  assert.equal(success.status, 0);
  assert.equal(success.output.ok, true);
  assert.deepEqual(success.output.summary, { mainError: null, failedTests: 0 });
});
