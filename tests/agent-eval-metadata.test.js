import test from "node:test";
import assert from "node:assert/strict";
import { createMetadataCollector } from "../scripts/agent-eval-metadata.js";

function started() {
  const c = createMetadataCollector();
  c.request({ id: 1, method: "thread/start", params: {} });
  c.accept({ id: 1, result: { thread: { id: "synthetic-thread" }, model: "synthetic-resolved", modelProvider: "synthetic-provider" } });
  c.request({ id: 2, method: "turn/start", params: { threadId: "synthetic-thread" } });
  c.accept({ id: 2, result: { turn: { id: "synthetic-turn" } } });
  return c;
}
const params = { threadId: "synthetic-thread", turnId: "synthetic-turn" };
const usage = { inputTokens: 100, cachedInputTokens: 80, outputTokens: 10, reasoningOutputTokens: 4, totalTokens: 110 };

test("server-resolved thread model is separate from requested and actual model", () => {
  const c = started();
  assert.equal(c.result.requestedModel, null);
  assert.equal(c.result.resolvedModel, "synthetic-resolved");
  assert.equal(c.result.resolvedModelSource, "thread/start.response.model");
  assert.equal(c.result.actualModel, null);
  assert.equal(c.result.modelProvider, "synthetic-provider");
});

test("unmatched RPC responses, catalogs and arbitrary model fields are not evidence", () => {
  const c = createMetadataCollector();
  for (const event of [{ id: 42, result: { model: "fake", thread: { id: "fake" } } },
    { type: "thread.started", model: "fake" }, { model: "fake", isDefault: true }, null]) c.accept(event);
  c.accept("invalid");
  assert.equal(c.result.resolvedModel, null);
  assert.equal(c.result.actualModel, null);
  assert.equal(c.result.invalidJsonLines, 1);
});

test("requested model and errors never become resolved model", () => {
  const c = createMetadataCollector();
  c.request({ id: 1, method: "thread/start", params: { model: "synthetic-request" } });
  c.accept({ id: 1, error: { code: -1 } });
  assert.equal(c.result.requestedModel, "synthetic-request");
  assert.equal(c.result.resolvedModel, null);
});

test("usage snapshots replace, not sum; last is not thread total; absent counters stay unknown", () => {
  const c = started();
  const event = { method: "thread/tokenUsage/updated", params: { ...params, tokenUsage: { total: usage, last: { ...usage, inputTokens: 20 } } } };
  c.accept(event); c.accept(JSON.stringify(event));
  assert.equal(c.result.providerCounters.input_tokens, 100);
  assert.equal(c.result.lastProviderCounters.input_tokens, 20);
  assert.equal(c.result.providerCounters.cached_input_tokens, 80);
  assert.equal(c.result.providerCounters.reasoning_output_tokens, 4);
  assert.equal(c.result.providerCounters.cache_write_input_tokens, null);
  assert.equal(c.result.usageScope, "thread-cumulative");
});

test("foreign thread/turn notifications do not supply usage or actual model", () => {
  const c = started();
  for (const other of [{ ...params, threadId: "other" }, { ...params, turnId: "other" }]) {
    c.accept({ method: "thread/tokenUsage/updated", params: { ...other, tokenUsage: { total: usage } } });
    c.accept({ method: "model/rerouted", params: { ...other, fromModel: "a", toModel: "b" } });
  }
  assert.equal(c.result.providerCounters, null);
  assert.equal(c.result.actualModel, null);
});

test("documented reroute establishes only latest routed request, not whole turn model", () => {
  const c = started();
  c.accept({ method: "model/rerouted", params: { ...params, fromModel: "synthetic-resolved", toModel: "synthetic-route" } });
  assert.equal(c.result.actualModel, "synthetic-route");
  assert.equal(c.result.actualModelScope, "latest-rerouted-request");
  assert.equal(c.result.resolvedModel, "synthetic-resolved");
});

test("CLI completion usage remains supported without inventing actual model", () => {
  const c = createMetadataCollector();
  c.accept({ type: "turn.completed", model: "untrusted", usage: { input_tokens: 100, cached_input_tokens: 70, output_tokens: 0, reasoning_output_tokens: -1, cache_write_input_tokens: Number.MAX_SAFE_INTEGER + 1 } });
  assert.equal(c.result.providerCounters.input_tokens, 100);
  assert.equal(c.result.providerCounters.output_tokens, 0);
  assert.equal(c.result.providerCounters.reasoning_output_tokens, null);
  assert.equal(c.result.providerCounters.cache_write_input_tokens, null);
  assert.equal(c.result.actualModel, null);
  assert.equal(c.result.usageScope, "exec-turn");
  assert.equal(c.result.completed, true);
});

test("failed turns are not completed and completion does not erase earlier usage", () => {
  const c = started();
  c.accept({ method: "thread/tokenUsage/updated", params: { ...params, tokenUsage: { total: usage } } });
  c.accept({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "failed" } } });
  assert.equal(c.result.completed, false);
  assert.equal(c.result.providerCounters.input_tokens, 100);
});
