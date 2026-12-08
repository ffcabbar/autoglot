// A strict reader for the XML that resource and interchange files use
// (Android strings.xml; XLIFF later). It returns every node with its offsets
// in the text, so a writer can copy what it does not change byte for byte.
//
// Read
//   - an optional byte order mark, and an XML declaration with version 1.0
//     and an encoding that is UTF-8 or absent;
//   - elements, attributes in "…" or '…', text, CDATA sections and comments;
//   - the five predefined entities (&amp; &lt; &gt; &quot; &apos;) and
//     character references (&#233; &#xE9;);
//   - namespaces: every prefix must be declared, and every element and
//     attribute gets the URI its prefix stands for.
//   Line breaks (CRLF, CR) are read as LF in text and attribute values, as
//   XML requires; offsets always refer to the text as given.
//
// Refused, with the file, the line and one sentence
//   a DOCTYPE (it can declare entities), any other entity, a processing
//   instruction, XML 1.1, an encoding other than UTF-8, a character XML does
//   not allow (raw or as a reference), "--" in a comment, "]]>" in text, a
//   "<" in an attribute value, a duplicate attribute, mismatched or unclosed
//   tags, an undeclared prefix, text or a second element outside the root,
//   elements nested more than 256 deep.

import { fail } from "./shared.mjs";

export const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
export const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";

const NAME_START = "A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const NAME_CHAR = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040`;
const NAME = new RegExp(`[${NAME_START}:][${NAME_CHAR}:]*`, "uy");
const NCNAME = new RegExp(`^[${NAME_START}][${NAME_CHAR}]*$`, "u");
const SPACE = /[ \t\r\n]*/y;
const NOT_A_CHAR = /[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/u;
const DECLARATION = /<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])([^"']*)\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])([^"']*)\3)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(["'])(yes|no)\5)?[ \t\r\n]*\?>/y;
const ATTRIBUTE_VALUE = /"([^"]*)"|'([^']*)'/y;
const REFERENCE = /&(?:#x([0-9A-Fa-f]+)|#([0-9]+)|([^\s&;<>"']*));/y;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// No resource or interchange file nests elements this deep; readers of the
// tree may recurse.
const MAX_DEPTH = 256;

const hex = (code) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;

// Parses `text`. `ctx` is { file } for error messages. Returns
//   { bom, declaration, root, before, after, lineAt }
// where `before` and `after` are the comments and white space outside the
// root element and `lineAt(offset)` is the 1-based line of an offset.
// An element is
//   { type: "element", name, prefix, local, ns, attrs, declares, parent,
//     children, start, openEnd, closeStart, end, selfClosing }
// with `attrs` a list of { name, prefix, local, ns, value, start, end } and
// `declares` a Map of the namespace declarations on the element itself
// (prefix, or "" for the default namespace, to URI). The start tag is
// text.slice(start, openEnd) and the end tag text.slice(closeStart, end);
// both are the whole element when it is self-closing. Other nodes are
//   { type: "text" | "cdata" | "comment", value, start, end }.
export function parseXml(text, ctx = {}) {
  let starts = null;
  function lineAt(offset) {
    if (!starts) {
      starts = [0];
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) starts.push(i + 1);
      }
    }
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  }
  const bad = (at, message) => fail(ctx, lineAt(at), message);

  const stray = NOT_A_CHAR.exec(text.replace(/^﻿/, ""));
  if (stray) {
    const at = stray.index + (text.startsWith("﻿") ? 1 : 0);
    bad(at, `not well-formed XML: the character ${hex(text.codePointAt(at))}, which XML does not allow`);
  }

  // Decodes entity and character references in `raw`, which starts at offset
  // `at`. Line breaks are already normalized by the caller, so each one in
  // `raw` is one line of the file. `literal` maps the text between
  // references (attribute values turn tabs and line breaks into spaces).
  function decode(raw, at, literal = (s) => s) {
    if (!raw.includes("&")) return literal(raw);
    let out = "";
    let last = 0;
    for (let i = raw.indexOf("&"); i !== -1; i = raw.indexOf("&", last)) {
      const badHere = (message) => fail(ctx, lineAt(at) + (raw.slice(0, i).match(/\n/g)?.length ?? 0), message);
      out += literal(raw.slice(last, i));
      REFERENCE.lastIndex = i;
      const m = REFERENCE.exec(raw);
      if (!m) badHere('not well-formed XML: an "&" that does not start a reference (write &amp;)');
      if (m[3] !== undefined) {
        if (!Object.hasOwn(ENTITIES, m[3])) {
          badHere(`unsupported XML: the entity &${m[3]}; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)`);
        }
        out += ENTITIES[m[3]];
      } else {
        const code = m[1] !== undefined ? parseInt(m[1], 16) : Number(m[2]);
        const char = code <= 0x10ffff ? String.fromCodePoint(code) : "";
        if (!char || NOT_A_CHAR.test(char)) badHere(`not well-formed XML: the character reference ${m[0]} is not a character XML allows`);
        out += char;
      }
      last = i + m[0].length;
    }
    return out + literal(raw.slice(last));
  }
  const lineBreaks = (raw) => raw.replace(/\r\n?/g, "\n");

  let i = 0;
  const bom = text.startsWith("﻿");
  if (bom) i = 1;
  let declaration = null;
  if (/^<\?xml[ \t\r\n?]/.test(text.slice(i, i + 6))) {
    DECLARATION.lastIndex = i;
    const m = DECLARATION.exec(text);
    if (!m) bad(i, 'unsupported XML: an XML declaration this reader does not understand (write <?xml version="1.0" encoding="utf-8"?>)');
    if (m[2] !== "1.0") bad(i, `unsupported XML: version="${m[2]}" (only XML 1.0 is read)`);
    if (m[4] !== undefined && !/^utf-?8$/i.test(m[4])) bad(i, `unsupported XML: encoding="${m[4]}" (save the file as UTF-8)`);
    declaration = { start: i, end: i + m[0].length, version: m[2], encoding: m[4] ?? null, standalone: m[6] ?? null };
    i = declaration.end;
  }

  let root = null;
  const before = [];
  const after = [];
  const stack = [];
  const add = (node) => {
    if (stack.length) {
      node.parent = stack[stack.length - 1];
      node.parent.children.push(node);
    } else (root ? after : before).push(node);
  };

  while (i < text.length) {
    if (text[i] !== "<") {
      const next = text.indexOf("<", i);
      const end = next === -1 ? text.length : next;
      const raw = text.slice(i, end);
      if (!stack.length) {
        if (!/^[ \t\r\n]*$/.test(raw)) bad(i + raw.search(/[^ \t\r\n]/), `not well-formed XML: text ${root ? "after" : "before"} the root element`);
        add({ type: "text", value: lineBreaks(raw), start: i, end });
      } else {
        const close = raw.indexOf("]]>");
        if (close !== -1) bad(i + close, 'not well-formed XML: "]]>" in text (write ]]&gt;)');
        add({ type: "text", value: decode(lineBreaks(raw), i), start: i, end });
      }
      i = end;
    } else if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end === -1) bad(i, "not well-formed XML: a comment that is never closed");
      const value = text.slice(i + 4, end);
      if (value.includes("--") || value.endsWith("-")) bad(i, 'not well-formed XML: "--" inside a comment');
      add({ type: "comment", value: lineBreaks(value), start: i, end: end + 3 });
      i = end + 3;
    } else if (text.startsWith("<![CDATA[", i)) {
      if (!stack.length) bad(i, "not well-formed XML: a CDATA section outside the root element");
      const end = text.indexOf("]]>", i + 9);
      if (end === -1) bad(i, "not well-formed XML: a CDATA section that is never closed");
      add({ type: "cdata", value: lineBreaks(text.slice(i + 9, end)), start: i, end: end + 3 });
      i = end + 3;
    } else if (text.startsWith("<!", i)) {
      bad(i, text.startsWith("<!DOCTYPE", i)
        ? "unsupported XML: a DOCTYPE (it can declare entities, which autoglot does not read; remove it)"
        : "unsupported XML: a <! declaration");
    } else if (text.startsWith("<?", i)) {
      bad(i, /^<\?xml(?:[ \t\r\n?]|$)/i.test(text.slice(i, i + 6))
        ? "not well-formed XML: an XML declaration that is not at the very start of the file"
        : "unsupported XML: a processing instruction (<?…?>)");
    } else if (text.startsWith("</", i)) {
      NAME.lastIndex = i + 2;
      const name = NAME.exec(text)?.[0];
      let end = i + 2 + (name?.length ?? 0);
      SPACE.lastIndex = end;
      end += SPACE.exec(text)[0].length;
      if (!name || text[end] !== ">") bad(i, "not well-formed XML: a malformed end tag");
      const open = stack.pop();
      if (!open) bad(i, `not well-formed XML: </${name}> closes nothing`);
      if (open.name !== name) bad(i, `not well-formed XML: </${name}> does not close <${open.name}> (line ${lineAt(open.start)})`);
      open.closeStart = i;
      open.end = end + 1;
      i = end + 1;
    } else {
      const element = startTag(i);
      if (stack.length) add(element);
      else if (root) bad(i, "not well-formed XML: a second root element");
      else root = element;
      if (!element.selfClosing) {
        if (stack.length >= MAX_DEPTH) bad(i, `unsupported XML: elements nested more than ${MAX_DEPTH} deep`);
        stack.push(element);
      }
      i = element.openEnd;
    }
  }
  if (stack.length) {
    const open = stack[stack.length - 1];
    bad(open.start, `not well-formed XML: <${open.name}> is never closed`);
  }
  if (!root) bad(i, "not well-formed XML: no root element");
  return { bom, declaration, root, before, after, lineAt };

  // Reads the start tag at `at`, attributes and namespaces included.
  function startTag(at) {
    NAME.lastIndex = at + 1;
    const name = NAME.exec(text)?.[0];
    if (!name) bad(at, 'not well-formed XML: a "<" that does not start a tag (write &lt;)');
    let j = at + 1 + name.length;
    const attrs = [];
    for (;;) {
      SPACE.lastIndex = j;
      const space = SPACE.exec(text)[0];
      j += space.length;
      if (text[j] === ">" || text.startsWith("/>", j)) break;
      if (j >= text.length) bad(at, `not well-formed XML: <${name} is never closed`);
      if (!space) bad(j, `not well-formed XML: a malformed tag <${name}>`);
      NAME.lastIndex = j;
      const attr = NAME.exec(text)?.[0];
      if (!attr) bad(j, `not well-formed XML: a malformed attribute in <${name}>`);
      const start = j;
      j += attr.length;
      SPACE.lastIndex = j;
      j += SPACE.exec(text)[0].length;
      if (text[j] !== "=") bad(j, `not well-formed XML: the attribute ${attr} in <${name}> has no value`);
      SPACE.lastIndex = j + 1;
      j += 1 + SPACE.exec(text)[0].length;
      ATTRIBUTE_VALUE.lastIndex = j;
      const m = ATTRIBUTE_VALUE.exec(text);
      if (!m) bad(j, `not well-formed XML: the value of ${attr} in <${name}> is not quoted or never closed`);
      const raw = m[1] ?? m[2];
      if (raw.includes("<")) bad(j, `not well-formed XML: a "<" in the value of ${attr} (write &lt;)`);
      if (attrs.some((other) => other.name === attr)) bad(start, `not well-formed XML: the attribute ${attr} twice in <${name}>`);
      // Attribute values: line breaks and tabs written as they are become spaces.
      attrs.push({ name: attr, value: decode(lineBreaks(raw), j, (s) => s.replace(/[\t\n]/g, " ")), start, end: j + m[0].length });
      j += m[0].length;
    }
    const selfClosing = text[j] === "/";
    const openEnd = j + (selfClosing ? 2 : 1);
    const element = {
      type: "element", name, prefix: "", local: name, ns: "", attrs, declares: new Map(), parent: null, children: [],
      start: at, openEnd, closeStart: selfClosing ? at : openEnd, end: openEnd, selfClosing,
    };
    resolve(element, stack.length ? stack[stack.length - 1] : null);
    return element;
  }

  // Namespaces in XML 1.0: declarations, then the URI of every prefix.
  function resolve(element, parent) {
    const split = (qname, at) => {
      const colon = qname.indexOf(":");
      if (colon === -1) return ["", qname];
      const prefix = qname.slice(0, colon);
      const local = qname.slice(colon + 1);
      if (!NCNAME.test(prefix) || !NCNAME.test(local)) bad(at, `not well-formed XML: the name ${qname} (at most one ":" between two names)`);
      return [prefix, local];
    };
    for (const attr of element.attrs) {
      const [prefix, local] = split(attr.name, attr.start);
      if (attr.name === "xmlns") element.declares.set("", attr.value);
      else if (prefix === "xmlns") {
        if (local === "xmlns" || (local === "xml") !== (attr.value === XML_NAMESPACE) || attr.value === XMLNS_NAMESPACE) {
          bad(attr.start, `not well-formed XML: the namespace declaration ${attr.name}="${attr.value}"`);
        }
        if (attr.value === "") bad(attr.start, `not well-formed XML: ${attr.name}="" (a prefix cannot be undeclared in XML 1.0)`);
        element.declares.set(local, attr.value);
      }
    }
    const scope = (prefix) => {
      if (prefix === "xml") return XML_NAMESPACE;
      for (let node = element; node; node = node === element ? parent : node.parent) {
        if (node.declares.has(prefix)) return node.declares.get(prefix);
      }
      return prefix === "" ? "" : null;
    };
    const [prefix, local] = split(element.name, element.start);
    if (prefix === "xmlns") bad(element.start, `not well-formed XML: the element name ${element.name}`);
    element.prefix = prefix;
    element.local = local;
    element.ns = scope(prefix);
    if (element.ns === null) bad(element.start, `not well-formed XML: the prefix ${prefix}: of <${element.name}> is not declared (add xmlns:${prefix}="…")`);
    const seen = new Set();
    for (const attr of element.attrs) {
      const [attrPrefix, attrLocal] = split(attr.name, attr.start);
      attr.prefix = attrPrefix;
      attr.local = attrLocal;
      if (attr.name === "xmlns" || attrPrefix === "xmlns") attr.ns = XMLNS_NAMESPACE;
      else if (attrPrefix === "") attr.ns = "";
      else {
        attr.ns = scope(attrPrefix);
        if (attr.ns === null) bad(attr.start, `not well-formed XML: the prefix ${attrPrefix}: of ${attr.name} is not declared (add xmlns:${attrPrefix}="…")`);
      }
      const expanded = `${attr.ns} ${attrLocal}`;
      if (attr.ns && attr.ns !== XMLNS_NAMESPACE && seen.has(expanded)) bad(attr.start, `not well-formed XML: two attributes named ${attrLocal} in one namespace in <${element.name}>`);
      seen.add(expanded);
    }
  }
}

// The attribute of `element` with this local name in namespace `ns` ("" for
// an attribute without a prefix), or undefined.
export function attribute(element, local, ns = "") {
  return element.attrs.find((attr) => attr.local === local && attr.ns === ns);
}

// Text for an element's content: &, < and > are written as references.
export function escapeText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Text for a double-quoted attribute value.
export function escapeAttribute(text) {
  return escapeText(text).replace(/"/g, "&quot;").replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");
}
