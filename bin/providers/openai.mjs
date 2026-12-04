// OpenAI-compatible Chat Completions with a forced function call.
//
// This is the wire format most vendors and local servers copy. The
// differences between them (base URL, which token-limit parameter exists,
// whether `temperature` and a named `tool_choice` are accepted, extra body
// fields) live in the presets in ./index.mjs. OpenAI itself is served by
// ./openai-responses.mjs.
//
// The translated strings come back as `tool_calls[].function.arguments`,
// which is a JSON *string* the model wrote. Vendors document that it is not
// guaranteed to be valid JSON, so anything that does not parse to a plain
// object is reported as `translations: null` and never scraped from prose.

import { TOOL_NAME, finish, parseArguments, postJson, translationSchema, trimBaseUrl } from "./shared.mjs";

export { parseArguments };

export function buildRequest({ model, system, user, toolDescription, apiKey, baseUrl, maxOutputTokens, temperature, options = {} }) {
  const { maxTokensParam = "max_tokens", forceToolChoice = true, extraBody = {} } = options;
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
  Object.assign(body, extraBody);
  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return { url: `${trimBaseUrl(baseUrl)}/chat/completions`, headers, body };
}

function errorText(error) {
  if (typeof error === "string") return error;
  return typeof error?.message === "string" ? error.message : JSON.stringify(error);
}

export function parseResponse(body) {
  const choice = body.choices?.[0];
  const message = choice?.message;
  const call = message?.tool_calls?.find((c) => c?.function?.name === TOOL_NAME);
  // Some gateways report a failed generation inside a 200 reply.
  let failure;
  if (body.error) failure = `returned an error: ${errorText(body.error)}`;
  else if (choice?.finish_reason === "error") failure = `returned an error: ${errorText(choice.error ?? "generation failed")}`;
  else if (typeof message?.refusal === "string" && message.refusal) failure = `refused the request: ${message.refusal}`;
  else if (choice?.finish_reason === "content_filter") failure = "stopped the reply with its content filter.";
  return {
    translations: call ? parseArguments(call.function.arguments) : null,
    usage: {
      input_tokens: body.usage?.prompt_tokens ?? 0,
      output_tokens: body.usage?.completion_tokens ?? 0,
    },
    // `model_length` is Mistral's name for running out of context window.
    truncated: choice?.finish_reason === "length" || choice?.finish_reason === "model_length",
    raw: JSON.stringify(message ?? null),
    failure,
  };
}

export async function request(params) {
  return finish(parseResponse(await postJson(buildRequest(params))));
}
