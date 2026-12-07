import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { catalogLayout, parsePattern } from "../bin/catalogs.mjs";
import { resolvePaths } from "../bin/config.mjs";
import { icuArguments } from "../bin/formats/arb.mjs";
import { CatalogError, FORMATS, SUPPORTED_EXTENSIONS, checkKeys, formatForFile, holdsJson, readCatalog } from "../bin/formats/index.mjs";
import { extractPlaceholders, flatten, mergeOrdered } from "../bin/helpers.mjs";
import { ADVERSARIAL, KEYS, rng } from "./fixtures/seeded.mjs";

const [json, arb, yaml, properties, strings, android] = FORMATS;
const C = String.fromCharCode;

function rejects(fn, message) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CatalogError, `expected a CatalogError, got ${error.stack}`);
    assert.equal(error.message, message);
    return true;
  });
}

describe("format registry", () => {
  test("picks the format from the file extension", () => {
    assert.deepEqual(SUPPORTED_EXTENSIONS, [".json", ".arb", ".yaml", ".yml", ".properties", ".strings", ".xml"]);
    assert.equal(formatForFile("messages/en.json"), json);
    assert.equal(formatForFile("lib/l10n/app_en.arb"), arb);
    assert.equal(formatForFile("config/locales/en.yml"), yaml);
    assert.equal(formatForFile("locales/en.YAML"), yaml);
    assert.equal(formatForFile("src/messages.properties"), properties);
    assert.equal(formatForFile("MyApp/en.lproj/Localizable.strings"), strings);
    assert.equal(formatForFile("app/src/main/res/values/strings.XML"), android);
  });

  test("an unknown extension is an error that lists the supported ones", () => {
    assert.throws(() => formatForFile("locale/de/LC_MESSAGES/django.po"), {
      message: 'Unsupported catalog file type ".po" (locale/de/LC_MESSAGES/django.po). Supported: .json, .arb, .yaml, .yml, .properties, .strings, .xml.',
    });
    assert.throws(() => formatForFile("locales/en"), /Unsupported catalog file type "\(no extension\)"/);
  });

  test("keys that collide once flattened are refused; any other key is accepted", () => {
    rejects(
      () => checkKeys({ "a.b": "flat", a: { b: "nested" } }, { file: "en.yml" }),
      'en.yml: two messages share the key "a.b" once nested keys are joined with dots',
    );
    checkKeys(JSON.parse('{"checkout.total": "x", "key: colon": "y", "404": "z", "constructor": "c", " leading space": "s", "#hash": "h", "__proto__": "p", "": "e"}'), { file: "x.properties" });
  });

  test("a file that is not UTF-8 is refused instead of being read as mojibake", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autoglot-enc-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "messages_de.properties");
    writeFileSync(file, Buffer.from([0x6b, 0x3d, 0x47, 0x72, 0xfc, 0xdf, 0x65, 0x0a])); // "k=Gruesse" with u-umlaut and sharp s in ISO-8859-1
    rejects(() => readCatalog(properties, file, { file: "messages_de.properties" }),
      "messages_de.properties: not valid UTF-8 (convert the file to UTF-8; ISO-8859-1 is not supported)");
  });
});

test("a JSON catalog under a .properties or YAML name is recognised, and nothing those formats read is mistaken for one", () => {
  const object = '{\n  "hello": "Hello",\n  "nav": { "home": "Home" }\n}\n';
  for (const format of [properties, yaml]) {
    assert.equal(holdsJson(format, object), true, format.name);
    assert.equal(holdsJson(format, `\ufeff \r\n${object}\n\n`), true, format.name);
  }
  // ARB is JSON by definition; JSON is JSON.
  for (const format of [json, arb]) assert.equal(holdsJson(format, object), false, format.name);
  // `{}` is an empty YAML mapping, which YAML reads; as .properties it is one junk key.
  assert.equal(holdsJson(yaml, "{}\n"), false);
  assert.deepEqual(yaml.parse("{}\n", { file: "en.yml" }).messages, {});
  assert.equal(holdsJson(properties, "{}\n"), true);
  // Only a whole text that is one JSON object counts.
  for (const text of ["{a: b}\n", '{"a": "b",}\n', '# note\n{"a": "b"}\n', '{"a": "b"}\nc=d\n', '["a"]\n', '"a"\n', "null\n", "{\n", "{=brace\nb=c\n", "a=b\n", "a: b\n", ""]) {
    assert.equal(holdsJson(properties, text), false, JSON.stringify(text));
    assert.equal(holdsJson(yaml, text), false, JSON.stringify(text));
  }
});

describe("JSON", () => {
  test("is written exactly as before: two spaces, final newline, no escaping of non-ASCII", () => {
    const messages = { a: { b: `Gr${C(0xfc)}${C(0xdf)}e "q" \n`, list: ["x", 1] }, n: 3, empty: {} };
    assert.equal(json.serialize(messages, { meta: null, sourceMeta: null, locale: "de" }), JSON.stringify(messages, null, 2) + "\n");
    assert.deepEqual(json.parse('{"a":{"b":"c"}}', {}), { messages: { a: { b: "c" } }, meta: null });
    assert.throws(() => json.parse("{", {}), SyntaxError);
  });
});

describe("ARB", () => {
  const source = `{
  "@@locale": "en",
  "@@last_modified": "2026-01-01",
  "greeting": "Hello {name}",
  "@greeting": { "description": "Home greeting", "placeholders": { "name": { "type": "String" } } },
  "404": "Not found",
  "cart": "{count, plural, =0{Empty} one{1 item} other{{count} items}}"
}\r\n`;

  test("messages are the keys that do not start with @", () => {
    const { messages, meta } = arb.parse(source, { file: "app_en.arb" });
    assert.deepEqual(messages, { 404: "Not found", greeting: "Hello {name}", cart: "{count, plural, =0{Empty} one{1 item} other{{count} items}}" });
    // As with JSON catalogs, a key that is a whole number sorts first.
    assert.deepEqual(meta.order, ["404", "greeting", "cart"]);
    assert.deepEqual(meta.globals, [["@@locale", "en"], ["@@last_modified", "2026-01-01"]]);
    assert.deepEqual([...meta.attributes.keys()], ["greeting"]);
  });

  test("a new target gets its own @@locale and the messages in source order, without the source's attributes", () => {
    const { messages, meta } = arb.parse(source, { file: "app_en.arb" });
    assert.equal(arb.serialize(messages, { meta: null, sourceMeta: meta, locale: "pt_BR" }), `{
  "@@locale": "pt_BR",
  "404": "Not found",
  "greeting": "Hello {name}",
  "cart": "{count, plural, =0{Empty} one{1 item} other{{count} items}}"
}
`);
    assert.equal(arb.serialize({}, { meta: null, sourceMeta: meta, locale: "de" }), '{\n  "@@locale": "de"\n}\n');
    assert.equal(arb.serialize({}, { meta: null, sourceMeta: arb.parse("{}", {}).meta, locale: "de" }), "{}\n");
  });

  test("a target keeps its own metadata; a stale @@locale is corrected", () => {
    const { meta: sourceMeta } = arb.parse(source, { file: "app_en.arb" });
    const target = arb.parse(`{
  "@@locale": "en",
  "@@x-reviewer": "Ana",
  "greeting": "Hallo {name}",
  "@greeting": { "x-note": "checked" },
  "@gone": { "x-note": "orphan" }
}`, { file: "app_de.arb" });
    const merged = mergeOrdered({ greeting: "", cart: "" }, target.messages, { cart: "Wagen" });
    assert.equal(arb.serialize(merged, { meta: target.meta, sourceMeta, locale: "de" }), `{
  "@@locale": "de",
  "@@x-reviewer": "Ana",
  "greeting": "Hallo {name}",
  "@greeting": {
    "x-note": "checked"
  },
  "cart": "Wagen"
}
`);
  });

  test("fails closed on a message that is not a string and on invalid JSON", () => {
    rejects(() => arb.parse('{\n  "ok": "x",\n  "nested": { "a": "b" }\n}', { file: "app_en.arb" }),
      'app_en.arb:3: the value of "nested" is not a string (ARB messages are strings; metadata keys start with "@")');
    rejects(() => arb.parse("[]", { file: "app_en.arb" }), "app_en.arb:1: an ARB file must contain a JSON object at its root");
    assert.throws(() => arb.parse('{\n  "a": "b",\n}', { file: "app_en.arb" }), (error) => error instanceof CatalogError && /^app_en\.arb:\d+: invalid ARB \(JSON\) syntax: /.test(error.message));
  });

  test("ICU arguments are compared by name and kind; the plain {name} check would misread plural branches", () => {
    const plural = "{count, plural, =0{No items} one{item} other{items}} for {name}";
    // The shared check sees the branch bodies {item} and {items} as placeholders.
    assert.deepEqual([...extractPlaceholders(plural)].sort(), ["item", "items", "name"]);
    assert.deepEqual([...icuArguments(plural)].sort(), ["count,plural", "name"]);
    // A correct German translation changes the branch text, not the arguments.
    assert.deepEqual(icuArguments("{count, plural, =0{Keine Artikel} one{Artikel} other{Artikel}} f\u00fcr {name}"), icuArguments(plural));
    // Languages may need other plural categories.
    assert.deepEqual(icuArguments("{count, plural, one{a} few{b} many{c} other{d}}"), icuArguments("{count, plural, one{a} other{d}}"));
    assert.deepEqual([...icuArguments("{gender, select, male{He has {n, number, integer}} other{They}} {when, date, short} '{literal}' it''s")].sort(),
      ["gender,select", "n,number", "when,date"]);
    assert.deepEqual([...icuArguments("{count, plural, offset:1 =0{none} other{# more}}")], ["count,plural"]);
    assert.deepEqual([...icuArguments("Don't panic, {name}")], ["name"]);
    // Dropping the plural, renaming or losing an argument changes the result.
    assert.notDeepEqual(icuArguments("{count} items"), icuArguments(plural));
    assert.notDeepEqual(icuArguments("{anzahl, plural, one{a} other{b}} {name}"), icuArguments(plural));
    // Text that is not well-formed ICU falls back to the plain check.
    for (const broken of ["{count, plural, one{a}", "open { brace", "{count, plural}", "{}", "a } b"]) assert.equal(icuArguments(broken), null, broken);
    // French and Italian elision: Flutter reads an apostrophe as text unless use-escaping is on.
    const sets = (value) => arb.placeholderSets(value).map((set) => [...set].sort().join("|"));
    assert.deepEqual(sets("The {item} of {owner}"), ["item|owner"]);
    assert.ok(sets("L'{item} de l'{owner}").includes("item|owner"));
    assert.ok(sets("{gender, select, male{Il a vu l'{post}} other{Ils ont vu l'{post}}} l'{post}").includes("gender,select|post"));
    assert.ok(sets("{n, plural, one{Un'{thing}} other{{n} dell'{thing}}}").includes("n|n,plural|thing"));
    assert.equal(arb.placeholderSets("open { brace"), null);
    // Nesting too deep to read falls back to the plain check instead of throwing.
    assert.equal(icuArguments("{a, select, x{".repeat(20000)), null);
  });
});

describe("Java properties", () => {
  test("reads separators, comments, continuations and escapes the way java.util.Properties does", () => {
    const text = [
      "# comment", "! also a comment", "", "   \t ",
      "plain=value", "colon:value", "space value", "  indented   =   spaced out  ",
      "checkout.total = Total: {0}", "empty=", "bare", "path=c:\\\\temp\\\\x",
      "esc=tab\\there\\nnext\\rcr\\fff", "uni=caf\\u00e9 \\u65E5\\u672c", "odd=\\q\\=\\:\\#\\!\\ end",
      "key\\ with\\ space=v1", "key\\=eq\\:col = v2", "\\#notcomment=v3", "\\ lead=v4",
      "long = first \\", "      second \\", "\tthird", "ends\\\\", "nextline=separate",
      "trail=keeps spaces  ", "dup=one", "dup=two", "=empty key", "a=b=c", "a2:b:c", "tabsep\tv", "ff\fv",
    ].join("\n") + "\n";
    const { messages, meta } = properties.parse(text, { file: "m.properties" });
    assert.deepEqual(messages, {
      plain: "value", colon: "value", space: "value", indented: "spaced out  ",
      "checkout.total": "Total: {0}", empty: "", bare: "", path: "c:\\temp\\x",
      esc: "tab\there\nnext\rcr\fff", uni: `caf${C(0xe9)} ${C(0x65e5)}${C(0x672c)}`, odd: "q=:#! end",
      "key with space": "v1", "key=eq:col": "v2", "#notcomment": "v3", " lead": "v4",
      long: "first second third", "ends\\": "", nextline: "separate",
      trail: "keeps spaces  ", dup: "two", "": "empty key", a: "b=c", a2: "b:c", tabsep: "v", ff: "v",
    });
    assert.equal(meta.order.indexOf("dup"), meta.order.lastIndexOf("dup"));
    assert.equal(meta.unicodeEscapes, true);
  });

  test("reads CRLF and CR line endings, a byte order mark and a continuation that ends the file", () => {
    assert.deepEqual(properties.parse(`${C(0xfeff)}a=1\r\nb=2 \\\r\n   3\rc=4\\`, {}).messages, { a: "1", b: "2 3", c: "4" });
  });

  test("fails closed on a malformed \\u escape, with the line of the entry", () => {
    rejects(() => properties.parse("ok=1\n\nbad=x\\u12G4\n", { file: "messages_de.properties" }),
      'messages_de.properties:3: malformed \\uXXXX escape "\\u12G4"');
    rejects(() => properties.parse("a=1\nb=two \\\n  lines\\u00\n", { file: "m.properties" }), 'm.properties:2: malformed \\uXXXX escape "\\u00"');
  });

  test("writes key=value lines in source order with exactly the escapes a reader needs", () => {
    const sourceMeta = { order: ["404", "b.c", "a", "key with space", "#x", "eq=k", "multi", "lead", "trail", "inv"], unicodeEscapes: false };
    const messages = {
      a: `Gr${C(0xfc)}${C(0xdf)}e = "q": #1 !`, 404: "Not found", "b.c": "c:\\dir", "key with space": "v", "#x": "v", "eq=k": "v",
      multi: "l1\nl2\ttab", lead: "  two", trail: "end ", inv: `a${C(0xa0)}b${C(0x200b)}`,
    };
    assert.equal(properties.serialize(messages, { meta: null, sourceMeta }), [
      "404=Not found", "b.c=c:\\\\dir", `a=Gr${C(0xfc)}${C(0xdf)}e = "q": #1 !`, "key\\ with\\ space=v", "\\#x=v", "eq\\=k=v",
      "multi=l1\\nl2\\ttab", "lead=\\ \\ two", "trail=end\\u0020", "inv=a\\u00a0b\\u200b", "",
    ].join("\n"));
    assert.equal(properties.serialize({}, { meta: null, sourceMeta }), "");
  });

  test("uses \\uXXXX for non-ASCII text only when the source file does so itself", () => {
    const escaped = properties.parse("a=caf\\u00e9\n", {}).meta;
    const raw = properties.parse(`a=caf\\u00e9\nb=${C(0xe9)}\n`, {}).meta;
    const none = properties.parse("a=cafe\n", {}).meta;
    assert.deepEqual([escaped.unicodeEscapes, raw.unicodeEscapes, none.unicodeEscapes], [true, false, false]);
    const messages = { a: `${C(0xfc)}ber ${String.fromCodePoint(0x1f600)}` };
    assert.equal(properties.serialize(messages, { meta: null, sourceMeta: { ...escaped, order: ["a"] } }), "a=\\u00fcber \\ud83d\\ude00\n");
    assert.equal(properties.serialize(messages, { meta: null, sourceMeta: { ...none, order: ["a"] } }), `a=${C(0xfc)}ber ${String.fromCodePoint(0x1f600)}\n`);
  });
});

describe("YAML", () => {
  const rails = [
    "---",
    "# Rails locale file",
    "en:",
    "  hello: Hello world",
    '  "quoted key": "a \\"q\\" \\n nl \\u00e9"',
    "  single: 'it''s'",
    "  multi: this is",
    "    folded text",
    "",
    "    second paragraph",
    "  literal: |",
    "    line1",
    "",
    "      indented",
    "  folded: >-",
    "    a",
    "    b",
    "",
    "    c",
    "  keep: |+",
    "    text",
    "",
    "  count: 3",
    "  enabled: true",
    "  nothing:",
    "  tilde: ~",
    "  date:",
    "    day_names: [Sunday, Monday, ~]",
    "    order:",
    "    - :year",
    "    - :month",
    "    abbr:",
    "      - Sun",
    '      - "Mon"',
    "  nested:",
    "    deep: value # trailing comment",
    "    url: http://example.com/a#b",
    "    empty: {}",
    "    none: []",
    '  "404": Not found',
    "",
  ].join("\n");

  test("reads the documented subset; a locale root is detected and left out of the keys", () => {
    const { messages, meta } = yaml.parse(rails, { file: "en.yml", locale: "en" });
    assert.equal(meta.root, "en");
    assert.equal(meta.docStart, true);
    assert.deepEqual(flatten(messages), {
      404: "Not found",
      hello: "Hello world", "quoted key": `a "q" \n nl ${C(0xe9)}`, single: "it's",
      multi: "this is folded text\nsecond paragraph", literal: "line1\n\n  indented\n", folded: "a b\nc", keep: "text\n\n",
      "date.day_names.0": "Sunday", "date.day_names.1": "Monday", "date.abbr.0": "Sun", "date.abbr.1": "Mon",
      "nested.deep": "value", "nested.url": "http://example.com/a#b",
    });
    // Without the file's locale there is no root to detect.
    assert.deepEqual(Object.keys(yaml.parse(rails, { file: "en.yml" }).messages), ["en"]);
    assert.equal(yaml.parse(rails, { file: "en.yml", locale: "de" }).meta.root, null);
    assert.equal(yaml.parse("pt-BR:\n  a: b\n", { locale: "pt_BR" }).meta.root, "pt-BR");
  });

  test("reads CRLF line endings, a byte order mark and an empty file", () => {
    assert.deepEqual(yaml.parse(`${C(0xfeff)}a: 1st\r\nb:\r\n  c: |\r\n    x\r\n    y\r\n`, {}).messages, { a: "1st", b: { c: "x\ny\n" } });
    for (const empty of ["", "\n", "# only a comment\n", "---\n", "{}\n", "--- # c\n{ }\n...\n"]) assert.deepEqual(yaml.parse(empty, {}).messages, {}, JSON.stringify(empty));
  });

  test("a new target follows the source: locale root, key spelling, order, values that are not text", () => {
    const { messages, meta } = yaml.parse(rails, { file: "en.yml", locale: "en" });
    assert.equal(yaml.serialize(messages, { meta: null, sourceMeta: meta, locale: "de" }), [
      "---",
      "de:",
      "  hello: Hello world",
      '  "quoted key": "a \\"q\\" \\n nl \u00e9"',
      "  single: it's",
      '  multi: "this is folded text\\nsecond paragraph"',
      '  literal: "line1\\n\\n  indented\\n"',
      '  folded: "a b\\nc"',
      '  keep: "text\\n\\n"',
      "  count: 3",
      "  enabled: true",
      "  nothing:",
      "  tilde: ~",
      "  date:",
      "    day_names:",
      "      - Sunday",
      "      - Monday",
      "      - ~",
      "    order:",
      "      - :year",
      "      - :month",
      "    abbr:",
      "      - Sun",
      "      - Mon",
      "  nested:",
      "    deep: value",
      "    url: http://example.com/a#b",
      "    empty: {}",
      "    none: []",
      '  "404": Not found',
      "",
    ].join("\n"));
    assert.equal(yaml.serialize({}, { meta: null, sourceMeta: yaml.parse("en:\n  a: b\n", { locale: "en" }).meta, locale: "no" }), '"no": {}\n');
    assert.equal(yaml.serialize({}, { meta: null, sourceMeta: yaml.parse("a: b\n", { locale: "en" }).meta, locale: "de" }), "{}\n");
  });

  test("a target keeps its own non-text values and loses nothing it already has", () => {
    const source = yaml.parse("en:\n  title: Title\n  precision: 3\n  days: [Sun, ~]\n  new: New\n", { locale: "en" });
    const target = yaml.parse("de:\n  precision: 2\n  days:\n    - So\n    - null\n  title: Titel\n", { locale: "de" });
    assert.deepEqual(target.messages, { days: { 0: "So" }, title: "Titel" });
    const merged = mergeOrdered(source.messages, target.messages, { new: "Neu" });
    assert.equal(yaml.serialize(merged, { meta: target.meta, sourceMeta: source.meta, locale: "de" }),
      "de:\n  title: Titel\n  precision: 2\n  days:\n    - So\n    - null\n  new: Neu\n");
  });

  test("a target must be rooted like the source", () => {
    const rooted = yaml.parse("en:\n  a: b\n", { locale: "en" }).meta;
    const flat = yaml.parse("a: b\n", { locale: "en" }).meta;
    const check = (text, sourceMeta) => yaml.checkTarget({ meta: yaml.parse(text, { locale: "de" }).meta, sourceMeta, locale: "de" }, { file: "de.yml" });
    rejects(() => check("en:\n  a: b\n", rooted), 'de.yml: expected one top-level key "de:" holding every message, like "en:" in the source file');
    rejects(() => check("a: b\n", rooted), 'de.yml: expected one top-level key "de:" holding every message, like "en:" in the source file');
    rejects(() => check("de:\n  a: b\n", flat), 'de.yml: found a top-level locale key "de:" but the source file has none');
    check("de:\n  a: b\n", rooted);
    check("a: b\n", flat);
    check("", rooted);
    check("{}\n", flat);
  });

  test("fails closed, naming the file, the line and the construct", () => {
    const cases = [
      ["a: &anchor value\n", 1, "unsupported YAML: an anchor (&)"],
      ["a: x\nb: *alias\n", 2, "unsupported YAML: an alias (*)"],
      ["a: !!str 1\n", 1, "unsupported YAML: a tag (!)"],
      ["base: x\nother:\n  <<: x\n", 3, "unsupported YAML: a merge key (<<)"],
      ['"<<": x\n', 1, "unsupported YAML: a merge key (<<)"],
      ["? complex\n: v\n", 1, "unsupported YAML: a complex key (?)"],
      ["a: {b: c}\n", 1, "unsupported YAML: a mapping written in { }"],
      ["a: [b, [c]]\n", 1, "unsupported YAML: a list or mapping inside a [ ] list"],
      ["a: [b,\n  c]\n", 1, "unsupported YAML: a list written over several lines in [ ]"],
      ["a:\n  - b: c\n", 2, "unsupported YAML: a mapping inside a list"],
      ["a:\n  - - b\n", 2, "unsupported YAML: a list inside a list"],
      ["a:\n  -\n    b: c\n", 3, "unsupported YAML: a mapping or list inside a list"],
      ["- a\n- b\n", 1, "unsupported YAML: a list at the top level (expected keys)"],
      ["a: 1\n---\nb: 2\n", 2, "unsupported YAML: more than one document (---)"],
      ["a: 1\n...\nb: 2\n", 3, "unsupported YAML: content after the document end marker (...)"],
      ["%YAML 1.2\n---\na: 1\n", 1, "unsupported YAML: a directive (%)"],
      ["a:\n\tb: c\n", 2, "unsupported YAML: a tab used for indentation"],
      ["a: b\n \t\nc: d\n", 2, "unsupported YAML: a tab on an otherwise empty line"],
      ["a: b\na: c\n", 2, 'duplicate key "a"'],
      ["a: b\n'a': c\n", 2, 'duplicate key "a"'],
      ["a: b\n  c: d\n", 2, 'unsupported YAML: a ": " inside an unquoted value (quote the value)'],
      ["a: b: c\n", 1, 'unsupported YAML: a ": " inside an unquoted value (quote the value)'],
      ["a:\n  b: c\n d: e\n", 3, "unsupported YAML: unexpected indentation"],
      ["a:\n    b: c\n  d: e\n", 3, "unsupported YAML: unexpected indentation"],
      ["just text\n", 1, 'expected "key: value"'],
      ["a: yes\n", 1, "unsupported YAML: the plain value yes is a boolean for YAML 1.1 readers and a string for YAML 1.2 readers (quote it to make it text)"],
      ["a: [No]\n", 1, "unsupported YAML: the plain value No is a boolean for YAML 1.1 readers and a string for YAML 1.2 readers (quote it to make it text)"],
      ["a: %{count} items\n", 1, 'unsupported YAML: a plain value that starts with "%" (quote it)'],
      ["a: @handle\n", 1, 'unsupported YAML: a plain value that starts with "@" (quote it)'],
      ['a: "never closed\n', 1, "unsupported YAML: a quoted value that is never closed"],
      ['a: "bad \\q escape"\n', 1, "unsupported YAML: the escape \\q in a double-quoted value"],
      ['a: "x" y\n', 1, "unsupported YAML: text after a quoted value"],
      ["a: |x\n  b\n", 1, 'unsupported YAML: the block scalar header "|x"'],
      ["a: |\n  text", 2, "unsupported YAML: a block scalar that ends the file without a final line break (end the file with a line break)"],
      ["a: |2\n  x\n      \n", 3, "unsupported YAML: a line of only spaces, indented deeper than the text of its block scalar"],
      ["a: - b\n", 1, "unsupported YAML: a list item that starts on the line of its key"],
      [": v\n", 1, "unsupported YAML: an empty key"],
    ];
    for (const [text, line, message] of cases) rejects(() => yaml.parse(text, { file: "config/locales/en.yml" }), `config/locales/en.yml:${line}: ${message}`);
  });

  test("values that are not text are never messages", () => {
    const raw = ["3", "-1.5", "+7", "1e3", "0x1F", "017", "0o17", "1_000", "1,000", "1:30", ".5", ".inf", "-.INF", ".NaN", "true", "False", "NULL", "~", "2024-01-02", "2024-01-02 10:00:00", ":symbol", "3D", "e5"];
    for (const value of raw) assert.deepEqual(yaml.parse(`a: ${value}\n`, {}).messages, {}, value);
    const text = ["3 items", "v1.2", "1st", "+", ".", "truely", "nullable", "a:b", "x # y".replace(" #", "#"), "Sunday", "~tilde", "2 + 2"];
    for (const value of text) assert.deepEqual(yaml.parse(`a: ${value}\n`, {}).messages, { a: value }, value);
    assert.deepEqual(yaml.parse('a: "3"\nb: \'true\'\nc: "yes"\nd: ""\n', {}).messages, { a: "3", b: "true", c: "yes", d: "" });
  });
});

// --- round trips -----------------------------------------------------------
// Whatever a model returns is data. Each format must write it so that the
// file reads back as exactly that string.

function sourceFor(format, messages) {
  // A source file with the same keys, the way a project would have one.
  return format.parse(format.serialize(messages, { meta: null, sourceMeta: null, locale: "en" }), { locale: "en" }).meta;
}

for (const format of [arb, properties, yaml]) {
  describe(`${format.label} round trips`, () => {
    test("every adversarial string survives as a value", () => {
      const messages = Object.fromEntries(ADVERSARIAL.map((value, index) => [`k${index}`, value]));
      const text = format.serialize(messages, { meta: null, sourceMeta: sourceFor(format, messages), locale: "de" });
      const back = format.parse(text, { file: "out", locale: "de" }).messages;
      assert.deepEqual(Object.entries(back), Object.entries(messages));
    });

    test("seeded random catalogs read back unchanged, and writing them again gives the same bytes", () => {
      const r = rng(20261206);
      for (let round = 0; round < 300; round++) {
        const nested = format === yaml;
        const used = new Set();
        const build = (depth) => {
          const out = {};
          for (let n = 1 + r.int(6); n--;) {
            let key;
            do { key = r.pick(KEYS) + (r.chance(0.5) ? r.int(40) : ""); } while (used.has(key));
            used.add(key);
            out[key] = nested && depth < 2 && r.chance(0.25)
              ? build(depth + 1)
              : r.chance(0.6) ? r.pick(ADVERSARIAL) : `${r.pick(ADVERSARIAL)} ${r.pick(ADVERSARIAL)}`;
          }
          return out;
        };
        const messages = build(0);
        const sourceMeta = sourceFor(format, messages);
        const locale = r.pick(["de", "pt-BR", "no", "zh_Hans", "y"]);
        const text = format.serialize(messages, { meta: null, sourceMeta, locale });
        const parsed = format.parse(text, { file: "out", locale });
        assert.deepEqual(Object.entries(flatten(parsed.messages)).sort(), Object.entries(flatten(messages)).sort(), text);
        assert.equal(format.serialize(parsed.messages, { meta: parsed.meta, sourceMeta, locale }), text);
      }
    });
  });
}

test("YAML: a rooted target reads back under its own locale, including locales YAML could take for booleans", () => {
  const source = yaml.parse("en:\n  a: A\n  b:\n    c: C\n", { locale: "en" });
  for (const locale of ["de", "no", "y", "on", "pt-BR", "zh_Hans"]) {
    const text = yaml.serialize({ a: "x", b: { c: "y" } }, { meta: null, sourceMeta: source.meta, locale });
    const back = yaml.parse(text, { locale });
    assert.equal(back.meta.root, locale);
    assert.deepEqual(back.messages, { a: "x", b: { c: "y" } });
  }
  assert.match(yaml.serialize({ a: "x", b: { c: "y" } }, { meta: null, sourceMeta: source.meta, locale: "no" }), /^"no":\n/);
});

// --- file naming -----------------------------------------------------------
describe("catalog file naming", () => {
  test("the default layout is <messagesDir>/<locale> plus the source's extension", () => {
    const jsonLayout = catalogLayout({ source: "/p/messages/en.json", messagesDir: "/p/messages" });
    assert.equal(jsonLayout.legacyJson, true);
    assert.equal(jsonLayout.pathFor("de"), join("/p/messages", "de.json"));
    // JSON keeps taking any *.json name for a locale, as it always has.
    assert.deepEqual(["de.json", "en-US.json", "notes.txt", "x.y.json"].map(jsonLayout.localeOf), ["de", "en-US", null, "x.y"]);
    const yml = catalogLayout({ source: "/p/config/locales/en.yml", messagesDir: "/p/config/locales" });
    assert.equal(yml.format, yaml);
    assert.equal(yml.sourceLocale, "en");
    assert.equal(yml.pattern, "[locale].yml");
    // Other formats only take names that look like a locale.
    assert.deepEqual(["de.yml", "pt-BR.yml", "zh_Hans.yml", "devise.en.yml", "models.yml", "errors-de.yml", "de.yaml", "a.yml"].map(yml.localeOf),
      ["de", "pt-BR", "zh_Hans", null, null, null, null, null]);
  });

  test("a files pattern names the directory, the prefix and the suffix", () => {
    const layout = catalogLayout({ source: join("/p/lib/l10n", "app_en.arb"), messagesDir: "/p/lib/l10n", files: join("/p/lib/l10n", "app_[locale].arb") });
    assert.equal(layout.format, arb);
    assert.equal(layout.sourceLocale, "en");
    assert.equal(layout.pathFor("pt_BR"), join("/p/lib/l10n", "app_pt_BR.arb"));
    assert.deepEqual(["app_de.arb", "app_pt_BR.arb", "app_.arb", "other_de.arb", "app_de.json", "app_en.arb.bak"].map(layout.localeOf), ["de", "pt_BR", null, null, null, null]);
    // A default-locale file without a locale in its name is a valid source.
    const java = catalogLayout({ source: "/p/src/messages.properties", messagesDir: "/p/src", files: join("/p/src", "messages_[locale].properties") });
    assert.equal(java.sourceLocale, null);
    assert.deepEqual(["messages_de.properties", "messages.properties", "messages_de_DE.properties"].map(java.localeOf), ["de", null, "de_DE"]);
  });

  test("a pattern is refused when the placeholder is missing or repeated", () => {
    assert.throws(() => parsePattern("res/values-[locale]/strings_[locale].properties"), {
      message: '"files" (res/values-[locale]/strings_[locale].properties) has [locale] in a directory name and in the file name. Use it once, in one of the two, for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json".',
    });
    assert.throws(() => parsePattern("lib/l10n/app_[locale]_[locale].arb"), {
      message: '"files" (lib/l10n/app_[locale]_[locale].arb) must contain [locale] exactly once: in the file name or as one directory name, for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json".',
    });
    assert.throws(() => parsePattern("lib/l10n/app_en.arb"), {
      message: '"files" (lib/l10n/app_en.arb) needs a [locale] placeholder in the file name or as a directory name, for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json".',
    });
    assert.throws(() => parsePattern("l10n/[locale]"), { message: '"files" (l10n/[locale]) must end with a file extension after [locale].' });
    assert.throws(() => parsePattern("l10n/[locale].po"), /Unsupported catalog file type "\.po"/);
    assert.deepEqual(parsePattern(join("lib", "l10n", "app_[locale].arb")), { dir: join("lib", "l10n"), prefix: "app_", suffix: ".arb" });
  });

  test("files and the older source / messagesDir settings cannot disagree silently", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autoglot-layout-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const config = (body) => { writeFileSync(join(dir, "translate.config.json"), JSON.stringify(body)); return () => resolvePaths({}, dir); };
    let paths = config({ files: "lib/l10n/app_[locale].arb" })();
    assert.equal(paths.source, join(dir, "lib/l10n/app_en.arb"));
    assert.equal(paths.messagesDir, join(dir, "lib/l10n"));
    assert.equal(paths.files, join(dir, "lib/l10n/app_[locale].arb"));
    paths = config({ files: "src/messages_[locale].properties", source: "src/messages.properties", messagesDir: "src" })();
    assert.equal(paths.source, join(dir, "src/messages.properties"));
    assert.throws(config({ files: "lib/l10n/app_[locale].arb", messagesDir: "messages" }), /"files" \(.*app_\[locale\]\.arb\) and "messagesDir" \(.*messages\) name different directories\. Remove "messagesDir": with "files", the directory is the pattern's\.$/);
    assert.throws(config({ files: "lib/l10n/app_[locale].arb", source: "lib/l10n/app_en.json" }), /have different file extensions\. Source and target catalogs must be the same format\.$/);
    assert.throws(config({ files: ["a"] }), /"files" must be a path with one \[locale\] placeholder/);
    // Configs without "files" resolve exactly as before.
    paths = config({ source: "messages/en.json", messagesDir: "messages" })();
    assert.deepEqual([paths.source, paths.messagesDir, paths.files], [join(dir, "messages/en.json"), join(dir, "messages"), null]);
    // The --files flag is checked the same way and resolves against the working directory.
    assert.throws(() => resolvePaths({ files: "locales/[locale]/common.json" }, dir), /"files" \(.*common\.json\) and "messagesDir" \(.*messages\) name different directories\. Remove "messagesDir": with "files", the directory is the pattern's, the one that holds the \[locale\] directories \(.*locales\)\.$/);
    assert.throws(() => resolvePaths({ files: "lib/l10n/app_[locale].arb" }, dir), /name different directories/);
    assert.throws(() => resolvePaths({ files: true }, dir), /"files" must be a path/);
  });
});

test("properties: a value continued over 100,000 lines is read in linear time", () => {
  const text = `k=${"x\\\n".repeat(100000)}end\nnext=1\n`;
  const started = Date.now();
  const { messages } = properties.parse(text, {});
  assert.equal(messages.k.length, 100003);
  assert.equal(messages.next, "1");
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("a discovered catalog name must be a known language, with a known script and region if it has them", async () => {
  const { isLocaleName } = await import("../bin/catalogs.mjs");
  for (const name of ["de", "pt-BR", "pt_BR", "zh_Hans", "zh_Hant_TW", "sr-Latn", "es-419", "fil", "EN"]) assert.equal(isLocaleName(name), true, name);
  for (const name of ["faq", "dev", "api", "seo", "tmp", "app_config", "app_de", "en_admin", "models", "devise.en", "ca-valencia", "de_DE_x", "xx", "de_ZZZZ", "e", ""]) assert.equal(isLocaleName(name), false, name);
});
