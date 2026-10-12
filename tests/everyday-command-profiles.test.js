import assert from "node:assert/strict";
import test from "node:test";
import { classifyEverydayCommand as classify, summarizeEverydayOutput as summarize } from "../src/core/everyday-command-profiles.js";

test("curl matches only conservative GET/HEAD requests and preserves argv", () => {
  for (const args of [["-sSf", "https://example.test"], ["-I", "https://example.test"], ["-X", "GET", "https://example.test"], ["--request=HEAD", "--url", "https://example.test"]]) {
    const argv = Object.freeze(["curl", ...args]);
    assert.equal(classify(argv).id, "curl");
    assert.deepEqual(classify(argv).successExitCodes, [0]);
    assert.deepEqual(classify(argv).safeDefaults, []);
    assert.equal(classify(argv).risk.network, true);
  }
  for (const args of [["-X", "POST"], ["-F"], ["-sF"], ["-w", "%output{file}%{http_code}"], ["-d", "x=1"], ["--data", "x"], ["-T", "file"], ["-K", "file"], ["--next"], ["-o", "file"], ["-H", "X-HTTP-Method-Override: DELETE"], ["--request", "DELETE"]]) {
    assert.equal(classify(["curl", ...args, "https://example.test"]), null);
  }
});

test("curl keeps HTTP status separate from process failure and does not infer -f", () => {
  const response = "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\n\r\n{\"token\":\"secret-value\"}";
  for (const exitCode of [0, 22]) {
    const result = summarize("curl", response, { exitCode });
    assert.equal(result.details.httpStatus, 404);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.status, exitCode === 0 ? "passed" : "failed");
    assert.ok(!JSON.stringify(result).includes("secret-value"));
  }
  assert.equal(summarize("curl", "{}\n200", { argv: ["curl", "-w", "\n%{http_code}", "https://example.test"] }).details.httpStatus, 200);
  assert.equal(summarize("curl", "{}").details.httpStatus, null);
  assert.equal(summarize("curl", response, { truncated: true }).details.httpStatus, null);
  assert.equal(summarize("curl", "body\nHTTP/1.1 500 Error\n\n").details.httpStatus, null);
});

test("public profiles match the high-noise contract and never modify argv", () => {
  for (const argv of [["jq", "-e", "."], ["/usr/bin/wc", "-l"], ["git", "show", "HEAD"], ["git", "ls-files", "-z"], ["git", "rev-parse", "--show-toplevel"], ["git", "ls-tree", "HEAD"]]) {
    const original = [...argv];
    const profile = classify(Object.freeze(argv));
    assert.deepEqual(Object.keys(profile).sort(), ["id", "category", "safeDefaults", "successExitCodes", "nativeNextAction", "risk", "family"].sort());
    assert.equal(profile.family, "everyday");
    assert.deepEqual(profile.safeDefaults, []);
    assert.deepEqual(profile.successExitCodes, [0]);
    assert.deepEqual(argv, original);
  }
});

test("git only recognizes explicit read verbs and known options", () => {
  for (const argv of [
    ["git", "commit", "show"], ["git", "reset", "--hard"], ["git", "push"], ["git", "fetch"],
    ["git", "checkout", "show"], ["git", "config", "show"], ["git", "update-index"],
    ["git", "-c", "alias.x=show", "x"], ["git", "--paginate", "show"],
    ["git", "show", "--output=result"], ["git", "show", "--output", "result"],
    ["git", "show", "--ext-diff"], ["git", "show", "--textconv"],
    ["git", "ls-files", "--unknown"], ["git", "rev-parse", "--unknown"],
    ["git", "-C"], ["git", "--unknown", "show"], ["sh", "-c", "git show"],
    [], null, "jq .", ["jq", 123], ["git", "show\0"]
  ]) assert.equal(classify(argv), null, JSON.stringify(argv));
  assert.equal(classify(["git", "-C", "/tmp/repo", "--no-pager", "show", "--stat", "HEAD"]).id, "git-show");
  assert.equal(classify(["git", "--git-dir=.git", "rev-parse", "--verify", "HEAD"]).id, "git-rev-parse");
  assert.equal(classify(["git", "show", "HEAD", "--", "--output=filename"]).id, "git-show");
});

test("jq returns bounded structure without scalar secrets", () => {
  const payload = { password: "password-secret", token: "token-secret", nested: { access_token: "nested-secret" }, numericSecret: 9988776655, items: [true, null, 1] };
  const result = summarize(classify(["jq", "."]), JSON.stringify(payload), { exitCode: 0 });
  assert.equal(result.status, "passed");
  assert.equal(result.details.complete, true);
  assert.equal(result.details.recordCount, 1);
  assert.equal(result.details.samples[0].type, "object");
  for (const secret of ["password-secret", "token-secret", "nested-secret", "9988776655"]) assert.ok(!JSON.stringify(result).includes(secret));
  assert.equal(result.summaryKind, "json-structure");
  assert.deepEqual(result.locations, []);
});

test("jq supports pretty JSON streams, strings with escaped braces, and primitive records", () => {
  const result = summarize("jq", '{\n "a": "}\\\"{"\n}\n[1,2]\n"hello"\ntrue\nnull\n42\n', { exitCode: 0 });
  assert.equal(result.details.recordCount, 6);
  assert.deepEqual(result.details.types, { object: 1, array: 1, string: 1, boolean: 1, null: 1, number: 1 });
  assert.equal(result.details.samples.length, 4);
  assert.equal(result.truncated, true);
  assert.equal(result.details.complete, true);
});

test("jq false and null retain -e exit 1 semantics even with a forged success list", () => {
  for (const output of ["false\n", "null\n"]) {
    const result = summarize({ ...classify(["jq", "-e", "."]), successExitCodes: [0, 1] }, output, { exitCode: 1 });
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, 1);
    assert.equal(result.failures.length, 1);
    assert.equal(result.details.complete, true);
    assert.match(result.mainError, /code 1/);
  }
});

test("jq input truncation never claims valid or complete JSON", () => {
  for (const [output, options] of [
    ['{"ok":true}', { truncated: true }],
    [{ stdout: "null", truncated: true }, {}],
    [JSON.stringify(Array(40000).fill(1)), {}],
    ['{"x":', { truncated: true }]
  ]) {
    const result = summarize("jq", output, { exitCode: 0, ...options });
    assert.equal(result.truncated, true);
    assert.equal(result.details.complete, false);
    assert.equal(result.details.recordCount, null);
    assert.equal(result.details.format, "partial-output");
  }
});

test("jq invalid, mixed and raw output do not masquerade as structured JSON", () => {
  for (const output of ['{"a":1}\nwarning', '{"a":', 'truefalse', '"unterminated', '[1,]']) {
    assert.equal(summarize("jq", output).details.format, "non-json-or-mixed");
  }
  for (const flags of [["-r"], ["-cr"], ["--raw-output0"], ["-j"], ["--arg", "x", "-r", "--raw-output"]]) {
    const result = summarize("jq", "123", { argv: ["jq", ...flags, "."] });
    assert.equal(result.details.format, "raw-output");
    assert.equal(result.details.complete, false);
  }
  assert.equal(summarize("jq", '"ok"', { argv: ["jq", "--arg", "x", "-r", "."] }).details.format, "json");
});

test("separate stdout/stderr and buffers are supported", () => {
  const result = summarize("jq", { stdout: "{}", stderr: "jq: error: broken filter" }, { exitCode: 3 });
  assert.equal(result.details.format, "json");
  assert.equal(result.status, "failed");
  assert.match(result.mainError, /code 3/);
  assert.equal(summarize("jq", Buffer.from("null"), { exitCode: 0 }).details.types.null, 1);
  assert.equal(summarize("jq", "").details.recordCount, 0);
  assert.equal(summarize("jq", "{}").status, "unknown");
  assert.equal(summarize("unknown", "{}"), null);
});

test("failed jq never copies JSON secrets into error diagnostics", () => {
  const result = summarize("jq", { stdout: '{"error":"bad","password":"secret-value"}', stderr: 'jq: error: token="secret-value"' }, { exitCode: 1 });
  assert.equal(result.status, "failed");
  assert.ok(!JSON.stringify(result).includes("secret-value"));
});

test("metadata keys, breadth and depth have fixed bounds", () => {
  const object = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${i}${"k".repeat(300)}`, { a: { b: { c: "secret" } } }]));
  const result = summarize("jq", JSON.stringify(object));
  assert.equal(result.details.samples[0].fields.length, 8);
  assert.ok(result.details.samples[0].fields.every((field) => field.name.length <= 80));
  assert.equal(result.truncated, true);
  assert.ok(JSON.stringify(result).length < 5000);
  const deep = "[".repeat(10000) + "0" + "]".repeat(10000);
  assert.doesNotThrow(() => summarize("jq", deep));
});

test("small counts and git results explicitly provide no compression benefit", () => {
  const wc = summarize("wc", "  12 34 56 file name.txt\n", { exitCode: 0 });
  assert.deepEqual(wc.details.rows, [{ counts: ["12", "34", "56"], name: "file name.txt" }]);
  assert.equal(wc.details.compressionBenefit, "none-small-output");
  const largeInteger = summarize("wc", "9007199254740993\n");
  assert.equal(largeInteger.details.rows[0].counts[0], "9007199254740993");
  assert.equal(summarize("git-rev-parse", "abcdef\n").details.compressionBenefit, "none-small-output");
  assert.equal(summarize("wc", "wc: missing file", { exitCode: 1 }).status, "failed");
  assert.equal(summarize("wc", "12 file", { truncated: true }).details.complete, false);
});

test("git NUL records preserve embedded newlines and keep bounded samples", () => {
  const result = summarize("git-ls-files", "a\nb\0c\0", { exitCode: 0, argv: ["git", "ls-files", "-z"] });
  assert.equal(result.details.recordCount, 2);
  assert.deepEqual(result.details.samples, ["a\nb", "c"]);
  const large = summarize("git-show", ("x".repeat(500) + "\n").repeat(100));
  assert.equal(large.details.samples.length, 8);
  assert.ok(large.details.samples.every((sample) => sample.length <= 160));
  assert.equal(large.truncated, true);
  assert.equal(large.details.compressionBenefit, "smaller-summary");
  assert.equal(summarize("git-show", "partial", { truncated: true }).details.recordCount, null);
});
test("summary detail fields stay within the shared protocol budget", () => {
  for (const [id, text] of [["jq", '[{"value":false}]'], ["wc", "1 2 3 file"], ["git-show", "commit abc"], ["curl", "HTTP/1.1 200 OK\r\n\r\n{}"]]) {
    const result = summarize(id, text, { exitCode: 0 });
    assert.ok(Object.keys(result.details).length <= 8, id);
  }
});

test("summary-only size comparisons include their final benefit label", () => {
  for (let bytes = 513; bytes <= 2400; bytes += 1) {
    const stdout = "x".repeat(bytes);
    const result = summarize("git-show", stdout, { exitCode: 0 });
    if (result.details.compressionBenefit === "smaller-summary") {
      assert.ok(Buffer.byteLength(JSON.stringify(result)) < Buffer.byteLength(stdout));
    }
  }
});
