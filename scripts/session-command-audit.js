import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { classifyExternalCommand } from '../src/core/command-coverage.js';
import { classifyHighNoiseCommand } from '../src/core/high-noise-profiles.js';

const FAMILIES = new Set(('agentshell ashell env git rg grep cat sed head tail ls find fd tree du pwd which ps lsof node python python3 bash sh zsh curl wget npm pnpm yarn bun go jq wc echo printf mkdir cp mv rm sort uniq xargs tar unzip docker kubectl terraform make pytest uv pip pip3 cargo rustc java mvn gradle').split(' '));
const BUILTINS = new Set('cd test true false export unset source return exit read type command builtin alias unalias set shift wait jobs kill umask ulimit pushd popd dirs : .'.split(' '));
const CONTROL = new Set('if then else elif fi for while until do done case esac function select in ! time coproc'.split(' '));
const LAUNCHER = /^agentshell-(?:(?:darwin|linux|windows)-(?:arm64|x64|amd64)|v?\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)$/;
const unknown = (reason) => ({ reason });

export function commandFamily(executable) {
  const name = path.basename(executable);
  if (LAUNCHER.test(name)) return 'agentshell';
  if (FAMILIES.has(name) || BUILTINS.has(name)) return name;
  return 'other';
}

// A deliberately small lexer, not a JS interpreter. Unsupported syntax fails closed.
function lex(source) {
  const tokens = [];
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (/\s/.test(c)) { i++; continue; }
    if (source.startsWith('//', i)) { const end = source.indexOf('\n', i); i = end < 0 ? source.length : end; continue; }
    if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); if (end < 0) throw Error(); i = end + 2; continue; }
    if ('\'"`'.includes(c)) {
      const quote = c; let value = ''; let dynamic = false; let closed = false; i++;
      while (i < source.length) {
        let ch = source[i++];
        if (ch === quote) { closed = true; break; }
        if (quote === '`' && ch === '$' && source[i] === '{') dynamic = true;
        if (ch === '\\') {
          if (i >= source.length) throw Error();
          ch = source[i++];
          const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' };
          if (ch === 'u' || ch === 'x') {
            const size = ch === 'u' ? 4 : 2; const hex = source.slice(i, i + size);
            if (!new RegExp(`^[0-9a-fA-F]{${size}}$`).test(hex)) throw Error();
            value += String.fromCharCode(parseInt(hex, 16)); i += size;
          } else if (ch === '\n') { /* line continuation */ }
          else if (ch === '\r') { if (source[i] === '\n') i++; }
          else if (/[1-9]/.test(ch)) throw Error();
          else value += escapes[ch] ?? ch;
        } else value += ch;
      }
      if (!closed || dynamic) throw Error();
      tokens.push({ kind: 'string', value }); continue;
    }
    if (c === '/') throw Error(); // Regex literals and division are outside this subset.
    const id = source.slice(i).match(/^[A-Za-z_$][\w$]*/);
    if (id) { tokens.push({ kind: 'id', value: id[0] }); i += id[0].length; continue; }
    tokens.push({ kind: 'punct', value: c }); i++;
  }
  return tokens;
}

export function extractExec(source) {
  if (typeof source !== 'string') return [unknown('invalid-tool-input')];
  let t; try { t = lex(source); } catch { return [unknown('unsupported-javascript')]; }
  const result = [];
  const is = (i, v) => t[i]?.value === v && t[i]?.kind !== 'string';
  for (let i = 0; i < t.length; i++) {
    if (!(is(i, 'tools') && is(i + 1, '.') && is(i + 2, 'exec_command'))) continue;
    if (!is(i + 3, '(') || !is(i + 4, '{')) { result.push(unknown('dynamic-arguments')); continue; }
    let j = i + 5; let valid = true; const fields = new Map();
    while (j < t.length && !is(j, '}')) {
      const key = t[j++];
      if (!['id', 'string'].includes(key?.kind) || !is(j++, ':')) { valid = false; break; }
      const start = j; let depth = 0;
      while (j < t.length) {
        if (depth === 0 && (is(j, ',') || is(j, '}'))) break;
        if (['(', '[', '{'].some(v => is(j, v))) depth++;
        if ([')', ']', '}'].some(v => is(j, v))) depth--;
        if (depth < 0) break;
        j++;
      }
      if (fields.has(key.value)) valid = false;
      fields.set(key.value, j === start + 1 && t[start].kind === 'string' ? t[start].value : null);
      if (is(j, ',')) j++;
    }
    if (!valid || !is(j, '}') || !is(j + 1, ')') || typeof fields.get('cmd') !== 'string') result.push(unknown('dynamic-arguments'));
    else result.push({ cmd: fields.get('cmd'), workdir: fields.get('workdir'), dynamicCwd: fields.has('workdir') && fields.get('workdir') === null });
  }
  return result;
}

// Count one observation per tool invocation. Never guess the meaning of shell programs.
export function shellArgv(command) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const argv = []; let word = ''; let started = false; let quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") { if (c === quote) quote = ''; else word += c; continue; }
    if (c === '\\') {
      if (i + 1 === command.length || /[\n\r]/.test(command[i + 1])) return null;
      if (quote === '"' && !'$`"\\'.includes(command[i + 1])) word += '\\';
      word += command[++i]; started = true; continue;
    }
    if (c === '$' || c === '`') return null;
    if (quote) { if (c === quote) quote = ''; else word += c; continue; }
    if (c === '"' || c === "'") { quote = c; started = true; continue; }
    if (/[;|&<>\n\r(){}*?\[\]#~]/.test(c)) return null;
    if (/\s/.test(c)) { if (started) argv.push(word); word = ''; started = false; }
    else { word += c; started = true; }
  }
  if (quote) return null;
  if (started) argv.push(word);
  if (!argv.length || /^[A-Za-z_]\w*=/.test(argv[0])) return null;
  return argv;
}

// Only top-level sequence/conditional/pipeline separators are recognized. Reject
// the entire compound when syntax could hide a body or alter the split points.
export function compoundSegments(command) {
  if (typeof command !== 'string') return null;
  let quote = ''; let start = 0; const parts = [];
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") { if (c === quote) quote = ''; continue; }
    if (c === '\\') { if (++i >= command.length) return null; continue; }
    if (c === '$' || c === '`') return null;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (/[(){}#]/.test(c) || command.startsWith('<<', i)) return null;
    if (';|&\n\r'.includes(c)) {
      const part = command.slice(start, i).trim();
      if (!part && c !== '\n' && c !== '\r') return null;
      if (part) parts.push(part);
      if (c === '&' || c === '|') {
        if (command[i + 1] === c) i++;
        else if (c === '&' || command[i + 1] === '&') return null;
      }
      start = i + 1;
    }
  }
  if (quote) return null;
  const last = command.slice(start).trim();
  if (last) parts.push(last);
  else if (/[|&]\s*$/.test(command)) return null;
  if (!parts.length || parts.some(p => CONTROL.has(p.split(/\s/)[0]))) return null;
  return parts.map(part => shellArgv(part));
}

class ClassifierError extends Error {
  constructor() { super('classifier-failed'); }
}

function classification(argv, classifiers) {
  const family = commandFamily(argv[0]);
  const normalized = family === 'agentshell' ? ['agentshell', ...argv.slice(1)] : argv;
  let coverage; let noise;
  try {
    const invoke = callback => {
      const value = callback(Object.freeze([...normalized]));
      if (value && typeof value.then === 'function') {
        // Consume a rejected async result without exposing its original error.
        Promise.resolve(value).catch(() => {});
        throw Error();
      }
      return value;
    };
    coverage = invoke(classifiers.coverage);
    noise = invoke(classifiers.highNoise);
    if (!coverage || typeof coverage !== 'object' ||
        (noise !== null && typeof noise !== 'object')) throw Error();
  } catch { throw new ClassifierError(); }
  return { family, covered: ['agentshell', 'ashell'].includes(family) || coverage.supportedReplacement === true || noise !== null, highNoise: Boolean(noise), launcher: LAUNCHER.test(path.basename(argv[0])), builtin: BUILTINS.has(path.basename(argv[0])) };
}

const recognition = () => ({ versionedOrPlatformLauncher: 0, commonBuiltin: 0, other: 0 });
function addRecognition(counts, value) {
  if (value.launcher) counts.versionedOrPlatformLauncher++;
  if (value.builtin) counts.commonBuiltin++;
  if (value.family === 'other') counts.other++;
}

function addFamily(map, value) {
  const entry = map.get(value.family) || { family: value.family, count: 0, covered: 0, uncovered: 0, highNoise: 0 };
  entry.count++; entry[value.covered ? 'covered' : 'uncovered']++; if (value.highNoise) entry.highNoise++;
  map.set(value.family, entry);
}

const sortedFamilies = map => [...map.values()].sort((a, b) => b.count - a.count || a.family.localeCompare(b.family));
const rates = (covered, uncovered, unparseable) => {
  const total = covered + uncovered + unparseable;
  return Object.fromEntries(Object.entries({ covered, uncovered, unparseable }).map(([key, value]) => [key, total ? Number((value / total * 100).toFixed(2)) : 0]));
};

function within(cwd, excluded) {
  const rel = path.relative(excluded, cwd);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export async function auditSessions({ sessionsDir, excludeCwd = path.dirname(path.dirname(fileURLToPath(import.meta.url))), before = new Date().toISOString(), classifiers = {} }) {
  if (typeof before !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(before) || !Number.isFinite(Date.parse(before))) throw Error('invalid-cutoff');
  if (!classifiers || typeof classifiers !== 'object' || Object.keys(classifiers).some(key => !['coverage', 'highNoise'].includes(key))) throw Error('invalid-classifiers');
  const selected = { coverage: classifyExternalCommand, highNoise: classifyHighNoiseCommand, ...classifiers };
  if (Object.values(selected).some(value => typeof value !== 'function')) throw Error('invalid-classifiers');
  const fingerprints = {};
  for (const [key, file] of Object.entries({ audit: import.meta.url, coverage: new URL('../src/core/command-coverage.js', import.meta.url), highNoise: new URL('../src/core/high-noise-profiles.js', import.meta.url) })) {
    fingerprints[key] = Object.hasOwn(classifiers, key) ? null : crypto.createHash('sha256').update(await fs.promises.readFile(new URL(file))).digest('hex');
  }
  const report = {
    version: 2,
    snapshot: { before, fingerprints, classifiers: { coverage: Object.hasOwn(classifiers, 'coverage') ? 'injected' : 'default', highNoise: Object.hasOwn(classifiers, 'highNoise') ? 'injected' : 'default' } },
    unit: 'tool-invocation-or-unparseable-exec-envelope',
    files: 0, malformedRecords: 0, unreadableFiles: 0, excluded: 0, unknownCwd: 0,
    afterCutoff: 0, missingTimestamp: 0,
    total: 0, covered: 0, uncovered: 0, unparseable: 0,
    recognition: recognition(),
    reasons: {}, families: [],
    segments: { unit: 'syntactic-segment-not-runtime-execution', toolsWithStaticCommand: 0, rejectedTools: 0, total: 0, eligible: 0, covered: 0, uncovered: 0, unparseable: 0, recognition: recognition(), families: [] },
  };
  const families = new Map();
  const segmentFamilies = new Map();
  const fail = reason => { report.total++; report.unparseable++; report.reasons[reason] = (report.reasons[reason] || 0) + 1; };
  async function scan(file) {
    report.files++; let cwd = null;
    const input = fs.createReadStream(file, { encoding: 'utf8' });
    try {
      for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
        if (!line.trim()) continue;
        let r; try { r = JSON.parse(line); } catch { report.malformedRecords++; continue; }
        if (!r || typeof r !== 'object') { report.malformedRecords++; continue; }
        if (before !== null) {
          if (!Number.isFinite(Date.parse(r.timestamp))) { report.missingTimestamp++; continue; }
          if (Date.parse(r.timestamp) > Date.parse(before)) { report.afterCutoff++; continue; }
        }
        if (['session_meta', 'turn_context'].includes(r.type)) { if (typeof r.payload?.cwd === 'string') cwd = r.payload.cwd; continue; }
        const p = r.payload;
        if (r.type !== 'response_item' || !['function_call', 'custom_tool_call'].includes(p?.type)) continue;
        let calls;
        if (['exec', 'functions.exec'].includes(p.name)) calls = extractExec(p.input ?? p.arguments);
        else if (['exec_command', 'functions.exec_command'].includes(p.name)) {
          try { const raw = p.arguments ?? p.input; const a = typeof raw === 'string' ? JSON.parse(raw) : raw;
            calls = typeof a?.cmd === 'string' ? [{ cmd: a.cmd, workdir: a.workdir, dynamicCwd: a.workdir != null && typeof a.workdir !== 'string' }] : [unknown('invalid-tool-input')];
          } catch { calls = [unknown('invalid-tool-input')]; }
        } else continue;
        for (const call of calls) {
          const effective = call.dynamicCwd ? null : call.workdir ? (path.isAbsolute(call.workdir) ? call.workdir : cwd ? path.resolve(cwd, call.workdir) : null) : cwd;
          if (!effective || !path.isAbsolute(effective)) { report.unknownCwd++; fail('unknown-cwd'); continue; }
          if (excludeCwd && within(path.resolve(effective), path.resolve(excludeCwd))) { report.excluded++; continue; }
          if (call.reason) { fail(call.reason); continue; }
          report.segments.toolsWithStaticCommand++;
          const segments = compoundSegments(call.cmd);
          if (segments === null) report.segments.rejectedTools++;
          else for (const segment of segments) {
            report.segments.total++;
            if (!segment) { report.segments.unparseable++; continue; }
            const value = classification(segment, selected);
            report.segments.eligible++;
            report.segments[value.covered ? 'covered' : 'uncovered']++;
            addRecognition(report.segments.recognition, value);
            addFamily(segmentFamilies, value);
          }
          const argv = shellArgv(call.cmd);
          if (!argv) { fail('unsupported-shell'); continue; }
          const value = classification(argv, selected);
          report.total++; report[value.covered ? 'covered' : 'uncovered']++;
          addRecognition(report.recognition, value);
          addFamily(families, value);
        }
      }
    } catch (error) { if (error instanceof ClassifierError) throw error; report.unreadableFiles++; } finally { input.destroy(); }
  }
  async function walk(dir) {
    for (const e of (await fs.promises.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && e.name.endsWith('.jsonl')) await scan(full);
    }
  }
  await walk(sessionsDir);
  report.families = sortedFamilies(families);
  report.rates = rates(report.covered, report.uncovered, report.unparseable);
  report.segments.families = sortedFamilies(segmentFamilies);
  report.segments.rates = rates(report.segments.covered, report.segments.uncovered, report.segments.unparseable);
  return report;
}

export async function main(args = process.argv.slice(2)) {
  const options = { sessionsDir: path.join(os.homedir(), '.codex/sessions/2026/09') }; let output;
  for (let i = 0; i < args.length; i += 2) {
    if (!['--sessions-dir', '--exclude-cwd', '--output', '--before'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--')) throw Error('invalid-options');
    if (args[i] === '--output') output = args[i + 1];
    else options[args[i] === '--sessions-dir' ? 'sessionsDir' : args[i] === '--before' ? 'before' : 'excludeCwd'] = args[i + 1];
  }
  // Do not allow an aggregate destination to overwrite session evidence.
  if (output) {
    const destination = path.join(await fs.promises.realpath(path.dirname(path.resolve(output))), path.basename(output));
    if (within(destination, await fs.promises.realpath(options.sessionsDir)) || fs.existsSync(output)) throw Error('invalid-output');
  }
  const json = `${JSON.stringify(await auditSessions(options), null, 2)}\n`;
  if (output) await fs.promises.writeFile(output, json, { flag: 'wx', mode: 0o400 });
  else process.stdout.write(json);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { process.stderr.write('{"error":"session-audit-failed"}\n'); process.exitCode = 1; });
}
