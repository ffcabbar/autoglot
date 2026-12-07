// Compares autoglot's Android reader and writer with the real aapt2.
//
//   node .github/scripts/aapt2-check.mjs [<work directory>]
//
// Finds aapt2 and android.jar in the Android SDK ($AAPT2 and $ANDROID_JAR,
// or under $ANDROID_HOME or $ANDROID_SDK_ROOT the newest build-tools and the
// newest stable platform: platforms/android-<N> or android-<N>.<M>, never a
// beta, preview or extension; $ANDROID_PLATFORM names one, as android-36),
// then:
//   1. compiles a source file of hostile strings, and files autoglot's
//      writer produces (new text of every kind next to markup, plural
//      groups written in the categories of Polish, Arabic, Japanese and
//      French, a target rebuilt around kept bytes and <plurals>), and checks
//      that aapt2 compiles each string to exactly what autoglot's reader says
//      it is: text, spans, references, array items and plural items, and
//      nothing that autoglot does not read;
//   2. checks that every directory qualifier the codec reads as a locale is
//      exactly that locale for aapt2, and every other one is not;
//   3. checks that what the reader refuses as aapt2 would is refused by
//      aapt2 too, that aapt2 refuses a "/" in a resource name (so a plural
//      group's key, plurals/<name>, is no other resource's), and prints what
//      aapt2 accepts but autoglot refuses.
// Exits 1 on any mismatch. Needs no network.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { android } from "../../bin/formats/android.mjs";
import { qualifierLocale } from "../../bin/formats/android-locale.mjs";
import { mergeOrdered } from "../../bin/helpers.mjs";
import { joinPlural, pluralCategories, readPlural } from "../../bin/plurals.mjs";
import { ADVERSARIAL, rng } from "../../tests/fixtures/seeded.mjs";

// --- the SDK ----------------------------------------------------------------
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const newest = (dir, pick) => (existsSync(dir) ? readdirSync(dir).filter(pick).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).pop() : undefined);
const AAPT2 = process.env.AAPT2 || (sdk && join(sdk, "build-tools", newest(join(sdk, "build-tools"), (name) => existsSync(join(sdk, "build-tools", name, "aapt2"))) ?? "", "aapt2"));
// A stable platform: "android-36" or "android-36.1", not "android-37.2-beta3",
// "android-Baklava" or "android-36-ext19". Ordered by number.
const STABLE = /^android-(\d+)(?:\.(\d+))?$/;
const platforms = sdk && existsSync(join(sdk, "platforms")) ? readdirSync(join(sdk, "platforms")).sort() : [];
const stable = platforms.filter((name) => STABLE.test(name) && existsSync(join(sdk, "platforms", name, "android.jar")))
  .sort((a, b) => { const [, x, y = "0"] = STABLE.exec(a); const [, u, v = "0"] = STABLE.exec(b); return Number(x) - Number(u) || Number(y) - Number(v); });
const wanted = process.env.ANDROID_PLATFORM;
if (wanted && !stable.includes(wanted)) {
  console.error(`ANDROID_PLATFORM=${wanted}: no stable platform of that name with an android.jar under ${sdk}/platforms (there: ${platforms.join(", ") || "none"}).`);
  process.exit(2);
}
const platform = wanted || stable[stable.length - 1];
const ANDROID_JAR = process.env.ANDROID_JAR || (sdk && platform && join(sdk, "platforms", platform, "android.jar"));
if (!AAPT2 || !existsSync(AAPT2) || !ANDROID_JAR || !existsSync(ANDROID_JAR)) {
  console.error("aapt2 or android.jar not found: set ANDROID_HOME, or AAPT2 and ANDROID_JAR.");
  process.exit(2);
}
const version = spawnSync(AAPT2, ["version"], { encoding: "utf8" });
console.log(`aapt2: ${AAPT2}\n${(version.stdout + version.stderr).trim()}\nandroid.jar: ${ANDROID_JAR}\nplatforms on this machine: ${platforms.join(", ") || "none"}`);

const work = process.argv[2] || mkdtempSync(join(tmpdir(), "aapt2-check-"));
mkdirSync(work, { recursive: true });
let failures = 0;
const fail = (message) => {
  failures++;
  console.log(`MISMATCH ${message}`);
};

// --- aapt2 -------------------------------------------------------------------
const MANIFEST = '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.autoglot.check"/>\n';
let runs = 0;
// Compiles a res directory ({ "values/strings.xml": text, ... }) and links
// it. Returns { ok, log, table } with `table` the decoded resources.pb.
// `legacy` passes --legacy, which only turns "multiple substitutions
// specified in non-positional format" into a warning: random text has them.
function aapt2(files, { legacy = false } = {}) {
  const dir = join(work, `run-${++runs}`);
  rmSync(dir, { recursive: true, force: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, "res", path, ".."), { recursive: true });
    writeFileSync(join(dir, "res", path), text);
  }
  writeFileSync(join(dir, "AndroidManifest.xml"), MANIFEST);
  const compile = spawnSync(AAPT2, ["compile", ...(legacy ? ["--legacy"] : []), "--dir", join(dir, "res"), "-o", join(dir, "compiled.zip")], { encoding: "utf8" });
  if (compile.status !== 0) return { ok: false, log: compile.stdout + compile.stderr, dir };
  mkdirSync(join(dir, "out"));
  const link = spawnSync(AAPT2, ["link", "--proto-format", "--output-to-dir", "-o", join(dir, "out"), "-I", ANDROID_JAR, "--manifest", join(dir, "AndroidManifest.xml"), join(dir, "compiled.zip")], { encoding: "utf8" });
  if (link.status !== 0) return { ok: false, log: link.stdout + link.stderr, dir };
  return { ok: true, log: compile.stderr + link.stderr, dir, table: readTable(readFileSync(join(dir, "out", "resources.pb"))) };
}

// --- a protocol buffer reader, for frameworks/base/tools/aapt2/Resources.proto
function fields(buffer) {
  const out = [];
  let i = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = buffer[i++];
      value |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value;
    }
  };
  while (i < buffer.length) {
    const key = Number(varint());
    const [field, wire] = [key >> 3, key & 7];
    if (wire === 0) out.push([field, varint()]);
    else if (wire === 2) {
      const length = Number(varint());
      out.push([field, buffer.subarray(i, i + length)]);
      i += length;
    } else if (wire === 1 || wire === 5) {
      out.push([field, buffer.subarray(i, i + (wire === 1 ? 8 : 4))]);
      i += wire === 1 ? 8 : 4;
    } else throw new Error(`protocol buffer wire type ${wire}`);
  }
  return out;
}
const all = (message, field) => message.filter(([number]) => number === field).map(([, value]) => value);
const one = (message, field) => all(message, field)[0];
const text = (buffer) => (buffer ? Buffer.from(buffer).toString("utf8") : "");

// Item: ref 1, str 2 { value 1 }, raw_str 3, styled_str 4 { value 1, span 2
// { tag 1, first_char 2, last_char 3 } }, prim 7.
function readItem(buffer) {
  const item = fields(buffer);
  if (one(item, 1) !== undefined) return { kind: "reference" };
  if (one(item, 7) !== undefined) return { kind: "reference" };
  if (one(item, 2) !== undefined) return { kind: "string", text: text(one(fields(one(item, 2)), 1)), spans: [] };
  if (one(item, 4) !== undefined) {
    const styled = fields(one(item, 4));
    return {
      kind: "string", text: text(one(styled, 1)),
      spans: all(styled, 2).map((span) => {
        const s = fields(span);
        return { tag: text(one(s, 1)), first: Number(one(s, 2) ?? 0n), last: Number(one(s, 3) ?? 0n) };
      }),
    };
  }
  return { kind: `other item ${item.map(([n]) => n).join(",")}` };
}
const ARITY = ["zero", "one", "two", "few", "many", "other"];
// ResourceTable { package 2 { type 3 { name 2, entry 3 { name 2,
// config_value 6 { config 1 { locale 3, ... }, value 2 { item 4,
// compound_value 5 { array 4 { element 1 { item 3 } }, plural 5 { entry 1
// { arity 3, item 4 } } } } } } } } }
function readTable(buffer) {
  const out = [];
  for (const pkg of all(fields(buffer), 2)) {
    for (const typeBuffer of all(fields(pkg), 3)) {
      const type = fields(typeBuffer);
      for (const entryBuffer of all(type, 3)) {
        const entry = fields(entryBuffer);
        for (const configValue of all(entry, 6)) {
          const cv = fields(configValue);
          const config = fields(one(cv, 1) ?? Buffer.alloc(0));
          const value = fields(one(cv, 2));
          let read;
          if (one(value, 4) !== undefined) read = readItem(one(value, 4));
          else {
            const compound = fields(one(value, 5));
            if (one(compound, 4) !== undefined) read = { kind: "array", items: all(fields(one(compound, 4)), 1).map((element) => readItem(one(fields(element), 3))) };
            else if (one(compound, 5) !== undefined) {
              read = { kind: "plurals", items: Object.fromEntries(all(fields(one(compound, 5)), 1).map((e) => {
                const pe = fields(e);
                return [ARITY[Number(one(pe, 3) ?? 0n)], readItem(one(pe, 4))];
              })) };
            } else read = { kind: "other compound" };
          }
          out.push({
            type: text(one(type, 2)), name: text(one(entry, 2)),
            locale: text(one(config, 3)), otherQualifiers: config.some(([number]) => number !== 3),
            value: read,
          });
        }
      }
    }
  }
  return out;
}

// --- reader against aapt2 ------------------------------------------------------
const show = (value) => JSON.stringify(value);
const expected = (value) => (value.reference ? { kind: "reference" } : { kind: "string", text: value.compiled.text, spans: value.compiled.spans });

// Compiles one strings.xml as the default resources, or with `locale` as
// values-<locale>/strings.xml next to `base` in values/, and compares every
// string, array item and plural item with what autoglot reads.
function compare(label, xml, options, { locale = "", base = null } = {}) {
  let parsed;
  try {
    parsed = android.parse(xml, { file: label });
  } catch (error) {
    fail(`${label}: autoglot does not read it: ${error.message}`);
    return;
  }
  const result = aapt2(locale ? { "values/strings.xml": base, [`values-${locale}/strings.xml`]: xml } : { "values/strings.xml": xml }, options);
  if (!result.ok) {
    fail(`${label}: aapt2 refuses a file autoglot reads:\n${result.log}`);
    return;
  }
  const compiled = new Map(result.table.filter((entry) => entry.locale === locale && !entry.otherQualifiers).map((entry) => [`${entry.type}/${entry.name}`, entry.value]));
  let checked = 0;
  const check = (what, mine, theirs) => {
    checked++;
    if (show(mine) !== show(theirs)) fail(`${label}: ${what}\n  autoglot: ${show(mine)}\n  aapt2:    ${show(theirs)}`);
  };
  for (const entry of parsed.meta.entries) {
    if (entry.type === "string") check(`<string name="${entry.name}">`, expected(entry.value), compiled.get(`string/${entry.name}`));
    else if (entry.type === "string-array") {
      const theirs = compiled.get(`array/${entry.name}`);
      check(`<string-array name="${entry.name}">`, { kind: "array", items: entry.items.map((item) => expected(item.value)) }, theirs);
    } else if (entry.type === "plurals") {
      const theirs = compiled.get(`plurals/${entry.name}`);
      check(`<plurals name="${entry.name}">`, { kind: "plurals", items: Object.fromEntries(ARITY.filter((q) => entry.items.some((item) => item.quantity === q)).map((q) => [q, expected(entry.items.find((item) => item.quantity === q).value)])) }, theirs);
    }
  }
  // Both ways: nothing aapt2 compiled is missing from what autoglot read.
  const read = new Set(parsed.meta.entries.flatMap((entry) => (entry.type === "string" ? [`string/${entry.name}`] : entry.type === "string-array" ? [`array/${entry.name}`] : entry.type === "plurals" ? [`plurals/${entry.name}`] : [])));
  const missing = [...compiled.keys()].filter((key) => /^(?:string|array|plurals)\//.test(key) && !read.has(key));
  if (missing.length) fail(`${label}: aapt2 compiled ${missing.join(", ")}, which autoglot did not read`);
  if (read.size !== checked) fail(`${label}: autoglot read ${read.size} resources but ${checked} were compared`);
  console.log(`ok ${label}: ${checked} resources compiled as autoglot reads them, none missing either way`);
}

const X = 'xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2" xmlns:tools="http://schemas.android.com/tools"';
const file = (body) => `<?xml version="1.0" encoding="utf-8"?>\n<resources ${X}>\n${body}\n</resources>\n`;

// 1a. A source file of hostile strings, as people write them.
const HOSTILE = [
  "Don\\'t lose your work", "Tap \\\"Save\\\" to continue", "First line\\nSecond line\\tTabbed", "\\@username is taken", "\\?Unknown command", "@username is taken",
  "Terms &amp; Conditions &lt;v2&gt;", "<![CDATA[<b>Bold</b> and <i>%1$s</i>]]>", "<![CDATA[ a ]]> <![CDATA[ b \"q\" ]]>", "Tap <b>Save</b> to keep <i>your</i> changes",
  "This <b> is </b> spaced", "This <xliff:g id=\"x\"> is </xliff:g> not spaced", "Download <xliff:g id=\"size\" example=\"5 MB\">%1$s</xliff:g> now",
  "100%% done", "\"  Indented   text \"", "  collapsed \n\t  white   space  ", "%1$s of %2$d, %3$.2f%%", "Caf\\u00e9 \\u00E9t\\u00e9 \\u0020x\\u0020", "a\\qb \\#1 back\\\\slash",
  "&#160;nbsp&#160; and &#8230;", "😀 \\😀 emoji", "a<!-- comment -->b and a <!-- c --> b", "say \"a  b\" twice", "\"a <b>b</b>\"", "  <b>x</b>  ",
  "<a href=\"https://example.com/?a=1&amp;b=2\">link</a> and <annotation font=\"title\">Big</annotation>", "one<br/>two", "<xliff:g id=\"n\"><b>%1$s</b></xliff:g> x",
  "<u>under</u><i><b>both</b></i>", "", "@string/untranslatable", " @null ", "@empty", "?android:attr/colorPrimary", "?android:textColor", "<b>@string/foo</b>", "@+string/x", "@string/",
  "  ‏‎ ", "\\u000d\\u0000x", "l\\'<b>app</b>", "&#13;cr&#10;lf&#9;tab",
];
compare("hostile source", file([
  ...HOSTILE.map((inner, i) => `    <string name="h${i}">${inner}</string>`),
  '    <string name="untranslatable" translatable="false">MyApp</string>',
  '    <string name="not_formatted" formatted="false">50% off for %s users and %s more</string>',
  "    <string-array name=\"planets\">\n        <item>Mercury</item>\n        <item>@string/h0</item>\n        <item>Don\\'t <b>go</b></item>\n    </string-array>",
  "    <plurals name=\"items\">\n        <item quantity=\"one\">%d item</item>\n        <item quantity=\"few\">%d <b>items</b></item>\n        <item quantity=\"other\">%d items</item>\n    </plurals>",
  // A <string> and a <plurals> of one name are two resources (Signal has them).
  "    <string name=\"items\">Items</string>",
  "    <plurals name=\"hostile\">\n        <item quantity=\"zero\">\"  no  items \"</item>\n        <item quantity=\"two\">Don\\'t <xliff:g id=\"n\">%d</xliff:g> <![CDATA[<b>x</b>]]></item>\n        <item quantity=\"many\">\\@%1$d #%2$s {name}\\n&#8230;</item>\n        <item quantity=\"other\"><a href=\"https://example.com/?a=1&amp;b=2\">%d</a> items</item>\n    </plurals>",
].join("\n")));

// 1b. What the writer makes of hostile translations, with and without markup.
const STYLED = 'Tap <b>Save</b> or <a href="x">link</a> <br/> <xliff:g id="n">%1$s</xliff:g> <xliff:g id="e"/> <xliff:g id="sp"> x </xliff:g> <xliff:g id="t"><b>B</b></xliff:g> <u>d</u>';
const sourceText = file([
  `    <string name="styled">${STYLED}</string>`,
  // A plural group with the same markup: its branches are written with it.
  `    <plurals name="group">\n        <item quantity="one">One: ${STYLED}</item>\n        <item quantity="other">%d: ${STYLED}</item>\n    </plurals>`,
  ...Array.from({ length: 120 }, (_, i) => `    <string name="k${i}">text ${i}</string>`),
  "    <string-array name=\"list\">\n        <item>one</item>\n        <item>@string/k0</item>\n        <item>three</item>\n    </string-array>",
].join("\n"));
const source = android.parse(sourceText, { file: "writer source" });
const r = rng(20261208);
const texts = [...ADVERSARIAL, " ", "  ", "'", '"', "\\", "@", "?", "#", "\n", "\t", "&", "<", ">", "&lt;", " ", "😀", "‍", " x ", "%%", "%1$s", "l'application", "„Speichern“", "‏מרחב‎"]
  .filter((piece) => !/<\/?(?:[abu]|br|xliff)\b/.test(piece));
const tokens = source.meta.views.get("styled").tokens.map((token) => token.text);
const paired = [["<b>", "</b>"], ['<a href="x">', "</a>"], ["<u>", "</u>"]];
const single = tokens.filter((token) => !paired.flat().includes(token));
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
for (let round = 0; round < 4; round++) {
  const messages = {};
  for (const key of Object.keys(source.messages)) {
    if (key === "styled") messages[key] = value();
    // The categories of each round's language, with markup and hostile text.
    else if (key === "plurals/group") messages[key] = joinPlural(pluralCategories(["pl", "ar", "ja", "fr"][round]).map((category) => [category, value()]));
    else {
      // Every hostile text once on its own, then random mixes.
      const index = Number(key.slice(1));
      messages[key] = round === 0 && index < texts.length ? texts[index] : r.pick(texts) + r.pick(texts) + r.pick(texts);
    }
  }
  const written = android.serialize(messages, { meta: null, sourceMeta: source.meta, locale: "fr" });
  const back = android.parse(written, { file: "written" }).messages;
  if (show(back) !== show(messages)) fail(`writer round ${round}: autoglot does not read back what it wrote`);
  compare(`writer round ${round}`, written, { legacy: true });
}

// 1c. A translated file rebuilt around its own bytes and <plurals>.
const target = android.parse([
  '<?xml version="1.0" encoding="utf-8"?>', "<!-- Copyright -->", "<resources>",
  '    <string name="k1">Chargement&#8230; <![CDATA[ok]]></string>',
  '    <string name="k2">"  En retrait  "</string>',
  '    <plurals name="items">', '        <item quantity="one">%d élément</item>', '        <item quantity="many">%d d\\\'éléments</item>', '        <item quantity="other">%d éléments</item>', "    </plurals>",
  '    <string name="obsolete">x</string>', "</resources>", "",
].join("\r\n"), { file: "target" });
const merged = mergeOrdered(source.messages, target.messages, Object.fromEntries(Object.entries(source.messages).filter(([key]) => !["k1", "k2"].includes(key)).map(([key, text]) => [key, key === "plurals/group" ? joinPlural([["one", `FR ${STYLED}`], ["many", `FR %d ${STYLED}`], ["other", `FR %d ${STYLED}`]]) : `FR ${text}`])));
// As the run does: the target's own groups the source does not have are kept.
for (const [key] of android.keptIn({ meta: target.meta, sourceMeta: source.meta })?.paths ?? []) merged[key] = target.messages[key];
compare("rebuilt target with kept plurals", android.serialize(merged, { meta: target.meta, sourceMeta: source.meta, locale: "fr" }), { legacy: true });
compare("new empty target", android.serialize({}, { meta: null, sourceMeta: source.meta, locale: "es" }));

// 1d. Plural groups written for Polish, Arabic, Japanese (other only) and
// French, compiled as values-<locale>/strings.xml next to the source: aapt2
// compiles exactly the items of each language's categories, with the text
// the reader reads, and nothing more.
const pluralSource = file([
  '    <string name="items">Items</string>',
  "    <plurals name=\"items\">\n        <item quantity=\"one\">%d item</item>\n        <item quantity=\"other\">%d items</item>\n    </plurals>",
  "    <plurals name=\"styled\">\n        <item quantity=\"one\"><b>One</b> file in <xliff:g id=\"dir\">%2$s</xliff:g></item>\n        <item quantity=\"other\"><b>%1$d</b> files in <xliff:g id=\"dir\">%2$s</xliff:g></item>\n    </plurals>",
].join("\n"));
const pluralMeta = android.parse(pluralSource, { file: "plural source" }).meta;
const REPLIES = {
  pl: { items: { one: "Jeden element", few: "%d elementy", many: "%d elementów", other: "%d elementu" }, styled: { one: "<b>Jeden</b> plik w <xliff:g id=\"dir\">%2$s</xliff:g>", few: "<b>%1$d</b> pliki w <xliff:g id=\"dir\">%2$s</xliff:g>", many: "<b>%1$d</b> plików w <xliff:g id=\"dir\">%2$s</xliff:g>", other: "<b>%1$d</b> pliku w <xliff:g id=\"dir\">%2$s</xliff:g>" } },
  ar: { items: { zero: "لا عناصر", one: "عنصر واحد", two: "عنصران", few: "%d عناصر", many: "%d عنصرًا", other: "%d عنصر" }, styled: Object.fromEntries(["zero", "one", "two", "few", "many", "other"].map((c) => [c, `<b>%1$d</b> ملف (${c}) في <xliff:g id="dir">%2$s</xliff:g>`])) },
  ja: { items: { other: "%d 個の項目" }, styled: { other: "<xliff:g id=\"dir\">%2$s</xliff:g> に <b>%1$d</b> 個のファイル" } },
  fr: { items: { one: "%d élément", many: "%d d'éléments", other: "%d éléments" }, styled: { one: "<b>%1$d</b> fichier dans « <xliff:g id=\"dir\">%2$s</xliff:g> »", many: "<b>%1$d</b> de fichiers dans <xliff:g id=\"dir\">%2$s</xliff:g>", other: "<b>%1$d</b> fichiers dans <xliff:g id=\"dir\">%2$s</xliff:g>\n  l'aperçu \"x\"" } },
};
for (const [locale, groups] of Object.entries(REPLIES)) {
  const messages = { items: `${locale} items` };
  for (const [name, forms] of Object.entries(groups)) {
    if (Object.keys(forms).join() !== pluralCategories(locale).join()) fail(`${locale}: the replies of this check are not in this Node's categories (${pluralCategories(locale).join(", ")})`);
    messages[`plurals/${name}`] = joinPlural(Object.entries(forms));
  }
  const written = android.serialize(messages, { meta: null, sourceMeta: pluralMeta, locale });
  const back = android.parse(written, { file: "written" });
  if (show(back.messages) !== show(messages)) fail(`plurals for ${locale}: autoglot does not read back what it wrote`);
  for (const entry of back.meta.plurals) {
    const quantities = entry.items.map((item) => item.quantity).join(", ");
    if (quantities !== readPlural(messages[entry.key]).branches.map(([category]) => category).join(", ")) fail(`plurals for ${locale}: <plurals name="${entry.name}"> was written with ${quantities}`);
  }
  compare(`plurals written for ${locale} (${pluralCategories(locale).join(", ")})`, written, {}, { locale, base: pluralSource });
}

// --- 2. directory qualifiers --------------------------------------------------
const QUALIFIERS = [
  "de", "fr", "fil", "pt-rBR", "zh-rTW", "en-rGB", "b+sr+Latn", "b+es+419", "b+zh+Hant+TW", "b+de", "b+pt+BR", "iw", "in", "ji", "iw-rIL", "en-rXA", "ar-rXB",
  "car", "night", "land", "v21", "sw600dp", "ldrtl", "mcc310", "mcc310-de", "de-land", "de-rDE-v21", "television", "b+ca+ES+valencia",
];
const directories = aapt2({
  "values/strings.xml": file(QUALIFIERS.map((_, i) => `    <string name="q${i}">x</string>`).join("\n")),
  // A value of its own in each, or aapt2 link drops it as a duplicate of the default.
  ...Object.fromEntries(QUALIFIERS.map((q, i) => [`values-${q}/strings.xml`, file(`    <string name="q${i}">${q}</string>`)])),
});
if (!directories.ok) fail(`qualifiers: aapt2 refuses the directories:\n${directories.log}`);
else {
  // Variants are AOSP locales that autoglot leaves alone on purpose.
  const VARIANTS = new Set(["b+ca+ES+valencia"]);
  const LEGACY = { iw: "he", in: "id", ji: "yi" };
  for (const [i, q] of QUALIFIERS.entries()) {
    const entry = directories.table.find((e) => e.name === `q${i}` && (e.locale !== "" || e.otherQualifiers));
    if (!entry) {
      fail(`values-${q}: aapt2 has no configuration for it`);
      continue;
    }
    const theirs = entry.locale && !entry.otherQualifiers ? entry.locale.replace(/^(iw|in|ji)\b/, (code) => LEGACY[code]) : null;
    const mine = qualifierLocale(q);
    if (VARIANTS.has(q)) {
      if (mine !== null || !entry.locale) fail(`values-${q}: expected a variant aapt2 reads (${show(entry.locale)}) and autoglot does not`);
    } else if (mine !== theirs) fail(`values-${q}: autoglot reads ${show(mine)}, aapt2 ${show(entry.locale)}${entry.otherQualifiers ? " with other qualifiers" : ""}`);
  }
  console.log(`ok qualifiers: ${QUALIFIERS.length} directories read as aapt2 reads them`);
}

// --- 3. refusals --------------------------------------------------------------
// What autoglot refuses because aapt2 does.
// Each with the refusal autoglot must give.
const REFUSED = {
  "an unescaped apostrophe": ["    <string name=\"a\">Don't</string>", /an unescaped apostrophe/],
  "an unescaped apostrophe in CDATA": ["    <string name=\"a\"><![CDATA[Don't]]></string>", /an unescaped apostrophe/],
  "an apostrophe in an array item": ["    <string-array name=\"a\"><item>it's</item></string-array>", /item 0 of <string-array name="a">: an unescaped apostrophe/],
  "\\u with a letter that is not hex": ["    <string name=\"a\">\\uZZZZ</string>", /the escape \\uZZZZ \(write \\u and four hex digits\)/],
  "a nested <xliff:g>": ["    <string name=\"a\"><xliff:g><xliff:g>x</xliff:g></xliff:g></string>", /an <xliff:g> inside another <xliff:g>/],
  "two strings with one name": ["    <string name=\"a\">x</string>\n    <string name=\"a\">y</string>", /a second <string name="a">/],
  "text directly in <resources>": ["    stray text", /text directly inside <resources>/],
  "a plural quantity aapt2 does not know": ["    <plurals name=\"p\"><item quantity=\"several\">x</item></plurals>", /with quantity="several"/],
  "translatable that is not a boolean": ["    <string name=\"a\" translatable=\"no\">x</string>", /has translatable="no" \(write true or false\)/],
};
// Several placeholders without numbers: aapt2 refuses them without
// --legacy and builds them with it, as the Android Gradle plugin runs it.
// autoglot accepts a translation that drops the numbers when each conversion
// keeps its argument (see checkPlaceholders).
const unnumbered = file("    <string name=\"a\">%s of %d</string>");
const strict = aapt2({ "values/strings.xml": unnumbered });
const legacy = aapt2({ "values/strings.xml": unnumbered }, { legacy: true });
if (strict.ok || !legacy.ok) fail(`several placeholders without numbers: aapt2 ${strict.ok ? "compiles them without --legacy" : "refuses them with --legacy"}`);
else console.log("ok several placeholders without numbers: aapt2 refuses them without --legacy and builds them with it (a warning), so autoglot accepts them when each keeps its argument");
for (const [what, [body, expected]] of Object.entries(REFUSED)) {
  const xml = file(body);
  let mine = null;
  try {
    android.parse(xml, { file: "f" });
  } catch (error) {
    mine = error.message;
  }
  const theirs = aapt2({ "values/strings.xml": xml });
  if (mine === null) fail(`${what}: autoglot reads it`);
  else if (!expected.test(mine)) fail(`${what}: autoglot refuses it with another reason: ${mine}`);
  if (theirs.ok) fail(`${what}: aapt2 compiles it, but autoglot refuses it as aapt2 would (${mine})`);
  else if (mine !== null && expected.test(mine)) console.log(`ok refused by both: ${what}`);
}
// \u escapes autoglot refuses with a claim about what aapt2 makes of them:
// each must compile to exactly that ("drops": no character at all, a valid
// surrogate pair included).
const PROBES = [
  ["a pair of \\u surrogates (🧘), which aapt2 drops", "x\\uD83E\\uDDD8y", "xy", /the escapes \\uD83E\\uDDD8, a surrogate pair, which aapt2 drops/],
  ["a high surrogate alone, which aapt2 drops", "x\\uD83Ey", "xy", /the escape \\uD83E, half of a surrogate pair, which aapt2 drops/],
  ["a low surrogate alone, which aapt2 drops", "x\\uDDD8y", "xy", /the escape \\uDDD8, half of a surrogate pair, which aapt2 drops/],
  ["\\u with two digits at the end, which aapt2 reads as a character", "x\\u41", "xA", /the escape \\u41 \(write \\u and four hex digits\)/],
  ["a backslash at the end, which aapt2 drops", "x\\", "x", /a backslash at the end of the text/],
];
const probe = aapt2({ "values/strings.xml": file(PROBES.map(([, inner], i) => `    <string name="p${i}">${inner}</string>`).join("\n")) }, { legacy: true });
const codepoints = (value) => [...value].map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`).join(" ");
if (!probe.ok) fail(`probes: aapt2 refuses the file:\n${probe.log}`);
else {
  PROBES.forEach(([what, inner, compiled, refusal], i) => {
    const entry = probe.table.find((e) => e.name === `p${i}`);
    const theirs = entry?.value.text;
    let mine = null;
    try {
      android.parse(file(`    <string name="a">${inner}</string>`), { file: "f" });
    } catch (error) {
      mine = error.message;
    }
    if (theirs !== compiled) fail(`${what}: aapt2 compiles ${JSON.stringify(theirs)} (${codepoints(theirs ?? "")}), not ${JSON.stringify(compiled)}`);
    else if (mine === null || !refusal.test(mine)) fail(`${what}: autoglot ${mine === null ? "reads it" : `refuses it with another reason: ${mine}`}`);
    else console.log(`ok ${what}: aapt2 compiles ${JSON.stringify(theirs)} (${codepoints(theirs)}), and autoglot refuses it saying so`);
  });
}

// A plural group's key is plurals/<name>, a string's its name and an array
// item's name.N: no resource name holds a "/", so the keys cannot meet.
for (const body of ['    <string name="plurals/items">x</string>', '    <plurals name="a/b"><item quantity="other">x</item></plurals>', '    <string-array name="plurals/a"><item>x</item></string-array>']) {
  const result = aapt2({ "values/strings.xml": file(body) });
  const reason = result.ok ? null : result.log.split("\n").find((line) => line.includes("invalid entry name"));
  if (result.ok) fail(`a resource name with a "/": aapt2 compiles ${body.trim()}, so it could share a plural group's key`);
  else if (!reason) fail(`a resource name with a "/": aapt2 refuses ${body.trim()} for another reason:\n${result.log}`);
  else console.log(`ok aapt2 refuses a resource name with a "/": ${reason.replace(/^.*?error: /, "")}`);
}

// What autoglot refuses although aapt2 compiles it (fail closed): printed.
const STRICTER = {
  "\\u with fewer than four digits at the end": "    <string name=\"a\">x\\u41</string>",
  "a backslash that ends the text": "    <string name=\"a\">x\\</string>",
  "\\u escapes of a surrogate pair": "    <string name=\"a\">\\ud83d\\ude00</string>",
  "a quoted part that runs into an <xliff:g>": "    <string name=\"a\">\"a <xliff:g>b</xliff:g>\"</string>",
  "product variants": "    <string name=\"a\" product=\"tablet\">x</string>\n    <string name=\"a\" product=\"default\">y</string>",
  "an element of another namespace": "    <string name=\"a\" xmlns:o=\"urn:o\">x <o:b>y</o:b></string>",
  "text that reads like its own markup": "    <string name=\"a\">&lt;b&gt; <b>x</b></string>",
  "a DOCTYPE with an entity": null,
};
for (const [what, body] of Object.entries(STRICTER)) {
  const xml = body === null
    ? `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE resources [<!ENTITY app "MyApp">]>\n<resources>\n    <string name="a">&app; x</string>\n</resources>\n`
    : file(body);
  let mine = null;
  try {
    android.parse(xml, { file: "f" });
  } catch (error) {
    mine = error.message;
  }
  if (mine === null) fail(`${what}: autoglot reads it, but should refuse it`);
  const theirs = aapt2({ "values/strings.xml": xml });
  console.log(`note: ${what}: autoglot refuses it; aapt2 ${theirs.ok ? "compiles it" : `refuses it too (${theirs.log.trim().split("\n").pop()})`}`);
}

console.log(failures ? `\n${failures} mismatch${failures === 1 ? "" : "es"} between autoglot and aapt2` : "\nautoglot reads every string as aapt2 compiles it");
process.exit(failures ? 1 : 0);
