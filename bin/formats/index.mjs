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
//   checkPlaceholders(source, translation, { key, sourceMeta }) -> string | null
//     (optional) compares the two itself, in place of placeholderSets: null
//     when the translation keeps the source's placeholders, else the details
//     for the error. For formats where what a translation may hold depends on
//     the source, or on the source message itself (its key and the source
//     file's meta: Android's formatted="false" and inline markup).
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
//   decode(bytes, { file }) -> { text, encoding }  (optional) reads a file
//     in one of the encodings the format allows, and throws a CatalogError
//     for any other. readCatalog() puts `encoding` in meta. Without it a file
//     must be UTF-8.
//   encode(text, encoding) -> bytes         (optional) writes text in the
//     encoding decode() found in the file being replaced, or for a new file
//     (encoding null) in the format's default. Without it, UTF-8.
//   untranslated: { extension, note }       (optional) a file of that
//     extension next to the source (Localizable.stringsdict next to
//     Localizable.strings) holds messages the format does not translate.
//   untranslatedIn(meta) -> { what, note } | null  (optional) what the
//     source file itself holds that the format does not translate (Android
//     <plurals>), for the same one-line note.
//   keptIn({ meta, sourceMeta }, { file }) -> { paths, note } | null
//     (optional) what a target holds of its own that the source does not
//     translate and that is kept as written (Android: its copy of a
//     translatable="false" string): `paths` are message keys kept like
//     targetOnly's, `note` one line for the run and its summary.
//   replacedIn({ meta, sourceMeta }, { file }) -> string | null  (optional)
//     one line about what a target holds that is not a message and that a
//     run replaces with a translation (Android: a <plurals> with a reference
//     item, where the source's group is translated).
//   pluralKeys(meta) -> string[]            (optional) the keys of the
//     messages that are plural groups: each is sent as one ICU plural message
//     and answered in the target language's categories (see ../plurals.mjs).
//     Nothing else ever is, whatever its value looks like.
//   sourceLocale(meta) -> string | null     (optional) the language a source
//     file says it is written in, when its name does not (Android's
//     <resources tools:locale="en"> in values/).

import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { android } from "./android.mjs";
import { arb } from "./arb.mjs";
import { json } from "./json.mjs";
import { properties } from "./properties.mjs";
import { CatalogError, fail } from "./shared.mjs";
import { strings } from "./strings.mjs";
import { yaml } from "./yaml.mjs";

export { CatalogError } from "./shared.mjs";

export const FORMATS = [json, arb, yaml, properties, strings, android];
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
// Every other format must be valid UTF-8, or in an encoding its decode()
// allows, and must pass checkKeys.
export function readCatalog(format, path, ctx = {}) {
  const context = { file: path, ...ctx };
  if (format === json) return format.parse(readFileSync(path, "utf8"), context);
  if (format.decode) {
    const { text, encoding } = format.decode(readFileSync(path), context);
    const parsed = format.parse(text, context);
    checkKeys(parsed.messages, context);
    return { ...parsed, meta: { ...parsed.meta, encoding } };
  }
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

// What to write for a catalog whose text is `text`: the text itself (written
// as UTF-8), or the bytes of the format's encode(). `meta` belongs to the file
// being replaced, null for a new file.
export function catalogBytes(format, text, meta = null) {
  return format.encode ? format.encode(text, meta?.encoding ?? null) : text;
}

// One line about the files next to the source catalog that hold messages the
// format does not translate (Localizable.stringsdict next to
// Localizable.strings), or about what the source file holds that the format
// does not translate (Android <plurals>), or "". `show` formats a path;
// `meta` is the source file's, when it has been read.
export function untranslatedNote(format, sourcePath, show = (path) => path, meta = null) {
  const inside = meta && format.untranslatedIn ? format.untranslatedIn(meta) : null;
  if (inside) return `Not translated: ${inside.what} in ${show(sourcePath)} (${inside.note}).`;
  if (!format.untranslated) return "";
  const { extension, note } = format.untranslated;
  const path = sourcePath.slice(0, sourcePath.length - extname(sourcePath).length) + extension;
  return existsSync(path) ? `Not translated: ${show(path)} (${note}).` : "";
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
