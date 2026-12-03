// Provider registry and selection.
//
// A provider is one of three wire formats (`api`) plus the facts that differ
// between vendors: base URL, which environment variable holds the key, and
// which optional request parameters the vendor documents. Vendors that speak
// the OpenAI Chat Completions format are presets of ./openai.mjs, not copies.
//
// API keys are read from the environment only. They are never read from
// translate.config.json and never accepted as a CLI flag.

import * as anthropic from "./anthropic.mjs";
import * as openai from "./openai.mjs";
import * as gemini from "./gemini.mjs";

export { ProviderError, TOOL_NAME } from "./shared.mjs";

const APIS = { anthropic, openai, gemini };

/** Wins over the vendor variable for every provider. */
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
    api: "openai",
    baseUrl: "https://api.openai.com/v1",
    keyEnv: ["OPENAI_API_KEY"],
    keyRequired: true,
    // `max_tokens` is deprecated and rejected by reasoning models.
    temperature: null,
    options: { maxTokensParam: "max_completion_tokens" },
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
    api: "openai",
    baseUrl: "https://api.x.ai/v1",
    keyEnv: ["XAI_API_KEY"],
    keyRequired: true,
    temperature: null,
  },
  deepseek: {
    label: "DeepSeek",
    api: "openai",
    baseUrl: "https://api.deepseek.com",
    keyEnv: ["DEEPSEEK_API_KEY"],
    keyRequired: true,
    temperature: 0,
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

/**
 * The first non-empty key for this provider: AUTOGLOT_API_KEY, then the
 * vendor variable(s). Returns `{ key, source }`, or `{ key: "", source: null }`.
 */
export function resolveApiKey(def, env = process.env) {
  for (const name of [GENERIC_KEY_ENV, ...(def.keyLookup ?? def.keyEnv)]) {
    if (present(env[name])) return { key: env[name].trim(), source: name };
  }
  return { key: "", source: null };
}

/** The variable names a user can set for this provider, most specific first. */
export function keyNames(def) {
  return [...def.keyEnv, GENERIC_KEY_ENV];
}

function positiveInteger(value, name) {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive integer.`);
  return n;
}

/**
 * Pick the provider, model and endpoint. Precedence for each setting:
 * CLI flag > translate.config.json > environment > built-in default.
 * Throws an Error with a user-facing message on any invalid setting.
 * Does not look at API keys: `--check` and `--dry-run` never need one.
 */
export function resolveProvider({ args = {}, config = {}, env = process.env } = {}) {
  const pick = (flag, field, variable) => {
    for (const value of [args[flag], config?.[field], env[variable]]) {
      if (present(value)) return value.trim();
      if (value === true) throw new Error(`--${flag} needs a value, e.g. --${flag}=<value>.`);
    }
    return null;
  };

  const name = pick("provider", "provider", "AUTOGLOT_PROVIDER") ?? "anthropic";
  if (!Object.hasOwn(PROVIDERS, name)) {
    throw new Error(`Unknown provider '${name}'. Known: ${PROVIDER_NAMES.join(", ")}`);
  }
  const def = PROVIDERS[name];

  const model = pick("model", "model", "AUTOGLOT_MODEL") ?? def.defaultModel ?? null;
  if (!model) {
    throw new Error(
      `Provider '${name}' needs a model. Pass --model=<model-id>, set "model" in translate.config.json, or set AUTOGLOT_MODEL.`,
    );
  }

  const baseUrl = pick("base-url", "baseUrl", "AUTOGLOT_BASE_URL") ?? def.baseUrl;
  if (!baseUrl) {
    throw new Error(
      `Provider '${name}' needs a base URL. Pass --base-url=<url>, set "baseUrl" in translate.config.json, or set AUTOGLOT_BASE_URL.`,
    );
  }
  let protocol;
  try {
    protocol = new URL(baseUrl).protocol;
  } catch { /* reported below */ }
  if (protocol !== "https:" && protocol !== "http:") {
    throw new Error(`Invalid base URL '${baseUrl}'. Use an http(s) URL such as https://api.example.com/v1.`);
  }

  let maxOutputTokens = def.maxOutputTokens ?? null;
  if (args["max-output-tokens"] !== undefined) {
    maxOutputTokens = positiveInteger(args["max-output-tokens"], "--max-output-tokens");
  } else if (config?.maxOutputTokens !== undefined) {
    maxOutputTokens = positiveInteger(config.maxOutputTokens, '"maxOutputTokens"');
  }

  let temperature = def.temperature;
  if (config?.temperature !== undefined) {
    if (config.temperature !== null && !(Number.isFinite(config.temperature) && config.temperature >= 0)) {
      throw new Error('"temperature" must be a non-negative number, or null to leave it out of the request.');
    }
    temperature = config.temperature;
  }

  return {
    name,
    label: def.label,
    def,
    model,
    baseUrl,
    maxOutputTokens,
    temperature,
    options: def.options ?? {},
    request: APIS[def.api].request,
  };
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
