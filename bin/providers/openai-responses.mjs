// OpenAI Responses API with a forced function call.
//
// OpenAI's newest models accept Chat Completions for plain text but need the
// Responses API for tool calling, so the `openai` provider uses it. xAI
// documents the same request and reply shapes at /v1/responses and calls its
// Chat Completions endpoint legacy, so the `xai` preset uses this module too.
//
// Differences from Chat Completions that matter here:
//   - the function tool is flat ({ type, name, description, parameters });
//   - the system prompt goes in `instructions`;
//   - the call arrives as an `output` item of type "function_call" whose
//     `arguments` is a JSON string;
//   - a cut-off reply has `status: "incomplete"`;
//   - the provider keeps the response as retrievable application state
//     unless `store` is false.

import { TOOL_NAME, finish, parseArguments, postJson, translationSchema, trimBaseUrl } from "./shared.mjs";

export function buildRequest({ model, system, user, toolDescription, apiKey, baseUrl, maxOutputTokens, temperature, options = {} }) {
  const { strictField = true, extraBody = {} } = options;
  const tool = { type: "function", name: TOOL_NAME, description: toolDescription, parameters: translationSchema() };
  // Without this OpenAI tries to rewrite the schema into strict mode, which
  // has no way to express an open map of keys.
  if (strictField) tool.strict = false;
  const body = {
    model,
    instructions: system,
    input: user,
    tools: [tool],
    tool_choice: { type: "function", name: TOOL_NAME },
    parallel_tool_calls: false,
    // Turns off stored application state (the response object that could be
    // fetched or continued later). It does not change the provider's own
    // data retention, such as abuse monitoring.
    store: false,
  };
  if (maxOutputTokens) body.max_output_tokens = maxOutputTokens;
  if (temperature !== null && temperature !== undefined) body.temperature = temperature;
  Object.assign(body, extraBody);
  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return { url: `${trimBaseUrl(baseUrl)}/responses`, headers, body };
}

export function parseResponse(body) {
  const output = Array.isArray(body.output) ? body.output : [];
  const call = output.find((item) => item?.type === "function_call" && item.name === TOOL_NAME);
  const refusal = output
    .flatMap((item) => (item?.type === "message" && Array.isArray(item.content) ? item.content : []))
    .find((part) => part?.type === "refusal");
  const reason = body.incomplete_details?.reason;
  let failure;
  if (body.error) failure = `returned an error: ${body.error.message ?? JSON.stringify(body.error)}`;
  else if (body.status === "failed") failure = "reported that the response failed.";
  else if (refusal) failure = `refused the request: ${refusal.refusal ?? "no reason given"}`;
  else if (body.status === "incomplete" && reason === "content_filter") failure = "stopped the reply with its content filter.";
  // Only a token-limit stop is a truncation the user can fix with chunkSize.
  else if (body.status === "incomplete" && reason !== "max_output_tokens") failure = `returned an incomplete response (${reason ?? "no reason given"}).`;
  return {
    translations: call ? parseArguments(call.arguments) : null,
    usage: {
      input_tokens: body.usage?.input_tokens ?? 0,
      output_tokens: body.usage?.output_tokens ?? 0,
    },
    truncated: body.status === "incomplete" && reason === "max_output_tokens",
    raw: JSON.stringify(output),
    failure,
  };
}

export async function request(params) {
  return finish(parseResponse(await postJson(buildRequest(params))));
}
