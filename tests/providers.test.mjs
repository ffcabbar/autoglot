// Unit tests for the provider modules: request builders, response parsers,
// and provider selection. The response fixtures are SIMULATED. They were
// written from each vendor's public API reference, not recorded from a live
// call, and no test here touches the network.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as anthropic from "../bin/providers/anthropic.mjs";
import * as gemini from "../bin/providers/gemini.mjs";
import * as openai from "../bin/providers/openai.mjs";
import {
  GENERIC_KEY_ENV, PROVIDERS, PROVIDER_NAMES, ProviderError, keyNames, providerHelpLines, resolveApiKey, resolveProvider,
} from "../bin/providers/index.mjs";
import { postJson } from "../bin/providers/shared.mjs";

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
      assert.equal(error.retryAfterSec, 7);
      assert.equal(error.body, "slow down");
      return true;
    });
    globalThis.fetch = async () => new Response("nope", { status: 500 });
    await assert.rejects(postJson({ url: "https://x.example", headers: {}, body: {} }), (error) =>
      error.status === 500 && error.retryAfterSec === null);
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
      assert.ok(["anthropic", "openai", "gemini"].includes(def.api), name);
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
