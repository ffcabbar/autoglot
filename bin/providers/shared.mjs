// Pieces every provider module shares. No provider-specific logic here.

export const TOOL_NAME = "emit_translations";

/**
 * A non-2xx provider response. `retryAfterSec` is the parsed retry hint when
 * the provider sent one, otherwise null. `body` is the raw response text; the
 * caller is responsible for scrubbing it before printing.
 */
export class ProviderError extends Error {
  constructor(message, { status, retryAfterSec = null, body = "" } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryAfterSec = retryAfterSec;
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

/**
 * POST a JSON request and return the parsed JSON body. Throws ProviderError
 * on a non-2xx status. `retryAfter(res, text)` lets a provider read a retry
 * hint from somewhere other than the `retry-after` header.
 */
export async function postJson({ url, headers, body }, { retryAfter } = {}) {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) {
    const text = await res.text();
    const header = Number(res.headers.get("retry-after"));
    const retryAfterSec = header || retryAfter?.(text) || null;
    throw new ProviderError(`${res.status}: ${text}`, { status: res.status, retryAfterSec, body: text });
  }
  return res.json();
}
