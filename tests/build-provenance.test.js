import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { inspectBuildProvenance, runtimeSourceHash } from "../src/core/build-provenance.js";

test("build provenance distinguishes missing, current, changed source and changed binary", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "as-provenance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".codex-plugin"));
  fs.mkdirSync(path.join(root, "bin"));
  fs.mkdirSync(path.join(root, "src"));
  assert.equal(inspectBuildProvenance(root).status, "unavailable");
  const binary = path.join(root, "bin", "agentshell-darwin-arm64");
  fs.writeFileSync(binary, "fixture");
  fs.writeFileSync(path.join(root, ".codex-plugin", "build.json"), JSON.stringify({
    sourceHash: runtimeSourceHash(root),
    binaryHash: `sha256:${crypto.createHash("sha256").update("fixture").digest("hex")}`
  }));
  assert.equal(inspectBuildProvenance(root).status, "current");
  fs.mkdirSync(path.join(root, "src", "mcp"));
  fs.writeFileSync(path.join(root, "src", "mcp", "deferred.js"), "not shipped");
  assert.equal(inspectBuildProvenance(root).status, "current");
  fs.writeFileSync(path.join(root, "src", "change.js"), "changed");
  assert.equal(inspectBuildProvenance(root).status, "stale");
  fs.unlinkSync(path.join(root, "src", "change.js"));
  fs.writeFileSync(binary, "changed");
  assert.equal(inspectBuildProvenance(root).status, "stale");
});
