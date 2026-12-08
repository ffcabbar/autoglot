// Plural groups (bin/plurals.mjs): the message autoglot sends for a group,
// its reader, the categories of a language and the check of a reply. The
// Android side is in android.test.mjs and android-cli.test.mjs.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { android } from "../bin/formats/android.mjs";
import { dumpLockYaml, hash, parseLockYaml } from "../bin/helpers.mjs";
import { CATEGORIES, checkPluralReply, hasPluralRules, joinPlural, lackingNote, missingCategories, noPluralRulesMessage, pluralCategories, pluralHint, pluralRulesComplete, readPlural, singleNumberCategories } from "../bin/plurals.mjs";

describe("the plural message of a group", () => {
  test("is written in one fixed form, whose md5 is the group's lock hash", () => {
    const message = joinPlural([["other", "%d days"], ["one", "%d day"]]);
    assert.equal(message, "{count, plural, one {%d day} other {%d days}}");
    assert.equal(hash(message), "b60805cee2f7f0a383506d533b0e3681");
    // Every category, in CLDR order, the text as it is: apostrophes, #, markup and {name} included.
    assert.equal(joinPlural(CATEGORIES.slice().reverse().map((category) => [category, `${category} l'#<b>{name}</b>`])),
      "{count, plural, zero {zero l'#<b>{name}</b>} one {one l'#<b>{name}</b>} two {two l'#<b>{name}</b>} few {few l'#<b>{name}</b>} many {many l'#<b>{name}</b>} other {other l'#<b>{name}</b>}}");
    assert.equal(joinPlural([["other", ""]]), "{count, plural, other {}}");
    assert.throws(() => joinPlural([["other", "a { b"]]), /the other form has \{ or \} that do not pair up/);
    assert.throws(() => joinPlural([["several", "x"]]), /unknown plural category "several"/);
    assert.throws(() => joinPlural([["one", "x"], ["one", "y"]]), /plural category one twice/);
  });

  test("is read back exactly, with the white space ICU allows between its parts", () => {
    const branches = [["one", " %d <b>item</b> {name} "], ["few", "a\n{x}\tb"], ["other", ""]];
    assert.deepEqual(readPlural(joinPlural(branches)), { branches });
    for (const text of [
      "{count,plural,one{%d day}other{%d days}}",
      "  {count , plural ,\n  other {%d days}\n  one {%d day}\n}\n",
      "{\tcount,\tplural,\tone {%d day} other {%d days}\t}",
    ]) assert.deepEqual(readPlural(text), { branches: [["one", "%d day"], ["other", "%d days"]] }, text);
  });

  test("anything else is refused with the reason", () => {
    const cases = [
      ["%d items", "it is not a plural message {count, plural, …}"],
      ["{count}", "it is not a plural message {count, plural, …}"],
      ["{count, select, a {x} other {y}}", "it is a select message, not {count, plural, …}"],
      ["{count, selectordinal, one {x} other {y}}", "it is a selectordinal message, not {count, plural, …}"],
      ["{n, plural, one {x} other {y}}", 'its argument is "n", not count'],
      ["{Anzahl, plural, other {y}}", 'its argument is "Anzahl", not count'],
      ["{count, plural, =0 {none} other {y}}", "it has an explicit =0 case: write one branch per category (zero, one, two, few, many, other) and nothing else"],
      ["{count, plural, offset:1 other {y}}", "it has an offset:, which these messages do not use"],
      ["{count, plural, several {x} other {y}}", 'it has "several", which is not a plural category (zero, one, two, few, many, other)'],
      ["{count, plural, one {x} one {y}}", "it has the one branch twice"],
      ["{count, plural, one x}", "its one branch has no {…}"],
      ["{count, plural, one {x {y}", "the { or } in its one branch do not pair up"],
      ["{count, plural, one {x {y} other {z}}", "it ends before its last }"],
      ["{count, plural, one {x}", "it ends before its last }"],
      ["{count, plural, }", "it has no branches"],
      ["{count, plural, one {x}} more", "it has text after the plural message"],
      ["prefix {count, plural, one {x}}", "it is not a plural message {count, plural, …}"],
      ["{count, plural, one {x}}}", "it has text after the plural message"],
    ];
    for (const [text, error] of cases) assert.deepEqual(readPlural(text), { error }, text);
  });
});

describe("the categories of a language", () => {
  test("come from this Node's CLDR, always in the order zero, one, two, few, many, other", () => {
    // These have been the same from CLDR 42 (Node 20.0.0) to CLDR 48; only
    // the order Intl lists them in changed (Node 20 and 22: few, many, one, ...).
    const expected = {
      en: ["one", "other"], de: ["one", "other"], ja: ["other"], zh: ["other"], pl: ["one", "few", "many", "other"], ru: ["one", "few", "many", "other"],
      ar: ["zero", "one", "two", "few", "many", "other"], cy: ["zero", "one", "two", "few", "many", "other"], he: ["one", "two", "other"], iw: ["one", "two", "other"],
      fr: ["one", "many", "other"], "pt-BR": ["one", "many", "other"], pt_BR: ["one", "many", "other"], "sr-Latn": ["one", "few", "other"], lv: ["zero", "one", "other"], sl: ["one", "two", "few", "other"],
    };
    for (const [locale, categories] of Object.entries(expected)) assert.deepEqual(pluralCategories(locale), categories, locale);
  });

  test("are other alone, never the machine's own, for a language this Node has no rules for", () => {
    // Intl.PluralRules would fall back to the default locale (en-US) for
    // these; Android's ICU gives such a language its root rules: other.
    for (const locale of ["tlh", "xx", "car", "not a locale"]) {
      assert.equal(hasPluralRules(locale), false, locale);
      assert.deepEqual(pluralCategories(locale), ["other"], locale);
    }
    assert.equal(hasPluralRules("pl"), true);
    // This Node.js has plural rules at all (an official build, full ICU).
    assert.equal(pluralRulesComplete(), true);
    assert.match(noPluralRulesMessage(), /^This Node\.js has no plural rules \(built with small-icu or without Intl: Intl\.PluralRules does not know German, French and Polish\), so plural groups cannot be given the forms each language needs\. Nothing was sent or written\. Use an official Node\.js build, which has full ICU \(Node [^,]+, CLDR [^)]+\)\.$/);
    assert.deepEqual([...singleNumberCategories("xx")], []);
  });

  test("a form may write its number as a word only when it stands for that one number", () => {
    const singles = { pl: ["one"], ar: ["zero", "one", "two"], he: ["one", "two"], cy: ["zero", "one", "two", "few", "many"], de: ["one"], ru: [], fr: [], sl: [], lv: [], ja: [] };
    for (const [locale, categories] of Object.entries(singles)) assert.deepEqual([...singleNumberCategories(locale)].sort(), categories.sort(), locale);
  });

  test("the prompt line names them, overrides the base prompt's \"verbatim\", and states which branches may write the number as a word", () => {
    assert.equal(pluralHint("Polish", ["one", "few", "many", "other"], new Set(["one"])), ' Some values are plural messages, {count, plural, …} with one branch per plural category: translate each one into a plural message for Polish with exactly one branch for each of these categories, in this order: one, few, many, other. This replaces the source\'s categories: add the ones it lacks and leave out any other, never an explicit =0 or =1. Keep "{count, plural," and the category names as they are. In Polish only one stands for a single number: that branch may write the number as a word instead of its placeholder (the count\'s placeholder, or the source\'s only placeholder), but keeps the markup and every other placeholder of the source\'s other branch. Every other branch keeps every placeholder and all the markup of the source\'s other branch, even where the source\'s own form of that category writes the number as a word or a digit, or leaves it out. Inside a branch, # and apostrophes are plain text: write the number with the source\'s placeholder, never as # or {count}, and never double an apostrophe.');
    // The rule the reply check applies, from this Node's CLDR, per language.
    const rule = (language, locale) => pluralHint(language, pluralCategories(locale), singleNumberCategories(locale)).match(/ Keep "\{count, plural," and the category names as they are\.(.*?) Inside a branch/)[1];
    assert.equal(rule("French", "fr"), " In French no branch stands for a single number: every branch keeps every placeholder and all the markup of the source's other branch, even where the source's own form of that category writes the number as a word or a digit, or leaves it out.");
    assert.equal(rule("Russian", "ru"), " In Russian no branch stands for a single number: every branch keeps every placeholder and all the markup of the source's other branch, even where the source's own form of that category writes the number as a word or a digit, or leaves it out.");
    assert.equal(rule("Arabic", "ar"), " In Arabic only zero, one and two each stand for a single number: those branches may write the number as a word instead of its placeholder (the count's placeholder, or the source's only placeholder), but keep the markup and every other placeholder of the source's other branch. Every other branch keeps every placeholder and all the markup of the source's other branch, even where the source's own form of that category writes the number as a word or a digit, or leaves it out.");
    assert.match(rule("Hebrew", "he"), /^ In Hebrew only one and two each stand for a single number: those branches may/);
  });

  test("a group without every category of its language is named in one line", () => {
    assert.deepEqual(missingCategories("{count, plural, one {a} other {b}}", ["one", "few", "many", "other"]), ["few", "many"]);
    assert.deepEqual(missingCategories("{count, plural, zero {a} one {a} few {a} many {a} other {b}}", ["one", "few", "many", "other"]), []);
    assert.deepEqual(missingCategories("not a plural", ["other"]), []);
    assert.equal(lackingNote([]), "");
    const tail = /\. A group is translated again only when its source text changes; to have one translated now, delete it from its file\. Categories from Node [^,]+, CLDR [^.]+\.\d+\.$/;
    assert.match(lackingNote([{ label: "pl", key: "plurals/a", missing: ["few", "many"] }]), /^1 plural group without every category its language uses, kept as written: pl plurals\/a \(few, many\)\. /);
    const two = lackingNote([{ label: "pl", key: "plurals/a", missing: ["few", "many"] }, { label: "ru", key: "plurals/b", missing: ["many"] }]);
    assert.match(two, /^2 plural groups without every category their language uses, kept as written: pl plurals\/a \(few, many\); ru plurals\/b \(many\)\. /);
    assert.match(two, tail);
  });

  test("the line stays short however many groups lack categories (the Action posts the summary as a comment)", () => {
    // Signal after --adopt: 21 locales, 1,152 groups; before, 76,051 characters.
    const found = [];
    for (let l = 0; l < 21; l++) for (let g = 0; g < 55; g++) found.push({ label: `l${l}`, key: `plurals/RemoteBackupsSettingsFragment__backup_frequency_${g}`, missing: ["few", "many"] });
    const note = lackingNote(found);
    assert.ok(note.length < 1200, `${note.length} characters`);
    assert.match(note, /^1155 plural groups without every category their language uses, kept as written: l0 plurals\/RemoteBackupsSettingsFragment__backup_frequency_0 \(few, many\), plurals\/RemoteBackupsSettingsFragment__backup_frequency_1 \(few, many\) and 53 more; l1 /);
    assert.match(note, /; l4 [^;]+ and 53 more; 880 more in 16 more locales\. A group is translated again/);
    // Few enough are all named.
    assert.match(lackingNote(found.filter(({ label }) => label === "l0").slice(0, 2)), /: l0 plurals\/\S+ \(few, many\) and plurals\/\S+ \(few, many\)\. /);
  });
});

describe("a reply for a plural group", () => {
  // Android's own check, as translate.mjs asks it for each branch.
  const source = android.parse(`<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
<plurals name="items"><item quantity="one">%d item</item><item quantity="other">%d items</item></plurals>
<plurals name="word"><item quantity="one">One <b>item</b></item><item quantity="other"><b>%d</b> items</item></plurals>
<plurals name="who"><item quantity="one">%1$s has %2$d item</item><item quantity="other">%1$s has %2$d items</item></plurals>
<plurals name="lines"><item quantity="one">%d item\\nleft</item><item quantity="other">%d items\\nleft</item></plurals>
<plurals name="hash"><item quantity="other">Issue #%d</item></plurals>
<plurals name="subs"><item quantity="one">%s subscriber</item><item quantity="other">%s subscribers</item></plurals>
</resources>`, { file: "values/strings.xml" });
  const reply = (name, locale, value) => checkPluralReply(source.messages[`plurals/${name}`], value, {
    categories: pluralCategories(locale), single: singleNumberCategories(locale),
    check: (from, to, extra) => android.checkPlaceholders(from, to, { key: `plurals/${name}`, sourceMeta: source.meta, ...extra }),
  });
  const ok = (name, locale, value, written = value) => assert.deepEqual(reply(name, locale, value), { value: written }, value);
  const refused = (name, locale, value, problem) => assert.deepEqual(reply(name, locale, value), { problem }, value);

  test("has exactly the target's categories, and is written back in the message's own form", () => {
    ok("items", "pl", "{count, plural, one {%d element} few {%d elementy} many {%d elementów} other {%d elementu}}");
    ok("items", "ja", "{count,plural,other{%d 個}}", "{count, plural, other {%d 個}}");
    ok("items", "ar", "{count, plural, other {%d عنصر} zero {لا عناصر} one {عنصر واحد} two {عنصران} few {%d عناصر} many {%d عنصرًا}}",
      "{count, plural, zero {لا عناصر} one {عنصر واحد} two {عنصران} few {%d عناصر} many {%d عنصرًا} other {%d عنصر}}");
    refused("items", "pl", "{count, plural, one {%d element} other {%d elementu}}", { kind: "categories", detail: "expected one, few, many, other, got one, other" });
    // Android also reads zero and two for any language, but uses only the
    // language's own: an extra category is refused, never written.
    refused("items", "de", "{count, plural, zero {Keine} one {%d Element} other {%d Elemente}}", { kind: "categories", detail: "expected one, other, got zero, one, other" });
    refused("items", "ja", "{count, plural, =0 {なし} other {%d 個}}", { kind: "unreadable", detail: "it has an explicit =0 case: write one branch per category (zero, one, two, few, many, other) and nothing else" });
    refused("items", "de", "%d Elemente", { kind: "unreadable", detail: "it is not a plural message {count, plural, …}" });
  });

  test("keeps the source's placeholders in each branch; a form for one number may write it as a word", () => {
    ok("items", "pl", "{count, plural, one {jeden element} few {%d elementy} many {%d elementów} other {%d elementu}}");
    ok("items", "ar", "{count, plural, zero {لا عناصر} one {عنصر واحد} two {عنصران} few {%d عناصر} many {%d عنصرًا} other {%d عنصر}}");
    // Russian one is 1, 21, 31, ...; French one is 0 and 1: the number stays.
    refused("items", "ru", "{count, plural, one {один элемент} few {%d элемента} many {%d элементов} other {%d элемента}}", { kind: "placeholder", category: "one", detail: "source=[%1$d] got=[]" });
    refused("items", "fr", "{count, plural, one {un élément} many {%d d'éléments} other {%d éléments}}", { kind: "placeholder", category: "one", detail: "source=[%1$d] got=[]" });
    refused("items", "pl", "{count, plural, one {%d element} few {%s elementy} many {%d elementów} other {%d elementu}}", { kind: "placeholder", category: "few", detail: "source=[%1$d] got=[%1$s]" });
    // For one number the number may go, nothing else: not the name, and nothing may change.
    ok("who", "pl", "{count, plural, one {%1$s ma jeden element} few {%1$s ma %2$d elementy} many {%1$s ma %2$d elementów} other {%1$s ma %2$d elementu}}");
    refused("who", "pl", "{count, plural, one {Jeden element} few {%1$s ma %2$d elementy} many {%1$s ma %2$d elementów} other {%1$s ma %2$d elementu}}", { kind: "placeholder", category: "one", detail: "source=[%1$s,%2$d] got=[]" });
    // The source's only conversion is the count, whatever its type (NewPipe
    // passes numbers formatted for the language as %s): a form for one number may drop it.
    ok("subs", "ar", "{count, plural, zero {لا مشتركون} one {مشترك واحد} two {مشتركان} few {%s مشتركين} many {%s مشتركًا} other {%s مشترك}}");
    ok("subs", "pl", "{count, plural, one {Jeden subskrybent} few {%s subskrybentów} many {%s subskrybentów} other {%s subskrybenta}}");
    // Not where the category stands for several numbers.
    refused("subs", "ru", "{count, plural, one {Один подписчик} few {%s подписчика} many {%s подписчиков} other {%s подписчика}}", { kind: "placeholder", category: "one", detail: "source=[%1$s] got=[]" });
    refused("who", "pl", "{count, plural, one {%d ma jeden element} few {%1$s ma %2$d elementy} many {%1$s ma %2$d elementów} other {%1$s ma %2$d elementu}}", { kind: "placeholder", category: "one", detail: "source=[%1$s,%2$d] got=[%1$d]" });
    // Markup is the group's: a form for one number may follow the source's own form of that kind.
    ok("word", "pl", "{count, plural, one {Jeden <b>element</b>} few {<b>%d</b> elementy} many {<b>%d</b> elementów} other {<b>%d</b> elementu}}");
    refused("word", "pl", "{count, plural, one {Jeden element} few {<b>%d</b> elementy} many {<b>%d</b> elementów} other {<b>%d</b> elementu}}", { kind: "placeholder", category: "one", detail: "source=[<b>,</b>] got=[]" });
  });

  test("refuses ICU habits the writer would keep as text: # for the number, doubled apostrophes, nested syntax", () => {
    refused("items", "pl", "{count, plural, one {# element} few {# elementy} many {# elementów} other {# elementu}}", { kind: "unreadable", category: "one", detail: "its one branch holds #, which is plain text in these messages: write the number as the source does" });
    refused("items", "fr", "{count, plural, one {%d élément} many {%d d''éléments} other {%d éléments}}", { kind: "unreadable", category: "many", detail: "its many branch doubles an apostrophe, which is plain text in these messages" });
    refused("items", "de", "{count, plural, one {%d {gender, select, other {x}}} other {%d Elemente}}", { kind: "unreadable", category: "one", detail: "its one branch holds { or } that are not a {name} placeholder of the source" });
    // A # the source has is text like any other.
    ok("hash", "de", "{count, plural, one {Ticket #%d} other {Ticket #%d}}");
  });

  test("checks empty text and line breaks branch by branch", () => {
    refused("items", "de", "{count, plural, one {%d Element} other { }}", { kind: "placeholder", category: "other", detail: "source=[%1$d] got=[]" });
    assert.deepEqual(checkPluralReply("{count, plural, one {One item} other {Items}}", "{count, plural, one {Ein Element} other {}}", { categories: ["one", "other"], single: new Set(["one"]), check: () => null }), { problem: { kind: "empty", category: "other", detail: "" } });
    assert.deepEqual(checkPluralReply("{count, plural, one {One item} other {Items}}", "{count, plural, one {Ein Element} other {}}", { categories: ["one", "other"], single: new Set(), check: () => null, allowEmpty: true }), { value: "{count, plural, one {Ein Element} other {}}" });
    // Four Polish branches of a two-branch source with a line break: each keeps one.
    ok("lines", "pl", "{count, plural, one {%d element\nzostał} few {%d elementy\nzostały} many {%d elementów\nzostało} other {%d elementu\nzostało}}");
    refused("lines", "pl", "{count, plural, one {%d element\nzostał} few {%d elementy zostały} many {%d elementów\nzostało} other {%d elementu\nzostało}}", { kind: "newline", category: "few", detail: "" });
  });
});

test("plural group keys round-trip through the lock file byte for byte, as plain lines where a plain line can hold them", () => {
  const names = ["items", "a.b", "a-b", "__proto__", "constructor", "#hash", " lead", "trail ", "a: b", "ends:", "x: 0123456789abcdef0123456789abcdef", "\"quoted\"", "'single'", "ü_ñ", "日本", "&amp;", "a\tb", "-dash", "?q", "!bang", "*star", "|pipe", ">gt", " nbsp", "​zwsp", "﻿bom", "a\nb", "a\rb", "a b", "\ud800lone"];
  const hashes = Object.fromEntries(names.map((name, i) => [`plurals/${name}`, i.toString(16).padStart(32, "0")]));
  const lock = { version: 1, source: "app/src/main/res/values/strings.xml", hashes, localeHashes: { pl: hashes, "pt-BR": { "plurals/a.b": null } } };
  const text = dumpLockYaml(lock);
  const back = parseLockYaml(text);
  assert.deepEqual(back, lock);
  assert.equal(dumpLockYaml(back), text);
  // The prefix keeps keys plain that would not be on their own (#hash, __proto__):
  // only line breaks and lone surrogates need the quoted section.
  const quoted = text.slice(text.indexOf("quotedHashes:"), text.indexOf("localeHashes:"));
  assert.deepEqual(quoted.trim().split("\n").slice(1).map((line) => JSON.parse(line.trim().replace(/: [0-9a-f]{32}$/, ""))), ["plurals/a\nb", "plurals/a\rb", "plurals/a b", "plurals/\ud800lone"]);
  for (const name of ["#hash", "__proto__", " lead", "a: b", " nbsp"]) assert.ok(text.includes(`\n  plurals/${name}: `), name);
});
