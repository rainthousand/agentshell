import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const cli = path.resolve("src/cli.js");

test("exec does not consume AgentShell-named flags inside child argv", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-argv-boundary-"));
  try {
    fs.writeFileSync(path.join(fixture, "child.js"), "setTimeout(() => console.log(JSON.stringify(process.argv.slice(2))), 30);\n");
    const result = spawnSync(process.execPath, [cli, "exec", "--compact", "--", process.execPath,
      "child.js", "--timeout-ms", "1", "--max-output-bytes", "1", "--full"], {
      cwd: fixture, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, AGENTSHELL_DASHBOARD_GLOBAL_SERVICE: "1" }
    });
    assert.equal(result.status, 0, result.stdout);
    const output = JSON.parse(result.stdout);
    assert.equal(output.exitCode, 0);
    assert.equal(output.truncated, false);
    const stdout = output.summary.stdout ?? output.summary.preview;
    assert.deepEqual(JSON.parse(stdout), ["--timeout-ms", "1", "--max-output-bytes", "1", "--full"]);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
