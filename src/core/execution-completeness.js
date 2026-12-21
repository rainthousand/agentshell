// A completed failing command is evidence; an interrupted lifecycle is not.
export function isCompleteExecution(value) {
  if (!value || typeof value !== "object") return true;
  if (value.baselineComplete === false || value.timedOut || value.cancelled || value.canceled ||
      value.truncated || value.outputTruncated || value.signal || value.spawnError || value.cleanupIncomplete) return false;
  return (!value.execution || isCompleteExecution(value.execution)) &&
    (!value.result || isCompleteExecution(value.result));
}
