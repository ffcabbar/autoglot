import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isForeignTarget } from "../bin/catalogs.mjs";
import { android, isReference, writeValue } from "../bin/formats/android.mjs";
import { canonicalLocale, localeQualifier, qualifierLocale, sameAndroidLocale } from "../bin/formats/android-locale.mjs";
import { CatalogError, checkKeys } from "../bin/formats/index.mjs";
import { dumpLockYaml, flatten, hash, mergeOrdered, parseLockYaml } from "../bin/helpers.mjs";
import { ADVERSARIAL, rng } from "./fixtures/seeded.mjs";

const XLIFF = 'xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2"';

// The source file of the examples. Inline, so that no checkout can change
// its line breaks.
const SOURCE = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools"
    ${XLIFF}
    tools:locale="en">
    <!-- The brand name is never translated. -->
    <string name="app_name" translatable="false">MyApp</string>
    <string name="welcome">Welcome to MyApp!</string>
    <!-- %1$s is the user name, %2$d the number of new messages. -->
    <string name="greeting">Hello, %1$s! You have %2$d new messages.</string>
    <string name="apostrophe">Don\\'t lose your work</string>
    <string name="quoted">Tap \\"Save\\" to continue</string>
    <string name="newline">First line\\nSecond line</string>
    <string name="at_start">\\@username is taken</string>
    <string name="question_start">\\?Unknown command</string>
    <string name="entities">Terms &amp; Conditions &lt;v2&gt;</string>
    <string name="cdata"><![CDATA[<b>Bold</b> and <i>%1$s</i>]]></string>
    <string name="styled">Tap <b>Save</b> to keep <i>your</i> changes</string>
    <string name="download">Download <xliff:g id="size" example="5 MB">%1$s</xliff:g> now</string>
    <string name="percent">100%% done</string>
    <string name="not_formatted" formatted="false">50% off for %s users</string>
    <string name="spaces">"  Indented   text "</string>
    <string name="unicode">Caf\\u00e9</string>
    <string name="settings.title">Settings</string>
    <string name="alias">@string/welcome</string>
    <string name="empty"/>

    <plurals name="items">
        <item quantity="one">%d item</item>
        <item quantity="other">%d items</item>
    </plurals>
    <string-array name="planets">
        <item>Mercury</item>
        <item>@string/welcome</item>
        <item>Venus</item>
    </string-array>
    <string-array name="codes" translatable="false">
        <item>en</item>
    </string-array>
    <dimen name="margin">16dp</dimen>
    <string name="ellipsis">Loading…</string>
</resources>
`;

const read = (text, file = "values/strings.xml") => android.parse(text, { file });
const source = read(SOURCE);
const one = (inner, extra = "") => {
  const { messages } = read(`<resources ${XLIFF}${extra}><string name="k">${inner}</string></resources>`, "f.xml");
  return Object.hasOwn(messages, "k") ? messages.k : null;
};

function refuses(fn, message) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CatalogError, `expected a CatalogError, got ${error.stack}`);
    assert.equal(error.message, message);
    assert.ok(!error.message.includes("\n"), "one line");
    return true;
  });
}

// What translate.mjs checks before it writes a file (serializeCatalog).
function readsBack(text, messages) {
  const back = flatten(android.parse(text, { file: "output" }).messages);
  assert.deepEqual(Object.entries(back).sort(), Object.entries(flatten(messages)).sort());
}

describe("Android strings.xml: reading", () => {
  test("each string of a source file as the model sees it", () => {
    assert.deepEqual(source.messages, {
      welcome: "Welcome to MyApp!",
      greeting: "Hello, %1$s! You have %2$d new messages.",
      apostrophe: "Don't lose your work",
      quoted: 'Tap "Save" to continue',
      newline: "First line\nSecond line",
      at_start: "@username is taken",
      question_start: "?Unknown command",
      entities: "Terms & Conditions <v2>",
      cdata: "<b>Bold</b> and <i>%1$s</i>",
      styled: "Tap <b>Save</b> to keep <i>your</i> changes",
      download: 'Download <xliff:g id="size" example="5 MB">%1$s</xliff:g> now',
      percent: "100%% done",
      not_formatted: "50% off for %s users",
      spaces: "  Indented   text ",
      unicode: "Café",
      "settings.title": "Settings",
      empty: "",
      "plurals/items": "{count, plural, one {%d item} other {%d items}}",
      "planets.0": "Mercury",
      "planets.2": "Venus",
      ellipsis: "Loading…",
    });
    // Keys are flat: a dot in a name is part of the name, as in the lock.
    checkKeys(source.messages, { file: "values/strings.xml" });
    assert.deepEqual(source.meta.views.get("styled").tokens.map((token) => token.text), ["<b>", "</b>", "<i>", "</i>"]);
    assert.deepEqual(source.meta.views.get("download").tokens.map((token) => token.text), ['<xliff:g id="size" example="5 MB">%1$s</xliff:g>']);
    assert.deepEqual(source.meta.views.get("cdata").tokens, []);
    assert.equal(source.meta.views.get("not_formatted").formatted, false);
    assert.equal(source.meta.views.get("greeting").formatted, true);
  });

  test("every resource has a key for allKeys; untranslatable ones, references and other types are not messages", () => {
    assert.deepEqual(android.allKeys(source.meta), [
      "app_name", "welcome", "greeting", "apostrophe", "quoted", "newline", "at_start", "question_start", "entities", "cdata", "styled", "download",
      "percent", "not_formatted", "spaces", "unicode", "settings.title", "alias", "empty", "plurals/items", "planets.0", "planets.1", "planets.2", "codes.0", "margin", "ellipsis",
    ]);
    const types = Object.fromEntries(source.meta.entries.map((entry) => [entry.name, entry.type]));
    assert.equal(types.margin, "other");
    assert.equal(types.items, "plurals");
    assert.equal(source.meta.entries.find((entry) => entry.name === "app_name").key, null);
    assert.equal(source.meta.entries.find((entry) => entry.name === "alias").key, null);
    assert.deepEqual(source.meta.entries.find((entry) => entry.name === "planets").keys, ["planets.0", "planets.2"]);
    assert.deepEqual(source.meta.entries.find((entry) => entry.name === "codes").keys, []);
  });

  test("the source language comes from tools:locale", () => {
    assert.equal(android.sourceLocale(source.meta), "en");
    const locale = (value) => android.sourceLocale(read(`<resources xmlns:tools="http://schemas.android.com/tools" tools:locale="${value}"/>`).meta);
    assert.equal(locale("pt-rBR"), "pt-BR");
    assert.equal(locale("pt-BR"), "pt-BR");
    assert.equal(locale("b+sr+Latn"), "sr-Latn");
    assert.equal(locale("iw"), "he");
    assert.equal(locale("not a locale"), null);
    assert.equal(android.sourceLocale(read("<resources/>").meta), null);
    // Another prefix for the tools namespace works; another namespace does not.
    assert.equal(android.sourceLocale(read('<resources xmlns:t="http://schemas.android.com/tools" t:locale="de"/>').meta), "de");
    assert.equal(android.sourceLocale(read('<resources xmlns:t="urn:other" t:locale="de"/>').meta), null);
  });

  test("text is read with aapt2's rules", () => {
    const cases = [
      // white space collapses outside "…"; the ends are trimmed without styling
      ["  a \n\t  b  ", "a b"],
      ['"  a   b  "', "  a   b  "],
      ['say "a  b" twice', "say a  b twice"],
      ["\\u0020x\\u0020", " x "],
      // only ASCII white space collapses or is trimmed
      ["&#160;nbsp&#160;", "\u00a0nbsp\u00a0"],
      ["a\u00a0\u00a0b", "a\u00a0\u00a0b"],
      // escapes
      ["Don\\'t \\\"q\\\" back\\\\slash", "Don't \"q\" back\\slash"],
      ["tab\\there\\nline", "tab\there\nline"],
      ["\\@x \\?y \\#z", "@x ?y #z"],
      ["\\u00e9t\\u00E9", "été"],
      ["a\\qb", "aqb"],
      ["😀 \\😀", "😀 😀"],
      // CDATA is text, read with the same rules
      ['<![CDATA[<b>x</b> "q"]]>', "<b>x</b> q"],
      ["<![CDATA[ a ]]> <![CDATA[ b ]]>", "a b"],
      // comments are left out and do not split the text
      ["a<!-- c -->b", "ab"],
      ["a <!-- c --> b", "a b"],
      // with styling, nothing is trimmed and the state starts again at each tag (aapt2's own example)
      ["This <b> is </b> spaced", "This <b> is </b> spaced"],
      ["  <b>x</b>  ", " <b>x</b> "],
      ['"a <b>b</b>"', "a <b>b</b>"],
      // <xliff:g> is not styling: the space after it collapses into the one inside
      ["This <xliff:g> is </xliff:g> not spaced", "This <xliff:g> is </xliff:g>not spaced"],
      ["  <xliff:g>%1$s</xliff:g> left  ", "<xliff:g>%1$s</xliff:g> left"],
      // markup with attributes and self-closing tags is kept as written
      ['<a href="https://example.com/?a=1&amp;b=2">link</a>', '<a href="https://example.com/?a=1&amp;b=2">link</a>'],
      ["one<br/>two", "one<br/>two"],
      ['<annotation font="title">Big</annotation>', '<annotation font="title">Big</annotation>'],
      ["<xliff:g id=\"n\"><b>%1$s</b></xliff:g> x", "<xliff:g id=\"n\"><b>%1$s</b></xliff:g> x"],
      // references
      ["@username is taken", "@username is taken"],
      ["<b>@string/foo</b>", "<b>@string/foo</b>"],
      ["@string/foo", null],
      [" @null ", null],
      ["?attr/colorPrimary", null],
      ["?Unknown command", null],
      ["<xliff:g>@string/x</xliff:g>", null],
      ["", ""],
    ];
    for (const [inner, expected] of cases) assert.equal(one(inner), expected, inner);
    assert.equal(read(`<resources><string name="k"/></resources>`).messages.k, "");
  });

  test("references are what aapt2 resolves as references", () => {
    for (const text of ["@null", "@empty", "@string/a", " @string/a ", "@android:string/ok", "@*android:string/ok", "@+id/x", "@string.foo/bar", "@string/foo bar", "?attr/x", "?x", "?android:textColor", "?android:attr/textColor", "?anything at all", "@^attr-private/x"]) {
      assert.equal(isReference(text), true, text);
    }
    for (const text of ["@username", "@username is taken", "@ string/x", "@string/", "@/x", "@:string/x", "@+string/x", "@+*id/x", "@str/x", "@string./x", "?", "?style/x", "?:x", "?attr/", "x@string/a", "", "mail@example.com"]) {
      assert.equal(isReference(text), false, text);
    }
  });

  test("each <plurals> is one message, plurals/<name>: its items as one plural message in the order of the categories", () => {
    const { messages, meta } = read(`<resources ${XLIFF} xmlns:tools="http://schemas.android.com/tools">
  <string name="items">Items</string>
  <plurals name="items" tools:ignore="x">
    <!-- note -->
    <item quantity="other">%d <b>items</b></item>
    <item quantity="few">%d <b>items</b> (few)</item>
    <item quantity="one">One <b>item</b> \\'quoted\\' #1 {name}</item>
  </plurals>
  <plurals name="refs">
    <item quantity="one">%d item</item>
    <item quantity="other">@string/many</item>
  </plurals>
  <plurals name="locked" translatable="false"><item quantity="other">%d</item></plurals>
  <plurals name="braces"><item quantity="other">%d {</item></plurals>
  <plurals name="none"/>
</resources>`);
    // A <string> may have the name of a <plurals>: Android keeps them apart by type, and so do the keys.
    assert.deepEqual(messages, { items: "Items", "plurals/items": "{count, plural, one {One <b>item</b> 'quoted' #1 {name}} few {%d <b>items</b> (few)} other {%d <b>items</b>}}" });
    assert.deepEqual(android.pluralKeys(meta), ["plurals/items"]);
    assert.deepEqual(meta.plurals.map(({ name, line, key, why, translatable }) => ({ name, line, key, why, translatable })), [
      { name: "items", line: 3, key: "plurals/items", why: null, translatable: true },
      { name: "refs", line: 9, key: null, why: "an item is a reference", translatable: true },
      { name: "locked", line: 13, key: null, why: 'translatable="false"', translatable: false },
      { name: "braces", line: 14, key: null, why: "{ or } that do not pair up", translatable: true },
      { name: "none", line: 15, key: null, why: "no items", translatable: true },
    ]);
    assert.deepEqual(meta.plurals[0].items.map(({ quantity, line: at, reference, view, inner }) => ({ quantity, at, reference, view, inner })), [
      { quantity: "other", at: 5, reference: false, view: "%d <b>items</b>", inner: "%d <b>items</b>" },
      { quantity: "few", at: 6, reference: false, view: "%d <b>items</b> (few)", inner: "%d <b>items</b> (few)" },
      { quantity: "one", at: 7, reference: false, view: "One <b>item</b> 'quoted' #1 {name}", inner: "One <b>item</b> \\'quoted\\' #1 {name}" },
    ]);
    // The markup of the whole group, for the check of each branch and the writer.
    assert.deepEqual(meta.views.get("plurals/items").tokens.map((token) => token.text), ["<b>", "</b>"]);
    assert.equal(meta.views.get("plurals/items").formatted, true);
    assert.ok(meta.plurals[0].raw.startsWith('<plurals name="items" tools:ignore="x"'));
    assert.ok(meta.plurals[0].raw.endsWith("</plurals>"));
    // The run names the translatable groups it leaves alone; not translatable="false" ones.
    assert.deepEqual(android.untranslatedIn(meta), {
      what: "3 <plurals> refs (an item is a reference), braces ({ or } that do not pair up), none (no items)",
      note: "such a group cannot be sent as one plural message: each translated file keeps its own copy as written",
    });
    assert.equal(android.untranslatedIn(source.meta), null);
  });

  test("the message of a group, and so its lock hash, depends on its text and categories, not on the order of its items", () => {
    const group = (items) => read(`<resources>\n<plurals name="p">${items}</plurals>\n</resources>`).messages["plurals/p"];
    const ordered = group('<item quantity="one">%d day</item><item quantity="other">%d days</item>');
    assert.equal(ordered, "{count, plural, one {%d day} other {%d days}}");
    assert.equal(group('\n  <item quantity="other">  %d days </item>\n  <!-- c -->\n  <item quantity="one">%d day</item>'), ordered);
    // Frozen: the md5 of this text is what lock files record for the group.
    assert.equal(hash(ordered), "b60805cee2f7f0a383506d533b0e3681");
  });

  test("what aapt2 refuses, or autoglot cannot keep apart, is refused in one line with its line number", () => {
    const file = (body, root = `<resources ${XLIFF}>`) => () => read(`${root}\n${body}\n</resources>`, "values-fr/strings.xml");
    const at = (line, message) => `values-fr/strings.xml:${line}: ${message}`;
    refuses(file("<string name=\"a\">l'application</string>"), at(2, "<string name=\"a\">: an unescaped apostrophe (write \\' or put the text in double quotes; aapt2 refuses it)"));
    refuses(file("<string name=\"a\"><![CDATA[l'application]]></string>"), at(2, "<string name=\"a\">: an unescaped apostrophe (write \\' or put the text in double quotes; aapt2 refuses it)"));
    refuses(file("<string-array name=\"a\">\n<item>it's</item></string-array>"), at(3, "item 0 of <string-array name=\"a\">: an unescaped apostrophe (write \\' or put the text in double quotes; aapt2 refuses it)"));
    refuses(file("<string name=\"a\">\\u12</string>"), at(2, "<string name=\"a\">: the escape \\u12 (write \\u and four hex digits)"));
    refuses(file("<string name=\"a\">\\uZZZZ</string>"), at(2, "<string name=\"a\">: the escape \\uZZZZ (write \\u and four hex digits)"));
    // aapt2 compiles nothing for these, a valid pair included (the aapt2 CI job checks it).
    refuses(file("<string name=\"a\">\\ud83d\\ude00</string>"), at(2, "<string name=\"a\">: the escapes \\ud83d\\ude00, a surrogate pair, which aapt2 drops: the app shows nothing for them (write 😀 itself)"));
    refuses(file("<string name=\"a\" translatable=\"false\">\\uD83E\\uDDD8</string>"), at(2, "<string name=\"a\">: the escapes \\uD83E\\uDDD8, a surrogate pair, which aapt2 drops: the app shows nothing for them (write 🧘 itself)"));
    refuses(file("<string name=\"a\">x\\uD83Ey</string>"), at(2, "<string name=\"a\">: the escape \\uD83E, half of a surrogate pair, which aapt2 drops (write the character itself)"));
    refuses(file("<string name=\"a\">x\\uDDD8y</string>"), at(2, "<string name=\"a\">: the escape \\uDDD8, half of a surrogate pair, which aapt2 drops (write the character itself)"));
    refuses(file("<string name=\"a\">ends with \\</string>"), at(2, "<string name=\"a\">: a backslash at the end of the text (write \\\\ for a backslash)"));
    refuses(file("<string name=\"a\" product=\"tablet\">x</string>"), at(2, "<string name=\"a\"> has product=\"tablet\" (product variants are not supported)"));
    refuses(file("<string name=\"a\" translatable=\"no\">x</string>"), at(2, "<string name=\"a\"> has translatable=\"no\" (write true or false)"));
    refuses(file("<string name=\"a\" formatted=\"0\">x</string>"), at(2, "<string name=\"a\"> has formatted=\"0\" (write true or false)"));
    refuses(file("<string name=\"a\" translatable=\"fAlse\">x</string>"), at(2, "<string name=\"a\"> has translatable=\"fAlse\" (write true or false)"));
    assert.deepEqual(read('<resources><string name="a" translatable=" False ">x</string><string name="b" translatable="TRUE">y</string></resources>').messages, { b: "y" });
    refuses(file("<string>x</string>"), at(2, "<string> without a name"));
    refuses(file("<string name=\"a\">x</string>\n<string name=\"a\" translatable=\"false\">y</string>"), at(3, "a second <string name=\"a\"> (the first is on line 2)"));
    refuses(file("<string-array name=\"a\"/>\n<integer-array name=\"a\"/>"), at(3, "a second <integer-array name=\"a\"> (the first is on line 2)"));
    refuses(file("<string name=\"a.0\">x</string>\n<string-array name=\"a\"><item>y</item></string-array>"), at(3, "two messages share the key \"a.0\": <string name=\"a.0\"> and item 0 of <string-array name=\"a\">"));
    assert.deepEqual(read("<resources><string name=\"items\">x</string><plurals name=\"items\"><item quantity=\"other\">y</item></plurals></resources>").messages, { items: "x", "plurals/items": "{count, plural, other {y}}" });
    refuses(file("<string name=\"plurals/items\">x</string>\n<plurals name=\"items\"><item quantity=\"other\">y</item></plurals>"), at(3, "two messages share the key \"plurals/items\": <string name=\"plurals/items\"> and <plurals name=\"items\">"));
    refuses(file("<plurals name=\"p\">\n<item quantity=\"one\"><b>%d</b> item</item>\n<item quantity=\"other\">&lt;b&gt; %d items</item></plurals>"), at(4, "<item quantity=\"other\"> of <plurals name=\"p\">: its text contains <b>, which is markup in another item (write the text differently)"));
    refuses(file("<plurals name=\"p\"><item quantity=\"several\">x</item></plurals>"), at(2, "an <item> of <plurals name=\"p\"> with quantity=\"several\" (write zero, one, two, few, many or other)"));
    refuses(file("<plurals name=\"p\"><item quantity=\"one\">x</item>\n<item quantity=\"one\">y</item></plurals>"), at(3, "a second <item quantity=\"one\"> in <plurals name=\"p\">"));
    refuses(file("<plurals name=\"p\"><string>x</string></plurals>"), at(2, "<string> inside <plurals name=\"p\"> (only <item quantity=\"…\"> is read)"));
    refuses(file("<string-array name=\"a\"><string>x</string></string-array>"), at(2, "<string> inside <string-array name=\"a\"> (only <item> is read)"));
    refuses(file("<string name=\"a\"><xliff:g><xliff:g>x</xliff:g></xliff:g></string>"), at(2, "<string name=\"a\">: an <xliff:g> inside another <xliff:g> (aapt2 refuses it)"));
    refuses(file("<string name=\"a\"><o:b xmlns:o=\"urn:o\">x</o:b></string>"), at(2, "<string name=\"a\">: the element <o:b> (inside a string only styling tags such as <b> and <xliff:g> are read)"));
    refuses(file("<string name=\"a\">\"open <xliff:g>x</xliff:g> close\"</string>"), at(2, "<string name=\"a\">: a part in double quotes that runs into or out of an <xliff:g> (close the quotes before it)"));
    refuses(file("<string name=\"a\">&lt;b&gt; means <b>bold</b></string>"), at(2, "<string name=\"a\">: its text contains <b>, which is also markup in it (write the text differently)"));
    refuses(file("stray text"), at(1, "text directly inside <resources> (aapt2 refuses it)"));
    refuses(() => read("<?xml version=\"1.0\"?>\n<!DOCTYPE resources [<!ENTITY app \"MyApp\">]>\n<resources/>", "values-fr/strings.xml"), at(2, "unsupported XML: a DOCTYPE (it can declare entities, which autoglot does not read; remove it)"));
    refuses(file("<string name=\"a\">&appname;</string>"), at(2, "unsupported XML: the entity &appname; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)"));
    refuses(file("<string name=\"a\"><xliff:g>x</xliff:g></string>", "<resources>"), at(2, "not well-formed XML: the prefix xliff: of <xliff:g> is not declared (add xmlns:xliff=\"…\")"));
    refuses(() => read("<?xml version=\"1.0\"?>\n<string name=\"a\">x</string>", "values-fr/strings.xml"), at(2, "the root element is <string>, not <resources>"));
    refuses(() => read("<resources xmlns=\"urn:x\"/>", "values-fr/strings.xml"), at(1, "the root element is <resources>, not <resources>"));
    refuses(() => read(`<resources>\n<string name="a">${"<b>".repeat(300)}x${"</b>".repeat(300)}</string></resources>`, "values-fr/strings.xml"), at(2, "unsupported XML: elements nested more than 256 deep"));
  });
});

describe("Android strings.xml: writing", () => {
  test("new text is escaped so that aapt2 reads it as it was translated", () => {
    const cases = [
      ["Bienvenue dans l'application !", "Bienvenue dans l\\'application !"],
      ["Ne perdez pas l'œuvre de l'équipe", "Ne perdez pas l\\'œuvre de l\\'équipe"],
      ['Tippe auf „Speichern" oder "Save"', 'Tippe auf „Speichern\\" oder \\"Save\\"'],
      ["@username est pris", "\\@username est pris"],
      ["?Commande inconnue", "\\?Commande inconnue"],
      ["mail@example.com ?", "mail@example.com ?"],
      ["Line one\nLine two\tTab", "Line one\\nLine two\\tTab"],
      ["back\\slash \\n", "back\\\\slash \\\\n"],
      ["Terms & Conditions <v2>", "Terms &amp; Conditions &lt;v2&gt;"],
      ["]]> &amp;", "]]&gt; &amp;amp;"],
      ["  leading", "\\u0020\\u0020leading"],
      ["trailing  ", "trailing \\u0020"],
      ["double  space", "double \\u0020space"],
      [" ", "\\u0020"],
      ["100\u00a0% terminé", "100\\u00a0% terminé"],
      ["Prix\u202f: 5 €", "Prix\\u202f: 5 €"],
      ["\u200fمرحبا\u200e", "\\u200fمرحبا\\u200e"],
      ["zwsp\u200bhere \ufeff", "zwsp\\u200bhere \\ufeff"],
      ["emoji 😀 👨\u200d👩\u200d👧 می\u200cخواهم", "emoji 😀 👨\u200d👩\u200d👧 می\u200cخواهم"],
      ["cr\rnul\u0000del\u007fnel\u0085", "cr\\u000dnul\\u0000del\\u007fnel\\u0085"],
      ["non\ufffecharacters\uffff", "non\\ufffecharacters\\uffff"],
      ["%1$s und %2$d, 100 %%", "%1$s und %2$d, 100 %%"],
    ];
    for (const [value, written] of cases) {
      assert.equal(writeValue(value), written, value);
      assert.equal(one(written), value, written);
    }
  });

  test("next to styling tags and <xliff:g>, spaces are written as they are", () => {
    const tokens = [...source.meta.views.get("styled").tokens, ...source.meta.views.get("download").tokens];
    const cases = [
      ["Touchez <b>Enregistrer</b> pour garder <i>vos</i> modifications", "Touchez <b>Enregistrer</b> pour garder <i>vos</i> modifications"],
      ['Télécharger <xliff:g id="size" example="5 MB">%1$s</xliff:g> maintenant', 'Télécharger <xliff:g id="size" example="5 MB">%1$s</xliff:g> maintenant'],
      ['<xliff:g id="size" example="5 MB">%1$s</xliff:g> herunterladen', '<xliff:g id="size" example="5 MB">%1$s</xliff:g> herunterladen'],
      ["<b>a</b> <i>b</i>", "<b>a</b> <i>b</i>"],
      [" <b>x</b> ", "\\u0020<b>x</b>\\u0020"],
      ["<b> x  y </b>", "<b> x \\u0020y </b>"],
      ["l'<b>app</b>", "l\\'<b>app</b>"],
      ["@<b>x</b>", "\\@<b>x</b>"],
    ];
    for (const [value, written] of cases) {
      assert.equal(writeValue(value, tokens), written, value);
      assert.equal(one(written), value, written);
    }
  });

  test("any text, with or without markup, reads back as written (seeded fuzz)", () => {
    const sourceMeta = read(`<resources ${XLIFF}>
  <string name="s">a <b>b</b> <a href="x">c</a> <br/> <xliff:g id="n">%1$s</xliff:g> <xliff:g id="e"/> <xliff:g id="sp"> x </xliff:g> <xliff:g id="t"><b>B</b></xliff:g> <u>d</u></string>
  <string name="t">plain</string>
</resources>`).meta;
    const tokens = sourceMeta.views.get("s").tokens;
    const paired = [["<b>", "</b>"], ['<a href="x">', "</a>"], ["<u>", "</u>"]];
    const single = tokens.filter((token) => !token.span || token.text === "<br/>").map((token) => token.text);
    // Text never holds a tag of its own value: it would be read as that tag.
    const texts = [...ADVERSARIAL, " ", "  ", "'", '"', "\\", "@", "?", "\n", "\t", "&", "<", ">", "<v2>", "&lt;", "\u00a0", "😀", "\u200d", " x ", "%%", "%1$s"]
      .filter((piece) => !/<\/?(?:[abu]|br|xliff)\b/.test(piece));
    const r = rng(20261207);
    // A value: text pieces and markup that nests.
    function value(depth = 0) {
      let out = "";
      for (let n = r.int(5); n > 0; n--) {
        const roll = r.next();
        if (roll < 0.15 && depth < 2) {
          const [open, close] = r.pick(paired);
          out += open + value(depth + 1) + close;
        } else if (roll < 0.3) out += r.pick(single);
        else out += r.pick(texts);
      }
      return out;
    }
    for (let round = 0; round < 1500; round++) {
      const messages = { s: value(), t: r.pick(texts) + r.pick(texts) + "<b>" };
      const text = android.serialize(messages, { meta: null, sourceMeta });
      readsBack(text, messages);
    }
  });

  test("a translated file is rebuilt from the source, keeping its own bytes, start tag and plurals", () => {
    const target = read([
      '<?xml version="1.0" encoding="utf-8"?>',
      "<!-- Copyright (C) 2026 -->",
      "<resources>",
      "    <string name=\"ellipsis\">Chargement&#8230;</string>",
      "    <string name=\"welcome\"><![CDATA[Bienvenue dans MyApp !]]></string>",
      "    <plurals name=\"items\">",
      "        <item quantity=\"one\">%d élément</item>",
      "        <item quantity=\"many\">%d d\\'éléments</item>",
      "        <item quantity=\"other\">%d éléments</item>",
      "    </plurals>",
      "    <string name=\"obsolete\">Plus utilisé</string>",
      "    <string name=\"app_name\">MonApp</string>",
      "    <string name=\"spaces\">\"  En retrait   \"</string>",
      "    <plurals name=\"gone\">",
      "        <item quantity=\"other\">%d partis</item>",
      "    </plurals>",
      "</resources>",
      "",
    ].join("\r\n"), "values-fr/strings.xml");
    assert.deepEqual(target.messages, {
      ellipsis: "Chargement…", welcome: "Bienvenue dans MyApp !", "plurals/items": "{count, plural, one {%d élément} many {%d d'éléments} other {%d éléments}}",
      obsolete: "Plus utilisé", app_name: "MonApp", spaces: "  En retrait   ", "plurals/gone": "{count, plural, other {%d partis}}",
    });
    android.checkTarget({ meta: target.meta, sourceMeta: source.meta, locale: "fr" }, { file: "values-fr/strings.xml" });
    const translations = Object.fromEntries(Object.entries(source.messages)
      .filter(([key]) => !Object.hasOwn(target.messages, key) || key === "spaces")
      .map(([key, value]) => [key, key === "spaces" ? "  En retrait   " : `FR ${value}`]));
    const merged = mergeOrdered(source.messages, target.messages, translations);
    // As the run does: the target's own app_name (translatable="false" in the source) is kept.
    const kept = android.keptIn({ meta: target.meta, sourceMeta: source.meta }, { file: "values-fr/strings.xml" });
    assert.deepEqual(kept, { paths: [["app_name"], ["plurals/gone"]], note: 'Kept as written in values-fr/strings.xml: app_name (translatable="false" in the source), <plurals> gone (not in the source).' });
    for (const [key] of kept.paths) merged[key] = target.messages[key];
    const text = android.serialize(merged, { meta: target.meta, sourceMeta: source.meta, locale: "fr" });
    assert.equal(text, `<?xml version="1.0" encoding="utf-8"?>
<!-- Copyright (C) 2026 -->
<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
    <string name="app_name">MonApp</string>
    <string name="welcome"><![CDATA[Bienvenue dans MyApp !]]></string>
    <string name="greeting">FR Hello, %1$s! You have %2$d new messages.</string>
    <string name="apostrophe">FR Don\\'t lose your work</string>
    <string name="quoted">FR Tap \\"Save\\" to continue</string>
    <string name="newline">FR First line\\nSecond line</string>
    <string name="at_start">FR @username is taken</string>
    <string name="question_start">FR ?Unknown command</string>
    <string name="entities">FR Terms &amp; Conditions &lt;v2&gt;</string>
    <string name="cdata">FR &lt;b&gt;Bold&lt;/b&gt; and &lt;i&gt;%1$s&lt;/i&gt;</string>
    <string name="styled">FR Tap <b>Save</b> to keep <i>your</i> changes</string>
    <string name="download">FR Download <xliff:g id="size" example="5 MB">%1$s</xliff:g> now</string>
    <string name="percent">FR 100%% done</string>
    <string name="not_formatted" formatted="false">FR 50% off for %s users</string>
    <string name="spaces">"  En retrait   "</string>
    <string name="unicode">FR Café</string>
    <string name="settings.title">FR Settings</string>
    <string name="empty">FR\\u0020</string>

    <plurals name="items">
        <item quantity="one">%d élément</item>
        <item quantity="many">%d d\\'éléments</item>
        <item quantity="other">%d éléments</item>
    </plurals>
    <string-array name="planets">
        <item>FR Mercury</item>
        <item>@string/welcome</item>
        <item>FR Venus</item>
    </string-array>
    <string name="ellipsis">Chargement&#8230;</string>
    <plurals name="gone">
        <item quantity="other">%d partis</item>
    </plurals>
</resources>
`);
    readsBack(text, merged);
  });

  test("a message whose text changed is written anew; an empty source string keeps its short form", () => {
    const target = read(`<resources>\n  <string name="welcome">Alt</string>\n  <string name="empty"/>\n</resources>`, "values-de/strings.xml");
    const merged = mergeOrdered({ welcome: source.messages.welcome, empty: "" }, target.messages, { welcome: "Neu \u00a0" });
    const text = android.serialize(merged, { meta: target.meta, sourceMeta: source.meta, locale: "de" });
    assert.equal(text, '<resources>\n    <string name="welcome">Neu \\u00a0</string>\n    <string name="empty"/>\n</resources>\n');
    readsBack(text, merged);
  });

  test("a new file has an XML declaration and the source's start tag without tools:locale", () => {
    const empty = android.serialize({}, { meta: null, sourceMeta: source.meta, locale: "es" });
    assert.equal(empty, `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools"
    ${XLIFF}>
</resources>
`);
    readsBack(empty, {});
    const text = android.serialize({ welcome: "¡Bienvenido!", "planets.0": "Mercurio", "planets.2": "Venus" }, { meta: null, sourceMeta: source.meta, locale: "es" });
    assert.ok(text.includes('    <string name="welcome">¡Bienvenido!</string>\n    <string-array name="planets">\n        <item>Mercurio</item>\n        <item>@string/welcome</item>\n        <item>Venus</item>\n    </string-array>\n</resources>\n'), text);
    // A self-closing <resources/> source gives an opening tag.
    assert.equal(android.serialize({ a: "x" }, { meta: null, sourceMeta: read('<resources xmlns:tools="http://schemas.android.com/tools" tools:locale="en" ><string name="a">a</string></resources>').meta }),
      '<?xml version="1.0" encoding="utf-8"?>\n<resources xmlns:tools="http://schemas.android.com/tools" >\n    <string name="a">x</string>\n</resources>\n');
  });

  test("a prefix the written strings need is declared on the kept start tag", () => {
    const sourceMeta = read(`<resources ${XLIFF} xmlns:tools="http://schemas.android.com/tools">
  <string name="n" tools:ignore="MissingTranslation">You have <xliff:g id="count">%d</xliff:g> new</string>
</resources>`).meta;
    const target = read('<resources\n  xmlns:a="urn:a" >\n</resources>', "values-de/strings.xml");
    const text = android.serialize({ n: 'Du hast <xliff:g id="count">%d</xliff:g> neue' }, { meta: target.meta, sourceMeta });
    assert.equal(text, `<resources\n  xmlns:a="urn:a" xmlns:tools="http://schemas.android.com/tools" ${XLIFF}>\n  <string name="n" tools:ignore="MissingTranslation">Du hast <xliff:g id="count">%d</xliff:g> neue</string>\n</resources>\n`);
    readsBack(text, { n: 'Du hast <xliff:g id="count">%d</xliff:g> neue' });
    // An unchanged string that declares its own prefix keeps working under the source's start tag.
    const own = read('<resources>\n  <string name="n" xmlns:x="urn:oasis:names:tc:xliff:document:1.2">Du hast <x:g id="count">%d</x:g> neue</string>\n</resources>', "values-de/strings.xml");
    const kept = android.serialize(own.messages, { meta: own.meta, sourceMeta });
    assert.equal(kept, '<resources xmlns:tools="http://schemas.android.com/tools" xmlns:x="urn:oasis:names:tc:xliff:document:1.2">\n  <string name="n" tools:ignore="MissingTranslation">Du hast <x:g id="count">%d</x:g> neue</string>\n</resources>\n');
    readsBack(kept, own.messages);
  });

  test("a translated file with resources the rewrite would drop is refused; plurals are not, unless the run would replace them unread", () => {
    const check = (body, root = "<resources>") => () => android.checkTarget({ meta: read(`${root}\n${body}\n</resources>`, "values-de/strings.xml").meta, sourceMeta: source.meta, locale: "de" }, { file: "values-de/strings.xml" });
    refuses(check('<dimen name="margin">8dp</dimen>'), 'values-de/strings.xml:2: <dimen name="margin"> is not a string: autoglot rewrites this file from the source\'s strings and would drop it (move it to a file of its own)');
    refuses(check('<item type="string" name="x">y</item>'), 'values-de/strings.xml:2: <item name="x"> is not a string: autoglot rewrites this file from the source\'s strings and would drop it (move it to a file of its own)');
    refuses(check("<o:thing xmlns:o=\"urn:o\"/>"), "values-de/strings.xml:2: <o:thing> is not a string: autoglot rewrites this file from the source's strings and would drop it (move it to a file of its own)");
    refuses(check("", '<resources xmlns:xliff="urn:other">'), 'values-de/strings.xml:1: xmlns:xliff is "urn:other" here but "urn:oasis:names:tc:xliff:document:1.2" in the source file (use the source\'s)');
    // A <plurals> may have the name of a source <string>: Android keeps both.
    check('<plurals name="welcome"><item quantity="other">x</item></plurals>')();
    check('<plurals name="items"><item quantity="other">x</item></plurals>\n<string name="app_name" translatable="false">x</string>\n<eat-comment/>')();
    // A group whose braces do not pair up cannot be read as a message: a run would replace it unread.
    refuses(check('<plurals name="items"><item quantity="other">%d { x</item></plurals>'), 'values-de/strings.xml:2: <plurals name="items"> has an item with { or } that do not pair up, so it cannot be read as one plural message, and a run would replace it with a new translation (write the braces in pairs)');
    // Unless the source has no such group, or one the run does not translate: then it is kept as written.
    check('<plurals name="other_group"><item quantity="other">%d { x</item></plurals>')();
  });

  test("a translated file that is mostly plurals is a translation of the source, not a neighbour", () => {
    const target = read('<resources>\n<string name="welcome">Witamy</string>\n<plurals name="items"><item quantity="few">%d elementy</item></plurals>\n</resources>', "values-pl/strings.xml");
    const lock = { hashes: {}, localeHashes: {} };
    assert.equal(isForeignTarget({ format: android, locale: "pl", target, source, lock }), false);
    const neighbour = read('<resources>\n<string name="x">a</string>\n<string name="y">b</string>\n<string name="welcome">c</string>\n</resources>', "values-pl/strings.xml");
    assert.equal(isForeignTarget({ format: android, locale: "pl", target: neighbour, source, lock }), true);
  });
});

test("Android keys and BCP 47 locale names are plain lines of the lock file", () => {
  const hashes = Object.fromEntries(android.allKeys(source.meta).map((key, i) => [key, i.toString(16).padStart(32, "0")]));
  const lock = { version: 1, source: "app/src/main/res/values/strings.xml", hashes, localeHashes: { "pt-BR": hashes, "sr-Latn": hashes, he: hashes } };
  const text = dumpLockYaml(lock);
  assert.ok(!/^quoted/m.test(text), text);
  assert.ok(text.includes("\n  planets.0: ") && text.includes("\n    settings.title: ") && text.includes("\n  sr-Latn:\n"));
  assert.deepEqual(parseLockYaml(text), lock);
  assert.equal(dumpLockYaml(parseLockYaml(text)), text);
  // A qualifier as the name would need a quoted section of its own.
  assert.match(dumpLockYaml({ ...lock, localeHashes: { "b+sr+Latn": hashes } }), /^quotedLocaleHashes:\n {2}"b\+sr\+Latn":$/m);
});

describe("Android placeholders", () => {
  // What translate.mjs asks: null when the translation keeps the placeholders.
  const check = (from, to, context) => android.checkPlaceholders(from, to, context);
  const passes = (from, to, context) => check(from, to, context) === null;
  const context = (key) => ({ key, sourceMeta: source.meta });
  // A source string as a file holds it, checked as the run checks it.
  const inFile = (text, translation, attributes = "") => {
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/'/g, "\\'");
    const { meta, messages } = read(`<resources><string name="k"${attributes}>${escaped}</string></resources>`, "f.xml");
    return check(messages.k, translation, { key: "k", sourceMeta: meta });
  };

  test("printf conversions keep their argument and type; order may change only with numbers", () => {
    const cases = [
      ["%d of %d", "%d sur %d", true],
      ["%d of %d", "%d", false],
      ["%d of %d", "%2$d sur %1$d", true],
      ["%s has %d", "%d hat %s", false],
      ["%s has %d", "%2$d hat %1$s", true],
      ["Hello, %1$s! You have %2$d new messages.", "Du hast %2$d neue Nachrichten, %1$s!", true],
      ["Hello, %1$s! You have %2$d new messages.", "Hallo, %1$s!", false],
      // Numbers dropped, each conversion still getting its argument: aapt2
      // warns, the Android Gradle plugin builds it (--legacy), so it passes.
      ["%1$s of %2$d", "%s von %d", true],
      ["%2$d of %1$s", "%s: %d", true],
      ["%1$s, %2$s and %3$d", "%s, %s und %d", true],
      // Numbers dropped and an argument getting another conversion: refused.
      ["%1$s of %2$d", "%d von %s", false],
      ["%2$d of %1$s", "%d: %s", false],
      ["%1$s of %2$d", "%s von %s", false],
      // A numbered argument may be used once or several times; an unnumbered one is the next argument.
      ["%1$s and %1$s", "%1$s", true],
      ["%1$s and %1$s", "%s und %s", false],
      ["%1$s %2$s", "%1$s %1$s", false],
      ["Hello, %s!", "Hallo, %S!", false],
      ["%s", "%1$s", true],
      ["%1$tY %s", "%s %1$tY", true],
      ["%1$tY", "%1$tm", false],
      ["%<s and %s", "%<s und %s", true],
      // Flags, width and precision are free; Java's , and ( are flags.
      ["%.2f km", "%.1f km", true],
      ["%5d items", "%d Artikel", true],
      ["%,d users", "%d utilisateurs", true],
      ["%(d", "%d", true],
      // %n is a line separator, %% a percent sign; a format string must stay one.
      ["Line%nbreak", "Ligne%nsaut", true],
      ["First%n%s", "Erste %s", false],
      ["100%% secure", "Sécurisé à 100 %%", true],
      ["100%% secure", "Sécurisé à 100 %", false],
      ["%d%% done", "%d % terminé", false],
      ["%d%% done", "Fertig: %d %", false],
      ["%1$s (%2$d%%)", "%1$s (%2$d %)", false],
      ["Save %s now", "Sauvez % s maintenant", false],
      // The percent sign of a source with %% stays, as %% or as a percent
      // sign that is not printf syntax (％, ٪, ﹪).
      ["%d%% off", "%d", false],
      ["%d%% off", "%d de réduction", false],
      ["%s is %d%% done", "%s ist zu %d fertig", false],
      ["100%% secure", "Totalement sécurisé", false],
      ["%d%% off", "%d％オフ", true],
      ["%d%% off", "خصم %d٪", true],
      ["%d%% off", "%d﹪ off", true],
      ["100%% secure", "آمن 100٪", true],
      ["100%% secure", "100％安全", true],
      ["%d%% off", "-%d%%", true],
      ["%d%% off", "%d %% de réduction", true],
      // A stray % of the source stays, as %, %%, ％, ٪ or ﹪; none is added.
      ["Battery %d%", "Batterie %d %", true],
      ["Battery %d%", "Batterie %d %%", true],
      ["Battery %d%", "Batterie %d％", true],
      ["Battery %d%", "Batterie %d", false],
      ["Battery %d", "Batterie %d %", false],
      // A percent written as a word is refused too; the retry usually fixes it.
      ["%d%% off", "%d Prozent Rabatt", false],
      // A translation may add %% where the source has none.
      ["%d percent off", "%d %% de réduction", true],
      // Plain text: a percent sign followed by a space, or one that starts
      // nothing, is text. Its translation may hold any %, but none of the
      // syntax only a format string holds.
      ["100% sure", "100 % sûr", true],
      ["100% sure", "100 % sûr", true],
      ["50% off", "50%-os kedvezmény", true],
      ["50% off", "50%-kal olcsóbb", true],
      ["Up to 50%", "Akár 50%-os", true],
      ["Save 10%", "Takarítson meg 10%-ot", true],
      ["Reduced by 10%", "10%-tal csökkentve", true],
      ["100% guarantee", "100%-Garantie", true],
      ["Discount 10%", "%10dan fazla", true],
      ["Up to 50% off", "%50lik indirim", true],
      ["Up to 50% off", "Bis zu 50%iger Rabatt", true],
      ["Save 50%, 60% or 70%", "Économisez 50 %, 60 % ou 70 %", true],
      ["Save 50%, 60% or 70%", "Spare 50%, 60% oder 70%", true],
      ["Battery at 20%", "Akkumulátor 20%-on", true],
      ["Hello", "Hallo (100 %)", true],
      ["Hello", "Hallo %s", false],
      ["Hello", "Hallo %1$s", false],
      ["Hello", "Hallo %d!", false],
      ["Hello", "Hallo %<s", false],
      ["100% sure", "100 %% sûr", false],
      ["Hello", "Zeile%n", false],
      // {name} placeholders stay, as often as the source has them.
      ["Hi {name}", "Salut {name}", true],
      ["Hi {name}", "Salut {nom}", false],
      ["Hi {name}", "Salut", false],
    ];
    for (const [from, to, expected] of cases) assert.equal(passes(from, to), expected, `${from} → ${to}`);
    // Read from the file: the source's own text, not a copy.
    assert.equal(inFile("50% off", "50%-os kedvezmény"), null);
    assert.equal(inFile("Save 50%, 60% or 70%", "Sparen Sie 50 %, 60 % oder 70 %"), null);
  });

  test("plain text keeps every natural use of %: a generated guard and phrases in fourteen languages", () => {
    // Words after a percent sign, starting with every letter: "100% local",
    // "100 % lokal" (also with a no-break or narrow no-break space), Turkish
    // "%50 indirim", German "50%ige", Hungarian "50%-os", Turkish "%50lik".
    const letters = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const forms = ["100% ", "100 % ", "100 % ", "100 % ", "%50 ", "50%", "50%-", "%50"];
    const refused = [];
    for (const letter of letters) {
      for (const form of forms) {
        const words = form.endsWith("%") || form === "%50" ? [`${letter}abc`] : [`${letter}abc`, `${letter}a`, letter];
        for (const word of words) if (inFile("100% X", form + word) !== null) refused.push(form + word);
      }
    }
    assert.deepEqual(refused, []);
    const phrases = [
      ["100% free", "100% gratis"], ["Up to 50% off", "Hasta un 50% de descuento"], ["100% local", "100% local"], ["100% ready", "100% listo"], // es
      ["100% free", "100% livre"], ["Up to 50% off", "Até 50% de desconto"], ["100% legal", "100% legal"], // pt
      ["100% sure", "100 % sûr"], ["Up to 30% on weekends", "Jusqu'à 30 % le week-end"], ["100% of files", "100 % les fichiers"], ["100% read", "100 % lu"], // fr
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
    for (const [from, to] of phrases) assert.equal(inFile(from, to), null, `${from} → ${to}`);
  });

  test("a mismatch names what each side holds; plain text is not shown as a format string", () => {
    assert.equal(check("%d of %d", "%d"), "source=[%1$d,%2$d] got=[%1$d]");
    assert.equal(check("%1$s of %2$d", "%d von %s"), "source=[%1$s,%2$d] got=[%1$d,%2$s]");
    assert.equal(check("%d%% done", "%d % terminé"), "source=[%1$d,%%] got=[%1$d,%2$te]");
    assert.equal(check("100%% secure", "Sécurisé à 100 %"), "source=[%%] got=[%]");
    assert.equal(check("%d%% off", "%d de réduction"), "source=[%1$d,%%] got=[%1$d] (the translation drops the percent sign)");
    assert.equal(check("Hello", "Hallo %s und %1$d, 100 %%"), "source=[] got=[%s,%1$d,%%] (the source is plain text, not a format string)");
    assert.equal(check(source.messages.styled, "Touchez Enregistrer", context("styled")), "source=[<b>,</b>,<i>,</i>] got=[]");
    assert.equal(check("Hi {name}", "Salut {nom}"), "source=[{name}] got=[{nom}]");
    // As for .strings: "20%off" reads as a %o conversion, so the source counts as a format string; the message says how to get past it.
    assert.equal(check("20%off", "20 % de réduction"), 'source=[%1$o] got=[%1$d] (the source reads as a format string because of "%o" in it; if that % is text, translate this value by hand and record it with --adopt, as the README describes)');
    assert.equal(check("Save %s now", "Sauvez % s maintenant"), 'source=[%1$s] got=[%1$s] (every conversion of the translation has a space after the %, as in "% d", so autoglot reads it as plain text, not a format string: write the conversions as the source does)');
    assert.equal(check("%d%% done", "Fertig %"), "source=[%1$d,%%] got=[%]");
  });

  test("markup: the source string's own elements, as often as it has them, and nested", () => {
    assert.ok(passes(source.messages.styled, "Touchez <b>Enregistrer</b> pour garder <i>vos</i> modifications", context("styled")));
    assert.ok(passes(source.messages.styled, "<i>Vos</i> modifications : touchez <b>Enregistrer</b>", context("styled")));
    assert.ok(!passes(source.messages.styled, "Touchez <b>Enregistrer</b> pour garder vos modifications", context("styled")));
    assert.ok(!passes(source.messages.styled, "Touchez <b>Enregistrer</b> pour <b>garder</b> <i>vos</i> modifications", context("styled")));
    // Out of order or crossed: no file can hold that, so it is retried instead of failing the write.
    assert.equal(check(source.messages.styled, "Touchez </b>Enregistrer<b> pour garder <i>vos</i> modifications", context("styled")),
      "source=[<b>,</b>,<i>,</i>] got=[</b>,<b>,<i>,</i>] (the tags do not nest)");
    assert.ok(!passes(source.messages.styled, "Touchez <b>Enregistrer <i>pour</b> garder</i> vos modifications", context("styled")));
    assert.ok(passes(source.messages.download, 'Télécharger <xliff:g id="size" example="5 MB">%1$s</xliff:g> maintenant', context("download")));
    assert.ok(!passes(source.messages.download, 'Télécharger <xliff:g id="taille" example="5 Mo">%1$s</xliff:g> maintenant', context("download")));
    assert.ok(!passes(source.messages.download, "Télécharger %1$s maintenant", context("download")));
    // A styling tag the source does not have would show as text: refused.
    assert.equal(check(source.messages.welcome, "<i>Bienvenue</i>", context("welcome")), "source=[] got=[<i>,</i>] (tags that are not markup of the source)");
    assert.ok(!passes(source.messages.styled, "Touchez <b>Enregistrer</b> pour <u>garder</u> <i>vos</i> modifications", context("styled")));
    // Styling tags written as text count by name, not by attributes: aapt2 drops the
    // quotes in CDATA (<a href=#>), and Html.fromHtml() reads <a href="#"> the same.
    const cdata = read('<resources><string name="k"><![CDATA[Try changing <a href="#">filters</a>]]></string></resources>', "f.xml");
    assert.equal(cdata.messages.k, "Try changing <a href=#>filters</a>");
    assert.equal(check(cdata.messages.k, 'Verändere die <a href="#">Filter</a>', { key: "k", sourceMeta: cdata.meta }), null);
    assert.notEqual(check(cdata.messages.k, "Verändere die Filter</a>", { key: "k", sourceMeta: cdata.meta }), null);
    // Tags written as text keep their attributes, in any order and quoting, and nest.
    const link = read('<resources><string name="k"><![CDATA[Read our <a href="https://example.com/privacy" title="Privacy">privacy policy</a>.<br/>Thanks, <b>Team</b>]]></string></resources>', "f.xml");
    const linkCheck = (to) => check(link.messages.k, to, { key: "k", sourceMeta: link.meta });
    for (const to of [
      'Lisez notre <a href="https://example.com/privacy" title="Privacy">politique</a>.<br>Merci, <b>L’équipe</b>',
      "Lisez notre <a title='Privacy' href=https://example.com/privacy>politique</a>.<br />Merci, <b>L’équipe</b>",
      "<b>L’équipe</b> : lisez notre <a href=https://example.com/privacy title=Privacy>politique</a>.<br/>Merci",
    ]) assert.equal(linkCheck(to), null, to);
    for (const to of [
      'Lisez notre <a>politique</a>.<br/>Merci, <b>L’équipe</b>',
      'Lisez notre <a href="https://evil.example" title="Privacy">politique</a>.<br/>Merci, <b>L’équipe</b>',
      'Lisez notre <a href="https://example.com/privacy">politique</a>.<br/>Merci, <b>L’équipe</b>',
      'politique</a>… <a href="https://example.com/privacy" title="Privacy">.<br/>Merci, <b>L’équipe</b>',
      'Lisez notre <a href="https://example.com/privacy" title="Privacy">politique</a>.<br/>Merci, </b>L’équipe<b>',
      'Lisez notre <a href="https://example.com/privacy" title="Privacy">politique</a>.Merci, <b>L’équipe</b>',
    ]) assert.notEqual(linkCheck(to), null, to);
    assert.equal(linkCheck("Lisez notre <a>politique</a>.<br/>Merci, <b>L’équipe</b>"),
      'source=[<a href=https://example.com/privacy title=Privacy>,</a>,<br/>,<b>,</b>] got=[<a>,</a>,<br/>,<b>,</b>] (tags that are not markup of the source)');
    assert.equal(linkCheck('Lisez notre <a href="https://example.com/privacy" title="Privacy">politique</a>.<br/>Merci, </b>L’équipe<b>'),
      'source=[<a href=https://example.com/privacy title=Privacy>,</a>,<br/>,<b>,</b>] got=[<a href="https://example.com/privacy" title="Privacy">,</a>,<br/>,</b>,<b>] (the tags do not nest)');
    // An attribute without a name (<a ="…">, or "=" right after a value) is not
    // the source's attribute: the translation is refused and retried, not a crash.
    for (const to of [
      'Lisez notre <a ="https://example.com/privacy" title="Privacy">politique</a>.<br/>Merci, <b>L’équipe</b>',
      'Lisez notre <a href="https://example.com/privacy" title="Privacy" ="x">politique</a>.<br/>Merci, <b>L’équipe</b>',
      'Lisez notre <a href="https://example.com/privacy"="x" title="Privacy">politique</a>.<br/>Merci, <b>L’équipe</b>',
      "Lisez notre <a =>politique</a>.<br/>Merci, <b>L’équipe</b>",
    ]) assert.notEqual(linkCheck(to), null, to);
    assert.equal(linkCheck('Lisez notre <a ="https://example.com/privacy" title="Privacy">politique</a>.<br/>Merci, <b>L’équipe</b>'),
      'source=[<a href=https://example.com/privacy title=Privacy>,</a>,<br/>,<b>,</b>] got=[<a ="https://example.com/privacy" title="Privacy">,</a>,<br/>,<b>,</b>] (tags that are not markup of the source)');
    // Whatever a tag written as text holds, it is compared, never a crash.
    const r = rng(20261208);
    const pieces = [" ", "=", '"', "'", "/", "href", "title", "x", "https://example.com/privacy", "Privacy"];
    for (let n = 0; n < 2000; n++) {
      let attributes = "";
      for (let k = r.int(9); k > 0; k--) attributes += r.pick(pieces);
      const to = `Lisez notre <a${attributes}>politique</a>.<br/>Merci, <b>L’équipe</b>`;
      assert.doesNotThrow(() => linkCheck(to), to);
    }
    // An unquoted value may end in "/": <a href=https://x.org/> is a start tag, as in HTML.
    const url = read('<resources><string name="k"><![CDATA[A product of the <a href=https://wikimediafoundation.org/>Wikimedia Foundation</a><br/>]]></string></resources>', "f.xml");
    assert.equal(check(url.messages.k, 'Ein Produkt der <a href="https://wikimediafoundation.org/">Wikimedia Foundation</a><br />', { key: "k", sourceMeta: url.meta }), null);
    assert.equal(check(url.messages.k, 'Ein Produkt der <a href="https://wikimediafoundation.org/">Wikimedia Foundation</a><br>', { key: "k", sourceMeta: url.meta }), null);
    assert.notEqual(check(url.messages.k, 'Ein Produkt der <a href="https://wikimediafoundation.org/">Wikimedia Foundation</a>', { key: "k", sourceMeta: url.meta }), null);
    // Text that only looks like markup is text: "Terms & Conditions <v2>", "Press <Ctrl>+S".
    assert.ok(passes(source.messages.entities, "Conditions générales <v3>", context("entities")));
    assert.equal(inFile("Press <Ctrl>+S", "Drücke <Strg>+S"), null);
    // HTML in CDATA is text to aapt2 (for Html.fromHtml): not markup, but its styling tags must stay.
    assert.ok(passes(source.messages.cdata, "<b>Gras</b> et <i>%1$s</i>", context("cdata")));
    assert.ok(!passes(source.messages.cdata, "Gras et <i>%1$s</i>", context("cdata")));
    // Without the source's markup (no key), anything that looks like a tag counts.
    assert.ok(!passes("Welcome", "<b>Bienvenue</b>"));
  });

  test("formatted=\"false\": a source with a conversion is checked as a format string, any other as plain text", () => {
    const nf = ' formatted="false"';
    const cases = [
      // Several unnumbered placeholders, for which aapt2 suggests formatted="false":
      // each gets the next argument, and numbers may reorder them, as in any format string.
      ["%s invited %s", "%s hat %s eingeladen", true],
      ["%s invited %s", "%2$sを%1$sが招待しました", true],
      ["%s invited %s", "%1$s hat %2$s eingeladen", true],
      ["%s invited %s", "%s a invité %s", true],
      ["%s invited %s", "%s hat eingeladen", false],
      ["%s invited %s", "%1$s hat %1$s eingeladen", false],
      ["%1$s invited %2$s", "%2$sを%1$sが招待しました", true],
      ["%1$s invited %2$s", "%s hat %s eingeladen", true],
      ["%1$s invited %2$s", "%1$s hat %1$s eingeladen", false],
      ["%d of %s", "%2$s : %1$d", true],
      ["%d of %s", "%s von %d", false],
      ["Hello %s", "Hallo %1$s", true],
      ["Hello %s", "Hallo %d", false],
      ["Version %s released %s", "Version %1$s veröffentlicht am %2$s", true],
      // Its % signs count as in any format string: "% g" would take an argument.
      ["%s saved %s%%", "%s hat %s %% gespart", true],
      ["%s saved %s%%", "%s hat %s % gespart", false],
      ["50% off for %s users", "50%-os kedvezmény %s felhasználónak", true],
      ["50% off for %s users", "50 % Rabatt", false],
      // No conversion: plain text, whose %% (shown as written) may stay.
      ["Save 50%% now", "Spare jetzt 50%%", true],
      ["Save 50%% now", "Spare jetzt 50 %", true],
      ["100% sure", "100 % sûr", true],
      ["100% sure", "100 %% sûr", false],
      ["100% sure", "%s sûr", false],
    ];
    for (const [from, to, expected] of cases) assert.equal(inFile(from, to, nf) === null, expected, `${from} → ${to}`);
    // The same strings without formatted="false": the same format-string rule.
    assert.equal(inFile("%s invited %s", "%2$sを%1$sが招待しました"), null);
    assert.equal(inFile("%d of %s", "%2$s : %1$d"), null);
    assert.notEqual(inFile("Save 50%% now", "Spare jetzt 50 %"), null);
  });

  test("the system prompt names the syntax and asks for plain text without Android escapes", () => {
    assert.match(android.promptHint, /^ These are Android string resources\./);
    assert.match(android.promptHint, /without Android's backslash escapes/);
    // A changed link target is refused (checkMarkup): the model is told not to localize it.
    assert.match(android.promptHint, / Keep every link target \(an href value\) and every URL exactly as the source writes it, also where a page in the target language exists\./);
  });
});

describe("Android locale qualifiers", () => {
  test("a directory is a locale only when its qualifier is exactly one, as AOSP reads it", () => {
    const table = {
      de: "de", fr: "fr", fil: "fil", "pt-rBR": "pt-BR", "zh-rTW": "zh-TW", "en-rGB": "en-GB", "PT-RBR": "pt-BR", "De": "de",
      "b+sr+Latn": "sr-Latn", "b+es+419": "es-419", "b+zh+Hant+TW": "zh-Hant-TW", "b+de": "de", "b+fil": "fil", "B+SR+LATN": "sr-Latn", "b+pt+BR": "pt-BR",
      iw: "he", in: "id", ji: "yi", "iw-rIL": "he-IL", "b+iw": "he", he: "he", id: "id", yi: "yi", tl: "tl", no: "no",
      car: null, night: null, land: null, port: null, v21: null, ldrtl: null, sw600dp: null, mcc310: null, "mcc310-de": null, notnight: null, television: null,
      "de-land": null, "de-rDE-v21": null, "pt-BR": null, "en-r419": null, "en-rUSA": null, "car-rUS": null, "b+sr+Latn-night": null, "de-b+sr": null,
      "b+ca+ES+valencia": null, "b+de+1996": null, "b+en+US+GB": null, "b+english": null, "b+": null, "": null, "r": null, "e": null, "deu1": null,
    };
    for (const [qualifier, locale] of Object.entries(table)) assert.equal(qualifierLocale(qualifier), locale, qualifier);
  });

  test("a new directory gets the short form when there is one, and the old code for he, id and yi", () => {
    const table = {
      de: "de", "pt-BR": "pt-rBR", pt_br: "pt-rBR", "PT-br": "pt-rBR", "zh-TW": "zh-rTW", fil: "fil", "sr-Latn": "b+sr+Latn", "sr-Latn-RS": "b+sr+Latn+RS",
      "es-419": "b+es+419", "zh-Hant-TW": "b+zh+Hant+TW", he: "iw", "he-IL": "iw-rIL", id: "in", yi: "ji", iw: "iw", car: "b+car", "yi-Hebr": "b+ji+Hebr",
      english: null, "de-1996": null, "en-US-posix": null, "": null, "pt-rBR": null,
    };
    for (const [locale, qualifier] of Object.entries(table)) assert.equal(localeQualifier(locale), qualifier, locale);
  });

  test("names round-trip through the directory spelling", () => {
    for (const name of ["de", "pt-BR", "pt_BR", "sr-Latn", "sr-Latn-RS", "es-419", "zh-Hant-TW", "zh-Hans", "he", "iw", "he-IL", "id", "in", "yi", "ji", "fil", "car", "en-GB", "nb", "no"]) {
      assert.equal(qualifierLocale(localeQualifier(name)), canonicalLocale(name), name);
    }
  });

  test("one locale can have several spellings", () => {
    assert.equal(canonicalLocale("pt_br"), "pt-BR");
    assert.equal(canonicalLocale("ZH-hant-tw"), "zh-Hant-TW");
    assert.equal(canonicalLocale("iw"), "he");
    assert.equal(canonicalLocale("pt-rBR"), null);
    for (const [a, b] of [["he", "iw"], ["iw", "b+he"], ["pt-BR", "pt-rBR"], ["pt_BR", "b+pt+BR"], ["id", "in"], ["sr-Latn", "b+sr+Latn"], ["de", "DE"]]) {
      assert.ok(sameAndroidLocale(a, b), `${a} = ${b}`);
    }
    for (const [a, b] of [["he", "yi"], ["pt-BR", "pt"], ["sr-Latn", "sr"], ["night", "night"], ["car", "b+de"]]) {
      assert.ok(!sameAndroidLocale(a, b), `${a} != ${b}`);
    }
  });
});
