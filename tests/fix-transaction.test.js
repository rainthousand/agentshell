import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFixTransaction } from "../src/core/fix-transaction.js";
import { change } from "../src/commands/change.js";
import { undo } from "../src/commands/undo.js";
import { appendOperation, createRun, readActiveRun, readOperations, snapshotFilePath } from "../src/core/store.js";
import { runStatus, summarizeRun } from "../src/commands/run-status.js";
import { sha256 } from "../src/core/hash.js";

const original = "export const value = false;\n// existing uncommitted work\n";
const replacement = "export const value = true;";
const updated = `${replacement}\n// existing uncommitted work\n`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-fix-transaction-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src"));
  const source = path.join(root, "src/value.js");
  fs.writeFileSync(source, original);
  const diagnosis = {
    runId: "run_own", changeTemplate: { path: ".agentshell/change-templates/own.json" },
    fixPlan: { confidence: "low", target: {
      file: "src/value.js", range: { start: 1, end: 1 }, expectedHash: sha256(original)
    } }
  };
  const suggestion = {
    runId: diagnosis.runId, template: diagnosis.changeTemplate.path,
    preview: { file: "src/value.js", range: { start: 1, end: 1 } }, replacement
  };
  return { root, source, diagnosis, suggestion, transaction: () => createFixTransaction(root, diagnosis, suggestion) };
}

test("transaction reuses change snapshots/history and supports existing explicit undo", async (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  const applied = transaction.apply();
  assert.deepEqual(applied.changedFiles, ["src/value.js"]);
  const operation = readOperations(f.root).find((item) => item.id === applied.operationId);
  assert.equal(operation.type, "change");
  assert.equal(fs.readFileSync(snapshotFilePath(f.root, operation.snapshotId, "src/value.js"), "utf8"), original);
  assert.equal(operation.afterHash, sha256(updated));
  assert.equal((await undo(f.root, applied.operationId)).ok, true);
  assert.equal(fs.readFileSync(f.source, "utf8"), original);
});

test("rollback restores only its own operation and keeps unrelated later changes", async (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  const other = path.join(f.root, "src/other.js");
  fs.writeFileSync(other, "before\n");
  fs.writeFileSync(path.join(f.root, "other-change.json"), JSON.stringify({ edits: [{
    file: "src/other.js", expectedHash: sha256("before\n"), range: { start: 1, end: 1 }, replacement: "after"
  }] }));
  const otherOperation = await change(f.root, "other-change.json");
  assert.equal(otherOperation.ok, true);
  const rollback = transaction.rollback();
  assert.equal(rollback.status, "restored");
  assert.equal(rollback.revertedOperation, transaction.operationId);
  assert.notEqual(rollback.revertedOperation, otherOperation.operationId);
  assert.equal(fs.readFileSync(f.source, "utf8"), original);
  assert.equal(fs.readFileSync(other, "utf8"), "after\n");
  assert.deepEqual(transaction.rollback(), rollback, "rollback is idempotent");
  assert.equal(readOperations(f.root).filter((item) => item.type === "undo").length, 1);
});

test("rollback never overwrites a concurrent edit on the repaired file", (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  const concurrent = `${updated}// concurrent user edit\n`;
  fs.writeFileSync(f.source, concurrent);
  const rollback = transaction.rollback();
  assert.equal(rollback.status, "conflict");
  assert.equal(rollback.ok, false);
  assert.deepEqual(rollback.restoredFiles, []);
  assert.equal(rollback.conflicts[0].code, "FIX_CONTENT_CONFLICT");
  assert.equal(fs.readFileSync(f.source, "utf8"), concurrent);
  const undoOperation = readOperations(f.root).at(-1);
  assert.equal(undoOperation.revertedOperation, transaction.operationId);
  assert.equal(undoOperation.ok, false);
});

test("same-content later journal operation is not undone", (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  appendOperation(f.root, { id: "op_other", type: "change", ok: true, changedFiles: ["src/value.js"] });
  const rollback = transaction.rollback();
  assert.equal(rollback.status, "conflict");
  assert.equal(rollback.conflicts[0].code, "FIX_OPERATION_CONFLICT");
  assert.equal(fs.readFileSync(f.source, "utf8"), updated);
  assert.equal(readOperations(f.root).some((item) => item.revertedOperation === "op_other"), false);
});

test("an atomic user save with identical bytes is preserved", (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  const save = path.join(f.root, "user-save");
  fs.writeFileSync(save, updated);
  fs.renameSync(save, f.source);
  assert.equal(transaction.rollback().status, "conflict");
  assert.equal(fs.readFileSync(f.source, "utf8"), updated);
});

test("deleted files and symlink replacements are left untouched", (t) => {
  for (const kind of ["delete", "symlink"]) {
    const f = fixture(t);
    const transaction = f.transaction();
    transaction.apply();
    fs.unlinkSync(f.source);
    const other = path.join(f.root, "other.js");
    fs.writeFileSync(other, "user data");
    if (kind === "symlink") fs.symlinkSync(other, f.source);
    assert.equal(transaction.rollback().status, "conflict");
    if (kind === "delete") assert.equal(fs.existsSync(f.source), false);
    else assert.equal(fs.lstatSync(f.source).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(other, "utf8"), "user data");
  }
});

test("scope is bound to the diagnosis, not another run, file, range or template", (t) => {
  for (const mutate of [
    (s) => { s.runId = "run_other"; },
    (s) => { s.preview.file = "src/other.js"; },
    (s) => { s.preview.range.end = 2; },
    (s) => { s.template = ".agentshell/change-templates/other.json"; }
  ]) {
    const f = fixture(t);
    mutate(f.suggestion);
    assert.throws(f.transaction, { code: "FIX_SCOPE_MISMATCH" });
    assert.equal(fs.readFileSync(f.source, "utf8"), original);
    assert.deepEqual(readOperations(f.root), []);
  }
});

test("only the intended target is applied even when a template contains unrelated edits", (t) => {
  const f = fixture(t);
  const template = path.join(f.root, f.diagnosis.changeTemplate.path);
  fs.mkdirSync(path.dirname(template), { recursive: true });
  const other = path.join(f.root, "src/other.js");
  fs.writeFileSync(other, "keep me\n");
  fs.writeFileSync(template, JSON.stringify({ edits: [{ file: "src/other.js", replacement: "erase" }] }));
  const applied = f.transaction().apply();
  assert.deepEqual(applied.changedFiles, ["src/value.js"]);
  assert.equal(fs.readFileSync(other, "utf8"), "keep me\n");
});

test("stale diagnosis and edits made between prepare and apply are rejected", (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  fs.writeFileSync(f.source, "user work\n");
  assert.throws(f.transaction, { code: "HASH_MISMATCH" });
  assert.throws(() => transaction.apply(), { code: "FIX_CONTENT_CONFLICT" });
  assert.equal(transaction.rollback().status, "not-needed");
  assert.equal(fs.readFileSync(f.source, "utf8"), "user work\n");
  assert.deepEqual(readOperations(f.root), []);
});

test("journal exceptions after apply still allow guarded rollback of this operation", (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  const append = fs.appendFileSync;
  let failed = false;
  const mock = t.mock.method(fs, "appendFileSync", (...args) => {
    if (!failed && String(args[0]).endsWith("history.jsonl")) {
      failed = true;
      throw new Error("injected journal error");
    }
    return append(...args);
  });
  assert.throws(() => transaction.apply(), /injected journal error/);
  mock.mock.restore();
  assert.equal(fs.readFileSync(f.source, "utf8"), updated);
  const rollback = transaction.rollback();
  assert.equal(rollback.status, "restored");
  assert.equal(fs.readFileSync(f.source, "utf8"), original);
  assert.deepEqual(readOperations(f.root).map((item) => item.type), ["change", "undo"]);
  assert.equal(rollback.revertedOperation, transaction.operationId);
});

test("changed snapshots cause a conflict instead of restoring untrusted content", (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  const operation = readOperations(f.root).find((item) => item.id === transaction.operationId);
  fs.writeFileSync(snapshotFilePath(f.root, operation.snapshotId, "src/value.js"), "tampered");
  assert.equal(transaction.rollback().conflicts[0].code, "SNAPSHOT_CHANGED");
  assert.equal(fs.readFileSync(f.source, "utf8"), updated);
});

test("repair preserves CRLF, mixed endings and all bytes outside the diagnosed range", (t) => {
  for (const suffix of ["// trailing\r\n", "// mixed\n// no final newline"]) {
    const f = fixture(t);
    const prefix = "// \u00e9 existing work\r\n";
    const before = `${prefix}export const value = false;\r\n${suffix}`;
    fs.writeFileSync(f.source, before);
    f.diagnosis.fixPlan.target.expectedHash = sha256(before);
    f.diagnosis.fixPlan.target.range = { start: 2, end: 2 };
    f.suggestion.preview.range = { start: 2, end: 2 };
    f.suggestion.replacement = `${replacement}\n// new line`;
    const transaction = f.transaction();
    transaction.apply();
    assert.deepEqual(fs.readFileSync(f.source), Buffer.from(`${prefix}${replacement}\r\n// new line\r\n${suffix}`));
    assert.equal(transaction.rollback().status, "restored");
    assert.deepEqual(fs.readFileSync(f.source), Buffer.from(before));
  }
});

test("failed apply before rename records no changed files or undo of unrelated operations", (t) => {
  const f = fixture(t);
  appendOperation(f.root, { id: "op_other", type: "change", ok: true, changedFiles: ["src/other.js"] });
  const transaction = f.transaction();
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (...args) => {
    if (args[1] === f.source) throw new Error("injected rename failure");
    return rename(...args);
  });
  assert.throws(() => transaction.apply(), /injected rename failure/);
  mock.mock.restore();
  assert.equal(transaction.applied, null);
  assert.equal(transaction.rollback().status, "not-needed");
  assert.equal(fs.readFileSync(f.source, "utf8"), original);
  assert.deepEqual(readOperations(f.root).map((operation) => operation.id), ["op_other"]);
  assert.deepEqual(fs.readdirSync(path.dirname(f.source)), ["value.js"]);
});

test("successful automatic rollback is idempotent through explicit and default undo", async (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  const rollback = transaction.rollback();
  fs.writeFileSync(f.source, "later user work\n");
  const count = readOperations(f.root).length;
  const repeated = await undo(f.root, transaction.operationId);
  assert.equal(repeated.ok, true);
  assert.equal(repeated.alreadyUndone, true);
  assert.equal(repeated.operationId, rollback.operationId);
  assert.deepEqual(repeated.restoredFiles, []);
  assert.equal((await undo(f.root)).error.code, "OPERATION_NOT_FOUND");
  assert.equal(readOperations(f.root).length, count);
  assert.equal(fs.readFileSync(f.source, "utf8"), "later user work\n");
});

test("undo refuses a conflicted automatic rollback instead of overwriting user edits", async (t) => {
  const f = fixture(t);
  const transaction = f.transaction();
  transaction.apply();
  fs.writeFileSync(f.source, "later user work\n");
  assert.equal(transaction.rollback().status, "conflict");
  assert.equal((await undo(f.root, transaction.operationId)).error.code, "ROLLBACK_CONFLICT");
  assert.equal((await undo(f.root)).error.code, "ROLLBACK_CONFLICT");
  assert.equal(fs.readFileSync(f.source, "utf8"), "later user work\n");
});

test("summary-only callers see own automatic rollback and its operation attribution", async (t) => {
  for (const conflict of [false, true]) {
    const f = fixture(t);
    const run = createRun(f.root, { type: "diagnose", ok: true, verificationOk: false });
    f.diagnosis.runId = run.id;
    f.suggestion.runId = run.id;
    const transaction = f.transaction();
    transaction.apply();
    if (conflict) fs.writeFileSync(f.source, "concurrent work\n");
    const rollback = transaction.rollback();
    const active = readActiveRun(f.root);
    const node = active.nodes.at(-1);
    assert.equal(node.type, "undo");
    assert.equal(node.automatic, true);
    assert.equal(node.ok, !conflict);
    assert.equal(node.operationId, rollback.operationId);
    assert.equal(node.revertedOperation, transaction.operationId);
    assert.deepEqual(node.restoredFiles, rollback.restoredFiles);
    const summary = summarizeRun(readActiveRun(f.root));
    assert.equal(summary.rollbackCommand, null);
    assert.equal(summary.nextBestAction, "agentshell diagnose test --compact");
    assert.equal(summary.operationIds.includes(rollback.operationId), true);
    assert.equal(summary.verificationOperationIds.includes(rollback.operationId), false);
    const read = fs.readFileSync;
    const mock = t.mock.method(fs, "readFileSync", (...args) => {
      if (String(args[0]).endsWith("history.jsonl")) throw new Error("status must not read full history");
      return read(...args);
    });
    assert.equal((await runStatus(f.root, "status", { compact: true })).summary.rollbackCommand, null);
    mock.mock.restore();
  }
});

test("automatic rollback never appends its undo to a different active run", (t) => {
  const f = fixture(t);
  const own = createRun(f.root, { type: "diagnose", ok: true, verificationOk: false });
  f.diagnosis.runId = own.id;
  f.suggestion.runId = own.id;
  const transaction = f.transaction();
  transaction.apply();
  const other = createRun(f.root, { type: "diagnose", ok: true, verificationOk: true });
  const before = readActiveRun(f.root);
  assert.equal(transaction.rollback().status, "restored");
  assert.equal(readActiveRun(f.root).id, other.id);
  assert.deepEqual(readActiveRun(f.root), before);
  assert.equal(fs.readFileSync(f.source, "utf8"), original);
});
