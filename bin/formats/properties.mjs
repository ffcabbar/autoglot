// Java .properties catalogs, read the way java.util.Properties reads them.
//
// Supported: `key=value`, `key:value` and `key value`; `#` and `!` comment
// lines; blank lines; a trailing backslash continuing a line (leading
// whitespace of the next line is dropped); the escapes \t \n \r \f \uXXXX and
// a backslash before any other character meaning that character (`\=`, `\:`,
// `\ `, `\\`, `\#`, `\!`). A key that appears twice keeps its last value.
//
// Keys are flat: `checkout.title` is one key, dots included.
//
// Encoding: files are read and written as UTF-8. Text outside ASCII is written
// as it is, unless the source file itself uses \uXXXX escapes and contains no
// character outside ASCII; then targets use \uXXXX too. Invisible characters
// (no-break spaces, zero-width characters, the byte order mark) are always
// written as \uXXXX. Comments are not copied into target files.

import { hasOwnKey, setOwn } from "../helpers.mjs";
import { icuBranchingSets } from "./arb.mjs";
import { fail, splitLines } from "./shared.mjs";

const CONTROL = { "\t": "\\t", "\n": "\\n", "\r": "\\r", "\f": "\\f" };
const UNESCAPE = { t: "\t", n: "\n", r: "\r", f: "\f" };

function parse(text, ctx = {}) {
  const lines = splitLines(text);
  const messages = {};
  const order = [];
  let escapes = false;
  function unescape(raw, line) {
    let out = "";
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== "\\") { out += raw[i]; continue; }
      const c = raw[++i];
      if (c === undefined) break;
      if (c === "u") {
        const hex = raw.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail(ctx, line, `malformed \\uXXXX escape "\\u${hex}"`);
        out += String.fromCharCode(parseInt(hex, 16));
        escapes = true;
        i += 4;
      } else out += Object.hasOwn(UNESCAPE, c) ? UNESCAPE[c] : c;
    }
    return out;
  }
  for (let i = 0; i < lines.length;) {
    const line = i + 1;
    let piece = lines[i++].replace(/^[ \t\f]+/, "");
    if (piece === "" || piece[0] === "#" || piece[0] === "!") continue;
    // A line that ends in an odd number of backslashes continues on the next.
    const pieces = [];
    while (/(?:^|[^\\])(?:\\\\)*\\$/.test(piece)) {
      pieces.push(piece.slice(0, -1));
      piece = i < lines.length ? lines[i++].replace(/^[ \t\f]+/, "") : "";
    }
    pieces.push(piece);
    const logical = pieces.join("");
    let j = 0;
    while (j < logical.length && !/[=: \t\f]/.test(logical[j])) j += logical[j] === "\\" ? 2 : 1;
    const key = unescape(logical.slice(0, j), line);
    while (/[ \t\f]/.test(logical[j] ?? "")) j++;
    if (logical[j] === "=" || logical[j] === ":") j++;
    while (/[ \t\f]/.test(logical[j] ?? "")) j++;
    if (!hasOwnKey(messages, key)) order.push(key);
    setOwn(messages, key, unescape(logical.slice(j), line));
  }
  const unicodeEscapes = escapes && !/[^\x00-\x7f]/.test(text);
  return { messages, meta: { order, unicodeEscapes } };
}

// No-break and other Unicode spaces, zero-width characters, line and paragraph
// separators and the byte order mark are always written as \\uXXXX: they stay
// visible in review and no reader can take them for the end of a key.
const INVISIBLE = /[\x80-\xa0\u1680\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]/;

function escape(text, isKey, unicodeEscapes) {
  let out = "";
  let leading = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const code = c.charCodeAt(0);
    const loneSurrogate = code >= 0xd800 && code <= 0xdfff &&
      !(code < 0xdc00 ? /[\udc00-\udfff]/.test(text[i + 1] ?? "") : /[\ud800-\udbff]/.test(text[i - 1] ?? ""));
    if (c === "\\") out += "\\\\";
    else if (Object.hasOwn(CONTROL, c)) out += CONTROL[c];
    else if (c === " " && (isKey || leading)) out += "\\ ";
    else if (c === " " && i === text.length - 1) out += "\\u0020";
    else if (isKey && (c === "=" || c === ":")) out += `\\${c}`;
    else if (isKey && i === 0 && (c === "#" || c === "!")) out += `\\${c}`;
    else if (code < 0x20 || code === 0x7f || loneSurrogate || (unicodeEscapes && code > 0x7e) || INVISIBLE.test(c)) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else out += c;
    if (c !== " ") leading = false;
  }
  return out;
}

function serialize(messages, { meta, sourceMeta } = {}) {
  const unicodeEscapes = (sourceMeta ?? meta)?.unicodeEscapes ?? false;
  // Source order, not object order: JavaScript moves integer-like keys first.
  const order = [...new Set([...(sourceMeta?.order ?? []), ...Object.keys(messages)])];
  let out = "";
  for (const key of order) {
    if (!hasOwnKey(messages, key)) continue;
    out += `${escape(key, true, unicodeEscapes)}=${escape(String(messages[key]), false, unicodeEscapes)}\n`;
  }
  return out;
}

// {0}, {1,number,integer} and, for libraries that name them, {name}. The
// format type (number, date, choice) is part of the argument; its style is not.
function placeholderSets(value) {
  const out = new Set();
  for (const match of String(value).matchAll(/\{\s*([0-9]+|[A-Za-z_][A-Za-z0-9_]*)\s*(?:,\s*([A-Za-z]+))?\s*[,}]/g)) out.add(match[2] ? `${match[1]},${match[2]}` : match[1]);
  // An ICU plural or select is also read as one, so that the words inside
  // its branches are not taken for placeholders.
  return [out, ...icuBranchingSets(value)];
}

export const properties = {
  promptHint: " These are Java MessageFormat patterns: keep numbered arguments such as {0} and {1,number} exactly, and where the source writes a literal apostrophe as two (''), do the same.",
  placeholderSets,
  name: "properties",
  label: "Java properties",
  extensions: [".properties"],
  parse,
  serialize,
};
