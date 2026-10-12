import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  readFileAround,
  readFileHead,
  readFileRange,
  readFileTail
} from "../src/commands/read.js";

test("read preserves range and around behavior with safety metadata", async () => {
  const root = makeFixture("sample.txt", "alpha\nbeta\ngamma\ndelta\n");

  const range = await readFileRange(root, "sample.txt", "2:3");
  const around = await readFileAround(root, "sample.txt", "gamma");

  assert.equal(range.ok, true);
  assert.equal(range.mode, "lines");
  assert.equal(range.bounded, false);
  assert.deepEqual(range.range, { start: 2, end: 3 });
  assert.match(range.content, /2 \| beta/);
  assert.equal(around.ok, true);
  assert.equal(around.mode, "around");
  assert.equal(around.matchedLine, 3);
});

test("read head and tail return bounded numbered lines", async () => {
  const root = makeFixture("sample.txt", "one\ntwo\nthree\nfour");

  const head = await readFileHead(root, "sample.txt", 2);
  const tail = await readFileTail(root, "sample.txt", 2);

  assert.equal(head.ok, true);
  assert.equal(head.mode, "head");
  assert.equal(head.bounded, true);
  assert.deepEqual(head.range, { start: 1, end: 2 });
  assert.equal(head.content, "1 | one\n2 | two");
  assert.equal(tail.ok, true);
  assert.equal(tail.mode, "tail");
  assert.deepEqual(tail.range, { start: 3, end: 4 });
  assert.equal(tail.content, "3 | three\n4 | four");
});

test("read rejects invalid head and tail counts", async () => {
  const root = makeFixture("sample.txt", "one\ntwo\n");

  const zero = await readFileHead(root, "sample.txt", 0);
  const excessive = await readFileTail(root, "sample.txt", 201);

  assert.equal(zero.ok, false);
  assert.equal(zero.error.code, "INVALID_RANGE");
  assert.equal(excessive.ok, false);
  assert.equal(excessive.error.code, "INVALID_RANGE");
});

test("large files require bounded head or tail reads", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-read-"));
  const file = path.join(root, "large.log");
  const fd = fs.openSync(file, "w");
  try {
    const chunk = Buffer.from(`${"x".repeat(1023)}\n`);
    for (let index = 0; index < 9000; index += 1) fs.writeSync(fd, chunk);
  } finally {
    fs.closeSync(fd);
  }

  const range = await readFileRange(root, "large.log", "1:2");
  const head = await readFileHead(root, "large.log", 2);
  const tail = await readFileTail(root, "large.log", 2);

  assert.equal(range.ok, false);
  assert.equal(range.error.code, "FILE_TOO_LARGE");
  assert.equal(head.ok, true);
  assert.equal(head.truncated.value, true);
  assert.equal(head.totalLines, null);
  assert.equal(head.hashScope, "window");
  assert.equal(head.hashBytes, 512 * 1024);
  assert.deepEqual(head.hashWindow, { start: 0, end: 512 * 1024 });
  assert.equal(head.workBytes, 512 * 1024);
  assert.equal(head.lineNumbering.scope, "absolute");
  assert.equal(tail.ok, true);
  assert.equal(tail.truncated.value, true);
  assert.equal(tail.range, null);
  assert.equal(tail.lineNumbering.scope, "unknown");
  assert.match(tail.content, /^\? \|/);
  assert.equal(tail.hashScope, "window");
  assert.equal(tail.workBytes, 512 * 1024);
});

test("bounded reads hash only their explicit byte window", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-read-"));
  const original = `${"prefix\n".repeat(90000)}first tail\n`;
  const changed = `${"prefix\n".repeat(90000)}second tail\n`;
  fs.writeFileSync(path.join(root, "large-enough.log"), original);
  const first = await readFileHead(root, "large-enough.log", 2);
  fs.writeFileSync(path.join(root, "large-enough.log"), changed);
  const second = await readFileHead(root, "large-enough.log", 2);

  assert.equal(first.content, second.content);
  assert.equal(first.hash, second.hash);
  assert.equal(first.hashScope, "window");
  assert.equal(first.hashBytes, 512 * 1024);
  assert.deepEqual(first.hashWindow, { start: 0, end: 512 * 1024 });
  assert.equal(first.workBytes, 512 * 1024);
});

test("read fails closed when the opened path is swapped before validation", async () => {
  const root = makeFixture("sample.txt", "inside\n");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-read-outside-"));
  const external = path.join(outside, "secret.txt");
  fs.writeFileSync(external, "secret\n");

  const result = await readFileHead(root, "sample.txt", 1, {
    _afterOpen() {
      fs.renameSync(path.join(root, "sample.txt"), path.join(root, "original.txt"));
      fs.symlinkSync(external, path.join(root, "sample.txt"));
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "FILE_OUTSIDE_WORKSPACE");
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test("read fails closed when the opened file changes during reading", async () => {
  const root = makeFixture("sample.txt", "before\n");
  const result = await readFileHead(root, "sample.txt", 1, {
    _afterRead() {
      fs.appendFileSync(path.join(root, "sample.txt"), "after\n");
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "FILE_OUTSIDE_WORKSPACE");
});

test("read schema exposes bounded read metadata", () => {
  const schema = JSON.parse(fs.readFileSync("schemas/read.schema.json", "utf8"));
  const success = schema.oneOf[0];

  assert.equal(success.properties.protocolVersion.const, "agentshell.read.v1");
  assert.ok(success.required.includes("mode"));
  assert.ok(success.required.includes("truncated"));
  assert.ok(success.required.includes("hashScope"));
  assert.ok(success.required.includes("workBytes"));
  assert.deepEqual(success.properties.mode.enum, ["lines", "around", "head", "tail"]);
});

test("opt-in range windows retain identity and mutation checks", async (t) => {
  for (const phase of ["_afterOpen", "_afterRead"]) {
    const root = makeFixture("sample.txt", "one\ntwo\nthree\n");
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const result = await readFileRange(root, "sample.txt", "1:1", {
      maxWorkBytes: 5,
      allowRangeWindow: true,
      [phase]() {
        if (phase === "_afterOpen") {
          fs.renameSync(path.join(root, "sample.txt"), path.join(root, "original.txt"));
          fs.writeFileSync(path.join(root, "sample.txt"), "replacement\n");
        } else {
          fs.appendFileSync(path.join(root, "sample.txt"), "changed\n");
        }
      }
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "FILE_OUTSIDE_WORKSPACE");
  }
});

function makeFixture(name, content) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-read-"));
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return root;
}
