# Short-Command Routing

The skill permits a narrow, deliberate raw-command bypass for safe local reads whose tiny output needs no summary, audit, record, or structured result. This avoids paying wrapper overhead for a scalar without treating every short command as safe. The policy and numerical ceilings live in `skills/agentshell/references/generic-exec.md`; the main skill links the complete gate.

## Evaluation

Run only the focused static checks:

```sh
node --test tests/short-command-routing.test.js tests/skill-performance.test.js
```

The routing tests parse the actual reference's JSON contract and evaluate independently specified scenario expectations. They exercise positive examples, each disqualifying fact, unknown facts, ceiling boundaries, malformed estimates, and combinations where safety or recording requirements must win over a small result. Mutation checks remove each gate in turn and require an unsafe scenario to become distinguishable, preventing decorative gates with no evaluation effect. No example commands are executed.

This is a static policy evaluation, not evidence that a model inferred the scenario facts correctly, that the host enforces limits, or that commands are automatically intercepted. Executable trust, output sensitivity, and bounded runtime require judgment and host support. `scripts/skill-performance.js` measures context budget and links; `scripts/skill-ab-eval.js` compares static context size, not routing accuracy or latency. No latency or savings improvement is claimed by these tests.

## Integration And Limits

- Repository instructions, safety/fallback reference, manual, and generated adapter/installation policies now include this exception. Higher-priority wrapper requirements still deny bypass. Existing user installations are not modified by this source change.
- The focused test is discovered by the test-tier runner. The shared supplementary policy is capped at 200 estimated tokens (188 measured), and the main skill at 750 (655 measured).
- Host routing or interception is not implemented here. Any later implementation must independently validate arguments, executable trust, resource limits, failure propagation, redaction, and audit requirements. Do not translate the examples into a command-name allowlist.
- Keep intentional raw bypass separate from unsupported coverage and verified AgentShell savings. Separate telemetry work must not retain raw arguments or secrets.
- A future behavioral evaluation can give an independent agent the positive and negative requests without the expected route, then inspect its actual tool selection. That evaluation and host integration are outside this static change.
