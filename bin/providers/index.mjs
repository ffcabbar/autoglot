// Provider registry and selection.
//
// A provider is a wire format (`api`) plus the facts that differ between
// vendors: base URL, which environment variable holds the key, and which
// optional request parameters the vendor documents. Vendors that speak the
// OpenAI Chat Completions format are presets of ./openai.mjs, not copies.
//
// API keys are read from the environment only. They are never read from
// translate.config.json and never accepted as a CLI flag. A vendor's own key
// variable is used only for that vendor's own endpoint: once the base URL
// points anywhere else, only AUTOGLOT_API_KEY is read, so a key can never be
// sent to a host it was not issued for.

import * as anthropic from "./anthropic.mjs";
import * as openai from "./openai.mjs";
import * as openaiResponses from "./openai-responses.mjs";
import * as gemini from "./gemini.mjs";

export { ProviderError, TOOL_NAME } from "./shared.mjs";

const APIS = { anthropic, openai, "openai-responses": openaiResponses, gemini };

/** Works for every provider, and the only variable read for a custom endpoint. */
export const GENERIC_KEY_ENV = "AUTOGLOT_API_KEY";

// Field notes
//   keyEnv          Vendor variables, in lookup order. keyEnv[0] is the name shown in help and errors.
//   keyRequired     false for endpoints that can run without a key (local servers, self-hosted gateways).
//   defaultModel    Only Anthropic has one. Every other provider needs an explicit model.
//   maxOutputTokens Sent by default. Anthropic requires the parameter; elsewhere the provider's own
//                   default applies unless the user sets `maxOutputTokens`.
//   temperature     Sent by default, or null when the vendor's current models reject or ignore it.
//   options         Passed to the wire-format module.
export const PROVIDERS = {
  anthropic: {
    label: "Anthropic",
    api: "anthropic",
    baseUrl: "https://api.anthropic.com",
    keyEnv: ["ANTHROPIC_API_KEY"],
    keyRequired: true,
    defaultModel: "claude-haiku-4-5",
    maxOutputTokens: 8192,
    temperature: 0,
  },
  openai: {
    label: "OpenAI",
    // Responses API: OpenAI's newest models need it for tool calling.
    api: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    keyEnv: ["OPENAI_API_KEY"],
    keyRequired: true,
    // OpenAI's migration guide says to omit temperature for current models.
    temperature: null,
  },
  gemini: {
    label: "Gemini",
    api: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    // Google's docs: if both are set, GOOGLE_API_KEY takes precedence.
    keyEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    keyLookup: ["GOOGLE_API_KEY", "GEMINI_API_KEY"],
    keyRequired: true,
    temperature: 0,
  },
  xai: {
    label: "xAI",
    // xAI documents /v1/responses with the same shapes and calls Chat Completions legacy.
    api: "openai-responses",
    baseUrl: "https://api.x.ai/v1",
    keyEnv: ["XAI_API_KEY"],
    keyRequired: true,
    temperature: 0,
    // xAI's reference does not list a `strict` field on function tools.
    options: { strictField: false },
  },
  deepseek: {
    label: "DeepSeek",
    api: "openai",
    baseUrl: "https://api.deepseek.com",
    keyEnv: ["DEEPSEEK_API_KEY"],
    keyRequired: true,
    temperature: 0,
    // Thinking mode is on by default and rejects a named tool choice with a 400.
    options: { extraBody: { thinking: { type: "disabled" } } },
  },
  openrouter: {
    label: "OpenRouter",
    api: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    keyEnv: ["OPENROUTER_API_KEY"],
    keyRequired: true,
    temperature: 0,
  },
  groq: {
    label: "Groq",
    api: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    keyEnv: ["GROQ_API_KEY"],
    keyRequired: true,
    temperature: 0,
    options: { maxTokensParam: "max_completion_tokens" },
  },
  mistral: {
    label: "Mistral",
    api: "openai",
    baseUrl: "https://api.mistral.ai/v1",
    keyEnv: ["MISTRAL_API_KEY"],
    keyRequired: true,
    temperature: 0,
  },
  together: {
    label: "Together AI",
    api: "openai",
    baseUrl: "https://api.together.ai/v1",
    keyEnv: ["TOGETHER_API_KEY"],
    keyRequired: true,
    temperature: 0,
  },
  ollama: {
    label: "Ollama",
    api: "openai",
    baseUrl: "http://localhost:11434/v1",
    keyEnv: [],
    keyRequired: false,
    temperature: 0,
    // Ollama's OpenAI-compatible endpoint lists `tool_choice` as unsupported.
    // The call cannot be forced, so a reply without it fails closed.
    options: { forceToolChoice: false },
    local: true,
    unreachableHint: "Is the Ollama server running?",
  },
  "openai-compatible": {
    label: "OpenAI-compatible",
    api: "openai",
    baseUrl: null,
    keyEnv: [],
    keyRequired: false,
    temperature: 0,
  },
};

export const PROVIDER_NAMES = Object.keys(PROVIDERS);

const present = (value) => typeof value === "string" && value.trim() !== "";

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** True when the base URL is not the vendor's own endpoint host. */
export function isCustomEndpoint(def, baseUrl) {
  return !def.baseUrl || originOf(baseUrl) !== originOf(def.baseUrl);
}

/** Origin and path of a base URL. Validation guarantees it holds no credentials or query. */
export function displayEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function isLoopback(baseUrl) {
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * The first non-empty key for this provider. AUTOGLOT_API_KEY always counts.
 * The vendor variable(s) count only when `baseUrl` is the vendor's own
 * endpoint. Returns `{ key, source }`, or `{ key: "", source: null }`.
 */
export function resolveApiKey(def, env = process.env, baseUrl = def.baseUrl) {
  const vendor = isCustomEndpoint(def, baseUrl) ? [] : (def.keyLookup ?? def.keyEnv);
  for (const name of [GENERIC_KEY_ENV, ...vendor]) {
    if (present(env[name])) return { key: env[name].trim(), source: name };
  }
  return { key: "", source: null };
}

/** The variable names a user can set for this provider at this endpoint, most specific first. */
export function keyNames(def, baseUrl = def.baseUrl) {
  return [...(isCustomEndpoint(def, baseUrl) ? [] : def.keyEnv), GENERIC_KEY_ENV];
}

function positiveInteger(value, name) {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive integer.`);
  return n;
}

const PASTED_PATHS = [
  [/\/chat\/completions$/i, "/chat/completions"],
  [/\/responses$/i, "/responses"],
  [/\/messages$/i, "/messages"],
  [/:generateContent$/i, "the model and :generateContent"],
];
// Gemini only: its base stops before /models. Other APIs can legitimately
// have /models in a gateway path (https://host/models/v1).
const GEMINI_PASTED_PATHS = [[/\/models(\/[^/]*)?$/i, "/models and anything after it"]];

/**
 * Normalize and validate a base URL. Returns it without trailing slashes.
 * `api` is the provider's wire format; it selects the format-specific checks.
 */
export function checkBaseUrl(baseUrl, api) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch { /* reported below */ }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new Error(`Invalid base URL '${baseUrl}'. Use an http(s) URL such as https://api.example.com/v1.`);
  }
  // Never echo a URL that carries credentials.
  if (url.username || url.password) {
    throw new Error("The base URL must not contain a username or password. Pass the key through the environment instead.");
  }
  if (url.search || url.hash) {
    throw new Error(`Invalid base URL '${url.origin}${url.pathname}…'. Remove the query string or fragment.`);
  }
  const trimmed = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  for (const [pattern, text] of [...PASTED_PATHS, ...(api === "gemini" ? GEMINI_PASTED_PATHS : [])]) {
    if (pattern.test(trimmed)) {
      throw new Error(`Invalid base URL '${trimmed}'. Give the API base, not the full endpoint: remove ${text} from the end.`);
    }
  }
  return trimmed;
}

const LAYERS = [
  { name: "flag", describe: (flag) => `--${flag}` },
  { name: "config", describe: (flag, field) => `"${field}" in translate.config.json` },
  { name: "env", describe: (flag, field, variable) => variable },
];

/**
 * Pick the provider, model and endpoint.
 *
 * Each setting is looked up as CLI flag > translate.config.json > environment
 * > built-in default. A model or base URL is only used if the layer it comes
 * from was written for the provider that ends up selected: a `baseUrl` in the
 * config for one provider is not applied to another provider chosen with a
 * flag, and neither is its model. Ignored values are reported in `warnings`.
 *
 * Throws an Error with a user-facing message on any invalid setting. Does not
 * look at API keys: `--check` and `--dry-run` never need one.
 */
export function resolveProvider({ args = {}, config = {}, env = process.env } = {}) {
  config = config ?? {};
  const read = (flag, field, variable) => {
    if (args[flag] === true) throw new Error(`--${flag} needs a value, e.g. --${flag}=<value>.`);
    if (config[field] !== undefined && config[field] !== null && typeof config[field] !== "string") {
      throw new Error(`"${field}" in translate.config.json must be a string.`);
    }
    return [args[flag], config[field], env[variable]].map((value) => (present(value) ? value.trim() : null));
  };
  const providers = read("provider", "provider", "AUTOGLOT_PROVIDER");
  const models = read("model", "model", "AUTOGLOT_MODEL");
  const baseUrls = read("base-url", "baseUrl", "AUTOGLOT_BASE_URL");

  const name = providers.find(Boolean) ?? "anthropic";
  if (!Object.hasOwn(PROVIDERS, name)) {
    throw new Error(`Unknown provider '${name}'. Known: ${PROVIDER_NAMES.join(", ")}`);
  }
  const def = PROVIDERS[name];

  // The provider each layer was written for. A flag applies to whatever
  // provider ends up selected. A config file or an environment without a
  // provider of its own was written for Anthropic, the default: a config that
  // only says "model": "claude-haiku-4-5" must not lend that id to a provider
  // picked with AUTOGLOT_PROVIDER or the Action's provider input.
  const intended = (index) => (index === 0 ? name : providers[index] ?? "anthropic");
  const warnings = [];
  const ignored = [];
  const pick = (values, flag, field, variable) => {
    for (const [index, value] of values.entries()) {
      if (!value) continue;
      if (intended(index) === name) return value;
      const note = `${LAYERS[index].describe(flag, field, variable)} is set for provider '${intended(index)}'`;
      ignored.push({ field, note });
    }
    return null;
  };

  const model = pick(models, "model", "model", "AUTOGLOT_MODEL") ?? def.defaultModel ?? null;
  if (!model) {
    const skipped = ignored.filter((entry) => entry.field === "model").map((entry) => ` ${entry.note} and is not used for '${name}'.`).join("");
    throw new Error(
      `Provider '${name}' needs a model. Pass --model=<model-id>, set "model" in translate.config.json, or set AUTOGLOT_MODEL.${skipped}`,
    );
  }

  const chosenUrl = pick(baseUrls, "base-url", "baseUrl", "AUTOGLOT_BASE_URL");
  for (const entry of ignored.filter((item) => item.field === "baseUrl")) {
    warnings.push(`Ignoring a base URL: ${entry.note}, not '${name}'.`);
  }
  if (!chosenUrl && !def.baseUrl) {
    throw new Error(
      `Provider '${name}' needs a base URL. Pass --base-url=<url>, set "baseUrl" in translate.config.json, or set AUTOGLOT_BASE_URL.`,
    );
  }
  const baseUrl = checkBaseUrl(chosenUrl ?? def.baseUrl, def.api);

  let maxOutputTokens = def.maxOutputTokens ?? null;
  if (args["max-output-tokens"] !== undefined) {
    maxOutputTokens = positiveInteger(args["max-output-tokens"], "--max-output-tokens");
  } else if (config.maxOutputTokens !== undefined) {
    maxOutputTokens = positiveInteger(config.maxOutputTokens, '"maxOutputTokens"');
  }

  let temperature = def.temperature;
  if (config.temperature !== undefined) {
    if (config.temperature !== null && !(Number.isFinite(config.temperature) && config.temperature >= 0)) {
      throw new Error('"temperature" must be a non-negative number, or null to leave it out of the request.');
    }
    temperature = config.temperature;
  }

  for (const field of ["allowInsecureHttp", "allowEmptyTranslations"]) {
    if (config[field] !== undefined && typeof config[field] !== "boolean") {
      throw new Error(`"${field}" must be true or false.`);
    }
  }

  return {
    name,
    label: def.label,
    def,
    model,
    baseUrl,
    // Set only when the endpoint is not the provider's own default.
    endpoint: baseUrl === (def.baseUrl ? checkBaseUrl(def.baseUrl) : null) ? null : displayEndpoint(baseUrl),
    customEndpoint: isCustomEndpoint(def, baseUrl),
    allowInsecureHttp: args["allow-insecure-http"] === true || config.allowInsecureHttp === true,
    maxOutputTokens,
    temperature,
    options: def.options ?? {},
    warnings,
    request: APIS[def.api].request,
  };
}

// Visible ASCII only: anything else cannot be sent in an HTTP header, and the
// runtime's own error for it would print the value.
const HEADER_SAFE = /^[\x21-\x7e]+$/;

/**
 * Resolve the key for a run that is about to send requests. Throws an Error
 * with a user-facing message; no message ever contains a key.
 */
export function requireApiKey(provider, env = process.env) {
  const { def, baseUrl } = provider;
  const { key, source } = resolveApiKey(def, env, baseUrl);
  if (!key) {
    if (!def.keyRequired) return "";
    const [name, ...others] = keyNames(def, baseUrl);
    if (provider.customEndpoint) {
      const unused = def.keyEnv.length ? ` ${def.keyEnv.join(" and ")} ${def.keyEnv.length > 1 ? "are" : "is"} only used for ${def.label}'s own endpoint.` : "";
      throw new Error(`${GENERIC_KEY_ENV} is not set. Provider '${provider.name}' is pointed at ${displayEndpoint(baseUrl)}, so set ${GENERIC_KEY_ENV} (Action input: api-key) to the key for that endpoint.${unused}`);
    }
    throw new Error(provider.name === "anthropic"
      ? `${name} is not set.`
      : `${name} is not set. Provider '${provider.name}' needs an API key: set ${name} (or ${others.join(" or ")}).`);
  }
  if (!HEADER_SAFE.test(key)) {
    throw new Error(`The API key in ${source} contains a space, a line break or a non-ASCII character and cannot be sent. Check the value for stray quotes or whitespace.`);
  }
  if (new URL(baseUrl).protocol === "http:" && !isLoopback(baseUrl) && !provider.allowInsecureHttp) {
    throw new Error(`Refusing to send an API key over plain http to ${displayEndpoint(baseUrl)}. Use an https URL, or set "allowInsecureHttp": true in translate.config.json (or pass --allow-insecure-http) if you accept the risk.`);
  }
  return key;
}

/** One line per provider for --help. */
export function providerHelpLines() {
  const width = Math.max(...PROVIDER_NAMES.map((name) => name.length));
  return PROVIDER_NAMES.map((name) => {
    const def = PROVIDERS[name];
    const key = def.keyEnv.length ? def.keyEnv.join(" or ") : GENERIC_KEY_ENV;
    const notes = [def.keyRequired ? key : `${key} (optional)`];
    if (!def.baseUrl) notes.push("needs --base-url");
    if (def.defaultModel) notes.push("default");
    return `  ${name.padEnd(width)}  ${notes.join(", ")}`;
  });
}
