import { superviseProcess } from "./process-supervisor.js";

export { VERIFY_TIMEOUT_MS } from "./process-supervisor.js";

export function runShell(command, cwd, options = {}) {
  return superviseProcess(command, [], cwd, { ...options, shell: true });
}
