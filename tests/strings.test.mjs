// Apple .strings: the reader, the writer, the encodings, the placeholders and
// the [locale].lproj layout, then end-to-end runs of the CLI against a
// simulated provider. Nothing here reaches a network, and nothing needs
// Xcode: what Apple's reader makes of each text below was recorded with
// `plutil -convert json` (Xcode 26.6) and is written out here as data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { catalogLayout, checkNamespacePattern, parsePattern } from "../bin/catalogs.mjs";
import { resolvePaths } from "../bin/config.mjs";
import { CatalogError, FORMATS, catalogBytes, readCatalog } from "../bin/formats/index.mjs";
import { quote } from "../bin/formats/strings.mjs";
import { hash } from "../bin/helpers.mjs";
import { ACTION_CLI, CLI, project } from "./fixtures/cli-fixture.mjs";
import { safeEnv } from "./fixtures/test-env.mjs";

const strings = FORMATS.find((format) => format.name === "strings");

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}
function failed(result, status = 1) {
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
}
const read = (text) => strings.parse(text, { file: "x.strings" }).messages;
function rejects(text, message) {
  assert.throws(() => read(text), (error) => {
    assert.ok(error instanceof CatalogError, `expected a CatalogError, got ${error.stack}`);
    assert.equal(error.message, message);
    return true;
  });
}
const entries = (messages) => Object.entries(messages);
// A path as the CLI prints it, relative to the project, with this platform's separator.
const shown = (path) => join(...path.split("/"));
const cli = (p, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 });
const bytes = (p, path) => readFileSync(join(p.cwd, path));
const utf16le = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const utf16be = (text) => Buffer.from(text, "utf16le").swap16();
// Every file under a directory with its content, to show that nothing changed.
function tree(root, skip = []) {
  const out = [];
  (function walk(dir) {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (skip.includes(relative(root, path))) continue;
      if (statSync(path).isDirectory()) walk(path);
      else out.push([relative(root, path), readFileSync(path, "base64")]);
    }
  })(root);
  return out;
}

// --- reading --------------------------------------------------------------------
describe(".strings reader", () => {
  test("reads what Apple's reader reads", () => {
    // [text, what plutil -convert json printed]
    const cases = [
      ['"a" = "b";', { a: "b" }],
      ['key = value;', { key: "value" }],
      ['a = 12.5;', { a: "12.5" }],
      ['k$ = v;', { k$: "v" }],
      ['k.e-y = v;', { "k.e-y": "v" }],
      ['k/1:2 = v;', { "k/1:2": "v" }],
      ['a//b = c;', { "a//b": "c" }],
      ["'k' = \"v\";", { k: "v" }],
      ["\"a\" = 'say \"hi\"';", { a: 'say "hi"' }],
      ["'it\\'s' = 'x\"y';", { "it's": 'x"y' }],
      ['"a" = "it\\\'s";', { a: "it's" }],
      ['"" = "x";', { "": "x" }],
      ['"a" = "\\a\\b\\f\\v";', { a: "\x07\b\f\v" }],
      ['"a" = "a\\rb";', { a: "a\rb" }],
      ['"a" = "x\ty";', { a: "x\ty" }],
      ['"a" = "\\x41";', { a: "x41" }],
      ['"a" = "\\q";', { a: "q" }],
      ['"a" = "\\8";', { a: "8" }],
      ['"a" = "\\101\\102";', { a: "AB" }],
      ['"a" = "\\1012";', { a: "A2" }],
      ['"a" = "x\\0y";', { a: "x\0y" }],
      ['"a" = "caf\\U00e9";', { a: "café" }],
      // \u is not an escape for Apple: a backslash before u is the letter u.
      ['"a" = "caf\\u00e9";', { a: "cafu00e9" }],
      ['"a" = "\\u{...} escape";', { a: "u{...} escape" }],
      ['"a" = "\\ug";', { a: "ug" }],
      ['"a" = "x\\U41y";', { a: "xAy" }],
      ['"a" = "x\\U1F600y";', { a: "x\u1f600y" }],
      ['"a" = "\\U00e9f";', { a: "éf" }],
      ['"a" = "\\UD83D\\UDE00";', { a: "😀" }],
      ['"a" = "\\U0020";', { a: " " }],
      ['"a" = "x\ny";', { a: "x\ny" }],
      ['"a" = "x\r\ny";', { a: "x\r\ny" }],
      ['"a" = "x\\\ny";', { a: "x\ny" }],
      ['"a" = "//x";', { a: "//x" }],
      ['"a" /* c */ = /* d */ "b";', { a: "b" }],
      ['/*x*/"a"/*y*/=/*z*/"b"/*w*/;', { a: "b" }],
      ['/* a /* b */ "k" = "v";', { k: "v" }],
      ['"a" = "b"; // c', { a: "b" }],
      // A // comment ends at a line break, U+2028 or U+2029, and nowhere else.
      ['"keep" = "Keep"; // note\u2028"next" = "Next";', { keep: "Keep", next: "Next" }],
      ['"keep" = "Keep"; // note\u2029"next" = "Next";', { keep: "Keep", next: "Next" }],
      ['"keep" = "Keep"; // note\r"next" = "Next";', { keep: "Keep", next: "Next" }],
      ['"keep" = "Keep"; // note\f"next" = "Next";', { keep: "Keep" }],
      ['"keep" = "Keep"; // note\v"next" = "Next";', { keep: "Keep" }],
      ['"keep" = "Keep"; // note\u0085"next" = "Next";', { keep: "Keep" }],
      ['"a" = "b"; /* c */ /* d */', { a: "b" }],
      ['"a"\f=\f"b";', { a: "b" }],
      ['"a"\v=\v"b";', { a: "b" }],
      ['"a"\u2028=\u2028"b";', { a: "b" }],
      ['"a" = "b";\r"c" = "d";', { a: "b", c: "d" }],
      ["\n", {}],
      ["   ", {}],
      ["/* nothing */", {}],
    ];
    for (const [text, expected] of cases) assert.deepEqual(entries(read(text)), entries(expected), text);
    // An empty file is an error for Apple's reader; here it is an empty table.
    assert.deepEqual(read(""), {});
  });

  test("refuses what Apple's reader refuses, and what it would read as something else, with the line", () => {
    // Apple: "a" = "a".
    rejects('"x" = "y";\n"a";', 'x.strings:2: "a" has no value. Apple reads it as "a" = "a"; write it out like that');
    // Apple: a dictionary, a list, data, and the same table without the braces.
    rejects('"a" = { "b" = "c"; };', 'x.strings:1: the value of "a" is a dictionary. Only text values are messages');
    rejects('"a" = ( "b" );', 'x.strings:1: the value of "a" is a list. Only text values are messages');
    rejects('"a" = <0fbd>;', 'x.strings:1: the value of "a" is a data value. Only text values are messages');
    rejects('\n{ "a" = "b"; }', "x.strings:2: the file is wrapped in { }. Remove the outer braces: Xcode writes .strings files without them");
    // A JSON catalog saved under a .strings name.
    rejects('{\n  "title": "Welcome"\n}\n', 'x.strings:1: the file holds a JSON object: it looks like a JSON catalog saved under a .strings name. Rename it to .json, or write it as "key" = "value"; lines');
    // Apple keeps the last one.
    rejects('"a" = "1";\n\n"a" = "2";', 'x.strings:3: duplicate key "a" (also on line 1)');
    // Apple refuses these.
    rejects('"a" = "b"', 'x.strings:1: expected ";" after the value of "a"');
    rejects('"a" = "b" = "c";', 'x.strings:1: expected ";" after the value of "a"');
    rejects('"a" = ;', 'x.strings:1: unexpected ";" where the value of "a" should be');
    rejects("k+ = v;", 'x.strings:1: expected "=" after the key "k", found "+"');
    rejects("café = x;", 'x.strings:1: expected "=" after the key "caf", found "é"');
    rejects('"a"\u00a0=\u00a0"b";', 'x.strings:1: expected "=" after the key "a", found U+00A0');
    rejects(';"a" = "b";', "x.strings:1: unexpected \";\" where an entry should start. Apple's reader stops at it and ignores the rest of the file");
    rejects('"a" = "b', 'x.strings:1: a quoted string that is never closed');
    rejects('"a" = "b";\n"c', 'x.strings:2: a quoted string that is never closed');
    rejects('"a" =', 'x.strings:1: the file ends where the value of "a" should be');
    rejects('"a"', 'x.strings:1: the file ends after the key "a"');
    // Apple reads the first entry and quietly ignores the rest of the file.
    rejects('"a" = "b";; "c" = "d";', "x.strings:1: unexpected \";\" where an entry should start. Apple's reader stops at it and ignores the rest of the file");
    rejects('"a" = "b";\n( "c" = "d";', "x.strings:2: unexpected \"(\" where an entry should start. Apple's reader stops at it and ignores the rest of the file");
    rejects('"a" = "b";\ufeff"c" = "d";', "x.strings:1: unexpected U+FEFF where an entry should start. Apple's reader stops at it and ignores the rest of the file");
    rejects('"a" = "b";\n/* never closed\n"c" = "d";', "x.strings:2: a /* comment that is never closed");
    // Apple reads U+0000, and the NeXTSTEP encoding above \177.
    rejects('"a" = "\\U";', "x.strings:1: \\U with no hex digit after it, which Apple reads as the character U+0000. Write \\U with 1 to 4 hex digits, or the character itself");
    rejects('"a" = "\\351";', "x.strings:1: the octal escape \\351, which Apple reads in the NeXTSTEP encoding. Write the character itself, or \\U and its hex code");
    // Line numbers count line breaks inside values and comments, LF, CRLF and CR.
    rejects('/* one\r\ntwo */\r"a" = "x\ny";\r\n"a" = "z";', 'x.strings:5: duplicate key "a" (also on line 3)');
  });

  test("comments: the leading file comment, the comment directly above an entry, and blank lines", () => {
    const { meta } = strings.parse([
      "/*", "  Localizable.strings", "*/", "", "// Section", "", "/* Title */", '"title" = "Welcome"; // trailing, not kept',
      "/* Greeting */", "// for %@", '"greeting" = "Hello, %@";', '"next" = "No comment";', "", "", '"far" = "Away";', "",
    ].join("\r\n"), { file: "x.strings" });
    assert.equal(meta.header, "/*\n  Localizable.strings\n*/\n\n// Section");
    assert.deepEqual([...meta.entries].map(([key, { comment, gap }]) => [key, comment, gap]), [
      ["title", "/* Title */", true], ["greeting", "/* Greeting */\n// for %@", false], ["next", "", false], ["far", "", true],
    ]);
    // A comment directly above the first entry is that entry's, not the file's.
    const first = strings.parse('/* Title */\n"a" = "b";\n', { file: "x.strings" }).meta;
    assert.deepEqual([first.header, first.entries.get("a").comment], ["", "/* Title */"]);
    // In a file without entries every comment is the file's.
    assert.equal(strings.parse("/* a */\n\n// b\n", { file: "x.strings" }).meta.header, "/* a */\n\n// b");
  });
});

// --- encodings --------------------------------------------------------------------
describe(".strings encodings", () => {
  const text = '"a" = "é";';
  test("UTF-8 with or without a byte order mark, and UTF-16 with one, little or big endian", () => {
    const cases = [
      [Buffer.from(text, "utf8"), { name: "utf-8", bom: false }],
      [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]), { name: "utf-8", bom: true }],
      [utf16le(text), { name: "utf-16le", bom: true }],
      [Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(text)]), { name: "utf-16be", bom: true }],
    ];
    for (const [input, encoding] of cases) {
      const decoded = strings.decode(input, { file: "x.strings" });
      assert.deepEqual(decoded, { text, encoding });
      // Written back in the same encoding, byte for byte.
      assert.deepEqual(strings.encode(decoded.text, decoded.encoding), input);
    }
    // A new file is UTF-8 without a byte order mark.
    assert.deepEqual(strings.encode(text, null), Buffer.from(text, "utf8"));
    // A second U+FEFF after the byte order mark is content, which the reader refuses.
    assert.equal(strings.decode(utf16le(`\ufeff${text}`), {}).text, `\ufeff${text}`);
  });

  test("UTF-16 without a byte order mark, other encodings and broken UTF-16 are refused in one line", () => {
    const refuses = (input, message) => assert.throws(() => strings.decode(input, { file: "x.strings" }), (error) => error instanceof CatalogError && error.message === message);
    refuses(Buffer.from(text, "utf16le"), "x.strings: holds NUL bytes, as UTF-16 without a byte order mark does. Xcode reads UTF-8, or UTF-16 with a byte order mark: save the file as UTF-8");
    refuses(Buffer.from('"a" = "\xe9";', "latin1"), "x.strings: not valid UTF-8, and not UTF-16 with a byte order mark: Xcode reads neither. Convert the file to UTF-8");
    refuses(Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42]), "x.strings: not valid UTF-16 (little endian, as its byte order mark says)");
    refuses(Buffer.from([0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00]), "x.strings: not valid UTF-16 (little endian, as its byte order mark says)");
    refuses(Buffer.from([0xfe, 0xff, 0xd8, 0x00]), "x.strings: not valid UTF-16 (big endian, as its byte order mark says)");
    // What Xcode compiles into a built app.
    refuses(Buffer.concat([Buffer.from("bplist00"), Buffer.from([0xd1, 0x01, 0x02, 0x51, 0x61, 0x51, 0x62, 0x08])]), "x.strings: a binary property list, as Xcode writes .strings files into a built app. autoglot reads the text .strings files of your project");
  });

  test("readCatalog keeps the encoding in meta, and catalogBytes writes in it; other formats are unchanged", (t) => {
    const p = project(t, {});
    p.write("de.strings", utf16le(text));
    p.write("de.properties", "a=é\n");
    const catalog = readCatalog(strings, join(p.cwd, "de.strings"), { file: "de.strings" });
    assert.deepEqual(catalog.messages, { a: "é" });
    assert.deepEqual(catalog.meta.encoding, { name: "utf-16le", bom: true });
    assert.deepEqual(catalogBytes(strings, "x", catalog.meta), utf16le("x"));
    assert.deepEqual(catalogBytes(strings, "x", null), Buffer.from("x"));
    const properties = FORMATS.find((format) => format.name === "properties");
    assert.equal(readCatalog(properties, join(p.cwd, "de.properties")).meta.encoding, undefined);
    assert.equal(catalogBytes(properties, "a=é\n", null), "a=é\n");
  });
});

// --- writing --------------------------------------------------------------------
describe(".strings writer", () => {
  const SOURCE = [
    "/*", "  Localizable.strings", "  MyApp", "*/", "",
    "/* Title of the welcome screen */", '"welcome.title" = "Welcome";', "",
    "// A sentence used as its own key", '"Open Settings" = "Open Settings";', '"Error: %@" = "Error: %@";', "",
    "CFBundleDisplayName = MyApp;", '"404" = "Not found";', "",
  ].join("\n");
  const source = strings.parse(SOURCE, { file: "en.strings" });

  test("a target follows the source: order, the comment above each entry, blank lines; it keeps its own leading comment and the exact text of values it holds", () => {
    const TARGET = ['/* de */\n\n"Open Settings" = "Einstellungen \\U00F6ffnen";', '"welcome.title" = \'Willkommen\'; /* reviewed */', '"gone" = "Weg";', ""].join("\n");
    const target = strings.parse(TARGET, { file: "de.strings" });
    const messages = { "welcome.title": "Willkommen", "Open Settings": "Einstellungen öffnen", "Error: %@": "Fehler: %@", CFBundleDisplayName: "MeineApp", 404: "Nicht gefunden" };
    const out = strings.serialize(messages, { meta: target.meta, sourceMeta: source.meta, locale: "de" });
    assert.equal(out, [
      "/* de */", "",
      "/* Title of the welcome screen */", "\"welcome.title\" = 'Willkommen';", "",
      "// A sentence used as its own key", '"Open Settings" = "Einstellungen \\U00F6ffnen";', '"Error: %@" = "Fehler: %@";', "",
      'CFBundleDisplayName = "MeineApp";', '"404" = "Nicht gefunden";', "",
    ].join("\n"));
    assert.deepEqual(entries(read(out)), entries({ "welcome.title": "Willkommen", "Open Settings": "Einstellungen öffnen", "Error: %@": "Fehler: %@", CFBundleDisplayName: "MeineApp", 404: "Nicht gefunden" }));
    // A target without a leading comment gets none; a new target gets the source's.
    assert.match(strings.serialize(messages, { meta: strings.parse('"a" = "b";', {}).meta, sourceMeta: source.meta }), /^\/\* Title of the welcome screen \*\/\n/);
    assert.match(strings.serialize(messages, { meta: null, sourceMeta: source.meta }), /^\/\*\n  Localizable\.strings\n  MyApp\n\*\/\n\n\/\* Title/);
    // An empty table is a line break: Apple's reader refuses an empty file.
    assert.equal(strings.serialize({}, { meta: null, sourceMeta: strings.parse('"a" = "b";', {}).meta }), "\n");
    assert.equal(strings.serialize({}, { meta: null, sourceMeta: source.meta }), "/*\n  Localizable.strings\n  MyApp\n*/\n");
  });

  test("a value read with \\u keeps its exact text while unchanged; new text is escaped with \\U", () => {
    const target = strings.parse('"a" = "caf\\u00e9";\n"b" = "x";\n', { file: "de.strings" });
    assert.deepEqual(entries(target.messages), [["a", "cafu00e9"], ["b", "x"]]);
    const source = strings.parse('"a" = "A";\n"b" = "B";\n', { file: "en.strings" });
    assert.equal(strings.serialize({ a: "cafu00e9", b: "y\u0007" }, { meta: target.meta, sourceMeta: source.meta }), '"a" = "caf\\u00e9";\n"b" = "y\\U0007";\n');
    assert.equal(strings.serialize({ a: "café", b: "x" }, { meta: target.meta, sourceMeta: source.meta }), '"a" = "café";\n"b" = "x";\n');
  });

  test("escapes what must be escaped and writes every other character as it is", () => {
    assert.equal(quote('Tap "Save"\\ now\nor\tlater\r'), '"Tap \\"Save\\"\\\\ now\\nor\\tlater\\r"');
    assert.equal(quote("nul\0 bell\x07 del\x7f c1\x85 ls\u2028 ps\u2029 bom\ufeff"), '"nul\\U0000 bell\\U0007 del\\U007F c1\\U0085 ls\\U2028 ps\\U2029 bom\\UFEFF"');
    assert.equal(quote("l'œuvre « » 100 % nbsp\u00a0 😀 \u202bمرحبا\u202c"), "\"l'œuvre « » 100 % nbsp\u00a0 😀 \u202bمرحبا\u202c\"");
    // Unpaired surrogates as escapes, which read back as the same code units.
    assert.equal(quote("a\ud800b\udc00c\ud83d"), '"a\\UD800b\\UDC00c\\UD83D"');
    assert.equal(read(`"k" = ${quote("a\ud800b\udc00c\ud83d")};`).k, "a\ud800b\udc00c\ud83d");
  });

  test("hostile keys and values read back exactly in every encoding", () => {
    // Written by this writer and read back by plutil -convert json with no
    // difference, in all four encodings (plutil -lint: OK); here read back by
    // the reader that the run's read-back check uses.
    const hostile = [
      "Bienvenue dans l'application", "Sécurisé à 100 %%", "100 % sûr", 'Tap "Save"', "« Enregistrer »", "C:\\Users\\", "\\n literal",
      "Line one\nLine two", "tab\there", "cr\rhere", "crlf\r\nhere", "*/ closes", "/* opens", "// slashes", "\" = \"injection\"; \"x", ";", "=", "", " ",
      "  lead and trail  ", "emoji 😀 👍🏽 👨‍👩‍👧", "nbsp\u00a0x", "zwsp\u200bx", "rtl \u202bمرحبا\u202c", "bom\ufeffin", "nul\u0000in", "bell\u0007", "del\u007f",
      "c1\u0085", "ls\u2028ps\u2029", "%1$@ sent %2$ld", "%#@files@", "ends\\", "' single", "日本語", "{", "}", "(", "<00>",
    ];
    const keys = ["plain.key", "Open Settings", "key with = and ;", 'key"q"', "Error: %@", "multi\nline", "emoji 😀", "back\\slash", "", "__proto__", "404", "a'b", "tab\tkey", "\u2028"];
    const messages = {};
    hostile.forEach((value, index) => Object.defineProperty(messages, index < keys.length ? keys[index] : `k${index}`, { value, enumerable: true, writable: true, configurable: true }));
    const text = strings.serialize(messages, { meta: null, sourceMeta: null });
    for (const encoding of [null, { name: "utf-8", bom: true }, { name: "utf-16le", bom: true }, { name: "utf-16be", bom: true }]) {
      const back = strings.parse(strings.decode(strings.encode(text, encoding), {}).text, {}).messages;
      assert.deepEqual(entries(back).sort(), entries(messages).sort());
    }
  });
});

// --- placeholders --------------------------------------------------------------------
describe(".strings placeholders", () => {
  const passes = (source, translation) => strings.checkPlaceholders(source, translation) === null;
  test("printf conversions keep their argument, length and type; order may change only with numbers", () => {
    const cases = [
      ["%d of %d", "%d sur %d", true],
      ["%d of %d", "%d", false],
      ["%d of %d", "%2$d sur %1$d", true],
      ["%s has %d", "%d hat %s", false],
      ["%s has %d", "%2$d hat %1$s", true],
      ["%1$@ sent you %2$ld messages", "%1$@ hat dir %2$ld Nachrichten gesendet", true],
      ["%1$@ sent you %2$ld messages", "%2$ld Nachrichten von %1$@", true],
      ["%1$@ sent you %2$ld messages", "%@ hat dir %ld Nachrichten gesendet", true],
      ["%ld photos", "%d photos", false],
      ["%lld photos", "%ld photos", false],
      ["Hello, %@!", "Hallo, %@!", true],
      ["Hello, %@!", "Hallo!", false],
      ["Hello, %@!", "Hallo, %s!", false],
      ["Download %1$s now", "Téléchargez %1$s maintenant", true],
      ["%.2f km", "%.1f km", true],
      ["%5d items", "%d Artikel", true],
      ["%d items", "%i Artikel", true],
      // A numbered argument may be used once or several times.
      ["%1$@ and %1$@", "%1$@", true],
      ["%1$@ %2$@", "%1$@ %1$@", false],
      // ' is not a flag for Foundation: "%'d" prints "'d" and takes no
      // argument, so String(format: "%'d von %@", 5, "Anna") crashes.
      ["%d of %@", "%'d von %@", false],
      ["%d items", "%'d Artikel", false],
      ["20% of users", "%20'si", true],
      // A stray % counts: when the source has one, the translation has one
      // too or writes it as %%, which Foundation shows as a percent sign.
      ["Battery %d%", "Batterie %d %", true],
      ["Battery %d%", "Batterie %d %%", true],
      ["Battery %d%", "Batterie %d %% %", true],
      ["Battery %d%", "Batterie %d％", true],
      ["Battery %d%", "Batterie %d٪", true],
      ["Battery %d%", "Batterie %d﹪", true],
      ["Battery %d%", "Batterie %d", false],
      ["Battery %d%", "Batterie %d %% %@", false],
      ["Battery %d", "Batterie %d %", false],
      // A * width or precision takes an argument.
      ["%*d %@", "%d %@", false],
      ["%*d %@", "%*d %@", true],
      ["%.*f km", "%.2f km", false],
      ["%#@files@", "%#@files@", true],
      ["%#@files@", "%#@Dateien@", false],
      // %% is a percent sign; a format string must stay one.
      ["100%% secure", "Sécurisé à 100 %%", true],
      ["100%% secure", "Sécurisé à 100 %", false],
      // The percent sign of a source with %% stays, as %% or as a percent
      // sign that is not printf syntax (％, ٪, ﹪).
      ["%d%% off", "%d", false],
      ["%d%% off", "%d de réduction", false],
      ["%@ is %d%% done", "%@ ist zu %d fertig", false],
      ["100%% secure", "Totalement sécurisé", false],
      ["%d%% off", "%d％オフ", true],
      ["%d%% off", "خصم %d٪", true],
      ["%d%% off", "%d﹪ off", true],
      ["100%% secure", "آمن 100٪", true],
      ["100%% secure", "100％安全", true],
      ["%d%% off", "-%d%%", true],
      ["%d%% off", "%d %% de réduction", true],
      ["%d%% off", "%d % de réduction", false],
      // A percent written as a word is refused too; the retry usually fixes it.
      ["%d%% off", "%d Prozent Rabatt", false],
      ["100%% secure", "100 Prozent sicher", false],
      // A translation may add %% where the source has none.
      ["%d percent off", "%d %% de réduction", true],
      ["%d%% done", "%d %% terminé", true],
      ["%d%% done", "%d % terminé", false],
      ["%d%% done", "Fertig: %d %", false],
      ["%1$@ (%2$d%%)", "%1$@ (%2$d %)", false],
      ["%.2f km", "%,2f km", false],
      ["%s", "%@", false],
      // Plain text: a percent sign followed by a space, or one that starts
      // nothing, is text. Its translation may hold any %, but none of the
      // syntax only a format string holds.
      ["100% sure", "100 % sûr", true],
      ["100% sure", "100\u00a0% sûr", true],
      ["Sale: 100% off", "Solde : 100 % de réduction", true],
      ["50%!", "50 % !", true],
      ["Up to 50% off", "Bis zu 50%iger Rabatt", true],
      ["100% guaranteed", "100%ige Garantie", true],
      ["50% off", "50%-os kedvezmény", true],
      ["100% sure", "100%-ig säker", true],
      ["Up to 70% off", "%70'e varan indirim", true],
      ["Battery at 50%", "Akku bei 50%", true],
      ["Discount 10%-20%", "Rabatt 10%-20%", true],
      ["Hello", "Hallo", true],
      ["Hello", "Hallo (100 %)", true],
      ["Hello", "Hallo %@", false],
      ["Hello", "Hallo %1$s", false],
      ["Hello", "Hallo %s", false],
      ["Hello", "Hallo %d!", false],
      ["100% local", "100% local", true],
      ["50% off", "50% Rabatt", true],
      ["100% local", "100 % lokal", true],
      ["50% of users", "a felhasználók 50%-a", true],
      ["Discount 10%", "%10dan fazla", true],
      // Nothing after these % reads as a conversion: plain text.
      ["50%Rabatt", "50% discount", true],
      ["100%Polyester", "100% polyester", true],
      ["50%-ban", "in 50%", true],
      ["Up to 50% off", "%50lik indirim", true],
      ["Up to 50% off", "Bis zu %ld Rabatt", false],
      ["Up to 50% off", "Bis zu %lld Rabatt", false],
      ["100% sure", "100 %% sûr", false],
      ["Hello", "%#@files@", false],
      // Braces are not placeholders in .strings files.
      ["Hello {name}", "Hallo", true],
    ];
    for (const [source, translation, expected] of cases) assert.equal(passes(source, translation), expected, `${source} → ${translation}`);
  });

  test("plain text keeps every natural use of %: a generated guard and phrases in fourteen languages", () => {
    // Words after a percent sign, starting with every letter: "100% local",
    // "100 % lokal" (also with a no-break or narrow no-break space), Turkish
    // "%50 indirim", German "50%ige", Hungarian "50%-os", Turkish "%50lik".
    const letters = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const forms = ["100% ", "100 % ", "100\u00a0% ", "100\u202f% ", "%50 ", "50%", "50%-", "%50"];
    const refused = [];
    for (const letter of letters) {
      for (const form of forms) {
        // Right after the % (50%ige, %50lik), a word of a few letters; after
        // a space or a hyphen, any word, one letter included.
        const words = form.endsWith("%") || form === "%50" ? [`${letter}abc`] : [`${letter}abc`, `${letter}a`, letter];
        for (const word of words) if (strings.checkPlaceholders("100% X", form + word) !== null) refused.push(form + word);
      }
    }
    assert.deepEqual(refused, []);
    const phrases = [
      ["100% free", "100% gratis"], ["Up to 50% off", "Hasta un 50% de descuento"], ["100% local", "100% local"], ["100% ready", "100% listo"], // es
      ["100% free", "100% livre"], ["Up to 50% off", "Até 50% de desconto"], ["100% legal", "100% legal"], // pt
      ["100% sure", "100 % sûr"], ["Up to 30% on weekends", "Jusqu'à 30 % le week-end"], ["100% of files", "100 % les fichiers"], ["100% read", "100\u202f% lu"], // fr
      ["100% safe", "100% sicuro"], ["Up to 50% off", "Fino al 50% di sconto"], ["50% less", "50% libero"], // it
      ["Up to 50% off", "Bis zu 50%iger Rabatt"], ["100% guaranteed", "100%ige Garantie"], ["100% local", "100 % lokal"], ["50% lighter", "50 % leichter"], // de
      ["50% discount", "50% korting"], ["100% guaranteed", "100% gegarandeerd"], ["50% more", "50% langer"], // nl
      ["50% more", "50 % lisää"], ["50% off", "50 %:n alennus"], ["50% less", "50 % liian"], // fi
      ["50% better", "50% lepiej"], ["50% of people", "50% ludzi"], ["Up to 50% off", "Do 50% taniej"], // pl
      ["Up to 50% off", "%50'ye varan indirim"], ["50% off", "%50 indirim"], ["Discount 10%", "%10dan fazla"], ["50% discount", "%50lik indirim"], ["100% free", "%100 ücretsiz"], // tr
      ["50% off", "50%-os kedvezmény"], ["50% of users", "a felhasználók 50%-a"], ["20% of revenue", "a bevétel 20%-e"], ["100% sure", "100%-ig biztos"], // hu
      ["Up to 50% off", "Скидка до 50%"], ["50% of users", "50% пользователей"], ["50% discount", "50%-ная скидка"], // ru
      ["50% off", "خصم 50%"], ["50% off", "خصم 50٪"], // ar
      ["50% off", "50%オフ"], ["100% sure", "100%確実"], // ja
      ["50% off", "50%折扣"], ["100% free", "100% 免费"], // zh
    ];
    for (const [source, translation] of phrases) assert.equal(strings.checkPlaceholders(source, translation), null, `${source} → ${translation}`);
  });

  test("a mismatch names what each side holds; plain text is not shown as a format string", () => {
    assert.equal(strings.checkPlaceholders("%d of %d", "%d"), "source=[%1$d,%2$d] got=[%1$d]");
    assert.equal(strings.checkPlaceholders("%s has %d", "%d hat %s"), "source=[%1$s,%2$d] got=[%1$d,%2$s]");
    assert.equal(strings.checkPlaceholders("%ld photos", "%d Fotos"), "source=[%1$ld] got=[%1$d]");
    assert.equal(strings.checkPlaceholders("%d%% done", "%d % terminé"), "source=[%1$d,%%] got=[%1$d,%2$te]");
    assert.equal(strings.checkPlaceholders("100%% secure", "Sécurisé à 100 %"), "source=[%%] got=[%]");
    assert.equal(strings.checkPlaceholders("%d of %@", "%'d von %@"), "source=[%1$d,%2$@] got=[%,%1$@]");
    assert.equal(strings.checkPlaceholders("Battery %d%", "Batterie %d"), "source=[%,%1$d] got=[%1$d]");
    // A source whose % reads as a conversion only because a letter follows.
    assert.equal(strings.checkPlaceholders("Bis zu 50%iger Rabatt", "Up to 50% discount"), 'source=[%1$d] got=[%1$d] (the source reads as a format string because of "%i" in it; if that % is text, translate this value by hand and record it with --adopt, as the README describes)');
    assert.equal(strings.checkPlaceholders("%50lik indirim", "50 % de réduction"), 'source=[%1$ld] got=[%1$d] (the source reads as a format string because of "%50li" in it; if that % is text, translate this value by hand and record it with --adopt, as the README describes)');
    assert.match(strings.checkPlaceholders("最大50%OFF", "Up to 50% off"), /because of "%O" in it;/);
    assert.match(strings.checkPlaceholders("50%-os kedvezmény", "50% discount"), /because of "%-o" in it;/);
    // Not for real format strings: a precision, a flag, a width, a *, or %d before a unit.
    assert.equal(strings.checkPlaceholders("%.1f km", "%d km"), "source=[%1$f] got=[%1$d]");
    assert.equal(strings.checkPlaceholders("%02d:%02d", "%02d"), "source=[%1$d,%2$d] got=[%1$d]");
    assert.equal(strings.checkPlaceholders("%dh %dm", "%d Std."), "source=[%1$d,%2$d] got=[%1$d]");
    assert.equal(strings.checkPlaceholders("%dGB free", "%@ GB libres"), "source=[%1$d] got=[%1$@]");
    assert.equal(strings.checkPlaceholders("%*d", "%d"), "source=[%1$*,%2$d] got=[%1$d]");
    assert.match(strings.checkPlaceholders("%5d items", "% 5d Artikel"), /\(every conversion of the translation has a space after the %/);
    // A source shaped like text whose letter format strings use: no advice to copy it.
    assert.equal(strings.checkPlaceholders("100%free", "100 % gratuit"), "source=[%1$f] got=[%1$g]");
    assert.equal(strings.checkPlaceholders("100%sicher", "100 % sûr"), 'source=[%1$s] got=[%1$s] (every conversion of the translation has a space after the %, as in "% d"; if the source\'s "%s" is text, not a conversion, translate this value by hand and record it with --adopt, as the README describes)');
    assert.match(strings.checkPlaceholders("50%discount", "50 % de remise"), /if the source's "%d" is text, not a conversion/);
    // A translation with a stray % and no conversion is not shown as a space-flag one.
    assert.equal(strings.checkPlaceholders("%%: 5%", "％: 5 %"), "source=[%,%%] got=[%] (the translation's % starts no conversion, and it holds no %% or conversion beside it)");
    // The same lists: every conversion of the translation has the space flag.
    assert.equal(strings.checkPlaceholders("%d items", "% d éléments"), 'source=[%1$d] got=[%1$d] (every conversion of the translation has a space after the %, as in "% d", so autoglot reads it as plain text, not a format string: write the conversions as the source does)');
    assert.equal(strings.checkPlaceholders("%d%% off", "%d de réduction"), "source=[%1$d,%%] got=[%1$d] (the translation drops the percent sign)");
    assert.equal(strings.checkPlaceholders("%@ is %d%% done", "%@ ist zu %d fertig"), "source=[%1$@,%2$d,%%] got=[%1$@,%2$d] (the translation drops the percent sign)");
    assert.equal(strings.checkPlaceholders("Hello", "Hallo %@ und %1$s, %ld, 100 %%"), "source=[] got=[%@,%1$s,%ld,%%] (the source is plain text, not a format string)");
    assert.equal(strings.checkPlaceholders("Up to 50% off", "Bis zu 50%iger Rabatt"), null);
  });

  test("the system prompt names the placeholder syntax", () => {
    assert.match(strings.promptHint, /^ These are Apple \.strings values with printf placeholders such as %@, %d, %ld and %1\$@/);
  });
});

// --- layout -----------------------------------------------------------------------------
describe("[locale].lproj in the files pattern", () => {
  test("cannot hold [namespace]: several files per locale need a bare [locale] directory", () => {
    assert.throws(() => checkNamespacePattern('"files"', "MyApp/[locale].lproj/[namespace].strings"), {
      message: '"files" (MyApp/[locale].lproj/[namespace].strings) has [namespace] inside the directory [locale].lproj, but several files per locale need [locale] as the whole directory name, as in "public/locales/[locale]/[namespace].json". For Apple .strings, give each table a config of its own, as in "files": "MyApp/[locale].lproj/Localizable.strings".',
    });
    assert.throws(() => checkNamespacePattern("--files", "locales/lang-[locale]/[namespace].json"), {
      message: '--files (locales/lang-[locale]/[namespace].json) has [namespace] inside the directory lang-[locale], but several files per locale need [locale] as the whole directory name, as in "public/locales/[locale]/[namespace].json".',
    });
  });

  test("is parsed into the directory of .lproj directories and the file in each", () => {
    assert.deepEqual(parsePattern(join("MyApp", "[locale].lproj", "Localizable.strings")), { dir: "MyApp", prefix: "", suffix: ".lproj", rest: ["Localizable.strings"] });
    assert.deepEqual(parsePattern(join("[locale].lproj", "Sub", "InfoPlist.strings")), { dir: ".", prefix: "", suffix: ".lproj", rest: ["Sub", "InfoPlist.strings"] });
    // A bare [locale] directory and a file name pattern work for .strings as for any format.
    assert.deepEqual(parsePattern(join("Res", "[locale]", "Localizable.strings")), { dir: "Res", prefix: "", suffix: "", rest: ["Localizable.strings"] });
    assert.deepEqual(parsePattern(join("Res", "Localizable_[locale].strings")), { dir: "Res", prefix: "Localizable_", suffix: ".strings" });
  });

  test("finds xx.lproj directories named after a locale that hold the file; Base.lproj is never a target", (t) => {
    const p = project(t, {
      "MyApp/en.lproj/Localizable.strings": '"a" = "A";\n',
      "MyApp/de.lproj/Localizable.strings": "\n",
      "MyApp/pt-BR.lproj/Localizable.strings": "\n",
      "MyApp/zh_Hans.lproj/Localizable.strings": "\n",
      "MyApp/Base.lproj/Localizable.strings": '"a" = "A";\n',
      "MyApp/English.lproj/Localizable.strings": "\n",
      "MyApp/fr.lproj/Main.storyboard": "",
      "MyApp/de/Localizable.strings": "\n",
      "MyApp/notes.lproj/Localizable.strings": "\n",
    });
    p.write("translate.config.json", JSON.stringify({ files: "MyApp/[locale].lproj/Localizable.strings" }));
    const paths = resolvePaths({}, p.cwd);
    assert.equal(paths.source, join(p.cwd, "MyApp", "en.lproj", "Localizable.strings"));
    const layout = catalogLayout(paths);
    assert.equal(layout.format, strings);
    assert.equal(layout.pattern, join("[locale].lproj", "Localizable.strings"));
    assert.equal(layout.sourceLocale, "en");
    assert.deepEqual(layout.list(), ["de", "en", "pt-BR", "zh_Hans"]);
    assert.equal(layout.pathFor("de"), join(p.cwd, "MyApp", "de.lproj", "Localizable.strings"));
    assert.equal(layout.isSource("en", paths.source), true);
    // A new directory is spelled as Xcode spells it; an existing one keeps its spelling.
    assert.deepEqual(["fr-ca", "pt_br", "zh-hans", "sr_latn_rs", "es-419"].map(layout.resolveName), ["fr-CA", "pt-BR", "zh_Hans", "sr-Latn-RS", "es-419"]);
    // fr.lproj without the file is the directory of fr.
    assert.equal(layout.resolveName("FR"), "fr");
    assert.equal(layout.blockedPath("de"), null);
    p.write("MyApp/it.lproj", "a file where the directory belongs");
    assert.deepEqual(layout.blockedPath("it"), { path: join(p.cwd, "MyApp", "it.lproj"), reason: "file" });

    // The source in Base.lproj: no source locale; en.lproj is a target like any other.
    p.write("translate.config.json", JSON.stringify({ files: "MyApp/[locale].lproj/Localizable.strings", source: "MyApp/Base.lproj/Localizable.strings" }));
    const base = catalogLayout(resolvePaths({}, p.cwd));
    assert.equal(base.sourceLocale, null);
    assert.equal(base.isSource("en", join(p.cwd, "MyApp", "Base.lproj", "Localizable.strings")), false);
    assert.deepEqual(base.list(), ["de", "en", "pt-BR", "zh_Hans"]);
    // "locales" cannot make Base.lproj a target.
    p.write("translate.config.json", JSON.stringify({ files: "MyApp/[locale].lproj/Localizable.strings", locales: ["de", "base"] }));
    assert.throws(() => catalogLayout(resolvePaths({}, p.cwd)), {
      message: '"locales" lists Base, but Base.lproj is Xcode\'s base localization, never a target. Remove it from "locales"; to translate from it, set "source" to its file.',
    });
  });

  test("a bare [locale] directory keeps its behaviour: a directory name is only a locale", (t) => {
    const p = project(t, { "Res/en/Localizable.strings": '"a" = "A";\n', "Res/de/Localizable.strings": "\n", "Res/de.lproj/Localizable.strings": "\n" });
    p.write("translate.config.json", JSON.stringify({ files: "Res/[locale]/Localizable.strings" }));
    const layout = catalogLayout(resolvePaths({}, p.cwd));
    assert.equal(layout.pattern, join("[locale]", "Localizable.strings"));
    assert.deepEqual(layout.list(), ["de", "en"]);
  });
});

// --- end to end -----------------------------------------------------------------
const EN = [
  "/*", "  Localizable.strings", "  MyApp", "*/", "",
  "/* Title of the welcome screen */", '"welcome.title" = "Welcome to MyApp";', "",
  "/* Greeting; %@ is the user's first name */", '"greeting" = "Hello, %@!";', "",
  "// A sentence used as its own key", '"Open Settings" = "Open Settings";',
  '"messages.received" = "%1$@ sent you %2$d messages";', '"percent" = "100%% secure";', '"quote" = "Tap \\"Save\\"";', '"unicode" = "Caf\\U00E9";', "",
].join("\n");
const DE = ["/*", "  Localizable.strings (German)", "*/", "", '"Open Settings" = "Einstellungen \\U00F6ffnen";', '"greeting" = "Hallo, %@!";', '"obsolete" = "Alt";', ""].join("\n");
const FR = ['"percent" = "Sécurisé à 100 %%";', ""].join("\n");

function xcode(t, config = { files: "MyApp/[locale].lproj/Localizable.strings" }) {
  const p = project(t, { "translate.config.json": config });
  // genstrings writes UTF-16LE with a byte order mark.
  p.write("MyApp/en.lproj/Localizable.strings", utf16le(EN));
  p.write("MyApp/de.lproj/Localizable.strings", utf16le(DE));
  p.write("MyApp/fr.lproj/Localizable.strings", FR);
  p.write("MyApp/en.lproj/Localizable.stringsdict", "<plist/>\n");
  p.write("MyApp/Base.lproj/Main.storyboard", "");
  return p;
}
const decoded = (p, path) => strings.decode(bytes(p, path), {});
const KEYS = ["welcome.title", "greeting", "Open Settings", "messages.received", "percent", "quote", "unicode"];
const NOTE = `Not translated: ${shown("MyApp/en.lproj/Localizable.stringsdict")} (autoglot does not read or write .stringsdict files yet: plural rules stay as they are in every locale).`;

test(".strings: [locale].lproj files are adopted, translated, kept in their encoding, and pruned", (t) => {
  const p = xcode(t);
  const plan = passed(p.run(["--dry-run"]));
  assert.equal(plan.stdout.split("\n").slice(0, 4).join("\n"), `[translate] source: 7 new keys, 0 modified (7 total delta)\n[translate] ${NOTE}\n[translate] de     → 7 keys (dry-run)\n[translate] fr     → 7 keys (dry-run)`);
  assert.match(failed(p.run(["--check"])).stdout, /Delta keys: welcome\.title, greeting, Open Settings, messages\.received, percent, quote, unicode\n/);

  // What the targets hold is recorded as current; nothing is sent or written.
  const adopt = passed(p.run(["--adopt"]));
  assert.match(adopt.stdout, /Adopted 3 translations in 2 locales → translate\.lock/);
  assert.deepEqual(bytes(p, "MyApp/de.lproj/Localizable.strings"), utf16le(DE));

  const run = passed(p.run(["--summary-path=summary.md"], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.match(run.stdout, new RegExp(`\\[translate\\] ${NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n`));
  assert.match(p.read("summary.md"), /- \*\*Warning:\*\* Not translated: .*Localizable\.stringsdict/);
  const sent = Object.fromEntries(p.requests().map(({ user, payload }) => [/\(([^)]+)\)\.\n/.exec(user)[1], payload]));
  assert.deepEqual(Object.keys(sent.de), ["welcome.title", "messages.received", "percent", "quote", "unicode"]);
  assert.deepEqual(Object.keys(sent.fr), ["welcome.title", "greeting", "Open Settings", "messages.received", "quote", "unicode"]);
  // The model sees values as they read, not as they are escaped.
  assert.equal(sent.de.quote, 'Tap "Save"');
  assert.equal(sent.de.unicode, "Café");
  assert.match(p.requests()[0].system, /These are Apple \.strings values with printf placeholders/);
  assert.match(p.requests()[0].system, /from English into/);

  // de keeps UTF-16LE with its byte order mark, its own leading comment and
  // the exact text of what it held; it gets the source's comments and order,
  // and loses the key the source does not have.
  const de = decoded(p, "MyApp/de.lproj/Localizable.strings");
  assert.deepEqual(de.encoding, { name: "utf-16le", bom: true });
  assert.equal(de.text, [
    "/*", "  Localizable.strings (German)", "*/", "",
    "/* Title of the welcome screen */", '"welcome.title" = "[T] Welcome to MyApp";', "",
    "/* Greeting; %@ is the user's first name */", '"greeting" = "Hallo, %@!";', "",
    "// A sentence used as its own key", '"Open Settings" = "Einstellungen \\U00F6ffnen";',
    '"messages.received" = "[T] %1$@ sent you %2$d messages";', '"percent" = "[T] 100%% secure";', '"quote" = "[T] Tap \\"Save\\"";', '"unicode" = "[T] Café";', "",
  ].join("\n"));
  // fr stays UTF-8 without a leading comment.
  const fr = decoded(p, "MyApp/fr.lproj/Localizable.strings");
  assert.deepEqual(fr.encoding, { name: "utf-8", bom: false });
  assert.match(fr.text, /^\/\* Title of the welcome screen \*\/\n"welcome\.title" = "\[T\] Welcome to MyApp";\n\n/);
  assert.match(fr.text, /\n"percent" = "Sécurisé à 100 %%";\n/);
  // The lock holds the keys as written in the source.
  assert.deepEqual(Object.keys(p.lock().hashes), KEYS);
  assert.equal(p.lock().hashes["Open Settings"], hash("Open Settings"));
  // The stringsdict is never written.
  assert.equal(p.read("MyApp/en.lproj/Localizable.stringsdict"), "<plist/>\n");

  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));
});

test(".strings: a new locale gets a UTF-8 file with the source's leading comment; add and init spell the directory as Xcode does", (t) => {
  const p = xcode(t, { files: "MyApp/[locale].lproj/Localizable.strings", locales: ["de", "fr", "pt_BR"] });
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  const pt = decoded(p, "MyApp/pt-BR.lproj/Localizable.strings");
  assert.deepEqual(pt.encoding, { name: "utf-8", bom: false });
  assert.match(pt.text, /^\/\*\n {2}Localizable\.strings\n {2}MyApp\n\*\/\n\n\/\* Title of the welcome screen \*\/\n"welcome\.title" = "\[T\] Welcome to MyApp";\n/);
  assert.match(p.requests().find(({ user }) => user.includes("(pt-BR)")).user, /Brazilian Portuguese \(pt-BR\)/);

  const q = xcode(t);
  const added = passed(cli(q, "add", "es", "zh_hans", "Base", "en"));
  assert.equal(q.read("MyApp/es.lproj/Localizable.strings"), "/*\n  Localizable.strings\n  MyApp\n*/\n");
  assert.equal(q.exists("MyApp/zh-Hans.lproj/Localizable.strings"), true);
  assert.equal(q.exists("MyApp/Base.lproj/Localizable.strings"), false);
  assert.match(added.stdout + added.stderr, /"Base" doesn't look like an ISO locale code\. Skipping\./);
  assert.match(added.stdout + added.stderr, /"en" is the source locale\. Skipping\./);
  assert.match(passed(q.run(["--dry-run"])).stdout, /es {5}→ 7 keys \(dry-run\)\n/);

  const doctor = passed(cli(q, "doctor"));
  assert.match(doctor.stdout, new RegExp(`Catalog format Apple \\.strings, files named ${shown("[locale].lproj/Localizable.strings").replace(/[.[\]\\]/g, "\\$&")} in MyApp/\\.`));
  assert.match(doctor.stdout, /Localizable\.strings parses with 7 keys\.\n.*Not translated: .*Localizable\.stringsdict \(autoglot does not read or write \.stringsdict files yet/);
  assert.match(doctor.stdout, /4 target locales: de, es, fr, zh-Hans/);

  const r = xcode(t);
  passed(spawnSync("git", ["init", "-q"], { cwd: r.cwd, encoding: "utf8" }));
  const init = passed(spawnSync(process.execPath, [CLI, "init", "--locales=it,pt_br"], { cwd: r.cwd, env: r.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(r.read("MyApp/it.lproj/Localizable.strings"), "/*\n  Localizable.strings\n  MyApp\n*/\n");
  assert.equal(r.exists("MyApp/pt-BR.lproj/Localizable.strings"), true);
  assert.match(r.read(".github/workflows/translate.yml"), /    paths:\n      - "MyApp\/\*\.lproj\/Localizable\.strings"\n      - "translate\.config\.json"\n\n/);
  assert.match(init.stdout, new RegExp(`autoglot will translate and commit the \`${shown("MyApp/<locale>.lproj/Localizable.strings").replace(/[.\\]/g, "\\$&")}\` files\\.`));
  // No i18n library to pair .strings files with.
  assert.match(init.stdout, /We'll add translated \.strings files and the workflow only\. iOS and macOS apps read Localizable\.strings themselves: no i18n library is needed\./);
  assert.doesNotMatch(init.stdout, /reads JSON/);
});

test(".strings: the Action stages the .lproj catalogs and the lock, nothing else", (t) => {
  const p = xcode(t, {});
  p.write("MyApp/Base.lproj/Localizable.strings", '"a" = "b";\n');
  p.write("MyApp/notes.lproj/Localizable.strings", "\n");
  const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8" })).stdout.trim();
  git("init", "-q");
  p.write("replies.json", JSON.stringify([{ tag: "T" }, { tag: "T" }]));
  const env = p.env({
    AUTOGLOT_FILES: "MyApp/[locale].lproj/Localizable.strings",
    AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated",
    SUMMARY_PATH: join(p.cwd, "summary.md"),
  });
  env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
  passed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.match(decoded(p, "MyApp/de.lproj/Localizable.strings").text, /"welcome\.title" = "\[T\] Welcome to MyApp";/);
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.equal(git("diff", "--cached", "--name-only"), "MyApp/de.lproj/Localizable.strings\nMyApp/fr.lproj/Localizable.strings\ntranslate.lock");
});

test(".strings: placeholders are checked as printf, and a stray percent sign is retried", (t) => {
  const p = xcode(t, { files: "MyApp/[locale].lproj/Localizable.strings", locales: ["fr"] });
  p.write("MyApp/fr.lproj/Localizable.strings", "\n");
  const reply = (overrides) => ({ input: { "welcome.title": "Bienvenue", greeting: "Bonjour, %@ !", "Open Settings": "Ouvrir les réglages", "messages.received": "%1$@ vous a envoyé %2$d messages", percent: "Sécurisé à 100 %%", quote: "Touchez « Enregistrer »", unicode: "Café", ...overrides } });
  // Reordered with numbers: accepted.
  passed(p.run([], { replies: [reply({ "messages.received": "%2$d messages de %1$@" })] }));
  assert.match(p.read("MyApp/fr.lproj/Localizable.strings"), /"messages\.received" = "%2\$d messages de %1\$@";/);
  // A lone percent sign in a format string fails twice: nothing is written.
  p.write("MyApp/fr.lproj/Localizable.strings", "\n");
  p.write("translate.lock", "");
  const bad = reply({ percent: "Sécurisé à 100 %" });
  assert.match(failed(p.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'percent'\. source=\[%%\] got=\[%\]/);
  assert.equal(p.read("MyApp/fr.lproj/Localizable.strings"), "\n");
  // A dropped argument, retried once and then accepted when corrected.
  passed(p.run([], { replies: [reply({ greeting: "Bonjour !" }), reply({})] }));
  assert.equal(p.requests().length, 2);
});

test(".strings: plain text with a percent sign is translated with any %, but never into a format string", (t) => {
  const p = project(t, { "translate.config.json": { files: "MyApp/[locale].lproj/Localizable.strings" }, "MyApp/de.lproj/Localizable.strings": "\n" });
  p.write("MyApp/en.lproj/Localizable.strings", '"sale" = "Up to 50% off";\n"sure" = "100% guaranteed";\n"local" = "100% local";\n');
  passed(p.run([], { replies: [{ input: { sale: "Bis zu 50%iger Rabatt", sure: "100%ige Garantie", local: "100 % lokal" } }] }));
  assert.equal(p.read("MyApp/de.lproj/Localizable.strings"), '"sale" = "Bis zu 50%iger Rabatt";\n"sure" = "100%ige Garantie";\n"local" = "100 % lokal";\n');
  p.write("MyApp/en.lproj/Localizable.strings", '"sale" = "Up to 60% off";\n"sure" = "100% guaranteed";\n"local" = "100% local";\n');
  const bad = { input: { sale: "Bis zu %@ Rabatt" } };
  const result = failed(p.run([], { replies: [bad, bad] }));
  assert.match(result.stderr, /placeholder mismatch on 'sale'\. source=\[\] got=\[%@\] \(the source is plain text, not a format string\)/);
  assert.match(p.read("MyApp/de.lproj/Localizable.strings"), /"sale" = "Bis zu 50%iger Rabatt";/);
});

test(".strings: a target that cannot be read is reported and left untouched while the others go ahead", (t) => {
  const p = xcode(t);
  p.write("MyApp/fr.lproj/Localizable.strings", '"percent" = "Sécurisé";;\n"quote" = "x";\n');
  const result = failed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(result.stderr, new RegExp(`${shown("MyApp/fr.lproj/Localizable.strings").replace(/[.\\]/g, "\\$&")}:1: unexpected ";" where an entry should start\\. Apple's reader stops at it and ignores the rest of the file\\n`));
  assert.match(result.stderr, /1 target catalog could not be read and was left untouched: fr\./);
  assert.equal(p.read("MyApp/fr.lproj/Localizable.strings"), '"percent" = "Sécurisé";;\n"quote" = "x";\n');
  assert.match(decoded(p, "MyApp/de.lproj/Localizable.strings").text, /\[T\] Welcome/);
  // A source that cannot be read stops everything.
  p.write("MyApp/en.lproj/Localizable.strings", Buffer.from(EN, "utf16le"));
  assert.match(failed(p.run(["--dry-run"])).stderr, /^\[translate\] .*Localizable\.strings: holds NUL bytes, as UTF-16 without a byte order mark does\./);
});

// --- "source" without "files": catalogs autoglot does not read ------------------------
test("a source of a format autoglot does not read stops every command instead of being read as JSON", (t) => {
  for (const ext of [".xcstrings", ".stringsdict", ".po", ".pot", ".xml", ".xlf", ".xliff", ".XCSTRINGS"]) {
    const source = `MyApp/Localizable${ext}`;
    // An .xcstrings String Catalog is JSON that JSON.parse accepts.
    const p = project(t, { "translate.config.json": { source, locales: ["de", "fr"] }, [source]: { sourceLanguage: "en", strings: { Hello: {} }, version: "1.0" } });
    const skip = ["replies.json", "requests.jsonl"];
    const before = tree(p.cwd, skip);
    const message = new RegExp(`^\\[translate\\] Unsupported catalog file type "${ext.toLowerCase().replace(".", "\\.")}" \\(.*Localizable\\${ext}\\)\\. Supported: \\.json, \\.arb, \\.yaml, \\.yml, \\.properties, \\.strings\\.\\n$`);
    for (const args of [[], ["--dry-run"], ["--check"], ["--adopt"], ["--adopt", "--dry-run"], ["--import-languine"]]) {
      const result = failed(p.run(args, { replies: [] }));
      assert.match(result.stderr, message, `${ext} ${args}`);
      assert.equal(result.stdout, "");
    }
    for (const command of ["add", "doctor"]) {
      const result = cli(p, command, ...(command === "add" ? ["es"] : []));
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, /Unsupported catalog file type/);
    }
    const extract = spawnSync(process.execPath, [CLI, "extract", "--write"], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 });
    assert.equal(extract.status, 1, extract.stdout + extract.stderr);
    assert.match(extract.stdout + extract.stderr, /extract --write merges into JSON catalogs only/);
    assert.deepEqual(tree(p.cwd, skip), before);
    assert.deepEqual(p.requests(), []);
    assert.equal(p.exists("translate.lock"), false);
  }
  // Any other extension is still read as JSON, as it always was.
  const p = project(t, { "messages/en.txt": { a: "A" }, "messages/de.json": {} });
  assert.match(passed(p.run(["--source=messages/en.txt", "--messages-dir=messages", "--dry-run"])).stdout, /\[translate\] de {5}→ 1 keys \(dry-run\)\n/);
});

test("a .strings source in an .lproj directory without files stops every command and names the files value to use", (t) => {
  const p = project(t, { "translate.config.json": { source: "MyApp/en.lproj/Localizable.strings", messagesDir: "MyApp" }, "MyApp/de.lproj/Localizable.strings": "\n" });
  p.write("MyApp/en.lproj/Localizable.strings", utf16le(EN));
  const skip = ["replies.json", "requests.jsonl"];
  const before = tree(p.cwd, skip);
  const message = '"source" (MyApp/en.lproj/Localizable.strings) is in an .lproj directory, but "files" is not set. Set "files": "MyApp/[locale].lproj/Localizable.strings", so that each locale\'s file is found in its own .lproj directory.';
  for (const args of [[], ["--dry-run"], ["--check"], ["--adopt"], ["--adopt", "--dry-run"], ["--import-languine"], ["--locales=de"]]) {
    const result = failed(p.run(args, { replies: [] }));
    assert.equal(result.stderr, `[translate] ${message}\n`, args.join(" "));
    assert.equal(result.stdout, "");
  }
  for (const args of [["add", "es"], ["doctor"], ["extract", "--write"], ["init", "--locales=es"]]) {
    const result = cli(p, ...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok((result.stdout + result.stderr).includes(message), args.join(" "));
  }
  // The Action's staging step stops on the same settings.
  const staged = spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: p.env({ SUMMARY_PATH: join(p.cwd, "summary.md") }), encoding: "utf8", timeout: 15000 });
  assert.equal(staged.status, 1, staged.stdout + staged.stderr);
  assert.equal(staged.stderr, `[translate] ${message}\n`);
  assert.deepEqual(tree(p.cwd, skip), before);
  assert.deepEqual(p.requests(), []);

  // --source names --files; any separator and directory depth.
  p.write("translate.config.json", "{}");
  const flag = failed(p.run(["--source=MyApp/en.lproj/Localizable.strings", "--dry-run"]));
  assert.equal(flag.stderr, "[translate] --source (MyApp/en.lproj/Localizable.strings) is in an .lproj directory, but \"files\" is not set. Pass --files=MyApp/[locale].lproj/Localizable.strings (in the Action, the files input), or set \"files\" in the config, so that each locale's file is found in its own .lproj directory.\n");
  p.write("translate.config.json", JSON.stringify({ source: "Base.lproj/InfoPlist.strings" }));
  assert.match(failed(p.run(["--dry-run"])).stderr, /Set "files": "\[locale\]\.lproj\/InfoPlist\.strings"/);
  // In a directory inside an .lproj directory too.
  p.write("translate.config.json", JSON.stringify({ source: "MyApp/en.lproj/Sub/Localizable.strings", messagesDir: "MyApp" }));
  assert.equal(failed(p.run(["--dry-run"])).stderr, '[translate] "source" (MyApp/en.lproj/Sub/Localizable.strings) is in an .lproj directory, but "files" is not set. Set "files": "MyApp/[locale].lproj/Sub/Localizable.strings", so that each locale\'s file is found in its own .lproj directory.\n');
  // With files, the same source is fine; a .strings source outside an .lproj
  // directory keeps the default layout, <messagesDir>/<locale>.strings.
  p.write("translate.config.json", JSON.stringify({ source: "MyApp/en.lproj/Localizable.strings", files: "MyApp/[locale].lproj/Localizable.strings" }));
  assert.match(passed(p.run(["--dry-run"])).stdout, /\[translate\] de {5}→ 7 keys \(dry-run\)\n/);
  p.write("Strings/en.strings", '"a" = "A";\n');
  p.write("Strings/de.strings", "\n");
  p.write("translate.config.json", JSON.stringify({ source: "Strings/en.strings", messagesDir: "Strings" }));
  assert.match(passed(p.run(["--dry-run"])).stdout, /\[translate\] de {5}→ 1 keys \(dry-run\)\n/);
});

// --- the example ---------------------------------------------------------------------
test("examples/ios-strings prints the dry run its README shows, with no key and no write", (t) => {
  const example = fileURLToPath(new URL("../examples/ios-strings/", import.meta.url));
  const temp = project(t, {}).cwd;
  const target = join(example, "MyApp", "de.lproj", "Localizable.strings");
  const before = readFileSync(target);
  const result = passed(spawnSync(process.execPath, [CLI, "--dry-run"], {
    cwd: example, env: safeEnv({ TMPDIR: temp, TEMP: temp, CI: "", GITHUB_STEP_SUMMARY: "" }), encoding: "utf8", timeout: 15000,
  }));
  // A Windows checkout may have CRLF line endings.
  const readme = readFileSync(join(example, "README.md"), "utf8").replaceAll("\r\n", "\n");
  const expected = /The dry run exits with status `0` and prints these lines\.\n\n```text\n([^`]+)```/.exec(readme)[1];
  assert.equal(result.stdout, expected.replace("MyApp/en.lproj/Localizable.stringsdict", shown("MyApp/en.lproj/Localizable.stringsdict")));
  assert.equal(result.stderr, "");
  assert.equal(existsSync(join(example, "translate.lock")), false);
  assert.deepEqual(readFileSync(target), before);
});
