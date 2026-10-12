import test from "node:test";
import assert from "node:assert/strict";
import { BoundedCapture } from "../src/core/bounded-capture.js";
import { runBoundedProcess } from "../src/core/bounded-process.js";
import { redactCommandOutput } from "../src/core/compact-command-output.js";

test("capture preserves exact small output across arbitrary chunk boundaries", () => {
  for (const step of [1, 3, 17, 71]) {
    const capture = new BoundedCapture(128);
    const input = Buffer.from("0123456789".repeat(12));
    for (let i = 0; i < input.length; i += step) capture.append(input.subarray(i, i + step));
    assert.deepEqual(capture.buffer(), input);
  }
});

test("capture retains initial context and final error with a strict bound", () => {
  for (const step of [1, 13, 128, 4000]) {
    const capture = new BoundedCapture(128);
    const input = Buffer.from("START\n" + "noise\n".repeat(1000) + "FINAL ERROR\n");
    for (let i = 0; i < input.length; i += step) capture.append(input.subarray(i, i + step));
    const result = capture.buffer();
    assert.equal(result.length, 128);
    assert.match(result.toString(), /^START\n/);
    assert.match(result.toString(), /\[output omitted\]/);
    assert.match(result.toString(), /FINAL ERROR\n$/);
    assert.equal(capture.observedBytes, input.length);
  }
});

test("stdout noise cannot starve a late stderr failure", async () => {
  const result = await runBoundedProcess([process.execPath, "-e",
    "process.stdout.write('noise'.repeat(20000)); setTimeout(() => { console.error('TypeError: final failure'); process.exitCode=1; }, 10)"
  ], process.cwd(), { maxOutputBytes: 1024 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.truncated, true);
  assert.ok(result.capturedBytes <= 1024);
  assert.match(result.stderr, /TypeError: final failure/);
});

test("redaction is idempotent and never appends regex match offsets", () => {
  const input = "prefix API_KEY=secret\nauthorization: Bearer token\nhttps://user:password@example.test";
  const expected = "prefix API_KEY=[REDACTED]\nauthorization: Bearer [REDACTED]\nhttps://user:[REDACTED]@example.test";
  assert.equal(redactCommandOutput(input), expected);
  assert.equal(redactCommandOutput(expected), expected);
});

test("JSON credential strings are redacted while JSON syntax stays valid", () => {
  const input = JSON.stringify({ nested: { password: 'quoted"secret', access_token: "value" }, ready: false });
  assert.deepEqual(JSON.parse(redactCommandOutput(input)), { nested: { password: "[REDACTED]", access_token: "[REDACTED]" }, ready: false });
  assert.equal(redactCommandOutput('{"password":"truncated-secret'), '{"password":"[REDACTED]"');
});
