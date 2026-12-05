// Google Gemini API (`models.generateContent`) with forced function calling.
//
// `toolConfig.functionCallingConfig.mode: "ANY"` constrains the model to
// predict a function call, and `allowedFunctionNames` pins which one. The
// arguments come back as a JSON object (`functionCall.args`), not a string.

import { TOOL_NAME, finish, isPlainObject, postJson, translationSchema, trimBaseUrl } from "./shared.mjs";

export function buildRequest({ model, system, user, toolDescription, apiKey, baseUrl, maxOutputTokens, temperature }) {
  const generationConfig = {};
  if (temperature !== null && temperature !== undefined) generationConfig.temperature = temperature;
  if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    tools: [{
      functionDeclarations: [{
        name: TOOL_NAME,
        description: toolDescription,
        parametersJsonSchema: translationSchema(),
      }],
    }],
    toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [TOOL_NAME] } },
  };
  if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;
  const id = String(model).replace(/^models\//, "");
  return {
    url: `${trimBaseUrl(baseUrl)}/models/${encodeURIComponent(id)}:generateContent`,
    // The key goes in a header, never in the query string, so it cannot end
    // up in a logged URL.
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body,
  };
}

// Finish reasons that mean the reply was withheld or cut by policy. The same
// request would be stopped again, so these are not retried.
// MALFORMED_FUNCTION_CALL is not here: it is the model writing a bad call,
// which can succeed on a second try, so it keeps the single retry.
const BLOCKED_FINISH = new Set([
  "SAFETY", "RECITATION", "LANGUAGE", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII",
  "ESCALATION", "PUP_LIMITED_DISABLED", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION",
]);

export function parseResponse(body) {
  const candidate = body.candidates?.[0];
  const part = candidate?.content?.parts?.find((p) => p?.functionCall?.name === TOOL_NAME);
  const usage = body.usageMetadata ?? {};
  // A blocked prompt comes back as a 200 with no candidates. Asking again
  // would be blocked again.
  const blockReason = body.promptFeedback?.blockReason;
  let failure;
  if (blockReason) failure = `blocked the prompt (${blockReason}).`;
  else if (!candidate) failure = "returned no candidates.";
  else if (BLOCKED_FINISH.has(candidate.finishReason)) failure = `stopped the reply (${candidate.finishReason}).`;
  return {
    translations: part && isPlainObject(part.functionCall.args) ? part.functionCall.args : null,
    usage: {
      input_tokens: usage.promptTokenCount ?? 0,
      // Thinking tokens are reported separately from the candidate tokens.
      output_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
    },
    truncated: candidate?.finishReason === "MAX_TOKENS" || candidate?.finishReason === "CONTINUATION",
    raw: JSON.stringify(candidate ?? body.promptFeedback ?? null),
    failure,
  };
}

// Google APIs can attach a google.rpc.RetryInfo detail ("retryDelay": "34s")
// to a 429 body. Used only when there is no `retry-after` header.
export function retryDelayFromBody(text) {
  try {
    const details = JSON.parse(text)?.error?.details;
    const delay = Array.isArray(details) ? details.find((d) => typeof d?.retryDelay === "string")?.retryDelay : null;
    const seconds = delay ? Number.parseFloat(delay) : NaN;
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    return null;
  }
}

export async function request(params) {
  return finish(parseResponse(await postJson(buildRequest(params), { retryAfter: retryDelayFromBody })));
}
