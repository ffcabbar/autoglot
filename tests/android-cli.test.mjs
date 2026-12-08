// Android strings.xml in the CLI: the values-[locale] layout, the default
// values/ source, and end-to-end runs against a simulated provider. Nothing
// here reaches a network, and nothing needs the Android SDK: the CI job
// "aapt2" compiles what the writer produces with the real aapt2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { catalogLayout, checkNamespacePattern, parsePattern } from "../bin/catalogs.mjs";
import { resolvePaths } from "../bin/config.mjs";
import { android } from "../bin/formats/android.mjs";
import { cldrVersion } from "../bin/plurals.mjs";
import { ACTION_CLI, CLI, project } from "./fixtures/cli-fixture.mjs";
import { safeEnv } from "./fixtures/test-env.mjs";

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}
function failed(result, status = 1) {
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
}
// A path as the CLI prints it, relative to the project, with this platform's separator.
const shown = (path) => join(...path.split("/"));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cli = (p, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 });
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

const RES = "app/src/main/res";
const FILES = `${RES}/values-[locale]/strings.xml`;
const XLIFF = 'xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2"';
const EN = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools"
    ${XLIFF}
    tools:locale="en">
    <string name="app_name" translatable="false">MyApp</string>
    <string name="welcome">Welcome to MyApp!</string>
    <string name="greeting">Hello, %1$s! You have %2$d new messages.</string>
    <string name="apostrophe">Don\\'t lose your work</string>
    <string name="styled">Tap <b>Save</b> to keep <i>your</i> changes</string>
    <string name="download">Download <xliff:g id="size" example="5 MB">%1$s</xliff:g> now</string>
    <string name="not_formatted" formatted="false">%s invited %s</string>
    <string name="alias">@string/welcome</string>

    <plurals name="items">
        <item quantity="one">%d item</item>
        <item quantity="other">%d items</item>
    </plurals>
    <string-array name="planets">
        <item>Mercury</item>
        <item>Venus</item>
    </string-array>
</resources>
`;
const DE = `<?xml version="1.0" encoding="utf-8"?>
<!-- Deutsche Texte -->
<resources ${XLIFF}>
    <string name="welcome">Willkommen bei MyApp!</string>
    <string name="greeting">Hallo, %1$s! Du hast %2$d neue Nachrichten.</string>
    <plurals name="items">
        <item quantity="one">%d Element</item>
        <item quantity="other">%d Elemente</item>
    </plurals>
    <string name="obsolete">Nicht mehr verwendet</string>
</resources>
`;
const PL = `<?xml version="1.0" encoding="utf-8"?>\r\n<resources>\r\n    <string name="welcome">Witamy w MyApp!</string>\r\n    <plurals name="items">\r\n        <item quantity="one">%d element</item>\r\n        <item quantity="few">%d elementy</item>\r\n        <item quantity="many">%d elementów</item>\r\n        <item quantity="other">%d elementu</item>\r\n    </plurals>\r\n</resources>\r\n`;
const KEYS = ["welcome", "greeting", "apostrophe", "styled", "download", "not_formatted", "plurals/items", "planets.0", "planets.1"];
// Where the plural categories come from: the Node.js that runs the tests runs the CLI too.
const CLDR = cldrVersion();

// An Android project: targets that are locales, and directories of other
// qualifiers, which never are.
function app(t, config = { files: FILES }) {
  return project(t, {
    "translate.config.json": config,
    [`${RES}/values/strings.xml`]: EN,
    [`${RES}/values-de/strings.xml`]: DE,
    [`${RES}/values-pl/strings.xml`]: PL,
    [`${RES}/values-iw/strings.xml`]: '<resources>\n    <string name="welcome">ברוכים הבאים ל-MyApp!</string>\n</resources>\n',
    [`${RES}/values-pt-rBR/strings.xml`]: "<resources/>\n",
    [`${RES}/values-car/strings.xml`]: '<resources>\n    <string name="welcome">Welcome (car)</string>\n</resources>\n',
    [`${RES}/values-v21/strings.xml`]: '<resources>\n    <string name="welcome">Welcome</string>\n</resources>\n',
    [`${RES}/values-de-land/strings.xml`]: '<resources>\n    <string name="welcome">Willkommen</string>\n</resources>\n',
    [`${RES}/values-en-rXA/strings.xml`]: '<resources>\n    <string name="welcome">[Ŵéļçöɱé]</string>\n</resources>\n',
    [`${RES}/values-night/colors.xml`]: '<resources>\n    <color name="background">#000000</color>\n</resources>\n',
    [`${RES}/values-fr/colors.xml`]: '<resources>\n    <color name="accent">#ff0000</color>\n</resources>\n',
    [`${RES}/layout/main.xml`]: "<LinearLayout/>\n",
  });
}

describe("values-[locale] in the files pattern", () => {
  test("is parsed into the res directory and the file in each values directory", () => {
    assert.deepEqual(parsePattern(join("app", "src", "main", "res", "values-[locale]", "strings.xml")), { dir: join("app", "src", "main", "res"), prefix: "values-", suffix: "", rest: ["strings.xml"] });
    assert.deepEqual(parsePattern(join("res", "values-[locale]", "arrays.xml")), { dir: "res", prefix: "values-", suffix: "", rest: ["arrays.xml"] });
  });

  test("is the only place an .xml file can be, directly in the directory, and never donottranslate.xml", () => {
    const where = '"app/src/main/res/values-[locale]/strings.xml"';
    for (const pattern of ["res/strings_[locale].xml", "res/[locale]/strings.xml", "res/[locale].xml"]) {
      assert.throws(() => parsePattern(pattern), { message: `"files" (${pattern}) names .xml files, which autoglot reads as Android string resources: those are in values-[locale] directories, as in ${where}.` });
    }
    assert.throws(() => parsePattern("res/values-[locale]/sub/strings.xml"), { message: `"files" (res/values-[locale]/sub/strings.xml) has directories inside values-[locale]. Android reads resource files directly in it, as in ${where}.` });
    assert.throws(() => parsePattern("res/values-[locale]/DoNotTranslate.xml"), { message: `"files" (res/values-[locale]/DoNotTranslate.xml) names donottranslate.xml, where Android projects keep the strings that are never translated. Name the file of strings to translate, as in ${where}.` });
    // Several files per locale need [locale] as the whole directory name: one config per resource file.
    assert.throws(() => checkNamespacePattern('"files"', "app/src/main/res/values-[locale]/[namespace].xml"), {
      message: `"files" (app/src/main/res/values-[locale]/[namespace].xml) has [namespace] inside the directory values-[locale], but several files per locale need [locale] as the whole directory name, as in "public/locales/[locale]/[namespace].json". For Android, give each resource file a config of its own, as in "files": ${where}.`,
    });
    // values-[locale] is for .xml only, and other text around the locale for none.
    for (const pattern of ["res/values-[locale]/strings.json", "res/value-[locale]/strings.xml", "res/values_[locale]/strings.xml", "res/[locale]-values/strings.xml"]) {
      assert.throws(() => parsePattern(pattern), /has \[locale\] inside the directory name .*and Android string resources in "values-\[locale\]" directories/);
    }
  });

  test("finds the values directories of locales that hold the file, named by BCP 47 tags", (t) => {
    const p = app(t);
    p.write(`${RES}/values-b+sr+Latn/strings.xml`, "<resources/>\n");
    p.write(`${RES}/values-xx/strings.xml`, "<resources/>\n");
    const paths = resolvePaths({}, p.cwd);
    assert.equal(paths.source, join(p.cwd, RES, "values", "strings.xml"));
    const layout = catalogLayout(paths);
    assert.equal(layout.format, android);
    assert.equal(layout.pattern, join("values-[locale]", "strings.xml"));
    assert.equal(layout.sourceLocale, "en");
    // Not car (a UI mode), v21, de-land, night, the pseudo-locale en-rXA,
    // xx (no language), or fr (its directory holds no strings.xml).
    assert.deepEqual(layout.list(), ["de", "he", "pl", "pt-BR", "sr-Latn"]);
    assert.equal(layout.pathFor("he"), join(p.cwd, RES, "values-iw", "strings.xml"));
    assert.equal(layout.pathFor("pt-BR"), join(p.cwd, RES, "values-pt-rBR", "strings.xml"));
    assert.equal(layout.pathFor("sr-Latn"), join(p.cwd, RES, "values-b+sr+Latn", "strings.xml"));
    // A locale given by a person is named by its BCP 47 tag, and a new
    // directory spelled the way Android spells it: the old codes for he, id and yi.
    assert.deepEqual(["iw", "HE", "pt_br", "pt-rBR", "es-419", "zh-hant-tw", "id", "yi", "fr"].map(layout.resolveName), ["he", "he", "pt-BR", "pt-BR", "es-419", "zh-Hant-TW", "id", "yi", "fr"]);
    assert.deepEqual(["es-419", "zh-Hant-TW", "id", "yi", "pt-PT", "fil"].map((locale) => relative(join(p.cwd, RES), layout.pathFor(locale))),
      ["values-b+es+419", "values-b+zh+Hant+TW", "values-in", "values-ji", "values-pt-rPT", "values-fil"].map((dir) => join(dir, "strings.xml")));
    // values-fr exists without strings.xml: it is fr's directory.
    assert.equal(layout.pathFor("fr"), join(p.cwd, RES, "values-fr", "strings.xml"));
    // values-en would be the source's language (tools:locale="en"), not a target.
    assert.equal(layout.isSource("en", paths.source), true);
    assert.equal(layout.isSource("de", paths.source), false);
    p.write(`${RES}/values-it`, "a file where the directory belongs");
    assert.deepEqual(layout.blockedPath("it"), { path: join(p.cwd, RES, "values-it"), reason: "file" });

    // "locales" takes any spelling.
    p.write("translate.config.json", JSON.stringify({ files: FILES, locales: ["iw", "pt_BR", "es-419"] }));
    const listed = catalogLayout(resolvePaths({}, p.cwd));
    assert.deepEqual(listed.list(), ["es-419", "he", "pt-BR"]);
    assert.equal(listed.allowlist("he"), true);
  });

  test("two directories of one locale that both hold the file are refused", (t) => {
    for (const [one, two, locale] of [["values-he", "values-iw", "he"], ["values-b+pt+BR", "values-pt-rBR", "pt-BR"], ["values-DE", "values-de", "de"]]) {
      const p = project(t, { [`${RES}/values/strings.xml`]: EN, [`${RES}/${one}/strings.xml`]: "<resources/>\n", [`${RES}/${two}/strings.xml`]: "<resources/>\n" });
      // A case-insensitive file system has one directory for values-DE and values-de.
      if (readdirSync(join(p.cwd, RES)).length < 3) continue;
      p.write("translate.config.json", JSON.stringify({ files: FILES }));
      const layout = catalogLayout(resolvePaths({}, p.cwd));
      const message = `${join(p.cwd, RES, one, "strings.xml")} and ${join(p.cwd, RES, two, "strings.xml")} are two files for the same locale (${locale}). Keep one of them.`;
      assert.throws(() => layout.list(), { message });
      assert.throws(() => layout.resolveName(locale), { message });
      // The CLI names the paths from the working directory as the system resolves it.
      assert.match(failed(p.run(["--dry-run"])).stderr, new RegExp(`^\\[translate\\] \\S*${escape(join(RES, one, "strings.xml"))} and \\S*${escape(join(RES, two, "strings.xml"))} are two files for the same locale \\(${escape(locale)}\\)\\. Keep one of them\\.\\n$`));
    }
    // One of them without the file is just a directory.
    const p = project(t, { [`${RES}/values/strings.xml`]: EN, [`${RES}/values-iw/strings.xml`]: "<resources/>\n", [`${RES}/values-he/colors.xml`]: "<resources/>\n" });
    p.write("translate.config.json", JSON.stringify({ files: FILES }));
    const layout = catalogLayout(resolvePaths({}, p.cwd));
    assert.deepEqual(layout.list(), ["he"]);
    assert.equal(layout.pathFor("he"), join(p.cwd, RES, "values-iw", "strings.xml"));
  });

  test("the source is values/ unless \"source\" names another file; without tools:locale it names no language", (t) => {
    const p = app(t, { files: FILES, source: `${RES}/values-en/strings.xml` });
    p.write(`${RES}/values-en/strings.xml`, EN);
    const paths = resolvePaths({}, p.cwd);
    assert.equal(paths.source, join(p.cwd, RES, "values-en", "strings.xml"));
    assert.equal(catalogLayout(paths).sourceLocale, "en");
    assert.deepEqual(catalogLayout(paths).list(), ["de", "en", "he", "pl", "pt-BR"]);
    p.write("translate.config.json", JSON.stringify({ files: FILES }));
    p.write(`${RES}/values/strings.xml`, EN.replace('\n    tools:locale="en"', ""));
    const plain = catalogLayout(resolvePaths({}, p.cwd));
    assert.equal(plain.sourceLocale, null);
    // Then values-en is a target like any other.
    assert.equal(plain.isSource("en", join(p.cwd, RES, "values", "strings.xml")), false);
    assert.match(passed(p.run(["--dry-run"])).stdout, /\[translate\] en {5}→ 9 keys \(dry-run\)\n/);
  });

  test("an .xml source without files stops every command and names the files value to use", (t) => {
    const p = app(t, { source: `${RES}/values/strings.xml`, messagesDir: RES });
    const skip = ["replies.json", "requests.jsonl"];
    const before = tree(p.cwd, skip);
    const message = `"source" (${RES}/values/strings.xml) is an Android resource file, but "files" is not set. Set "files": "${RES}/values-[locale]/strings.xml", so that each locale's file is found in its own values-[locale] directory.`;
    for (const args of [[], ["--dry-run"], ["--check"], ["--adopt"], ["--import-languine"], ["--locales=de"]]) {
      const result = failed(p.run(args, { replies: [] }));
      assert.equal(result.stderr, `[translate] ${message}\n`, args.join(" "));
      assert.equal(result.stdout, "");
    }
    for (const args of [["add", "es"], ["doctor"], ["extract", "--write"], ["init", "--locales=es"]]) {
      const result = cli(p, ...args);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.ok((result.stdout + result.stderr).includes(message), args.join(" "));
    }
    const staged = spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: p.env({ SUMMARY_PATH: join(p.cwd, "summary.md") }), encoding: "utf8", timeout: 15000 });
    assert.equal(staged.status, 1, staged.stdout + staged.stderr);
    assert.equal(staged.stderr, `[translate] ${message}\n`);
    assert.deepEqual(tree(p.cwd, skip), before);
    assert.deepEqual(p.requests(), []);

    p.write("translate.config.json", "{}");
    assert.equal(failed(p.run([`--source=${RES}/values-de/strings.xml`, "--dry-run"])).stderr,
      `[translate] --source (${RES}/values-de/strings.xml) is an Android resource file, but "files" is not set. Pass --files=${RES}/values-[locale]/strings.xml (in the Action, the files input), or set "files" in the config, so that each locale's file is found in its own values-[locale] directory.\n`);
    p.write("translate.config.json", JSON.stringify({ source: "messages/en.xml" }));
    assert.equal(failed(p.run(["--dry-run"])).stderr,
      '[translate] "source" (messages/en.xml) is an .xml file, which autoglot reads as Android string resources, but "files" is not set. Set "files" to the values-[locale] directories of your resources, as in "app/src/main/res/values-[locale]/strings.xml".\n');
    // With files, it runs; --files on the command line works as well.
    p.write("translate.config.json", JSON.stringify({ source: `${RES}/values/strings.xml`, files: FILES }));
    assert.match(passed(p.run(["--dry-run"])).stdout, /\[translate\] de {5}→ 9 keys \(dry-run\)\n/);
    p.write("translate.config.json", "{}");
    assert.match(passed(p.run([`--files=${FILES}`, "--dry-run"])).stdout, /\[translate\] de {5}→ 9 keys \(dry-run\)\n/);
  });
});

test("Android: values directories are adopted, translated with their markup and plurals, and pruned", (t) => {
  const p = app(t);
  const plan = passed(p.run(["--dry-run"]));
  assert.equal(plan.stdout.split("\n").slice(0, 6).join("\n"), [
    "[translate] source: 9 new keys, 0 modified (9 total delta)",
    `[translate] Plural categories (${CLDR}): de one, other; he one, two, other; pl one, few, many, other; pt-BR one, many, other`,
    "[translate] de     → 9 keys (dry-run)",
    "[translate] he     → 9 keys (dry-run)",
    "[translate] pl     → 9 keys (dry-run)",
    "[translate] pt-BR  → 9 keys (dry-run)",
  ].join("\n"));
  assert.match(failed(p.run(["--check"])).stdout, new RegExp(`Delta keys: ${KEYS.map(escape).join(", ")}\n`));

  // The plural groups de and pl already have are adopted with their strings.
  const adopt = passed(p.run(["--adopt"]));
  assert.match(adopt.stdout, /Adopted 6 translations in 3 locales → translate\.lock/);
  assert.equal(p.read(`${RES}/values-de/strings.xml`), DE);

  const run = passed(p.run(["--summary-path=summary.md"], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  assert.doesNotMatch(run.stdout, /Not translated/);
  assert.doesNotMatch(p.read("summary.md"), /Warning/);
  // Only the locales that send a group name their categories in a run.
  assert.match(run.stdout, new RegExp(`\\[translate\\] Plural categories \\(${escape(CLDR)}\\): he one, two, other; pt-BR one, many, other\n`));
  const sent = Object.fromEntries(p.requests().map(({ user, payload }) => [/\(([^)]+)\)\.\n/.exec(user)[1], payload]));
  assert.deepEqual(Object.keys(sent).sort(), ["de", "he", "pl", "pt-BR"]);
  assert.deepEqual(Object.keys(sent.de), ["apostrophe", "styled", "download", "not_formatted", "planets.0", "planets.1"]);
  assert.deepEqual(Object.keys(sent.he), ["greeting", "apostrophe", "styled", "download", "not_formatted", "plurals/items", "planets.0", "planets.1"]);
  assert.equal(sent.he["plurals/items"], "{count, plural, one {%d item} other {%d items}}");
  // The model sees text as aapt2 reads it, markup as written.
  assert.equal(sent.de.apostrophe, "Don't lose your work");
  assert.equal(sent.de.styled, "Tap <b>Save</b> to keep <i>your</i> changes");
  assert.equal(sent.de.download, 'Download <xliff:g id="size" example="5 MB">%1$s</xliff:g> now');
  const german = p.requests().find(({ user }) => user.includes("(de)"));
  assert.match(german.system, /These are Android string resources\. Keep printf placeholders/);
  assert.match(german.system, /from English into German/);
  // Only a request with a plural group asks for categories.
  assert.doesNotMatch(german.system, /plural messages/);
  assert.match(p.requests().find(({ user }) => user.includes("(he)")).system, /translate each one into a plural message for Hebrew with exactly one branch for each of these categories, in this order: one, two, other\./);
  assert.match(p.requests().find(({ user }) => user.includes("(he)")).user, /Target locale: Hebrew \(he\)/);

  // de: its own prolog, start tag, bytes and plurals; the source's order;
  // the orphan and the untranslatable string gone.
  assert.equal(p.read(`${RES}/values-de/strings.xml`), `<?xml version="1.0" encoding="utf-8"?>
<!-- Deutsche Texte -->
<resources ${XLIFF}>
    <string name="welcome">Willkommen bei MyApp!</string>
    <string name="greeting">Hallo, %1$s! Du hast %2$d neue Nachrichten.</string>
    <string name="apostrophe">[T] Don\\'t lose your work</string>
    <string name="styled">[T] Tap <b>Save</b> to keep <i>your</i> changes</string>
    <string name="download">[T] Download <xliff:g id="size" example="5 MB">%1$s</xliff:g> now</string>
    <string name="not_formatted" formatted="false">[T] %s invited %s</string>

    <plurals name="items">
        <item quantity="one">%d Element</item>
        <item quantity="other">%d Elemente</item>
    </plurals>
    <string-array name="planets">
        <item>[T] Mercury</item>
        <item>[T] Venus</item>
    </string-array>
</resources>
`);
  // pl keeps its four plural forms, with LF line breaks; he and pt-BR get
  // the declaration the xliff:g token needs, and their own categories.
  assert.match(p.read(`${RES}/values-pl/strings.xml`), /<plurals name="items">\n {8}<item quantity="one">%d element<\/item>\n {8}<item quantity="few">%d elementy<\/item>\n {8}<item quantity="many">%d elementów<\/item>\n {8}<item quantity="other">%d elementu<\/item>\n {4}<\/plurals>/);
  assert.doesNotMatch(p.read(`${RES}/values-pl/strings.xml`), /\r/);
  assert.match(p.read(`${RES}/values-iw/strings.xml`), /\n\n {4}<plurals name="items">\n {8}<item quantity="one">\[T\] %d item<\/item>\n {8}<item quantity="two">\[T\] %d items<\/item>\n {8}<item quantity="other">\[T\] %d items<\/item>\n {4}<\/plurals>\n {4}<string-array name="planets">/);
  assert.match(p.read(`${RES}/values-pt-rBR/strings.xml`), /<item quantity="one">\[T\] %d item<\/item>\n {8}<item quantity="many">\[T\] %d items<\/item>\n {8}<item quantity="other">\[T\] %d items<\/item>/);
  assert.match(p.read(`${RES}/values-iw/strings.xml`), new RegExp(`^<resources ${escape(XLIFF)}>\n {4}<string name="welcome">ברוכים`));
  assert.match(p.read(`${RES}/values-pt-rBR/strings.xml`), new RegExp(`^<resources ${escape(XLIFF)}>\n {4}<string name="welcome">\\[T\\] Welcome to MyApp!</string>`));
  // The other directories are never touched.
  for (const dir of ["values-car", "values-v21", "values-de-land", "values-en-rXA"]) assert.doesNotMatch(p.read(`${RES}/${dir}/strings.xml`), /\[T\]/);
  assert.equal(p.exists(`${RES}/values-fr/strings.xml`), false);
  // The lock: keys as the source names them, locales by BCP 47 tag.
  assert.deepEqual(Object.keys(p.lock().hashes), KEYS);
  assert.doesNotMatch(p.read("translate.lock"), /quoted/);

  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));
  // A source change is sent again, and only that.
  p.write(`${RES}/values/strings.xml`, EN.replace("Welcome to MyApp!", "Welcome back!"));
  passed(p.run(["--locales=iw"], { replies: [{ tag: "U" }] }));
  assert.deepEqual(p.requests().map(({ payload }) => payload), [{ welcome: "Welcome back!" }]);
  assert.match(p.read(`${RES}/values-iw/strings.xml`), /<string name="welcome">\[U\] Welcome back!<\/string>/);
  // The lock names the locale of values-iw by its BCP 47 tag, on a plain line.
  assert.match(p.read("translate.lock"), /\nlocaleHashes:\n {2}he:\n {4}welcome: [0-9a-f]{32}\n/);
  assert.doesNotMatch(p.read("translate.lock"), /quoted/);
});

test("Android: markup and placeholders are checked, formatted=\"false\" strings as format strings when they hold one", (t) => {
  const p = app(t, { files: FILES, locales: ["fr"] });
  const reply = (overrides) => ({ input: {
    welcome: "Bienvenue !", greeting: "Bonjour, %1$s ! Vous avez %2$d nouveaux messages.", apostrophe: "Ne perdez pas votre travail",
    styled: "Touchez <b>Enregistrer</b> pour garder <i>vos</i> modifications", download: 'Télécharger <xliff:g id="size" example="5 MB">%1$s</xliff:g> maintenant',
    not_formatted: "%2$s a été invité par %1$s", "planets.0": "Mercure", "planets.1": "Vénus", "plurals/items": "{count, plural, one {%d élément} many {%d d'éléments} other {%d éléments}}", ...overrides,
  } });
  // A dropped tag fails twice: nothing is written.
  const bad = reply({ styled: "Touchez Enregistrer pour garder vos modifications" });
  assert.match(failed(p.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'styled'\. source=\[<b>,<\/b>,<i>,<\/i>\] got=\[\]/);
  assert.equal(p.exists(`${RES}/values-fr/strings.xml`), false);
  // A reordered argument passes; a dropped one is retried and then corrected.
  passed(p.run([], { replies: [reply({ greeting: "Bonjour !" }), reply({ greeting: "Vous avez %2$d nouveaux messages, %1$s." })] }));
  assert.equal(p.requests().length, 2);
  const fr = p.read(`${RES}/values-fr/strings.xml`);
  assert.match(fr, /^<\?xml version="1\.0" encoding="utf-8"\?>\n<resources xmlns:tools="http:\/\/schemas\.android\.com\/tools"\n {4}xmlns:xliff="urn:oasis:names:tc:xliff:document:1\.2">\n/);
  assert.match(fr, /<string name="greeting">Vous avez %2\$d nouveaux messages, %1\$s\.<\/string>/);
  assert.match(fr, /<string name="not_formatted" formatted="false">%2\$s a été invité par %1\$s<\/string>/);
  assert.match(fr, /<string name="welcome">Bienvenue !<\/string>/);
  // values-fr/colors.xml is left as it was.
  assert.equal(p.read(`${RES}/values-fr/colors.xml`), '<resources>\n    <color name="accent">#ff0000</color>\n</resources>\n');
});

test("Android: placeholders without numbers pass when each keeps its argument, and are retried when one changes", (t) => {
  const p = app(t, { files: FILES, locales: ["it"] });
  const reply = (greeting) => ({ input: {
    welcome: "Benvenuto!", greeting, apostrophe: "Non perdere il tuo lavoro", styled: "Tocca <b>Salva</b> per mantenere <i>le tue</i> modifiche",
    download: 'Scarica <xliff:g id="size" example="5 MB">%1$s</xliff:g> ora', not_formatted: "%s ha invitato %s", "planets.0": "Mercurio", "planets.1": "Venere",
    "plurals/items": "{count, plural, one {%d elemento} many {%d di elementi} other {%d elementi}}",
  } });
  // %1$s and %2$d written as %s and %d, in that order: the string builds (aapt2 warns), so it is kept.
  passed(p.run([], { replies: [reply("Ciao, %s! Hai %d nuovi messaggi.")] }));
  assert.equal(p.requests().length, 1);
  assert.match(p.read(`${RES}/values-it/strings.xml`), /<string name="greeting">Ciao, %s! Hai %d nuovi messaggi\.<\/string>/);
  // In the other order, %d would get the name: retried, then the locale fails and keeps what it had.
  p.write(`${RES}/values/strings.xml`, EN.replace("Hello, %1$s!", "Hi, %1$s!"));
  const bad = reply("Hai %d nuovi messaggi, %s.");
  assert.match(failed(p.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'greeting'\. source=\[%1\$s,%2\$d\] got=\[%1\$d,%2\$s\]/);
  assert.equal(p.requests().length, 2);
  assert.match(p.read(`${RES}/values-it/strings.xml`), /<string name="greeting">Ciao, %s! Hai %d nuovi messaggi\.<\/string>/);
});

test("Android: a translated file's own copy of an untranslated string is kept as written and reported", (t) => {
  const p = app(t, { files: FILES, locales: ["fr"] });
  // The source marks app_name translatable="false"; values-fr spells it its own way.
  const fr = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name">MonAppli</string>\n    <string name="alias">Mon alias</string>\n    <plurals name="gone">\n        <item quantity="other">%d partis</item>\n    </plurals>\n</resources>\n';
  p.write(`${RES}/values-fr/strings.xml`, fr);
  const note = `Kept as written in ${shown(`${RES}/values-fr/strings.xml`)}: app_name (translatable="false" in the source), alias (a reference in the source), <plurals> gone (not in the source).`;
  const plan = passed(p.run(["--dry-run"]));
  assert.match(plan.stdout, new RegExp(`\\[translate\\] ${escape(note)}\n`));
  // Not counted as keys the next run removes.
  assert.doesNotMatch(passed(p.run(["--adopt", "--dry-run"])).stdout, /target-only key/);
  const run = passed(p.run(["--summary-path=summary.md"], { replies: [{ tag: "T" }] }));
  assert.match(run.stdout, new RegExp(`\\[translate\\] ${escape(note)}\n`));
  assert.match(p.read("summary.md"), /- \*\*Warning:\*\* Kept as written in .*`<plurals>` gone \(not in the source\)\./);
  const written = p.read(`${RES}/values-fr/strings.xml`);
  assert.match(written, /\n {4}<string name="app_name">MonAppli<\/string>\n {4}<string name="welcome">\[T\] Welcome to MyApp!<\/string>\n/);
  assert.match(written, /\n {4}<string name="alias">Mon alias<\/string>\n/);
  assert.match(written, /<plurals name="gone">\n {8}<item quantity="other">%d partis<\/item>\n {4}<\/plurals>\n<\/resources>\n$/);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
});

test("Android: tags that do not nest are retried, not written", (t) => {
  const p = app(t, { files: FILES, locales: ["fr"] });
  const reply = (styled) => ({ input: {
    welcome: "Bienvenue !", greeting: "Bonjour, %1$s ! Vous avez %2$d nouveaux messages.", apostrophe: "Ne perdez pas votre travail", styled,
    download: 'Télécharger <xliff:g id="size" example="5 MB">%1$s</xliff:g> maintenant', not_formatted: "%2$s a été invité par %1$s", "planets.0": "Mercure", "planets.1": "Vénus",
    "plurals/items": "{count, plural, one {%d élément} many {%d d'éléments} other {%d éléments}}",
  } });
  passed(p.run([], { replies: [reply("Touchez </b>Enregistrer<b> pour garder <i>vos</i> modifications"), reply("Touchez <b>Enregistrer</b> pour garder <i>vos</i> modifications")] }));
  assert.equal(p.requests().length, 2);
  assert.match(p.read(`${RES}/values-fr/strings.xml`), /<string name="styled">Touchez <b>Enregistrer<\/b> pour garder <i>vos<\/i> modifications<\/string>/);
});

test("Android: a tag written as text with an attribute without a name is retried, not a crash", (t) => {
  const p = app(t, { files: FILES, locales: ["fr"] });
  const reply = (styled) => ({ input: {
    welcome: "Bienvenue !", greeting: "Bonjour, %1$s ! Vous avez %2$d nouveaux messages.", apostrophe: "Ne perdez pas votre travail", styled,
    download: 'Télécharger <xliff:g id="size" example="5 MB">%1$s</xliff:g> maintenant', not_formatted: "%2$s a été invité par %1$s", "planets.0": "Mercure", "planets.1": "Vénus",
    "plurals/items": "{count, plural, one {%d élément} many {%d d'éléments} other {%d éléments}}",
  } });
  const bad = reply('Touchez <b>Enregistrer</b> pour garder <i>vos</i> <a ="https://example.com">modifications</a>');
  const good = reply("Touchez <b>Enregistrer</b> pour garder <i>vos</i> modifications");
  // Refused on both tries: the locale fails with the mismatch, and nothing is written.
  const refused = failed(p.run([], { replies: [bad, bad] }));
  assert.match(refused.stderr, /placeholder mismatch on 'styled'\. source=\[<b>,<\/b>,<i>,<\/i>\] got=\[<b>,<\/b>,<i>,<\/i>,<a ="https:\/\/example\.com">,<\/a>\] \(tags that are not markup of the source\)/);
  assert.doesNotMatch(refused.stderr, /TypeError/);
  assert.equal(p.requests().length, 2);
  assert.equal(p.exists(`${RES}/values-fr/strings.xml`), false);
  // Refused once, then corrected on the retry.
  passed(p.run([], { replies: [bad, good] }));
  assert.equal(p.requests().length, 2);
  assert.match(p.read(`${RES}/values-fr/strings.xml`), /<string name="styled">Touchez <b>Enregistrer<\/b> pour garder <i>vos<\/i> modifications<\/string>/);
});

test("Android: a target that cannot be read or rewritten is reported and left untouched while the others go ahead", (t) => {
  const p = app(t, { files: FILES, locales: ["de", "pt-BR", "pl"] });
  const dimens = '<resources>\n    <string name="welcome">Bem-vindo</string>\n    <dimen name="margin">8dp</dimen>\n</resources>\n';
  p.write(`${RES}/values-pt-rBR/strings.xml`, dimens);
  p.write(`${RES}/values-pl/strings.xml`, "<resources>\n    <string name=\"welcome\">Witamy w aplikacji, kliknij 'tak'</string>\n</resources>\n");
  const result = failed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(result.stderr, new RegExp(`${escape(shown(`${RES}/values-pt-rBR/strings.xml`))}:3: <dimen name="margin"> is not a string: autoglot rewrites this file from the source's strings and would drop it \\(move it to a file of its own\\)\n`));
  assert.match(result.stderr, new RegExp(`${escape(shown(`${RES}/values-pl/strings.xml`))}:2: <string name="welcome">: an unescaped apostrophe`));
  assert.match(result.stderr, /2 target catalogs could not be read and were left untouched: pl, pt-BR\./);
  assert.equal(p.read(`${RES}/values-pt-rBR/strings.xml`), dimens);
  assert.match(p.read(`${RES}/values-de/strings.xml`), /\[T\] Don\\'t lose/);
  // A source that cannot be read stops everything.
  p.write(`${RES}/values/strings.xml`, '<?xml version="1.0"?>\n<!DOCTYPE resources [<!ENTITY app "MyApp">]>\n<resources/>\n');
  assert.equal(failed(p.run(["--dry-run"])).stderr, `[translate] ${shown(`${RES}/values/strings.xml`)}:2: unsupported XML: a DOCTYPE (it can declare entities, which autoglot does not read; remove it)\n`);
});

test("Android: add, doctor and init name new directories the way Android does", (t) => {
  const p = app(t);
  const added = passed(cli(p, "add", "pt-PT", "he", "iw", "id", "es-419", "en", "night", "car", "pt-rBR"));
  const out = added.stdout + added.stderr;
  assert.equal(p.read(`${RES}/values-pt-rPT/strings.xml`), `<?xml version="1.0" encoding="utf-8"?>\n<resources xmlns:tools="http://schemas.android.com/tools"\n    ${XLIFF}>\n</resources>\n`);
  assert.match(out, new RegExp(`${escape(shown(`${RES}/values-iw/strings.xml`))} already exists — leaving it alone\\.`));
  assert.equal(p.exists(`${RES}/values-in/strings.xml`), true);
  assert.equal(p.exists(`${RES}/values-b+es+419/strings.xml`), true);
  assert.match(out, /"en" is the source locale\. Skipping\./);
  assert.match(out, /"night" doesn't look like an ISO locale code\. Skipping\./);
  // car is Carib for BCP 47; values-car is the car UI mode, so its directory is values-b+car.
  assert.equal(p.exists(`${RES}/values-b+car/strings.xml`), true);
  assert.match(out, new RegExp(`${escape(shown(`${RES}/values-pt-rBR/strings.xml`))} already exists — leaving it alone\\.`));
  assert.equal(p.exists(`${RES}/values-he`), false);
  const plan = passed(p.run(["--dry-run"])).stdout;
  assert.match(plan, /\[translate\] es-419 → 9 keys \(dry-run\)\n/);
  // Carib (values-b+car) has no plural rules in Node's CLDR: its groups get
  // other alone, as Android's ICU gives such a language, and a line says so.
  assert.match(plan, new RegExp(`\\[translate\\] Plural categories \\(${escape(CLDR)}\\): car other; de one, other; es-419 one, many, other; he one, two, other; id other; pl one, few, many, other; pt-BR one, many, other; pt-PT one, many, other\n\\[translate\\] This Node\\.js has no plural rules for car \\(Intl\\.PluralRules, ${escape(CLDR)}\\): plural groups are translated into it with the category other alone, as Android does for a language its ICU has no rules for\\.\n`));
  // The build's pseudo-locales are never targets.
  const pseudo = failed(cli(p, "add", "en-XA"));
  assert.match(pseudo.stdout + pseudo.stderr, /en-XA is a pseudo-locale, which the Android build generates \(values-en-rXA, values-ar-rXB\); it is never a target\./);
  assert.equal(failed(p.run(["--locales=ar-XB", "--dry-run"])).stderr, "[translate] ar-XB is a pseudo-locale, which the Android build generates (values-en-rXA, values-ar-rXB); it is never a target.\n");

  const doctor = passed(cli(p, "doctor"));
  assert.match(doctor.stdout, new RegExp(`Catalog format Android strings\\.xml, files named ${escape(shown("values-[locale]/strings.xml"))} in ${escape(shown(RES))}/\\.`));
  assert.match(doctor.stdout, /strings\.xml parses with 9 keys\./);
  assert.doesNotMatch(doctor.stdout, /Not translated/);
  assert.match(doctor.stdout, /8 target locales: /);

  const q = app(t);
  passed(spawnSync("git", ["init", "-q"], { cwd: q.cwd, encoding: "utf8" }));
  const init = passed(spawnSync(process.execPath, [CLI, "init", "--locales=it,pt_br,he"], { cwd: q.cwd, env: q.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(q.exists(`${RES}/values-it/strings.xml`), true);
  assert.equal(q.exists(`${RES}/values-pt-rBR/strings.xml`), true);
  assert.equal(q.exists(`${RES}/values-he`), false);
  assert.match(q.read(".github/workflows/translate.yml"), /    paths:\n      - "app\/src\/main\/res\/values-\*\/strings\.xml"\n      - "app\/src\/main\/res\/values\/strings\.xml"\n      - "translate\.config\.json"\n\n/);
  assert.match(init.stdout, new RegExp(`autoglot will translate and commit the \`${escape(shown(`${RES}/values-<locale>/strings.xml`))}\` files\\.`));
  assert.match(init.stdout, /Android reads them as string resources: no i18n library is needed\./);
  assert.doesNotMatch(init.stdout, /reads JSON/);
});

test("Android: the Action stages the values/<locale> catalogs and the lock, nothing else", (t) => {
  const p = app(t, {});
  const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8" })).stdout.trim();
  git("init", "-q");
  p.write("replies.json", JSON.stringify([{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }]));
  const env = p.env({ AUTOGLOT_FILES: FILES, AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated", SUMMARY_PATH: join(p.cwd, "summary.md") });
  env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
  passed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.match(p.read(`${RES}/values-iw/strings.xml`), /\[T\] Welcome to MyApp!|ברוכים/);
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.equal(git("diff", "--cached", "--name-only"), [
    `${RES}/values-de/strings.xml`, `${RES}/values-iw/strings.xml`, `${RES}/values-pl/strings.xml`, `${RES}/values-pt-rBR/strings.xml`, "translate.lock",
  ].join("\n"));
  // Two directories of one locale: the staging step says so in one line, as the run does.
  p.write(`${RES}/values-he/strings.xml`, "<resources/>\n");
  const twins = failed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.match(twins.stderr, /^\[translate\] \S*values-he[\\/]strings\.xml and \S*values-iw[\\/]strings\.xml are two files for the same locale \(he\)\. Keep one of them\.\n$/);
  // After a failed translation step, which already said so, it stages nothing and stops quietly.
  assert.equal(passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: { ...env, TRANSLATE_OUTCOME: "failure" }, encoding: "utf8", timeout: 15000 })).stderr, "");
});

describe("Android <plurals>", () => {
  const SOURCE = `<?xml version="1.0" encoding="utf-8"?>
<resources ${XLIFF}>
    <string name="items">Items</string>
    <plurals name="items">
        <item quantity="one">%d item</item>
        <item quantity="other">%d items</item>
    </plurals>
    <plurals name="files">
        <item quantity="one"><b>One</b> file in <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="other"><b>%1$d</b> files in <xliff:g id="dir">%2$s</xliff:g></item>
    </plurals>
</resources>
`;
  const plurals = (t, files = {}, config = { files: FILES }, source = SOURCE) => project(t, { "translate.config.json": config, [`${RES}/values/strings.xml`]: source, ...files });
  const group = (forms) => `{count, plural, ${Object.entries(forms).map(([category, text]) => `${category} {${text}}`).join(" ")}}`;
  const files = (forms) => group(Object.fromEntries(Object.entries(forms).map(([category, word]) => [category, `<b>%1$d</b> ${word} <xliff:g id="dir">%2$s</xliff:g>`])));

  test("each group is sent as one plural message, answered in the target's categories, checked branch by branch and written in their order", (t) => {
    const p = plurals(t, {}, { files: FILES, locales: ["pl", "ar", "ja", "fr"] });
    const polish = {
      items: "Elementy",
      "plurals/items": group({ one: "Jeden element", few: "%d elementy", many: "%d elementów", other: "%d elementu" }),
      "plurals/files": files({ one: "plik w", few: "pliki w", many: "plików w", other: "pliku w" }).replace("<b>%1$d</b> plik w", "<b>Jeden</b> plik w"),
    };
    // Two forms where Polish needs four: asked again, then written.
    const short = { ...polish, "plurals/items": group({ one: "%d element", other: "%d elementu" }) };
    passed(p.run(["--locales=pl"], { replies: [{ input: short }, { input: polish }] }));
    const [first, second] = p.requests();
    assert.deepEqual(first.payload, {
      items: "Items",
      "plurals/items": "{count, plural, one {%d item} other {%d items}}",
      "plurals/files": '{count, plural, one {<b>One</b> file in <xliff:g id="dir">%2$s</xliff:g>} other {<b>%1$d</b> files in <xliff:g id="dir">%2$s</xliff:g>}}',
    });
    assert.match(first.system, /Some values are plural messages, \{count, plural, …\} with one branch per plural category: translate each one into a plural message for Polish with exactly one branch for each of these categories, in this order: one, few, many, other\./);
    assert.equal(second.system, first.system);
    assert.equal(p.read(`${RES}/values-pl/strings.xml`), `<?xml version="1.0" encoding="utf-8"?>
<resources ${XLIFF}>
    <string name="items">Elementy</string>
    <plurals name="items">
        <item quantity="one">Jeden element</item>
        <item quantity="few">%d elementy</item>
        <item quantity="many">%d elementów</item>
        <item quantity="other">%d elementu</item>
    </plurals>
    <plurals name="files">
        <item quantity="one"><b>Jeden</b> plik w <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="few"><b>%1$d</b> pliki w <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="many"><b>%1$d</b> plików w <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="other"><b>%1$d</b> pliku w <xliff:g id="dir">%2$s</xliff:g></item>
    </plurals>
</resources>
`);
    // One lock key per group, on a plain line (pl's own until every locale has it).
    assert.deepEqual(Object.keys(p.lock().localeHashes.pl), ["items", "plurals/items", "plurals/files"]);
    assert.match(p.read("translate.lock"), /\n {4}plurals\/items: [0-9a-f]{32}\n/);

    // Arabic: all six; Japanese: other only. A reply may order its branches as it likes.
    passed(p.run(["--locales=ar"], { replies: [{ input: {
      items: "عناصر",
      "plurals/items": "{count, plural, other {%d عنصر} zero {لا عناصر} one {عنصر واحد} two {عنصران} few {%d عناصر} many {%d عنصرًا}}",
      "plurals/files": files({ zero: "ملفات في", one: "ملف في", two: "ملفان في", few: "ملفات في", many: "ملفًا في", other: "ملف في" }),
    } }] }));
    assert.match(p.read(`${RES}/values-ar/strings.xml`), /<plurals name="items">\n {8}<item quantity="zero">لا عناصر<\/item>\n {8}<item quantity="one">عنصر واحد<\/item>\n {8}<item quantity="two">عنصران<\/item>\n {8}<item quantity="few">%d عناصر<\/item>\n {8}<item quantity="many">%d عنصرًا<\/item>\n {8}<item quantity="other">%d عنصر<\/item>\n {4}<\/plurals>/);
    passed(p.run(["--locales=ja"], { replies: [{ input: { items: "項目", "plurals/items": "{count, plural, other {%d 個の項目}}", "plurals/files": files({ other: "個のファイル:" }) } }] }));
    assert.match(p.read(`${RES}/values-ja/strings.xml`), /<plurals name="items">\n {8}<item quantity="other">%d 個の項目<\/item>\n {4}<\/plurals>/);

    // French: # for the number is refused twice, and nothing is written. (The
    // error is uncaught: Node prints it with CRLF line ends on Windows.)
    const hashes = { items: "Éléments", "plurals/items": group({ one: "# élément", many: "# d'éléments", other: "# éléments" }), "plurals/files": files({ one: "fichier dans", many: "de fichiers dans", other: "fichiers dans" }) };
    assert.match(failed(p.run(["--locales=fr"], { replies: [{ input: hashes }, { input: hashes }] })).stderr, /fr: plural message for 'plurals\/items' refused: its one branch holds #, which is plain text in these messages: write the number as the source does\r?\n/);
    assert.equal(p.exists(`${RES}/values-fr/strings.xml`), false);
    // A dropped placeholder in one branch: named with its category.
    const dropped = { ...hashes, "plurals/items": group({ one: "%d élément", many: "beaucoup d'éléments", other: "%d éléments" }) };
    assert.match(failed(p.run(["--locales=fr"], { replies: [{ input: dropped }, { input: dropped }] })).stderr, /fr: placeholder mismatch on 'plurals\/items' \(many\)\. source=\[%1\$d\] got=\[\]\r?\n/);
    const french = { ...hashes, "plurals/items": group({ one: "%d élément", many: "%d d'éléments", other: "%d éléments" }) };
    passed(p.run(["--locales=fr"], { replies: [{ input: french }] }));
    assert.match(p.read(`${RES}/values-fr/strings.xml`), /<item quantity="many">%d d\\'éléments<\/item>/);
    passed(p.run(["--check"]));
  });

  test("a hand-written group without every category is adopted and kept, and named by the run, --check, --adopt and doctor; a source change has it translated in all of them", (t) => {
    const p = plurals(t, { [`${RES}/values-pl/strings.xml`]: `<resources ${XLIFF}>
    <string name="items">Elementy</string>
    <plurals name="items">
        <item quantity="one">%d element</item>
        <item quantity="other">%d elementów</item>
    </plurals>
    <plurals name="files">
        <item quantity="one"><b>Jeden</b> plik w <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="few"><b>%1$d</b> pliki w <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="many"><b>%1$d</b> plików w <xliff:g id="dir">%2$s</xliff:g></item>
        <item quantity="other"><b>%1$d</b> pliku w <xliff:g id="dir">%2$s</xliff:g></item>
    </plurals>
</resources>
` });
    const before = p.read(`${RES}/values-pl/strings.xml`);
    const note = `1 plural group without every category its language uses, kept as written: pl plurals/items (few, many). A group is translated again only when its source text changes; to have one translated now, delete it from its file. Categories from ${CLDR}.`;
    // Not before it is recorded: a run would translate it anyway.
    assert.doesNotMatch(passed(p.run(["--dry-run"])).stdout, /without every category/);
    const adopted = passed(p.run(["--adopt"]));
    assert.match(adopted.stdout, /Adopted 3 translations in 1 locale → translate\.lock/);
    assert.ok(adopted.stdout.includes(`[translate] ${note}\n`), adopted.stdout);
    // Recorded as it is: nothing is sent, the file keeps its bytes, and --check passes.
    const run = passed(p.run(["--summary-path=summary.md"], { replies: [] }));
    assert.ok(run.stdout.includes(`[translate] ${note}\n`), run.stdout);
    assert.ok(p.read("summary.md").includes(`- **Warning:** ${note}`));
    assert.deepEqual(p.requests(), []);
    assert.equal(p.read(`${RES}/values-pl/strings.xml`), before);
    const check = passed(p.run(["--check"]));
    assert.ok(check.stdout.includes(`[translate] ${note}\n[translate] All selected locales up to date.\n`), check.stdout);
    assert.ok(passed(cli(p, "doctor")).stdout.includes(note));
    // The English text changes: the group is sent and comes back with all four forms.
    p.write(`${RES}/values/strings.xml`, SOURCE.replace("%d items</item>", "%d items left</item>"));
    passed(p.run([], { replies: [{ tag: "T" }] }));
    assert.deepEqual(p.requests().map(({ payload }) => payload), [{ "plurals/items": "{count, plural, one {%d item} other {%d items left}}" }]);
    assert.match(p.read(`${RES}/values-pl/strings.xml`), /<plurals name="items">\n {8}<item quantity="one">\[T\] %d item<\/item>\n {8}<item quantity="few">\[T\] %d items left<\/item>\n {8}<item quantity="many">\[T\] %d items left<\/item>\n {8}<item quantity="other">\[T\] %d items left<\/item>\n {4}<\/plurals>\n {4}<plurals name="files">\n {8}<item quantity="one"><b>Jeden<\/b>/);
    assert.doesNotMatch(passed(p.run(["--check"])).stdout, /without every category/);
  });

  test("the categories of the Node.js that runs autoglot never decide what is sent, kept or checked", (t) => {
    // A Node.js whose CLDR has no "many" for French, as an older one might.
    const p = plurals(t, { "older-cldr.mjs": `const Rules = Intl.PluralRules;
const french = (rules) => rules.resolvedOptions().locale.split("-")[0] === "fr";
class Older extends Rules {
  resolvedOptions() {
    const options = super.resolvedOptions();
    return options.locale.split("-")[0] === "fr" ? { ...options, pluralCategories: options.pluralCategories.filter((category) => category !== "many") } : options;
  }
  select(n) {
    const category = super.select(n);
    return category === "many" && french(this) ? "other" : category;
  }
}
Intl.PluralRules = Older;
` }, { files: FILES, locales: ["fr"] }, SOURCE.replace(/\n {4}<plurals name="files">[\s\S]*?<\/plurals>/, ""));
    const older = (args, { replies } = {}) => {
      p.write("replies.json", JSON.stringify(replies ?? []));
      rmSync(join(p.cwd, "requests.jsonl"), { force: true });
      return spawnSync(process.execPath, ["--import", "./provider.mjs", "--import", "./older-cldr.mjs", CLI, ...args], { cwd: p.cwd, env: p.env({ ANTHROPIC_API_KEY: replies ? "simulated" : "" }), encoding: "utf8", timeout: 15000 });
    };
    assert.match(passed(older(["--dry-run"])).stdout, /: fr one, other\n/);
    assert.match(passed(p.run(["--dry-run"])).stdout, /: fr one, many, other\n/);

    // Translated where French has "many": the other Node.js keeps that form,
    // sends nothing, says nothing, and --check passes on both.
    passed(p.run([], { replies: [{ tag: "T" }] }));
    const written = p.read(`${RES}/values-fr/strings.xml`);
    assert.match(written, /<item quantity="many">\[T\] %d items<\/item>/);
    for (const run of [older, (args, options) => p.run(args, options)]) {
      assert.equal(passed(run(["--check"])).stdout, "[translate] source: 0 new keys, 0 modified (0 total delta)\n[translate] All selected locales up to date.\n");
      assert.match(passed(run([], { replies: [] })).stdout, /fr {5}→ up to date \(skipped\)/);
      assert.deepEqual(p.requests(), []);
      assert.equal(p.read(`${RES}/values-fr/strings.xml`), written);
    }

    // Translated where French has no "many": the other Node.js names the
    // missing form, keeps the file and sends nothing; --check passes on both.
    rmSync(join(p.cwd, RES, "values-fr"), { recursive: true });
    rmSync(join(p.cwd, "translate.lock"));
    passed(older([], { replies: [{ tag: "T" }] }));
    assert.match(older(["--check"]).stdout, /All selected locales up to date/);
    const fewer = p.read(`${RES}/values-fr/strings.xml`);
    assert.doesNotMatch(fewer, /quantity="many"/);
    const check = passed(p.run(["--check"]));
    assert.match(check.stdout, /1 plural group without every category its language uses, kept as written: fr plurals\/items \(many\)\./);
    assert.match(check.stdout, /All selected locales up to date\.\n$/);
    passed(p.run([], { replies: [] }));
    assert.deepEqual(p.requests(), []);
    assert.equal(p.read(`${RES}/values-fr/strings.xml`), fewer);
  });

  test("a source form that leaves the number out: the prompt states each language's rule, a reply that keeps the number passes, one that copies the English form is refused", (t) => {
    // NewPipe, Signal and Wikipedia write English "one" without the number.
    const files = `<resources>\n    <plurals name="files">\n        <item quantity="one">One file</item>\n        <item quantity="other">%d files</item>\n    </plurals>\n</resources>\n`;
    const p = plurals(t, {}, { files: FILES, locales: ["fr", "ru"] }, files);
    const rule = (language) => ` In ${language} no branch stands for a single number: every branch keeps every placeholder and all the markup of the source's other branch, even where the source's own form of that category writes the number as a word or a digit, or leaves it out.`;
    const copied = { "plurals/files": "{count, plural, one {Un fichier} many {%d de fichiers} other {%d fichiers}}" };
    assert.match(failed(p.run(["--locales=fr"], { replies: [{ input: copied }, { input: copied }] })).stderr, /fr: placeholder mismatch on 'plurals\/files' \(one\)\. source=\[%1\$d\] got=\[\]\r?\n/);
    assert.ok(p.requests()[0].system.includes(rule("French")), p.requests()[0].system);
    assert.equal(p.exists(`${RES}/values-fr/strings.xml`), false);
    passed(p.run(["--locales=fr"], { replies: [{ input: { "plurals/files": "{count, plural, one {%d fichier} many {%d de fichiers} other {%d fichiers}}" } }] }));
    assert.match(p.read(`${RES}/values-fr/strings.xml`), /<item quantity="one">%d fichier<\/item>/);
    // Russian one is 1, 21, 31, ...: "Один файл" would show for 21 files.
    const russian = { "plurals/files": "{count, plural, one {Один файл} few {%d файла} many {%d файлов} other {%d файла}}" };
    assert.match(failed(p.run(["--locales=ru"], { replies: [{ input: russian }, { input: russian }] })).stderr, /ru: placeholder mismatch on 'plurals\/files' \(one\)\. source=\[%1\$d\] got=\[\]\r?\n/);
    assert.ok(p.requests()[0].system.includes(rule("Russian")));
    passed(p.run(["--locales=ru"], { replies: [{ input: { "plurals/files": "{count, plural, one {%d файл} few {%d файла} many {%d файлов} other {%d файла}}" } }] }));
    // Polish one is only 1: its prompt allows the word, and the check does too.
    const q = plurals(t, {}, { files: FILES, locales: ["pl"] }, files);
    passed(q.run([], { replies: [{ input: { "plurals/files": "{count, plural, one {Jeden plik} few {%d pliki} many {%d plików} other {%d pliku}}" } }] }));
    assert.match(q.requests()[0].system, / In Polish only one stands for a single number: that branch may write the number as a word instead of its placeholder \(the count's placeholder, or the source's only placeholder\), but keeps the markup and every other placeholder of the source's other branch\. Every other branch keeps every placeholder and all the markup/);
    assert.match(q.requests()[0].system, /never as # or \{count\}/);
  });

  test("the line about groups without every category stays short for a large project", (t) => {
    const names = Array.from({ length: 60 }, (_, i) => `RemoteBackupsSettingsFragment__backup_frequency_dialog_body_${i}`);
    const source = `<resources>\n${names.map((name) => `    <plurals name="${name}">\n        <item quantity="one">%d day</item>\n        <item quantity="other">%d days</item>\n    </plurals>`).join("\n")}\n</resources>\n`;
    const target = (one, other) => `<resources>\n${names.map((name) => `    <plurals name="${name}">\n        <item quantity="one">%d ${one}</item>\n        <item quantity="other">%d ${other}</item>\n    </plurals>`).join("\n")}\n</resources>\n`;
    const locales = ["pl", "ru", "uk", "cs", "sk", "lt", "be", "ar", "ga", "sl"];
    const p = plurals(t, Object.fromEntries(locales.map((locale) => [`${RES}/values-${locale}/strings.xml`, target("x", "y")])), { files: FILES }, source);
    const line = (out) => out.split("\n").find((text) => text.includes("without every category")) ?? "";
    const adopted = passed(p.run(["--adopt"])).stdout;
    assert.match(line(adopted), /^\[translate\] 600 plural groups without every category their language uses, kept as written: ar plurals\/\S+ \([a-z, ]+\), plurals\/\S+ \([a-z, ]+\) and 58 more; be /);
    assert.match(line(adopted), /and 58 more; 300 more in 5 more locales\. A group is translated again/);
    for (const out of [adopted, passed(p.run(["--check"])).stdout, passed(p.run(["--summary-path=summary.md"], { replies: [] })).stdout, passed(cli(p, "doctor")).stdout]) {
      // Five locales with two names each, however many groups there are.
      assert.ok(line(out).length > 0 && line(out).length < 1500, `${line(out).length} characters`);
    }
    // The summary the Action posts as a comment, far below GitHub's 65,536 characters.
    assert.ok(p.read("summary.md").length < 2000, `${p.read("summary.md").length} characters`);
  });

  test("a language this Node.js has no plural rules for gets other alone, as Android does, named once", (t) => {
    const p = plurals(t, {}, { files: FILES, locales: ["tlh"] });
    const note = `This Node.js has no plural rules for tlh (Intl.PluralRules, ${CLDR}): plural groups are translated into it with the category other alone, as Android does for a language its ICU has no rules for.`;
    const plan = passed(p.run(["--dry-run"])).stdout;
    assert.ok(plan.includes(`[translate] Plural categories (${CLDR}): tlh other\n[translate] ${note}\n`), plan);
    const run = passed(p.run(["--summary-path=summary.md"], { replies: [{ tag: "T" }] }));
    assert.equal(run.stdout.split(note).length, 2);
    assert.ok(p.read("summary.md").includes(`- **Warning:** ${note}`));
    assert.match(p.requests()[0].system, /in this order: other\. .* In Klingon no branch stands for a single number: every branch keeps every placeholder/);
    assert.match(p.read(`${RES}/values-tlh/strings.xml`), /<plurals name="items">\n {8}<item quantity="other">\[T\] %d items<\/item>\n {4}<\/plurals>/);
    passed(p.run(["--check"]));
  });

  test("a Node.js without plural rules (small-icu) stops a run that would send a group, before anything is sent", (t) => {
    // As in a Node.js built with small-icu: plural rules for English alone.
    const smallIcu = `const real = Intl.PluralRules.supportedLocalesOf.bind(Intl.PluralRules);
Intl.PluralRules.supportedLocalesOf = (locales, options) => real(locales, options).filter((locale) => /^en\\b/.test(locale));
`;
    const p = plurals(t, { "small-icu.mjs": smallIcu }, { files: FILES, locales: ["de", "pl"] });
    const run = (args, { replies } = {}) => {
      p.write("replies.json", JSON.stringify(replies ?? []));
      rmSync(join(p.cwd, "requests.jsonl"), { force: true });
      return spawnSync(process.execPath, ["--import", "./provider.mjs", "--import", "./small-icu.mjs", CLI, ...args], { cwd: p.cwd, env: p.env({ ANTHROPIC_API_KEY: replies ? "simulated" : "" }), encoding: "utf8", timeout: 15000 });
    };
    const message = `[translate] This Node.js has no plural rules (built with small-icu or without Intl: Intl.PluralRules does not know German, French and Polish), so plural groups cannot be given the forms each language needs. Nothing was sent or written. Use an official Node.js build, which has full ICU (${CLDR}).\n`;
    for (const args of [[], ["--dry-run"]]) {
      const stopped = failed(run(args, { replies: [{ tag: "T" }, { tag: "T" }] }));
      assert.equal(stopped.stderr, message, args.join(" "));
      assert.deepEqual(p.requests(), []);
      assert.equal(p.exists(`${RES}/values-de/strings.xml`), false);
      assert.equal(p.exists("translate.lock"), false);
    }
    // Nothing that needs plural rules runs on: --check, --adopt, and a run with no group to send.
    failed(run(["--check"]));
    passed(run(["--adopt"]));
    p.write(`${RES}/values/strings.xml`, '<resources>\n    <string name="items">Items</string>\n</resources>\n');
    passed(run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.equal(p.requests().length, 2);
  });

  test("a plural group counts as its categories toward the chunk size; a catalog without groups is chunked as before", (t) => {
    const source = `<resources>\n    <string name="a">A</string>\n    <plurals name="x"><item quantity="one">%d x</item><item quantity="other">%d xs</item></plurals>\n    <string name="b">B</string>\n    <plurals name="y"><item quantity="one">%d y</item><item quantity="other">%d ys</item></plurals>\n    <string name="c">C</string>\n</resources>\n`;
    const p = plurals(t, {}, { files: FILES, locales: ["pl"], chunkSize: 6 }, source);
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
    // Polish has four categories: a + x (4) + b = 6, then y (4) + c.
    assert.deepEqual(p.requests().map(({ payload }) => Object.keys(payload)), [["a", "plurals/x", "b"], ["plurals/y", "c"]]);
    p.write("translate.config.json", JSON.stringify({ files: FILES, locales: ["ja"], chunkSize: 2 }));
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    // Japanese has one: every key counts 1, as without groups.
    assert.deepEqual(p.requests().map(({ payload }) => Object.keys(payload)), [["a", "plurals/x"], ["b", "plurals/y"], ["c"]]);
    // A group heavier than the chunk size is sent on its own.
    p.write("translate.config.json", JSON.stringify({ files: FILES, locales: ["ar"], chunkSize: 4 }));
    passed(p.run([], { replies: Array(5).fill({ tag: "T" }) }));
    assert.deepEqual(p.requests().map(({ payload }) => Object.keys(payload)), [["a"], ["plurals/x"], ["b"], ["plurals/y"], ["c"]]);
  });

  test("a translated file's group that is no message is named when a run replaces it", (t) => {
    const p = plurals(t, { [`${RES}/values-de/strings.xml`]: `<resources>\n    <plurals name="items">\n        <item quantity="one">@string/items</item>\n        <item quantity="other">%d Elemente</item>\n    </plurals>\n    <plurals name="files" translatable="false">\n        <item quantity="other">%d Dateien</item>\n    </plurals>\n</resources>\n` });
    const note = `In ${shown(`${RES}/values-de/strings.xml`)}, 2 <plurals> items (an item is a reference), files (translatable="false") cannot be read as plural messages: a run replaces them with a translation of the source's group.`;
    assert.ok(passed(p.run(["--dry-run"])).stdout.includes(`[translate] ${note}\n`));
    // --check, --adopt and doctor name them too.
    assert.ok(failed(p.run(["--check"])).stdout.includes(`[translate] ${note}\n`));
    assert.ok(passed(p.run(["--adopt", "--dry-run"])).stdout.includes(`[translate] ${note}\n`));
    assert.ok(passed(cli(p, "doctor")).stdout.includes(note));
    const run = passed(p.run(["--summary-path=summary.md"], { replies: [{ tag: "T" }] }));
    assert.equal(run.stdout.split(note).length, 2);
    assert.ok(p.read("summary.md").includes("cannot be read as plural messages"));
    assert.match(p.read(`${RES}/values-de/strings.xml`), /<plurals name="items">\n {8}<item quantity="one">\[T\] %d item<\/item>/);
    // Once replaced, they are messages: nothing more to say.
    assert.doesNotMatch(passed(p.run(["--dry-run"])).stdout, /cannot be read as plural messages/);
    assert.doesNotMatch(passed(cli(p, "doctor")).stdout, /cannot be read as plural messages/);
  });

  test("--adopt counts what a run would remove from a file it does not adopt without the <plurals> a run keeps", (t) => {
    const p = plurals(t, { [`${RES}/values-de/strings.xml`]: `<resources>\n    <string name="x">X</string>\n    <string name="y">Y</string>\n    <plurals name="gone"><item quantity="other">%d weg</item></plurals>\n    <plurals name="old"><item quantity="other">%d alt</item></plurals>\n</resources>\n` });
    const adopted = passed(p.run(["--adopt"])).stdout;
    assert.match(adopted, /Be aware that the next run then removes the 2 of its 4 messages that the source catalog does not have\./);
  });

  test("a <string> and a <plurals> of one name are two messages (Signal has them)", (t) => {
    const name = "RemoteBackupsSettingsFragment__backup_frequency_dialog_body";
    const p = project(t, {
      "translate.config.json": { files: FILES },
      [`${RES}/values/strings.xml`]: `<resources>\n    <string name="${name}">Choose how often to back up</string>\n    <plurals name="${name}">\n        <item quantity="one">Back up every day</item>\n        <item quantity="other">Back up every %d days</item>\n    </plurals>\n</resources>\n`,
      [`${RES}/values-de/strings.xml`]: "<resources/>\n",
    });
    passed(p.run([], { replies: [{ tag: "T" }] }));
    assert.deepEqual(Object.keys(p.requests()[0].payload), [name, `plurals/${name}`]);
    assert.equal(p.read(`${RES}/values-de/strings.xml`), `<resources>\n    <string name="${name}">[T] Choose how often to back up</string>\n    <plurals name="${name}">\n        <item quantity="one">[T] Back up every day</item>\n        <item quantity="other">[T] Back up every %d days</item>\n    </plurals>\n</resources>\n`);
    assert.deepEqual(Object.keys(p.lock().hashes), [name, `plurals/${name}`]);
    passed(p.run(["--check"]));
  });

  test("a group that cannot be one message is named and left alone, and a translated file keeps its own copy", (t) => {
    const p = project(t, {
      "translate.config.json": { files: FILES },
      [`${RES}/values/strings.xml`]: `<resources>
    <string name="title">Title</string>
    <plurals name="refs">
        <item quantity="one">@string/title</item>
        <item quantity="other">%d titles</item>
    </plurals>
    <plurals name="braces">
        <item quantity="other">%d { open</item>
    </plurals>
    <plurals name="fixed" translatable="false">
        <item quantity="other">%d km</item>
    </plurals>
</resources>
`,
      [`${RES}/values-de/strings.xml`]: `<resources>
    <plurals name="refs">
        <item quantity="other">%d Titel</item>
    </plurals>
    <plurals name="fixed">
        <item quantity="other">%d Kilometer</item>
    </plurals>
</resources>
`,
    });
    const plan = passed(p.run(["--dry-run"])).stdout;
    assert.match(plan, new RegExp(`\\[translate\\] Not translated: 2 <plurals> refs \\(an item is a reference\\), braces \\(\\{ or \\} that do not pair up\\) in ${escape(shown(`${RES}/values/strings.xml`))} \\(such a group cannot be sent as one plural message: each translated file keeps its own copy as written\\)\\.\n`));
    assert.match(plan, new RegExp(`\\[translate\\] Kept as written in ${escape(shown(`${RES}/values-de/strings.xml`))}: <plurals> refs \\(an item is a reference in the source\\), <plurals> fixed \\(translatable="false" in the source\\)\\.\n`));
    assert.doesNotMatch(plan, /Plural categories/);
    passed(p.run([], { replies: [{ tag: "T" }] }));
    assert.deepEqual(p.requests().map(({ payload }) => payload), [{ title: "Title" }]);
    assert.equal(p.read(`${RES}/values-de/strings.xml`), `<resources>
    <string name="title">[T] Title</string>
    <plurals name="refs">
        <item quantity="other">%d Titel</item>
    </plurals>
    <plurals name="fixed">
        <item quantity="other">%d Kilometer</item>
    </plurals>
</resources>
`);
    // A target group whose braces do not pair up, where the source's group is translated, is refused and left alone.
    p.write(`${RES}/values/strings.xml`, SOURCE);
    const broken = `<resources>\n    <plurals name="items">\n        <item quantity="other">%d { Elemente</item>\n    </plurals>\n</resources>\n`;
    p.write(`${RES}/values-de/strings.xml`, broken);
    const result = failed(p.run([], { replies: [] }));
    assert.match(result.stderr, new RegExp(`${escape(shown(`${RES}/values-de/strings.xml`))}:2: <plurals name="items"> has an item with \\{ or \\} that do not pair up, so it cannot be read as one plural message, and a run would replace it with a new translation \\(write the braces in pairs\\)\n`));
    assert.equal(p.read(`${RES}/values-de/strings.xml`), broken);
  });
});

test("examples/android-xml prints the dry run its README shows, with no key and no write", (t) => {
  const example = fileURLToPath(new URL("../examples/android-xml/", import.meta.url));
  const temp = project(t, {}).cwd;
  const target = join(example, "app", "src", "main", "res", "values-de", "strings.xml");
  const before = readFileSync(target);
  const result = passed(spawnSync(process.execPath, [CLI, "--dry-run"], {
    cwd: example, env: safeEnv({ TMPDIR: temp, TEMP: temp, CI: "", GITHUB_STEP_SUMMARY: "" }), encoding: "utf8", timeout: 15000,
  }));
  // A Windows checkout may have CRLF line endings.
  const readme = readFileSync(join(example, "README.md"), "utf8").replaceAll("\r\n", "\n");
  const expected = /The dry run exits with status `0` and prints these lines\.[^\n]*\n\n```text\n([^`]+)```/.exec(readme)[1];
  // The README shows one Node.js; the line names the one that runs.
  assert.equal(result.stdout, expected.replace(/\(Node [^,]+, CLDR [^)]+\)/, `(${CLDR})`));
  assert.equal(result.stderr, "");
  assert.equal(existsSync(join(example, "translate.lock")), false);
  assert.deepEqual(readFileSync(target), before);

  // Adopted, the hand-written Polish group is kept and named, as the README says.
  const copy = join(temp, "example");
  cpSync(example, copy, { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: copy, env: safeEnv({ TMPDIR: temp, TEMP: temp, CI: "", GITHUB_STEP_SUMMARY: "" }), encoding: "utf8", timeout: 15000 });
  passed(run("--adopt"));
  const note = /`(1 plural group without every category its language uses, kept as written: [^`]+)`/.exec(readme)[1];
  for (const args of [["--dry-run"], ["--check"], ["doctor"]]) {
    const result = run(...args);
    assert.ok(result.stdout.includes(note), `${args}: ${result.stdout}`);
  }
});
