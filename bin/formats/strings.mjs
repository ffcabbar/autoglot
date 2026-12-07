// Apple .strings catalogs (Localizable.strings, InfoPlist.strings), read the
// way Apple's own reader reads them (CFPropertyList, which `plutil` uses),
// and refused where that reader would quietly read something other than what
// the file seems to say.
//
// Supported: `key = value;` entries whose key and value are quoted with " or
// ', or unquoted (A-Z a-z 0-9 _ $ / : . -); /* */ and // comments; inside
// quotes the escapes \n \t \r \a \b \f \v, \U and \u with 1 to 4 hex digits,
// octal \101 up to \177, and a backslash before any other character meaning
// that character (\" \' \\). A line break inside quotes is part of the value.
//
// Refused, with the file and line: `"key";` with no value (Apple reads it as
// "key" = "key"), dictionary { }, list ( ) and data < > values, a file
// wrapped in { }, a duplicate key, a missing "=" or ";", a string or a /*
// comment that is never closed, \U with no hex digit (Apple reads U+0000),
// an octal escape above \177 (Apple reads it in the NeXTSTEP encoding), and
// any other character where an entry should start (a stray ";", a byte order
// mark in the middle of the file): Apple's reader stops there without an
// error and ignores the rest of the file.
//
// Encoding (decode, encode): UTF-8 with or without a byte order mark, and
// UTF-16, little or big endian, with one: what Xcode reads. UTF-16 without a
// byte order mark and other encodings are refused. A target is written in
// its own encoding; a new target in UTF-8 without a byte order mark, which
// Xcode reads and git shows as text.
//
// Keys are flat: "settings.title" and "Open Settings" are one key each, and
// that is their key in translate.lock.
//
// Writing a target (serialize): the source's entries in source order, each
// with the source's comment directly above it (the developer's note to
// translators, as genstrings writes it) and with a blank line where the
// source has one. The target's own leading file comment stays; a new target
// gets the source's. The target's other comments are not kept. A value the
// target already holds keeps the exact text it was written with, escapes
// and all. Other values are written in double quotes, with \" \\ \n \t \r
// and, as \UXXXX, other control characters, U+2028, U+2029, U+FEFF and
// unpaired surrogates. Keys are written exactly as the source writes them.

import { setOwn } from "../helpers.mjs";
import { fail } from "./shared.mjs";

const SIMPLE_ESCAPES = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const UNQUOTED = /[A-Za-z0-9_$/:.-]+/y;
const HEX = /[0-9A-Fa-f]{1,4}/y;
const OCTAL = /[0-7]{1,3}/y;
// What Apple's reader skips between tokens. A no-break space is not one.
const SPACE = new Set([" ", "\t", "\n", "\r", "\f", "\v", " ", " "]);
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

// Line breaks for line numbers and blank lines: LF, CRLF or CR.
const isBreak = (text, i) => text[i] === "\n" || (text[i] === "\r" && text[i + 1] !== "\n");
const countBreaks = (text) => (text.match(/\r\n|\r|\n/g) ?? []).length;
const lf = (text) => text.replace(/\r\n?/g, "\n");

function show(c) {
  const code = c.codePointAt(0);
  return code <= 0x20 || /[\p{Z}\p{C}]/u.test(c) ? `U+${code.toString(16).toUpperCase().padStart(4, "0")}` : JSON.stringify(c);
}

function parse(text, ctx = {}) {
  let i = 0;
  let line = 1;
  const error = (message, at = line) => fail(ctx, at, message);
  const messages = {};
  const order = [];
  // key -> { line, key, value, text, comment, gap }: where the entry is, its
  // key and value exactly as written, the value as read, the comment
  // directly above it and whether a blank line comes before it.
  const entries = new Map();

  // White space and comments before the next token. Comments are grouped:
  // `attached` are the ones with no blank line between them and the token,
  // `detached` the ones before. Right after an entry, a comment that starts
  // on the entry's own line belongs to that entry and is in neither.
  function trivia(afterEntry) {
    let sameLine = afterEntry;
    let breaks = 0;
    let blank = false;
    let attached = [];
    const detached = [];
    while (i < text.length) {
      const c = text[i];
      if (isBreak(text, i) || c === "\r") {
        if (isBreak(text, i)) {
          line++;
          if (++breaks === 2) {
            detached.push(...attached);
            attached = [];
            blank = true;
          }
          sameLine = false;
        }
        i++;
      } else if (SPACE.has(c)) {
        i++;
      } else if (c === "/" && (text[i + 1] === "*" || text[i + 1] === "/")) {
        const start = i;
        if (text[i + 1] === "*") {
          const close = text.indexOf("*/", i + 2);
          if (close === -1) error("a /* comment that is never closed");
          i = close + 2;
        } else {
          i += 2;
          while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
        }
        const inner = countBreaks(text.slice(start, i));
        if (!sameLine) attached.push([start, i]);
        line += inner;
        if (inner) sameLine = false;
        breaks = 0;
      } else break;
    }
    return { attached, detached, blank };
  }
  const span = (spans) => (spans.length ? lf(text.slice(spans[0][0], spans[spans.length - 1][1])) : "");

  // Comments inside an entry are skipped and not kept.
  const skip = () => trivia(false);

  function quoted(quote) {
    const start = i;
    const startLine = line;
    let value = "";
    i++;
    for (;;) {
      if (i >= text.length) error("a quoted string that is never closed", startLine);
      const c = text[i];
      if (c === quote) {
        i++;
        return { value, raw: text.slice(start, i) };
      }
      if (c !== "\\") {
        if (isBreak(text, i)) line++;
        value += c;
        i++;
        continue;
      }
      const e = text[i + 1];
      if (e === undefined) error("a quoted string that is never closed", startLine);
      if (e === "U" || e === "u") {
        HEX.lastIndex = i + 2;
        const hex = HEX.exec(text)?.[0];
        if (!hex) error(`\\${e} with no hex digit after it, which Apple reads as the character U+0000. Write \\${e} with 1 to 4 hex digits, or the character itself`);
        value += String.fromCharCode(parseInt(hex, 16));
        i += 2 + hex.length;
      } else if (e >= "0" && e <= "7") {
        OCTAL.lastIndex = i + 1;
        const octal = OCTAL.exec(text)[0];
        const code = parseInt(octal, 8);
        if (code > 0o177) error(`the octal escape \\${octal}, which Apple reads in the NeXTSTEP encoding. Write the character itself, or \\U and its hex code`);
        value += String.fromCharCode(code);
        i += 1 + octal.length;
      } else {
        if (isBreak(text, i + 1)) line++;
        value += Object.hasOwn(SIMPLE_ESCAPES, e) ? SIMPLE_ESCAPES[e] : e;
        i += 2;
      }
    }
  }
  function token(key = null) {
    const c = text[i];
    if (c === '"' || c === "'") return quoted(c);
    UNQUOTED.lastIndex = i;
    const word = UNQUOTED.exec(text)?.[0];
    if (word) {
      i += word.length;
      return { value: word, raw: word };
    }
    if (c === undefined) error(key === null ? "the file ends where an entry should start" : `the file ends where the value of ${JSON.stringify(key)} should be`);
    if (key !== null && (c === "{" || c === "(" || c === "<")) {
      error(`the value of ${JSON.stringify(key)} is a ${c === "{" ? "dictionary" : c === "(" ? "list" : "data value"}. Only text values are messages`);
    }
    error(key === null
      ? `unexpected ${show(c)} where an entry should start. Apple's reader stops at it and ignores the rest of the file`
      : `unexpected ${show(c)} where the value of ${JSON.stringify(key)} should be`);
  }

  let before = trivia(false);
  if (text[i] === "{") error("the file is wrapped in { }. Remove the outer braces: Xcode writes .strings files without them");
  const header = span(i < text.length ? before.detached : [...before.detached, ...before.attached]);
  while (i < text.length) {
    const at = line;
    const key = token();
    skip();
    if (text[i] === ";") error(`${JSON.stringify(key.value)} has no value. Apple reads it as ${JSON.stringify(key.value)} = ${JSON.stringify(key.value)}; write it out like that`);
    if (text[i] !== "=") error(i < text.length ? `expected "=" after the key ${JSON.stringify(key.value)}, found ${show(text[i])}` : `the file ends after the key ${JSON.stringify(key.value)}`);
    i++;
    skip();
    const value = token(key.value);
    skip();
    if (text[i] !== ";") error(`expected ";" after the value of ${JSON.stringify(key.value)}`);
    i++;
    if (entries.has(key.value)) error(`duplicate key ${JSON.stringify(key.value)} (also on line ${entries.get(key.value).line})`, at);
    entries.set(key.value, { line: at, key: key.raw, value: value.raw, text: value.value, comment: span(before.attached), gap: before.blank });
    setOwn(messages, key.value, value.value);
    order.push(key.value);
    before = trivia(true);
  }
  return { messages, meta: { order, entries, header } };
}

// A value in double quotes. Everything else, every character outside ASCII
// included, is written as itself: the file's encoding carries it.
export function quote(text) {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const code = c.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdbff && /[\udc00-\udfff]/.test(text[i + 1] ?? "")) {
      out += c + text[++i];
    } else if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (c === "\n") out += "\\n";
    else if (c === "\t") out += "\\t";
    else if (c === "\r") out += "\\r";
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || code === 0xfeff || (code >= 0xd800 && code <= 0xdfff)) {
      out += `\\U${code.toString(16).toUpperCase().padStart(4, "0")}`;
    } else out += c;
  }
  return `${out}"`;
}

function serialize(messages, { meta, sourceMeta } = {}) {
  // Source order, not object order: JavaScript moves integer-like keys first.
  const order = [...new Set([...(sourceMeta?.order ?? []), ...Object.keys(messages)])];
  const header = meta ? meta.header : sourceMeta?.header ?? "";
  let out = header ? `${header}\n` : "";
  // A blank line after the leading comment, so that it is not read back as
  // the comment of the first entry.
  let afterHeader = Boolean(header);
  for (const key of order) {
    if (!Object.hasOwn(messages, key)) continue;
    const value = String(messages[key]);
    const entry = sourceMeta?.entries.get(key);
    const own = meta?.entries.get(key);
    if (out && (afterHeader || entry?.gap)) out += "\n";
    afterHeader = false;
    if (entry?.comment) out += `${entry.comment}\n`;
    out += `${entry?.key ?? quote(key)} = ${own && own.text === value ? own.value : quote(value)};\n`;
  }
  // Apple's reader refuses an empty file; a line break is an empty table.
  return out || "\n";
}

// --- Encoding -----------------------------------------------------------------

function decode(bytes, ctx) {
  const utf16 = (name) => {
    let text;
    try {
      const units = Buffer.from(bytes.subarray(2));
      if (name === "utf-16be") units.swap16();
      text = new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(units);
    } catch {
      text = null;
    }
    if (text === null || !text.isWellFormed()) fail(ctx, 0, `not valid UTF-16 (${name === "utf-16be" ? "big" : "little"} endian, as its byte order mark says)`);
    return { text, encoding: { name, bom: true } };
  };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return utf16("utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return utf16("utf-16be");
  // UTF-16 text without a byte order mark can be valid UTF-8 when it is all
  // ASCII, with a NUL byte in every other place.
  if (bytes.includes(0)) fail(ctx, 0, "holds NUL bytes, as UTF-16 without a byte order mark does. Xcode reads UTF-8, or UTF-16 with a byte order mark: save the file as UTF-8");
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes), encoding: { name: "utf-8", bom } };
  } catch (error) {
    if (error.code && error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
    fail(ctx, 0, "not valid UTF-8, and not UTF-16 with a byte order mark: Xcode reads neither. Convert the file to UTF-8");
  }
}

// `encoding` is what decode() found in the file being replaced, or null for
// a new file: UTF-8 without a byte order mark.
function encode(text, encoding = null) {
  const { name = "utf-8", bom = false } = encoding ?? {};
  // serialize() escapes unpaired surrogates, and decode() never lets one in.
  if (!text.isWellFormed()) throw new Error("a .strings file to be written holds an unpaired surrogate");
  if (name === "utf-8") return bom ? Buffer.concat([UTF8_BOM, Buffer.from(text, "utf8")]) : Buffer.from(text, "utf8");
  const units = Buffer.from(text, "utf16le");
  if (name === "utf-16be") units.swap16();
  return Buffer.concat([Buffer.from(name === "utf-16be" ? [0xfe, 0xff] : [0xff, 0xfe]), units]);
}

// --- Placeholders ---------------------------------------------------------------
// printf conversions as Foundation reads them, each with its argument
// number: the explicit n$, or its place among the unnumbered ones. The
// length modifier is kept (%ld is not %d); flags, width and precision are
// free. %% is a percent sign. %#@name@ (a .stringsdict variable) is kept
// whole. A % that starts no conversion is read as "%", so a stray percent
// sign in the translation of a format string is caught.
const CONVERSION = /%(?:(%)|(?:(\d+)\$)?(?:#@([^@\s]*)@|([-+ #0']*)(?:\d+|\*)?(?:\.(?:\d+|\*)?)?(hh|h|ll|l|q|L|z|t|j)?([@diouxXeEfFgGaAcCsSpDUO]))|)/g;

// Text is a format string when it holds %% or a conversion without the space
// flag. "100% sure" holds "% s" only: it is plain text, in which a
// translator may write "100 % sûr". A format string is read one way, every
// conversion plus a mark that it is a format string, so its translation must
// be one too ("100%% secure" must not become "100 % sûr", which would print
// nothing or garbage after "100 "). Plain text is also read as having no
// placeholders at all.
const FORMAT_STRING = "(format string)";
function placeholderSets(value) {
  const found = [];
  let next = 1;
  let format = false;
  for (const match of String(value).matchAll(CONVERSION)) {
    const [, percent, number, variable, flags, length = "", conversion] = match;
    if (percent) {
      format = true;
      continue;
    }
    if (variable === undefined && conversion === undefined) {
      found.push("%");
      continue;
    }
    const argument = number ? Number(number) : next++;
    if (variable !== undefined) {
      found.push(`%${argument}$#@${variable}@`);
      format = true;
    } else {
      found.push(`%${argument}$${length}${conversion}`);
      if (!flags.includes(" ")) format = true;
    }
  }
  // A set that counts: %1$@ twice is not %1$@ once.
  const counted = new Set();
  for (const token of found.sort()) {
    let name = token;
    for (let n = 2; counted.has(name); n++) name = `${token}#${n}`;
    counted.add(name);
  }
  if (format) counted.add(FORMAT_STRING);
  return format ? [counted] : [counted, new Set()];
}

export const strings = {
  promptHint: " These are Apple .strings values with printf placeholders such as %@, %d, %ld and %1$@: keep every placeholder with its length modifier (%ld stays %ld), use numbered placeholders such as %2$d to change their order, and where the source writes a percent sign as %%, write %% too.",
  placeholderSets,
  name: "strings",
  label: "Apple .strings",
  extensions: [".strings"],
  parse,
  serialize,
  decode,
  encode,
  // Next to a source catalog: files with messages this format leaves alone.
  untranslated: {
    extension: ".stringsdict",
    note: "autoglot does not read or write .stringsdict files yet: plural rules stay as they are in every locale",
  },
};
