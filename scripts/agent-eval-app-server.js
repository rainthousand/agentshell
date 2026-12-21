import { spawn, spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createMetadataCollector } from "./agent-eval-metadata.js";

// Deliberately narrow argv grammar. Shell composition and quoted script bodies
// remain unknown rather than turning mentions of tools into treatment evidence.
export function classifyCommand(command) {
  const unknown = { program: "unknown", argsClass: "unknown", agentShell: false, test: false };
  if (typeof command !== "string" || command.length > 4096) return unknown;
  if (!/^[a-zA-Z0-9_./ @:=+-]+$/.test(command)) {
    // shlex parses quoting without executing any agent-supplied text.
    const parsed = spawnSync("python3", ["-c", `import sys,json,shlex,os
def parse(s,depth=0):
 if depth>2: return []
 lex=shlex.shlex(s,posix=True,punctuation_chars=";&|()")
 lex.whitespace_split=True; lex.commenters=""
 t=list(lex)
 if len(t)>=3 and os.path.basename(t[0]) in ('sh','bash','zsh') and t[1] in ('-c','-lc'):
  index=3 if t[2]=='--' else 2
  if len(t)==index+1: return parse(t[index],depth+1)
 groups=[]; current=[]
 for index,token in enumerate(t):
  if token in (';','&&','||','|'):
   if current: groups.append(current); current=[]
  elif token=='&' and index>0 and t[index-1].endswith('>') and index+1<len(t) and t[index+1].isdigit(): current.append(token)
  elif token in ('(',')','&') or '$(' in token or '\\x60' in token: return []
  else: current.append(token)
 if current: groups.append(current)
 return groups
try: print(json.dumps(parse(sys.stdin.read())))
except Exception: print('[]')`], { input: command, encoding: "utf8", timeout: 1000, maxBuffer: 32 * 1024 });
    let groups;
    try { groups = JSON.parse(parsed.stdout); } catch { return unknown; }
    if (!Array.isArray(groups) || !groups.length) return unknown;
    const results = groups.map(classifyArgv);
    return { program: results.length === 1 ? results[0].program : "shell-sequence",
      argsClass: results.some(r => r.test) ? "test" : "other",
      agentShell: results.some(r => r.agentShell), test: results.some(r => r.test) };
  }
  return classifyArgv(command.trim().split(/\s+/));
}

function classifyArgv(tokens) {
  tokens = [...tokens];
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] || "")) tokens.shift();
  if (!tokens.length) return { program: "unknown", argsClass: "unknown", agentShell: false, test: false };
  let [program, ...args] = tokens;
  if (/^\/(?:opt\/homebrew|usr\/bin|usr\/local\/bin)\//.test(program)) program = program.split("/").at(-1);
  if (program === "env") {
    while (args.length) {
      if (["-i", "--ignore-environment"].includes(args[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0])) args.shift();
      else if (["-u", "--unset"].includes(args[0])) args.splice(0, 2);
      else break;
    }
    return args.length ? classifyArgv(args) : { program: "unknown", argsClass: "unknown", agentShell: false, test: false };
  }
  const shell = /^(?:agentshell|(?:\.\/)?(?:tool\/)?bin\/agentshell)$/.test(program);
  const node = program === "node";
  const shellNode = node && /^(?:\.\/)?(?:tool\/)?src\/cli\.js$/.test(args[0] ?? "");
  const sub = shellNode ? args.slice(1) : args;
  const packageArgs = [...args];
  while (packageArgs[0]?.startsWith("-")) {
    const option = packageArgs.shift();
    if (["--prefix", "--dir", "-C", "--loglevel"].includes(option)) packageArgs.shift();
  }
  const test = ((program === "npm" || program === "pnpm" || program === "yarn") &&
    (packageArgs[0] === "test" || (packageArgs[0] === "run" && packageArgs[1] === "test"))) ||
    (node && (args[0] === "--test" || /^(?:\.\/)?(?:scripts\/)?verify(?:\.js|\.mjs|\.cjs)?$/.test(args[0] ?? ""))) ||
    ((shell || shellNode) && sub[0] === "verify" && sub[1] === "test");
  const agentShell = shell || shellNode;
  return { program: agentShell ? "agentshell" : ["npm", "pnpm", "yarn", "node", "echo"].includes(program) ? program : "unknown",
    argsClass: test ? "test" : agentShell ? "agentshell-command" : "other", agentShell, test };
}

// Evaluation-only stdio transport. It is not an AgentShell MCP server.
export function runAppServer(executable, _args, { cwd, prompt, timeoutMs = 120000, runtimeEnvironment = {}, onCommand }) {
  return new Promise(resolve => {
    const started = performance.now();
    const metadata = createMetadataCollector();
    const child = spawn(executable, ["app-server", "--stdio", "-c", "mcp_servers={}", "-c", "sandbox_workspace_write.network_access=false"], {
      cwd, env: { ...process.env, ...runtimeEnvironment }, detached: true, stdio: ["pipe", "pipe", "pipe"]
    });
    const eventTypes = {}, categories = new Set();
    const commandLedger = [], commandIds = new Set();
    let testInvocations = 0, ledgerDropped = 0, state = "initialize", expectedId = 0;
    let successfulTestInvocations = 0, successfulAgentShellTestInvocations = 0;
    let pending = "", bytes = 0, settled = false, ending = false, failure = null;
    let deadline, cleanup, hard, completedCommandItems = 0, agentShellCommandItems = 0;
    let firstEventMs = null, effectiveSettings = null;
    const kill = signal => { try { if (child.pid) process.kill(-child.pid, signal); } catch {} };
    const finish = code => {
      if (settled) return;
      settled = true;
      [deadline, cleanup, hard].forEach(clearTimeout);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); child.unref();
      resolve({ ...metadata.result, actualModel: metadata.result.actualModel,
        completedCommandItems, agentShellCommandItems, testInvocations, commandLedger, ledgerDropped, eventTypes,
        successfulTestInvocations, successfulAgentShellTestInvocations,
        effectiveSettings, firstEventMs, stderrCategories: [...categories],
        exitCode: failure ? (code || 1) : code,
        failure, wallTimeMs: Math.round(performance.now() - started) });
    };
    const stop = reason => {
      if (reason) failure ??= reason;
      if (ending) return;
      ending = true;
      kill("SIGTERM");
      hard = setTimeout(() => {
        kill("SIGKILL");
        hard = setTimeout(() => { failure ??= "cleanup-unconfirmed"; finish(null); }, 1000);
      }, 1000);
    };
    const interrupt = () => stop("interrupted");
    process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
    const send = message => {
      if (settled || child.stdin.destroyed) return;
      metadata.request(message);
      child.stdin.write(JSON.stringify(message) + "\n");
    };
    const accept = message => {
      if (settled || failure) return;
      if (!message || typeof message !== "object" || Array.isArray(message)) { stop("malformed-message"); return; }
      firstEventMs ??= Math.round(performance.now() - started);
      const type = message.method || (message.id !== undefined ? "rpc-response" : "other");
      eventTypes[type] = (eventTypes[type] || 0) + 1;
      if (message.method && message.id !== undefined) {
        // Never approve an unexpected external tool or privileged operation.
        send({ id: message.id, error: { code: -32601, message: "Evaluation client does not support this request" } });
        categories.add("unsupported-server-request");
        return;
      }
      if (message.id !== undefined) {
        if (message.id !== expectedId) { categories.add("unexpected-rpc-response"); return; }
        if (message.error) { categories.add("rpc-error"); stop("rpc-error"); return; }
        const r = message.result;
        if (!r || typeof r !== "object" ||
          (state === "thread" && (!r.thread?.id || typeof r.thread.id !== "string" || typeof r.model !== "string" || !r.model || typeof r.modelProvider !== "string")) ||
          (state === "turn" && (typeof r.turn?.id !== "string" || !r.turn.id))) {
          stop("malformed-rpc-response"); return;
        }
        expectedId = null;
      }
      metadata.accept(message);
      if (message.id === 0 && message.result) {
        state = "thread"; expectedId = 1;
        send({ method: "initialized", params: {} });
        send({ id: 1, method: "thread/start", params: {
          cwd, approvalPolicy: "never", sandbox: "workspace-write", ephemeral: true
        } });
      }
      if (message.id === 1 && message.result) {
        state = "turn"; expectedId = 2;
        const r = message.result;
        effectiveSettings = { model: r.model, modelProvider: r.modelProvider,
          reasoningEffort: r.reasoningEffort ?? null, serviceTier: r.serviceTier ?? null };
        send({ id: 2, method: "turn/start", params: {
          threadId: r.thread.id, input: [{ type: "text", text: prompt, text_elements: [] }]
        } });
      }
      if (message.id === 2 && message.result) state = "running";
      const p = message.params;
      const matched = p?.threadId === metadata.result.threadId && metadata.result.turnId &&
        (p?.turnId ?? p?.turn?.id) === metadata.result.turnId;
      if (message.method === "item/completed" && message.params?.item?.type === "commandExecution") {
        if (!matched || state !== "running") return;
        const item = p.item;
        if (typeof item.id !== "string" || !item.id || commandIds.has(item.id)) return;
        if (commandIds.size >= 10000) { stop("command-limit"); return; }
        commandIds.add(item.id);
        completedCommandItems++;
        const classification = classifyCommand(item.command);
        if (typeof onCommand === "function") {
          try { onCommand(item.command); } catch { categories.add("observer-error"); }
        }
        if (classification.agentShell) agentShellCommandItems++;
        if (classification.test) testInvocations++;
        if (classification.test && item.exitCode === 0 && item.status === "completed") {
          successfulTestInvocations++;
          if (classification.program === "agentshell") successfulAgentShellTestInvocations++;
        }
        if (commandLedger.length < 256) commandLedger.push({ ...classification,
          exitCode: Number.isSafeInteger(item.exitCode) ? item.exitCode : null,
          status: ["completed", "failed", "declined"].includes(item.status) ? item.status : "unknown" });
        else ledgerDropped++;
      }
      if (message.method === "turn/completed") {
        if (!matched || state !== "running") return;
        if (!metadata.result.completed) { stop("turn-incomplete"); return; }
        state = "completed";
        clearTimeout(deadline);
        cleanup = setTimeout(() => {
          child.stdin.end();
          cleanup = setTimeout(() => stop(null), 1000);
        }, 100);
      }
    };
    child.stdin.on("error", () => categories.add("stdin-error"));
    child.stdout.on("data", chunk => {
      if (settled || failure) return;
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) { stop("output-limit"); return; }
      pending += chunk.toString("utf8");
      if (pending.length > 1024 * 1024) { stop("line-limit"); return; }
      let end;
      while ((end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { categories.add("invalid-json"); stop("invalid-json"); break; }
        accept(message);
        if (failure) break;
      }
    });
    child.stderr.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) stop("output-limit");
      const value = chunk.toString().toLowerCase();
      for (const category of ["auth", "timeout", "network", "config", "error", "startup"])
        if (value.includes(category)) categories.add(category);
    });
    child.once("error", () => stop("spawn-failed"));
    child.once("close", code => {
      // The detached group is ours; do not leave inherited-pipe descendants behind.
      kill("SIGKILL");
      if (!metadata.result.completed) failure ??= "premature-eof";
      else if (code !== 0 && !ending) failure ??= "process-exit";
      finish(code);
    });
    deadline = setTimeout(() => stop("deadline"), timeoutMs);
    send({ id: 0, method: "initialize", params: {
      clientInfo: { name: "agentshell_eval", version: "1.0.0" }, capabilities: { experimentalApi: true }
    } });
  });
}
