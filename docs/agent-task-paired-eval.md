# Recorded Agent Task Paired Evaluation

The current live path is documented in [Live Agent Pilot](fifth-batch-live-evaluation.md),
with sanitized results in [live-agent-pilot.json](evaluations/live-agent-pilot.json).
It completed two model-driven pairs after fixing the runtime and sandbox issues.
The older blocked probe below is historical evidence, not the current status.
Live token/time studies explicitly require those two metrics; the generic importer
continues to require all metrics by default, including tool rounds.

Run from the repository root:

```sh
node scripts/agent-task-paired-eval.js
node scripts/agent-task-paired-eval.js --input recorded-agent-runs.json --report agent-task-paired-report.json
node --test tests/agent-task-paired-eval.test.js
```

No input prints readiness blockers; it does not start an agent. Exit codes: 0 means
comparison evidence is ready (not necessarily beneficial), 1 means incomplete
comparison evidence, 2 means invalid input or I/O failure. Report files must not
already exist. Input is opened nonblocking, checked as a regular file, and read
with a 4 MiB + 1 byte bound; oversized files and FIFOs are rejected. Filesystem
error diagnostics do not echo paths. No subprocesses, network calls, credential
reads, or raw session replay occur. Evidence references are retained, not fetched.

## Existing Capabilities

- `codex-plugin-e2e.js` executes predefined command flows, not an autonomous agent.
- `codex-plugin-trial.js` and `codex-plugin-trial-collect.js` score plugin adoption
  from trial evidence. Continue using them for that purpose.
- `skill-ab-eval.js` compares static skill context estimates.
- `task-benefit-evaluator.js` measures scripted paired workflows and output estimates.

This small importer fills the remaining gap: matched, recorded autonomous task
runs with provider usage and explicit unknowns. It does not relabel the existing
scripted measurements as actual agent performance or infer usage from text length.

## Input Contract

One JSON object: `schemaVersion: "agentshell.agent-task-paired-eval.v1"` and `runs`
(an array). Each run has exactly the following fields; unknown fields are rejected
to discourage accidental import of prompts, transcripts, or command output:

| Field | Meaning |
|---|---|
| `schemaVersion` | `agentshell.agent-task-run.v1` |
| `id`, `pairId` | Unique run ID and explicit paired repetition ID |
| `arm` | `raw` or `agentShell` |
| `conditions` | Fields below, each a nonempty identifier/digest or explicit null |
| `status` | `completed`, `partial`, or `failed` |
| `success` | `{value: true/false, provenance: {kind: "external-verifier", ref: "evidence-id"}}` or `{value: null, provenance: null}` |
| `provenance` | `{kind: "recorded-agent-run", ref: "unique-recording-id"}` |
| `metrics` | `actualTokens`, `wallTimeMs`, `toolRounds`, each a metric object or null |

Required conditions: `model` (exact model/version), `task` (identical task prompt
digest), `initialState` (full starting fixture manifest digest, including untracked
files), `permissions` (effective sandbox/approval/network policy digest),
`agentConfig` (common instructions, reasoning, budget, tools and generation
settings digest), `environment` (runtime/toolchain/host conditions identifier),
and `verifier` (identical independent acceptance-check digest). The intentional
raw-versus-AgentShell treatment is the only difference and is excluded from the
common agentConfig digest. Record treatment version in the recording evidence.
Unknown conditions prevent pairing, even if both arms say null.

Metric shape:

```json
{
  "value": 123,
  "definition": "provider-total-input-including-cache-plus-output-v1",
  "provenance": {"kind": "provider-usage", "ref": "recording-id:usage-summary"}
}
```

`actualTokens` requires `provider-usage`; other metrics require
`runtime-observation`. Values must be nonnegative safe integers. Definitions must
match across arms. Specify token accounting explicitly, including cached input
and output/reasoning treatment; do not double-count cumulative usage events.
Wall time should cover the complete task, not summed subprocess timings. Tool
rounds should count assistant tool-call batches consistently, not CLI-internal
commands. Missing provider usage is null, never an estimate or zero.

The importer validates declarations, not authenticity. Preserve authoritative
recordings and verifier artifacts outside the report under opaque references.
Do not place credentials, source contents, transcripts, or secrets in identifiers.
The report includes the input file SHA-256 and all supplied metric provenance.

## Interpretation

Duplicate IDs/arms, reused recording references and malformed inputs fail validation. Unmatched runs, unknown
or mismatched conditions remain visible but cannot contribute cost savings.
Condition matching is independent of completion: externally verified false
outcomes contribute to success rates even for failed or partial/timed-out runs.
Attempted, completed, failed, partial and unknown-outcome counts are explicit;
unknown outcomes are not silently treated as successes or failures. Success rates
cover only known outcomes with an explicit unknown-pair count alongside them.
Cost comparisons require both runs to complete and succeed. Each metric has
its own paired denominator and excluded-pair count. Unknown totals stay null.
Different metric definitions across pairs block aggregation of that metric.
Savings are `raw - agentShell`: negative values are regressions, never clamped.
Percentage savings are null for a zero baseline. A ready report is not a benefit
claim; small samples, run order and cache effects still limit causal conclusions.

## Live Readiness And Next Execution

Current diagnosis and the proposed meaningful noisy-task protocol are in
[Agent Eval Probe Diagnosis](agent-eval-probe-diagnosis.md). Main reports a newer
normal-config connectivity probe succeeded (5.3 seconds, no tools); this is not
paired task evidence. The historical observations below are not a current
connectivity verdict. Main now reports config-only isolation timed out at 31022 ms
with no usage, while environment-only isolation succeeded in 6324 ms. A minimal
stdio app-server turn succeeded in 4157 ms (19706 input + 5 output = 19711 total;
11520 cached input is a subset). Server-resolved configuration is
`gpt-6.3-astra` / `xhigh` / `openai` / tier `default`, with
`modelBasis=serverresolvedconfig`; `actualModel` remains null and no routes were
observed. These are main-reported connectivity/diagnostic facts, not A/B acceptance
or actual serving-model proof. Configuration removal as a cause of the older
deadline remains suspected, not confirmed. Main's paired-live execution is next;
results remain pending.

Local inspection on 2026-10-04 found the CLI at
`/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`
and `login status` reported ChatGPT authentication without inspecting credentials.
`exec --help` supports `--json`, `--ephemeral`, `--ignore-user-config`,
`--ignore-rules`, `--skip-git-repo-check`, `--sandbox` and `--cd`. Existing trial
tools do not launch this backend.

Under the requested evaluation scope, the coordinator selected standard
workspace-write; broader read visibility is a disclosed limitation. One bounded
live raw-arm tiny-task probe was executed. The
fixture contained only a generated `status.txt`; the prompt prohibited reading
outside the fixture, network, integrations, skills and credential/config reads.
No credentials were read or copied. HOME preserved the existing auth location;
the process environment contained only HOME, USER, LOGNAME, TMPDIR and a system
PATH (CODEX_HOME would be preserved if present). No explicit model override was
used. A process-group SIGTERM deadline at 115 seconds and SIGKILL at 119 seconds
bounded execution; owned-group cleanup ran after exit.

Observed evidence, not a paired benefit result:

| Measurement | Observed value |
|---|---|
| Exit / external exact-answer check | 0 / passed |
| Whole process wall time | 26911 ms |
| Completed command-execution items | 2 (not assumed to equal tool rounds) |
| Provider input_tokens | 56949 |
| Provider cached_input_tokens | 49792 |
| Provider cache_write_input_tokens | 0 |
| Provider output_tokens | 260 |
| Provider reasoning_output_tokens | 35 |
| Resolved model | Unknown in collected JSON events |
| Tool rounds / hidden-instruction equivalence | Unknown / unverified |

Provider counters above are retained as emitted; subset counters are not added
again to totals. No raw transcript was stored or replayed. The durable ignored
[sanitized live summary](../.agentshell/reports/2026-10-04-optimization/live-agent-probe.json)
retains bounded observations without temporary absolute paths or environment
values. Its source is the live CLI JSON event stream,
not the synthetic unit-test records. Broad filesystem read visibility remains;
the relatively large input counter does not establish the source of that context.

Concrete stop condition: the collector observed no resolved default-model ID.
Per coordinator stop condition, no second arm or noisy pair was attempted. Next live
prerequisite is authoritative resolved-model metadata from this CLI (not merely
a catalog default). Do not infer model identity or equivalence from success or
the supplied command options. No provider failure occurred.

For a future coordinated pair, create two copies of the same synthetic
fixture outside the shared repo, with an approved minimal AgentShell source
snapshot/tool bundle available equally to both. Never expose the real checkout
or user files. Run serially with identical resolved default model/settings; the
only intervention is the instruction to use AgentShell. The accepted controls
used in the probe, reusable after resolving model observability:

```sh
/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex --no-daemon --ask-for-approval never exec --ephemeral --ignore-user-config --ignore-rules --skip-git-repo-check --sandbox workspace-write --json --cd "$FIXTURE_ARM" -c 'sandbox_workspace_write.network_access=false' -c 'shell_environment_policy.inherit="none"' -c 'mcp_servers={}' -
```

Feed the common task and arm-specific treatment through stdin. No model override
is needed, but record the actual resolved model; unknown resolution prevents a
valid pair. Stream events through a bounded summary collector rather than replay
or archive raw sessions. Independently verify the final artifact, record total
runtime and tool batches, and extract provider usage only if exposed. Repeat in
the second reset fixture with the same settings. Normalize the resulting summary
records to the contract above, then run the exact importer command at the top.
Full-suite integration remains with the main coordinator.

## Batch5 bounded live probe (not completed paired evidence)

`scripts/agent-task-paired-live.js` is an opt-in serial synthetic runner. Current
readiness is **probe-only, not paired-execution-ready**: the installed CLI help
exposes JSONL but no authoritative actual-model event contract has been verified.
The collector deliberately leaves actual model and tool rounds null. It stops
before a second arm when model metadata is unknown; asking for three pairs does
not turn one probe into three completed comparisons. Historical real A/B remains
blocked. No live result or coverage ranking is supplied by implementation/tests.

Main must first approve a frozen external minimal bundle containing `src`,
`schemas`, `skills`, `package.json` and `bin/agentshell`. The launcher may use the
absolute current Node executable; do not include the large native binary.
The bundle is limited to 5000 files / 32 MiB, rejects symlinks and runtime/private
state directories, and is copied equally into independent synthetic package
fixtures. Bundle safety/approval is a coordinator responsibility, not something
the hash proves. No installation is required. Child PATH begins with the current
Node executable directory and system directories, with no HOME-local fallback.

Reference commands for main only (not authorization to execute). Before any live
execution, resolve the verifier, command-evidence and model/config blockers in the
diagnosis. Freezing the current source alone does not make this a valid A/B:

```sh
node scripts/agent-task-paired-live.js --inspect-source --source "$FROZEN_BUNDLE"
node scripts/agent-task-paired-live.js --source "$FROZEN_BUNDLE" --sha256 "$APPROVED_SHA256" --main-approved-frozen-source --pairs 1 --report "$NEW_REPORT_PATH"
node --test tests/agent-task-paired-eval.test.js tests/agent-task-paired-live.test.js
```

The second command uses the existing Codex executable at
`/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`.
No model override is passed. Each process has a 120-second deadline and one-second
termination grace, 2 MiB combined output / 256 KiB pending-line caps, and immediate
escalation scheduling on limit/cancellation. Return does not depend on pipe close.
Only bounded sanitized counters survive; raw JSONL/stderr are never archived.
The current collector counts command items but does not retain command evidence,
so it cannot prove raw/AgentShell adherence or that the required package test ran.
Provider cache/reasoning counters remain separate, total tokens use only input
plus output, wall time covers process start to close/forced return, and correctness
is externally checked against exact `ready\n` bytes. Failed, unmatched and unknown
conditions remain excluded from cost comparison by the importer; matched verified
failures can still contribute to outcome rates. The generated package verifier at
`scripts/agent-task-paired-live.js:126` is incorrectly escaped; the external check
only checks the artifact, not package-test execution. These are execution blockers,
not fixes implemented by this documentation change. Workspace-write is not read isolation;
external-read prohibitions are prompt restrictions, not an enforced security boundary.
Exit 1 means incomplete/blocked evidence, not successful paired completion.
