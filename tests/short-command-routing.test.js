import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { analyzeSkill } from "../scripts/skill-performance.js";

const skillUrl = new URL("../skills/agentshell/SKILL.md", import.meta.url);
const reference = fs.readFileSync(new URL("../skills/agentshell/references/generic-exec.md", import.meta.url), "utf8");
const contracts = [...reference.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]));
assert.equal(contracts.length, 1, "one authoritative static routing contract");
const policy = contracts[0];

// Interpret documented facts only. This is deliberately not a shell parser or host interceptor.
function eligible(facts, contract = policy) {
  return Object.entries(contract.requiredFacts).every(([key, value]) => facts[key] === value)
    && Object.entries(contract.ceilings).every(([key, limit]) =>
      Number.isSafeInteger(facts[key]) && facts[key] >= 0 && facts[key] <= limit);
}

const safe = {
  knownSafeLocalReadOnly: true,
  trustedExecutable: true,
  boundedHostCapture: true,
  boundedHostDuration: true,
  summaryRequired: false,
  auditRequired: false,
  recordRequired: false,
  structuredResultRequired: false,
  sensitiveOutputPossible: false,
  failureInvestigation: false,
  pipelineOrShellComposition: false,
  higherPriorityWrapperRequired: false,
  outputBytes: 64,
  outputLines: 1,
  durationMs: 1000
};

const cases = [
  ["pwd in a known non-sensitive workspace", {}, true],
  ["git rev-parse --is-inside-work-tree", { outputBytes: 5 }, true],
  ["git rev-parse --short HEAD", { outputBytes: 13 }, true],
  ["wc -l -- README.md on a known small file", { outputBytes: 24 }, true],
  ["tiny result requiring a summary", { summaryRequired: true }, false],
  ["scalar requiring an audit", { auditRequired: true }, false],
  ["count requiring a retained record", { recordRequired: true }, false],
  ["consumer requires structured JSON", { structuredResultRequired: true }, false],
  ["pwd with a sensitive path", { sensitiveOutputPossible: true }, false],
  ["quiet failing test under investigation", { failureInvestigation: true }, false],
  ["pipeline intermediate requiring original data", { pipelineOrShellComposition: true }, false],
  ["repository requires wrappers", { higherPriorityWrapperRequired: true }, false],
  ["shadowed executable or unknown alias", { trustedExecutable: false }, false],
  ["host cannot bound capture", { boundedHostCapture: false }, false],
  ["host cannot enforce duration", { boundedHostDuration: false }, false],
  ["curl -I still accesses network", { knownSafeLocalReadOnly: false }, false],
  ["rm -f is silent but mutates", { knownSafeLocalReadOnly: false, outputBytes: 0, outputLines: 0 }, false],
  ["git status --short in an unknown worktree", { outputBytes: undefined }, false],
  ["git show with large output", { outputBytes: 12000 }, false],
  ["many short lines", { outputBytes: 100, outputLines: 21 }, false],
  ["scalar jq over a slow input", { durationMs: 3000 }, false],
  ["tiny but secret and audited", { sensitiveOutputPossible: true, auditRequired: true }, false]
];

for (const [name, overrides, expected] of cases) {
  test(`static route: ${name}`, () => {
    assert.equal(eligible({ ...safe, ...overrides }), expected);
  });
}

test("every safety/requirement gate rejects unknown facts and has a decisive negative case", () => {
  assert.deepEqual(Object.keys(policy.requiredFacts).sort(), Object.keys(safe).filter((key) =>
    !["outputBytes", "outputLines", "durationMs"].includes(key)).sort());
  for (const key of Object.keys(policy.requiredFacts)) {
    const unknown = { ...safe };
    delete unknown[key];
    assert.equal(eligible(unknown), false, `missing ${key}`);
    for (const value of [null, "false", "true", 0, 1]) {
      assert.equal(eligible({ ...safe, [key]: value }), false, `invalid ${key}: ${value}`);
    }
    const negative = cases.find(([, overrides, expected]) => !expected
      && overrides[key] === !safe[key]);
    assert.ok(negative, `independent negative case for ${key}`);
    const weakened = structuredClone(policy);
    delete weakened.requiredFacts[key];
    assert.equal(eligible({ ...safe, ...negative[1] }, weakened), true, `removing ${key} must change a route`);
  }
});

test("ceilings are inclusive, finite, and reject missing or malformed bounds", () => {
  assert.deepEqual(policy.ceilings, { outputBytes: 1024, outputLines: 20, durationMs: 2000 });
  assert.equal(eligible({ ...safe, ...policy.ceilings }), true);
  for (const [key, limit] of Object.entries(policy.ceilings)) {
    for (const value of [limit + 1, undefined, null, -1, Infinity, NaN, "1", 0.5]) {
      assert.equal(eligible({ ...safe, [key]: value }), false, `${key}: ${value}`);
    }
  }
});

test("policy remains discoverable, compact, and explicitly not host interception", () => {
  assert.equal(policy.kind, "agent-policy");
  assert.equal(policy.automaticHostInterception, false);
  const report = analyzeSkill(skillUrl.pathname);
  assert.equal(report.ok, true);
  assert.ok(report.skill.estimatedTokens <= 750);
  assert.ok(report.references.linkedPaths.includes("references/generic-exec.md"));
  assert.ok(report.references.linkedPaths.includes("references/safety-and-fallback.md"));
  assert.deepEqual(report.references.missingLinkedPaths, []);
});
