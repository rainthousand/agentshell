import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

import { readBatch, parseBatchTarget } from "../src/commands/read-batch.js";
import {
  MAX_BATCH_CONTENT_CHARS,
  MAX_BATCH_TARGETS,
  MAX_BATCH_WORK_BYTES,
  MAX_TARGET_CONTENT_CHARS
} from "../src/core/batch-read.js";

test("target parser supports strings and structured objects", () => {
  assert.deepEqual(parseBatchTarget("src/a.js:2:8").target, {
    file: "src/a.js", mode: "lines", value: "2:8"
  });
  assert.deepEqual(parseBatchTarget("src/a.js@around=needle").target, {
    file: "src/a.js", mode: "around", value: "needle"
  });
  assert.deepEqual(parseBatchTarget("src/a.js@head=12").target, {
    file: "src/a.js", mode: "head", value: 12
  });
  assert.deepEqual(parseBatchTarget({ file: "src/a.js", tail: 9 }).target, {
    file: "src/a.js", mode: "tail", value: 9
  });
});

test("batch read preserves order and reports partial failures", async () => {
  const root = fixture();
  const result = await readBatch(root, [
    "a.txt:2:3",
    "missing.txt@head=2",
    { file: "b.txt", around: "green" },
    "not-a-target"
  ]);

  assert.equal(result.ok, true);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.results.map((item) => item.index), [0, 1, 2, 3]);
  assert.deepEqual(result.summary, {
    requested: 4,
    succeeded: 2,
    failed: 2,
    contentChars: result.results[0].content.length + result.results[2].content.length,
    contentLimitChars: MAX_BATCH_CONTENT_CHARS,
    workBytes: result.results[0].workBytes + result.results[2].workBytes,
    workBudgetBytes: 3 * 512 * 1024,
    workLimitBytes: MAX_BATCH_WORK_BYTES,
    truncatedResults: 0
  });
  assert.match(result.results[0].content, /2 \| two/);
  assert.equal(result.results[1].error.code, "FILE_NOT_FOUND");
  assert.equal(result.results[2].matchedLine, 2);
  assert.equal(result.results[3].error.code, "INVALID_ARGUMENT");
});

test("batch read reuses traversal, symlink, hash, and large-file protections", async () => {
  const root = fixture();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-batch-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret\n");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "link.txt"));
  fs.writeFileSync(path.join(root, "large.log"), `${"x".repeat(1023)}\n`.repeat(9000));

  const result = await readBatch(root, [
    "../secret.txt@head=1",
    `${path.join(outside, "secret.txt")}@head=1`,
    "link.txt@head=1",
    "large.log:1:2",
    "large.log@head=2"
  ]);

  assert.equal(result.status, "partial");
  assert.equal(result.results[0].error.code, "FILE_OUTSIDE_WORKSPACE");
  assert.equal(result.results[1].error.code, "INVALID_ARGUMENT");
  assert.equal(result.results[2].error.code, "FILE_OUTSIDE_WORKSPACE");
  assert.equal(result.results[3].ok, true);
  assert.equal(result.results[3].hashScope, "window");
  assert.deepEqual(result.results[3].range, { start: 1, end: 2 });
  assert.equal(result.results[4].ok, true);
  assert.match(result.results[4].hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(result.results[4].truncated.value, true);
});

test("request and content budgets are strict", async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, "wide.txt"), `${"z".repeat(1000)}\n`.repeat(100));

  const empty = await readBatch(root, []);
  const excessive = await readBatch(root, Array.from({ length: MAX_BATCH_TARGETS + 1 }, () => "a.txt@head=1"));
  const result = await readBatch(root, Array.from({ length: 6 }, () => "wide.txt@head=20"));

  assert.equal(empty.ok, false);
  assert.equal(excessive.ok, false);
  assert.equal(result.summary.contentChars, MAX_BATCH_CONTENT_CHARS);
  assert.ok(result.results.every((item) => item.content.length <= MAX_TARGET_CONTENT_CHARS));
  assert.equal(result.results.at(-1).content.length, 0);
  assert.equal(result.results.at(-1).truncated.value, true);
});

test("twenty oversized reads share a strict total work budget", async () => {
  const root = fixture();
  const large = path.join(root, "large.log");
  fs.writeFileSync(large, `${"x".repeat(1023)}\n`.repeat(9000));

  const result = await readBatch(root, Array.from({ length: 20 }, () => "large.log@head=2"));

  assert.equal(result.ok, true);
  assert.equal(result.status, "complete");
  assert.equal(result.summary.workBytes, MAX_BATCH_WORK_BYTES);
  assert.equal(result.summary.workBudgetBytes, MAX_BATCH_WORK_BYTES);
  assert.equal(result.summary.workLimitBytes, MAX_BATCH_WORK_BYTES);
  assert.ok(result.results.every((item) => item.hashScope === "window"));
  assert.ok(result.results.every((item) => item.workBytes <= 512 * 1024));
  assert.equal(result.results.reduce((total, item) => total + item.workBytes, 0), MAX_BATCH_WORK_BYTES);
});

test("all item failures produce a completed failed status", async () => {
  const root = fixture();
  const result = await readBatch(root, ["missing.txt@tail=2", "bad"]);

  assert.equal(result.ok, true);
  assert.equal(result.status, "failed");
  assert.equal(result.summary.succeeded, 0);
  assert.equal(result.summary.failed, 2);
});

test("known ranges in large files use bounded windows with exact hashes", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const content = Buffer.from("alpha\nbeta\n" + "x".repeat(600000));
  fs.writeFileSync(path.join(root, "source.txt"), content);
  const result = await readBatch(root, ["source.txt:1:2", "a.txt:2:3"], { maxWorkBytes: 24 });
  const first = result.results[0];
  assert.equal(result.status, "partial"); // The second full-file range also has a 12-byte window.
  assert.equal(first.content, "1 | alpha\n2 | beta");
  assert.equal(first.bounded, true);
  assert.equal(first.totalLines, null);
  assert.equal(first.hashScope, "window");
  assert.equal(first.hash, `sha256:${crypto.createHash("sha256").update(content.subarray(0, 12)).digest("hex")}`);
  assert.deepEqual(first.hashWindow, { start: 0, end: 12 });
  assert.equal(first.workBytes, 12);
  assert.equal(first.truncated.value, true);
  assert.equal(result.results[1].error.code, "FILE_TOO_LARGE");
  assert.equal(result.summary.workBudgetBytes, 24);
});

test("range windows reject partial lines and preserve per-target failure isolation", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "source.txt"), "one\ntwo\nthree\n");
  const result = await readBatch(root, ["source.txt:2:2", "source.txt:1:1"], { maxWorkBytes: 14 });
  assert.equal(result.status, "partial");
  assert.equal(result.results[0].error.code, "FILE_TOO_LARGE");
  assert.equal(result.results[1].content, "1 | one");
  const boundary = await readBatch(root, ["source.txt:2:2"], { maxWorkBytes: 8 });
  assert.equal(boundary.results[0].content, "2 | two");
});

test("range windows handle CRLF, UTF-8 boundaries, and full-file final lines", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "source.txt"), "\u4e2d\r\n\u6587\r\nend");
  const partial = await readBatch(root, ["source.txt:1:1"], { maxWorkBytes: 6 });
  assert.equal(partial.results[0].content, "1 | \u4e2d");
  const splitCRLF = await readBatch(root, ["source.txt:1:1"], { maxWorkBytes: 4 });
  assert.equal(splitCRLF.results[0].error.code, "FILE_TOO_LARGE");
  const full = await readBatch(root, ["source.txt:3:3"], { maxWorkBytes: 13 });
  assert.equal(full.results[0].content, "3 | end");
  assert.equal(full.results[0].hashScope, "full");
  assert.equal(full.results[0].bounded, false);
});

test("known range batches retain global byte, line, and count bounds", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "source.txt"), "x\n".repeat(300000));
  const result = await readBatch(root, Array(20).fill("source.txt:1:200"));
  assert.equal(result.status, "complete");
  assert.equal(result.summary.workBytes, MAX_BATCH_WORK_BYTES);
  assert.equal(result.summary.workBudgetBytes, MAX_BATCH_WORK_BYTES);
  assert.equal(result.results.reduce((sum, item) => sum + item.content.split("\n").length, 0), 4000);
  const excessive = await readBatch(root, ["source.txt:1:201"]);
  assert.equal(excessive.results[0].error.code, "RANGE_TOO_LARGE");
  const zero = await readBatch(root, ["source.txt:1:1"], { maxWorkBytes: 0 });
  assert.equal(zero.results[0].error.code, "FILE_TOO_LARGE");
  assert.equal(zero.summary.workBudgetBytes, 0);
});

test("schema describes bounded ordered batch results", () => {
  const schema = JSON.parse(fs.readFileSync("schemas/read-batch.schema.json", "utf8"));
  const success = schema.oneOf[0];
  assert.equal(success.properties.protocolVersion.const, "agentshell.read-batch.v1");
  assert.equal(success.properties.results.maxItems, MAX_BATCH_TARGETS);
  assert.equal(success.properties.summary.properties.contentChars.maximum, MAX_BATCH_CONTENT_CHARS);
  assert.equal(success.properties.summary.properties.workBytes.maximum, MAX_BATCH_WORK_BYTES);
  assert.equal(success.properties.summary.properties.workBudgetBytes.maximum, MAX_BATCH_WORK_BYTES);
  assert.equal(schema.$defs.result.oneOf[0].properties.content.maxLength, MAX_TARGET_CONTENT_CHARS);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-batch-read-"));
  fs.writeFileSync(path.join(root, "a.txt"), "one\ntwo\nthree\nfour\n");
  fs.writeFileSync(path.join(root, "b.txt"), "red\ngreen\nblue\n");
  return root;
}

test("compact batch only drops successful target echoes and measures fewer wire bytes", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const targets = ["a.txt:1:2", "b.txt@around=green", "missing.txt@head=1", "bad"];
  const full = await readBatch(root, targets);
  const compact = await readBatch(root, targets, { compact: true });
  assert.deepEqual(await readBatch(root, targets, { compact: false }), full);
  assert.equal(compact.compact, true);
  assert.deepEqual(compact.summary, full.summary);
  for (let index = 0; index < full.results.length; index += 1) {
    const { target, ...rest } = full.results[index];
    assert.deepEqual(compact.results[index], rest.ok ? rest : full.results[index]);
  }
  const bytes = (value) => Buffer.byteLength(JSON.stringify(value, null, 2)) + 1;
  assert.ok(bytes(compact) < bytes(full));
  t.diagnostic(`mixed batch wire bytes: ${bytes(full)} -> ${bytes(compact)} (saved ${bytes(full) - bytes(compact)})`);
  assert.deepEqual(await readBatch(root, [], { compact: true }), await readBatch(root, []));
});

test("compact batch preserves window hashes, truncation, UTF-8 and safety failures", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "source.txt"), "\u4e2d\n".repeat(100));
  const targets = ["source.txt:1:2", "../outside.txt@head=1"];
  const options = { maxWorkBytes: 24, maxTargetContentChars: 5 };
  const full = await readBatch(root, targets, options);
  const compact = await readBatch(root, targets, { ...options, compact: true });
  assert.equal(compact.results[0].hashScope, "window");
  assert.equal(compact.results[0].truncated.value, true);
  assert.deepEqual(compact.results[0].hashWindow, full.results[0].hashWindow);
  assert.equal(compact.results[0].content, full.results[0].content);
  assert.equal(compact.results[0].hash, full.results[0].hash);
  assert.deepEqual(compact.results[1], full.results[1]);
  assert.equal(compact.results[1].error.code, "FILE_OUTSIDE_WORKSPACE");
});

test("CLI compact batch preserves long bounded content, full/window hashes and errors", async (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "batch-cli-fixture" }));
  const source = Array.from({ length: 80 }, (_, index) => `row-${index}: ${"x".repeat(70)}`).join("\n") + "\n";
  fs.writeFileSync(path.join(root, "long.txt"), source);
  fs.writeFileSync(path.join(root, "window.txt"), source + "x".repeat(600000));
  const targets = ["long.txt:1:80", "window.txt:1:80", "missing.txt@head=1"];
  const expected = await readBatch(root, targets, { compact: true });
  assert.ok(expected.results[0].content.length > 2000);
  assert.ok(expected.results[1].content.length > 2000);
  assert.equal(expected.results[0].hashScope, "full");
  assert.equal(expected.results[1].hashScope, "window");
  const execution = spawnSync(process.execPath, [
    path.resolve("src/cli.js"), "read", "batch", "--compact",
    ...targets.flatMap((target) => ["--target", target])
  ], { cwd: root, encoding: "utf8", timeout: 30000 });
  assert.equal(execution.status, 0, execution.stderr);
  assert.equal(execution.error, undefined);
  const actual = JSON.parse(execution.stdout);
  assert.deepEqual(actual, expected);
  assert.equal(actual.results[0].hash, `sha256:${crypto.createHash("sha256").update(source).digest("hex")}`);
  assert.equal(actual.results[2].error.code, "FILE_NOT_FOUND");
  assert.equal(actual.summary.contentChars, expected.results[0].content.length + expected.results[1].content.length);
});
