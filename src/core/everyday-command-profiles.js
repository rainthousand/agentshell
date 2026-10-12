const CAPTURE_BYTES = 64 * 1024;
const SAMPLE_LIMIT = 4;
const DEFINITIONS = {
  jq: ["json-query", "jq <filter> <file>"],
  wc: ["counts", "wc <flags> <file>"],
  curl: ["http-read", "Inspect the existing local response log"],
  "git-show": ["git-read", "git --no-pager show --stat <revision>"],
  "git-ls-files": ["git-read", "git ls-files <path>"],
  "git-rev-parse": ["git-read", "git rev-parse --verify <revision>"],
  "git-ls-tree": ["git-read", "git ls-tree <revision> <path>"]
};
const GIT_FLAGS = {
  show: /^(?:--(?:stat|shortstat|numstat|name-only|name-status|oneline|no-patch|patch|no-ext-diff|no-textconv|no-color|color=never|format=.+|pretty=.+|abbrev(?:=\d+)?|full-index|binary)|-[ps]|-U\d+)$/,
  "ls-files": /^(?:--(?:cached|deleted|modified|others|ignored|stage|unmerged|killed|directory|no-empty-directory|exclude-standard|deduplicate|full-name|error-unmatch|eol|sparse)|-[zcdmostuik]+)$/,
  "rev-parse": /^(?:--(?:verify|quiet|short(?:=\d+)?|abbrev-ref(?:=(?:strict|loose))?|symbolic|symbolic-full-name|show-toplevel|show-prefix|show-cdup|git-dir|absolute-git-dir|is-inside-work-tree|is-inside-git-dir|is-bare-repository|show-object-format|sq|not|all|branches|tags|remotes|local-env-vars|end-of-options))$/,
  "ls-tree": /^(?:--(?:name-only|name-status|long|full-name|full-tree|abbrev(?:=\d+)?|object-only)|-[drtzl]+)$/
};

export function listEverydayProfiles() {
  return Object.keys(DEFINITIONS).map(publicProfile);
}

export function classifyEverydayCommand(argv) {
  if (!Array.isArray(argv) || !argv.length || argv.some((arg) => typeof arg !== "string" || arg.includes("\0"))) return null;
  const executable = argv[0].split(/[\\/]/).at(-1);
  if (executable === "jq" || executable === "wc") return publicProfile(executable);
  if (executable === "curl") return readOnlyCurl(argv) ? publicProfile("curl") : null;
  if (executable !== "git") return null;
  let index = 1;
  for (; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--no-pager" || arg === "--no-optional-locks") continue;
    if (["-C", "--git-dir", "--work-tree"].includes(arg)) {
      if (!argv[index + 1] || argv[index + 1].startsWith("-")) return null;
      index += 1;
      continue;
    }
    if (/^--(?:git-dir|work-tree)=.+/.test(arg)) continue;
    break;
  }
  const verb = argv[index];
  if (!Object.hasOwn(GIT_FLAGS, verb)) return null;
  for (const arg of argv.slice(index + 1)) {
    if (arg === "--" || (verb === "rev-parse" && arg === "--end-of-options")) break;
    if (arg.startsWith("-") && !GIT_FLAGS[verb].test(arg)) return null;
  }
  return publicProfile(`git-${verb}`);
}

function publicProfile(id) {
  const [category, nativeNextAction] = DEFINITIONS[id];
  return {
    id, category, safeDefaults: [], successExitCodes: [0], nativeNextAction,
    // Native Git helpers and curlrc can add writes or authentication beyond argv.
    risk: { level: id.startsWith("git-") || id === "curl" ? "high" : "low",
      mutatesWorkspace: id.startsWith("git-") || id === "curl",
      network: id.startsWith("git-") || id === "curl", interactive: id.startsWith("git-") || id === "curl" },
    family: "everyday"
  };
}

export function summarizeEverydayOutput(profile, output, options = {}) {
  const id = typeof profile === "string" ? profile : profile?.id || profile?.profileId;
  if (!Object.hasOwn(DEFINITIONS, id)) return null;
  const definition = publicProfile(id);
  const structured = output !== null && typeof output === "object" && !Buffer.isBuffer(output);
  const raw = String((structured ? output.stdout : output) ?? "");
  const stderr = String((structured ? output.stderr : "") ?? "");
  const bytes = Buffer.byteLength(raw);
  const text = Buffer.from(raw).subarray(0, CAPTURE_BYTES).toString("utf8");
  const captureTruncated = Boolean(options.truncated || (structured && output.truncated)) || bytes > CAPTURE_BYTES;
  const exitCode = Number.isInteger(options.exitCode) ? options.exitCode : null;
  const details = id === "jq" ? jsonSummary(text, captureTruncated, options.argv)
    : id === "curl" ? curlSummary(text, captureTruncated, options.argv)
    : id === "wc" ? countSummary(text, captureTruncated, options.argv)
      : gitSummary(id, text, captureTruncated, options.argv);
  details.capture = { capturedBytes: bytes, analyzedBytes: Math.min(bytes, CAPTURE_BYTES), truncated: captureTruncated };
  // This is an actual size comparison, not a promise of end-to-end token savings.
  const smallOutput = bytes <= 512;
  details.compressionBenefit = smallOutput ? "none-small-output" : "not-measured";
  const failed = exitCode !== null && exitCode !== 0;
  const message = failed ? failureMessage(id === "jq" || id === "curl" ? "" : stderr || text, exitCode) : null;
  const failures = message ? [{ message, code: null, location: null }] : [];
  const summary = {
    profileId: id, category: definition.category,
    status: failed ? "failed" : exitCode === 0 ? "passed" : "unknown", exitCode,
    mainError: message, failures, locations: [],
    counts: { detectedFailures: failures.length, returnedFailures: failures.length, returnedLocations: 0 },
    truncated: captureTruncated || details.omitted === true,
    summaryKind: id === "jq" ? "json-structure" : id === "curl" ? "http-response" : id === "wc" ? "count-summary" : "git-read-summary",
    details,
    suggestedNextActions: [{ command: definition.nativeNextAction, reason: "Inspect a smaller local output scope; no command is executed by this summary" }]
  };
  if (!smallOutput) {
    details.compressionBenefit = "smaller-summary";
    if (Buffer.byteLength(JSON.stringify(summary)) >= bytes) details.compressionBenefit = "none-summary-overhead";
  }
  return summary;
}

function readOnlyCurl(argv) {
  let urls = 0;
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (/^https?:\/\//i.test(arg)) { urls += 1; continue; }
    if (/^-[sSfILiv]+$/.test(arg) || ["--silent", "--show-error", "--fail", "--fail-with-body", "--head", "--location", "--include", "--verbose", "--compressed", "--globoff"].includes(arg)) continue;
    if (["-X", "--request"].includes(arg)) {
      if (!["GET", "HEAD"].includes(argv[++i])) return false;
      continue;
    }
    if (/^--request=(?:GET|HEAD)$/.test(arg) || /^-X(?:GET|HEAD)$/.test(arg)) continue;
    if (["-H", "--header", "-A", "--user-agent", "--connect-timeout", "--max-time", "-m", "--retry", "-w", "--write-out", "--url"].includes(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith("@")) return false;
      if (["-w", "--write-out"].includes(arg) && !["%{http_code}", "\n%{http_code}", "\n%{http_code}\n", "\\n%{http_code}", "\\n%{http_code}\\n"].includes(value)) return false;
      if (["-H", "--header"].includes(arg) && /(?:method|:path|:authority)|[\r\n]/i.test(value)) return false;
      if (arg === "--url") { if (!/^https?:\/\//i.test(value)) return false; urls += 1; }
      continue;
    }
    return false;
  }
  return urls === 1;
}

function curlSummary(text, truncated, argv) {
  const statuses = [];
  let body = text;
  // Only parse leading HTTP header blocks, never status-looking lines inside a body.
  while (/^HTTP\/\S+ [1-5]\d\d(?:[ \r\n])/.test(body)) {
    const end = body.match(/\r?\n\r?\n/);
    if (!end) break;
    statuses.push(Number(body.match(/^HTTP\/\S+ (\d{3})/)[1]));
    body = body.slice(end.index + end[0].length);
  }
  let writtenStatus = null;
  if (!truncated && Array.isArray(argv)) {
    const index = argv.findIndex((arg) => arg === "-w" || arg === "--write-out");
    const format = argv[index + 1];
    if (index >= 0 && ["%{http_code}", "\n%{http_code}", "\n%{http_code}\n", "\\n%{http_code}", "\\n%{http_code}\\n"].includes(format)) {
      const match = body.match(/([1-5]\d\d)\s*$/);
      if (match) { writtenStatus = Number(match[1]); body = body.slice(0, match.index); }
    }
  }
  const bodySummary = jsonSummary(body, truncated);
  return { format: "http-response", complete: !truncated,
    httpStatus: truncated ? null : writtenStatus ?? statuses.at(-1) ?? null,
    observedHttpStatuses: statuses.slice(0, 8),
    body: bodySummary, omitted: statuses.length > 8 || bodySummary.omitted };
}

function failureMessage(text, exitCode) {
  const lines = text.slice(0, CAPTURE_BYTES).split(/\r?\n/).filter((line) => line.trim());
  return (lines.find((line) => /(?:error|fatal|failed)/i.test(line)) || `Command exited with code ${exitCode}`).slice(0, 240);
}

function rawJqOutput(argv) {
  if (!Array.isArray(argv)) return false;
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--" || !arg.startsWith("-")) break;
    if (["--arg", "--argjson", "--slurpfile", "--rawfile"].includes(arg)) { i += 2; continue; }
    if (["-f", "--from-file", "-L", "--library-path", "--indent"].includes(arg)) { i += 1; continue; }
    if (["--raw-output", "--raw-output0", "--join-output"].includes(arg) || /^-[^-]*[rj]/.test(arg)) return true;
  }
  return false;
}

function jsonSummary(text, truncated, argv) {
  if (rawJqOutput(argv)) return { format: "raw-output", complete: false, recordCount: null, omitted: false };
  // Never validate a prefix as a complete result, even when it happens to parse.
  if (truncated) return { format: "partial-output", complete: false, recordCount: null, omitted: true };
  const samples = [];
  const types = {};
  let count = 0;
  try {
    for (const value of jsonValues(text)) {
      const type = jsonType(value);
      types[type] = (types[type] || 0) + 1;
      if (samples.length < SAMPLE_LIMIT) samples.push(shape(value));
      count += 1;
    }
  } catch {
    return { format: "non-json-or-mixed", complete: false, recordCount: null, omitted: false };
  }
  return { format: count ? "json" : "empty", complete: true, recordCount: count, types, samples,
    omitted: count > samples.length || samples.some(hasOmissions) };
}

// Locate JSON value boundaries only; JSON.parse remains the syntax authority.
function* jsonValues(text) {
  let start = 0;
  while (start < text.length) {
    while (/\s/.test(text[start] || "") && start < text.length) start += 1;
    if (start === text.length) break;
    let end = start;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    const composite = text[start] === "{" || text[start] === "[";
    const string = text[start] === '"';
    for (; end < text.length; end += 1) {
      const ch = text[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') { quoted = false; if (string && depth === 0) { end += 1; break; } }
      } else if (ch === '"') quoted = true;
      else if (ch === "{" || ch === "[") depth += 1;
      else if (ch === "}" || ch === "]") { depth -= 1; if (composite && depth === 0) { end += 1; break; } }
      else if (!composite && !string && /\s/.test(ch)) break;
    }
    yield JSON.parse(text.slice(start, end));
    start = end;
  }
}

function jsonType(value) { return value === null ? "null" : Array.isArray(value) ? "array" : typeof value; }
function shape(value, depth = 0) {
  const type = jsonType(value);
  if (type === "string") return { type, length: value.length };
  if (type !== "object" && type !== "array") return { type };
  const keys = type === "object" ? Object.keys(value) : null;
  const size = keys ? keys.length : value.length;
  if (depth >= 2) return { type, size, omitted: size > 0 };
  const selected = keys ? keys.slice(0, 8) : value.slice(0, SAMPLE_LIMIT);
  return { type, size, omitted: size > selected.length || Boolean(keys?.some((key) => key.length > 80)),
    ...(keys ? { fields: selected.map((key) => ({ name: key.slice(0, 80), shape: shape(value[key], depth + 1) })) }
      : { items: selected.map((item) => shape(item, depth + 1)) }) };
}
function hasOmissions(value) {
  return value.omitted === true || (value.fields || []).some((field) => hasOmissions(field.shape)) || (value.items || []).some(hasOmissions);
}

function countSummary(text, truncated, argv) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  const rows = [];
  let valid = true;
  for (const line of lines) {
    const match = line.match(/^\s*(\d+(?:\s+\d+){0,4})(?:\s+(.*))?$/);
    if (!match) { valid = false; break; }
    if (rows.length < 8) rows.push({ counts: match[1].trim().split(/\s+/), name: (match[2] || "").slice(0, 120) || null });
  }
  // Keep integers as decimal strings to avoid precision loss. Column names require argv.
  const flags = Array.isArray(argv) ? argv.slice(1).filter((arg) => /^-[lwmcL]+$/.test(arg)).join("") : "";
  const columns = flags ? [["l", "lines"], ["w", "words"], ["m", "characters"], ["c", "bytes"], ["L", "maxLineLength"]].filter(([flag]) => flags.includes(flag)).map(([, name]) => name) : null;
  return { format: valid ? "counts" : "unparsed", complete: valid && !truncated,
    rowCount: valid && !truncated ? lines.length : null, columns, rows: valid ? rows : [],
    omitted: truncated || lines.length > rows.length };
}

function gitSummary(id, text, truncated, argv) {
  const nul = text.includes("\0") || (Array.isArray(argv) && argv.some((arg) => /^-[^-]*z/.test(arg)));
  const records = text.split(nul ? "\0" : /\r?\n/);
  if (records.at(-1) === "") records.pop();
  const samples = records.slice(0, 8).map((line) => line.slice(0, 160));
  return { format: id === "git-show" ? "text" : "records", delimiter: nul ? "nul" : "newline",
    complete: !truncated, recordCount: truncated ? null : records.length, samples,
    omitted: records.length > samples.length || records.some((line) => line.length > 160) };
}
