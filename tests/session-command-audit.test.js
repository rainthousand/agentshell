import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { auditSessions, extractExec, shellArgv, compoundSegments, commandFamily, main } from '../scripts/session-command-audit.js';

test('extracts static strings from custom exec JavaScript without evaluating it', () => {
  const calls = extractExec(`await tools.exec_command({cmd: "rg secret", workdir: '/project'});\ntext(await tools.exec_command({cmd: \`git status\`}));`);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cmd, 'rg secret');
  assert.equal(calls[1].cmd, 'git status');
  assert.equal(extractExec(`tools.exec_command({cmd: 'a' + secret})`)[0].reason, 'dynamic-arguments');
  assert.equal(extractExec('tools.exec_command({cmd: `echo ${secret}`})')[0].reason, 'unsupported-javascript');
  assert.equal(extractExec('tools.exec_command(args)')[0].reason, 'dynamic-arguments');
  assert.equal(extractExec(`tools.exec_command({cmd: 'rg', ...other})`)[0].reason, 'dynamic-arguments');
  assert.equal(extractExec(`tools.exec_command({cmd: 'rg', cmd: dynamic})`)[0].reason, 'dynamic-arguments');
});

test('ignores tool-looking text in comments and strings', () => {
  assert.deepEqual(extractExec(`// tools.exec_command({cmd: 'bad'})\nconst s = "tools.exec_command({cmd: 'bad'})"; /* tools.exec_command(x) */`), []);
  assert.equal(extractExec(`tools.exec_command({"cmd": "cat a\\nb"})`)[0].cmd, 'cat a\nb');
});

test('shell subset rejects programs, expansions, redirects and unclosed strings', () => {
  assert.deepEqual(shellArgv(`git -C '/private path' status`), ['git', '-C', '/private path', 'status']);
  assert.deepEqual(shellArgv(`rg 'literal $value' file`), ['rg', 'literal $value', 'file']);
  for (const cmd of ['cat a | head', 'echo $(touch marker)', 'cat <<EOF\nbody\nEOF', 'cat > out', 'cat "bad', 'X=1 rg x', 'echo `id`']) assert.equal(shellArgv(cmd), null);
});

test('real JSONL shapes, exclusion, anonymity and explicit unknown counts', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-audit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'MUST_NOT_EXIST');
  const tool = (name, input) => ({ type: 'response_item', payload: { type: 'custom_tool_call', name, input } });
  const direct = args => ({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify(args) } });
  const rows = [
    { type: 'session_meta', payload: { cwd: '/other-project' } },
    tool('exec', `tools.exec_command({cmd: "rg SUPER_SECRET /private/business/source"})`),
    tool('functions.exec', `tools.exec_command({cmd: 'UNIQUE_PRIVATE_EXECUTABLE --token=SECRET'})`),
    direct({ cmd: 'cat /secret/path' }),
    tool('exec', `tools.exec_command({cmd: dynamic})`),
    direct({ cmd: `touch ${marker}; echo BAD` }),
    tool('exec', `throw new Error('SECRET'); tools.exec_command({cmd: 'pwd'})`),
    { type: 'response_item', payload: { type: 'function_call_output', output: 'SECRET' } },
    { type: 'turn_context', payload: { cwd: '/excluded/subdir' } },
    direct({ cmd: 'rg hidden' }),
    direct({ cmd: 'ls', workdir: '/elsewhere' }),
  ];
  await fs.writeFile(path.join(dir, 'a.jsonl'), rows.map(x => JSON.stringify({ timestamp: '2026-09-01T00:00:00Z', ...x })).join('\n') + '\n{invalid\nnull\n');
  const report = await auditSessions({ sessionsDir: dir, excludeCwd: '/excluded' });
  assert.equal(report.total, 7);
  assert.equal(report.covered, 4);
  assert.equal(report.uncovered, 1);
  assert.equal(report.unparseable, 2);
  assert.equal(report.excluded, 1);
  assert.equal(report.malformedRecords, 2);
  assert.equal(report.families.find(x => x.family === 'other').count, 1);
  assert.equal(report.total, report.covered + report.uncovered + report.unparseable);
  assert.doesNotMatch(JSON.stringify(report), /SECRET|private|business|other-project|excluded\/|MUST_NOT_EXIST|UNIQUE_PRIVATE_EXECUTABLE/);
  await assert.rejects(fs.access(marker));
  const output = path.join(dir, '..', `${path.basename(dir)}.json`);
  t.after(() => fs.rm(output, { force: true }));
  await main(['--sessions-dir', dir, '--exclude-cwd', '/excluded', '--before', report.snapshot.before, '--output', output]);
  assert.deepEqual(JSON.parse(await fs.readFile(output, 'utf8')), report);
  assert.equal((await fs.stat(output)).mode & 0o777, 0o400);
  await assert.rejects(main(['--sessions-dir', dir, '--output', output]));
  await assert.rejects(main(['--sessions-dir', dir, '--output', path.join(dir, 'overwrite.jsonl')]));
  const alias = `${dir}-alias`;
  await fs.symlink(dir, alias);
  t.after(() => fs.unlink(alias));
  await assert.rejects(main(['--sessions-dir', dir, '--output', path.join(alias, 'overwrite.jsonl')]));
  await assert.rejects(main(['--unknown', 'SECRET']));
});

test('only fixed public families escape the other bucket', () => {
  for (const executable of ['/private/cache/agentshell-darwin-arm64', '/private/agentshell-v1.2.3', 'agentshell-1.2.3+build.4']) assert.equal(commandFamily(executable), 'agentshell');
  for (const executable of ['PRIVATE_TOOL', 'agentshell-private-name', 'agentshellish', '/private/SECRET']) assert.equal(commandFamily(executable), 'other');
  for (const executable of ['cd', 'export', 'true', 'test']) assert.equal(commandFamily(executable), executable);
  assert.equal(commandFamily('env'), 'env');
});

test('compound segmentation is quote-aware and rejects hidden bodies', () => {
  assert.deepEqual(compoundSegments(`cd '/private path' && rg 'a|b' . | head -n 2; pwd\nwc -l file`), [
    ['cd', '/private path'], ['rg', 'a|b', '.'], ['head', '-n', '2'], ['pwd'], ['wc', '-l', 'file'],
  ]);
  assert.deepEqual(compoundSegments('cat file > output; pwd'), [null, ['pwd']]);
  assert.deepEqual(compoundSegments('false || true'), [['false'], ['true']]);
  for (const command of ['cat <<EOF\nSECRET\nEOF\npwd', 'if true; then pwd; fi', 'for x in a; do pwd; done', '(pwd); rg a', 'echo $(pwd); rg a', 'pwd & rg a', 'pwd |', 'pwd;;rg a', 'echo "unterminated', 'echo x # secret\npwd']) assert.equal(compoundSegments(command), null);
  assert.deepEqual(shellArgv('rg "a\\q"'), ['rg', 'a\\q']);
});

test('segments do not change tool counts and cutoff freezes the input cohort', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-audit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const record = cmd => ({ timestamp: '2026-09-01T00:00:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }) } });
  const file = path.join(dir, 'a.jsonl');
  const records = [
    { timestamp: '2026-09-01T00:00:00Z', type: 'session_meta', payload: { cwd: '/external' } },
    record('cd /external && rg SECRET . | head -n 1; pwd'),
    record('cat <<EOF\nBUSINESS_SOURCE\nEOF\npwd'),
    record('/private/agentshell-v1.2.3 status'),
  ];
  await fs.writeFile(file, records.map(r => JSON.stringify(r)).join('\n') + '\n');
  const options = { sessionsDir: dir, before: '2026-09-02T00:00:00Z' };
  const a = await auditSessions(options);
  assert.equal(a.total, 3);
  assert.equal(a.unparseable, 2);
  assert.equal(a.covered, 1);
  assert.equal(a.recognition.versionedOrPlatformLauncher, 1);
  assert.equal(a.segments.total, 5);
  assert.equal(a.segments.eligible, 5);
  assert.equal(a.segments.rejectedTools, 1);
  assert.equal(a.segments.covered, 4);
  assert.equal(a.segments.uncovered, 1);
  assert.equal(a.segments.recognition.commonBuiltin, 1);
  assert.equal(a.segments.families.find(x => x.family === 'cd').count, 1);
  assert.doesNotMatch(JSON.stringify(a), /SECRET|BUSINESS_SOURCE|private|external|v1\.2\.3/);
  await fs.appendFile(file, JSON.stringify({ ...record('pwd'), timestamp: '2026-09-03T00:00:00Z' }) + '\n');
  const b = await auditSessions(options);
  assert.equal(b.afterCutoff, 1);
  assert.deepEqual({ ...b, afterCutoff: 0 }, a);
  await assert.rejects(auditSessions({ ...options, before: 'bad' }));
  const output = path.join(dir, '..', `${path.basename(dir)}.json`);
  t.after(() => fs.rm(output, { force: true }));
  await main(['--sessions-dir', dir, '--before', options.before, '--output', output]);
  assert.deepEqual(JSON.parse(await fs.readFile(output, 'utf8')), b);
});

test('missing cwd is not silently attributed to another project', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-audit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'a.jsonl'), JSON.stringify({ timestamp: '2026-09-01T00:00:00Z', type: 'response_item', payload: { type: 'function_call', name: 'functions.exec_command', arguments: '{"cmd":"pwd"}' } }));
  const r = await auditSessions({ sessionsDir: dir });
  assert.equal(r.unknownCwd, 1);
  assert.equal(r.unparseable, 1);
});

test('injected baseline and current classifiers compare the same cutoff cohort', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-audit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const row = (cmd, timestamp = '2026-09-01T00:00:00Z') => ({ timestamp, type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }) } });
  const file = path.join(dir, 'a.jsonl');
  await fs.writeFile(file, [
    { timestamp: '2026-09-01T00:00:00Z', type: 'session_meta', payload: { cwd: '/external' } },
    row('jq . SECRET'), row('wc -l SECRET; git show'),
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const options = { sessionsDir: dir, before: '2026-09-07T00:00:00Z' };
  const baseline = { coverage: () => ({ supportedReplacement: false }), highNoise: () => null };
  const current = { coverage: argv => ({ supportedReplacement: argv[0] === 'jq', privateField: 'SECRET' }), highNoise: argv => argv[0] === 'wc' ? { id: 'SECRET' } : null };
  const a = await auditSessions({ ...options, classifiers: baseline });
  // A running session grows after the fixed cutoff; it cannot change the cohort.
  await fs.appendFile(file, JSON.stringify(row('jq . NEW_SECRET', '2026-09-08T00:00:00Z')) + '\n');
  const b = await auditSessions({ ...options, classifiers: current });
  assert.equal(a.total, b.total);
  assert.equal(a.unparseable, b.unparseable);
  assert.equal(a.segments.total, b.segments.total);
  assert.equal(a.covered, 0);
  assert.equal(b.covered, 1);
  assert.equal(a.segments.covered, 0);
  assert.equal(b.segments.covered, 2);
  assert.deepEqual(a.families.map(({ family, count }) => ({ family, count })), b.families.map(({ family, count }) => ({ family, count })));
  assert.equal(b.afterCutoff, 1);
  assert.equal(b.snapshot.before, options.before);
  assert.equal(b.snapshot.fingerprints.coverage, null);
  assert.equal(b.snapshot.fingerprints.highNoise, null);
  assert.equal(b.snapshot.classifiers.coverage, 'injected');
  assert.doesNotMatch(JSON.stringify(b), /SECRET/);
  const failed = { ...baseline, coverage: () => { throw Error('SECRET'); } };
  await assert.rejects(auditSessions({ ...options, classifiers: failed }), /^Error: classifier-failed$/);
  await assert.rejects(auditSessions({ ...options, classifiers: { coverage: 42 } }), /invalid-classifiers/);
  await assert.rejects(auditSessions({ ...options, classifiers: { coverage: async () => ({}) } }), /classifier-failed/);
  await assert.rejects(auditSessions({ ...options, classifiers: { coverage: async () => { throw Error('SECRET'); } } }), /classifier-failed/);
  await assert.rejects(auditSessions({ ...options, before: null }), /invalid-cutoff/);
});
