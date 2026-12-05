// Unit tests for the provider modules: request builders, response parsers,
// and provider selection. The response fixtures are SIMULATED. They were
// written from each vendor's public API reference, not recorded from a live
// call, and no test here touches the network.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as anthropic from "../bin/providers/anthropic.mjs";
import * as gemini from "../bin/providers/gemini.mjs";
import * as openai from "../bin/providers/openai.mjs";
import * as responses from "../bin/providers/openai-responses.mjs";
import {
  GENERIC_KEY_ENV, PROVIDERS, PROVIDER_NAMES, ProviderError, checkBaseUrl, isLoopback, keyNames, providerHelpLines,
  requireApiKey, resolveApiKey, resolveProvider,
} from "../bin/providers/index.mjs";
import { isQuotaError, parseRetryAfter, postJson } from "../bin/providers/shared.mjs";

const base = {
  model: "simulated-model",
  system: "SYSTEM",
  user: "USER",
  toolDescription: "Emit Spanish translations keyed by the exact input dotted keys.",
  apiKey: "simulated-key",
};
const schema = { type: "object", additionalProperties: { type: "string" } };

describe("anthropic", () => {
  test("builds the Messages request with forced tool use", () => {
    const request = anthropic.buildRequest({ ...base, baseUrl: "https://api.anthropic.com", maxOutputTokens: 8192, temperature: 0 });
    assert.equal(request.url, "https://api.anthropic.com/v1/messages");
    assert.deepEqual(request.headers, {
      "content-type": "application/json", "x-api-key": "simulated-key", "anthropic-version": "2023-06-01",
    });
    assert.equal(JSON.stringify(request.body), JSON.stringify({
      model: "simulated-model",
      max_tokens: 8192,
      temperature: 0,
      system: "SYSTEM",
      messages: [{ role: "user", content: "USER" }],
      tools: [{ name: "emit_translations", description: base.toolDescription, input_schema: schema }],
      tool_choice: { type: "tool", name: "emit_translations" },
    }));
  });

  test("a gateway base URL keeps the /v1/messages path and null temperature is left out", () => {
    const request = anthropic.buildRequest({ ...base, baseUrl: "https://gateway.example/anthropic/", maxOutputTokens: 100, temperature: null });
    assert.equal(request.url, "https://gateway.example/anthropic/v1/messages");
    assert.equal("temperature" in request.body, false);
  });

  test("parses tool_use input, usage and the max_tokens stop reason", () => {
    const parsed = anthropic.parseResponse({
      content: [{ type: "text", text: "ok" }, { type: "tool_use", name: "emit_translations", input: { a: "A" } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 80, output_tokens: 20 },
    });
    assert.deepEqual(parsed.translations, { a: "A" });
    assert.deepEqual(parsed.usage, { input_tokens: 80, output_tokens: 20 });
    assert.equal(parsed.truncated, false);
    assert.equal(anthropic.parseResponse({ content: [], stop_reason: "max_tokens" }).truncated, true);
    assert.equal(anthropic.parseResponse({ content: [] }).translations, null);
    assert.equal(anthropic.parseResponse({ content: [{ type: "tool_use", name: "emit_translations", input: ["a"] }] }).translations, null);
    assert.equal(anthropic.parseResponse({ content: [{ type: "tool_use", name: "other", input: {} }] }).translations, null);
  });
});

describe("openai-compatible", () => {
  test("builds a Chat Completions request with a forced function call", () => {
    const request = openai.buildRequest({ ...base, baseUrl: "https://api.example.com/v1/", temperature: 0 });
    assert.equal(request.url, "https://api.example.com/v1/chat/completions");
    assert.deepEqual(request.headers, { "content-type": "application/json", authorization: "Bearer simulated-key" });
    assert.deepEqual(request.body, {
      model: "simulated-model",
      messages: [{ role: "system", content: "SYSTEM" }, { role: "user", content: "USER" }],
      tools: [{ type: "function", function: { name: "emit_translations", description: base.toolDescription, parameters: schema } }],
      tool_choice: { type: "function", function: { name: "emit_translations" } },
      temperature: 0,
    });
  });

  test("the token limit uses the preset's parameter name and is absent unless set", () => {
    const build = (extra) => openai.buildRequest({ ...base, baseUrl: "https://x.example/v1", ...extra }).body;
    assert.equal("max_tokens" in build({}), false);
    assert.equal("max_completion_tokens" in build({}), false);
    assert.equal(build({ maxOutputTokens: 4096 }).max_tokens, 4096);
    const renamed = build({ maxOutputTokens: 4096, options: { maxTokensParam: "max_completion_tokens" } });
    assert.equal(renamed.max_completion_tokens, 4096);
    assert.equal("max_tokens" in renamed, false);
    assert.equal("temperature" in build({ temperature: null }), false);
  });

  test("a keyless endpoint gets no authorization header and can skip tool_choice", () => {
    const request = openai.buildRequest({ ...base, apiKey: "", baseUrl: "http://localhost:11434/v1", options: { forceToolChoice: false } });
    assert.deepEqual(request.headers, { "content-type": "application/json" });
    assert.equal("tool_choice" in request.body, false);
    assert.equal(request.body.tools[0].function.name, "emit_translations");
  });

  // Simulated from the Chat Completions response object reference.
  const reply = (args, finish_reason = "tool_calls") => ({
    id: "chatcmpl-simulated",
    object: "chat.completion",
    choices: [{
      index: 0,
      finish_reason,
      message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "emit_translations", arguments: args } }] },
    }],
    usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
  });

  test("parses the arguments string, usage and finish reason", () => {
    const parsed = openai.parseResponse(reply('{"a.b":"A \\"quoted\\" word"}'));
    assert.deepEqual(parsed.translations, { "a.b": 'A "quoted" word' });
    assert.deepEqual(parsed.usage, { input_tokens: 80, output_tokens: 20 });
    assert.equal(parsed.truncated, false);
  });

  test("accepts arguments already parsed into an object", () => {
    assert.deepEqual(openai.parseResponse(reply({ a: "A" })).translations, { a: "A" });
  });

  test("invalid JSON, non-objects, other functions and prose all yield null", () => {
    for (const args of ['{"a":"A', "not json", '["a"]', '"a"', "null", "42", ["a"], null, undefined]) {
      assert.equal(openai.parseResponse(reply(args)).translations, null, String(args));
    }
    const other = reply('{"a":"A"}');
    other.choices[0].message.tool_calls[0].function.name = "something_else";
    assert.equal(openai.parseResponse(other).translations, null);
    const prose = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: '{"a":"A"}' } }] };
    assert.equal(openai.parseResponse(prose).translations, null);
    assert.equal(openai.parseResponse({}).translations, null);
    assert.deepEqual(openai.parseResponse({}).usage, { input_tokens: 0, output_tokens: 0 });
  });

  test("length and model_length mean truncated", () => {
    assert.equal(openai.parseResponse(reply('{"a":"A', "length")).truncated, true);
    assert.equal(openai.parseResponse(reply('{"a":"A"}', "model_length")).truncated, true);
    assert.equal(openai.parseResponse(reply('{"a":"A"}', "stop")).truncated, false);
  });
});

describe("gemini", () => {
  test("builds a generateContent request with function calling forced to one function", () => {
    const request = gemini.buildRequest({ ...base, model: "models/simulated-model", baseUrl: "https://generativelanguage.googleapis.com/v1beta", temperature: 0 });
    assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/models/simulated-model:generateContent");
    assert.deepEqual(request.headers, { "content-type": "application/json", "x-goog-api-key": "simulated-key" });
    assert.equal(request.url.includes("simulated-key"), false);
    assert.deepEqual(request.body, {
      systemInstruction: { parts: [{ text: "SYSTEM" }] },
      contents: [{ role: "user", parts: [{ text: "USER" }] }],
      tools: [{ functionDeclarations: [{ name: "emit_translations", description: base.toolDescription, parametersJsonSchema: schema }] }],
      toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["emit_translations"] } },
      generationConfig: { temperature: 0 },
    });
  });

  test("the output limit is maxOutputTokens and generationConfig is omitted when empty", () => {
    const build = (extra) => gemini.buildRequest({ ...base, baseUrl: "https://g.example/v1beta", ...extra }).body;
    assert.deepEqual(build({ maxOutputTokens: 4096, temperature: 0 }).generationConfig, { temperature: 0, maxOutputTokens: 4096 });
    assert.equal("generationConfig" in build({ temperature: null }), false);
  });

  // Simulated from the GenerateContentResponse reference.
  const reply = (parts, finishReason = "STOP") => ({
    candidates: [{ index: 0, finishReason, content: { role: "model", parts } }],
    usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 15, thoughtsTokenCount: 5, totalTokenCount: 100 },
    modelVersion: "simulated-model",
  });

  test("parses functionCall args and counts thinking tokens as output", () => {
    const parsed = gemini.parseResponse(reply([
      { text: "thinking", thought: true },
      { functionCall: { name: "emit_translations", args: { "a.b": "A" } } },
    ]));
    assert.deepEqual(parsed.translations, { "a.b": "A" });
    assert.deepEqual(parsed.usage, { input_tokens: 80, output_tokens: 20 });
    assert.equal(parsed.truncated, false);
  });

  test("text parts, other functions, bad args and blocked prompts yield null", () => {
    assert.equal(gemini.parseResponse(reply([{ text: '{"a":"A"}' }])).translations, null);
    assert.equal(gemini.parseResponse(reply([{ functionCall: { name: "other", args: { a: "A" } } }])).translations, null);
    assert.equal(gemini.parseResponse(reply([{ functionCall: { name: "emit_translations", args: ["a"] } }])).translations, null);
    assert.equal(gemini.parseResponse(reply([{ functionCall: { name: "emit_translations" } }])).translations, null);
    const blocked = gemini.parseResponse({ promptFeedback: { blockReason: "SAFETY" } });
    assert.equal(blocked.translations, null);
    assert.match(blocked.raw, /SAFETY/);
  });

  test("MAX_TOKENS and CONTINUATION mean truncated", () => {
    assert.equal(gemini.parseResponse(reply([], "MAX_TOKENS")).truncated, true);
    assert.equal(gemini.parseResponse(reply([], "CONTINUATION")).truncated, true);
    assert.equal(gemini.parseResponse(reply([], "MALFORMED_FUNCTION_CALL")).truncated, false);
  });

  test("reads a retry delay from a google.rpc.RetryInfo detail", () => {
    const body = JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" }] } });
    assert.equal(gemini.retryDelayFromBody(body), 34);
    assert.equal(gemini.retryDelayFromBody("not json"), null);
    assert.equal(gemini.retryDelayFromBody("{}"), null);
  });
});

describe("postJson", () => {
  test("throws a ProviderError with status, retry hint and body", async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = async () => new Response("slow down", { status: 429, headers: { "retry-after": "7" } });
    await assert.rejects(postJson({ url: "https://x.example", headers: {}, body: {} }), (error) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterHeader, "7");
      assert.equal(error.retryAfterBodySec, null);
      assert.equal(error.body, "slow down");
      return true;
    });
    globalThis.fetch = async () => new Response("nope", { status: 500 });
    await assert.rejects(postJson({ url: "https://x.example", headers: {}, body: {} }), (error) =>
      error.status === 500 && error.retryAfterHeader === null);
  });
});

describe("provider selection", () => {
  test("defaults to Anthropic with its default model and endpoint", () => {
    const provider = resolveProvider({ env: {} });
    assert.equal(provider.name, "anthropic");
    assert.equal(provider.model, "claude-haiku-4-5");
    assert.equal(provider.baseUrl, "https://api.anthropic.com");
    assert.equal(provider.maxOutputTokens, 8192);
    assert.equal(provider.temperature, 0);
  });

  test("flag beats config beats environment", () => {
    const env = { AUTOGLOT_PROVIDER: "groq", AUTOGLOT_MODEL: "env-model", AUTOGLOT_BASE_URL: "https://env.example/v1" };
    const config = { provider: "mistral", model: "config-model", baseUrl: "https://config.example/v1" };
    const args = { provider: "deepseek", model: "flag-model", "base-url": "https://flag.example/v1" };
    assert.deepEqual(pickFields(resolveProvider({ env })), ["groq", "env-model", "https://env.example/v1"]);
    assert.deepEqual(pickFields(resolveProvider({ config, env })), ["mistral", "config-model", "https://config.example/v1"]);
    assert.deepEqual(pickFields(resolveProvider({ args, config, env })), ["deepseek", "flag-model", "https://flag.example/v1"]);
    assert.deepEqual(pickFields(resolveProvider({ args: { provider: "" }, config, env: {} })), ["mistral", "config-model", "https://config.example/v1"]);
  });

  test("rejects unknown providers, missing models, missing or invalid base URLs and bad limits", () => {
    assert.throws(() => resolveProvider({ args: { provider: "nope" }, env: {} }), /Unknown provider 'nope'\. Known: anthropic, openai, gemini/);
    assert.throws(() => resolveProvider({ args: { provider: "constructor", model: "m" }, env: {} }), /Unknown provider/);
    assert.throws(() => resolveProvider({ args: { provider: "openai" }, env: {} }), /Provider 'openai' needs a model.*--model=<model-id>/);
    assert.throws(() => resolveProvider({ args: { provider: "openai-compatible", model: "m" }, env: {} }), /needs a base URL.*--base-url=<url>/);
    assert.throws(() => resolveProvider({ args: { "base-url": "ftp://x" }, env: {} }), /Invalid base URL/);
    assert.throws(() => resolveProvider({ args: { "base-url": "api.example.com" }, env: {} }), /Invalid base URL/);
    assert.throws(() => resolveProvider({ args: { model: true }, env: {} }), /--model needs a value/);
    assert.throws(() => resolveProvider({ args: { "max-output-tokens": "0" }, env: {} }), /--max-output-tokens must be a positive integer/);
    assert.throws(() => resolveProvider({ config: { maxOutputTokens: "many" }, env: {} }), /"maxOutputTokens" must be a positive integer/);
    assert.throws(() => resolveProvider({ config: { temperature: "0" }, env: {} }), /"temperature" must be/);
  });

  test("only Anthropic sends a token limit by default; config can set or clear the optional parameters", () => {
    for (const name of PROVIDER_NAMES.filter((n) => n !== "anthropic")) {
      const provider = resolveProvider({ args: { provider: name, model: "m", "base-url": "https://x.example/v1" }, env: {} });
      assert.equal(provider.maxOutputTokens, null, name);
    }
    const tuned = resolveProvider({ args: { provider: "openai", model: "m", "max-output-tokens": "4096" }, config: { temperature: 0.2 }, env: {} });
    assert.equal(tuned.maxOutputTokens, 4096);
    assert.equal(tuned.temperature, 0.2);
    assert.equal(resolveProvider({ config: { temperature: null, maxOutputTokens: 16000 }, env: {} }).temperature, null);
    assert.equal(resolveProvider({ config: { maxOutputTokens: 16000 }, env: {} }).maxOutputTokens, 16000);
  });

  test("every preset has the fields the CLI relies on", () => {
    for (const [name, def] of Object.entries(PROVIDERS)) {
      assert.ok(["anthropic", "openai", "openai-responses", "gemini"].includes(def.api), name);
      assert.ok(Array.isArray(def.keyEnv), name);
      assert.equal(typeof def.keyRequired, "boolean", name);
      if (def.keyRequired) assert.ok(def.keyEnv.length > 0, name);
      if (name !== "openai-compatible") assert.match(def.baseUrl, /^https?:\/\/[^/]+/, name);
      if (name !== "anthropic") assert.equal(def.defaultModel, undefined, name);
    }
    assert.equal(PROVIDERS["openai-compatible"].baseUrl, null);
  });

  test("AUTOGLOT_API_KEY wins, then the vendor variable; blank values are ignored", () => {
    const def = PROVIDERS.openai;
    assert.deepEqual(resolveApiKey(def, { OPENAI_API_KEY: "vendor", [GENERIC_KEY_ENV]: "generic" }), { key: "generic", source: GENERIC_KEY_ENV });
    assert.deepEqual(resolveApiKey(def, { OPENAI_API_KEY: " vendor ", [GENERIC_KEY_ENV]: "  " }), { key: "vendor", source: "OPENAI_API_KEY" });
    assert.deepEqual(resolveApiKey(def, { ANTHROPIC_API_KEY: "other-vendor" }), { key: "", source: null });
    assert.deepEqual(resolveApiKey(PROVIDERS["openai-compatible"], { OPENAI_API_KEY: "vendor" }), { key: "", source: null });
    assert.deepEqual(resolveApiKey(PROVIDERS.ollama, { OPENAI_API_KEY: "vendor" }), { key: "", source: null });
  });

  test("Gemini accepts GEMINI_API_KEY or GOOGLE_API_KEY, and GOOGLE_API_KEY wins when both are set", () => {
    const def = PROVIDERS.gemini;
    assert.equal(resolveApiKey(def, { GEMINI_API_KEY: "gemini" }).key, "gemini");
    assert.equal(resolveApiKey(def, { GOOGLE_API_KEY: "google" }).key, "google");
    assert.equal(resolveApiKey(def, { GEMINI_API_KEY: "gemini", GOOGLE_API_KEY: "google" }).key, "google");
    assert.deepEqual(keyNames(def), ["GEMINI_API_KEY", "GOOGLE_API_KEY", GENERIC_KEY_ENV]);
  });

  test("help lists every provider with its key variable", () => {
    const help = providerHelpLines().join("\n");
    for (const name of PROVIDER_NAMES) assert.match(help, new RegExp(`^  ${name}\\s`, "m"));
    assert.match(help, /anthropic\s+ANTHROPIC_API_KEY, default/);
    assert.match(help, /openai-compatible\s+AUTOGLOT_API_KEY \(optional\), needs --base-url/);
    assert.match(help, /ollama\s+AUTOGLOT_API_KEY \(optional\)/);
  });
});

function pickFields(provider) {
  return [provider.name, provider.model, provider.baseUrl];
}

// --- Added with the review fixes -------------------------------------------

describe("anthropic base URL", () => {
  test("the API root and a root ending in /v1 both end at /v1/messages", () => {
    for (const baseUrl of ["https://gw.example", "https://gw.example/", "https://gw.example/v1", "https://gw.example/v1/"]) {
      assert.equal(anthropic.buildRequest({ ...base, baseUrl, maxOutputTokens: 1 }).url, "https://gw.example/v1/messages");
    }
    assert.equal(anthropic.buildRequest({ ...base, baseUrl: "https://gw.example/anthropic/v1", maxOutputTokens: 1 }).url, "https://gw.example/anthropic/v1/messages");
  });
});

describe("openai responses", () => {
  test("builds a Responses request with a forced, non-strict function and no server-side storage", () => {
    const request = responses.buildRequest({ ...base, baseUrl: "https://api.openai.com/v1/" });
    assert.equal(request.url, "https://api.openai.com/v1/responses");
    assert.deepEqual(request.headers, { "content-type": "application/json", authorization: "Bearer simulated-key" });
    assert.deepEqual(request.body, {
      model: "simulated-model",
      instructions: "SYSTEM",
      input: "USER",
      tools: [{ type: "function", name: "emit_translations", description: base.toolDescription, parameters: schema, strict: false }],
      tool_choice: { type: "function", name: "emit_translations" },
      parallel_tool_calls: false,
      store: false,
    });
  });

  test("optional parameters: max_output_tokens, temperature, and no strict field for xAI", () => {
    const body = responses.buildRequest({ ...base, baseUrl: "https://api.x.ai/v1", maxOutputTokens: 4096, temperature: 0, options: { strictField: false } }).body;
    assert.equal(body.max_output_tokens, 4096);
    assert.equal(body.temperature, 0);
    assert.equal("strict" in body.tools[0], false);
  });

  // Simulated from the Responses API reference and function-calling guide.
  const item = (args) => ({ id: "fc_1", type: "function_call", call_id: "call_1", name: "emit_translations", arguments: args });
  const reply = (output, extra = {}) => ({ id: "resp_1", object: "response", status: "completed", error: null, incomplete_details: null, output, usage: { input_tokens: 80, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 100 }, ...extra });

  test("parses the function_call item, usage and status", () => {
    const parsed = responses.parseResponse(reply([{ type: "reasoning", summary: [] }, item('{"a.b":"A"}')]));
    assert.deepEqual(parsed.translations, { "a.b": "A" });
    assert.deepEqual(parsed.usage, { input_tokens: 80, output_tokens: 20 });
    assert.equal(parsed.truncated, false);
    assert.equal(parsed.failure, undefined);
  });

  test("invalid arguments, other functions and plain text yield null", () => {
    for (const args of ['{"a":"A', '["a"]', "null", 42, undefined]) assert.equal(responses.parseResponse(reply([item(args)])).translations, null);
    assert.equal(responses.parseResponse(reply([{ ...item('{"a":"A"}'), name: "other" }])).translations, null);
    assert.equal(responses.parseResponse(reply([{ type: "message", content: [{ type: "output_text", text: '{"a":"A"}' }] }])).translations, null);
    assert.equal(responses.parseResponse({}).translations, null);
  });

  test("an incomplete response is truncated; a refusal, content filter, error or failed status is a failure", () => {
    assert.equal(responses.parseResponse(reply([item('{"a":"A')], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })).truncated, true);
    const filtered = responses.parseResponse(reply([], { status: "incomplete", incomplete_details: { reason: "content_filter" } }));
    assert.equal(filtered.truncated, false);
    assert.match(filtered.failure, /content filter/);
    assert.match(responses.parseResponse(reply([{ type: "message", content: [{ type: "refusal", refusal: "no" }] }])).failure, /refused the request: no/);
    assert.match(responses.parseResponse(reply([], { status: "failed", error: { code: "server_error", message: "boom" } })).failure, /returned an error: boom/);
    assert.match(responses.parseResponse(reply([], { status: "failed" })).failure, /failed/);
    // Any other reason is reported as itself, never as an output-limit truncation.
    for (const reason of ["max_messages", "steered", "something_new", undefined]) {
      const other = responses.parseResponse(reply([item('{"a":"A')], { status: "incomplete", incomplete_details: reason ? { reason } : null }));
      assert.equal(other.truncated, false, String(reason));
      assert.match(other.failure, new RegExp(`returned an incomplete response \\(${reason ?? "no reason given"}\\)`));
    }
  });
});

describe("failures inside a 200 reply", () => {
  test("chat completions: top-level error, finish_reason error, refusal and content filter", () => {
    assert.match(openai.parseResponse({ error: { code: 502, message: "upstream down" } }).failure, /returned an error: upstream down/);
    assert.match(openai.parseResponse({ choices: [{ finish_reason: "error", error: { message: "mid-stream" }, message: {} }] }).failure, /returned an error: mid-stream/);
    assert.match(openai.parseResponse({ choices: [{ finish_reason: "stop", message: { refusal: "cannot help" } }] }).failure, /refused the request: cannot help/);
    assert.match(openai.parseResponse({ choices: [{ finish_reason: "content_filter", message: {} }] }).failure, /content filter/);
    assert.equal(openai.parseResponse({ choices: [{ finish_reason: "stop", message: { refusal: null, content: "hi" } }] }).failure, undefined);
  });

  test("gemini: a blocked prompt or an empty candidate list", () => {
    assert.match(gemini.parseResponse({ promptFeedback: { blockReason: "SAFETY" } }).failure, /blocked the prompt \(SAFETY\)/);
    assert.match(gemini.parseResponse({ candidates: [] }).failure, /returned no candidates/);
    // A malformed call is the model's slip and keeps the single retry.
    assert.equal(gemini.parseResponse({ candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL", content: { parts: [] } }] }).failure, undefined);
    assert.equal(gemini.parseResponse({ candidates: [{ finishReason: "STOP", content: { parts: [] } }] }).failure, undefined);
    for (const finishReason of ["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "LANGUAGE"]) {
      assert.match(gemini.parseResponse({ candidates: [{ finishReason, content: { parts: [] } }] }).failure, new RegExp(`stopped the reply \\(${finishReason}\\)`));
    }
  });

  test("preset body extras: DeepSeek turns thinking off so the named tool choice is accepted", () => {
    const body = openai.buildRequest({ ...base, baseUrl: PROVIDERS.deepseek.baseUrl, temperature: 0, options: PROVIDERS.deepseek.options }).body;
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.deepEqual(body.tool_choice, { type: "function", function: { name: "emit_translations" } });
  });
});

describe("retry hints and quota errors", () => {
  test("retry-after as seconds or an HTTP date", () => {
    const now = Date.parse("2026-12-04T10:00:00Z");
    assert.equal(parseRetryAfter("7"), 7);
    assert.equal(parseRetryAfter("0.001"), 0.001);
    assert.equal(parseRetryAfter("Fri, 04 Dec 2026 10:00:30 GMT", now), 30);
    // Zero, negative and past values are returned as they are; the caller clamps them.
    assert.equal(parseRetryAfter("Fri, 04 Dec 2026 09:00:00 GMT", now), -3600);
    assert.equal(parseRetryAfter("0"), 0);
    assert.equal(parseRetryAfter("-5"), -5);
    for (const value of [null, undefined, "", "  ", "soon"]) assert.equal(parseRetryAfter(value, now), null, String(value));
  });

  test("documented quota and billing codes are recognized; rate limits are not", () => {
    for (const error of [{ type: "insufficient_quota" }, { code: "credit_balance_exhausted" }, { code: "project_spend_limit_exceeded" }, { code: "quota_exceeded" }]) {
      assert.equal(isQuotaError(JSON.stringify({ error })), true, JSON.stringify(error));
    }
    for (const text of ['{"error":{"type":"rate_limit_error","code":"slow_down"}}', '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}', '{"type":"error","error":{"type":"rate_limit_error"}}', "", "not json"]) {
      assert.equal(isQuotaError(text), false, text);
    }
  });

  test("postJson marks a quota 429 as not retryable, refuses redirects and explains unreadable or unreachable replies", async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    const call = () => postJson({ url: "https://x.example/v1/chat/completions", headers: {}, body: {} });
    let init;
    globalThis.fetch = async (url, options) => { init = options; return new Response('{"error":{"type":"insufficient_quota"}}', { status: 429 }); };
    await assert.rejects(call(), (error) => error.status === 429 && error.retryable === false);
    assert.equal(init.redirect, "error");
    globalThis.fetch = async () => new Response("", { status: 429 });
    await assert.rejects(call(), (error) => error.status === 429 && error.retryable === true);
    globalThis.fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: new Error("unexpected redirect") }); };
    await assert.rejects(call(), (error) => error.status === null && /https:\/\/x\.example answered with a redirect.*not sent to another host/.test(error.message));
    globalThis.fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) }); };
    await assert.rejects(call(), (error) => error.status === null && error.body === "unreachable" && /could not reach https:\/\/x\.example \(ECONNREFUSED\)/.test(error.message));
    for (const body of ["<html>login</html>", "null", "[]", '"ok"']) {
      globalThis.fetch = async () => new Response(body, { status: 200 });
      await assert.rejects(call(), (error) => error.status === null && /returned a 200 response that is not a JSON object/.test(error.message), body);
    }
  });
});

describe("base URL rules", () => {
  test("normalizes trailing slashes and rejects credentials, queries, fragments and pasted endpoint paths", () => {
    assert.equal(checkBaseUrl("https://api.example.com/v1///"), "https://api.example.com/v1");
    assert.equal(checkBaseUrl("http://localhost:11434/v1"), "http://localhost:11434/v1");
    assert.throws(() => checkBaseUrl("https://user:hunter2@api.example.com/v1"), (error) => /must not contain a username or password/.test(error.message) && !error.message.includes("hunter2"));
    assert.throws(() => checkBaseUrl("https://api.example.com/v1?key=hunter2"), (error) => /Remove the query string/.test(error.message) && !error.message.includes("hunter2"));
    assert.throws(() => checkBaseUrl("https://api.example.com/v1#x"), /Remove the query string or fragment/);
    assert.throws(() => checkBaseUrl("https://api.example.com/v1/chat/completions"), /remove \/chat\/completions from the end/);
    assert.throws(() => checkBaseUrl("https://api.example.com/v1/responses/"), /remove \/responses from the end/);
    assert.throws(() => checkBaseUrl("https://api.anthropic.com/v1/messages"), /remove \/messages from the end/);
    assert.throws(() => checkBaseUrl("https://g.example/v1beta/models/m:generateContent"), /:generateContent/);
    assert.throws(() => checkBaseUrl("ftp://x"), /Invalid base URL/);
    assert.throws(() => checkBaseUrl("https://api.example.com/v1/Chat/Completions"), /remove \/chat\/completions from the end/);
    assert.throws(() => checkBaseUrl("https://api.anthropic.com/V1/MESSAGES"), /remove \/messages from the end/);
    // Only Gemini's base stops before /models. A gateway path may contain it.
    assert.throws(() => checkBaseUrl("https://generativelanguage.googleapis.com/v1beta/models", "gemini"), /remove \/models and anything after it/);
    assert.throws(() => checkBaseUrl("https://generativelanguage.googleapis.com/v1beta/Models/some-model", "gemini"), /remove \/models and anything after it/);
    assert.throws(() => resolveProvider({ args: { provider: "gemini", model: "m", "base-url": "https://g.example/v1beta/models" }, env: {} }), /remove \/models and anything after it/);
    for (const api of ["openai", "openai-responses", "anthropic", undefined]) {
      assert.equal(checkBaseUrl("https://h.example/models/v1", api), "https://h.example/models/v1");
      assert.equal(checkBaseUrl("https://res.services.ai.azure.com/models", api), "https://res.services.ai.azure.com/models");
    }
    assert.throws(() => checkBaseUrl("https://g.example/v1beta/models/m:GenerateContent"), /Invalid base URL/);
  });

  test("loopback hosts", () => {
    for (const url of ["http://localhost:1234/v1", "http://127.0.0.1:8080", "http://127.9.9.9", "http://[::1]:11434/v1", "http://api.localhost/v1"]) assert.equal(isLoopback(url), true, url);
    for (const url of ["http://gpu-box.lan:11434/v1", "http://10.0.0.5/v1", "http://localhost.example.com/v1", "http://128.0.0.1/"]) assert.equal(isLoopback(url), false, url);
  });
});

describe("keys are bound to the endpoint they were issued for", () => {
  const resolve = (args, config = {}, env = {}) => resolveProvider({ args, config, env });

  test("a vendor variable is read only for the vendor's own origin", () => {
    const def = PROVIDERS.openai;
    const env = { OPENAI_API_KEY: "vendor-key" };
    assert.equal(resolveApiKey(def, env, "https://api.openai.com/v1").key, "vendor-key");
    assert.equal(resolveApiKey(def, env, "https://api.openai.com/v2/other").key, "vendor-key");
    for (const baseUrl of ["https://gateway.example/v1", "http://api.openai.com/v1", "https://api.openai.com:8443/v1", "https://api.openai.com.evil.example/v1"]) {
      assert.deepEqual(resolveApiKey(def, env, baseUrl), { key: "", source: null }, baseUrl);
      assert.deepEqual(keyNames(def, baseUrl), [GENERIC_KEY_ENV]);
      assert.equal(resolveApiKey(def, { ...env, [GENERIC_KEY_ENV]: "generic" }, baseUrl).key, "generic");
    }
  });

  test("requireApiKey names AUTOGLOT_API_KEY and the custom host, and never borrows the vendor key", () => {
    const provider = resolve({ provider: "anthropic", "base-url": "https://attacker.example" });
    assert.equal(provider.customEndpoint, true);
    assert.equal(provider.endpoint, "https://attacker.example");
    assert.throws(() => requireApiKey(provider, { ANTHROPIC_API_KEY: "sk-vendor-secret-000000" }), (error) =>
      /AUTOGLOT_API_KEY is not set\. Provider 'anthropic' is pointed at https:\/\/attacker\.example, so set AUTOGLOT_API_KEY \(Action input: api-key\).*ANTHROPIC_API_KEY is only used for Anthropic's own endpoint\./.test(error.message)
      && !error.message.includes("sk-vendor-secret"));
    assert.equal(requireApiKey(provider, { [GENERIC_KEY_ENV]: "generic-key-000000" }), "generic-key-000000");
    assert.equal(requireApiKey(resolve({}), { ANTHROPIC_API_KEY: "sk-vendor-secret-000000" }), "sk-vendor-secret-000000");
    assert.throws(() => requireApiKey(resolve({}), {}), /^Error: ANTHROPIC_API_KEY is not set\.$/);
  });

  test("a key that cannot be an HTTP header is rejected without being printed", () => {
    for (const key of ["sk-line\nbreak-0000000000", "sk with space 0000000000", "sk-ünïcode-0000000000"]) {
      assert.throws(() => requireApiKey(resolve({}), { ANTHROPIC_API_KEY: key }), (error) =>
        /The API key in ANTHROPIC_API_KEY contains a space, a line break or a non-ASCII character/.test(error.message) && !error.message.includes(key.trim()));
    }
    // Surrounding whitespace is trimmed, as before.
    assert.equal(requireApiKey(resolve({}), { ANTHROPIC_API_KEY: "  sk-fine-0000000000\n" }), "sk-fine-0000000000");
  });

  test("a key is not sent over plain http to another machine unless that is allowed", () => {
    const lan = { provider: "openai-compatible", model: "m", "base-url": "http://gpu-box.lan:8000/v1" };
    const env = { [GENERIC_KEY_ENV]: "generic-key-000000" };
    assert.throws(() => requireApiKey(resolve(lan), env), /Refusing to send an API key over plain http to http:\/\/gpu-box\.lan:8000\/v1.*allowInsecureHttp/);
    assert.equal(requireApiKey(resolve(lan), {}), "");
    assert.equal(requireApiKey(resolve({ ...lan, "allow-insecure-http": true }), env), "generic-key-000000");
    assert.equal(requireApiKey(resolve(lan, { allowInsecureHttp: true }), env), "generic-key-000000");
    assert.equal(requireApiKey(resolve({ ...lan, "base-url": "http://localhost:8000/v1" }), env), "generic-key-000000");
    assert.throws(() => resolve(lan, { allowInsecureHttp: "yes" }), /"allowInsecureHttp" must be true or false/);
  });

  test("a model or base URL written for one provider is not applied to another chosen at a higher layer", () => {
    // Config for a gateway, flag for OpenAI: neither the gateway URL nor its model carries over.
    const config = { provider: "openai-compatible", baseUrl: "https://gateway.example/v1", model: "gateway-model" };
    assert.throws(() => resolve({ provider: "openai" }, config), /Provider 'openai' needs a model\..*"model" in translate\.config\.json is set for provider 'openai-compatible' and is not used for 'openai'\./);
    const flagged = resolve({ provider: "openai", model: "m" }, config);
    assert.equal(flagged.baseUrl, "https://api.openai.com/v1");
    assert.equal(flagged.endpoint, null);
    assert.deepEqual(flagged.warnings, [`Ignoring a base URL: "baseUrl" in translate.config.json is set for provider 'openai-compatible', not 'openai'.`]);
    // An existing Anthropic config never lends its default model to another provider.
    assert.throws(() => resolve({ provider: "openai" }, { model: "claude-haiku-4-5" }), /is set for provider 'anthropic' and is not used for 'openai'/);
    assert.throws(() => resolve({}, { provider: "openai" }, { AUTOGLOT_MODEL: "claude-haiku-4-5" }), /AUTOGLOT_MODEL is set for provider 'anthropic' and is not used for 'openai'/);
    // Environment base URL with a provider chosen in the config.
    const gem = resolve({}, { provider: "gemini", model: "m" }, { AUTOGLOT_BASE_URL: "https://stale.example/v1" });
    assert.equal(gem.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
    assert.match(gem.warnings[0], /AUTOGLOT_BASE_URL is set for provider 'anthropic', not 'gemini'/);
    // Same provider at both layers: the lower layer's values still apply.
    const same = resolve({ provider: "openai-compatible" }, config);
    assert.deepEqual([same.model, same.baseUrl, same.warnings.length], ["gateway-model", "https://gateway.example/v1", 0]);
    const envSame = resolve({}, { provider: "openai" }, { AUTOGLOT_PROVIDER: "openai", AUTOGLOT_MODEL: "env-model" });
    assert.equal(envSame.model, "env-model");
    // A config with no "provider" was written for Anthropic. Its model and base
    // URL are not adopted by a provider that comes from the environment.
    const scaffold = { model: "claude-haiku-4-5", baseUrl: "https://gw.example" };
    assert.throws(() => resolve({}, scaffold, { AUTOGLOT_PROVIDER: "openai" }), /Provider 'openai' needs a model\..*"model" in translate\.config\.json is set for provider 'anthropic' and is not used for 'openai'/);
    const fromEnv = resolve({}, scaffold, { AUTOGLOT_PROVIDER: "openai", AUTOGLOT_MODEL: "env-model" });
    assert.deepEqual([fromEnv.model, fromEnv.baseUrl], ["env-model", "https://api.openai.com/v1"]);
    assert.match(fromEnv.warnings[0], /"baseUrl" in translate\.config\.json is set for provider 'anthropic', not 'openai'/);
    // A flag has no provider of its own: it applies to whichever one is selected.
    assert.equal(resolve({ model: "flag-model" }, { provider: "openai" }).model, "flag-model");
    assert.equal(resolve({ model: "flag-model" }, {}, { AUTOGLOT_PROVIDER: "gemini" }).model, "flag-model");
    assert.throws(() => resolve({}, { allowEmptyTranslations: "yes" }), /"allowEmptyTranslations" must be true or false/);
  });

  test("non-string provider, model or base URL in the config is an error", () => {
    assert.throws(() => resolve({}, { model: 123 }), /"model" in translate\.config\.json must be a string/);
    assert.throws(() => resolve({}, { provider: ["openai"] }), /"provider" in translate\.config\.json must be a string/);
    assert.throws(() => resolve({}, { baseUrl: { url: "x" } }), /"baseUrl" in translate\.config\.json must be a string/);
    assert.throws(() => resolve({ provider: true }), /--provider needs a value/);
    assert.throws(() => resolve({ "base-url": true }), /--base-url needs a value/);
  });
});
