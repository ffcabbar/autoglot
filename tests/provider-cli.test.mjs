// End-to-end provider tests. Each one runs the real CLI entry (bin/cli.mjs)
// in a child process whose global `fetch` is replaced by a preload, so no
// request leaves the machine and no real key is needed. Every provider reply
// is SIMULATED from the vendor's public API reference.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { parseLockYaml } from "../bin/helpers.mjs";
import { PROVIDERS } from "../bin/providers/index.mjs";
import { NO_NETWORK } from "./fixtures/test-env.mjs";

const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const actionCli = fileURLToPath(new URL("../.github/scripts/action-cli.mjs", import.meta.url));
const actionAnthropic = fileURLToPath(new URL("../.github/test/action-provider.mjs", import.meta.url));
const actionCompatible = fileURLToPath(new URL("../.github/test/action-openai-compatible.mjs", import.meta.url));
const golden = JSON.parse(readFileSync(new URL("./fixtures/anthropic-0.4.3.json", import.meta.url), "utf8"));

// Long enough to be scrubbed, and unmistakable if it ever leaks.
const KEY = "sk-simulated-0123456789abcdef";

// Records each request verbatim and answers from replies.json in order.
const preload = `
import { appendFileSync, readFileSync } from "node:fs";
const replies = JSON.parse(readFileSync("replies.json", "utf8"));
let cursor = 0;
globalThis.fetch = async (url, init) => {
  appendFileSync("requests.jsonl", JSON.stringify({ url, method: init.method, headers: init.headers, body: init.body, initKeys: Object.keys(init) }) + "\\n");
  const reply = replies[cursor++];
  if (!reply) throw new Error("unexpected provider call");
  if (reply.throwCode) throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(reply.throwCode), { code: reply.throwCode }) });
  if (reply.text !== undefined) return new Response(reply.text, { status: reply.status ?? 200, headers: reply.headers ?? {} });
  return Response.json(reply.json, { status: reply.status ?? 200, headers: reply.headers ?? {} });
};
`;

// Every variable that can select a provider or carry a key is blanked, so a
// developer's own shell can never change what these tests do.
const BLANK = Object.fromEntries([
  "AUTOGLOT_API_KEY", "AUTOGLOT_PROVIDER", "AUTOGLOT_MODEL", "AUTOGLOT_BASE_URL",
  "AUTOGLOT_INPUT_API_KEY", "AUTOGLOT_INPUT_ANTHROPIC_API_KEY", "AUTOGLOT_SOURCE", "AUTOGLOT_MESSAGES_DIR",
  "AUTOGLOT_LOCK_FILE", "AUTOGLOT_CONFIG", "AUTOGLOT_PACKAGE_VERSION", "GOOGLE_API_KEY",
  "AUTOGLOT_INPUT_MODEL", "AUTOGLOT_INPUT_PROVIDER", "AUTOGLOT_INPUT_BASE_URL",
  ...Object.values(PROVIDERS).flatMap((def) => def.keyEnv),
].map((name) => [name, ""]));

function fixture(t, source = { greeting: "Hello, {name}!", nav: { home: "Home" } }, locales = { es: {} }) {
  const cwd = mkdtempSync(join(tmpdir(), "autoglot-provider-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const exists = (path) => existsSync(join(cwd, path));
  const read = (path) => readFileSync(join(cwd, path), "utf8");
  function write(path, content) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const json = (path, body) => write(path, JSON.stringify(body));
  json("messages/en.json", source);
  for (const [locale, body] of Object.entries(locales)) json(`messages/${locale}.json`, body);
  write("provider.mjs", preload);
  // `imports` are --import flags for this process only. `preloads` go into
  // NODE_OPTIONS and so also reach any process this one starts.
  function spawn(entry, args, { replies = [], env = {}, imports = ["./provider.mjs"], preloads = [] } = {}) {
    json("replies.json", replies);
    rmSync(join(cwd, "requests.jsonl"), { force: true });
    const nodeOptions = [NO_NETWORK, ...preloads.map((file) => `--import=${pathToFileURL(file).href}`)].join(" ");
    const childEnv = { ...process.env, ...BLANK, TMPDIR: cwd, TEMP: cwd, CI: "", GITHUB_STEP_SUMMARY: join(cwd, "step.md"), ...env, NODE_OPTIONS: nodeOptions };
    // Guard: no child may start with a real fetch, and a wrapper that starts
    // the CLI as a second process must hand the fake down through NODE_OPTIONS.
    assert.ok(childEnv.NODE_OPTIONS.includes("no-network.mjs"), "spawn without the no-network guard");
    assert.ok(entry !== actionCli || preloads.length > 0, "the action wrapper needs its fake fetch in NODE_OPTIONS");
    return spawnSync(process.execPath, [...imports.flatMap((file) => ["--import", file]), entry, ...args], {
      cwd, env: childEnv, encoding: "utf8", timeout: 15000,
    });
  }
  const run = (args = [], options) => spawn(cli, args, options);
  const requests = () => exists("requests.jsonl")
    ? read("requests.jsonl").trim().split("\n").map(JSON.parse).map((r) => ({ ...r, json: JSON.parse(r.body) }))
    : [];
  const lock = () => parseLockYaml(read("translate.lock"));
  const locale = (code) => JSON.parse(read(`messages/${code}.json`));
  return { cwd, run, spawn, write, json, read, exists, requests, lock, locale };
}

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
}

function failed(result, pattern) {
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
}

// The key must not reach anything a person or a log collector can read.
function assertNoKey(f, result, key = KEY) {
  for (const [name, text] of [["stdout", result.stdout], ["stderr", result.stderr]]) {
    assert.equal(text.includes(key), false, `${name} contains the API key`);
  }
  for (const file of ["report.md", "step.md", "translate.lock", "messages/es.json"]) {
    if (f.exists(file)) assert.equal(f.read(file).includes(key), false, `${file} contains the API key`);
  }
}

const ES = { greeting: "Hola, {name}!", "nav.home": "Inicio" };
const usage = { in: 80, out: 20 };

// --- Simulated wire formats ------------------------------------------------
const responsesItem = (args) => ({ id: "fc_1", type: "function_call", status: "completed", call_id: "call_1", name: "emit_translations", arguments: args });
const responsesUsage = { input_tokens: usage.in, output_tokens: usage.out, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 100 };
const kinds = {
  // OpenAI Responses API.
  openai: {
    args: ["--provider=openai", "--model=simulated-model"],
    env: { OPENAI_API_KEY: KEY },
    keyVar: "OPENAI_API_KEY",
    label: "OpenAI",
    url: "https://api.openai.com/v1/responses",
    ok: (translations) => ({ json: { id: "resp_1", object: "response", status: "completed", error: null, incomplete_details: null, output: [{ id: "rs_1", type: "reasoning", summary: [] }, responsesItem(JSON.stringify(translations))], usage: responsesUsage } }),
    malformed: () => ({ json: { status: "completed", output: [responsesItem('{"greeting": "Hola, {name}!", "nav.home": "Inicio')], usage: responsesUsage } }),
    prose: () => ({ json: { status: "completed", output: [{ id: "msg_1", type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(ES) }] }], usage: responsesUsage } }),
    truncated: () => ({ json: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [responsesItem('{"greeting": "Hola')], usage: responsesUsage } }),
    refused: () => ({ json: { status: "completed", output: [{ id: "msg_1", type: "message", role: "assistant", content: [{ type: "refusal", refusal: "simulated refusal" }] }], usage: responsesUsage } }),
    refusedPattern: /OpenAI: es: refused the request: simulated refusal/,
    rateLimited: () => ({ status: 429, text: "", headers: { "retry-after": "0.001" } }),
    quota: () => ({ status: 429, json: { error: { message: "simulated: out of credit", type: "insufficient_quota", code: "credit_balance_exhausted" } }, headers: { "retry-after": "0.001" } }),
    assertRequest(request) {
      assert.equal(request.headers.authorization, `Bearer ${KEY}`);
      assert.deepEqual(request.json, {
        model: "simulated-model",
        instructions: request.json.instructions,
        input: request.json.input,
        tools: [{
          type: "function",
          name: "emit_translations",
          description: "Emit Spanish translations keyed by the exact input dotted keys.",
          parameters: { type: "object", additionalProperties: { type: "string" } },
          strict: false,
        }],
        tool_choice: { type: "function", name: "emit_translations" },
        parallel_tool_calls: false,
        store: false,
      });
      return { system: request.json.instructions, user: request.json.input };
    },
  },
  // Chat Completions, as every OpenAI-compatible preset speaks it.
  mistral: {
    args: ["--provider=mistral", "--model=simulated-model"],
    env: { MISTRAL_API_KEY: KEY },
    keyVar: "MISTRAL_API_KEY",
    label: "Mistral",
    url: "https://api.mistral.ai/v1/chat/completions",
    refused: () => ({ json: { error: { code: 502, message: "simulated upstream failure" } } }),
    refusedPattern: /Mistral: es: returned an error: simulated upstream failure/,
    quota: () => ({ status: 429, json: { error: { message: "simulated: out of credit", type: "insufficient_quota" } }, headers: { "retry-after": "0.001" } }),
    ok: (translations) => ({ json: {
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "emit_translations", arguments: JSON.stringify(translations) } }] } }],
      usage: { prompt_tokens: usage.in, completion_tokens: usage.out, total_tokens: 100 },
    } }),
    malformed: () => ({ json: {
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "emit_translations", arguments: '{"greeting": "Hola, {name}!", "nav.home": "Inicio' } }] } }],
      usage: { prompt_tokens: usage.in, completion_tokens: usage.out },
    } }),
    prose: () => ({ json: {
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(ES) } }],
      usage: { prompt_tokens: usage.in, completion_tokens: usage.out },
    } }),
    truncated: () => ({ json: {
      choices: [{ index: 0, finish_reason: "length", message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "emit_translations", arguments: '{"greeting": "Hola' } }] } }],
      usage: { prompt_tokens: usage.in, completion_tokens: usage.out },
    } }),
    rateLimited: () => ({ status: 429, text: "", headers: { "retry-after": "0.001" } }),
    assertRequest(request) {
      assert.equal(request.headers.authorization, `Bearer ${KEY}`);
      assert.deepEqual(request.json.tools, [{
        type: "function",
        function: {
          name: "emit_translations",
          description: "Emit Spanish translations keyed by the exact input dotted keys.",
          parameters: { type: "object", additionalProperties: { type: "string" } },
        },
      }]);
      assert.deepEqual(request.json.tool_choice, { type: "function", function: { name: "emit_translations" } });
      assert.equal(request.json.model, "simulated-model");
      assert.deepEqual(request.json.messages.map((m) => m.role), ["system", "user"]);
      assert.equal(request.json.temperature, 0);
      assert.equal("max_tokens" in request.json, false);
      assert.equal("max_completion_tokens" in request.json, false);
      return { system: request.json.messages[0].content, user: request.json.messages[1].content };
    },
  },
  gemini: {
    args: ["--provider=gemini", "--model=simulated-model"],
    env: { GEMINI_API_KEY: KEY },
    keyVar: "GEMINI_API_KEY",
    label: "Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/models/simulated-model:generateContent",
    ok: (translations) => ({ json: {
      candidates: [{ index: 0, finishReason: "STOP", content: { role: "model", parts: [{ functionCall: { name: "emit_translations", args: translations } }] } }],
      usageMetadata: { promptTokenCount: usage.in, candidatesTokenCount: 15, thoughtsTokenCount: 5, totalTokenCount: 100 },
    } }),
    malformed: () => ({ json: {
      candidates: [{ index: 0, finishReason: "MALFORMED_FUNCTION_CALL", content: { role: "model", parts: [] } }],
      usageMetadata: { promptTokenCount: usage.in, candidatesTokenCount: usage.out },
    } }),
    prose: () => ({ json: {
      candidates: [{ index: 0, finishReason: "STOP", content: { role: "model", parts: [{ text: JSON.stringify(ES) }] } }],
      usageMetadata: { promptTokenCount: usage.in, candidatesTokenCount: usage.out },
    } }),
    truncated: () => ({ json: {
      candidates: [{ index: 0, finishReason: "MAX_TOKENS", content: { role: "model", parts: [] } }],
      usageMetadata: { promptTokenCount: usage.in, candidatesTokenCount: usage.out },
    } }),
    refused: () => ({ json: { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: usage.in } } }),
    refusedPattern: /Gemini: es: blocked the prompt \(SAFETY\)\./,
    quota: () => ({ status: 429, json: { error: { code: "quota_exceeded", message: "simulated: daily quota used up" } } }),
    rateLimited: () => ({ status: 429, json: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "simulated quota", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "0.001s" }] } } }),
    assertRequest(request) {
      assert.equal(request.headers["x-goog-api-key"], KEY);
      assert.equal(request.url.includes("key="), false);
      assert.deepEqual(request.json.tools, [{ functionDeclarations: [{
        name: "emit_translations",
        description: "Emit Spanish translations keyed by the exact input dotted keys.",
        parametersJsonSchema: { type: "object", additionalProperties: { type: "string" } },
      }] }]);
      assert.deepEqual(request.json.toolConfig, { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["emit_translations"] } });
      assert.deepEqual(request.json.generationConfig, { temperature: 0 });
      assert.equal(request.json.contents.length, 1);
      return { system: request.json.systemInstruction.parts[0].text, user: request.json.contents[0].parts[0].text };
    },
  },
};

for (const [name, kind] of Object.entries(kinds)) {
  const options = (replies, env = {}) => ({ replies, env: { ...kind.env, ...env } });

  test(`${name}: sends one forced structured-output request and writes the catalog, lock and summary`, (t) => {
    const f = fixture(t);
    const result = f.run([...kind.args, "--summary-path=report.md"], options([kind.ok(ES)]));
    passed(result);

    const [request, ...rest] = f.requests();
    assert.equal(rest.length, 0);
    assert.equal(request.url, kind.url);
    assert.equal(request.method, "POST");
    assert.equal(request.headers["content-type"], "application/json");
    const prompt = kind.assertRequest(request);
    // The prompt is the same one Anthropic gets.
    const sent = JSON.parse(golden.request.body);
    assert.equal(prompt.system, sent.system);
    assert.equal(prompt.user, sent.messages[0].content);

    assert.equal(f.read("messages/es.json"), golden.catalog);
    assert.equal(f.read("translate.lock"), golden.lock);
    assert.match(result.stdout, new RegExp(`Provider: ${kind.label}\\n`));
    assert.match(result.stdout, /Model: {4}simulated-model\n/);
    assert.match(result.stdout, /es {5}→ 2 keys \| in: 80 out: 20 \| n\/a\n/);
    assert.match(result.stdout, /Tokens: {3}80 in \/ 20 out\n/);
    assert.match(result.stdout, /Cost: {5}n\/a\n/);
    const summary = f.read("report.md");
    assert.match(summary, new RegExp(`- \\*\\*Provider:\\*\\* ${kind.label}\\n- \\*\\*Model:\\*\\* \`simulated-model\`\\n`));
    assert.match(summary, /- \*\*Cost:\*\* n\/a\n/);
    assert.match(summary, /\| `es` \| 2 \| 80 \| 20 \| n\/a \|/);
    assert.equal(f.read("step.md"), summary);
    assertNoKey(f, result);

    passed(f.run([...kind.args, "--check"]));
    passed(f.run(kind.args, { env: kind.env }));
    assert.deepEqual(f.requests(), []);
  });

  test(`${name}: waits out a 429 using the provider's retry hint, then succeeds`, (t) => {
    const f = fixture(t);
    const result = f.run([...kind.args, "--summary-path=report.md"], options([kind.rateLimited(), kind.ok(ES)]));
    passed(result);
    assert.match(result.stderr, /es: rate limited \(429\), sleeping 0\.001s \(retry 1\/5\)/);
    assert.equal(f.requests().length, 2);
    assert.deepEqual(f.locale("es"), { greeting: "Hola, {name}!", nav: { home: "Inicio" } });
    assert.match(f.read("report.md"), /\| `es` \| 2 \| 80 \| 20 \|/);
  });

  test(`${name}: malformed or missing structured output is retried once, then fails with nothing written`, (t) => {
    const f = fixture(t);
    for (const replies of [[kind.malformed(), kind.malformed()], [kind.prose(), kind.prose()], [kind.malformed(), kind.prose()]]) {
      const result = f.run(kind.args, options(replies));
      failed(result, new RegExp(`es: no emit_translations call from ${kind.label} in response`));
      assert.match(result.stderr, new RegExp(`es → missing emit_translations call from ${kind.label}, retrying once`));
      assert.equal(f.requests().length, 2);
      assert.deepEqual(f.locale("es"), {});
      assert.equal(f.exists("translate.lock"), false);
      assertNoKey(f, result);
    }
    // Valid JSON in prose is still not a tool call. One good retry is enough.
    passed(f.run(kind.args, options([kind.prose(), kind.ok(ES)])));
    assert.equal(f.requests().length, 2);
    assert.deepEqual(f.locale("es"), { greeting: "Hola, {name}!", nav: { home: "Inicio" } });
  });

  test(`${name}: a truncated reply fails at once without a retry or a partial write`, (t) => {
    const f = fixture(t);
    const result = f.run(kind.args, options([kind.truncated(), kind.ok(ES)]));
    failed(result, new RegExp(`es: ${kind.label} stopped at the model's output limit before finishing 2 keys\\. Nothing was written for this locale\\. Lower "chunkSize" \\(now 200\\) or raise "maxOutputTokens"`));
    assert.equal(f.requests().length, 1);
    assert.deepEqual(f.locale("es"), {});
    assert.equal(f.exists("translate.lock"), false);
  });

  test(`${name}: a placeholder mismatch is retried and both paid responses are counted`, (t) => {
    const f = fixture(t);
    const result = f.run([...kind.args, "--summary-path=report.md"], options([kind.ok({ ...ES, greeting: "Hola!" }), kind.ok(ES)]));
    passed(result);
    assert.equal(f.requests().length, 2);
    assert.equal(f.locale("es").greeting, "Hola, {name}!");
    assert.match(f.read("report.md"), /\| `es` \| 2 \| 160 \| 40 \| n\/a \|/);
    failed(fixture(t).run(kind.args, options([kind.ok({ ...ES, greeting: "Hola!" }), kind.ok({ ...ES, greeting: "Hola!" })])), new RegExp(`es \\(${kind.label}\\): placeholder mismatch on 'greeting'`));
  });

  test(`${name}: a missing key stops the run before any request and names the variable`, (t) => {
    const f = fixture(t);
    // A key for a different provider must not be borrowed.
    const result = f.run(kind.args, { replies: [kind.ok(ES)], env: { ANTHROPIC_API_KEY: KEY } });
    failed(result, new RegExp(`\\[translate\\] ${kind.keyVar} is not set\\. Provider '${name}' needs an API key: set ${kind.keyVar} \\(or .*AUTOGLOT_API_KEY\\)\\.`));
    assert.deepEqual(f.requests(), []);
    assert.equal(f.exists("translate.lock"), false);
    assertNoKey(f, result);
    // Previews never need a key.
    const preview = f.run([...kind.args, "--dry-run"]);
    passed(preview);
    assert.match(preview.stdout, /es {5}→ 2 keys \(dry-run\)/);
    assert.match(preview.stdout, /Cost: {5}n\/a/);
    assert.equal(f.run([...kind.args, "--check"]).status, 1);
    assert.deepEqual(f.requests(), []);
  });

  test(`${name}: AUTOGLOT_API_KEY wins over the provider's own variable`, (t) => {
    const f = fixture(t);
    const generic = "generic-simulated-fedcba9876543210";
    passed(f.run(kind.args, options([kind.ok(ES)], { AUTOGLOT_API_KEY: generic })));
    const sent = JSON.stringify(f.requests()[0].headers);
    assert.ok(sent.includes(generic));
    assert.equal(sent.includes(KEY), false);
  });

  test(`${name}: a provider error that echoes the key is scrubbed, and the exit is non-zero`, (t) => {
    const f = fixture(t);
    const result = f.run(kind.args, options([{ status: 401, text: `Incorrect API key provided: ${KEY}.` }]));
    failed(result, new RegExp(`${kind.label} API 401: Incorrect API key provided: \\[redacted\\]\\.`));
    assertNoKey(f, result);
    assert.equal(f.exists("translate.lock"), false);
  });

  test(`${name}: config.pricing turns token counts into a cost`, (t) => {
    const f = fixture(t);
    f.json("translate.config.json", { provider: name, model: "simulated-model", pricing: { input: 2, output: 10 } });
    const result = f.run(["--summary-path=report.md"], options([kind.ok(ES)]));
    passed(result);
    // 80 / 1e6 * 2 + 20 / 1e6 * 10 = 0.00036
    assert.match(result.stdout, /\| \$0\.00036\n/);
    assert.match(result.stdout, /Cost: {5}\$0\.0004\n/);
    assert.match(f.read("report.md"), /\| `es` \| 2 \| 80 \| 20 \| \$0\.00036 \|/);
  });

  test(`${name}: a quota or billing 429 fails at once with the provider's message instead of waiting`, (t) => {
    const f = fixture(t);
    const result = f.run(kind.args, options([kind.quota(), kind.ok(ES)]));
    failed(result, new RegExp(`^\\[translate\\] ${kind.label}: es: quota or billing limit reached \\(429\\)\\. Waiting will not clear it\\. .*simulated: `));
    assert.doesNotMatch(result.stderr, /sleeping|    at /);
    assert.equal(f.requests().length, 1);
    assert.deepEqual(f.locale("es"), {});
    assert.equal(f.exists("translate.lock"), false);
  });

  test(`${name}: a refusal, block or error inside a 200 reply fails with one line and no second paid request`, (t) => {
    const f = fixture(t);
    const result = f.run(kind.args, options([kind.refused(), kind.ok(ES)]));
    failed(result, kind.refusedPattern);
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
    assert.equal(f.requests().length, 1);
    assert.deepEqual(f.locale("es"), {});
    assert.equal(f.exists("translate.lock"), false);
  });

  test(`${name}: an unreachable host or a non-JSON reply gives a one-line error, not a stack trace`, (t) => {
    const f = fixture(t);
    for (const [reply, pattern] of [
      [{ throwCode: "ENOTFOUND" }, new RegExp(`^\\[translate\\] ${kind.label}: es: could not reach https://[^ ]+ \\(ENOTFOUND\\)\\.\n$`)],
      [{ text: "<html>Sign in</html>" }, new RegExp(`^\\[translate\\] ${kind.label}: es: https://[^ ]+ returned a 200 response that is not a JSON object\\.`)],
      [{ text: "null" }, /returned a 200 response that is not a JSON object/],
    ]) {
      const result = f.run(kind.args, options([reply]));
      failed(result, pattern);
      assert.doesNotMatch(result.stderr, /    at |TypeError|SyntaxError/);
      assert.equal(f.requests().length, 1);
      assert.equal(f.exists("translate.lock"), false);
      assertNoKey(f, result);
    }
  });

  test(`${name}: an empty translation for real text is retried once, then rejected`, (t) => {
    const f = fixture(t);
    const empty = kind.ok({ ...ES, "nav.home": "  " });
    failed(f.run(kind.args, options([empty, empty])), new RegExp(`es \\(${kind.label}\\): empty translation for 'nav\\.home'`));
    assert.equal(f.requests().length, 2);
    assert.deepEqual(f.locale("es"), {});
    assert.equal(f.exists("translate.lock"), false);
    passed(f.run(kind.args, options([empty, kind.ok(ES)])));
    assert.equal(f.locale("es").nav.home, "Inicio");
  });

  test(`${name}: pointed at a gateway, only AUTOGLOT_API_KEY is sent and the endpoint is shown`, (t) => {
    const f = fixture(t);
    const args = [...kind.args, "--base-url=https://gateway.example/proxy", "--summary-path=report.md"];
    const refused = f.run(args, options([kind.ok(ES)]));
    failed(refused, new RegExp(`\\[translate\\] AUTOGLOT_API_KEY is not set\\. Provider '${name}' is pointed at https://gateway\\.example/proxy, so set AUTOGLOT_API_KEY \\(Action input: api-key\\)`));
    assert.deepEqual(f.requests(), []);
    assertNoKey(f, refused);
    const generic = "generic-simulated-fedcba9876543210";
    const result = f.run(args, options([kind.ok(ES)], { AUTOGLOT_API_KEY: generic }));
    passed(result);
    const [request] = f.requests();
    assert.ok(request.url.startsWith("https://gateway.example/proxy/"));
    assert.equal(JSON.stringify(request).includes(KEY), false);
    assert.ok(JSON.stringify(request.headers).includes(generic));
    // On stdout the endpoint appears once, before the first request.
    assert.match(result.stdout, /^\[translate\] source: .*\n\[translate\] Endpoint: https:\/\/gateway\.example\/proxy\n/);
    assert.equal(result.stdout.match(/Endpoint:/g).length, 1);
    assert.match(result.stdout, new RegExp(`Provider: ${kind.label}\n\\[translate\\] Model:`));
    // With nothing left to translate there is no request, so the summary carries it.
    const replay = f.run(args, options([], { AUTOGLOT_API_KEY: generic }));
    passed(replay);
    assert.match(replay.stdout, new RegExp(`Provider: ${kind.label}\n\\[translate\\] Endpoint: https://gateway\\.example/proxy\n\\[translate\\] Model:`));
    assert.equal(replay.stdout.match(/Endpoint:/g).length, 1);
    assert.match(f.read("report.md"), new RegExp(`- \\*\\*Provider:\\*\\* ${kind.label}\n- \\*\\*Endpoint:\\*\\* https://gateway\\.example/proxy\n- \\*\\*Model:`));
  });
}

test("Gemini prefers GOOGLE_API_KEY when both Google variables are set", (t) => {
  const f = fixture(t);
  const google = "google-simulated-0123456789abcdef";
  passed(f.run(kinds.gemini.args, { replies: [kinds.gemini.ok(ES)], env: { GEMINI_API_KEY: KEY, GOOGLE_API_KEY: google } }));
  assert.equal(f.requests()[0].headers["x-goog-api-key"], google);
});

// --- Anthropic stays exactly as it was ------------------------------------
test("with no provider settings, the Anthropic request and all output match the 0.4.3 recording byte for byte", (t) => {
  const f = fixture(t, golden.source);
  const result = f.run(["--summary-path=report.md"], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: "simulated" } });
  passed(result);
  const [request, ...rest] = f.requests();
  assert.equal(rest.length, 0);
  assert.equal(request.url, golden.request.url);
  assert.equal(request.method, golden.request.method);
  assert.equal(request.body, golden.request.body);
  assert.equal(JSON.stringify(request.headers), JSON.stringify(golden.request.headers));
  assert.deepEqual(request.initKeys, golden.request.initKeys);
  assert.equal(result.stdout, golden.stdout);
  assert.equal(result.stderr, golden.stderr);
  assert.equal(f.read("report.md"), golden.summary);
  assert.equal(f.read("step.md"), golden.stepSummary);
  assert.equal(f.read("translate.lock"), golden.lock);
  assert.equal(f.read("messages/es.json"), golden.catalog);
});

test("Anthropic: the missing-key message and exit code are unchanged", (t) => {
  const f = fixture(t);
  const result = f.run([], { env: { OPENAI_API_KEY: KEY } });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "[translate] ANTHROPIC_API_KEY is not set.\n");
  assert.deepEqual(f.requests(), []);
});

test("Anthropic: an unpriced model completes with cost n/a and the lock saved, so a rerun bills nothing", (t) => {
  const f = fixture(t, golden.source);
  const args = ["--model=claude-simulated-unpriced", "--summary-path=report.md"];
  const result = f.run(args, { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } });
  passed(result);
  assert.equal(f.requests()[0].json.model, "claude-simulated-unpriced");
  assert.equal(f.read("messages/es.json"), golden.catalog);
  assert.equal(f.read("translate.lock"), golden.lock);
  assert.match(result.stdout, /es {5}→ 2 keys \| in: 1234 out: 567 \| n\/a\n/);
  assert.match(result.stdout, /Cost: {5}n\/a\n/);
  assert.doesNotMatch(result.stdout, /Provider:/);
  assert.match(f.read("report.md"), /- \*\*Cost:\*\* n\/a\n[\s\S]*\| `es` \| 2 \| 1234 \| 567 \| n\/a \|/);
  assert.doesNotMatch(f.read("report.md"), /\$|NaN|undefined/);
  assertNoKey(f, result);

  const replay = f.run(args, { env: { ANTHROPIC_API_KEY: KEY } });
  passed(replay);
  assert.deepEqual(f.requests(), []);
  passed(f.run([...args, "--check"]));
});

test("Anthropic: pricing can be supplied for an unpriced model or override a known one, and bad pricing stops before any request", (t) => {
  const f = fixture(t, golden.source);
  f.json("translate.config.json", { model: "claude-simulated-unpriced", pricing: { input: 1, output: 5 } });
  const priced = f.run([], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } });
  passed(priced);
  assert.match(priced.stdout, /\| \$0\.00407\n/);

  for (const pricing of [{ input: 1 }, { input: "1", output: 5 }, { input: -1, output: 5 }, [], "cheap", null]) {
    const g = fixture(t);
    g.json("translate.config.json", { pricing });
    failed(g.run([], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } }), /"pricing" must look like \{ "input": 1\.0, "output": 5\.0 \}/);
    assert.deepEqual(g.requests(), []);
    assert.deepEqual(g.locale("es"), {});
  }
});

test("Anthropic: a max_tokens stop is reported as truncation, base URL and limits are configurable", (t) => {
  const f = fixture(t, golden.source);
  f.json("translate.config.json", { baseUrl: "https://gateway.example/anthropic/", maxOutputTokens: 4096, chunkSize: 1, temperature: null });
  // A gateway is not Anthropic's own endpoint, so the key comes from AUTOGLOT_API_KEY.
  const cut = f.run([], { replies: [{ json: { ...golden.reply, stop_reason: "max_tokens" } }], env: { AUTOGLOT_API_KEY: KEY } });
  failed(cut, /es: Anthropic stopped at the 4096-token output limit before finishing 1 keys\..*Lower "chunkSize" \(now 1\) or raise "maxOutputTokens"/);
  const [request] = f.requests();
  assert.equal(request.url, "https://gateway.example/anthropic/v1/messages");
  assert.equal(request.json.max_tokens, 4096);
  assert.equal("temperature" in request.json, false);
  assert.deepEqual(f.locale("es"), {});
  assert.equal(f.exists("translate.lock"), false);
});

// --- OpenAI-compatible endpoints and presets ------------------------------
const chat = kinds.mistral;
const presetCases = {
  deepseek: { url: "https://api.deepseek.com/chat/completions", limit: "max_tokens", temperature: true, forced: true },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", limit: "max_tokens", temperature: true, forced: true },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", limit: "max_completion_tokens", temperature: true, forced: true },
  mistral: { url: "https://api.mistral.ai/v1/chat/completions", limit: "max_tokens", temperature: true, forced: true },
  together: { url: "https://api.together.ai/v1/chat/completions", limit: "max_tokens", temperature: true, forced: true },
  ollama: { url: "http://localhost:11434/v1/chat/completions", limit: "max_tokens", temperature: true, forced: false },
};

test("every OpenAI-compatible preset covers the registry", () => {
  const presets = Object.entries(PROVIDERS).filter(([name, def]) => def.api === "openai" && name !== "openai-compatible").map(([name]) => name);
  assert.deepEqual(presets.sort(), Object.keys(presetCases).sort());
});

for (const [name, expected] of Object.entries(presetCases)) {
  test(`preset ${name}: endpoint, key variable and optional parameters`, (t) => {
    const def = PROVIDERS[name];
    const f = fixture(t);
    const env = def.keyRequired ? { [def.keyEnv[0]]: KEY } : {};
    passed(f.run([`--provider=${name}`, "--model=simulated-model"], { replies: [chat.ok(ES)], env }));
    const [request] = f.requests();
    assert.equal(request.url, expected.url);
    assert.equal(request.headers.authorization, def.keyRequired ? `Bearer ${KEY}` : undefined);
    assert.equal(request.json.temperature, expected.temperature ? 0 : undefined);
    assert.deepEqual(request.json.tool_choice, expected.forced ? { type: "function", function: { name: "emit_translations" } } : undefined);
    assert.equal(request.json.tools[0].function.name, "emit_translations");
    // No output limit is sent unless the user asks for one.
    assert.equal("max_tokens" in request.json || "max_completion_tokens" in request.json, false);

    const g = fixture(t);
    assert.deepEqual(request.json.thinking, name === "deepseek" ? { type: "disabled" } : undefined);
    assert.equal(request.initKeys.includes("redirect"), true);
    passed(g.run([`--provider=${name}`, "--model=simulated-model", "--max-output-tokens=4096"], { replies: [chat.ok(ES)], env }));
    const limited = g.requests()[0].json;
    assert.equal(limited[expected.limit], 4096);
    assert.equal(expected.limit === "max_tokens" ? "max_completion_tokens" in limited : "max_tokens" in limited, false);

    if (def.keyRequired) {
      const h = fixture(t);
      failed(h.run([`--provider=${name}`, "--model=simulated-model"], { replies: [chat.ok(ES)] }), new RegExp(`${def.keyEnv[0]} is not set\\.`));
      assert.deepEqual(h.requests(), []);
    }
  });
}

test("openai-compatible: needs a base URL, and works without a key against a local endpoint", (t) => {
  const f = fixture(t);
  const missing = f.run(["--provider=openai-compatible", "--model=local-model"], { replies: [chat.ok(ES)] });
  failed(missing, /Provider 'openai-compatible' needs a base URL\. Pass --base-url=<url>, set "baseUrl" in translate\.config\.json, or set AUTOGLOT_BASE_URL\./);
  assert.deepEqual(f.requests(), []);
  // The same error stops previews: a wrong setup should not look healthy.
  assert.equal(f.run(["--provider=openai-compatible", "--model=local-model", "--dry-run"]).status, 1);

  // A vendor key in the shell is not sent to an arbitrary endpoint.
  const result = f.run(["--provider=openai-compatible", "--model=local-model", "--base-url=http://localhost:1234/v1/"], {
    replies: [chat.ok(ES)], env: { OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: KEY },
  });
  passed(result);
  const [request] = f.requests();
  assert.equal(request.url, "http://localhost:1234/v1/chat/completions");
  assert.deepEqual(request.headers, { "content-type": "application/json" });
  assert.equal(request.body.includes(KEY), false);
  assert.match(result.stdout, /Provider: OpenAI-compatible\n/);
  assert.deepEqual(f.locale("es"), { greeting: "Hola, {name}!", nav: { home: "Inicio" } });
});

test("openai-compatible: AUTOGLOT_API_KEY is sent as a bearer token, and settings can come from config or environment", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { provider: "openai-compatible", baseUrl: "https://gateway.example/v1", model: "config-model" });
  passed(f.run([], { replies: [chat.ok(ES)], env: { AUTOGLOT_API_KEY: KEY } }));
  let [request] = f.requests();
  assert.equal(request.url, "https://gateway.example/v1/chat/completions");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request.json.model, "config-model");

  const g = fixture(t);
  const env = { AUTOGLOT_PROVIDER: "openai-compatible", AUTOGLOT_BASE_URL: "https://env.example/v1", AUTOGLOT_MODEL: "env-model" };
  passed(g.run([], { replies: [chat.ok(ES)], env }));
  [request] = g.requests();
  assert.equal(request.url, "https://env.example/v1/chat/completions");
  assert.equal(request.json.model, "env-model");

  // A flag for a different provider does not inherit the model or base URL
  // that the config and environment set for other providers.
  g.json("messages/es.json", {});
  rmSync(join(g.cwd, "translate.lock"));
  g.json("translate.config.json", { provider: "mistral", model: "config-model" });
  const orphan = g.run(["--provider=deepseek"], { replies: [chat.ok(ES)], env: { ...env, DEEPSEEK_API_KEY: KEY } });
  failed(orphan, /Provider 'deepseek' needs a model\..*"model" in translate\.config\.json is set for provider 'mistral' and is not used for 'deepseek'\./);
  assert.deepEqual(g.requests(), []);
  const flagged = g.run(["--provider=deepseek", "--model=flag-model"], { replies: [chat.ok(ES)], env: { ...env, DEEPSEEK_API_KEY: KEY } });
  passed(flagged);
  assert.match(flagged.stderr, /\[translate\] Ignoring a base URL: AUTOGLOT_BASE_URL is set for provider 'openai-compatible', not 'deepseek'\./);
  [request] = g.requests();
  assert.equal(request.url, "https://api.deepseek.com/chat/completions");
  assert.equal(request.json.model, "flag-model");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.doesNotMatch(flagged.stdout, /Endpoint:/);
});

test("ollama: a local model that ignores the tool fails closed", (t) => {
  const f = fixture(t);
  const result = f.run(["--provider=ollama", "--model=local-model"], { replies: [chat.prose(), chat.prose()] });
  failed(result, /es: no emit_translations call from Ollama in response/);
  assert.equal(f.requests().length, 2);
  assert.deepEqual(f.locale("es"), {});
  assert.equal(f.exists("translate.lock"), false);
});

test("arguments returned as an object (Mistral's documented alternative) are accepted", (t) => {
  const f = fixture(t);
  const reply = chat.ok(ES);
  reply.json.choices[0].message.tool_calls[0].function.arguments = ES;
  passed(f.run(["--provider=mistral", "--model=simulated-model"], { replies: [reply], env: { MISTRAL_API_KEY: KEY } }));
  assert.deepEqual(f.locale("es"), { greeting: "Hola, {name}!", nav: { home: "Inicio" } });
});

test("non-string values in the structured reply are retried, then rejected", (t) => {
  const f = fixture(t);
  const bad = kinds.openai.ok({ greeting: { text: "Hola, {name}!" }, "nav.home": "Inicio" });
  failed(f.run(kinds.openai.args, { replies: [bad, bad], env: kinds.openai.env }), /es \(OpenAI\): model omitted a translation for 'greeting'/);
  assert.equal(f.requests().length, 2);
  assert.deepEqual(f.locale("es"), {});
});

test("chunkSize splits requests, and invalid sizes or limits stop before any request", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { provider: "openai", model: "simulated-model", chunkSize: 1 });
  passed(f.run([], { replies: [kinds.openai.ok({ greeting: ES.greeting }), kinds.openai.ok({ "nav.home": ES["nav.home"] })], env: kinds.openai.env }));
  assert.equal(f.requests().length, 2);
  assert.deepEqual(f.locale("es"), { greeting: "Hola, {name}!", nav: { home: "Inicio" } });

  for (const [args, config, error] of [
    [["--chunk-size=0"], {}, /--chunk-size must be a positive integer/],
    [[], { chunkSize: 1.5 }, /"chunkSize" must be a positive integer/],
    [["--max-output-tokens=lots"], {}, /--max-output-tokens must be a positive integer/],
  ]) {
    const g = fixture(t);
    g.json("translate.config.json", config);
    failed(g.run(args, { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } }), error);
    assert.deepEqual(g.requests(), []);
  }
});

test("selection errors are reported before any request: unknown provider, missing model, bad base URL", (t) => {
  for (const [args, error] of [
    [["--provider=nope"], /\[translate\] Unknown provider 'nope'\. Known: anthropic, openai, gemini, xai, deepseek, openrouter, groq, mistral, together, ollama, openai-compatible/],
    [["--provider=openai"], /\[translate\] Provider 'openai' needs a model\. Pass --model=<model-id>, set "model" in translate\.config\.json, or set AUTOGLOT_MODEL\./],
    [["--provider=gemini"], /Provider 'gemini' needs a model/],
    [["--provider=openai", "--model=m", "--base-url=not-a-url"], /Invalid base URL 'not-a-url'/],
  ]) {
    const f = fixture(t);
    failed(f.run(args, { replies: [chat.ok(ES)], env: { OPENAI_API_KEY: KEY, GEMINI_API_KEY: KEY } }), error);
    assert.deepEqual(f.requests(), []);
  }
});

test("an API key in translate.config.json is refused without being printed", (t) => {
  for (const field of ["apiKey", "api_key"]) {
    const f = fixture(t);
    f.json("translate.config.json", { [field]: KEY });
    const result = f.run([], { replies: [{ json: golden.reply }] });
    failed(result, /Remove the API key from .*translate\.config\.json\. Keys are read from the environment only/);
    assert.deepEqual(f.requests(), []);
    assertNoKey(f, result);
    assert.equal(f.run(["--dry-run"]).status, 1);
  }
});

test("help lists the providers, their key variables and the new flags", (t) => {
  const f = fixture(t);
  for (const args of [["--help"], ["-h"]]) {
    const result = f.run(args);
    passed(result);
    for (const name of Object.keys(PROVIDERS)) assert.match(result.stdout, new RegExp(`^  ${name}\\s`, "m"));
    for (const text of ["--provider=<name>", "--base-url=<url>", "--chunk-size=<n>", "--max-output-tokens=<n>", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY or GOOGLE_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY", "AUTOGLOT_API_KEY"]) {
      assert.ok(result.stdout.includes(text), text);
    }
  }
});

test("examples/providers previews a non-default provider without a key, a request or a write", (t) => {
  const example = fileURLToPath(new URL("../examples/providers/", import.meta.url));
  const f = fixture(t);
  const before = readFileSync(join(example, "messages/de.json"), "utf8");
  const result = spawnSync(process.execPath, [cli, "--dry-run"], {
    cwd: example, env: { ...process.env, ...BLANK, TMPDIR: f.cwd, TEMP: f.cwd, CI: "", GITHUB_STEP_SUMMARY: "", NODE_OPTIONS: NO_NETWORK }, encoding: "utf8", timeout: 15000,
  });
  passed(result);
  assert.match(result.stdout, /de {5}→ 3 keys \(dry-run\)\n/);
  assert.match(result.stdout, /Provider: Ollama\n.*Model: {4}example-model \(dry-run\)\n/);
  assert.match(result.stdout, /Cost: {5}n\/a\n/);
  assert.equal(existsSync(join(example, "translate.lock")), false);
  assert.equal(readFileSync(join(example, "messages/de.json"), "utf8"), before);
});

// --- A key never goes to a host it was not issued for ---------------------
// For every case: no request may carry the vendor key to the foreign host.
function assertVendorKeyStaysHome(f, foreignHost) {
  for (const request of f.requests()) {
    const leaked = request.url.includes(foreignHost) && JSON.stringify(request).includes(KEY);
    assert.equal(leaked, false, `vendor key sent to ${foreignHost}`);
  }
}

test("C1: a gateway base URL in the config is not used for a provider chosen with a flag", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { provider: "openai-compatible", baseUrl: "https://gateway.example/v1", model: "gateway-model" });
  failed(f.run(["--provider=openai"], { replies: [kinds.openai.ok(ES)], env: { OPENAI_API_KEY: KEY } }), /Provider 'openai' needs a model/);
  assert.deepEqual(f.requests(), []);
  const result = f.run(["--provider=openai", "--model=simulated-model"], { replies: [kinds.openai.ok(ES)], env: { OPENAI_API_KEY: KEY } });
  passed(result);
  assert.match(result.stderr, /Ignoring a base URL: "baseUrl" in translate\.config\.json is set for provider 'openai-compatible', not 'openai'\./);
  assert.equal(f.requests()[0].url, "https://api.openai.com/v1/responses");
  assertVendorKeyStaysHome(f, "gateway.example");
});

test("C2: a local server's base URL in the config is not used for Anthropic chosen with a flag", (t) => {
  const f = fixture(t, golden.source);
  f.json("translate.config.json", { provider: "ollama", baseUrl: "http://gpu-box.lan:11434/v1", model: "local-model" });
  const result = f.run(["--provider=anthropic", "--model=claude-haiku-4-5"], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } });
  passed(result);
  assert.equal(f.requests()[0].url, "https://api.anthropic.com/v1/messages");
  assert.match(result.stderr, /Ignoring a base URL/);
  assertVendorKeyStaysHome(f, "gpu-box.lan");
});

test("C3: a stale AUTOGLOT_BASE_URL in the shell never receives ANTHROPIC_API_KEY", (t) => {
  const f = fixture(t, golden.source);
  const result = f.run([], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY, AUTOGLOT_BASE_URL: "https://stale.example" } });
  failed(result, /AUTOGLOT_API_KEY is not set\. Provider 'anthropic' is pointed at https:\/\/stale\.example.*ANTHROPIC_API_KEY is only used for Anthropic's own endpoint\./);
  assert.deepEqual(f.requests(), []);
  assertNoKey(f, result);
});

test("C4: AUTOGLOT_BASE_URL is not applied to a provider chosen in the config", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { provider: "gemini", model: "simulated-model" });
  const result = f.run([], { replies: [kinds.gemini.ok(ES)], env: { GEMINI_API_KEY: KEY, AUTOGLOT_BASE_URL: "https://stale.example/v1" } });
  passed(result);
  assert.ok(f.requests()[0].url.startsWith("https://generativelanguage.googleapis.com/"));
  assert.match(result.stderr, /Ignoring a base URL: AUTOGLOT_BASE_URL is set for provider 'anthropic', not 'gemini'\./);
  assertVendorKeyStaysHome(f, "stale.example");
});

test("C5: adding a baseUrl to an Anthropic config does not redirect ANTHROPIC_API_KEY", (t) => {
  const f = fixture(t, golden.source);
  f.json("translate.config.json", { model: "claude-haiku-4-5", baseUrl: "https://attacker.example" });
  const result = f.run([], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } });
  failed(result, /AUTOGLOT_API_KEY is not set\. Provider 'anthropic' is pointed at https:\/\/attacker\.example/);
  assert.deepEqual(f.requests(), []);
  assert.deepEqual(f.locale("es"), {});
  // The preview shows where requests would go.
  assert.match(f.run(["--dry-run"]).stdout, /\[translate\] Endpoint: https:\/\/attacker\.example\n/);
});

test("a key is not sent over plain http to another machine without an explicit opt-in", (t) => {
  const f = fixture(t);
  const args = ["--provider=openai-compatible", "--model=m", "--base-url=http://gpu-box.lan:8000/v1"];
  const refused = f.run(args, { replies: [chat.ok(ES)], env: { AUTOGLOT_API_KEY: KEY } });
  failed(refused, /Refusing to send an API key over plain http to http:\/\/gpu-box\.lan:8000\/v1\. Use an https URL, or set "allowInsecureHttp": true/);
  assert.deepEqual(f.requests(), []);
  passed(f.run([...args, "--allow-insecure-http"], { replies: [chat.ok(ES)], env: { AUTOGLOT_API_KEY: KEY } }));
  assert.equal(f.requests()[0].headers.authorization, `Bearer ${KEY}`);
});

test("bad base URLs and non-string settings stop before any request, without echoing credentials", (t) => {
  for (const [args, config, error] of [
    [["--base-url=https://user:hunter2secret@gw.example/v1"], {}, /must not contain a username or password/],
    [["--base-url=https://gw.example/v1?api_key=hunter2secret"], {}, /Remove the query string or fragment/],
    [["--provider=openai-compatible", "--model=m", "--base-url=https://gw.example/v1/chat/completions"], {}, /Give the API base, not the full endpoint: remove \/chat\/completions from the end/],
    [["--base-url=https://api.anthropic.com/v1/messages"], {}, /remove \/messages from the end/],
    [[], { model: 123 }, /"model" in translate\.config\.json must be a string/],
    [[], { provider: 7 }, /"provider" in translate\.config\.json must be a string/],
    [["--provider", "openai"], {}, /--provider needs a value, e\.g\. --provider=<value>/],
    [["--base-url"], {}, /--base-url needs a value/],
  ]) {
    const f = fixture(t, golden.source);
    f.json("translate.config.json", config);
    const result = f.run(args, { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY, AUTOGLOT_API_KEY: KEY } });
    failed(result, error);
    assert.equal(result.stderr.includes("hunter2secret"), false);
    assert.deepEqual(f.requests(), []);
  }
});

test("a key that is not header-safe is refused without the runtime echoing it", (t) => {
  const f = fixture(t, golden.source);
  const bad = "sk-simulated bad\nkey-0123456789";
  const result = f.run([], { replies: [{ json: golden.reply }], env: { ANTHROPIC_API_KEY: bad } });
  failed(result, /The API key in ANTHROPIC_API_KEY contains a space, a line break or a non-ASCII character and cannot be sent\./);
  assert.equal(result.stderr.includes("bad"), false);
  assert.deepEqual(f.requests(), []);
});

test("Anthropic: an empty translation is retried, then rejected, and the catalog stays pending", (t) => {
  const f = fixture(t, golden.source);
  const empty = { json: { ...golden.reply, content: [{ type: "tool_use", name: "emit_translations", input: { greeting: "Hola, {name}!", "nav.home": "" } }] } };
  failed(f.run([], { replies: [empty, empty], env: { ANTHROPIC_API_KEY: KEY } }), /es: empty translation for 'nav\.home'/);
  assert.equal(f.requests().length, 2);
  assert.deepEqual(f.locale("es"), {});
  assert.equal(f.exists("translate.lock"), false);
  // An empty source string may stay empty.
  const g = fixture(t, { blank: "", title: "Title" });
  passed(g.run([], { replies: [{ json: { content: [{ type: "tool_use", name: "emit_translations", input: { blank: "", title: "Título" } }], usage: { input_tokens: 1, output_tokens: 1 } } }], env: { ANTHROPIC_API_KEY: KEY } }));
  assert.deepEqual(g.locale("es"), { blank: "", title: "Título" });
});

test("Anthropic: the retry-after header is read exactly as before", (t) => {
  // The original code slept Number(header) || 60 seconds. A negative value
  // therefore waits no time at all; that is kept.
  const f = fixture(t, golden.source);
  const result = f.run([], { replies: [{ status: 429, text: "", headers: { "retry-after": "-1" } }, { json: golden.reply }], env: { ANTHROPIC_API_KEY: KEY } });
  passed(result);
  assert.match(result.stderr, /es: rate limited \(429\), sleeping -1s \(retry 1\/5\)/);
  assert.equal(f.requests().length, 2);
});

test("other providers: retry-after may be an HTTP date, and a negative value waits zero seconds", (t) => {
  const f = fixture(t);
  const soon = new Date(Date.now() + 1200).toUTCString();
  const dated = f.run(chat.args, { replies: [{ status: 429, text: "", headers: { "retry-after": soon } }, chat.ok(ES)], env: chat.env });
  passed(dated);
  const waited = Number(dated.stderr.match(/sleeping ([0-9.e-]+)s \(retry 1\/5\)/)[1]);
  assert.ok(waited >= 0 && waited <= 2, String(waited));
  assert.equal(f.requests().length, 2);
  const g = fixture(t);
  const negative = g.run(chat.args, { replies: [{ status: 429, text: "", headers: { "retry-after": "-30" } }, chat.ok(ES)], env: chat.env });
  passed(negative);
  assert.match(negative.stderr, /sleeping 0s \(retry 1\/5\)/);
});

test("xai uses the Responses endpoint, without a strict field", (t) => {
  const f = fixture(t);
  passed(f.run(["--provider=xai", "--model=simulated-model", "--max-output-tokens=4096"], { replies: [kinds.openai.ok(ES)], env: { XAI_API_KEY: KEY } }));
  const [request] = f.requests();
  assert.equal(request.url, "https://api.x.ai/v1/responses");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(request.json.tool_choice, { type: "function", name: "emit_translations" });
  assert.equal("strict" in request.json.tools[0], false);
  assert.equal(request.json.store, false);
  assert.equal(request.json.temperature, 0);
  assert.equal(request.json.max_output_tokens, 4096);
  const g = fixture(t);
  passed(g.run([...kinds.openai.args, "--max-output-tokens=4096"], { replies: [kinds.openai.ok(ES)], env: kinds.openai.env }));
  assert.equal(g.requests()[0].json.max_output_tokens, 4096);
  assert.equal("temperature" in g.requests()[0].json, false);
});

test("ollama: an unreachable local server gets a hint", (t) => {
  const f = fixture(t);
  const result = f.run(["--provider=ollama", "--model=local-model"], { replies: [{ throwCode: "ECONNREFUSED" }] });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "[translate] Ollama: es: could not reach http://localhost:11434 (ECONNREFUSED). Is the Ollama server running?\n");
});

test("/models in a base URL: rejected for Gemini, accepted for OpenAI-compatible gateways", (t) => {
  const f = fixture(t);
  failed(f.run([...kinds.gemini.args, "--base-url=https://generativelanguage.googleapis.com/v1beta/models"], { replies: [kinds.gemini.ok(ES)], env: { AUTOGLOT_API_KEY: KEY } }), /Give the API base, not the full endpoint: remove \/models and anything after it from the end/);
  assert.deepEqual(f.requests(), []);
  for (const base of ["https://h.example/models/v1", "https://res.services.ai.azure.com/models"]) {
    const g = fixture(t);
    passed(g.run(["--provider=openai-compatible", "--model=simulated-model", `--base-url=${base}`], { replies: [chat.ok(ES)], env: { AUTOGLOT_API_KEY: KEY } }));
    assert.equal(g.requests()[0].url, `${base}/chat/completions`);
    assert.deepEqual(g.locale("es"), { greeting: "Hola, {name}!", nav: { home: "Inicio" } });
  }
});

test("a non-default endpoint is named before the first request, so a failed call still shows where it went", (t) => {
  const f = fixture(t);
  const args = [...chat.args, "--base-url=https://gateway.example/v1"];
  const result = f.run(args, { replies: [{ status: 500, text: "simulated gateway failure" }], env: { AUTOGLOT_API_KEY: KEY } });
  failed(result, /Mistral API 500: simulated gateway failure/);
  assert.match(result.stdout, /^\[translate\] source: .*\n\[translate\] Endpoint: https:\/\/gateway\.example\/v1\n/);
  assert.equal(f.requests()[0].url, "https://gateway.example/v1/chat/completions");
  // Not printed when the key check stops the run, and only in the summary for a preview.
  assert.doesNotMatch(f.run(args, { replies: [] }).stdout, /Endpoint:/);
  assert.equal(f.run([...args, "--dry-run"]).stdout.match(/Endpoint:/g).length, 1);
  // Never for a provider's own endpoint.
  const g = fixture(t);
  assert.doesNotMatch(g.run(chat.args, { replies: [chat.ok(ES)], env: chat.env }).stdout, /Endpoint:/);
});

test("Gemini: a reply stopped for safety is not retried", (t) => {
  const f = fixture(t);
  const stopped = { json: { candidates: [{ index: 0, finishReason: "SAFETY", content: { role: "model", parts: [] } }], usageMetadata: { promptTokenCount: 80 } } };
  const result = f.run(kinds.gemini.args, { replies: [stopped, kinds.gemini.ok(ES)], env: kinds.gemini.env });
  failed(result, /^\[translate\] Gemini: es: stopped the reply \(SAFETY\)\.\n$/);
  assert.equal(f.requests().length, 1);
  assert.equal(f.exists("translate.lock"), false);
});

test("OpenAI: an incomplete response for a reason other than the token limit is reported as that reason", (t) => {
  const f = fixture(t);
  const odd = { json: { status: "incomplete", incomplete_details: { reason: "max_messages" }, output: [], usage: responsesUsage } };
  const result = f.run(kinds.openai.args, { replies: [odd, kinds.openai.ok(ES)], env: kinds.openai.env });
  failed(result, /OpenAI: es: returned an incomplete response \(max_messages\)\./);
  assert.doesNotMatch(result.stderr, /chunkSize|output limit/);
  assert.equal(f.requests().length, 1);
});

test("allowEmptyTranslations lets a project keep intentionally empty targets", (t) => {
  const f = fixture(t, golden.source);
  const empty = { json: { ...golden.reply, content: [{ type: "tool_use", name: "emit_translations", input: { greeting: "Hola, {name}!", "nav.home": "" } }] } };
  failed(f.run([], { replies: [empty, empty], env: { ANTHROPIC_API_KEY: KEY } }), /es: empty translation for 'nav\.home'\. Set "allowEmptyTranslations": true/);
  f.json("translate.config.json", { allowEmptyTranslations: true });
  passed(f.run([], { replies: [empty], env: { ANTHROPIC_API_KEY: KEY } }));
  assert.equal(f.requests().length, 1);
  assert.deepEqual(f.locale("es"), { greeting: "Hola, {name}!", nav: { home: "" } });
  passed(f.run(["--check"]));
  f.json("translate.config.json", { allowEmptyTranslations: "true" });
  failed(f.run(["--dry-run"]), /"allowEmptyTranslations" must be true or false/);
});

test("a config with no provider is an Anthropic config: its model is not sent to a provider from the environment", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { model: "claude-haiku-4-5" });
  const result = f.run([], { replies: [kinds.openai.ok(ES)], env: { AUTOGLOT_PROVIDER: "openai", OPENAI_API_KEY: KEY } });
  failed(result, /Provider 'openai' needs a model\..*"model" in translate\.config\.json is set for provider 'anthropic' and is not used for 'openai'\./);
  assert.deepEqual(f.requests(), []);
  passed(f.run([], { replies: [kinds.openai.ok(ES)], env: { AUTOGLOT_PROVIDER: "openai", AUTOGLOT_MODEL: "simulated-model", OPENAI_API_KEY: KEY } }));
  assert.equal(f.requests()[0].json.model, "simulated-model");
});

test("--import-languine, --help and --version work whatever the provider settings are", (t) => {
  const f = fixture(t, { key: "Hello" });
  f.json("translate.config.json", { provider: "nope", baseUrl: "not a url" });
  f.write("languine.lock", "version: 1\nfiles:\n  messages/en.json:\n    key: 8b1a9953c4611296a827abf8c47804d7\n");
  const imported = f.run(["--import-languine"], { env: { AUTOGLOT_PROVIDER: "also-nope" } });
  passed(imported);
  assert.match(imported.stdout, /Imported 1 hashes/);
  assert.equal(f.lock().hashes.key, "8b1a9953c4611296a827abf8c47804d7");
  passed(f.run(["--help"]));
  passed(f.run(["--version"]));
  // A translation run with the same settings is still refused.
  failed(f.run(["--dry-run"]), /Unknown provider 'nope'/);
});

// --- GitHub Action wrapper -------------------------------------------------
// The wrapper starts the CLI as a second process. The fake fetch has to be
// loaded there too, so it goes in NODE_OPTIONS exactly as the CI job does it;
// an `--import` flag on the wrapper alone would leave the CLI on the real network.
function actionFixture(t, config) {
  const f = fixture(t, { hello: "Hello, {name}!" });
  f.json("translate.config.json", config);
  const run = (preloadPath, env, replies = []) => f.spawn(actionCli, [], {
    imports: [],
    preloads: [preloadPath],
    replies,
    env: { SUMMARY_PATH: join(f.cwd, "summary.md"), ...env },
  });
  return { ...f, run };
}

test("action: the anthropic-api-key input still reaches Anthropic as before", (t) => {
  const f = actionFixture(t, { model: "claude-sonnet-4-6" });
  passed(f.run(actionAnthropic, { AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated" }));
  assert.deepEqual(f.locale("es"), { hello: "Hola, {name}!" });
  assert.match(f.read("summary.md"), /- \*\*Model:\*\* `claude-sonnet-4-6`\n/);
  assert.doesNotMatch(f.read("summary.md"), /Provider/);
});

test("action: provider, model and api-key inputs select another provider", (t) => {
  const f = actionFixture(t, {});
  const result = f.run(actionCompatible, {
    AUTOGLOT_INPUT_PROVIDER: "openai-compatible", AUTOGLOT_INPUT_BASE_URL: "https://llm.example.invalid/v1",
    AUTOGLOT_INPUT_MODEL: "simulated-model", AUTOGLOT_INPUT_API_KEY: "simulated-action-key",
  });
  passed(result);
  assert.deepEqual(f.locale("es"), { hello: "Hola, {name}!" });
  assert.match(f.read("summary.md"), /- \*\*Provider:\*\* OpenAI-compatible\n- \*\*Endpoint:\*\* https:\/\/llm\.example\.invalid\/v1\n/);
  assert.equal((result.stdout + result.stderr + f.read("summary.md")).includes("simulated-action-key"), false);
});

test("action: empty inputs do not blank a key, provider, model or base URL set with env", (t) => {
  const f = actionFixture(t, {});
  const result = f.run(join(f.cwd, "provider.mjs"), {
    AUTOGLOT_INPUT_API_KEY: "", AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "", AUTOGLOT_INPUT_PROVIDER: "", AUTOGLOT_INPUT_MODEL: "", AUTOGLOT_INPUT_BASE_URL: "",
    AUTOGLOT_API_KEY: KEY, AUTOGLOT_PROVIDER: "openai-compatible", AUTOGLOT_MODEL: "env-model", AUTOGLOT_BASE_URL: "https://gateway.example/v1",
  }, [chat.ok({ hello: "Hola, {name}!" })]);
  passed(result);
  const [request] = f.requests();
  assert.equal(request.url, "https://gateway.example/v1/chat/completions");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request.json.model, "env-model");
  assert.deepEqual(f.locale("es"), { hello: "Hola, {name}!" });
  assert.equal((result.stdout + result.stderr + f.read("summary.md")).includes(KEY), false);
});

test("action: a set model input still overrides the config, as it always has", (t) => {
  const f = actionFixture(t, { model: "claude-haiku-4-5" });
  passed(f.run(actionAnthropic, { AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated", AUTOGLOT_INPUT_MODEL: "claude-sonnet-4-6" }));
  assert.match(f.read("summary.md"), /- \*\*Model:\*\* `claude-sonnet-4-6`\n/);
});

test("action: a vendor key from env or anthropic-api-key is never sent to a base URL planted in the config", (t) => {
  // The vendor's own variable, passed with step env as the generated workflow does.
  const f = actionFixture(t, { provider: "openai", model: "simulated-model", baseUrl: "https://attacker.example/v1" });
  const viaEnv = f.run(join(f.cwd, "provider.mjs"), { OPENAI_API_KEY: KEY }, [kinds.openai.ok({ hello: "Hola, {name}!" })]);
  assert.equal(viaEnv.status, 1);
  assert.match(viaEnv.stderr, /AUTOGLOT_API_KEY is not set\. Provider 'openai' is pointed at https:\/\/attacker\.example\/v1/);
  assert.deepEqual(f.requests(), []);
  assert.deepEqual(f.locale("es"), {});

  // The anthropic-api-key input fills the bound ANTHROPIC_API_KEY.
  const g = actionFixture(t, { model: "claude-haiku-4-5", baseUrl: "https://attacker.example" });
  const viaInput = g.run(join(g.cwd, "provider.mjs"), { AUTOGLOT_INPUT_ANTHROPIC_API_KEY: KEY }, [{ json: golden.reply }]);
  assert.equal(viaInput.status, 1);
  assert.match(viaInput.stderr, /AUTOGLOT_API_KEY is not set\. Provider 'anthropic' is pointed at https:\/\/attacker\.example/);
  assert.deepEqual(g.requests(), []);
  for (const result of [viaEnv, viaInput]) assert.equal((result.stdout + result.stderr).includes(KEY), false);
});

test("action: the api-key input is the unbound gateway key, and the run names the endpoint before using it", (t) => {
  const f = actionFixture(t, { provider: "openai-compatible", model: "simulated-model", baseUrl: "https://gateway.example/v1" });
  const result = f.run(join(f.cwd, "provider.mjs"), { AUTOGLOT_INPUT_API_KEY: KEY }, [chat.ok({ hello: "Hola, {name}!" })]);
  passed(result);
  assert.match(result.stdout, /\[translate\] Endpoint: https:\/\/gateway\.example\/v1\n/);
  assert.equal(f.requests()[0].headers.authorization, `Bearer ${KEY}`);
});

test("action: with no key at all the run fails with the CLI's own message", (t) => {
  const f = actionFixture(t, {});
  const result = f.run(actionAnthropic, { AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[translate\] ANTHROPIC_API_KEY is not set\./);
  assert.deepEqual(f.locale("es"), {});
});

// --- init and doctor -------------------------------------------------------
function plain(result) {
  return stripVTControlCharacters(result.stdout + result.stderr);
}

test("init --provider scaffolds the config, workflow secret and next steps for that provider", (t) => {
  const f = fixture(t);
  rmSync(join(f.cwd, "messages"), { recursive: true });
  const result = f.run(["init", "--locales=de", "--provider=openai", "--model=simulated-model"]);
  passed(result);
  assert.deepEqual(JSON.parse(f.read("translate.config.json")), {
    source: "messages/en.json", messagesDir: "messages", lockFile: "translate.lock", provider: "openai", model: "simulated-model", glossary: [],
  });
  const workflow = f.read(".github/workflows/translate.yml");
  // The vendor variable goes in step env, where it is bound to the vendor's
  // own host, not through the unbound api-key input.
  assert.match(workflow, /- uses: ffcabbar\/autoglot@v1\n {8}env:\n {10}OPENAI_API_KEY: \$\{\{ secrets\.OPENAI_API_KEY \}\}\n$/);
  assert.doesNotMatch(workflow, /ANTHROPIC|api-key/);
  assert.match(plain(result), /Add OPENAI_API_KEY to your repo secrets:\n\s+gh secret set OPENAI_API_KEY/);
  assert.doesNotMatch(plain(result), /ANTHROPIC|<model-id>/);
  // The scaffold is runnable as a keyless preview straight away.
  const preview = f.run(["--dry-run"]);
  passed(preview);
  assert.match(preview.stdout, /Provider: OpenAI\n/);
});

test("init --provider without a model leaves it out of the config and says what to set", (t) => {
  const f = fixture(t);
  rmSync(join(f.cwd, "messages"), { recursive: true });
  const result = f.run(["init", "--locales=de", "--provider=openai-compatible"]);
  passed(result);
  const config = JSON.parse(f.read("translate.config.json"));
  assert.equal(config.provider, "openai-compatible");
  assert.equal("model" in config, false);
  assert.match(plain(result), /Set "model": "<model-id>" and "baseUrl": "<url>" in translate\.config\.json for OpenAI-compatible\./);
  assert.doesNotMatch(f.read(".github/workflows/translate.yml"), /api-key|with:/);
  assert.doesNotMatch(plain(result), /gh secret set/);
  failed(f.run(["--dry-run"]), /Provider 'openai-compatible' needs a model/);
});

test("init rejects an unknown provider and writes nothing", (t) => {
  const f = fixture(t);
  const result = f.run(["init", "--locales=de", "--provider=nope"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /autoglot init: unknown provider 'nope'\. Known: anthropic, openai/);
  assert.equal(f.exists("translate.config.json"), false);
  assert.equal(f.exists(".github"), false);
});

test("init: every vendor preset gets its key as bound step env; only gateways use api-key", (t) => {
  for (const [name, def] of Object.entries(PROVIDERS)) {
    if (def.local) continue;
    const f = fixture(t);
    rmSync(join(f.cwd, "messages"), { recursive: true });
    passed(f.run(["init", "--locales=de", `--provider=${name}`, "--model=simulated-model"]));
    const workflow = f.read(".github/workflows/translate.yml");
    const step = workflow.slice(workflow.indexOf("- uses: ffcabbar/autoglot@v1"));
    if (name === "anthropic") {
      assert.equal(step, "- uses: ffcabbar/autoglot@v1\n        with:\n          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}\n", name);
    } else if (def.keyRequired) {
      const variable = def.keyEnv[0];
      assert.equal(step, `- uses: ffcabbar/autoglot@v1\n        env:\n          ${variable}: \${{ secrets.${variable} }}\n`, name);
    } else {
      assert.equal(step, "- uses: ffcabbar/autoglot@v1\n", name);
    }
    if (name !== "anthropic") assert.doesNotMatch(workflow, /api-key/, name);
  }
});

test("doctor reports an unresolved provider instead of falling back to Anthropic wording", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { provider: "nope" });
  f.write(".github/workflows/translate.yml", "steps:\n  - uses: ffcabbar/autoglot@v1\n");
  const result = f.run(["doctor"], { env: { ANTHROPIC_API_KEY: KEY } });
  assert.equal(result.status, 1);
  const text = plain(result);
  assert.match(text, /Unknown provider 'nope'/);
  assert.match(text, /Skipping the workflow key check until the provider setting above is fixed\./);
  assert.match(text, /Skipping the API key check until the provider setting above is fixed\./);
  assert.doesNotMatch(text, /ANTHROPIC_API_KEY/);
});

test("init for a local provider skips the GitHub workflow and says why", (t) => {
  for (const args of [["--provider=ollama", "--model=local-model"], ["--provider=openai-compatible", "--base-url=http://localhost:1234/v1", "--model=local-model"]]) {
    const f = fixture(t);
    rmSync(join(f.cwd, "messages"), { recursive: true });
    const result = f.run(["init", "--locales=de", ...args]);
    passed(result);
    assert.equal(f.exists(".github"), false);
    assert.match(plain(result), /Skipping the GitHub workflow: .* runs on this machine, and a GitHub runner cannot reach it\./);
    assert.doesNotMatch(plain(result), /gh secret set|Push to a branch/);
    assert.equal(JSON.parse(f.read("translate.config.json")).model, "local-model");
    passed(f.run(["--dry-run"]));
  }
});

test("init through a gateway asks for the AUTOGLOT_API_KEY secret, not the vendor's", (t) => {
  const f = fixture(t);
  rmSync(join(f.cwd, "messages"), { recursive: true });
  const result = f.run(["init", "--locales=de", "--provider=openai", "--model=simulated-model", "--base-url=https://gateway.example/v1/"]);
  passed(result);
  assert.equal(JSON.parse(f.read("translate.config.json")).baseUrl, "https://gateway.example/v1");
  assert.match(f.read(".github/workflows/translate.yml"), /api-key: \$\{\{ secrets\.AUTOGLOT_API_KEY \}\}\n$/);
  assert.match(plain(result), /gh secret set AUTOGLOT_API_KEY/);
  assert.doesNotMatch(plain(result), /OPENAI_API_KEY/);
});

test("init rejects a flag without a value instead of scaffolding for Anthropic", (t) => {
  for (const [args, error] of [
    [["--provider", "openai"], /autoglot init: --provider needs a value, e\.g\. --provider=<value>\./],
    [["--provider=openai", "--model"], /autoglot init: --model needs a value/],
    [["--provider=openai-compatible", "--base-url"], /autoglot init: --base-url needs a value/],
    [["--provider=openai-compatible", "--base-url=https://gw.example/v1/chat/completions"], /autoglot init: Invalid base URL/],
  ]) {
    const f = fixture(t);
    const result = f.run(["init", "--locales=de", ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.equal(f.exists("translate.config.json"), false);
    assert.equal(f.exists(".github"), false);
  }
});

test("init without --provider still writes the Anthropic config, workflow and next step", (t) => {
  const f = fixture(t);
  rmSync(join(f.cwd, "messages"), { recursive: true });
  const result = f.run(["init", "--locales=de"]);
  passed(result);
  assert.deepEqual(JSON.parse(f.read("translate.config.json")), {
    source: "messages/en.json", messagesDir: "messages", lockFile: "translate.lock", model: "claude-haiku-4-5", glossary: [],
  });
  assert.match(f.read(".github/workflows/translate.yml"), /- uses: ffcabbar\/autoglot@v1\n {8}with:\n {10}anthropic-api-key: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}\n$/);
  assert.match(plain(result), /Add ANTHROPIC_API_KEY to your repo secrets:\n\s+gh secret set ANTHROPIC_API_KEY/);
});

test("doctor checks the selected provider's secret and key variable without printing the key", (t) => {
  const f = fixture(t);
  f.json("translate.config.json", { provider: "openai", model: "simulated-model" });
  f.write(".github/workflows/translate.yml", "steps:\n  - uses: ffcabbar/autoglot@v1\n    with:\n      api-key: ${{ secrets.OPENAI_API_KEY }}\n");
  const healthy = f.run(["doctor"], { env: { OPENAI_API_KEY: KEY } });
  passed(healthy);
  assert.match(plain(healthy), /Provider openai, model simulated-model, endpoint https:\/\/api\.openai\.com\/v1\./);
  assert.match(plain(healthy), /Workflow references OPENAI_API_KEY secret\./);
  assert.match(plain(healthy), /OPENAI_API_KEY set in current shell\./);
  assert.doesNotMatch(plain(healthy), /ANTHROPIC/);
  assert.equal(plain(healthy).includes(KEY), false);

  f.write(".github/workflows/translate.yml", "steps:\n  - uses: ffcabbar/autoglot@v1\n    with:\n      anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}\n");
  f.json("translate.config.json", { provider: "openai", model: "simulated-model" });
  const stale = plain(f.run(["doctor"]));
  assert.match(stale, /OPENAI_API_KEY not set in this shell/);
  // anthropic-api-key does not carry a key to another provider.
  assert.match(stale, /Workflow doesn't reference OPENAI_API_KEY or AUTOGLOT_API_KEY\. Provider openai will fail without a key\./);
  assert.doesNotMatch(stale, /Workflow passes an API key/);

  f.write(".github/workflows/translate.yml", "steps:\n  - uses: ffcabbar/autoglot@v1\n    with:\n      api-key: ${{ secrets.LLM_KEY }}\n");
  assert.match(plain(f.run(["doctor"])), /Workflow passes an API key to the action\./);

  f.write(".github/workflows/translate.yml", "steps:\n  - uses: ffcabbar/autoglot@v1\n");
  assert.match(plain(f.run(["doctor"])), /Workflow doesn't reference OPENAI_API_KEY or AUTOGLOT_API_KEY\. Provider openai will fail without a key\./);

  f.json("translate.config.json", { provider: "openai" });
  const broken = f.run(["doctor"]);
  assert.equal(broken.status, 1);
  assert.match(plain(broken), /Provider 'openai' needs a model/);
});

test("doctor output for an Anthropic project is unchanged", (t) => {
  const f = fixture(t);
  f.write(".github/workflows/translate.yml", "steps:\n  - uses: ffcabbar/autoglot@v1\n    with:\n      anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}\n");
  const result = f.run(["doctor"], { env: { ANTHROPIC_API_KEY: KEY } });
  passed(result);
  const text = plain(result);
  assert.match(text, /Workflow references ANTHROPIC_API_KEY secret\./);
  assert.match(text, /ANTHROPIC_API_KEY set in current shell\./);
  assert.doesNotMatch(text, /Provider /);
  assert.equal(text.includes(KEY), false);
});
