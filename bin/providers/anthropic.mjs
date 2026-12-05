// Anthropic Messages API with forced tool use.
//
// Forced tool use returns `input` as a pre-parsed object, so the model cannot
// corrupt the wire format with unescaped characters (e.g. a Lithuanian
// translation closing a quoted word with ASCII " instead of U+201D).
//
// The request built here is byte-for-byte what autoglot has always sent;
// tests/providers.test.mjs pins it against a recording of the 0.4.3 request.

import { TOOL_NAME, isPlainObject, postJson, translationSchema, trimBaseUrl } from "./shared.mjs";

export function buildRequest({ model, system, user, toolDescription, apiKey, baseUrl, maxOutputTokens, temperature }) {
  const body = { model, max_tokens: maxOutputTokens };
  if (temperature !== null && temperature !== undefined) body.temperature = temperature;
  body.system = system;
  body.messages = [{ role: "user", content: user }];
  body.tools = [{
    name: TOOL_NAME,
    description: toolDescription,
    input_schema: translationSchema(),
  }];
  body.tool_choice = { type: "tool", name: TOOL_NAME };
  return {
    // The base URL is the API root. A trailing /v1 is accepted too, so both
    // https://host and https://host/v1 end at /v1/messages.
    url: `${trimBaseUrl(baseUrl).replace(/\/v1$/, "")}/v1/messages`,
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body,
  };
}

export function parseResponse(body) {
  const toolUse = body.content?.find((c) => c.type === "tool_use" && c.name === TOOL_NAME);
  return {
    translations: toolUse && isPlainObject(toolUse.input) ? toolUse.input : null,
    usage: {
      input_tokens: body.usage?.input_tokens ?? 0,
      output_tokens: body.usage?.output_tokens ?? 0,
    },
    truncated: body.stop_reason === "max_tokens",
    raw: JSON.stringify(body.content),
  };
}

export async function request(params) {
  return parseResponse(await postJson(buildRequest(params)));
}
