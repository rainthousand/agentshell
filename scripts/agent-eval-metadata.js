// Verified against the installed 0.179.0-alpha.5.1 app-server JSON schema.
// https://learn.chatgpt.com/docs/app-server
// ThreadStartResponse.model is resolved thread configuration, not provider proof.
const counterNames = {
  input_tokens: "inputTokens", cached_input_tokens: "cachedInputTokens",
  cache_write_input_tokens: "cacheWriteInputTokens", output_tokens: "outputTokens",
  reasoning_output_tokens: "reasoningOutputTokens", total_tokens: "totalTokens",
};
const text = value => typeof value === "string" && value.trim() ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
function counters(value, camel = false) {
  return Object.fromEntries(Object.entries(counterNames).map(([snake, key]) =>
    [snake, count(value?.[camel ? key : snake])]));
}

// Feed only this evaluation's transport messages. No disk, config, or session reads.
// Register outgoing RPCs so unrelated responses cannot masquerade as model evidence.
export function createMetadataCollector({ threadId = null, turnId = null } = {}) {
  const pending = new Map();
  const result = {
    threadId, turnId, requestedModel: null, resolvedModel: null,
    resolvedModelSource: null, modelProvider: null, actualModel: null,
    actualModelSource: null, actualModelScope: null, reroutes: [],
    providerCounters: null, lastProviderCounters: null, usageSource: null,
    usageScope: null, completed: false, invalidJsonLines: 0,
  };
  const matches = p => text(p?.threadId) && p.threadId === result.threadId &&
    text(p?.turnId) && p.turnId === result.turnId;
  return {
    result,
    request(message) {
      if (message?.id === undefined || !["thread/start", "turn/start"].includes(message.method)) return;
      pending.set(message.id, { method: message.method, params: message.params ?? {} });
      if (text(message.params?.model)) result.requestedModel = message.params.model;
    },
    accept(value) {
      let event = value;
      if (typeof value === "string") {
        try { event = JSON.parse(value); } catch { result.invalidJsonLines++; return; }
      }
      if (!event || typeof event !== "object") return;
      const request = pending.get(event.id);
      if (request && (event.result || event.error)) {
        pending.delete(event.id);
        if (event.error) return;
        if (request.method === "thread/start" && text(event.result.thread?.id) && text(event.result.model)) {
          result.threadId = event.result.thread.id;
          result.resolvedModel = event.result.model;
          result.resolvedModelSource = "thread/start.response.model";
          result.modelProvider = text(event.result.modelProvider);
        }
        if (request.method === "turn/start" && request.params.threadId === result.threadId && text(event.result.turn?.id)) {
          result.turnId = event.result.turn.id;
        }
        return;
      }
      const p = event.params;
      if (event.method === "turn/started" && p?.threadId === result.threadId && text(p.turn?.id) && !result.turnId) {
        result.turnId = p.turn.id;
      }
      if (event.method === "model/rerouted" && matches(p) && text(p.fromModel) && text(p.toModel)) {
        result.reroutes.push({ fromModel: p.fromModel, toModel: p.toModel });
        result.actualModel = p.toModel;
        result.actualModelSource = "model/rerouted.params.toModel";
        // A routing observation is not proof all calls in a tool-using turn used one model.
        result.actualModelScope = "latest-rerouted-request";
      }
      if (event.method === "thread/tokenUsage/updated" && matches(p) && p.tokenUsage?.total) {
        result.providerCounters = counters(p.tokenUsage.total, true);
        result.lastProviderCounters = p.tokenUsage.last ? counters(p.tokenUsage.last, true) : null;
        result.usageSource = "thread/tokenUsage/updated.params.tokenUsage.total";
        result.usageScope = "thread-cumulative";
      }
      if (event.method === "turn/completed" && p?.threadId === result.threadId && p.turn?.id === result.turnId) {
        result.completed = p.turn.status === "completed";
      }
      if (event.type === "thread.started" && text(event.thread_id)) result.threadId = event.thread_id;
      if (event.type === "turn.completed") {
        result.completed = true;
        if (event.usage && typeof event.usage === "object") {
          result.providerCounters = counters(event.usage);
          result.usageSource = "turn.completed.usage";
          result.usageScope = "exec-turn";
        }
      }
    },
  };
}
