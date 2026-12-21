import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pluginContentHash, PLUGIN_CONTENT_EXCLUDED_NAMES } from "./plugin-content-hash.js";

export function runtimeSourceHash(root) {
  return pluginContentHash(root, {
    includePaths: ["src", "schemas", "skills", "package.json", "bin/agentshell"],
    excludedNames: [...PLUGIN_CONTENT_EXCLUDED_NAMES, "mcp"]
  }).hash;
}

export function inspectBuildProvenance(root) {
  const file = path.join(root, ".codex-plugin", "build.json");
  if (!fs.existsSync(file)) return { status: "unavailable", matches: null };
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    const currentSourceHash = runtimeSourceHash(root);
    const binary = path.join(root, "bin", "agentshell-darwin-arm64");
    const binaryHash = `sha256:${crypto.createHash("sha256").update(fs.readFileSync(binary)).digest("hex")}`;
    const matches = record.sourceHash === currentSourceHash && record.binaryHash === binaryHash;
    return { ...record, status: matches ? "current" : "stale", matches, currentSourceHash };
  } catch (error) {
    return { status: "invalid", matches: false, error: error.message };
  }
}
