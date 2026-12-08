// Android string resources (res/values*/strings.xml), read with the XML
// subset of xml.mjs and the string rules of aapt2 (AOSP tools/aapt2:
// ResourceParser::FlattenXmlSubtree and ResourceUtils StringBuilder).
//
// What is a message
//   <string name="x">           the key x
//   <string-array name="x">     one key per item: x.0, x.1, ... (as YAML
//                               lists). An item that is a reference is kept
//                               in its place and is not a message.
//   <plurals name="x">          one message, the key plurals/x: its items
//                               as one ICU plural message, {count, plural,
//                               one {%d item} other {%d items}} (see
//                               ../plurals.mjs), translated into the
//                               categories the target language uses.
//   Not messages, never sent and never written to a translation:
//   translatable="false", a value that is a resource reference (@string/x,
//   @null, ?attr/x; see isReference), resources of other types (<dimen>,
//   <color>, <integer>, ...) and elements of other namespaces. A <plurals>
//   is no message when it is translatable="false", has no items, or has an
//   item that is a reference or whose { and } do not pair up (the run names
//   the last two: see untranslatedIn).
//
// The text of a message is what aapt2 compiles: escapes (\' \" \\ \n \t \@
// \? \# \uXXXX) read, white space outside "…" collapsed, the ends trimmed
// when the string has no styling tags. Inline markup is kept as tokens the
// model must return unchanged: each start and end tag of a styling element
// (<b>, </b>, <a href="…">, <annotation …>) with its text translated, and
// each <xliff:g>…</xliff:g> as one token, content included. CDATA is text,
// read with the same rules (aapt2 has no special case for it).
// "Tap <b>Save</b> to keep l\'état" is seen as  Tap <b>Save</b> to keep l'état
//
// Refused, with the file and line
//   anything xml.mjs refuses (a DOCTYPE, entities, ...); a root other than
//   <resources>; text directly inside <resources>; product="…" variants; a
//   second resource of one type and name; two messages with one key; an
//   unescaped apostrophe; \u without four hex digits or naming half of a
//   surrogate pair; a backslash that ends the text; a "…" part that runs into
//   or out of an <xliff:g>; an element of another namespace inside a string;
//   text that reads like the string's own markup (&lt;b&gt; next to <b>), or
//   like the markup of another item of its <plurals>.
//   In a translated file (checkTarget): any resource that is not a string,
//   string array or plurals, because the file is rewritten from the source;
//   a <plurals> with { or } that do not pair up whose source group is
//   translated (a run would replace it).
//
// Writing a translated file
//   The file's own text before <resources> and its <resources …> start tag
//   are kept (a new file gets an XML declaration and the source's start tag
//   without tools:locale). Then the messages in source order, each with the
//   source's start tag. A message whose text is unchanged keeps its bytes as
//   written in the file; new text is escaped (\' \" \\ \n \t, \@ and \? at
//   the start, \u0020 for a space that aapt2 would drop, \uXXXX for control
//   and invisible characters, &amp; &lt; &gt;). A <plurals> whose message is
//   unchanged keeps its whole element as written; a new one gets the
//   source's start tag and one <item> per category of the message, in the
//   order zero, one, two, few, many, other. The file's own <plurals> the
//   source does not have follow, as written. Comments are not copied. A namespace prefix the written content needs is declared on
//   <resources> when the kept start tag lacks it.

import { hasOwnKey, setOwn } from "../helpers.mjs";
import { balanced, joinPlural, readPlural } from "../plurals.mjs";
import { canonicalLocale, qualifierLocale } from "./android-locale.mjs";
import { fail } from "./shared.mjs";
import { XMLNS_NAMESPACE, attribute, escapeAttribute, escapeText, parseXml } from "./xml.mjs";

export const XLIFF_NAMESPACE = "urn:oasis:names:tc:xliff:document:1.2";
export const TOOLS_NAMESPACE = "http://schemas.android.com/tools";
const PROLOG = '<?xml version="1.0" encoding="utf-8"?>\n';
const QUANTITIES = new Set(["zero", "one", "two", "few", "many", "other"]);
// Resource types a reference can name (aapt2 Resource.cpp).
const TYPES = new Set(["anim", "animator", "array", "attr", "^attr-private", "bool", "color", "configVarying", "dimen", "drawable", "font", "fraction", "id", "integer", "interpolator", "layout", "macro", "menu", "mipmap", "navigation", "plurals", "raw", "string", "style", "styleable", "transition", "xml"]);
// The type aapt2 gives each element, for "a second resource of one type".
const ARRAYS = new Set(["string-array", "integer-array", "array"]);
const WHITE = /[ \t\n\r]/;
// Why a group whose text has unpaired braces is not a message.
const BRACES = "{ or } that do not pair up";

const lf = (text) => text.replace(/\r\n?/g, "\n");
// A start tag with "/>" written as an opening tag.
const opening = (tag) => tag.replace(/[ \t\n]*\/>$/, ">");

function parse(text, ctx = {}) {
  const doc = parseXml(text, ctx);
  const { root, lineAt } = doc;
  const line = (node) => lineAt(node.start);
  const bad = (node, message) => fail(ctx, line(node), message);
  if (root.ns !== "" || root.local !== "resources") bad(root, `the root element is <${root.name}>, not <resources>`);

  const messages = {};
  const views = new Map();
  const entries = [];
  const plurals = [];
  const owners = new Map();
  const typed = new Map();
  const claim = (key, value, what, node) => {
    if (owners.has(key)) bad(node, `two messages share the key ${JSON.stringify(key)}: ${owners.get(key)} and ${what}`);
    owners.set(key, what);
    setOwn(messages, key, value.view);
    views.set(key, value);
  };
  // ResourceUtils::ParseBool.
  const flag = (node, name, what) => {
    const attr = attribute(node, name);
    if (!attr) return true;
    const value = attr.value.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
    if (/^(?:true|TRUE|True)$/.test(value)) return true;
    if (/^(?:false|FALSE|False)$/.test(value)) return false;
    return bad(node, `${what} has ${name}="${attr.value}" (write true or false)`);
  };

  let previousEnd = root.openEnd;
  for (const node of root.children) {
    if (node.type === "comment") continue;
    if (node.type !== "element") {
      if (/[^ \t\n\r]/.test(node.value)) bad(node, "text directly inside <resources> (aapt2 refuses it)");
      continue;
    }
    const layout = { indent: indentOf(text, node.start), blank: /\n[ \t]*\n/.test(lf(text.slice(previousEnd, node.start))) };
    previousEnd = node.end;
    const element = node.local;
    const name = attribute(node, "name")?.value;
    const what = `<${element}${name === undefined ? "" : ` name="${name}"`}>`;
    const base = { ...layout, line: line(node), element: node.name, name: name ?? null, raw: lf(text.slice(node.start, node.end)), prefixes: outsidePrefixes(node) };
    if (node.ns !== "") {
      entries.push({ ...base, type: "foreign" });
      continue;
    }
    if (element === "eat-comment" || element === "skip") {
      entries.push({ ...base, type: "ignored" });
      continue;
    }
    if (name !== undefined) {
      const type = ARRAYS.has(element) ? "array" : element === "item" ? attribute(node, "type")?.value ?? "item" : element;
      const id = `${type} ${name}`;
      if (typed.has(id)) bad(node, `a second ${what} (the first is on line ${typed.get(id)})`);
      typed.set(id, line(node));
    }
    const resource = element === "string" || element === "string-array" || element === "plurals";
    if (!resource) {
      entries.push({ ...base, type: "other" });
      continue;
    }
    if (!name) bad(node, `<${element}> without a name`);
    const product = attribute(node, "product");
    if (product && product.value !== "") bad(node, `${what} has product="${product.value}" (product variants are not supported)`);
    const tag = opening(lf(text.slice(node.start, node.openEnd)));
    const translatable = flag(node, "translatable", what);

    if (element === "string") {
      const formatted = flag(node, "formatted", what);
      const value = readValue(node, text, ctx, lineAt, what);
      const entry = { ...base, type: "string", key: null, tag, tagPrefixes: tagPrefixes(node), selfClosing: node.selfClosing, translatable, value };
      if (translatable && !value.reference) {
        entry.key = name;
        claim(name, { ...value, formatted }, what, node);
      }
      entries.push(entry);
    } else if (element === "string-array") {
      const items = [];
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (child.ns !== "" || child.local !== "item") bad(child, `<${child.name}> inside ${what} (only <item> is read)`);
        const index = items.length;
        const itemWhat = `item ${index} of ${what}`;
        const value = readValue(child, text, ctx, lineAt, itemWhat);
        const item = {
          key: null, line: line(child), indent: indentOf(text, child.start), tag: opening(lf(text.slice(child.start, child.openEnd))),
          selfClosing: child.selfClosing, raw: lf(text.slice(child.start, child.end)), prefixes: outsidePrefixes(child), value,
        };
        if (translatable && !value.reference) {
          item.key = `${name}.${index}`;
          claim(item.key, { ...value, formatted: true }, itemWhat, child);
        }
        items.push(item);
      }
      const prefixes = tagPrefixes(node);
      for (const child of node.children) if (child.type === "element") for (const [prefix, uri] of tagPrefixes(child)) if (!prefixes.has(prefix)) prefixes.set(prefix, uri);
      entries.push({ ...base, type: "string-array", tag, tagPrefixes: prefixes, translatable, items, keys: items.filter((item) => item.key !== null).map((item) => item.key) });
    } else {
      const items = [];
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (child.ns !== "" || child.local !== "item") bad(child, `<${child.name}> inside ${what} (only <item quantity="…"> is read)`);
        const quantity = attribute(child, "quantity")?.value;
        if (!QUANTITIES.has(quantity)) bad(child, `an <item> of ${what} with quantity="${quantity ?? ""}" (write zero, one, two, few, many or other)`);
        if (items.some((item) => item.quantity === quantity)) bad(child, `a second <item quantity="${quantity}"> in ${what}`);
        const itemWhat = `<item quantity="${quantity}"> of ${what}`;
        const value = readValue(child, text, ctx, lineAt, itemWhat);
        items.push({
          quantity, line: line(child), indent: indentOf(text, child.start), reference: value.reference, view: value.reference ? null : value.view,
          tokens: value.tokens ?? [], inner: lf(text.slice(child.openEnd, child.closeStart)), value,
        });
      }
      const entry = { ...base, type: "plurals", key: null, why: null, tag, tagPrefixes: tagPrefixes(node), translatable, items };
      // One message per group: its forms as one plural message (see
      // ../plurals.mjs), keyed plurals/<name>, as Android itself names the
      // resource (@plurals/name): a <string> may have the same name, and no
      // resource name holds a "/".
      entry.why = !translatable ? 'translatable="false"'
        : items.some((item) => item.reference) ? "an item is a reference"
          : !items.length ? "no items"
            : items.some((item) => !balanced(item.view)) ? BRACES
              : null;
      if (entry.why === null) {
        const tokens = [];
        const prefixes = new Map();
        for (const item of items) {
          for (const token of item.tokens) if (!tokens.some((other) => other.text === token.text)) tokens.push(token);
          for (const [prefix, uri] of item.value.prefixes) if (!prefixes.has(prefix)) prefixes.set(prefix, uri);
        }
        // Each form is written back with the markup of all of them: none may
        // hold another form's markup as text.
        for (const item of items) {
          const own = splitByTokens(item.view, item.tokens);
          const all = splitByTokens(item.view, tokens);
          if (all.length !== own.length || all.some((part, i) => (part.token?.text ?? part.text) !== (own[i].token?.text ?? own[i].text))) {
            const clash = tokens.find((token) => !item.tokens.some((mine) => mine.text === token.text) && item.view.includes(token.text));
            fail(ctx, item.line, `<item quantity="${item.quantity}"> of ${what}: its text contains ${clash?.text ?? "markup"}, which is markup in another item (write the text differently)`);
          }
        }
        entry.key = `plurals/${name}`;
        claim(entry.key, { view: joinPlural(items.map((item) => [item.quantity, item.view])), tokens, prefixes, formatted: true, group: true }, what, node);
      }
      entries.push(entry);
      plurals.push(entry);
    }
  }

  // Without "/>" and, for a new translated file, without tools:locale.
  const rootTag = opening(lf(text.slice(root.start, root.openEnd)));
  const locale = attribute(root, "locale", TOOLS_NAMESPACE);
  let newRootTag = rootTag;
  if (locale) {
    let from = locale.start;
    while (from > root.start && WHITE.test(text[from - 1])) from--;
    newRootTag = opening(lf(text.slice(root.start, from) + text.slice(locale.end, root.openEnd)));
  }
  return {
    messages,
    meta: {
      prolog: lf(text.slice(doc.bom ? 1 : 0, root.start)),
      rootTag,
      newRootTag,
      rootLine: line(root),
      rootDeclares: new Map([...root.declares].filter(([prefix]) => prefix !== "")),
      toolsLocale: locale?.value ?? null,
      entries,
      views,
      plurals,
    },
  };
}

// The white space before an element on its line, or null when other text
// comes first on that line.
function indentOf(text, at) {
  const start = Math.max(text.lastIndexOf("\n", at - 1), text.lastIndexOf("\r", at - 1)) + 1;
  const lead = text.slice(start, at);
  return /^[ \t]*$/.test(lead) ? lead : null;
}

// The namespace prefixes an element's start tag uses and does not declare
// itself, with the URI each one stands for.
function tagPrefixes(element) {
  const out = new Map();
  for (const { prefix, ns } of [element, ...element.attrs]) {
    if (prefix && prefix !== "xml" && prefix !== "xmlns" && !element.declares.has(prefix)) out.set(prefix, ns);
  }
  return out;
}

// The namespace prefixes that `element` (or with `inner`, only its content)
// uses and does not declare itself, with the URI each one stands for.
function outsidePrefixes(element, inner = false) {
  const out = new Map();
  (function walk(node, declared, self) {
    const here = new Set(declared);
    if (!self) for (const prefix of node.declares.keys()) here.add(prefix);
    const use = (prefix, ns) => {
      if (prefix && prefix !== "xml" && prefix !== "xmlns" && !here.has(prefix) && !out.has(prefix)) out.set(prefix, ns);
    };
    if (!self) {
      use(node.prefix, node.ns);
      for (const attr of node.attrs) use(attr.prefix, attr.ns);
    }
    for (const child of node.children) if (child.type === "element") walk(child, here, false);
  })(element, new Set(), inner);
  return out;
}

// --- reading a value -------------------------------------------------------
// The content of a <string> or <item> as aapt2 reads it. Returns
//   { reference: true } for a resource reference, else
//   { reference: false, view, tokens, inner, prefixes, line, compiled }
// where `view` is the text with inline markup as tokens, `tokens` the
// markup of the value ({ text, span, ... }), `inner` the content as written
// and `compiled` what aapt2 compiles: { text, spans } (see the aapt2 job in
// .github/workflows/ci.yml, which compares the two).
function readValue(node, text, ctx, lineAt, what) {
  const bad = (at, problem) => fail(ctx, lineAt(at.start), `${what}: ${problem}`);
  // The content as FlattenXmlSubtree sees it: text (not split by comments),
  // and element boundaries. A styling element is a span: its start and end
  // reset the quote and white space state. <xliff:g> is untranslatable text
  // that resets nothing.
  const seq = [];
  let spanned = false;
  let all = "";
  const pushText = (value, own) => {
    if (value === "") return;
    const last = seq[seq.length - 1];
    if (last?.t === "text") last.value += value;
    else seq.push({ t: "text", value, own });
    all += value;
  };
  (function walk(parent, inToken) {
    for (const child of parent.children) {
      if (child.type === "comment") continue;
      if (child.type !== "element") {
        pushText(child.value, !inToken);
        continue;
      }
      if (child.ns === "") {
        spanned = true;
        // aapt2 names a span by its tag and attributes: "a;href=https://…".
        const tag = [child.name, ...child.attrs.filter((attr) => attr.ns !== XMLNS_NAMESPACE).map((attr) => `${attr.local}=${attr.value}`)].join(";");
        // role and name let a translation's tags be checked for nesting.
        seq.push({ t: "edge", reset: true, open: tag, token: inToken ? null : { text: lf(text.slice(child.start, child.openEnd)), span: true, role: child.selfClosing ? "empty" : "open", name: child.name } });
        walk(child, inToken);
        seq.push({ t: "edge", reset: true, close: true, token: inToken || child.selfClosing ? null : { text: lf(text.slice(child.closeStart, child.end)), span: true, role: "close", name: child.name } });
      } else if (child.ns === XLIFF_NAMESPACE && child.local === "g") {
        if (inToken) bad(child, "an <xliff:g> inside another <xliff:g> (aapt2 refuses it)");
        const inside = innerText(child);
        const token = {
          text: lf(text.slice(child.start, child.end)), span: false, role: "whole", spans: hasSpan(child),
          hasText: inside !== "", endsNonSpace: inside !== "" && !WHITE.test(inside[inside.length - 1]),
        };
        seq.push({ t: "edge", reset: false, token });
        walk(child, true);
        seq.push({ t: "edge", reset: false, token: null });
      } else {
        bad(child, `the element <${child.name}> (inside a string only styling tags such as <b> and <xliff:g> are read)`);
      }
    }
  })(node, false);

  // Without styling, the first piece of text loses its leading white space
  // and the last its trailing white space, before escapes are read.
  if (!spanned) {
    const texts = seq.filter((item) => item.t === "text");
    if (texts.length) {
      texts[0].value = texts[0].value.replace(/^[ \t\n\r]+/, "");
      texts[texts.length - 1].value = texts[texts.length - 1].value.replace(/[ \t\n\r]+$/, "");
    }
  }

  const state = { quote: false, space: false };
  const parts = [];
  let run = "";
  // What aapt2 compiles: the whole text, untranslatable parts included, and
  // its spans as { tag, first, last } in UTF-16 units (StringBuilder).
  let compiled = "";
  const spans = [];
  const open = [];
  for (const item of seq) {
    if (item.t === "text") {
      const out = appendText(item.value, state, (problem) => bad(node, problem));
      compiled += out;
      if (item.own) run += out;
      continue;
    }
    if (!item.reset && state.quote) bad(node, 'a part in double quotes that runs into or out of an <xliff:g> (close the quotes before it)');
    if (item.reset) {
      state.quote = false;
      state.space = false;
    }
    if (item.open !== undefined) {
      open.push(spans.length);
      spans.push({ tag: item.open, first: compiled.length, last: compiled.length - 1 });
    }
    if (item.close) spans[open.pop()].last = compiled.length - 1;
    if (item.token) {
      if (run) parts.push({ text: run });
      run = "";
      parts.push({ token: item.token });
    }
  }
  if (run) parts.push({ text: run });

  if (!spanned && isReference(all)) return { reference: true };

  const tokens = [];
  for (const part of parts) if (part.token && !tokens.some((token) => token.text === part.token.text)) tokens.push(part.token);
  const view = parts.map((part) => part.token?.text ?? part.text).join("");
  // Written back, the view is split at its tokens; that must give these parts.
  const again = splitByTokens(view, tokens);
  if (again.length !== parts.length || again.some((part, i) => (part.token?.text ?? part.text) !== (parts[i].token?.text ?? parts[i].text))) {
    const clash = tokens.find((token) => parts.some((part) => part.text?.includes(token.text))) ?? tokens[0];
    bad(node, `its text contains ${clash.text}, which is also markup in it (write the text differently)`);
  }
  return {
    reference: false, view, tokens, line: lineAt(node.start), compiled: { text: compiled, spans },
    inner: node.selfClosing ? "" : lf(text.slice(node.openEnd, node.closeStart)),
    prefixes: outsidePrefixes(node, true),
  };
}

function innerText(element) {
  let out = "";
  for (const child of element.children) out += child.type === "element" ? innerText(child) : child.type === "comment" ? "" : child.value;
  return out;
}

function hasSpan(element) {
  return element.children.some((child) => child.type === "element" && (child.ns === "" || hasSpan(child)));
}

// ResourceUtils StringBuilder::AppendText. `state` carries the quote and
// white space state from one piece of text to the next.
function appendText(value, state, bad) {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (!state.quote && WHITE.test(c)) {
      if (!state.space) out += " ";
      state.space = true;
      continue;
    }
    state.space = false;
    if (c === "\\") {
      if (i + 1 >= value.length) bad("a backslash at the end of the text (write \\\\ for a backslash)");
      const e = value[++i];
      if (e === "t") out += "\t";
      else if (e === "n") out += "\n";
      else if (e === "u") {
        const digits = value.slice(i + 1, i + 5);
        if (!/^[0-9A-Fa-f]{4}$/.test(digits)) bad(`the escape \\u${digits.replace(/[^0-9A-Za-z][\s\S]*$/, "")} (write \\u and four hex digits)`);
        const code = parseInt(digits, 16);
        // aapt2 compiles no character for a \u escape of a surrogate, and
        // none for a pair of them either: "\uD83E\uDDD8" is "" in the app.
        if (code >= 0xdc00 && code <= 0xdfff) bad(`the escape \\u${digits}, half of a surrogate pair, which aapt2 drops (write the character itself)`);
        if (code >= 0xd800 && code <= 0xdbff) {
          const low = /^\\u([dD][c-fC-F][0-9A-Fa-f]{2})/.exec(value.slice(i + 5))?.[1];
          if (low) bad(`the escapes \\u${digits}\\u${low}, a surrogate pair, which aapt2 drops: the app shows nothing for them (write ${String.fromCharCode(code, parseInt(low, 16))} itself)`);
          bad(`the escape \\u${digits}, half of a surrogate pair, which aapt2 drops (write the character itself)`);
        }
        out += String.fromCharCode(code);
        i += 4;
      } else if (/[\ud800-\udbff]/.test(e) && /[\udc00-\udfff]/.test(value[i + 1] ?? "")) out += e + value[++i];
      // \' \" \\ \@ \? \# and any other character after a backslash: the character.
      else out += e;
    } else if (c === '"') state.quote = !state.quote;
    else if (!state.quote && c === "'") bad("an unescaped apostrophe (write \\' or put the text in double quotes; aapt2 refuses it)");
    else out += c;
  }
  return out;
}

// android::ExtractResourceName: [package:][type/]entry.
function resourceName(text) {
  let start = text[0] === "@" ? 1 : 0;
  let pkg = "";
  let type = "";
  let hasPkg = false;
  let hasType = false;
  for (let i = start; i < text.length; i++) {
    if (type === "" && text[i] === "/") {
      hasType = true;
      type = text.slice(start, i);
      start = i + 1;
    } else if (pkg === "" && text[i] === ":") {
      hasPkg = true;
      pkg = text.slice(start, i);
      start = i + 1;
    }
  }
  if ((hasPkg && pkg === "") || (hasType && type === "")) return null;
  return { type, entry: text.slice(start) };
}

// ResourceUtils TryParseNullOrEmpty and TryParseReference on the text of a
// string without styling: @null, @empty, @[+][*][package:]type/name, or
// ?[package:][attr/]name. "@username is taken" is text; "?anything" is a
// reference unless the "?" is escaped.
export function isReference(raw) {
  const text = raw.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
  if (text === "@null" || text === "@empty") return true;
  if (text[0] === "@") {
    const create = text[1] === "+";
    let rest = text.slice(create ? 2 : 1);
    const isPrivate = rest[0] === "*";
    if (isPrivate) rest = rest.slice(1);
    if (rest === "") return false;
    const name = resourceName(rest);
    if (!name || name.entry === "") return false;
    const dot = name.type.indexOf(".");
    const type = dot !== -1 && dot !== name.type.length - 1 ? name.type.slice(0, dot) : name.type;
    if (!TYPES.has(type)) return false;
    return !(create && (isPrivate || type !== "id"));
  }
  if (text[0] === "?") {
    const name = resourceName(text.slice(1));
    return name !== null && (name.type === "" || name.type === "attr") && name.entry !== "";
  }
  return false;
}

// --- writing a value -------------------------------------------------------
// Splits a value at the given tokens: at each "<", the longest token that
// starts there. Returns { text } and { token } parts.
export function splitByTokens(value, tokens) {
  const parts = [];
  let from = 0;
  for (let at = value.indexOf("<"); at !== -1; at = value.indexOf("<", at)) {
    let best = null;
    for (const token of tokens) if ((!best || token.text.length > best.text.length) && value.startsWith(token.text, at)) best = token;
    if (!best) {
      at++;
      continue;
    }
    if (at > from) parts.push({ text: value.slice(from, at) });
    parts.push({ token: best });
    at += best.text.length;
    from = at;
  }
  if (from < value.length) parts.push({ text: value.slice(from) });
  return parts;
}

// Characters written as \uXXXX: controls, no-break and other Unicode spaces,
// direction marks and the byte order mark, so they stay visible in review,
// and U+FFFE and U+FFFF, which XML cannot hold.
const ESCAPED = /[\x00-\x08\x0b-\x1f\x7f-\xa0\u1680\u2000-\u200b\u200e\u200f\u2028-\u202f\u205f-\u2064\u2066-\u2069\u3000\ufeff\ufffe\uffff]/;

// The content of a <string> or <item> that aapt2 reads as `value`, with
// `tokens` (the source's markup) written as they are. A space is written
// as it is only where aapt2 keeps it: after another character of the same
// text, and at the edge of a text next to a styling tag or after an
// <xliff:g> that ends in text. Anywhere else it is \u0020.
export function writeValue(value, tokens = []) {
  const parts = splitByTokens(value, tokens);
  const spanned = parts.some((part) => part.token && (part.token.span || part.token.spans));
  let out = "";
  parts.forEach((part, k) => {
    if (part.token) {
      out += part.token.text;
      return;
    }
    const before = parts[k - 1]?.token;
    const after = parts[k + 1]?.token;
    const leading = before ? before.span || before.endsNonSpace : false;
    const trailing = Boolean(after) && (spanned || parts.slice(k + 1).some((next) => (next.token ? next.token.hasText : next.text !== "")));
    // The first text aapt2 reads would make "@…" or "?…" a reference.
    const first = parts.slice(0, k).every((earlier) => earlier.token && !earlier.token.span && !earlier.token.hasText);
    const s = part.text;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      const code = c.charCodeAt(0);
      if (c === " ") {
        let plain = i === 0 ? leading : s[i - 1] !== " ";
        if (i === s.length - 1) plain &&= trailing;
        out += plain ? " " : "\\u0020";
      } else if (c === "\\") out += "\\\\";
      else if (c === '"') out += '\\"';
      else if (c === "'") out += "\\'";
      else if (c === "\n") out += "\\n";
      else if (c === "\t") out += "\\t";
      else if (first && i === 0 && (c === "@" || c === "?")) out += `\\${c}`;
      else if (ESCAPED.test(c)) out += `\\u${code.toString(16).padStart(4, "0")}`;
      else out += escapeText(c);
    }
  });
  return out;
}

function serialize(messages, { meta, sourceMeta } = {}) {
  const source = sourceMeta ?? looseMeta(messages);
  const own = meta ?? null;
  const needed = new Map();
  const need = (prefixes) => {
    for (const [prefix, uri] of prefixes) if (!needed.has(prefix)) needed.set(prefix, uri);
  };
  const body = [];
  const write = (layout, text) => body.push(`${layout.blank && body.length ? "\n" : ""}\n${layout.indent ?? "    "}${text}`);
  // The content of a message: the file's own bytes when its text is the
  // same, else the text escaped around the source's markup.
  const content = (key) => {
    const mine = own?.views.get(key);
    if (mine && mine.view === messages[key]) {
      need(mine.prefixes);
      return mine.inner;
    }
    const theirs = source.views.get(key);
    if (theirs) need(theirs.prefixes);
    return writeValue(String(messages[key]), theirs?.tokens ?? []);
  };
  const element = (entry, inner, name) => (inner === "" && entry.selfClosing ? entry.raw : `${entry.tag}${inner}</${name}>`);

  const ownPlurals = new Map((own?.plurals ?? []).map((entry) => [entry.name, entry]));
  for (const entry of source.entries) {
    // The target's own copy of a string, array or plurals the source does
    // not translate: kept as written (see keptIn).
    const override = own && overrideOf(entry, own);
    if (override && (override.type === "string-array" ? override.keys.every((key) => hasOwnKey(messages, key)) : override.key === null || hasOwnKey(messages, override.key))) {
      need(override.prefixes);
      write(entry, override.raw);
    } else if (entry.type === "plurals" && entry.key !== null && hasOwnKey(messages, entry.key)) {
      const mine = ownPlurals.get(entry.name);
      if (mine?.key && own.views.get(mine.key).view === messages[entry.key]) {
        // Unchanged: the file's own <plurals> as written.
        need(mine.prefixes);
        write(entry, mine.raw);
        continue;
      }
      // New: the source's start tag, then one item per form of the message,
      // in the order of the categories, each escaped around the source's markup.
      const theirs = source.views.get(entry.key);
      need(entry.tagPrefixes);
      need(theirs.prefixes);
      const indent = entry.indent ?? "    ";
      const itemIndent = entry.items[0]?.indent ?? `${indent}    `;
      const items = readPlural(messages[entry.key]).branches.map(([quantity, text]) => `\n${itemIndent}<item quantity="${quantity}">${writeValue(text, theirs.tokens)}</item>`);
      write(entry, `${entry.tag}${items.join("")}\n${indent}</plurals>`);
    } else if (entry.type === "string" && entry.key !== null && hasOwnKey(messages, entry.key)) {
      need(entry.tagPrefixes);
      write(entry, element(entry, content(entry.key), "string"));
    } else if (entry.type === "string-array" && entry.keys.length && entry.keys.every((key) => hasOwnKey(messages, key))) {
      need(entry.tagPrefixes);
      for (const item of entry.items) if (item.key === null) need(item.prefixes);
      const indent = entry.indent ?? "    ";
      const items = entry.items.map((item) => `\n${item.indent ?? `${indent}    `}${item.key === null ? item.raw : element(item, content(item.key), "item")}`);
      write(entry, `${entry.tag}${items.join("")}\n${indent}</string-array>`);
    }
  }
  // The file's own <plurals> the source does not have: kept as written,
  // after the source's (see keptIn).
  const sourcePlurals = new Set(source.entries.filter((entry) => entry.type === "plurals").map((entry) => entry.name));
  for (const kept of own?.plurals ?? []) {
    if (sourcePlurals.has(kept.name) || (kept.key !== null && !hasOwnKey(messages, kept.key))) continue;
    need(kept.prefixes);
    write(kept, kept.raw);
  }

  let rootTag = own ? own.rootTag : source.newRootTag;
  const declares = own ? own.rootDeclares : source.rootDeclares;
  const missing = [...needed].filter(([prefix]) => !declares.has(prefix));
  if (missing.length) rootTag = `${rootTag.slice(0, -1).replace(/[ \t\n]+$/, "")}${missing.map(([prefix, uri]) => ` xmlns:${prefix}="${escapeAttribute(uri)}"`).join("")}>`;
  return `${own ? own.prolog : PROLOG}${rootTag}${body.join("")}\n</resources>\n`;
}

// The target's entry for a source string, array or plurals that the source
// does not translate (translatable="false", a reference, or a group that is
// no message), or null.
function overrideOf(entry, own) {
  const untranslated = entry.type === "string-array" ? entry.keys.length === 0 : (entry.type === "string" || entry.type === "plurals") && entry.key === null;
  return untranslated ? own.entries.find((other) => other.type === entry.type && other.name === entry.name) ?? null : null;
}

// What a translated file keeps of its own that the source does not
// translate: its copies of the source's untranslated strings, arrays and
// plurals (a French support_url where the source marks it
// translatable="false"), and <plurals> the source does not have. Returns the
// message keys among them, which the run keeps as it keeps a target's extra
// plural forms, and one line that names them, or null.
function keptIn({ meta, sourceMeta }, ctx = {}) {
  if (!meta || !sourceMeta) return null;
  const paths = [];
  const named = [];
  for (const entry of sourceMeta.entries) {
    const override = overrideOf(entry, meta);
    if (!override) continue;
    if (override.type !== "string-array" && override.key !== null) paths.push([override.key]);
    if (override.type === "string-array") for (const key of override.keys) paths.push([key]);
    if (entry.type === "plurals") named.push(`<plurals> ${entry.name} (${entry.why} in the source)`);
    else named.push(`${entry.name} (${entry.translatable ? "a reference" : 'translatable="false"'} in the source)`);
  }
  const sourcePlurals = new Set(sourceMeta.plurals.map((entry) => entry.name));
  for (const entry of meta.plurals) {
    if (sourcePlurals.has(entry.name)) continue;
    if (entry.key !== null) paths.push([entry.key]);
    named.push(`<plurals> ${entry.name} (not in the source)`);
  }
  if (!named.length) return null;
  return { paths, note: `Kept as written in ${ctx.file ?? "a translated file"}: ${named.join(", ")}.` };
}

// A source to follow when there is none: every message a <string>.
function looseMeta(messages) {
  const entries = Object.keys(messages).map((key) => ({
    type: "string", key, name: key, tag: `<string name="${escapeAttribute(key)}">`, selfClosing: false, indent: "    ", blank: false, tagPrefixes: new Map(),
  }));
  return { entries, views: new Map(), newRootTag: "<resources>", rootDeclares: new Map() };
}

// A translated file is rewritten from the source's strings, so a resource
// of another kind would be lost. A group of its own whose text cannot be one
// plural message, where the source's group is translated, would be replaced
// by a translation: it is refused too.
function checkTarget({ meta, sourceMeta }, ctx) {
  const translated = new Set((sourceMeta?.plurals ?? []).filter((entry) => entry.key !== null).map((entry) => entry.name));
  for (const entry of meta.entries) {
    if (entry.type === "other" || entry.type === "foreign") {
      fail(ctx, entry.line, `<${entry.element}${entry.name === null ? "" : ` name="${entry.name}"`}> is not a string: autoglot rewrites this file from the source's strings and would drop it (move it to a file of its own)`);
    }
    if (entry.type === "plurals" && entry.why === BRACES && translated.has(entry.name)) {
      fail(ctx, entry.line, `<plurals name="${entry.name}"> has an item with ${BRACES}, so it cannot be read as one plural message, and a run would replace it with a new translation (write the braces in pairs)`);
    }
  }
  for (const [prefix, uri] of meta.rootDeclares) {
    const theirs = sourceMeta?.rootDeclares.get(prefix);
    if (theirs !== undefined && theirs !== uri) fail(ctx, meta.rootLine, `xmlns:${prefix} is "${uri}" here but "${theirs}" in the source file (use the source's)`);
  }
}

// Every resource of a file by its key: strings by name, plurals as
// plurals/name, array items as name.0, name.1, ..., other resources by name.
function allKeys(meta) {
  return meta.entries.flatMap((entry) => {
    if (entry.type === "string-array") return entry.items.map((_, index) => `${entry.name}.${index}`);
    if (entry.type === "plurals") return [`plurals/${entry.name}`];
    return entry.name === null || entry.type === "foreign" || entry.type === "ignored" ? [] : [entry.name];
  });
}

// The language of the source file, from <resources tools:locale="en">: a
// BCP 47 name, or null when the file does not say.
function sourceLocale(meta) {
  const value = meta?.toolsLocale;
  if (!value) return null;
  return canonicalLocale(value) ?? qualifierLocale(value) ?? null;
}

// --- placeholders ----------------------------------------------------------
// java.util.Formatter conversions, as String.format() reads them:
// %[index$|<][flags][width][.precision]conversion, %% (a percent sign) and
// %n (a line separator). Each is read with its argument: the explicit n$,
// the previous one for %<, or its place among the unnumbered ones. Flags,
// width and precision are free; the conversion letter is kept (%s is not
// %d, %tY is not %tm). A % that starts no conversion is read as "%". %%
// is only ever two percent signs in a row: "Save 50%, 60%" holds none.
const CONVERSION = /%(?:(%)|(?:(\d+)\$|(<))?([-#+ 0,(]*)(\d+)?(?:\.(\d+))?([tT][A-Za-z]|[bBhHsScCdoxXeEfgGaAn])|)/g;
const WORD = /[\p{L}\p{N}]/u;
// A numbered conversion of an argument, and of an integer, as readPrintf()
// lists them ("%1$s", "%2$d"; not "%n" or a stray "%").
const ARGUMENT = /^%\d+\$/;
const INTEGER = /^%\d+\$[doxX]$/;
// Percent signs that are not printf syntax: fullwidth, Arabic, small.
const PERCENT_SIGNS = /[％٪﹪]/;
// Markup when no source markup is known: <xliff:g …>…</xliff:g> and tags.
const MARKUP = /<xliff:g\b[^<>]*\/>|<xliff:g\b[^<>]*>[\s\S]*?<\/xliff:g\s*>|<\/?[A-Za-z_][^<>]*>/g;

// What the printf reading of a value holds, as .strings reads it (see
// ./strings.mjs) but with Java's syntax:
//   conversions  the numbered conversions ("%1$s", "%n"), with a stray % as "%"
//   percent      whether it holds %%
//   format       whether it is a format string: it holds %% or a conversion
//                whose % is not followed by a space ("% d" in "100% done" is
//                text)
//   certain      the syntax only a format string holds, as written: %%, a
//                numbered %1$… or relative %<… conversion, and a conversion
//                written directly after the % (no flag, width or precision)
//                that is not followed by a letter or digit: %d and %s are,
//                but not "%-o" in Hungarian "50%-os", "%10d" in Turkish
//                "%10dan" or "%ig" in German "100%ige"
function readPrintf(value) {
  const conversions = new Set();
  const certain = [];
  // Conversions without the space flag, as written ("%d", "%-o" in "50%-os").
  const written = [];
  let next = 1;
  let previous = 0;
  let percent = false;
  let format = false;
  const text = String(value);
  for (const match of text.matchAll(CONVERSION)) {
    const [whole, pct, number, relative, flags = "", width, precision, conversion] = match;
    if (pct) {
      percent = format = true;
      certain.push(whole);
      continue;
    }
    if (conversion === undefined) {
      conversions.add("%");
      continue;
    }
    const plain = !flags && width === undefined && precision === undefined && !number && !relative;
    const after = text.codePointAt(match.index + whole.length);
    const followed = after !== undefined && WORD.test(String.fromCodePoint(after));
    if (conversion === "n") {
      conversions.add("%n");
      if (flags.includes(" ")) continue;
      format = true;
      written.push(whole);
      if (plain && !followed) certain.push(whole);
      continue;
    }
    const argument = number ? Number(number) : relative ? previous : next++;
    previous = argument;
    const key = `%${argument}$${conversion}`;
    conversions.add(key);
    if (flags.includes(" ")) continue;
    format = true;
    written.push(whole);
    if (number || relative || (plain && !followed)) certain.push(whole);
  }
  return { conversions: [...conversions].sort(), percent, format, certain, written };
}

// A plain-text source ("Up to 50% off", "100% sure") may be translated with
// % as the language writes it ("50%-os kedvezmény", "%50lik indirim",
// "100 % lokal"), but not with what only a format string holds. With
// `keepPercent` (formatted="false" and %% in the source, which the app shows
// as written), the translation may hold %% too.
function plainText(from, to, keepPercent = false) {
  const certain = keepPercent ? to.certain.filter((item) => item !== "%%") : to.certain;
  return certain.length ? `source=[] got=[${certain.join(",")}] (the source is plain text, not a format string)` : null;
}

// A format string must keep its conversions: the same arguments with the
// same conversion letters, in any order when numbered. It may drop the
// numbers when each conversion still gets its argument ("%s von %d" for
// "%1$s of %2$d"): aapt2 warns, but the string builds, as the Android Gradle
// plugin runs aapt2 with --legacy. A stray % (one that starts no conversion)
// counts too: when the source has one, the translation has one too, or
// writes it as %%, ％, ٪ or ﹪; when the source has none, neither has the
// translation. When the source holds %%, the translation must hold a percent
// sign: %%, or ％, ٪ or ﹪, which are not printf syntax ("%d％オフ", "خصم
// %d٪"); a translation may add %% where the source has none. As for .strings
// (see ./strings.mjs), the messages say why, and how to get past a value
// whose % is text.
function formatString(from, to, translation) {
  const equal = (a, b) => a.length === b.length && a.every((token, index) => token === b[index]);
  // A stray % of the source may be written %%, ％, ٪ or ﹪ in the translation.
  const same = equal(from.conversions, to.conversions) ||
    (from.conversions.includes("%") && !to.conversions.includes("%") && (to.percent || PERCENT_SIGNS.test(translation)) && equal(from.conversions.filter((token) => token !== "%"), to.conversions));
  const shown = ({ conversions, percent }) => [...conversions, ...(percent ? ["%%"] : [])].join(",");
  const lists = `source=[${shown(from)}] got=[${shown(to)}]`;
  if (same && from.percent && !to.percent && !PERCENT_SIGNS.test(translation)) return `${lists} (the translation drops the percent sign)`;
  if (same && (to.format || to.conversions.length === 0)) return null;
  // A source whose only conversions are a % followed by a letter, as in
  // "20%off" or "50%-os", may well be text that reads as a format string.
  if (from.written.length && !from.certain.length) {
    return `${lists} (the source reads as a format string because of "${from.written[0]}" in it; if that % is text, translate this value by hand and record it with --adopt, as the README describes)`;
  }
  if (!same) return lists;
  return to.conversions.some((token) => token !== "%")
    ? `${lists} (every conversion of the translation has a space after the %, as in "% d", so autoglot reads it as plain text, not a format string: write the conversions as the source does)`
    : `${lists} (the translation's % starts no conversion, and it holds no %% or conversion beside it)`;
}

// The markup of a value: with the source string's own markup known, its
// tokens (real elements of the source, nothing that merely looks like a tag:
// "Press &lt;Ctrl&gt;+S" holds none), else anything that looks like a tag.
function markupOf(value, tokens) {
  if (!tokens) return String(value).match(MARKUP) ?? [];
  return splitByTokens(String(value), tokens).filter((part) => part.token).map((part) => part.token);
}

// Styling tags Android reads, written as text (HTML in CDATA for
// Html.fromHtml()): a translation that holds one its source does not would
// show "<i>" in the app, and one that drops a link or changes its target
// would change what the app shows. They are compared as readTag() reads
// them, and must nest where the source's do.
const STYLING = /<\/?(?:a|b|i|u|s|em|strong|big|small|sup|sub|strike|tt|font|annotation|li|ul|ol|br|p|span|xliff:g)\b[^<>]*>/gi;
const stylingText = (value, tokens) => splitByTokens(String(value), tokens).filter((part) => part.text !== undefined).flatMap((part) => part.text.match(STYLING) ?? []);
// A tag written as text, read as HTML reads it: its name, whether it is an
// end tag or closes itself, and its attributes, in any order, with a quoted
// and an unquoted value alike (aapt2 drops the quotes of <a href="#"> in
// CDATA, and Html.fromHtml() reads <a href=#> the same). An unquoted value
// takes a "/" (<a href=https://x.org/> is a start tag); <br>, <br/> and
// <br /> are one tag. Returns { key, name, kind } with kind "open", "close"
// or "empty".
const VOID = new Set(["br", "hr", "img"]);
function readTag(tag) {
  const [, end, name, rest] = /^<(\/?)([^\s/>]+)([\s\S]*)>$/.exec(tag);
  const lower = name.toLowerCase();
  const attributes = [];
  let closes = false;
  let i = 0;
  while (i < rest.length) {
    if (/\s/.test(rest[i])) {
      i++;
      continue;
    }
    if (rest[i] === "/" && /^\/\s*$/.test(rest.slice(i))) {
      closes = true;
      break;
    }
    // An attribute without a name (<a ="https://x.org">, or "=" right after a
    // value) is read as one named "", so the tag matches none of the source's
    // and the translation is refused. Only "=" is left here, and the value
    // below reads past it.
    const attr = /^[^\s=/>]+|^\//.exec(rest.slice(i))?.[0] ?? "";
    i += attr.length;
    while (/\s/.test(rest[i] ?? "")) i++;
    let value = "";
    if (rest[i] === "=") {
      i++;
      while (/\s/.test(rest[i] ?? "")) i++;
      const quote = rest[i] === '"' || rest[i] === "'" ? rest[i] : null;
      const stop = quote ? rest.indexOf(quote, i + 1) : -1;
      if (quote && stop !== -1) {
        value = rest.slice(i + 1, stop);
        i = stop + 1;
      } else {
        value = /^[^\s>]*/.exec(rest.slice(i))[0];
        i += value.length;
      }
    }
    if (attr !== "/") attributes.push(`${attr.toLowerCase()}="${value}"`);
  }
  const kind = end ? "close" : closes || VOID.has(lower) ? "empty" : "open";
  const key = `<${end}${lower}${attributes.sort().map((item) => ` ${item}`).join("")}${kind === "empty" && !VOID.has(lower) ? "/" : ""}>`;
  return { key, name: lower, kind };
}

// Whether tags open and close in order: each end tag closes the last
// open tag of its name, and every open tag is closed.
function nests(tags) {
  const open = [];
  for (const { name, kind } of tags) {
    if (kind === "open") open.push(name);
    else if (kind === "close" && open.pop() !== name) return false;
  }
  return open.length === 0;
}

// Inline markup must come back as often as the source has it, and nest:
// "</b>Speichern<b>" holds the right tags, but no XML file can.
function checkMarkup(source, translation, tokens) {
  const from = markupOf(source, tokens);
  const to = markupOf(translation, tokens);
  const text = (item) => item.text ?? item;
  const counted = (list) => list.map(text).sort().join("\u0000");
  const shown = (list) => list.map(text).join(",");
  if (counted(from) !== counted(to)) return `source=[${shown(from)}] got=[${shown(to)}]`;
  if (!tokens) return null;
  const extraFrom = stylingText(source, tokens);
  const extraTo = stylingText(translation, tokens);
  const keys = (list) => list.map((tag) => readTag(tag).key);
  if (counted(keys(extraFrom)) !== counted(keys(extraTo))) return `source=[${shown([...from, ...extraFrom])}] got=[${shown([...to, ...extraTo])}] (tags that are not markup of the source)`;
  // Tags written as text nest like real ones, where the source's do.
  if (nests(extraFrom.map(readTag)) && !nests(extraTo.map(readTag))) return `source=[${shown(extraFrom)}] got=[${shown(extraTo)}] (the tags do not nest)`;
  const open = [];
  for (const token of to) {
    if (token.role === "open") open.push(token.name);
    else if (token.role === "close" && open.pop() !== token.name) return `source=[${shown(from)}] got=[${shown(to)}] (the tags do not nest)`;
  }
  return open.length ? `source=[${shown(from)}] got=[${shown(to)}] (the tags do not nest)` : null;
}

// translate.mjs asks this in place of placeholderSets, with the message's
// key and the source file's meta: null when the translation keeps the
// placeholders, else what each side holds. Markup first, then {name}
// placeholders (each as often as the source has it), then printf. For a
// plural group it is asked once per branch, with the source's markup of the
// whole group and, for a branch that stands for one number, mayOmit.
function checkPlaceholders(source, translation, context = {}) {
  const info = context.key !== undefined ? context.sourceMeta?.views?.get(context.key) : undefined;
  const markup = checkMarkup(source, translation, info?.tokens);
  if (markup) return markup;
  const names = (value) => (String(value).match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) ?? []).sort();
  if (names(source).join() !== names(translation).join()) return `source=[${names(source).join(",")}] got=[${names(translation).join(",")}]`;
  const from = readPrintf(source);
  const to = readPrintf(translation);
  // formatted="false": aapt2 does not check the string, but apps still pass
  // such strings to String.format() (aapt2 itself suggests formatted="false"
  // for "%s %s"). A source with a conversion only a format string holds
  // (%s, %1$s, %<s) is checked as one, % signs included; any other is plain
  // text, whose %% the translation may keep.
  if (info && info.formatted === false) {
    return from.certain.some((item) => item !== "%%") ? formatString(from, to, translation) : plainText(from, to, from.percent);
  }
  // A plural form that stands for one number (Polish one: 1) may write the
  // number as a word, "jeden element" for "%d items": it may leave out the
  // source's integer conversions (%d, %o, %x, %X), or the source's only
  // conversion whatever its type (it is the count then: apps pass numbers
  // formatted for the language as %s), never another one ("%1$s ma jeden
  // element" for "%1$s has %2$d items", not "Jeden element"), and never add
  // or change one.
  if (context.mayOmit && from.format) {
    const only = from.conversions.filter((token) => ARGUMENT.test(token)).length === 1;
    return formatString({ ...from, conversions: from.conversions.filter((token) => token === "%" || to.conversions.includes(token) || !(only || INTEGER.test(token))) }, to, translation);
  }
  return from.format ? formatString(from, to, translation) : plainText(from, to);
}

// <plurals> of the source that a run leaves alone although they are
// translatable (an item is a reference, or has { or } that do not pair up),
// for one line in the run, its summary and doctor.
function untranslatedIn(meta) {
  const groups = (meta?.plurals ?? []).filter((entry) => entry.translatable && entry.key === null);
  if (!groups.length) return null;
  const named = groups.map((entry) => `${entry.name} (${entry.why})`);
  const listed = named.length > 5 ? `${named.slice(0, 5).join(", ")} and ${named.length - 5} more` : named.join(", ");
  return {
    what: `${groups.length === 1 ? "the <plurals>" : `${groups.length} <plurals>`} ${listed}`,
    note: "such a group cannot be sent as one plural message: each translated file keeps its own copy as written",
  };
}

// What a translated file holds that a run replaces with a translation
// although the file's own copy is not a message: a <plurals> that is
// translatable="false", has no items or has a reference item, where the
// source's group of that name is translated. One line, or null. (A group with
// { or } that do not pair up is refused instead: see checkTarget.)
function replacedIn({ meta, sourceMeta }, ctx = {}) {
  if (!meta || !sourceMeta) return null;
  const translated = new Set(sourceMeta.plurals.filter((entry) => entry.key !== null).map((entry) => entry.name));
  const named = meta.plurals.filter((entry) => entry.key === null && entry.why !== BRACES && translated.has(entry.name)).map((entry) => `${entry.name} (${entry.why})`);
  if (!named.length) return null;
  return `In ${ctx.file ?? "a translated file"}, ${named.length === 1 ? "the <plurals>" : `${named.length} <plurals>`} ${named.join(", ")} cannot be read as plural messages: a run replaces ${named.length === 1 ? "it" : "them"} with a translation of the source's group.`;
}

// The keys of the messages that are plural groups (see ../plurals.mjs).
function pluralKeys(meta) {
  return (meta?.plurals ?? []).filter((entry) => entry.key !== null).map((entry) => entry.key);
}

export const android = {
  name: "android",
  label: "Android strings.xml",
  extensions: [".xml"],
  promptHint: " These are Android string resources. Keep printf placeholders such as %s, %d, %1$s and %2$d with their numbers and letters (use %1$s-style numbers to reorder them), and write %% wherever the source writes %%. Keep XML tags such as <b>, </b> and <xliff:g …>…</xliff:g> exactly as written, and never translate inside <xliff:g>. Keep every link target (an href value) and every URL exactly as the source writes it, also where a page in the target language exists. Write plain text, without Android's backslash escapes: an apostrophe as ' and a quotation mark as \", never \\' or \\\" (the file is escaped when it is written).",
  checkPlaceholders,
  allKeys,
  checkTarget,
  sourceLocale,
  untranslatedIn,
  keptIn,
  replacedIn,
  pluralKeys,
  parse,
  serialize,
};
