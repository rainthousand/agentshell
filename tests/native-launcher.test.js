import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const launcher = path.join(process.cwd(), "bin", "agentshell");
const packageVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

for (const mode of ["absolute", "relative", "bare"]) {
  test(`relocated native launcher supports ${mode} paths without dirname`, (t) => {
    const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentshell launcher ")));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const root = path.join(temp, "relocated package");
    const bin = path.join(root, "bin");
    const emptyPath = path.join(temp, "empty path");
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(emptyPath);
    fs.copyFileSync(launcher, path.join(bin, "agentshell"));
    fs.chmodSync(path.join(bin, "agentshell"), 0o755);
    fs.writeFileSync(path.join(bin, "agentshell-darwin-arm64"),
      '#!/bin/sh\nprintf "%s\\n" "$AGENTSHELL_PACKAGE_ROOT" "$#" "$@"\nexit 23\n',
      { mode: 0o755 });
    const cwd = mode === "bare" ? bin : temp;
    const invocation = mode === "absolute" ? path.join(bin, "agentshell")
      : mode === "relative" ? "./relocated package/bin/agentshell" : "agentshell";
    const args = ["argument with spaces", "", "*", "--flag"];
    const env = { ...process.env, PATH: emptyPath, HOME: temp, CDPATH: temp };
    delete env.AGENTSHELL_PACKAGE_ROOT;
    const result = spawnSync("/bin/sh", mode === "bare"
      ? [invocation, ...args]
      : ["-c", 'exec "$@"', "sh", invocation, ...args],
    { cwd, env, encoding: "utf8" });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 23, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${fs.realpathSync(root)}\n${args.length}\n${args.join("\n")}\n`);
  });
}

test("plugin launcher runs the source CLI during development", () => {
  const result = spawnSync(launcher, ["--version"], {
    cwd: process.cwd(),
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).version, packageVersion);
});

test("plugin launcher verifies a native release before first execution", () => {
  const source = fs.readFileSync(launcher, "utf8");
  assert.match(source, /^#!\/bin\/sh/u);
  assert.match(source, /agentshell-darwin-arm64\.sha256/u);
  assert.match(source, /shasum -a 256/u);
  assert.match(source, /EXPECTED.*ACTUAL/su);
  assert.match(source, /releases\/latest\/download/u);
  assert.ok(source.indexOf('chmod 0755 "$TMP_DIR/agentshell"') > source.indexOf('"$EXPECTED" != "$ACTUAL"'));
  assert.ok(source.indexOf('exec "$TARGET"') > source.indexOf('mv "$TMP_DIR/agentshell" "$TARGET"'));
});
