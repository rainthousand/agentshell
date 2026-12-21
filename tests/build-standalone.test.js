import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runtimeSourceHash } from "../src/core/build-provenance.js";

import {
  STANDALONE_BUILD_PROTOCOL_VERSION,
  RELEASE_TOOLCHAIN,
  assertReleaseToolchain,
  assertSeaBundleCompatibility,
  buildStandalone,
  evaluateReleaseToolchain,
  parseBuildStandaloneArgs,
  resolveSigningConfiguration
} from "../scripts/build-standalone.js";

function buildFixture(check) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-provenance-test-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "cli.js"), "module.exports = {};\n");
  const nodeExecutable = path.join(root, "node");
  fs.writeFileSync(nodeExecutable, "mock native binary");
  const calls = [];
  const dependencies = {
    root, nodeExecutable, platform: "darwin", arch: "arm64", nodeVersion: "20.20.2",
    run(command, args, options) {
      calls.push({ command, args, options });
      if (command === "git") {
        assert.equal(options.cwd, root);
        assert.deepEqual(args, ["rev-parse", "HEAD"]);
        return { status: 0, stdout: `${"a".repeat(40)}\n` };
      }
      if (command === "bun" && args[0] === "--version") return { status: 0, stdout: "1.2.20" };
      if (command === "bun") fs.writeFileSync(args.at(-1), "module.exports = {};\n");
      if (command === path.resolve(root, "bin/agentshell-darwin-arm64") || command === path.join(root, "custom")) {
        const protocolVersion = args[0] === "--version" ? "agentshell.version.v1"
          : args[0] === "schema" ? "agentshell.schema-list.v1" : "agentshell.plugin-status.v1";
        return { status: 0, stdout: JSON.stringify({ protocolVersion }) };
      }
      return { status: 0, stdout: "", stderr: "" };
    }
  };
  try { check({ root, dependencies, calls }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("default standalone build records source fingerprint, binary hash and actual HEAD", () => {
  buildFixture(({ root, dependencies, calls }) => {
    const result = buildStandalone({}, dependencies);
    const record = JSON.parse(fs.readFileSync(path.join(root, ".codex-plugin/build.json"), "utf8"));
    assert.equal(record.protocolVersion, "agentshell.build.v1");
    assert.equal(record.sourceHash, runtimeSourceHash(root));
    assert.equal(record.sourceCommit, "a".repeat(40));
    assert.equal(record.binaryHash, `sha256:${result.sha256}`);
    assert.ok(Number.isFinite(Date.parse(record.builtAt)));
    assert.equal(calls.filter(({ command }) => command === "git").length, 2);
  });
});

test("custom standalone output preserves the active build receipt", () => {
  buildFixture(({ root, dependencies, calls }) => {
    const receipt = path.join(root, ".codex-plugin/build.json");
    fs.mkdirSync(path.dirname(receipt));
    fs.writeFileSync(receipt, "existing receipt\n");
    buildStandalone({ out: "custom" }, dependencies);
    assert.equal(fs.readFileSync(receipt, "utf8"), "existing receipt\n");
    assert.equal(calls.some(({ command }) => command === "git"), false);
  });
});

test("source archive builds retain an unknown commit without inventing a revision", () => {
  buildFixture(({ root, dependencies }) => {
    const run = dependencies.run;
    dependencies.run = (command, args, options) => command === "git" ? { status: 128, stderr: "not a git repository" } : run(command, args, options);
    buildStandalone({}, dependencies);
    const record = JSON.parse(fs.readFileSync(path.join(root, ".codex-plugin/build.json"), "utf8"));
    assert.equal(record.sourceCommit, null);
    assert.equal(record.sourceHash, runtimeSourceHash(root));
  });
});

for (const failure of ["source", "head", "smoke", "bundle"]) {
  test(`standalone ${failure} failure does not publish build provenance`, () => {
    buildFixture(({ root, dependencies }) => {
      const run = dependencies.run;
      let revisions = 0;
      dependencies.run = (command, args, options) => {
        if (command === "git") {
          revisions += 1;
          if (failure === "git") return { status: 1, stderr: "missing HEAD" };
          if (failure === "head" && revisions === 2) return { status: 0, stdout: "b".repeat(40) };
        }
        if (command === "bun" && args[0] === "build") {
          if (failure === "source") fs.appendFileSync(path.join(root, "src/cli.js"), "// changed\n");
          if (failure === "bundle") return { status: 1, stderr: "bundle failed" };
        }
        if (command === path.join(root, "bin/agentshell-darwin-arm64") && failure === "smoke") {
          return { status: 1, stderr: "smoke failed" };
        }
        return run(command, args, options);
      };
      assert.throws(() => buildStandalone({}, dependencies), /changed during|failed|missing HEAD/);
      assert.equal(fs.existsSync(path.join(root, ".codex-plugin/build.json")), false);
    });
  });
}

test("standalone bundle compatibility rejects Node 20 CJS hazards", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-bundle-check-"));
  const bundle = path.join(root, "agentshell.cjs");
  try {
    fs.writeFileSync(bundle, "const here = import.meta.dirname;\n");
    assert.throws(() => assertSeaBundleCompatibility(bundle, { packageRoot: root }), /import\.meta syntax/);

    fs.writeFileSync(bundle, `const root = ${JSON.stringify(root)};\n`);
    assert.throws(() => assertSeaBundleCompatibility(bundle, { packageRoot: root }), /build machine package path/);

    fs.writeFileSync(bundle, "module.exports = { ok: true };\n");
    assert.doesNotThrow(() => assertSeaBundleCompatibility(bundle, { packageRoot: root }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("standalone dry run describes the macOS arm64 artifact and smoke checks", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-build-test-"));
  try {
    const result = buildStandalone({ dryRun: true }, { root, platform: "darwin", arch: "arm64" });
    assert.equal(result.ok, true);
    assert.equal(result.protocolVersion, STANDALONE_BUILD_PROTOCOL_VERSION);
    assert.equal(result.status, "dry-run");
    assert.equal(result.target, "darwin-arm64");
    assert.equal(result.output, path.join(root, "bin", "agentshell-darwin-arm64"));
    assert.equal(result.runtimeDependency, false);
    assert.equal(result.toolchain.enforcement, "informational");
    assert.equal(result.toolchain.actual.bunVersion, null);
    assert.deepEqual(result.signing, {
      identity: "ad-hoc",
      status: "planned",
      hardenedRuntime: false,
      timestamp: false
    });
    assert.equal(result.build.args.includes("--target=node"), true);
    assert.equal(result.build.args.includes("--format=cjs"), true);
    assert.deepEqual(result.build.args.slice(-2), ["--outfile", "<temporary>/agentshell.cjs"]);
    assert.deepEqual(result.smokeChecks.map((check) => check.name), ["version", "schema-list", "plugin-status"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("standalone injector uses explicit npx package resolution", () => {
  const source = fs.readFileSync(new URL("../scripts/build-standalone.js", import.meta.url), "utf8");
  assert.match(source, /"--package", "postject@1\.0\.0-alpha\.6", "postject"/);
});

test("standalone signing defaults to ad-hoc and opts into hardened Developer ID signing", () => {
  assert.deepEqual(resolveSigningConfiguration({}), {
    identity: "ad-hoc",
    codesignIdentity: "-",
    hardenedRuntime: false,
    timestamp: false
  });
  assert.deepEqual(resolveSigningConfiguration({
    AGENTSHELL_CODESIGN_IDENTITY: "Developer ID Application: AgentShell (TEAM123)"
  }), {
    identity: "Developer ID Application: AgentShell (TEAM123)",
    codesignIdentity: "Developer ID Application: AgentShell (TEAM123)",
    hardenedRuntime: true,
    timestamp: true
  });
});

test("standalone dry run reports planned Developer ID release signing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-signing-test-"));
  try {
    const identity = "Developer ID Application: AgentShell (TEAM123)";
    const result = buildStandalone({ dryRun: true }, {
      root,
      platform: "darwin",
      arch: "arm64",
      env: { AGENTSHELL_CODESIGN_IDENTITY: identity }
    });
    assert.deepEqual(result.signing, {
      identity,
      status: "planned",
      hardenedRuntime: true,
      timestamp: true
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("release toolchain accepts supported versions and reports the CI baseline", () => {
  const compliant = evaluateReleaseToolchain({ nodeVersion: "v20.20.2", bunVersion: "1.2.20\n" });
  assert.equal(compliant.ok, true);
  assert.equal(compliant.status, "compatible");
  assert.deepEqual(compliant.baseline, {
    nodeVersion: RELEASE_TOOLCHAIN.nodeVersion,
    bunVersion: RELEASE_TOOLCHAIN.bunVersion
  });
  assert.deepEqual(compliant.supported, RELEASE_TOOLCHAIN.supported);
  assert.doesNotThrow(() => assertReleaseToolchain(compliant));

  const current = evaluateReleaseToolchain({ nodeVersion: "22.16.0", bunVersion: "1.3.12" });
  assert.equal(current.ok, true);
  assert.equal(current.status, "compatible");

  const unsupported = evaluateReleaseToolchain({ nodeVersion: "23.0.0", bunVersion: "1.4.0" });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.status, "unsupported");
  assert.throws(() => assertReleaseToolchain(unsupported), /supported Node >=20\.0\.0 <23\.0\.0, Bun >=1\.2\.0 <1\.4\.0/);

  for (const actual of [
    { nodeVersion: "19.99.0", bunVersion: "1.2.20" },
    { nodeVersion: "20.20.2", bunVersion: "1.1.99" },
    { nodeVersion: "22.0.0-rc.1", bunVersion: "1.3.0" }
  ]) {
    assert.equal(evaluateReleaseToolchain(actual).ok, false);
  }
});

test("standalone build rejects unsupported toolchains before writing output", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-toolchain-test-"));
  try {
    assert.throws(() => buildStandalone({}, {
      root,
      platform: "darwin",
      arch: "arm64",
      nodeVersion: "23.0.0",
      run(command, args) {
        assert.deepEqual([command, ...args], ["bun", "--version"]);
        return { status: 0, stdout: "1.2.20\n", stderr: "" };
      }
    }), /Unsupported release toolchain/);
    assert.equal(fs.existsSync(path.join(root, "bin", "agentshell-darwin-arm64")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("standalone parser accepts an explicit output and rejects incomplete options", () => {
  assert.deepEqual(parseBuildStandaloneArgs(["--dry-run", "--out", "dist/agentshell"]), {
    dryRun: true,
    out: "dist/agentshell"
  });
  assert.throws(() => parseBuildStandaloneArgs(["--out"]), /requires a file path/);
  assert.throws(() => parseBuildStandaloneArgs(["--unknown"]), /Unknown option/);
});

test("standalone build rejects unsupported targets before invoking Bun", () => {
  let invoked = false;
  assert.throws(() => buildStandalone({}, {
    platform: "linux",
    arch: "x64",
    run() {
      invoked = true;
    }
  }), /macOS arm64 only/);
  assert.equal(invoked, false);
});

test("standalone CLI emits a versioned dry-run report", () => {
  if (process.platform !== "darwin" || process.arch !== "arm64") return;
  const result = spawnSync("node", ["scripts/build-standalone.js", "--dry-run"], {
    cwd: process.cwd(),
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.protocolVersion, STANDALONE_BUILD_PROTOCOL_VERSION);
  assert.equal(payload.runtimeDependency, false);
});

test("real standalone build is opt-in", { skip: process.env.AGENTSHELL_TEST_STANDALONE !== "1" }, () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentshell-real-build-"));
  try {
    const result = spawnSync("node", ["scripts/build-standalone.js", "--out", path.join(outputRoot, "agentshell")], {
      cwd: process.cwd(),
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "built");
    assert.equal(payload.runtimeDependency, false);
    assert.equal(payload.smokeChecks.every((check) => check.ok), true);
    assert.match(payload.sha256, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});
