// Catalog file formats. The format of a project is chosen from the extension
// of its source file; target files use the same extension.
//
// A format is an object of pure functions:
//   parse(text, { file, locale }) -> { messages, meta }
//     `messages` is the nested (or flat) object of translatable strings in
//     source order, the shape flatten() and mergeOrdered() work on. `meta` is
//     whatever the format needs to write a file back faithfully.
//   serialize(messages, { meta, sourceMeta, locale }) -> text
//     `meta` belongs to the target file being replaced (null for a new file),
//     `sourceMeta` to the source file.
//   placeholderSets(value) -> Set[] | null  (optional) every way the format
//     can read the placeholders of a value; null means "use the plain {name}
//     check". A translation passes when one of its readings equals one of
//     the source's.
//   promptHint                              (optional) a sentence about the
//     format's placeholder syntax, added to the system prompt.
//   allKeys(meta) -> string[]               (optional) every key of a file,
//     including values that are not messages.
//   emptyKeys(meta) -> string[]             (optional) the keys among them
//     whose value is empty.
//   targetOnly(source, existing) -> path[]  (optional) keys of the target
//     that are kept although the source does not have them.
//   checkTarget({ meta, sourceMeta, locale }, { file })   (optional) throws a
//     CatalogError for a target that must not be rewritten.

import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { arb } from "./arb.mjs";
import { json } from "./json.mjs";
import { properties } from "./properties.mjs";
import { CatalogError, fail } from "./shared.mjs";
import { yaml } from "./yaml.mjs";

export { CatalogError } from "./shared.mjs";

export const FORMATS = [json, arb, yaml, properties];
export const SUPPORTED_EXTENSIONS = FORMATS.flatMap((format) => format.extensions);

export function formatForFile(path) {
  const ext = extname(path).toLowerCase();
  const format = FORMATS.find((candidate) => candidate.extensions.includes(ext));
  if (!format) {
    throw new Error(`Unsupported catalog file type "${ext || "(no extension)"}" (${path}). Supported: ${SUPPORTED_EXTENSIONS.join(", ")}.`);
  }
  return format;
}

// True when the text of a source file in `format` is a JSON catalog saved
// under that format's extension: after a byte order mark and white space, the
// whole text is one JSON object. Only .properties and YAML are asked: an ARB
// file is JSON by definition. A .properties file is never one JSON object, and
// YAML that autoglot reads never is either, except `{}`, an empty mapping in
// both, which is left to the YAML reader.
export function holdsJson(format, text) {
  if (format.name !== "properties" && format.name !== "yaml") return false;
  const body = text.replace(/^\ufeff/, "").trim();
  if (!body.startsWith("{")) return false;
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    return false;
  }
  return format.name === "properties" || Object.keys(value).length > 0;
}

// Reads and parses one catalog file. JSON is read exactly as it always was.
// Every other format must be valid UTF-8 and must pass checkKeys.
export function readCatalog(format, path, ctx = {}) {
  const context = { file: path, ...ctx };
  if (format === json) return format.parse(readFileSync(path, "utf8"), context);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch (error) {
    if (error.code && error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
    fail(context, 0, "not valid UTF-8 (convert the file to UTF-8; ISO-8859-1 is not supported)");
  }
  const parsed = format.parse(text, context);
  checkKeys(parsed.messages, context);
  return parsed;
}

// Message keys must be unique once nested keys are joined with dots, or two
// messages would share one lock entry. (The lock file itself stores any key.)
export function checkKeys(messages, ctx) {
  const seen = new Set();
  (function walk(node, prefix) {
    for (const [name, value] of Object.entries(node)) {
      const key = prefix ? `${prefix}.${name}` : name;
      if (value && typeof value === "object") { walk(value, key); continue; }
      if (seen.has(key)) fail(ctx, 0, `two messages share the key ${JSON.stringify(key)} once nested keys are joined with dots`);
      seen.add(key);
    }
  })(messages, "");
}
