// Simulated OpenAI-compatible endpoint for the composite action's
// `provider`, `base-url` and `api-key` inputs. No network, no real key.
import assert from "node:assert/strict";

globalThis.fetch = async (url, request) => {
  assert.equal(url, "https://llm.example.invalid/v1/chat/completions");
  assert.equal(request.headers.authorization, "Bearer simulated-action-key");
  const body = JSON.parse(request.body);
  assert.equal(body.model, "simulated-model");
  assert.deepEqual(body.tool_choice, { type: "function", function: { name: "emit_translations" } });
  assert.deepEqual(JSON.parse(body.messages[1].content.split("\n\nTranslate:\n")[1]), {
    hello: "Hello, {name}!",
  });
  return Response.json({
    choices: [{
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        tool_calls: [{
          id: "call_simulated",
          type: "function",
          function: { name: "emit_translations", arguments: JSON.stringify({ hello: "Hola, {name}!" }) },
        }],
      },
    }],
    usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
  });
};
