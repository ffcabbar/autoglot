// YAML catalogs (Rails, i18next-yaml, generic), read with a hand-written
// parser for a strict subset. Anything outside the subset stops the run with
// the file, the line and the construct, and nothing is written.
//
// Supported
//   - one document, optionally opened with `---` (and closed with `...`)
//   - nested block mappings with plain, 'single-quoted' or "double-quoted" keys
//   - plain, single-quoted and double-quoted values, on one line or folded
//     over several, with every YAML double-quote escape
//   - literal `|` and folded `>` block scalars with `+` / `-` chomping and an
//     explicit indentation digit
//   - lists of scalars, as `- item` lines or as a one-line `[a, b]`
//   - comments, blank lines, empty values, `{}` and `[]`
//
// Not supported (fail closed)
//   anchors `&`, aliases `*`, tags `!`, merge keys `<<`, complex keys `?`,
//   flow mappings `{a: b}`, lists that contain mappings or lists, flow lists
//   over several lines, several documents, directives `%`, tabs used for
//   indentation, duplicate keys.
//
// What is a message
//   A string value. A list is read item by item: the items of `day_names` are
//   the keys `day_names.0`, `day_names.1`, ...
//   Values that are not strings are never sent for translation and never
//   retyped. That covers numbers and anything that looks like one, `true` /
//   `false`, `null` / `~` / an empty value, dates, and Ruby symbols (a plain
//   value that starts with a colon, like `:year`). A target file keeps its own
//   such value when it has one, otherwise it gets the source's text unchanged.
//   A plain `yes`, `no`, `on`, `off`, `y` or `n` is a boolean for YAML 1.1
//   readers (Ruby) and a string for YAML 1.2 readers, so it is rejected:
//   quote it to make it text.
//
// Rails locale root
//   When the file's only top-level key is its own locale (`en:` in en.yml),
//   the messages are what is under it, and a target file is written with its
//   own locale as the root (`de:`).
//
// Writing
//   Target files follow the source's structure and key order. Keys are copied
//   exactly as the source spells them. A translated string is written plain
//   only when that is safe for both YAML 1.1 and 1.2 readers, otherwise
//   double-quoted with escapes. Comments are not copied.

import { hasOwnKey, setOwn } from "../helpers.mjs";
import { icuBranchingSets } from "./arb.mjs";
import { fail, sameLocale, splitLines } from "./shared.mjs";

const ESCAPES = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r",
  e: "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: "\u2028", P: "\u2029",
};
const HEX_ESCAPES = { x: 2, u: 4, U: 8 };
const AMBIGUOUS_BOOLEAN = /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|on|On|ON|off|Off|OFF)$/;
// Words a YAML reader may not take for text. The last form (e5) is read as a
// number by the `yaml` package in YAML 1.1 mode.
const RESERVED_WORD = /^(?:y|yes|n|no|on|off|true|false|null|nan|inf|e[-+]?\d+)$/i;

// A plain scalar that some YAML reader resolves to something other than a
// string. Deliberately wide: it is cheaper to leave "3D" untranslated than to
// turn a number into text.
function isNonString(text) {
  return text === "" ||
    /^(?:~|null|Null|NULL|true|True|TRUE|false|False|FALSE)$/.test(text) ||
    /^[-+]?\.(?:inf|Inf|INF)$|^\.(?:nan|NaN|NAN)$/.test(text) ||
    (/^[-+]?\.?\d/.test(text) && /^[-+]?[.\d][-+\d_,.:eExXoObBa-fA-F]*$/.test(text)) ||
    /^\d{4}-\d{1,2}-\d{1,2}(?:[Tt \t]|$)/.test(text) ||
    /^[eE][-+]?\d+$/.test(text) ||
    /^:\S/.test(text);
}

// YAML white space is the space and the tab. A no-break space or any other
// Unicode space is content and must survive.
const strip = (text) => text.replace(/^[ \t]+|[ \t]+$/g, "");

function parse(text, ctx = {}) {
  try {
    return parseDocument(text, ctx);
  } catch (error) {
    if (error instanceof RangeError) fail(ctx, 0, "unsupported YAML: mappings nested too deeply to read");
    throw error;
  }
}

function parseDocument(text, ctx) {
  const lines = splitLines(text);
  // A final line break leaves an empty last element that is not a line.
  // Without one, the last line is unterminated, which matters to `|+`.
  let unterminated = lines.length - 1;
  if (lines[unterminated] === "") { lines.pop(); unterminated = -1; }
  let pos = 0;
  const bad = (line, what) => fail(ctx, line, `unsupported YAML: ${what}`);
  const blank = (line) => /^[ \t]*(?:#.*)?$/.test(line);
  // True for an empty line. YAML readers disagree about a line that holds
  // nothing but a tab, so that is refused.
  function empty(index) {
    if (/^ *$/.test(lines[index])) return true;
    if (/^[ \t]*$/.test(lines[index])) bad(index + 1, "a tab on an otherwise empty line");
    return false;
  }
  function indentOf(index) {
    const lead = /^[ \t]*/.exec(lines[index])[0];
    if (lead.includes("\t")) bad(index + 1, "a tab used for indentation");
    return lead.length;
  }
  // Index of the next line with content, or lines.length.
  function next() {
    while (pos < lines.length && blank(lines[pos])) {
      if (!empty(pos) && /^ *\t/.test(lines[pos])) bad(pos + 1, "a tab used for indentation");
      pos++;
    }
    return pos;
  }

  // A line or paragraph separator or a next-line character: Ruby reads them
  // as line breaks, other readers as text.
  for (const [index, line] of lines.entries()) {
    const odd = /[\u0085\u2028\u2029]/.exec(line);
    if (odd) bad(index + 1, `a raw U+${odd[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} character (write it as an escape in a double-quoted value)`);
  }

  // --- document markers ----------------------------------------------------
  let docStart = false;
  next();
  if (pos < lines.length && lines[pos].startsWith("%")) bad(pos + 1, "a directive (%)");
  if (pos < lines.length && /^---(?:[ \t]|$)/.test(lines[pos])) {
    if (!/^---[ \t]*(?:[ \t]#.*)?$/.test(lines[pos])) bad(pos + 1, "content on the document start line (---)");
    docStart = true;
    pos++;
  }
  let end = lines.length;
  for (let i = pos; i < lines.length; i++) {
    if (/^---(?:[ \t]|$)/.test(lines[i])) bad(i + 1, "more than one document (---)");
    if (/^\.\.\.(?:[ \t]|$)/.test(lines[i])) {
      for (let j = i + 1; j < lines.length; j++) if (!blank(lines[j])) bad(j + 1, "content after the document end marker (...)");
      if (!/^\.\.\.[ \t]*(?:[ \t]#.*)?$/.test(lines[i])) bad(i + 1, "content on the document end line (...)");
      end = i;
      break;
    }
  }
  lines.length = end;

  // --- scalars -------------------------------------------------------------
  // Reads a quoted scalar that opens at `text[0]`. Returns the value and what
  // follows the closing quote on its line. Continuation lines must be
  // indented deeper than `parent`.
  function quoted(text, line, parent, oneLine = null) {
    const quote = text[0];
    let value = "";
    let segment = "";
    let keep = 0; // length of `segment` that trailing-space trimming must keep
    let s = text;
    let i = 1;
    for (;;) {
      if (i >= s.length) {
        if (oneLine) bad(line, oneLine);
        let breaks = 0;
        while (pos < lines.length && empty(pos)) { breaks++; pos++; }
        if (pos >= lines.length || indentOf(pos) <= parent) bad(line, "a quoted value that is never closed");
        value += segment.slice(0, Math.max(keep, segment.replace(/[ \t]+$/, "").length)) + (breaks ? "\n".repeat(breaks) : " ");
        segment = "";
        keep = 0;
        s = lines[pos++].replace(/^[ \t]+/, "");
        i = 0;
        continue;
      }
      const c = s[i];
      if (c === quote) {
        if (quote === "'" && s[i + 1] === "'") { segment += "'"; i += 2; continue; }
        return { value: value + segment, rest: s.slice(i + 1) };
      }
      if (quote === '"' && c === "\\") {
        const e = s[i + 1];
        if (e === undefined) {
          // An escaped line break joins the lines with nothing in between.
          if (oneLine) bad(line, oneLine);
          if (pos >= lines.length) bad(line, "a quoted value that is never closed");
          // YAML readers disagree about what an empty line means here.
          if (empty(pos)) bad(pos + 1, "an empty line after an escaped line break in a double-quoted value");
          if (indentOf(pos) <= parent) bad(line, "a quoted value that is never closed");
          value += segment;
          segment = "";
          keep = 0;
          s = lines[pos++].replace(/^[ \t]+/, "");
          i = 0;
          continue;
        }
        const width = Object.hasOwn(HEX_ESCAPES, e) ? HEX_ESCAPES[e] : 0;
        const hex = s.slice(i + 2, i + 2 + width);
        if (Object.hasOwn(ESCAPES, e)) { segment += ESCAPES[e]; i += 2; }
        else if (width && hex.length === width && /^[0-9a-fA-F]+$/.test(hex) && parseInt(hex, 16) <= 0x10ffff) {
          segment += width === 4 ? String.fromCharCode(parseInt(hex, 16)) : String.fromCodePoint(parseInt(hex, 16));
          i += 2 + width;
        } else bad(pos, `the escape \\${e} in a double-quoted value`);
        keep = segment.length;
        continue;
      }
      segment += c;
      i++;
    }
  }

  // Text after a value on the same line may only be a comment.
  function onlyComment(rest, line, what) {
    if (!/^(?:[ \t]*|[ \t]+#.*)$/.test(rest)) bad(line, `text after ${what}`);
  }

  function startsUnsupported(text, line) {
    const c = text[0];
    if (c === "&") bad(line, "an anchor (&)");
    if (c === "*") bad(line, "an alias (*)");
    if (c === "!") bad(line, "a tag (!)");
    if (c === "%" || c === "@" || c === "`") bad(line, `a plain value that starts with "${c}" (quote it)`);
    if (c === ",") bad(line, 'a plain value that starts with "," (quote it)');
    if (/^[?][ \t]|^[?]$/.test(text)) bad(line, "a complex key (?)");
  }

  // A plain scalar starting with `text`, possibly continued on deeper lines.
  function plain(text, line, parent) {
    const parts = [];
    let breaks = 0;
    let current = text;
    let at = line;
    for (;;) {
      const comment = current.search(/[ \t]#/);
      const piece = strip(comment === -1 ? current : current.slice(0, comment));
      if (/:(?:[ \t]|$)/.test(piece)) bad(at, 'a ": " inside an unquoted value (quote the value)');
      parts.push(parts.length ? (breaks ? "\n".repeat(breaks) : " ") + piece : piece);
      if (comment !== -1) break;
      breaks = 0;
      let look = pos;
      while (look < lines.length && empty(look)) { breaks++; look++; }
      if (look >= lines.length || /^[ \t]*#/.test(lines[look]) || indentOf(look) <= parent) break;
      current = strip(lines[look]);
      at = look + 1;
      if (/^-(?:[ \t]|$)/.test(current)) bad(at, "a list item inside an unquoted multi-line value");
      pos = look + 1;
    }
    const value = parts.join("");
    if (parts.length === 1) {
      if (AMBIGUOUS_BOOLEAN.test(value)) {
        bad(line, `the plain value ${value} is a boolean for YAML 1.1 readers and a string for YAML 1.2 readers (quote it to make it text)`);
      }
      if (isNonString(value)) return { t: "raw", raw: value };
    }
    return { t: "str", value };
  }

  function blockScalar(text, line, parent) {
    const header = /^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?[ \t]*(?:[ \t]#.*)?$/.exec(text);
    if (!header) bad(line, `the block scalar header "${text}"`);
    const folded = header[1] === ">";
    const chomp = header[2] ?? header[5] ?? "";
    const explicit = header[3] ?? header[4];
    let indent = explicit ? parent + Number(explicit) : null;
    const body = [];
    while (pos < lines.length) {
      const raw = lines[pos];
      const spaces = /^ */.exec(raw)[0].length;
      if (spaces === raw.length) {
        if (indent === null && body.every((entry) => entry === "") && spaces > 0) body.widest = Math.max(body.widest ?? 0, spaces);
        // YAML readers disagree about whether such a line is text.
        if (indent !== null && spaces > indent) bad(pos + 1, "a line of only spaces, indented deeper than the text of its block scalar");
        body.push("");
        pos++;
        continue;
      }
      if (/^[ \t]*$/.test(raw) && (indent === null || spaces < indent)) bad(pos + 1, "a tab on an otherwise empty line");
      if (indent === null) {
        if (spaces <= parent) break;
        if (raw[spaces] === "\t") bad(pos + 1, "a tab used for indentation");
        if ((body.widest ?? 0) > spaces) bad(pos + 1, "a block scalar whose leading blank line is indented deeper than its text");
        indent = spaces;
      }
      if (spaces < indent) {
        if (raw[spaces] === "\t") bad(pos + 1, "a tab used for indentation");
        break;
      }
      body.push(raw.slice(indent));
      pos++;
    }
    let trailing = 0;
    while (body.length && body[body.length - 1] === "") { body.pop(); trailing++; }
    if (pos === unterminated + 1) {
      // Ruby drops the final line break of such a value; other readers keep it.
      if (body.length && chomp !== "-") bad(pos, "a block scalar that ends the file without a final line break (end the file with a line break)");
      if (trailing) trailing--;
    }
    let value = "";
    if (!folded) value = body.join("\n");
    else {
      let gap = 0;
      let previousMore = false;
      let first = true;
      for (const entry of body) {
        if (entry === "") { gap++; continue; }
        const more = /^[ \t]/.test(entry);
        if (first) value += "\n".repeat(gap) + entry;
        else if (previousMore || more) value += "\n".repeat(gap + 1) + entry;
        else value += (gap ? "\n".repeat(gap) : " ") + entry;
        gap = 0;
        previousMore = more;
        first = false;
      }
    }
    if (!body.length) value = chomp === "+" ? "\n".repeat(trailing) : "";
    else if (chomp === "+") value += "\n".repeat(trailing + 1);
    else if (chomp !== "-") value += "\n";
    return { t: "str", value };
  }

  function flowSequence(text, line) {
    const items = [];
    let rest = text.slice(1).replace(/^[ \t]+/, "");
    if (rest[0] === "]") { onlyComment(rest.slice(1), line, "a list"); return { t: "seq", items }; }
    for (;;) {
      let node;
      if (rest[0] === '"' || rest[0] === "'") {
        const read = quoted(rest, line, Infinity, "a list written over several lines in [ ]");
        node = { t: "str", value: read.value };
        rest = read.rest.replace(/^[ \t]+/, "");
      } else {
        if (rest[0] === "[" || rest[0] === "{") bad(line, "a list or mapping inside a [ ] list");
        startsUnsupported(rest, line);
        const stop = rest.search(/[,\]]/);
        if (stop === -1) bad(line, "a list written over several lines in [ ]");
        const item = strip(rest.slice(0, stop));
        if (item === "") bad(line, "an empty item in a [ ] list");
        if (/[[\]{}]|:(?:[ \t]|$)|[ \t]#/.test(item) || /^-[ \t]/.test(item)) bad(line, `the item "${item}" in a [ ] list (quote it)`);
        if (AMBIGUOUS_BOOLEAN.test(item)) {
          bad(line, `the plain value ${item} is a boolean for YAML 1.1 readers and a string for YAML 1.2 readers (quote it to make it text)`);
        }
        node = isNonString(item) ? { t: "raw", raw: item } : { t: "str", value: item };
        rest = rest.slice(stop);
      }
      items.push(node);
      if (rest[0] === "]") { onlyComment(rest.slice(1), line, "a list"); return { t: "seq", items }; }
      if (rest[0] !== ",") bad(line, "a list written over several lines in [ ]");
      rest = rest.slice(1).replace(/^[ \t]+/, "");
      if (rest[0] === "]") { onlyComment(rest.slice(1), line, "a list"); return { t: "seq", items }; }
    }
  }

  // A scalar or one-line collection that starts with `text` (never empty).
  function value(text, line, parent) {
    const c = text[0];
    if (c === "|" || c === ">") return blockScalar(text, line, parent);
    if (c === '"' || c === "'") {
      const read = quoted(text, line, parent);
      onlyComment(read.rest, pos, "a quoted value");
      return { t: "str", value: read.value };
    }
    if (c === "[") return flowSequence(text, line);
    if (c === "{") {
      if (!/^\{[ \t]*\}[ \t]*(?:[ \t]#.*)?$/.test(text)) bad(line, "a mapping written in { }");
      return { t: "map", entries: [] };
    }
    startsUnsupported(text, line);
    if (/^-(?:[ \t]|$)/.test(text)) bad(line, "a list item that starts on the line of its key");
    if (/^:(?:[ \t]|$)/.test(text)) bad(line, "an empty key");
    return plain(text, line, parent);
  }

  // Splits `key: rest`. Returns null when the line is not a mapping entry.
  function entry(text, line) {
    let key;
    let rawKey;
    let after;
    if (text[0] === '"' || text[0] === "'") {
      let read;
      try {
        read = quoted(text, line, Infinity, "a quoted key that does not end on its line");
      } catch {
        return null;
      }
      if (!/^[ \t]*:(?:[ \t]|$)/.test(read.rest)) return null;
      // Ruby merges a quoted "<<" too.
      if (read.value === "<<") bad(line, "a merge key (<<)");
      key = read.value;
      rawKey = text.slice(0, text.length - read.rest.length);
      after = read.rest.replace(/^[ \t]*:/, "");
    } else {
      const colon = /:(?:[ \t]|$)/.exec(text);
      const comment = text.search(/[ \t]#/);
      if (!colon || (comment !== -1 && comment < colon.index)) return null;
      rawKey = text.slice(0, colon.index).replace(/[ \t]+$/, "");
      key = rawKey;
      after = text.slice(colon.index + 1);
      if (rawKey === "") bad(line, "an empty key");
      if (rawKey === "<<") bad(line, "a merge key (<<)");
      startsUnsupported(rawKey, line);
      if (/^[[{]/.test(rawKey)) bad(line, "a key written as a [ ] or { } collection");
      if (/^-[ \t]/.test(rawKey)) bad(line, "a mapping inside a list");
      if (/^[|>]/.test(rawKey)) bad(line, `a key that starts with "${rawKey[0]}" (quote it)`);
    }
    return { key, rawKey, rest: after.replace(/^[ \t]+/, "") };
  }

  // --- block structure -----------------------------------------------------
  function mapping(indent) {
    const node = { t: "map", entries: [] };
    const seen = new Set();
    for (;;) {
      const at = next();
      if (at >= lines.length) break;
      const depth = indentOf(at);
      if (depth < indent) break;
      const line = at + 1;
      if (depth > indent) bad(line, "unexpected indentation");
      const text = lines[at].slice(depth);
      if (/^-(?:[ \t]|$)/.test(text)) bad(line, "a list item where a key was expected");
      startsUnsupported(text, line);
      const found = entry(text, line);
      if (!found) fail(ctx, line, 'expected "key: value"');
      if (seen.has(found.key)) fail(ctx, line, `duplicate key ${JSON.stringify(found.key)}`);
      seen.add(found.key);
      pos = at + 1;
      node.entries.push({ key: found.key, rawKey: found.rawKey, value: child(found.rest, line, indent) });
    }
    return node;
  }

  // The value of a key at `indent` whose line continues with `rest`.
  function child(rest, line, indent) {
    if (rest !== "" && rest[0] !== "#") return value(rest, line, indent);
    const at = next();
    if (at >= lines.length) return { t: "raw", raw: "" };
    const depth = indentOf(at);
    const text = lines[at].slice(depth);
    const isItem = /^-(?:[ \t]|$)/.test(text);
    if (depth < indent || (depth === indent && !isItem)) return { t: "raw", raw: "" };
    if (isItem) return sequence(depth);
    startsUnsupported(text, at + 1);
    if (entry(text, at + 1)) return mapping(depth);
    pos = at + 1;
    return value(text, at + 1, indent);
  }

  function sequence(indent) {
    const node = { t: "seq", items: [] };
    for (;;) {
      const at = next();
      if (at >= lines.length) break;
      const depth = indentOf(at);
      const text = lines[at].slice(depth);
      if (depth < indent || (depth === indent && !/^-(?:[ \t]|$)/.test(text))) break;
      const line = at + 1;
      if (depth > indent) bad(line, "unexpected indentation");
      if (text[1] === "\t") bad(line, "a tab after the - of a list item");
      const rest = text.slice(1).replace(/^[ \t]+/, "");
      pos = at + 1;
      if (rest === "" || rest[0] === "#") {
        const after = next();
        if (after < lines.length && indentOf(after) > indent) bad(after + 1, "a mapping or list inside a list");
        node.items.push({ t: "raw", raw: "" });
        continue;
      }
      if (/^-(?:[ \t]|$)/.test(rest)) bad(line, "a list inside a list");
      if (/^[|>]/.test(rest) && /[1-9]/.test(rest.split("#")[0])) bad(line, "a block scalar with an indentation digit inside a list");
      if (rest[0] !== "[" && rest[0] !== "{" && entry(rest, line)) bad(line, "a mapping inside a list");
      const item = value(rest, line, indent);
      if (item.t !== "str" && item.t !== "raw") bad(line, "a list or mapping inside a list");
      node.items.push(item);
    }
    return node;
  }

  let tree = { t: "map", entries: [] };
  if (next() < lines.length) {
    const depth = indentOf(pos);
    const text = lines[pos].slice(depth);
    if (/^-(?:[ \t]|$)/.test(text)) bad(pos + 1, "a list at the top level (expected keys)");
    if (/^\{[ \t]*\}[ \t]*(?:[ \t]#.*)?$/.test(text)) pos++;
    else tree = mapping(depth);
    if (next() < lines.length) fail(ctx, pos + 1, 'expected "key: value"');
  }

  // Rails: the only top-level key is the file's own locale.
  let root = null;
  // A stub (`de:` with nothing, `~` or `null` after it) is an empty rooted file.
  const only = tree.entries.length === 1 ? tree.entries[0] : null;
  const stub = only?.value.t === "raw" && /^(?:~|null|Null|NULL)?$/.test(only.value.raw);
  if (ctx.locale && only && (only.value.t === "map" || stub) && sameLocale(only.key, ctx.locale)) {
    root = only.key;
    tree = stub ? { t: "map", entries: [] } : only.value;
  }
  return { messages: toMessages(tree), meta: { tree, root, docStart } };
}

// Strings only: mappings become objects, lists become objects keyed by index.
function toMessages(node) {
  const out = {};
  if (node.t === "map") {
    for (const { key, value } of node.entries) {
      if (value.t === "str") setOwn(out, key, value.value);
      else if (value.t !== "raw") setOwn(out, key, toMessages(value));
    }
  } else {
    node.items.forEach((item, index) => { if (item.t === "str") out[index] = item.value; });
  }
  return out;
}

// --- writing ---------------------------------------------------------------
// \unicode spaces and invisible characters: always quoted, and written as
// escapes where YAML has one, so they stay visible and no reader trims them.
const INVISIBLE = /[\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]/;

function isPlainSafe(text) {
  return /^\p{L}/u.test(text) && !INVISIBLE.test(text) && !/\s$/u.test(text) &&
    !/[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ud800-\udfff]|:(?: |$)| #| $/.test(text.replace(/[\ud800-\udbff][\udc00-\udfff]/g, "")) &&
    !RESERVED_WORD.test(text);
}

const WRITE_ESCAPES = { "\\": "\\\\", '"': '\\"', "\n": "\\n", "\t": "\\t", "\r": "\\r", "\0": "\\0", "\x85": "\\N", "\u2028": "\\L", "\u2029": "\\P" };

export function emitScalar(text) {
  if (isPlainSafe(text)) return text;
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const code = c.charCodeAt(0);
    if (Object.hasOwn(WRITE_ESCAPES, c)) out += WRITE_ESCAPES[c];
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else if (code === 0xa0) out += "\\_";
    else if (INVISIBLE.test(c)) out += `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
    else if (code >= 0xd800 && code <= 0xdbff && /[\udc00-\udfff]/.test(text[i + 1] ?? "")) out += c + text[++i];
    else if (code >= 0xd800 && code <= 0xdfff) out += `\\u${code.toString(16).toUpperCase()}`;
    else out += c;
  }
  return `${out}"`;
}

// A tree for messages that have no source file to follow.
function treeOf(messages) {
  return {
    t: "map",
    entries: Object.keys(messages).map((key) => ({
      key,
      rawKey: emitScalar(key),
      value: messages[key] && typeof messages[key] === "object" ? treeOf(messages[key]) : { t: "str", value: "" },
    })),
  };
}

function serialize(messages, { meta, sourceMeta, locale } = {}) {
  const source = sourceMeta ?? { tree: treeOf(messages), root: null, docStart: false };
  const lines = [];
  // A brand-new empty file is just the (rooted) empty mapping.
  const blank = !meta && Object.keys(messages).length === 0;
  const rawOf = (node, own) => (own?.t === "raw" ? own.raw : node.raw);
  function walk(node, values, own, pad) {
    for (const { key, rawKey, value } of node.entries) {
      const mine = hasOwnKey(values, key) ? values[key] : undefined;
      const theirs = own?.t === "map" ? own.entries.find((candidate) => candidate.key === key)?.value : undefined;
      if (value.t === "raw") {
        const raw = rawOf(value, theirs);
        lines.push(`${pad}${rawKey}:${raw === "" ? "" : ` ${raw}`}`);
      } else if (value.t === "str") {
        if (typeof mine === "string") lines.push(`${pad}${rawKey}: ${emitScalar(mine)}`);
      } else if (mine && typeof mine === "object") {
        if (value.t === "seq") {
          if (!value.items.length) { lines.push(`${pad}${rawKey}: []`); continue; }
          lines.push(`${pad}${rawKey}:`);
          value.items.forEach((item, index) => {
            const text = item.t === "raw"
              ? rawOf(item, theirs?.t === "seq" ? theirs.items[index] : undefined)
              : emitScalar(typeof mine[index] === "string" ? mine[index] : "");
            lines.push(`${pad}  -${text === "" ? "" : ` ${text}`}`);
          });
        } else {
          const at = lines.length;
          lines.push(`${pad}${rawKey}:`);
          walk(value, mine, theirs, `${pad}  `);
          if (lines.length === at + 1) lines[at] += " {}";
        }
      }
    }
    // Messages the source does not have: a target's own plural categories
    // (see targetOnly). They follow the source's keys.
    for (const key of Object.keys(values)) {
      if (typeof values[key] === "string" && !node.entries.some((entry) => entry.key === key)) lines.push(`${pad}${emitScalar(key)}: ${emitScalar(values[key])}`);
    }
  }
  const rooted = source.root !== null && locale;
  if (!blank) walk(source.tree, messages, meta?.tree, rooted ? "  " : "");
  const start = source.docStart ? "---\n" : "";
  if (rooted) return `${start}${emitScalar(locale)}:${lines.length ? `\n${lines.join("\n")}` : " {}"}\n`;
  return `${start}${lines.length ? lines.join("\n") : "{}"}\n`;
}

// A target must be shaped like the source: both under a locale root, or
// neither. Anything else would be read as "every key is missing" and the
// file would be rewritten from nothing.
function checkTarget({ meta, sourceMeta, locale }, ctx) {
  if (!meta.tree.entries.length || (sourceMeta.root !== null) === (meta.root !== null)) return;
  fail(ctx, 0, sourceMeta.root !== null
    ? `expected one top-level key "${locale}:" holding every message, like "${sourceMeta.root}:" in the source file`
    : `found a top-level locale key "${meta.root}:" but the source file has none`);
}

// Rails plural forms. English needs `one` and `other`; Russian or Polish also
// need `few` and `many`, which only the target file has. Under a mapping whose
// source keys are all plural categories, a target's own category keys are
// kept instead of being removed as orphans. Returns their key paths.
const PLURAL_CATEGORIES = new Set(["zero", "one", "two", "few", "many", "other"]);

function targetOnly(source, existing, path = [], out = []) {
  const keys = Object.keys(source);
  if (keys.length && keys.every((key) => PLURAL_CATEGORIES.has(key) && typeof source[key] === "string")) {
    for (const key of Object.keys(existing)) {
      if (PLURAL_CATEGORIES.has(key) && !hasOwnKey(source, key) && typeof existing[key] === "string") out.push([...path, key]);
    }
  }
  for (const key of keys) {
    if (source[key] && typeof source[key] === "object" && hasOwnKey(existing, key) && existing[key] && typeof existing[key] === "object") {
      targetOnly(source[key], existing[key], [...path, key], out);
    }
  }
  return out;
}

// %{name}, a bare {name} and %<name>d are three different things: each is
// compared as written, with its conversion letter for the last.
function placeholderSets(value) {
  const out = new Set();
  const pattern = /%\{[A-Za-z_][A-Za-z0-9_]*\}|\{[A-Za-z_][A-Za-z0-9_]*\}|%<([A-Za-z_][A-Za-z0-9_]*)>[-+ 0#]*[0-9]*(?:\.[0-9]+)?([A-Za-z])?/g;
  for (const match of String(value).matchAll(pattern)) out.add(match[1] ? `%<${match[1]}>${match[2] ?? ""}` : match[0]);
  // An ICU plural or select (i18next, MessageFormat) is also read as one, so
  // that the words inside its branches are not taken for placeholders.
  return [out, ...icuBranchingSets(value)];
}

// Every key of a file, text or not, joined with dots like message keys.
// With `emptyOnly`, only the keys whose value is empty, `~` or `null`.
function allKeys(meta, emptyOnly = false) {
  const out = [];
  (function walk(node, prefix) {
    const children = node.t === "map" ? node.entries.map(({ key, value }) => [key, value]) : node.items.map((item, index) => [String(index), item]);
    for (const [name, value] of children) {
      const key = prefix ? `${prefix}.${name}` : name;
      if (value.t === "map" || value.t === "seq") walk(value, key);
      else if (!emptyOnly || (value.t === "raw" && /^(?:~|null|Null|NULL)?$/.test(value.raw))) out.push(key);
    }
  })(meta.tree, "");
  return out;
}

export const yaml = {
  allKeys,
  emptyKeys: (meta) => allKeys(meta, true),
  promptHint: " Values may hold Ruby placeholders such as %{name} and %<count>d: keep each one exactly as written.",
  placeholderSets,
  targetOnly,
  name: "yaml",
  label: "YAML",
  extensions: [".yaml", ".yml"],
  parse,
  serialize,
  checkTarget,
};
