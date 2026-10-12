import { stripVTControlCharacters } from "node:util";
import { redactCommandOutput } from "./compact-command-output.js";

const MAX_CHARS = 1600;
const MAX_LINES = 6;
const LOCATION = /\.(?:[cm]?[jt]sx?|json|rs|py|go|java):\d+(?::\d+)?|\bFile "[^"\n]+\.py", line \d+/;
const BOUNDARY = /^(?:ok\b|not ok\b|PASS\b|FAIL\b|# (?:tests|pass|fail)\b|\d+\s+(?:passing|failing|failed|failures?)\b|verification complete:|\[output omitted\]|_{3,}\s|={3,}|Traceback \(most recent call last\):)/i;
const CAUSED_BY = /^Caused by:\s*\S/i;
const PYTEST_ERROR = /^E\s+(?:assert\b|[\w.]+(?:Error|Exception)\b)/;

function score(line) {
  if (BOUNDARY.test(line) || /^\s*(?:[>#]|\/\/)/.test(line)) return 0;
  if (PYTEST_ERROR.test(line)) return 6;
  if (/\b(?:[A-Za-z]*(?:Error|Exception))(?:\s*\[[^\]]+\])?:\s*\S|^panic:\s*\S|^error(?:\[[^\]]+\])?:\s*\S/i.test(line)) return 5;
  if (LOCATION.test(line) && /:\s+\S/.test(line) && !/^at\s/.test(line)) return 4;
  if (/^(?:error|reason|cause):\s*\S/i.test(line) || /\b(?:undefined:|cannot use)\s+/.test(line)) return 3;
  if (/^Expected\b|\bAssertionError\b/.test(line)) return 2;
  if (/^--- FAIL:|^failed\b/i.test(line)) return 1;
  return 0;
}

// Keep nearby evidence, not arbitrary matching lines from unrelated tests.
export function extractMainError(text) {
  const lines = redactCommandOutput(stripVTControlCharacters(String(text || "")))
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .split(/\r\n|[\n\r]/).map(line => line.trim());
  let index = -1;
  let best = 0;
  for (let i = 0; i < lines.length; i++) {
    const rank = score(lines[i]);
    if (rank > best) { best = rank; index = i; }
  }
  if (index < 0) {
    index = lines.findIndex(line => /^not ok\b|^--- FAIL:|^FAIL\b/.test(line));
  }
  if (index < 0) return lines.some(Boolean) ? "Verification failed; inspect log for details" : null;

  const evidence = [lines[index]];
  for (let i = index + 1; i < Math.min(lines.length, index + 13); i++) {
    const line = lines[i];
    if (BOUNDARY.test(line) || /^---$|^\.\.\.$/.test(line)) break;
    if (score(line) >= 5 && !CAUSED_BY.test(line) && !(PYTEST_ERROR.test(lines[index]) && /^E\s/.test(line))) break;
    if (!line) continue;
    if (/^(?:duration_ms|type|failureType|operator):/.test(line)) continue;
    evidence.push(line);
  }
  // TAP and Python tracebacks often report the location before the error.
  if (!evidence.some(line => LOCATION.test(line))) {
    for (let i = index - 1; i >= Math.max(0, index - 6); i--) {
      if (BOUNDARY.test(lines[i])) break;
      if (/^location:|^File "/.test(lines[i]) && LOCATION.test(lines[i])) {
        evidence.splice(1, 0, lines[i]);
        break;
      }
    }
  }
  const selectedLines = evidence.slice(0, MAX_LINES);
  const cause = evidence.find(line => CAUSED_BY.test(line));
  if (cause && !selectedLines.includes(cause)) {
    selectedLines.splice(1, 0, cause);
    selectedLines.pop();
  }
  const location = evidence.find(line => LOCATION.test(line));
  if (location && !selectedLines.some(line => LOCATION.test(line))) selectedLines[MAX_LINES - 1] = location;
  const selected = selectedLines.join("\n");
  const truncated = evidence.length > MAX_LINES || selected.length > MAX_CHARS;
  return truncated ? `${selected.slice(0, MAX_CHARS - 16)}\n[truncated]` : selected;
}
