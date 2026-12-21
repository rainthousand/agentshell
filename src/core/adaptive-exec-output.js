import { enforceCompactBudget, findCompactBudgetViolations } from "./compact-budget.js";

const TINY_OUTPUT_BYTES = 512;

export function adaptiveExecOutput(response, execution, output, enabled) {
  let selected = response;
  const risk = response.profile?.risk;
  const supportsTiny = !response.profile ? !response.command?.explicitShellExecutable
    : response.profile.family === "everyday" && risk?.level === "low" &&
      !risk.mutatesWorkspace && !risk.network && !risk.interactive;
  if (enabled && supportsTiny && !output.truncated && !execution.truncated && !execution.timedOut &&
      !execution.signal && !execution.spawnError && execution.observedBytes <= TINY_OUTPUT_BYTES &&
      Buffer.byteLength(output.stdout + output.stderr) <= TINY_OUTPUT_BYTES) {
    const tiny = {
      ok: response.ok,
      protocolVersion: response.protocolVersion,
      compact: true,
      mode: "tiny",
      exitCode: response.exitCode,
      truncated: false,
      logRef: response.logRef,
      summary: {
        status: response.summary.status,
        stdout: output.stdout,
        ...(output.stderr ? { stderr: output.stderr } : {})
      },
      ...(response.evidence.length ? { evidence: response.evidence } : {})
    };
    if (serializedBytes(tiny) < serializedBytes(response)) selected = tiny;
  }

  // Match the CLI emitter before accounting, including its budget envelope.
  return findCompactBudgetViolations(selected).length ? enforceCompactBudget(selected) : selected;
}

export function measureExecOutput(response, execution) {
  const capturedOutputChars = execution.stdout.length + execution.stderr.length;
  const baselineComplete = !execution.truncated && !execution.spawnError && !execution.timedOut && !execution.signal;
  const rawOutputChars = baselineComplete ? capturedOutputChars : null;
  const outputChars = serializedChars(response);
  const capturedOutputBytes = Buffer.byteLength(execution.stdout) + Buffer.byteLength(execution.stderr);
  const rawOutputBytes = baselineComplete ? capturedOutputBytes : null;
  const outputBytes = serializedBytes(response);
  const rawEstimatedTokens = baselineComplete ? Math.ceil(rawOutputChars / 4) : null;
  const estimatedTokens = Math.ceil(outputChars / 4);
  return {
    accountingScope: "full-response-with-newline",
    tokenEstimation: "ceil(chars/4)",
    baselineComplete,
    capturedOutputChars,
    capturedOutputBytes,
    rawOutputBytes,
    outputBytes,
    savedBytes: baselineComplete ? rawOutputBytes - outputBytes : null,
    rawOutputChars,
    outputChars,
    rawEstimatedTokens,
    estimatedTokens,
    savedChars: baselineComplete ? rawOutputChars - outputChars : null,
    savedEstimatedTokens: baselineComplete ? rawEstimatedTokens - estimatedTokens : null
  };
}

function serializedChars(value) {
  return JSON.stringify(value, null, 2).length + 1;
}

function serializedBytes(value) {
  return Buffer.byteLength(JSON.stringify(value, null, 2)) + 1;
}
