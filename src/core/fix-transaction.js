import fs from "node:fs";
import path from "node:path";
import { sha256 } from "./hash.js";
import { resolveInsideWorkspace } from "./workspace.js";
import { appendOperation, appendRunNode, newId, readOperations, snapshotFilePath } from "./store.js";

// Fix uses the existing change snapshots/history, but cannot use unconditional undo.
// Only the captured diagnosis target is materialized, never the active template's edits.
export function createFixTransaction(root, diagnosis, suggestion) {
  const target = diagnosis.fixPlan?.target;
  const preview = suggestion.preview;
  if (!target || suggestion.runId !== diagnosis.runId
      || suggestion.template !== diagnosis.changeTemplate?.path
      || preview?.file !== target.file
      || preview?.range?.start !== target.range?.start
      || preview?.range?.end !== target.range?.end
      || typeof suggestion.replacement !== "string") {
    throw transactionError("FIX_SCOPE_MISMATCH", "Suggestion does not match this diagnosis target");
  }

  const resolved = resolveInsideWorkspace(root, target.file);
  if (!resolved.ok) throw transactionError(resolved.reason, `Cannot repair ${target.file}`);
  const file = resolved.relative;
  const source = resolved.absTarget;
  const before = inspectSource(root, source);
  const original = fs.readFileSync(source);
  const text = original.toString("utf8");
  if (!Buffer.from(text).equals(original)) {
    throw transactionError("FIX_UNSUPPORTED_FILE", "Automatic repair requires a UTF-8 text file");
  }
  if (sha256(original) !== target.expectedHash) {
    throw transactionError("HASH_MISMATCH", "File changed since diagnosis");
  }
  const lines = text.split(/\r?\n/);
  const { start, end } = target.range || {};
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines.length) {
    throw transactionError("INVALID_RANGE", "Diagnosis has an invalid repair range");
  }
  const endings = [...text.matchAll(/\r?\n/g)];
  const startOffset = start === 1 ? 0 : endings[start - 2].index + endings[start - 2][0].length;
  const endOffset = endings[end - 1]?.index ?? text.length;
  const newline = endings[start - 1]?.[0] || endings[0]?.[0] || "\n";
  const updated = Buffer.from(text.slice(0, startOffset)
    + suggestion.replacement.split(/\r?\n/).join(newline)
    + text.slice(endOffset));
  const operationId = newId("op");
  const snapshotId = newId("snap");
  const delta = updated.toString("utf8").split(/\r?\n/).length - lines.length;
  const applied = {
    ok: true, operationId, changedFiles: [file],
    diffSummary: { insertions: Math.max(0, delta), deletions: Math.max(0, -delta) }
  };
  let installed = false;
  let postApply = null;
  let previousOperations = new Set();
  let rollbackResult = null;
  let changeRecorded = false;

  function recordChange(ok) {
    appendOperation(root, {
      id: operationId, type: "change", ok, reason: target.intent || null,
      snapshotId, changedFiles: applied.changedFiles, diffSummary: applied.diffSummary,
      beforeHash: sha256(original), afterHash: sha256(updated)
    });
    changeRecorded = true;
  }

  return {
    operationId,
    get applied() { return installed ? applied : null; },
    apply() {
      if (installed) throw transactionError("FIX_ALREADY_APPLIED", "Repair was already applied");
      previousOperations = new Set(readOperations(root).map((operation) => operation.id));
      const snapshot = snapshotFilePath(root, snapshotId, file);
      fs.mkdirSync(path.dirname(snapshot), { recursive: true });
      fs.writeFileSync(snapshot, original, { flag: "wx" });
      replaceChecked(root, source, updated, before.mode, () => {
        assertNoLaterOperation(root, previousOperations, operationId, file);
        assertUnchanged(root, source, before, original);
      });
      installed = true;
      postApply = inspectSource(root, source);
      recordChange(true);
      appendRunNode(root, diagnosis.runId, {
        type: "change", ok: true, operationId, template: suggestion.template,
        changedFiles: applied.changedFiles, diffSummary: applied.diffSummary
      });
      return applied;
    },
    rollback() {
      if (rollbackResult) return rollbackResult;
      if (!installed) return { ok: true, status: "not-needed", revertedOperation: null, restoredFiles: [], conflicts: [] };
      const restoredFiles = [];
      const conflicts = [];
      let journalError;
      if (!changeRecorded) {
        try { recordChange(false); } catch (error) { journalError = error.message; }
      }
      try {
        const snapshot = fs.readFileSync(snapshotFilePath(root, snapshotId, file));
        if (!snapshot.equals(original)) throw transactionError("SNAPSHOT_CHANGED", "Repair snapshot changed");
        replaceChecked(root, source, snapshot, before.mode, () => {
          if (!postApply) throw transactionError("FIX_IDENTITY_UNAVAILABLE", "Post-apply file identity is unavailable");
          assertNoLaterOperation(root, previousOperations, operationId, file);
          assertUnchanged(root, source, postApply, updated);
        });
        restoredFiles.push(file);
      } catch (error) {
        conflicts.push({ file, code: error.code || "ROLLBACK_FAILED", message: error.message });
      }
      const undoOperationId = newId("op");
      rollbackResult = {
        ok: conflicts.length === 0 && !journalError,
        status: conflicts.length ? "conflict" : "restored",
        operationId: undoOperationId, revertedOperation: operationId, restoredFiles, conflicts,
        ...(journalError ? { journalError } : {})
      };
      try {
        appendOperation(root, {
          id: undoOperationId, type: "undo", ...rollbackResult,
          // History's ok describes restoration, even if recording the change failed.
          ok: conflicts.length === 0, automatic: true
        });
      } catch (error) {
        rollbackResult.ok = false;
        rollbackResult.journalError = error.message;
      }
      try {
        appendRunNode(root, diagnosis.runId, {
          type: "undo", ok: conflicts.length === 0, automatic: true,
          operationId: undoOperationId, revertedOperation: operationId, restoredFiles
        });
      } catch (error) {
        rollbackResult.ok = false;
        rollbackResult.journalError ||= `Could not record rollback on its run: ${error.message}`;
      }
      return rollbackResult;
    }
  };
}

function inspectSource(root, source) {
  // Reject aliases: replacing a symlink or one hard link is not the diagnosed edit.
  const relative = path.relative(path.resolve(root), source);
  let current = path.resolve(root);
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) {
      throw transactionError("FIX_UNSUPPORTED_FILE", "Repair target contains a symbolic link");
    }
  }
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.nlink !== 1) {
    throw transactionError("FIX_UNSUPPORTED_FILE", "Repair requires a regular file with one hard link");
  }
  return stat;
}

function assertUnchanged(root, source, expectedStat, content) {
  const stat = inspectSource(root, source);
  if (["dev", "ino", "size", "mtimeMs", "ctimeMs", "mode"].some((key) => stat[key] !== expectedStat[key])
      || !fs.readFileSync(source).equals(content)) {
    throw transactionError("FIX_CONTENT_CONFLICT", "File changed after the repair's last read; left untouched");
  }
}

function assertNoLaterOperation(root, previousOperations, operationId, file) {
  const other = readOperations(root).find((operation) => !previousOperations.has(operation.id)
    && operation.id !== operationId
    && [...(operation.changedFiles || []), ...(operation.restoredFiles || [])]
      .some((changed) => path.normalize(changed) === file));
  if (other) throw transactionError("FIX_OPERATION_CONFLICT", `File belongs to a later operation: ${other.id}`);
}

function replaceChecked(root, source, content, mode, check) {
  inspectSource(root, source);
  const temporary = path.join(path.dirname(source), `.agentshell-fix-${newId("tmp")}`);
  let created = false;
  let renamed = false;
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: mode & 0o777 });
    created = true;
    fs.chmodSync(temporary, mode & 0o777);
    check();
    fs.renameSync(temporary, source);
    renamed = true;
  } finally {
    if (created && !renamed) fs.rmSync(temporary, { force: true });
  }
}

function transactionError(code, message) {
  return Object.assign(new Error(message), { code });
}
