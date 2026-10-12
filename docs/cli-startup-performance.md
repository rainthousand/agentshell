# CLI startup performance

## Loading review completed on 2026-09-07

Selected subcommands now load only their implementation modules. The measured
module graph shrank; wall-clock speedup is inconclusive on this heavily loaded
shared host. These measurements use JavaScript source; the coordinating review
also built and smoke-tested the native binary separately.

### Final integrated module-count check

After everyday profile integration, fresh ESM probes confirmed read loads 17 modules
instead of 19, verify-cache-explain 25 instead of 31, and plugin-status 17 instead of
20. This is a 10.5%, 19.4%, and 15% reduction respectively. The final probes were
for module counts only; their single timing samples are not speed evidence.

### Review scope and changes

- Reviewed `src/cli.js`: version/help/manual already bypass the runtime; unchanged.
- Reviewed `src/cli-runtime.js`: passes remaining argv to the loader and imports
  support-bundle only after support-export argument validation. Existing emit,
  telemetry, profiling, dashboard-finalization, and error/exit handling remain intact.
- Reviewed `src/core/command-registry.js`: selects plugin/package/test/errors/git/
  workspace/log actions, find/read modes, and verify variants. The old one-argument
  family API and explicit bundler-discoverable import expressions remain supported.
- Own-property checks prevent `constructor`, `__proto__`, and `toString` from
  resolving as command families; the CLI now returns UNKNOWN_COMMAND with exit 2.
- Reviewed the shell launcher and transitive loading paths, including plugin-validate's
  script dependency. Command implementation internals, cache policy, high-noise
  profiles, and coverage behavior are outside this change.

### Latest integrated-source measurement

The primary results below use an integrated source snapshot that includes the
runtime review's `context.initialInput` fingerprint and pre-write digest comparison.
The snapshot's `src/core/cache.js` SHA-256 is
`1d6ddb57323f34481745b1cfe29f20f22d8e3eaf54bec93be89f26706d15bd47`.
It was measured against the same original baseline, not against a version lacking
the new cache protection. Integrated results include other agents' changes and
must not be attributed solely to this loading review.

| Command | Modules before/after | Median ms before/after | p95 ms before/after |
| --- | ---: | ---: | ---: |
| --version | 1 / 1 | 166.15 / 146.62 | 385.19 / 271.04 |
| manual | 2 / 2 | 225.89 / 217.01 | 383.61 / 386.70 |
| pwd --compact | 16 / 15 | 233.78 / 230.41 | 558.19 / 537.19 |
| start --compact --profile | 25 / 24 | 290.09 / 280.08 | 493.74 / 690.80 |
| read package.json --head 2 | 19 / 16 | 282.28 / 278.77 | 1216.14 / 971.27 |
| test command --compact | 19 / 18 | 159.49 / 186.33 | 361.24 / 351.84 |
| verify cache explain --compact | 31 / 24 | 181.69 / 153.61 | 495.57 / 468.41 |
| plugin status --compact | 20 / 16 | 732.60 / 854.96 | 2482.04 / 5456.67 |

The new fingerprint adds file-reading work, including on cache-explain paths.
The fixture contains one package.json, so this does not characterize large-repository
scan cost, cache correctness, or verification execution throughput. No tests or
repairs are executed by the benchmark. Timing regressions in some rows and unchanged
control variation preclude a general wall-clock improvement claim.

After this snapshot was frozen, the shared checkout changed `src/commands/exec.js`,
`src/core/command-coverage.js`, `src/core/everyday-command-profiles.js`, and
`src/core/high-noise-profiles.js` again. Those later edits are not represented by
these timings. The cache protection requested for the final measurement is included.
Reproduce against a frozen integrated tree before making release performance claims.

### Method and loading-only isolation

Node v22.16.0, darwin/arm64. Each command used 5 warm-ups and 30 measured fresh
processes per variant, alternating before/after order. Median and nearest-rank p95
include process startup through exit. These are warm-filesystem measurements, not
OS page-cache cold starts. Module counts use separate NODE_DEBUG=esm probes, so
debug logging is excluded from timing samples.

All source snapshots were under /tmp. In the loading-only comparison below, only
runtime and registry differed; the integrated comparison above copied all of src.
The command cwd was a separate temporary Node project; telemetry was disabled with
AGENTSHELL_DASHBOARD_GLOBAL_SERVICE=1. No benchmark ran tests or repairs in the
shared checkout. Other agents' tests were concurrent; this review's fast verification
also overlapped early samples. Observed host load averages were approximately 39-44.

| Command | Modules before/after | Median ms before/after | p95 ms before/after |
| --- | ---: | ---: | ---: |
| --version | 1 / 1 | 153.12 / 202.88 | 306.76 / 338.58 |
| manual | 2 / 2 | 481.75 / 456.38 | 1293.96 / 1366.79 |
| pwd --compact | 16 / 15 | 499.64 / 501.18 | 1015.11 / 1003.40 |
| start --compact --profile | 25 / 24 | 1012.43 / 924.08 | 1702.58 / 2045.27 |
| read package.json --head 2 | 19 / 16 | 302.38 / 316.58 | 1162.44 / 992.02 |
| test command --compact | 19 / 18 | 421.42 / 284.57 | 952.56 / 800.68 |
| verify cache explain --compact | 31 / 24 | 142.78 / 141.72 | 388.99 / 209.60 |
| plugin status --compact | 20 / 16 | 914.85 / 831.67 | 6046.92 / 1639.58 |

Plugin status was remeasured after adding the package manifest and script dependencies
to both snapshots. Earlier missing-package/missing-module error samples were discarded.
Its temporary installation is intentionally absent: both variants return the same
plugin-status protocol, ok=false, exit 1. All other samples return their expected
protocol, ok=true, exit 0. The harness rejects missing protocols and contract drift.
The unchanged version control's 32.5% median variation demonstrates why timings
here cannot establish a reliable speedup or rule out timing regressions. Deterministic
loading reductions are the primary evidence: read 15.8%, verify 22.6%, plugin 20%.

### Reproduce from the repository root

```bash
BASE=$(mktemp -d /tmp/agentshell-before.XXXXXX)
AFTER=$(mktemp -d /tmp/agentshell-after.XXXXXX)
git archive a54ef06b3721de52fc38d14b636281614f71e542 src scripts schemas package.json .codex-plugin | tar -x -C "$BASE"
cp -R "$BASE/." "$AFTER/"
cp -R src "$AFTER/"
node scripts/cli-loading-benchmark.js "$BASE" "$AFTER" 30
```

For the loading-only comparison, replace the whole-src copy with copies of just
src/cli-runtime.js and src/core/command-registry.js to their corresponding paths
in AFTER. The final integrated comparison intentionally includes the cache changes.
An optional fourth argument filters by command prefix, for example `30 plugin`.
Run on an otherwise idle host for timing conclusions. The launcher prefers an
existing native binary, so invoking bin/agentshell does not necessarily test these
source changes. NODE_DEBUG formatting is Node-version-specific; recheck the module
probe when changing Node versions. No native or end-to-end telemetry performance
claim is made by this measurement.

### Regression evidence

`node --test tests/cli-bootstrap.test.js tests/command-registry.test.js tests/cli-smoke.test.js`
passed 31/31. Coverage includes all selected action mappings, family compatibility,
unknown/prototype names, lazy read/error paths, support export, and CLI smoke contracts.
`node scripts/command-contract-audit.js` passed with zero issues.
The earlier `agentshell verify test --compact` fast tier exited 0 (194033 ms,
operation op_mtqnf30j_ulei4j); the shared checkout continued changing afterward,
so this does not replace the coordinating agent's final integrated test run.
No fix or mutation command was run by this review.

## Historical observation before the lightweight bootstrap

`node src/cli.js manual` spends most of its cold-start time loading the shared CLI entrypoint, not building the manual response. The entrypoint statically imports every command and several cross-cutting subsystems before dispatching even lightweight commands such as `--version`, `--help`, and `manual`.

A 20-sample local baseline (five warm-up runs excluded) measured `manual` at 171.67 ms median and 350.57 ms p95. These numbers are machine-specific and should be compared on the same host.

After reducing the default manual from 5,773 to 1,801 output characters, a 30-sample run on the same host measured 168.18 ms median and 211.36 ms p95. Output size fell by 68.8%, while median startup was effectively unchanged. A second independent 30-sample run under higher host load measured 285.13 ms median and 820.94 ms p95, so wall-time comparisons need isolated, repeated runs rather than a single favorable sample.

Calling the already-imported manual implementation 100,000 times averaged 0.000155 ms per call. Payload construction is therefore negligible compared with process and module startup, even allowing for benchmark noise. The practical optimization target is the shared eager import graph.

## Recommended optimization

Move command implementations behind dynamic imports after the top-level command has been parsed. Keep only argument dispatch, output helpers, and the small command registry on the eager path. Start with `--version`, `--help`, and `manual`, then compare cold-start median and p95 while running the complete CLI test suite.

Do this as a dedicated refactor because `src/cli.js` currently contains command-specific option parsers and shared event recording. Mixing lazy loading into an output-budget change would enlarge the regression surface. A successful implementation must preserve exit codes, JSON protocol versions, profiling, metrics events, and dashboard snapshot updates.

Skill loading follows the same progressive-disclosure rule. `skills/agentshell/SKILL.md` is a routing index with the activation contract and first pass only. Workflow details live under `skills/agentshell/references/` and are loaded on demand. The quality test caps the main skill at 800 estimated tokens while separately checking every linked reference.

## Measurement gate

Use at least 30 measured runs after warm-up and report median and p95 for:

- `node src/cli.js --version`
- `node src/cli.js manual`
- `node src/cli.js pwd --compact`
- `node src/cli.js start --compact --profile`

Accept the refactor only when lightweight commands improve without a statistically meaningful regression in `start --compact` or command contract tests.

## Contract gates

Run both audits after adding or renaming a command, schema, or Skill example:

```bash
node scripts/command-contract-audit.js
node scripts/compact-contract-audit.js
```

The command audit compares the public help registry, every packaged Schema filename, the package binary entry, and all explicit `agentshell` examples in the Skill and focused references. It fails on duplicate registrations, missing or unregistered Schemas, broken package binaries, or documentation that names a command outside the public registry. The compact audit separately executes representative commands and enforces the JSON and output-size contract.

These gates are intentionally static and fast. They detect contract drift; CLI behavior remains covered by command smoke and integration tests.
