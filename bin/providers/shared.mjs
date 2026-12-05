// Pieces every provider module shares. No provider-specific logic here.

export const TOOL_NAME = "emit_translations";

/**
 * A provider request that did not produce a usable reply.
 *
 *   status         HTTP status, or null when there was no HTTP error (network
 *                  failure, unreadable body, or a refusal inside a 200 reply).
 *   retryAfterHeader  The raw `retry-after` header, or null.
 *   retryAfterBodySec A retry hint found in the error body, or null.
 *   retryable      false when waiting cannot help (quota or billing exhausted).
 *   body           Raw response text for HTTP errors. The caller scrubs it.
 *
 * When `status` is null, `message` is a complete, one-line explanation.
 */
export class ProviderError extends Error {
  constructor(message, { status = null, retryAfterHeader = null, retryAfterBodySec = null, retryable = true, body = "" } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryAfterHeader = retryAfterHeader;
    this.retryAfterBodySec = retryAfterBodySec;
    this.retryable = retryable;
    this.body = body;
  }
}

export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Open map of translated strings: every provider that accepts JSON Schema gets this. */
export function translationSchema() {
  return { type: "object", additionalProperties: { type: "string" } };
}

export function trimBaseUrl(baseUrl) {
  return String(baseUrl).replace(/\/+$/, "");
}

/** A JSON string of arguments, or an already-parsed object. Anything else is null. */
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

/**
 * `retry-after` as seconds: a number, or an HTTP date. Null when absent or
 * unreadable. The result may be zero or negative; the caller clamps it.
 */
export function parseRetryAfter(header, now = Date.now()) {
  if (header === null || header === undefined || String(header).trim() === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : (date - now) / 1000;
}

// Error types and codes that vendors document for "the account is out of
// quota or credit". A 429 carrying one of these will not clear by waiting.
//   OpenAI: insufficient_quota, credit_balance_exhausted, *_spend_limit_exceeded,
//           organization_usage_limit_exceeded
//   Gemini: quota_exceeded (daily quota), payment_required
const QUOTA_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "quota_exceeded",
  "payment_required",
]);

export function isQuotaError(text) {
  try {
    const error = JSON.parse(text)?.error;
    return [error?.type, error?.code].some((value) => typeof value === "string" && QUOTA_CODES.has(value.toLowerCase()));
  } catch {
    return false;
  }
}

function describeNetworkError(error) {
  const cause = error?.cause;
  const code = cause?.code || cause?.name;
  if (/redirect/i.test(`${error?.message} ${cause?.message}`)) return "redirect";
  return code ? String(code) : "network error";
}

/**
 * POST a JSON request and return the parsed JSON object. Throws ProviderError
 * for a non-2xx status, a network failure, a redirect, or a body that is not
 * a JSON object. `retryAfter(text)` lets a provider read a retry hint from
 * somewhere other than the `retry-after` header.
 *
 * Redirects are refused: following one would resend the API key header to
 * whatever host the redirect names.
 */
export async function postJson({ url, headers, body }, { retryAfter } = {}) {
  const { origin } = new URL(url);
  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), redirect: "error" });
  } catch (error) {
    const reason = describeNetworkError(error);
    throw new ProviderError(reason === "redirect"
      ? `${origin} answered with a redirect. autoglot does not follow redirects, so the API key is not sent to another host. Check the base URL.`
      : `could not reach ${origin} (${reason}).`, { body: "unreachable" });
  }
  if (!res.ok) {
    const text = await res.text();
    throw new ProviderError(`${res.status}: ${text}`, {
      status: res.status,
      retryAfterHeader: res.headers.get("retry-after"),
      retryAfterBodySec: retryAfter?.(text) ?? null,
      retryable: !(res.status === 429 && isQuotaError(text)), body: text,
    });
  }
  let json;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  if (!isPlainObject(json)) {
    throw new ProviderError(`${origin} returned a ${res.status} response that is not a JSON object. Check that the base URL points at the API.`);
  }
  return json;
}

/**
 * Turn a parsed reply into the module's return value. A reply the provider
 * marked as refused, blocked or failed carries `failure`; that becomes an
 * error here so it is never retried at the user's cost.
 */
export function finish(parsed) {
  if (parsed.failure) throw new ProviderError(parsed.failure);
  return parsed;
}
