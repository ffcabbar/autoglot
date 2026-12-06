// ARB (Application Resource Bundle, used by Flutter's gen_l10n).
//
// An ARB file is one flat JSON object. Keys that start with "@" are metadata:
//   "@@locale", "@@last_modified", ...   file-level
//   "@greeting"                          attributes of the "greeting" message
// Every other key is a message and its value must be a string.
//
// What a target file contains, following Flutter's convention that message
// attributes live in the template (source) file only:
//   - "@@locale" set to the target's own locale, first, when the source file
//     or the target already has one;
//   - the target's own other "@@" entries, unchanged;
//   - the messages, in source order, each followed by the target's own
//     "@key" entry if it has one. The source's "@key" entries are not copied.
// "Source order" is the order JSON.parse reports, as for JSON catalogs: keys
// that are whole numbers ("404") come first.

import { hasOwnKey, setOwn } from "../helpers.mjs";
import { fail } from "./shared.mjs";

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split("\n").length;
}

function parse(text, ctx = {}) {
  const body = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  let data;
  try {
    data = JSON.parse(body);
  } catch (error) {
    const at = /position (\d+)/.exec(error.message);
    fail(ctx, at ? lineOf(body, Number(at[1])) : 1, `invalid ARB (JSON) syntax: ${error.message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) fail(ctx, 1, "an ARB file must contain a JSON object at its root");
  const messages = {};
  const globals = [];
  const attributes = new Map();
  for (const [key, value] of Object.entries(data)) {
    if (key.startsWith("@@")) globals.push([key, value]);
    else if (key.startsWith("@")) attributes.set(key.slice(1), value);
    else if (typeof value !== "string") {
      fail(ctx, lineOf(body, body.indexOf(JSON.stringify(key))), `the value of ${JSON.stringify(key)} is not a string (ARB messages are strings; metadata keys start with "@")`);
    } else setOwn(messages, key, value);
  }
  return { messages, meta: { globals, attributes, order: Object.keys(data).filter((key) => !key.startsWith("@")) } };
}

function serialize(messages, { meta, sourceMeta, locale } = {}) {
  const entries = [];
  const hasLocale = [sourceMeta, meta].some((m) => m?.globals.some(([key]) => key === "@@locale"));
  if (hasLocale && locale) entries.push(["@@locale", locale]);
  for (const [key, value] of meta?.globals ?? []) if (key !== "@@locale") entries.push([key, value]);
  // Source order, not object order: JavaScript moves integer-like keys first.
  const order = [...new Set([...(sourceMeta?.order ?? []), ...Object.keys(messages)])];
  for (const key of order) {
    if (!hasOwnKey(messages, key)) continue;
    entries.push([key, messages[key]]);
    if (meta?.attributes.has(key)) entries.push([`@${key}`, meta.attributes.get(key)]);
  }
  if (!entries.length) return "{}\n";
  const lines = entries.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value, null, 2).replaceAll("\n", "\n  ")}`);
  return `{\n${lines.join(",\n")}\n}\n`;
}

// --- ICU MessageFormat arguments -------------------------------------------
// Returns the arguments of an ICU message as a set of "name" (a plain
// {name}) and "name,type" (for example "count,plural") tokens, or null when
// the text is not well-formed ICU. Branch keywords (one, other, =0, male ...)
// and branch text are not part of the result: languages need different plural
// categories, so they cannot be compared between source and translation.
//
// `quotes` selects how an apostrophe is read. ICU lets '{' quote a brace, but
// Flutter only does that with `use-escaping: true`; by default an apostrophe
// is plain text, as in the French "l'{item}". Both readings are offered to
// the caller (see placeholderSets).
export function icuArguments(text, { quotes = true } = {}) {
  try {
    return readArguments(text, quotes);
  } catch (error) {
    // Nested too deeply to read: fall back to the plain check.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function readArguments(text, quotes) {
  const out = new Set();
  const s = String(text);
  let i = 0;
  const ws = () => { while (/\s/.test(s[i] ?? "")) i++; };
  // Reads message text up to an unmatched "}" (or the end at depth 0).
  function message(depth) {
    while (i < s.length) {
      const c = s[i];
      if (quotes && c === "'" && s[i + 1] === "'") i += 2;
      else if (quotes && c === "'" && (s[i + 1] === "{" || s[i + 1] === "}")) {
        const close = s.indexOf("'", i + 2);
        if (close === -1) return false;
        i = close + 1;
      } else if (c === "{") {
        i++;
        if (!argument()) return false;
      } else if (c === "}") return depth > 0;
      else i++;
    }
    return depth === 0;
  }
  function argument() {
    ws();
    const name = /^[A-Za-z0-9_]+/.exec(s.slice(i))?.[0];
    if (!name) return false;
    i += name.length;
    ws();
    if (s[i] === "}") { i++; out.add(name); return true; }
    if (s[i] !== ",") return false;
    i++;
    ws();
    const type = /^[A-Za-z]+/.exec(s.slice(i))?.[0];
    if (!type) return false;
    i += type.length;
    out.add(`${name},${type}`);
    ws();
    const branching = ["plural", "select", "selectordinal"].includes(type);
    if (s[i] === "}") { i++; return !branching; }
    if (s[i] !== ",") return false;
    i++;
    if (!branching) {
      // A style such as {price, number, currency}: skip to the closing brace.
      let depth = 1;
      for (; i < s.length && depth; i++) depth += s[i] === "{" ? 1 : s[i] === "}" ? -1 : 0;
      return depth === 0;
    }
    let branches = 0;
    for (;;) {
      ws();
      if (s[i] === "}") { i++; return branches > 0; }
      const selector = /^(offset:\s*\d+|=\d+|[A-Za-z0-9_]+)/.exec(s.slice(i))?.[0];
      if (!selector) return false;
      i += selector.length;
      if (selector.startsWith("offset:")) continue;
      ws();
      if (s[i] !== "{") return false;
      i++;
      if (!message(1) || s[i] !== "}") return false;
      i++;
      branches++;
    }
  }
  return message(0) && i === s.length ? out : null;
}

// The ICU readings of a value that has a plural or select in it, for formats
// whose messages are only sometimes ICU. Empty for any other text.
export function icuBranchingSets(value) {
  return [icuArguments(value, { quotes: false }), icuArguments(value, { quotes: true })]
    .filter((set) => set && [...set].some((name) => /,(?:plural|select|selectordinal)$/.test(name)));
}

// Every way the arguments of a value can be read. A translation is accepted
// when one of its readings equals one of the source's.
function placeholderSets(value) {
  const sets = [icuArguments(value, { quotes: false }), icuArguments(value, { quotes: true })].filter(Boolean);
  if (sets.length === 2 && sets[0].size === sets[1].size && [...sets[0]].every((name) => sets[1].has(name))) sets.pop();
  return sets.length ? sets : null;
}

export const arb = {
  promptHint: " These are ICU messages from a Flutter ARB file: keep every {argument} and the argument name and keywords of every plural or select; translate only the text.",
  name: "arb",
  label: "ARB",
  extensions: [".arb"],
  parse,
  serialize,
  // Null means the text is not well-formed ICU: use the plain {name} check.
  placeholderSets,
};
