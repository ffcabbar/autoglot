import assert from "node:assert/strict";
import { test } from "node:test";
import { dumpLockYaml, hash, parseLockYaml } from "../bin/helpers.mjs";
import { dumpLockYaml as legacyDump, parseLockYaml as legacyParse } from "./legacy-lock.mjs";

// What a lock holds after it is written to disk as UTF-8 and read again.
const disk = (text) => Buffer.from(text, "utf8").toString("utf8");
const own = (pairs) => {
  const out = {};
  for (const [key, value] of pairs) Object.defineProperty(out, key, { value, writable: true, enumerable: true, configurable: true });
  return out;
};
const H = hash("Hello");

// Deterministic generator, so a failure reproduces.
function generator(seed) {
  const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const int = (max) => Math.floor(next() * (max + 1));
  return { next, pick, int };
}
const ATOMS = [
  "#", ":", ": ", " #", " ", "  ", "\t", "\r", "\n", "\r\n", '"', "'", "\\", "\\n", "\u2028", "\u2029", "\u0085", "\ufeff", "\u00a0",
  "a", "b", "key", ".", "\u00e9", "\u65e5\u672c", "\ud83d\ude00", "\ud800", "\udc00", "__proto__", "constructor", "hashes", "version",
  "source", "localeHashes", "quotedHashes", "null", "-", "?", "{", "}", "[", "]", "!", "&", "*", "|", ">", "%", "`", ",", "\0", "\x7f",
  "\v", "\f", "x".repeat(2000),
];
const WHOLE = [
  "", "#", "#tag", " #tag", "a\nb", "a\rb", " lead", "trail ", " ", "\t", "a: b", "a:b", "a #b", "__proto__", "constructor", "toString",
  "hashes", "hashes:", "version", "source", "localeHashes", "quotedHashes", "quotedLocaleHashes", "null", '"quoted"', "'quoted'",
  '"a": b', '"', "\ud800", "a\u2028b", "\ufeffbom", "- item", "? key", "x".repeat(5000),
];
// Keys whose continuation lines look like locale headers, entries or sections.
// (A key that spells out a quoted section of its own, header line and JSON
// string entry, is the one thing a 0.4.3 file can hold that now reads
// differently; no real catalog key looks like that.)
const MULTILINE = [
  "A\n  See details:\n    more", "x\n  de:", "x\n  de:\n    y", "x\n  pt_BR:", "x\n  fr:\n", "x\n    y", "x\n  y", "x\n  y: z\n",
  "x\n  \"q\":", "x\nhashes:", "x\nlocaleHashes:\n  es:", "x\nother:",
];
const LOCALES = ["de", "es-419", "pt-BR", "zh-Hant-TW", "EN"];
const randomKey = ({ next, pick, int }) =>
  next() < 0.15 ? pick(WHOLE) : Array.from({ length: 1 + int(3) }, () => pick(ATOMS)).join("");

// The 0.4.3 reader and writer decide what counts as an "existing" plain line.
function legacyKeepsKey(key) {
  const back = legacyParse(disk(legacyDump({ version: 1, source: "s", hashes: own([[key, H]]) })), "s");
  return Object.keys(back.hashes).length === 1 && Object.hasOwn(back.hashes, key) && back.hashes[key] === H;
}
function legacyKeepsLocaleKey(key) {
  const back = legacyParse(disk(legacyDump({ version: 1, source: "s", hashes: {}, localeHashes: { de: own([[key, null]]) } })), "s");
  const entries = Object.entries(back.localeHashes?.de ?? {});
  return !Object.keys(back.hashes).length && entries.length === 1 && entries[0][0] === key && entries[0][1] === null;
}
function legacyKeepsLocale(name) {
  const back = legacyParse(disk(legacyDump({ version: 1, source: "s", hashes: {}, localeHashes: own([[name, { a: H }]]) })), "s");
  const names = Object.keys(back.localeHashes ?? {});
  return names.length === 1 && names[0] === name && back.localeHashes[name].a === H;
}
function legacyKeepsSource(source) {
  const back = legacyParse(disk(legacyDump({ version: 1, source, hashes: { a: H } })), "DEFAULT");
  return back.source === source && Object.keys(back.hashes).length === 1 && back.hashes.a === H;
}

test("lock: a key keeps its plain line exactly when 0.4.3 could read it back", () => {
  const g = generator(20261203);
  const keys = [...WHOLE, ...Array.from({ length: 6000 }, () => randomKey(g))];
  let plain = 0;
  let quoted = 0;
  for (const key of keys) {
    const keeps = legacyKeepsKey(key);
    assert.equal(legacyKeepsLocaleKey(key), keeps, JSON.stringify(key));
    keeps ? plain++ : quoted++;

    const shared = { version: 1, source: "s", hashes: own([["before", H], [key, H], ["after", H]]) };
    const perLocale = { version: 1, source: "s", hashes: {}, localeHashes: { de: own([[key, null]]) } };
    if (keeps) {
      assert.equal(dumpLockYaml(shared), legacyDump(shared), JSON.stringify(key));
      assert.equal(dumpLockYaml(perLocale), legacyDump(perLocale), JSON.stringify(key));
    } else {
      // 0.4.3 reading the new form: the key is absent, as it always was, and
      // nothing else is lost or attached to another key.
      const expected = key === "before" || key === "after" ? shared.hashes : { before: H, after: H };
      assert.deepEqual(legacyParse(disk(dumpLockYaml(shared)), "s"), { version: 1, source: "s", hashes: expected }, JSON.stringify(key));
      assert.deepEqual(legacyParse(disk(dumpLockYaml(perLocale)), "s"), { version: 1, source: "s", hashes: {}, localeHashes: { de: {} } }, JSON.stringify(key));
    }
    assert.deepEqual(parseLockYaml(disk(dumpLockYaml(shared)), "s"), shared, JSON.stringify(key));
    assert.deepEqual(parseLockYaml(disk(dumpLockYaml(perLocale)), "s"), perLocale, JSON.stringify(key));

    const named = { version: 1, source: "s", hashes: {}, localeHashes: own([["fr", { a: H }], [key, { b: null }]]) };
    if (legacyKeepsLocale(key)) {
      assert.equal(dumpLockYaml(named), legacyDump(named), JSON.stringify(key));
    } else {
      assert.deepEqual(legacyParse(disk(dumpLockYaml(named)), "s").localeHashes, { fr: { a: H } }, JSON.stringify(key));
    }
    assert.deepEqual(parseLockYaml(disk(dumpLockYaml(named)), "s"), named, JSON.stringify(key));

    // The source line is written as before unless the path has a line break,
    // which would add lines of its own; then both readers use the default.
    const sourced = { version: 1, source: key, hashes: { a: H } };
    if (!key.includes("\n")) {
      assert.equal(dumpLockYaml(sourced), legacyDump(sourced), JSON.stringify(key));
      if (legacyKeepsSource(key)) assert.deepEqual(parseLockYaml(disk(dumpLockYaml(sourced)), "DEFAULT"), sourced, JSON.stringify(key));
    } else {
      const fallback = { version: 1, source: "DEFAULT", hashes: { a: H } };
      assert.deepEqual(legacyParse(disk(dumpLockYaml(sourced)), "DEFAULT"), fallback, JSON.stringify(key));
      assert.deepEqual(parseLockYaml(disk(dumpLockYaml(sourced)), "DEFAULT"), fallback, JSON.stringify(key));
    }
  }
  assert.ok(plain > 1000 && quoted > 1000, `${plain} plain, ${quoted} quoted`);
});

test("lock: random locks round-trip through the file and read safely in 0.4.3", () => {
  const g = generator(414);
  let comparable = 0;
  for (let i = 0; i < 1500; i++) {
    const keys = () => [...new Set(Array.from({ length: g.int(5) }, () => randomKey(g)))];
    const value = () => (g.next() < 0.4 ? null : hash(String(g.next())));
    const source = g.next() < 0.3 ? randomKey(g) : "messages/en.json";
    const hashes = keys().map((key) => [key, hash(String(g.next()))]);
    const names = [...new Set(Array.from({ length: g.int(3) }, () => (g.next() < 0.5 ? g.pick(LOCALES) : randomKey(g))))];
    const locales = names.map((name) => [name, keys().map((key) => [key, value()])]);
    const lock = { version: 1, source, hashes: own(hashes) };
    if (locales.length) lock.localeHashes = own(locales.map(([name, entries]) => [name, own(entries)]));

    const text = dumpLockYaml(lock);
    const back = parseLockYaml(disk(text), "DEFAULT");
    // The source path is informational and read as 0.4.3 read it.
    const readSource = source.includes("\n") ? "DEFAULT" : legacyParse(disk(legacyDump({ version: 1, source, hashes: {} })), "DEFAULT").source;
    assert.deepEqual(back, { ...lock, source: readSource }, JSON.stringify(text));
    // Writing what was read changes nothing, so an idle run leaves no diff.
    if (readSource === source) assert.equal(dumpLockYaml(back), text);

    // 0.4.3 sees exactly the entries it could always store, on their own keys.
    const expected = {
      version: 1,
      source: readSource,
      hashes: own(hashes.filter(([key]) => legacyKeepsKey(key))),
    };
    const visible = locales.filter(([name]) => legacyKeepsLocale(name))
      .map(([name, entries]) => [name, own(entries.filter(([key]) => legacyKeepsKey(key)))]);
    if (visible.length) expected.localeHashes = own(visible);
    assert.deepEqual(legacyParse(disk(text), "DEFAULT"), expected, JSON.stringify(text));
    // Where 0.4.3 wrote no broken lines itself, it reads the new file exactly
    // as it reads its own.
    // 0.4.3 turns its own "__proto__: null" line into a prototype change.
    const clean = (s) => !s.includes("\n") && s.isWellFormed() && s !== "__proto__";
    if (clean(source) && hashes.every(([key]) => clean(key)) &&
        locales.every(([name, entries]) => LOCALES.includes(name) && entries.every(([key]) => clean(key)))) {
      comparable++;
      assert.deepEqual(legacyParse(disk(text), "DEFAULT"), legacyParse(disk(legacyDump(lock)), "DEFAULT"), JSON.stringify(text));
    }
  }
  assert.ok(comparable > 100, String(comparable));
});

test("lock: locks written by 0.4.3 keep their bytes and their meaning", () => {
  const g = generator(43);
  const ordinary = [
    "title", "home.button", "billing.title", "nested.404", "items[9]", "menu: open", "a:b", "a::", ":", "::", "a #b", "a#", "- item", "? key",
    "@scope", "*star", "&amp", "!bang", "%pct", "{name}", "[x]", "a|b", "a>b", "back`tick", "a,b", "null", "true", "~", "404", "1e3",
    '"quoted"', "'quoted'", '"a": b', "'it''s'", '"', "'", 'say "hi"', "back\\slash", "tab\there", " lead", "  two", "trail ", " ", "\t",
    "constructor", "toString", "hashes", "hashes:", "version", "version: 2", "source", "localeHashes", "quotedHashes", "quotedHashes:",
    "caf\u00e9", "\u65e5\u672c\u8a9e", "\u0645\u0631\u062d\u0628\u0627", "emoji \ud83d\ude00", "nbsp\u00a0here", "nel\u0085here", "mid\ufeffbom",
    "\ufeffbom", "del\x7f", "nul\0", "x".repeat(5000),
  ];
  for (const key of ordinary) assert.ok(legacyKeepsKey(key), JSON.stringify(key));
  const hashes = Object.fromEntries(ordinary.map((key) => [key, hash(key)]));
  const lock = {
    version: 1,
    source: "apps/web/messages/en.json",
    hashes,
    localeHashes: { "es-419": { ...hashes, title: null }, de: {}, "zh-Hant-TW": { '"quoted"': null, " lead": hash("x") } },
  };
  const text = legacyDump(lock);
  assert.equal(dumpLockYaml(lock), text);
  assert.deepEqual(parseLockYaml(disk(text)), legacyParse(disk(text)));
  assert.deepEqual(parseLockYaml(disk(text)), lock);
  assert.equal(dumpLockYaml(parseLockYaml(disk(text))), text);
  assert.equal(parseLockYaml(text.replaceAll("\n", "\r\n")).hashes['"quoted"'], hash('"quoted"'));

  // Any file 0.4.3 wrote still reads as it did, including one with lines it
  // could not read back: keys with line breaks, whose continuation lines can
  // look like entries, locale headers or section headers.
  for (let i = 0; i < 1500; i++) {
    const keys = () => [...new Set(Array.from({ length: g.int(5) }, () => (g.next() < 0.25 ? g.pick(MULTILINE) : randomKey(g))))];
    const old = {
      version: 1,
      source: g.next() < 0.2 ? randomKey(g) : "messages/en.json",
      hashes: own(keys().map((key) => [key, H])),
      localeHashes: own([...new Set(Array.from({ length: g.int(3) }, () => g.pick(LOCALES)))]
        .map((name) => [name, own(keys().map((key) => [key, g.next() < 0.5 ? null : H]))])),
    };
    const written = disk(legacyDump(old));
    assert.deepEqual(parseLockYaml(written, "DEFAULT"), legacyParse(written, "DEFAULT"), JSON.stringify(written));
  }
});

test("lock: a 0.4.3 lock with a multi-line key in a locale's overrides reads as it did", () => {
  // Written by 0.4.3 for { "A\n  See details:\n    more": "N", plain: "P2", other: "O" }
  // after `plain` changed and only German was translated again.
  const written = [
    "version: 1",
    "source: messages/en.json",
    "hashes:",
    "  A",
    "  See details:",
    `    more: ${hash("N")}`,
    `  plain: ${hash("P")}`,
    `  other: ${hash("O")}`,
    "localeHashes:",
    "  de:",
    "    A",
    "  See details:",
    `    more: ${hash("N")}`,
    `    plain: ${hash("P2")}`,
    "",
  ].join("\n");
  const lock = {
    version: 1,
    source: "messages/en.json",
    hashes: { "A\n  See details:\n    more": hash("N"), plain: hash("P"), other: hash("O") },
    localeHashes: { de: { "A\n  See details:\n    more": hash("N"), plain: hash("P2") } },
  };
  assert.equal(legacyDump(lock), written);
  assert.deepEqual(legacyParse(written).localeHashes, { de: { more: hash("N"), plain: hash("P2") } });
  assert.deepEqual(parseLockYaml(written), legacyParse(written));
});

test("lock: keys the plain line cannot hold are written as JSON strings in their own sections", () => {
  const lock = {
    version: 1,
    source: "messages/en.json",
    hashes: { "#tag": hash("Tag"), title: hash("Title"), "": hash("Empty"), "a\nb": hash("Line"), " lead": hash("Lead"), '"q"': hash("Q"), "a\u2028b": hash("LS"), "\ud800": hash("Lone") },
    localeHashes: { de: { title: null, "#tag": null }, es: { "": hash("Empty") }, pt_BR: { title: null } },
  };
  const text = dumpLockYaml(lock);
  assert.equal(text, [
    "version: 1",
    "source: messages/en.json",
    "hashes:",
    `  title: ${hash("Title")}`,
    `   lead: ${hash("Lead")}`,
    `  "q": ${hash("Q")}`,
    "quotedHashes:",
    `  "#tag": ${hash("Tag")}`,
    `  "": ${hash("Empty")}`,
    `  "a\\n` + `b": ${hash("Line")}`,
    `  "a\\` + `u2028b": ${hash("LS")}`,
    `  "\\` + `ud800": ${hash("Lone")}`,
    "localeHashes:",
    "  de:",
    "    title: null",
    "  es:",
    "quotedLocaleHashes:",
    '  "de":',
    '    "#tag": null',
    '  "es":',
    `    "": ${hash("Empty")}`,
    '  "pt_BR":',
    '    "title": null',
    "",
  ].join("\n"));
  assert.match(text, /^[\x20-\x7e\n]*$/);
  assert.deepEqual(parseLockYaml(disk(text)), lock);
  assert.deepEqual(parseLockYaml(disk(text.replaceAll("\n", "\r\n"))), lock);
  // 0.4.3 skips the quoted sections whole.
  assert.deepEqual(legacyParse(disk(text)), {
    version: 1,
    source: "messages/en.json",
    hashes: { title: hash("Title"), " lead": hash("Lead"), '"q"': hash("Q") },
    localeHashes: { de: { title: null }, es: {} },
  });

  const odd = { version: 1, source: "a\nhashes:\n  injected: x", hashes: { title: H } };
  assert.equal(dumpLockYaml(odd), `version: 1\nhashes:\n  title: ${H}\n`);
  assert.deepEqual(parseLockYaml(dumpLockYaml(odd), "DEFAULT"), { ...odd, source: "DEFAULT" });
});

test("lock: a line is never read as a different key than it was written for", () => {
  const parse = (...lines) => parseLockYaml(["version: 1", "source: s", ...lines, ""].join("\n"));
  // Plain lines keep their 0.4.3 meaning: quotes are part of the key, and a
  // line starting with # stays a comment.
  assert.deepEqual(parse("hashes:", `  "#tag": ${H}`, `  'a': ${H}`, `  #tag: ${H}`, `  # note: ${H}`).hashes, { '"#tag"': H, "'a'": H });
  assert.deepEqual(parse("localeHashes:", "  de:", '    "#tag": null', "    #tag: null").localeHashes, { de: { '"#tag"': null } });
  // Quoted sections accept only the exact form the writer produces.
  assert.deepEqual(parse(
    "quotedHashes:",
    `  "#ok": ${H}`,
    `  plain: ${H}`,
    `  '#single': ${H}`,
    `  "\\u0023escaped": ${H}`,
    `  "#bad\\q": ${H}`,
    `  "#open: ${H}`,
    `  "#two" "x": ${H}`,
    `   "#indent": ${H}`,
    `  "#novalue":`,
    `  ["#list"]: ${H}`,
  ).hashes, { "#ok": H });
  assert.deepEqual(parse("quotedHashes:", `  "__proto__": ${H}`).hashes, own([["__proto__", H]]));
  assert.equal(Object.getPrototypeOf(parse("quotedHashes:", `  "__proto__": ${H}`).hashes), Object.prototype);
  // In a quoted section, entries under a header that cannot be read are
  // dropped rather than added to the locale above it.
  assert.deepEqual(parse("quotedLocaleHashes:", '  "de":', '    "a": null', "  'fr':", '    "b": null', '  "es":', '    "c": null', "    d: null").localeHashes,
    { de: { a: null }, es: { c: null } });
  // Plain and quoted entries of one locale are merged.
  assert.deepEqual(parse("localeHashes:", "  de:", "    a: null", "quotedLocaleHashes:", '  "de":', `    "#b": ${H}`).localeHashes,
    { de: { a: null, "#b": H } });
});
