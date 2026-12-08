// Apple .strings catalogs (Localizable.strings, InfoPlist.strings), read the
// way Apple's own reader reads them (CFPropertyList, which `plutil` uses),
// and refused where that reader would quietly read something other than what
// the file seems to say.
//
// Supported: `key = value;` entries whose key and value are quoted with " or
// ', or unquoted (A-Z a-z 0-9 _ $ / : . -); /* */ and // comments; inside
// quotes the escapes \n \t \r \a \b \f \v, \U with 1 to 4 hex digits, octal
// \101 up to \177, and a backslash before any other character meaning that
// character (\" \' \\, and \u: "caf\u00e9" is "cafu00e9" for Apple). A line
// break inside quotes is part of the value. A // comment ends at a line
// break, U+2028 or U+2029.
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
          // As for Apple's reader, U+2028 and U+2029 end it too.
          while (i < text.length && !"\n\r\u2028\u2029".includes(text[i])) i++;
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
      // Only \U takes hex digits; \u is an unknown escape, the letter u.
      if (e === "U") {
        HEX.lastIndex = i + 2;
        const hex = HEX.exec(text)?.[0];
        if (!hex) error("\\U with no hex digit after it, which Apple reads as the character U+0000. Write \\U with 1 to 4 hex digits, or the character itself");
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
  if (text[i] === "{") {
    let json = null;
    try {
      json = JSON.parse(text);
    } catch { /* not JSON */ }
    if (json && typeof json === "object" && !Array.isArray(json)) error('the file holds a JSON object: it looks like a JSON catalog saved under a .strings name. Rename it to .json, or write it as "key" = "value"; lines');
    error("the file is wrapped in { }. Remove the outer braces: Xcode writes .strings files without them");
  }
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
  // Xcode compiles .strings files into binary property lists in a built app.
  if (bytes.subarray(0, 6).toString("latin1") === "bplist") fail(ctx, 0, "a binary property list, as Xcode writes .strings files into a built app. autoglot reads the text .strings files of your project");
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
// number: the explicit n$, or its place among the unnumbered ones. A * width
// or precision takes an argument of its own. The length modifier is kept
// (%ld is not %d); %i is %d; the flags - + space # 0, a number width and a
// number precision are free. ' is not a flag for Foundation: "%'d" prints
// "'d" and takes no argument, so it is a stray %. %% is a percent sign.
// %#@name@ (a .stringsdict variable) is kept whole. A % that starts no
// conversion is read as "%".
const CONVERSION = /%(?:(%)|(?:(\d+)\$)?(?:#@([^@\s]*)@|([-+ #0]*)(\d+|\*)?(?:\.(\d+|\*)?)?(hh|h|ll|l|q|L|z|t|j)?([@diouxXeEfFgGaAcCsSpDUO]))|)/g;
const WORD = /[\p{L}\p{N}]/u;
// Percent signs that are not printf syntax: fullwidth, Arabic, small.
const PERCENT_SIGNS = /[\uff05\u066a\ufe6a]/;

// What the printf reading of a value holds: `conversions`, the set of
// numbered conversions, with a stray % as "%"; whether it holds %%; whether
// it is a format string (it holds %% or a conversion whose % is not followed
// by a space); and `certain`, the syntax that only a format string holds, as
// written. That is %%, %#@name@, a numbered %1$… conversion, and a
// conversion written directly after the % (no flag, width or precision)
// that is %@ or is not followed by a letter or digit: %d, %s and %ld are,
// but not "% lo" in "100 % lokal", "%iger" in "50%iger", "%-a" in Hungarian
// "50%-a" or "%50li" in Turkish "%50lik".
function readPrintf(value) {
  const conversions = new Set();
  const certain = [];
  // Conversions without the space flag, as written ("%d", "%iger" gives "%i"),
  // among them the ones shaped like a % in text (see textual), and among
  // those the ones that look like it (see natural).
  const written = [];
  const textual = [];
  const natural = [];
  let next = 1;
  let percent = false;
  let format = false;
  const text = String(value);
  for (const match of text.matchAll(CONVERSION)) {
    const [whole, pct, number, variable, flags, width, precision, length = "", conversion] = match;
    if (pct) {
      percent = format = true;
      certain.push(whole);
      continue;
    }
    if (variable === undefined && conversion === undefined) {
      conversions.add("%");
      continue;
    }
    if (variable !== undefined) {
      conversions.add(`%${number ? Number(number) : next++}$#@${variable}@`);
      format = true;
      certain.push(whole);
      continue;
    }
    if (width === "*") conversions.add(`%${next++}$*`);
    if (precision === "*") conversions.add(`%${next++}$.*`);
    const argument = number ? Number(number) : next++;
    conversions.add(`%${argument}$${length}${conversion === "i" ? "d" : conversion}`);
    if (flags.includes(" ")) continue;
    format = true;
    written.push(whole);
    const plain = !flags && width === undefined && !whole.includes(".");
    const after = text.codePointAt(match.index + whole.length);
    const followed = after !== undefined && WORD.test(String.fromCodePoint(after));
    if (number || (plain && (conversion === "@" || !followed))) certain.push(whole);
    // A % of text that reads as a conversion: German "50%iger" (%i), "最大50%OFF"
    // (%O), Hungarian "50%-os" and "50%-a" (%-o, %-a), Turkish "%50lik"
    // (%50li). No precision or *, no flag but -, a width only before l; a
    // conversion letter that format strings rarely use (not %d, %s, %u, %x,
    // %f, %c or %p, as in "%dh" or "%dGB"); and a letter right after it, or
    // the - flag.
    // Shaped like that whatever the letter ("100%sicher", "50%discount"),
    // which also fits a format string such as "%dGB".
    const shaped = !number && !whole.includes(".") && width !== "*" && (flags === "" || flags === "-") && (width === undefined || length.startsWith("l"));
    if (shaped && (followed || flags === "-")) textual.push(whole);
    if (shaped && !"dsuxXfcp".includes(conversion) && (followed || flags === "-")) natural.push(whole);
  }
  return { conversions: [...conversions].sort(), percent, format, certain, written, textual, natural };
}

// Whether a translation keeps the placeholders of its source: null when it
// does, or the details for the error.
//
// A format string (a source with %% or a conversion without the space flag,
// such as %d) must be translated with the same conversions, in any order
// when numbered: the same argument numbers, length modifiers and types, and
// * widths. A stray % (one that starts no conversion) counts too: when the
// source has one, the translation has a stray % too, or writes it as %%, the
// form Foundation shows as a percent sign, or as ％, ٪ or ﹪ ("Battery %d%"
// may become "Batterie %d %", "Batterie %d %%" or "Batterie %d％", but not
// "Batterie %d"); when the source has none, neither has the translation. The translation must hold
// %% or a conversion without the space flag, or no % at all: "100%% secure"
// must not become "100 % sûr", which would print nothing or garbage after
// "100 ". When the source holds %%, the translation must hold a percent sign,
// %% or one that is not printf syntax (％, ٪, ﹪): "%d%% off" may become
// "%d％オフ" or "خصم %d٪", but not "%d de réduction", which shows "50" where
// English shows "50%". A percent written as a word ("%d Prozent Rabatt") is
// refused too. The run asks again once, with the same request, so such a
// refusal can repeat on every run: the README says how to get past it. A
// translation may add %% where the source has none.
//
// Plain text ("Up to 50% off", "100% sure", whose % is followed by a space
// or starts nothing) may be translated with % as the language writes it
// ("Bis zu 50%iger Rabatt", "50%-os kedvezmény", "100 % lokal", "%50lik"),
// but not with what only a format string holds (see readPrintf): %@, %d,
// %1$…, %ld, %#@…@ or %%.
function checkPlaceholders(source, translation) {
  const from = readPrintf(source);
  const to = readPrintf(translation);
  if (!from.format) return to.certain.length ? `source=[] got=[${to.certain.join(",")}] (the source is plain text, not a format string)` : null;
  const equal = (a, b) => a.length === b.length && a.every((token, index) => token === b[index]);
  // A stray % of the source may be written %%, ％, ٪ or ﹪ in the translation.
  const same = equal(from.conversions, to.conversions) ||
    (from.conversions.includes("%") && !to.conversions.includes("%") && (to.percent || PERCENT_SIGNS.test(translation)) && equal(from.conversions.filter((token) => token !== "%"), to.conversions));
  const shown = ({ conversions, percent }) => [...conversions, ...(percent ? ["%%"] : [])].join(",");
  const lists = `source=[${shown(from)}] got=[${shown(to)}]`;
  if (same && from.percent && !to.percent && !PERCENT_SIGNS.test(translation)) return `${lists} (the translation drops the percent sign)`;
  if (same && (to.format || to.conversions.length === 0)) return null;
  // A source whose only conversions look like a % in text, as in "50%iger"
  // or "最大50%OFF" (see readPrintf), may well be text that reads as a format
  // string.
  if (from.written.length && from.natural.length === from.written.length && !from.certain.length) {
    return `${lists} (the source reads as a format string because of "${from.written[0]}" in it; if that % is text, translate this value by hand and record it with --adopt, as the README describes)`;
  }
  if (!same) return lists;
  // The same conversions, every one written with a space after the %, or
  // only stray % signs. When the source's conversions are shaped like a % in
  // text ("100%sicher" translated "100 % sûr"), writing them as the source
  // does may be the wrong advice.
  if (!to.conversions.some((token) => token !== "%")) return `${lists} (the translation's % starts no conversion, and it holds no %% or conversion beside it)`;
  if (from.written.length && from.textual.length === from.written.length && !from.certain.length) {
    return `${lists} (every conversion of the translation has a space after the %, as in "% d"; if the source's "${from.written[0]}" is text, not a conversion, translate this value by hand and record it with --adopt, as the README describes)`;
  }
  return `${lists} (every conversion of the translation has a space after the %, as in "% d", so autoglot reads it as plain text, not a format string: write the conversions as the source does)`;
}

export const strings = {
  promptHint: " These are Apple .strings values with printf placeholders such as %@, %d, %ld and %1$@: keep every placeholder with its length modifier (%ld stays %ld), use numbered placeholders such as %2$d to change their order, and where the source writes a percent sign as %%, write %% too.",
  checkPlaceholders,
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
