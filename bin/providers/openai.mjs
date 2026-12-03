// OpenAI-compatible Chat Completions with a forced function call.
//
// One module serves OpenAI itself and every vendor that copies the Chat
// Completions wire format; the differences between them (base URL, which
// token-limit parameter exists, whether `temperature` and a named
// `tool_choice` are accepted) live in the presets in ./index.mjs.
//
// The translated strings come back as `tool_calls[].function.arguments`,
// which is a JSON *string* the model wrote. Vendors document that it is not
// guaranteed to be valid JSON, so anything that does not parse to a plain
// object is reported as `translations: null` and never scraped from prose.

import { TOOL_NAME, isPlainObject, postJson, translationSchema, trimBaseUrl } from "./shared.mjs";

export function buildRequest({ model, system, user, toolDescription, apiKey, baseUrl, maxOutputTokens, temperature, options = {} }) {
  const { maxTokensParam = "max_tokens", forceToolChoice = true } = options;
  const body = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    tools: [{
      type: "function",
      function: {
        name: TOOL_NAME,
        description: toolDescription,
        parameters: translationSchema(),
      },
    }],
  };
  if (forceToolChoice) body.tool_choice = { type: "function", function: { name: TOOL_NAME } };
  if (maxOutputTokens) body[maxTokensParam] = maxOutputTokens;
  if (temperature !== null && temperature !== undefined) body.temperature = temperature;
  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return { url: `${trimBaseUrl(baseUrl)}/chat/completions`, headers, body };
}

export function parseArguments(args) {
  let value = args;
  if (typeof args === "string") {
    try {
      value = JSON.parse(args);
    } catch {
      return null;
    }
  }
  return isPlainObject(value) ? value : null;
}

export function parseResponse(body) {
  const choice = body.choices?.[0];
  const call = choice?.message?.tool_calls?.find((c) => c?.function?.name === TOOL_NAME);
  return {
    translations: call ? parseArguments(call.function.arguments) : null,
    usage: {
      input_tokens: body.usage?.prompt_tokens ?? 0,
      output_tokens: body.usage?.completion_tokens ?? 0,
    },
    // `model_length` is Mistral's name for running out of context window.
    truncated: choice?.finish_reason === "length" || choice?.finish_reason === "model_length",
    raw: JSON.stringify(choice?.message ?? body.error ?? null),
  };
}

export async function request(params) {
  return parseResponse(await postJson(buildRequest(params)));
}
