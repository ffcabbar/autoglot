// One directory per locale: "files": "locales/[locale]/translation.json".
// Pattern parsing and discovery, then end-to-end runs of the CLI against a
// simulated provider for JSON, YAML, ARB and .properties. Nothing here
// reaches a network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { blockedMessage, catalogLayout, parsePattern } from "../bin/catalogs.mjs";
import { resolvePaths } from "../bin/config.mjs";
import { FORMATS } from "../bin/formats/index.mjs";
import { hash } from "../bin/helpers.mjs";
import * as common from "../bin/templates/common.mjs";
import { ACTION_CLI, CLI, project } from "./fixtures/cli-fixture.mjs";
import { safeEnv } from "./fixtures/test-env.mjs";

const [json, arb, yaml, properties] = FORMATS;

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}
function failed(result, status = 1) {
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
}
const payloads = (p) => p.requests().map(({ payload }) => payload);
// The payload of every request, keyed by the locale it was for.
const sent = (p) => Object.fromEntries(p.requests().map(({ user, payload }) => [/\(([^)]+)\)\.\n/.exec(user)[1], payload]));
const cli = (p, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 });
// A path as the CLI prints it, relative to the project, with this platform's separator.
const shown = (path) => join(...path.split("/"));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A scratch directory with the given files, for the layout tests.
function scratch(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "autoglot-dirs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, ...path.split("/"));
    if (content === null) {
      mkdirSync(full, { recursive: true });
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

// --- the pattern -------------------------------------------------------------
describe("a [locale] directory in the files pattern", () => {
  test("is parsed into the directory of locale directories and the fixed path of the file in each", () => {
    assert.deepEqual(parsePattern(join("public", "locales", "[locale]", "common.json")), { dir: join("public", "locales"), prefix: "", suffix: "", rest: ["common.json"] });
    assert.deepEqual(parsePattern(join("config", "locales", "[locale]", "LC", "main.yml")), { dir: join("config", "locales"), prefix: "", suffix: "", rest: ["LC", "main.yml"] });
    assert.deepEqual(parsePattern(join("[locale]", "app.arb")), { dir: ".", prefix: "", suffix: "", rest: ["app.arb"] });
    // The file name pattern is what it was.
    assert.deepEqual(parsePattern(join("lib", "l10n", "app_[locale].arb")), { dir: join("lib", "l10n"), prefix: "app_", suffix: ".arb" });
  });

  test("is refused twice, next to a [locale] file name, as part of a directory name, or without a known file type", () => {
    const examples = 'for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json"';
    assert.throws(() => parsePattern("locales/[locale]/[locale]/common.json"), {
      message: `"files" (locales/[locale]/[locale]/common.json) must contain [locale] exactly once: in the file name or as one directory name, ${examples}.`,
    });
    assert.throws(() => parsePattern("locales/[locale]/app_[locale].json"), {
      message: `"files" (locales/[locale]/app_[locale].json) has [locale] in a directory name and in the file name. Use it once, in one of the two, ${examples}.`,
    });
    assert.throws(() => parsePattern("res/values-[locale]/strings.properties"), {
      message: '"files" (res/values-[locale]/strings.properties) has [locale] inside the directory name values-[locale]. As a directory, [locale] must be the whole name, as in "locales/[locale]/common.json", except for Apple .strings files in "[locale].lproj" directories, as in "MyApp/[locale].lproj/Localizable.strings", and Android string resources in "values-[locale]" directories, as in "app/src/main/res/values-[locale]/strings.xml".',
    });
    // [locale].lproj is for Apple .strings files only, and other text around the locale for none.
    for (const pattern of ["App/[locale].lproj/Localizable.json", "res/values-[locale]/Localizable.strings", "App/[locale].LPROJ/Localizable.strings", "App/x[locale].lproj/Localizable.strings"]) {
      assert.throws(() => parsePattern(pattern), /has \[locale\] inside the directory name .*except for Apple \.strings files in "\[locale\]\.lproj" directories/);
    }
    assert.throws(() => parsePattern("App/[locale].lproj/Localizable.stringsdict"), /^Error: Unsupported catalog file type "\.stringsdict"/);
    assert.throws(() => parsePattern("locales/[locale]/common"), /^Error: Unsupported catalog file type "\(no extension\)"/);
    assert.throws(() => parsePattern("locales/[locale]/messages.po"), /^Error: Unsupported catalog file type "\.po"/);
  });

  test("is checked as written: no wildcard, no .. after [locale]; a .. before it resolves like any path", (t) => {
    const dir = scratch(t, {});
    const config = (files) => {
      writeFileSync(join(dir, "translate.config.json"), JSON.stringify({ files }));
      return resolvePaths({}, dir);
    };
    const examples = 'for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json"';
    for (const [pattern, wildcard] of [["locales/[locale]/*.json", "*"], ["locales/[locale]/**/common.json", "*"], ["locales/*/common.json", "*"], ["locales/[locale]/common?.json", "?"], ["locales/*.json", "*"]]) {
      const message = `"files" (${pattern}) contains a wildcard (${wildcard}). Name the files with placeholders instead: [locale] in the file name or as a directory name, ${examples}, and for several files per locale [namespace] as the file name, as in "public/locales/[locale]/[namespace].json".`;
      assert.throws(() => config(pattern), { message });
      assert.throws(() => resolvePaths({ files: pattern }, dir), { message });
    }
    assert.throws(() => config("locales/[locale]/../common.json"), {
      message: '"files" (locales/[locale]/../common.json) has ".." after [locale]. The path from the locale directory to the file must lead down into it, as in "locales/[locale]/common.json".',
    });
    assert.throws(() => resolvePaths({ files: "locales/[locale]/sub/../../x.json" }, dir), /has "\.\." after \[locale\]/);
    // A pattern with [locale] in the file name is read as it always was: "*" is a character there.
    assert.equal(config("lib/*/app_[locale].arb").files, join(dir, "lib", "*", "app_[locale].arb"));
    // Before [locale], ".." is resolved against the config's directory, as for a file name pattern.
    const outside = config("../shared/locales/[locale]/common.json");
    assert.equal(outside.source, join(dirname(dir), "shared", "locales", "en", "common.json"));
    assert.equal(outside.messagesDir, join(dirname(dir), "shared", "locales"));
    // Only the pattern as written is checked: the directory the project is in may hold any character.
    const odd = join(tmpdir(), "autoglot-a*b?c-not-created");
    assert.equal(resolvePaths({ files: "locales/[locale]/common.json" }, odd).source, join(odd, "locales", "en", "common.json"));
  });

  test("names the source with en, and takes a messagesDir only when it is the directory of the locale directories", (t) => {
    const dir = scratch(t, {});
    const config = (body) => {
      writeFileSync(join(dir, "translate.config.json"), JSON.stringify(body));
      return resolvePaths({}, dir);
    };
    let paths = config({ files: "public/locales/[locale]/common.json" });
    assert.deepEqual([paths.source, paths.messagesDir, paths.files], [join(dir, "public", "locales", "en", "common.json"), join(dir, "public", "locales"), join(dir, "public", "locales", "[locale]", "common.json")]);
    paths = config({ files: "public/locales/[locale]/common.json", messagesDir: "public/locales", source: "public/locales/en-US/common.json" });
    assert.equal(paths.source, join(dir, "public", "locales", "en-US", "common.json"));
    assert.throws(() => config({ files: "public/locales/[locale]/common.json", messagesDir: "public/locales/en" }), {
      message: `"files" (${join(dir, "public", "locales", "[locale]", "common.json")}) and "messagesDir" (${join(dir, "public", "locales", "en")}) name different directories. Remove "messagesDir": with "files", the directory is the pattern's, the one that holds the [locale] directories (${join(dir, "public", "locales")}).`,
    });
    assert.throws(() => config({ files: "public/locales/[locale]/common.json", source: "public/locales/en/common.yml" }), /have different file extensions/);
  });
});

// --- discovery ---------------------------------------------------------------
describe("one directory per locale: which directories are catalogs", () => {
  const layoutOf = (dir, extra = {}) => catalogLayout({
    source: join(dir, "locales", "en", "translation.json"), messagesDir: join(dir, "locales"), files: join(dir, "locales", "[locale]", "translation.json"), ...extra,
  });

  test("a directory named like a locale that holds the file; not other directories, not locale directories without it", (t) => {
    const dir = scratch(t, {
      "locales/en/translation.json": "{}",
      "locales/de/translation.json": "{}",
      "locales/pt-BR/translation.json": "{}",
      "locales/nav/translation.json": "{}",
      "locales/common/translation.json": "{}",
      "locales/shared/translation.json": "{}",
      "locales/assets/logo.svg": "<svg/>",
      "locales/fr/other.json": "{}",
      "locales/es": null,
      "locales/it.json": "{}",
      "locales/translation.json": "{}",
    });
    const layout = layoutOf(dir);
    assert.equal(layout.format, json);
    assert.equal(layout.legacyJson, false);
    assert.equal(layout.localeDirs, true);
    assert.deepEqual(layout.rest, ["translation.json"]);
    assert.equal(layout.pattern, join("[locale]", "translation.json"));
    assert.equal(layout.sourceLocale, "en");
    assert.equal(layout.pathFor("de"), join(dir, "locales", "de", "translation.json"));
    // "nav" is a language code (Navajo): whether it is a translation is the run's to judge by its keys.
    assert.deepEqual(layout.list(), ["de", "en", "nav", "pt-BR"]);
    assert.equal(layout.isSource("en", join(dir, "locales", "en", "translation.json")), true);
    assert.equal(layout.isSource("de", join(dir, "locales", "en", "translation.json")), false);
    assert.equal(layout.blockedPath("de"), null);
    assert.equal(layout.blockedPath("ja"), null);
  });

  test("two spellings of one locale with the file are refused; one of them without it is not a catalog", (t) => {
    const dir = scratch(t, { "locales/en/translation.json": "{}", "locales/pt-BR/translation.json": "{}", "locales/pt_BR/translation.json": "{}" });
    const twins = [join(dir, "locales", "pt-BR", "translation.json"), join(dir, "locales", "pt_BR", "translation.json")];
    assert.throws(() => layoutOf(dir).list(), (error) => {
      assert.ok([`${twins[0]} and ${twins[1]}`, `${twins[1]} and ${twins[0]}`].map((both) => `${both} are two files for the same locale. Keep one of them.`).includes(error.message), error.message);
      return true;
    });
    rmSync(join(dir, "locales", "pt_BR", "translation.json"));
    assert.deepEqual(layoutOf(dir).list(), ["en", "pt-BR"]);
    assert.equal(layoutOf(dir).resolveName("pt_br"), "pt-BR");
  });

  test("a new locale directory is spelled as the format's tools spell it, unless the locale already has a directory", (t) => {
    const dir = scratch(t, { "locales/en/translation.json": "{}", "locales/zh_Hant/notes.txt": "x", "locales/DE/translation.json": "{}" });
    const at = (ext) => catalogLayout({ source: join(dir, "locales", "en", `translation${ext}`), messagesDir: join(dir, "locales"), files: join(dir, "locales", "[locale]", `translation${ext}`) });
    // i18next and next-i18next write pt-BR, Rails pt-BR, Flutter and Java pt_BR.
    assert.deepEqual([".json", ".yml", ".arb", ".properties"].map((ext) => at(ext).resolveName("pt_br")), ["pt-BR", "pt-BR", "pt_BR", "pt_BR"]);
    assert.deepEqual([".json", ".yml", ".arb", ".properties"].map((ext) => at(ext).resolveName("zh-hans-cn")), ["zh-Hans-CN", "zh-Hans-CN", "zh_Hans_CN", "zh_Hans_CN"]);
    // An existing directory of the locale keeps its spelling, with or without the file in it.
    assert.equal(at(".json").resolveName("zh-hant"), "zh_Hant");
    assert.equal(at(".json").resolveName("de"), "DE");
    // A JSON file name pattern keeps the separator as given, as before.
    assert.equal(catalogLayout({ source: join(dir, "en.json"), messagesDir: dir, files: join(dir, "app_[locale].json") }).resolveName("pt_br"), "pt_BR");
  });

  test('"locales" lists exactly the targets, and a listed locale without its directory is created there', (t) => {
    const dir = scratch(t, { "locales/en/translation.json": "{}", "locales/de/translation.json": "{}", "locales/nav/translation.json": "{}", "locales/pt_BR/notes.txt": "x" });
    const layout = layoutOf(dir, { locales: ["de", "pt-BR", "fr"] });
    assert.deepEqual(layout.list(), ["de", "fr", "pt_BR"]);
    assert.equal(layout.allowlist("nav"), false);
  });

  test("a file where a locale directory belongs is reported by path", (t) => {
    const dir = scratch(t, { "locales/en/translation.json": "{}", "locales/de": "not a directory", "nested/en/sub/x.yml": "a: b\n", "nested/fr/sub": "file" });
    assert.deepEqual(layoutOf(dir).blockedPath("de"), { path: join(dir, "locales", "de"), reason: "file" });
    assert.deepEqual(layoutOf(dir).list(), ["en"]);
    const nested = catalogLayout({ source: join(dir, "nested", "en", "sub", "x.yml"), messagesDir: join(dir, "nested"), files: join(dir, "nested", "[locale]", "sub", "x.yml") });
    assert.equal(nested.sourceLocale, "en");
    assert.deepEqual(nested.blockedPath("fr"), { path: join(dir, "nested", "fr", "sub"), reason: "file" });
    assert.equal(nested.pathFor("fr"), join(dir, "nested", "fr", "sub", "x.yml"));
  });

  test("a directory where the catalog file belongs, or a link to nothing where a locale directory belongs, is reported", (t) => {
    const dir = scratch(t, { "locales/en/translation.json": "{}", "locales/es/translation.json": null, "locales/fr/translation.json": "{}" });
    symlinkSync(join(dir, "missing"), join(dir, "locales", "ja"), "junction");
    const layout = layoutOf(dir);
    assert.deepEqual(layout.blockedPath("es"), { path: join(dir, "locales", "es", "translation.json"), reason: "directory" });
    assert.deepEqual(layout.blockedPath("ja"), { path: join(dir, "locales", "ja"), reason: "link" });
    assert.equal(layout.blockedPath("fr"), null);
    // The directory where the file belongs is listed, so the run can report it; the link to nothing is not.
    assert.deepEqual(layout.list(), ["en", "es", "fr"]);
  });

  test("a source outside the pattern has no locale; the file name layouts answer as before", (t) => {
    const dir = scratch(t, {});
    assert.equal(catalogLayout({ source: join(dir, "src", "en.json"), messagesDir: join(dir, "locales"), files: join(dir, "locales", "[locale]", "translation.json") }).sourceLocale, null);
    const flat = catalogLayout({ source: join(dir, "l10n", "app_en.arb"), messagesDir: join(dir, "l10n"), files: join(dir, "l10n", "app_[locale].arb") });
    assert.deepEqual([flat.localeDirs, flat.rest, flat.blockedPath("de"), flat.pattern], [false, null, null, "app_[locale].arb"]);
    // By file name, as always: a file of the same name in another directory counts as the source.
    assert.equal(flat.isSource("en", join(dir, "elsewhere", "app_en.arb")), true);
    const legacy = catalogLayout({ source: join(dir, "messages", "en.json"), messagesDir: join(dir, "messages") });
    assert.deepEqual([legacy.legacyJson, legacy.localeDirs, legacy.isSource("en", join(dir, "messages", "en.json"))], [true, false, true]);
  });

  test("a source outside the pattern that ends in <locale>/<file> names its locale, and that directory is the source", (t) => {
    const dir = scratch(t, { "locales/en": null, "locales/pt_BR": null });
    const source = join(dir, "shared", "locales", "en", "common.json");
    const layout = catalogLayout({ source, messagesDir: join(dir, "locales"), files: join(dir, "locales", "[locale]", "common.json") });
    assert.equal(layout.sourceLocale, "en");
    assert.deepEqual(["en", "EN", "de", "en-US"].map((locale) => layout.isSource(locale, source)), [true, true, false, false]);
    // The same tail with several segments after [locale]; the locale's directory is spelled pt_BR.
    const nested = catalogLayout({ source: join(dir, "shared", "pt-BR", "LC", "main.yml"), messagesDir: join(dir, "locales"), files: join(dir, "locales", "[locale]", "LC", "main.yml") });
    assert.equal(nested.sourceLocale, "pt-BR");
    assert.equal(nested.isSource("pt_BR", join(dir, "shared", "pt-BR", "LC", "main.yml")), true);
    // Another file name protects nothing, as in the file name layouts.
    const other = catalogLayout({ source: join(dir, "shared", "en", "strings.json"), messagesDir: join(dir, "locales"), files: join(dir, "locales", "[locale]", "common.json") });
    assert.deepEqual([other.sourceLocale, other.isSource("en", join(dir, "shared", "en", "strings.json"))], [null, false]);
  });

  test("a link to nothing is named without the separator its target may end with", (t) => {
    const dir = scratch(t, {});
    // Node 20 on Windows reads a junction's target back with a trailing backslash.
    symlinkSync(join(dir, "missing") + sep, join(dir, "ja"), "junction");
    const message = blockedMessage({ path: join(dir, "ja"), reason: "link" }, join(dir, "ja", "x.json"));
    assert.ok(message.startsWith(`${join(dir, "ja")} is a symbolic link to `), message);
    assert.match(message, /missing, which does not exist, so /);
  });

  test("a source in an unrelated folder named like a language code names no source locale", (t) => {
    const dir = scratch(t, { "public/locales/de/common.json": "{}", "lib/l10n/de/app.arb": "{}" });
    const at = (source, files) => catalogLayout({ source: join(dir, ...source.split("/")), messagesDir: join(dir, ...files.split("/").slice(0, -2)), files: join(dir, ...files.split("/")) });
    // "src" is Sardinian and "new" is Newari, but neither has a directory next to the targets.
    for (const [source, files] of [["src/common.json", "public/locales/[locale]/common.json"], ["new/common.json", "public/locales/[locale]/common.json"], ["lib/src/app.arb", "lib/l10n/[locale]/app.arb"]]) {
      assert.equal(at(source, files).sourceLocale, null, source);
    }
    // A stray src/ directory next to the targets would still not be taken for a target.
    assert.equal(at("src/common.json", "public/locales/[locale]/common.json").isSource("src", join(dir, "src", "common.json")), true);
    // A source inside the pattern names its locale, with or without targets next to it.
    assert.equal(at("public/locales/en/common.json", "public/locales/[locale]/common.json").sourceLocale, "en");
  });
});

// --- JSON: i18next and next-i18next ------------------------------------------
const I18NEXT_SOURCE = { home: { title: "Welcome", cta: "Hello {{name}}" }, footer: "Bye" };

function i18next(t, extra = {}) {
  return project(t, {
    "translate.config.json": { files: "locales/[locale]/translation.json" },
    "locales/en/translation.json": I18NEXT_SOURCE,
    "locales/de/translation.json": "{}\n",
    "locales/pt_BR/translation.json": "{}\n",
    // A language code (Navajo) holding something else, a directory that is not a locale, and
    // a locale directory without the catalog file.
    "locales/nav/translation.json": { logo: "Logo", menu: "Menu", search: "Search" },
    "locales/common/translation.json": { shared: "Shared" },
    "locales/assets/logo.svg": "<svg/>",
    "locales/fr/notes.txt": "not a catalog\n",
    ...extra,
  });
}

test("JSON: locales/[locale]/translation.json is translated, replayed and updated one key at a time", (t) => {
  const p = i18next(t);
  const plan = passed(p.run(["--dry-run"]));
  assert.match(plan.stdout, /de\s+→ 3 keys \(dry-run\)\n/);
  assert.match(plan.stdout, /pt_BR\s+→ 3 keys \(dry-run\)\n/);
  assert.doesNotMatch(plan.stdout, /(fr|nav|common|assets|en)\s+→/);
  assert.match(plan.stderr, new RegExp(`^\\[translate\\] Skipping ${escape(shown("locales/nav/translation.json"))}: fewer than half of its keys are keys of the source catalog`, "m"));
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: de, pt_BR\n/);

  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  const all = { "home.title": "Welcome", "home.cta": "Hello {{name}}", footer: "Bye" };
  assert.deepEqual(sent(p), { de: all, pt_BR: all });
  // The source locale comes from its directory.
  assert.deepEqual(p.requests().map(({ system }) => /from (.+?) into (.+?)\./.exec(system).slice(1)).sort(), [["English", "Brazilian Portuguese"], ["English", "German"]]);
  const translated = JSON.stringify({ home: { title: "[T] Welcome", cta: "[T] Hello {{name}}" }, footer: "[T] Bye" }, null, 2) + "\n";
  assert.equal(p.read("locales/de/translation.json"), translated);
  assert.equal(p.read("locales/pt_BR/translation.json"), translated);
  assert.equal(p.read("locales/en/translation.json"), JSON.stringify(I18NEXT_SOURCE));
  assert.equal(p.read("locales/nav/translation.json"), JSON.stringify({ logo: "Logo", menu: "Menu", search: "Search" }));
  assert.equal(p.read("locales/common/translation.json"), JSON.stringify({ shared: "Shared" }));
  assert.equal(p.exists("locales/fr/translation.json"), false);
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: locales/en/translation.json", "hashes:",
    `  home.title: ${hash("Welcome")}`, `  home.cta: ${hash("Hello {{name}}")}`, `  footer: ${hash("Bye")}`, "",
  ].join("\n"));

  // Replay: nothing to send.
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));

  // One edited source string is the only thing sent again.
  p.write("locales/en/translation.json", JSON.stringify({ ...I18NEXT_SOURCE, footer: "Goodbye" }));
  assert.match(failed(p.run(["--check"])).stdout, /Delta keys: footer\n[^]*Locales needing updates: de, pt_BR\n/);
  passed(p.run([], { replies: [{ tag: "U" }, { tag: "U" }] }));
  assert.deepEqual(payloads(p), [{ footer: "Goodbye" }, { footer: "Goodbye" }]);
  assert.match(p.read("locales/de/translation.json"), /"title": "\[T\] Welcome",[^]*"footer": "\[U\] Goodbye"\n/);
  passed(p.run(["--check"]));
});

test("JSON: --locales takes either spelling, never the source or a directory that is not a target", (t) => {
  const p = i18next(t);
  passed(p.run(["--locales=pt-BR"], { replies: [{ tag: "T" }] }));
  assert.deepEqual(Object.keys(sent(p)), ["pt_BR"]);
  assert.equal(p.lock().localeHashes.pt_BR["home.title"], hash("Welcome"));
  passed(p.run(["--check", "--locales=PT_br"]));
  assert.match(failed(p.run(["--check", "--locales=DE"])).stdout, /Locales needing updates: de\n/);
  for (const locale of ["en", "EN", "common", "assets"]) {
    assert.match(failed(p.run([`--locales=${locale}`], { replies: [{ tag: "X" }] })).stderr, new RegExp(`Invalid target locale '${locale}'`));
  }
  // nav has the catalog file but not the catalog's keys.
  assert.match(failed(p.run(["--locales=nav"], { replies: [{ tag: "X" }] })).stderr, new RegExp(`Fewer than half of the keys in ${escape(shown("locales/nav/translation.json"))} are keys of the source catalog`));
  assert.deepEqual(p.requests(), []);
  // A locale with no catalog yet gets its directory and file when selected, as a missing file does.
  passed(p.run(["--locales=fr"], { replies: [{ tag: "F" }] }));
  assert.equal(p.read("locales/fr/notes.txt"), "not a catalog\n");
  assert.match(p.read("locales/fr/translation.json"), /"title": "\[F\] Welcome"/);
  passed(p.run(["--locales=ja"], { replies: [{ tag: "J" }] }));
  assert.match(p.read("locales/ja/translation.json"), /"footer": "\[J\] Bye"/);
});

test("JSON: a hard link to the source in another locale's directory is never a target", (t) => {
  const p = i18next(t);
  rmSync(join(p.cwd, "locales", "de", "translation.json"));
  linkSync(join(p.cwd, "locales", "en", "translation.json"), join(p.cwd, "locales", "de", "translation.json"));
  const plan = passed(p.run(["--dry-run"]));
  assert.doesNotMatch(plan.stdout, /de\s+→/);
  assert.match(plan.stdout, /pt_BR\s+→ 3 keys/);
  assert.match(failed(p.run(["--locales=de"], { replies: [{ tag: "X" }] })).stderr, /Invalid target locale 'de'/);
  assert.equal(p.read("locales/en/translation.json"), JSON.stringify(I18NEXT_SOURCE));
});

test("JSON: two directories for one locale stop the run; one without the catalog file is ignored", (t) => {
  const p = i18next(t, { "locales/pt-BR/translation.json": "{}\n" });
  for (const args of [[], ["--check"], ["--dry-run"], ["--adopt"]]) {
    const result = failed(p.run(args, { replies: [] }));
    assert.match(result.stderr, /^\[translate\] .*pt[-_]BR.translation\.json and .*pt[-_]BR.translation\.json are two files for the same locale\. Keep one of them\.\n$/);
  }
  assert.deepEqual(p.requests(), []);
  rmSync(join(p.cwd, "locales", "pt-BR", "translation.json"));
  p.write("locales/pt-BR/other.json", "{}");
  assert.match(passed(p.run(["--dry-run"])).stdout, /pt_BR\s+→ 3 keys/);
});

test('JSON: with "locales", exactly the listed directories are targets, created when missing', (t) => {
  const p = i18next(t, { "translate.config.json": { files: "locales/[locale]/translation.json", locales: ["de", "pt-BR", "es-MX", "nav"] } });
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  assert.deepEqual(Object.keys(sent(p)).sort(), ["de", "es-MX", "nav", "pt_BR"]);
  // A listed locale without a directory gets one, spelled as i18next spells it.
  assert.match(p.read("locales/es-MX/translation.json"), /"footer": "\[T\] Bye"/);
  // Listed, so nav is a target and its keys that the source lacks are removed.
  assert.equal(p.read("locales/nav/translation.json"), p.read("locales/de/translation.json"));
  assert.equal(p.read("locales/common/translation.json"), JSON.stringify({ shared: "Shared" }));
  assert.equal(p.exists("locales/fr/translation.json"), false);
  assert.match(failed(p.run(["--locales=fr"])).stderr, /Target locale 'fr' is not in "locales" in/);
});

test("JSON: a file where a listed locale's directory belongs is reported and left alone", (t) => {
  const p = i18next(t, { "translate.config.json": { files: "locales/[locale]/translation.json", locales: ["de", "ja"] }, "locales/ja": "notes\n" });
  const blocked = new RegExp(`^\\[translate\\] ${escape(shown("locales/ja"))} is a file, not a directory, so ${escape(shown("locales/ja/translation.json"))} cannot be written\\. Move it out of the way and run again\\.$`, "m");
  const result = failed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(result.stderr, blocked);
  assert.match(result.stderr, /1 target catalog could not be read and was left untouched: ja\./);
  assert.deepEqual(Object.keys(sent(p)), ["de"]);
  // Selected by name, with and without a list of locales: the same one line, and no request.
  for (const config of [{ locales: ["de", "ja"] }, {}]) {
    p.write("translate.config.json", JSON.stringify({ files: "locales/[locale]/translation.json", ...config }));
    for (const args of [["--locales=ja"], ["--locales=ja", "--check"], ["--locales=ja", "--dry-run"]]) {
      const selected = failed(p.run(args, { replies: [] }));
      assert.match(selected.stderr, blocked);
      assert.doesNotMatch(selected.stderr, /\n\s+at /);
    }
  }
  assert.deepEqual(p.requests(), []);
  assert.equal(p.read("locales/ja"), "notes\n");
  const added = cli(p, "add", "ja");
  assert.equal(added.status, 1, added.stdout + added.stderr);
  assert.match(added.stdout + added.stderr, new RegExp(`${escape(shown("locales/ja"))} is a file, not a directory, so ${escape(shown("locales/ja/translation.json"))} cannot be created\\.`));
});

test("JSON: --adopt records the translations already in the locale directories", (t) => {
  const p = i18next(t, {
    "locales/de/translation.json": { home: { title: "Willkommen", cta: "Hallo {{name}}" } },
    "locales/pt_BR/translation.json": { home: { title: "Bem-vindo", cta: "Olá {{name}}" }, footer: "Tchau" },
  });
  const doctor = cli(p, "doctor");
  assert.match(doctor.stdout + doctor.stderr, /2 target catalogs already hold translations \(de, pt_BR\) and the lock file records none of them/);
  const result = passed(p.run(["--adopt"]));
  assert.match(result.stdout, /^\[translate\] de\s+2\s+0\s+1\s+0\s+0\s+0$/m);
  assert.match(result.stdout, /^\[translate\] pt_BR\s+3\s+0\s+0\s+0\s+0\s+0$/m);
  assert.match(result.stdout, /The next run sends 1 key: de 1\./);
  assert.deepEqual(p.requests(), []);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { footer: "Bye" } });
  assert.equal(p.read("locales/de/translation.json"), JSON.stringify({ home: { title: "Willkommen", cta: "Hallo {{name}}" }, footer: "[T] Bye" }, null, 2) + "\n");
  assert.equal(p.read("locales/nav/translation.json"), JSON.stringify({ logo: "Logo", menu: "Menu", search: "Search" }));
  passed(p.run(["--check"]));
});

test("JSON: add creates the locale directory and file, doctor lists the directories that are targets", (t) => {
  const p = i18next(t);
  const added = passed(cli(p, "add", "fr", "es_mx", "pt-BR", "en", "common"));
  const out = added.stdout + added.stderr;
  // fr already has a directory (with other files in it): the catalog file goes into it.
  assert.equal(p.read("locales/fr/translation.json"), "{}\n");
  assert.equal(p.read("locales/fr/notes.txt"), "not a catalog\n");
  assert.equal(p.read("locales/es-MX/translation.json"), "{}\n");
  assert.match(out, new RegExp(`${escape(shown("locales/pt_BR/translation.json"))} already exists — leaving it alone\\.`));
  assert.match(out, /"en" is the source locale\. Skipping\./);
  assert.match(out, /"common" doesn't look like an ISO locale code\. Skipping\./);
  assert.equal(p.exists("locales/pt-BR"), false);
  const doctor = passed(cli(p, "doctor"));
  assert.match(doctor.stdout, new RegExp(`Catalog format JSON, files named ${escape(join("[locale]", "translation.json"))} in locales/\\.`));
  assert.match(doctor.stdout, new RegExp(`${escape(shown("locales/en/translation.json"))} parses with 3 keys\\.`));
  assert.match(doctor.stdout, new RegExp(`${escape(shown("locales/nav/translation.json"))} is not treated as a target`));
  assert.match(doctor.stdout, /4 target locales: de, es-MX, fr, pt_BR\n/);
});

test("JSON: next-i18next with one namespace, public/locales/[locale]/common.json, from init to the first run", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "public/locales/[locale]/common.json", lockFile: "translate.lock" },
    "public/locales/en/common.json": { title: "Hello" },
    "public/locales/en/footer.json": { other: "namespace" },
  });
  passed(spawnSync("git", ["init", "-q"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 }));
  const result = passed(spawnSync(process.execPath, [CLI, "init", "--locales=de,pt_BR"], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(p.read("public/locales/de/common.json"), "{}\n");
  assert.equal(p.read("public/locales/pt-BR/common.json"), "{}\n");
  assert.equal(p.exists("messages"), false, result.stdout);
  const workflow = p.read(".github/workflows/translate.yml");
  // One filter for every locale's catalog, the source included, and none for other namespaces.
  assert.match(workflow, /    paths:\n      - "public\/locales\/\*\/common\.json"\n      - "translate\.config\.json"\n\n/);
  assert.match(result.stdout, new RegExp(`autoglot will translate and commit the \`${escape(shown("public/locales/<locale>/common.json"))}\` files\\.`));
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.deepEqual(Object.keys(sent(p)).sort(), ["de", "pt-BR"]);
  assert.equal(p.read("public/locales/en/footer.json"), JSON.stringify({ other: "namespace" }));
  assert.equal(p.exists("public/locales/de/footer.json"), false);
});

test("the workflow filter for one directory per locale escapes the literal parts and lists a source outside the pattern", () => {
  const filters = (opts) => [...common.workflow({ customCatalogs: true, ...opts }).matchAll(/^      - ("[^\n]+")$/gm)].map(([, value]) => JSON.parse(value));
  assert.deepEqual(filters({ sourcePath: "public/locales/en/common.json", targetDir: "public/locales", catalogRest: "common.json" }), ["public/locales/*/common.json", "translate.config.json"]);
  assert.deepEqual(filters({ sourcePath: "config/locales/en/LC/main.yml", targetDir: "config/locales", catalogRest: "LC/main.yml" }), ["config/locales/*/LC/main.yml", "translate.config.json"]);
  assert.deepEqual(filters({ sourcePath: "src/en.json", targetDir: "app/[lang]+", catalogRest: "dict!.json" }), ["app/\\[lang\\]\\+/*/dict\\!.json", "src/en.json", "translate.config.json"]);
  assert.deepEqual(filters({ sourcePath: "en/x.json", targetDir: "", catalogRest: "x.json" }), ["*/x.json", "translate.config.json"]);
});

test("the Action stages the locale directories' catalogs and the lock, nothing else", (t) => {
  const p = i18next(t);
  const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
  git("init", "-q");
  p.write("replies.json", JSON.stringify([{ tag: "T" }, { tag: "T" }]));
  const env = p.env({
    AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated",
    SUMMARY_PATH: join(p.cwd, "summary.md"),
  });
  env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
  passed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.match(p.read("locales/de/translation.json"), /"title": "\[T\] Welcome"/);
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  // Not the source, not the neighbour nav/, not common/ or assets/, not fr/notes.txt.
  assert.equal(git("diff", "--cached", "--name-only"), "locales/de/translation.json\nlocales/pt_BR/translation.json\ntranslate.lock");

  // The files input names the pattern the same way.
  const q = project(t, { "i18n/en/messages.properties": "title=Hello\n", "i18n/de/messages.properties": "", "i18n/docs/messages.properties": "x=y\n" });
  const qgit = (...args) => passed(spawnSync("git", args, { cwd: q.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
  qgit("init", "-q");
  q.write("replies.json", JSON.stringify([{ tag: "T" }]));
  const qenv = q.env({ AUTOGLOT_FILES: "i18n/[locale]/messages.properties", AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated", SUMMARY_PATH: join(q.cwd, "summary.md") });
  qenv.NODE_OPTIONS = `${qenv.NODE_OPTIONS} --import=${pathToFileURL(join(q.cwd, "provider.mjs")).href}`;
  passed(spawnSync(process.execPath, [ACTION_CLI], { cwd: q.cwd, env: qenv, encoding: "utf8", timeout: 15000 }));
  assert.equal(q.read("i18n/de/messages.properties"), "title=[T] Hello\n");
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: q.cwd, env: qenv, encoding: "utf8", timeout: 15000 }));
  assert.equal(qgit("diff", "--cached", "--name-only"), "i18n/de/messages.properties\ntranslate.lock");
});

test("the run stops on a pattern it cannot use, before anything is read", (t) => {
  const p = i18next(t);
  const examples = 'for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json"';
  const stops = (files, message) => {
    p.write("translate.config.json", JSON.stringify({ files }));
    for (const args of [["--dry-run"], ["--check"], []]) {
      const result = failed(p.run(args, { replies: [] }));
      if (typeof message === "string") assert.equal(result.stderr, `[translate] ${message}\n`);
      else assert.match(result.stderr, message);
    }
  };
  stops("locales/[locale]/*.json", `"files" (locales/[locale]/*.json) contains a wildcard (*). Name the files with placeholders instead: [locale] in the file name or as a directory name, ${examples}, and for several files per locale [namespace] as the file name, as in "public/locales/[locale]/[namespace].json".`);
  stops("locales/[locale]/../translation.json", '"files" (locales/[locale]/../translation.json) has ".." after [locale]. The path from the locale directory to the file must lead down into it, as in "locales/[locale]/common.json".');
  stops("locales/[locale]/[locale].json", /^\[translate\] "files" \(.*\[locale\]\.json\) has \[locale\] in a directory name and in the file name\. Use it once, in one of the two, for example "lib\/l10n\/app_\[locale\]\.arb" or "locales\/\[locale\]\/common\.json"\.\n$/);
  stops("[locale]/[locale]/translation.json", /^\[translate\] "files" \(.*translation\.json\) must contain \[locale\] exactly once: in the file name or as one directory name, /);
  stops("locales/[locale]/", '"files" (locales/[locale]/) needs a file name after the [locale] directory, as in "locales/[locale]/common.json".');
  stops("locales/lang-[locale]/translation.json", /^\[translate\] "files" \(.*translation\.json\) has \[locale\] inside the directory name lang-\[locale\]\. As a directory, \[locale\] must be the whole name, as in "locales\/\[locale\]\/common\.json", except for Apple \.strings files in "\[locale\]\.lproj" directories, as in "MyApp\/\[locale\]\.lproj\/Localizable\.strings", and Android string resources in "values-\[locale\]" directories, as in "app\/src\/main\/res\/values-\[locale\]\/strings\.xml"\.\n$/);
  p.write("translate.config.json", JSON.stringify({ files: "locales/[locale]/translation.json", messagesDir: "locales/en" }));
  assert.match(failed(p.run(["--dry-run"])).stderr, /^\[translate\] "files" \(.*\) and "messagesDir" \(.*\) name different directories\. Remove "messagesDir": with "files", the directory is the pattern's, the one that holds the \[locale\] directories \(.*locales\)\.\n$/);
  // The same messages from add and doctor.
  p.write("translate.config.json", JSON.stringify({ files: "locales/[locale]/*.json" }));
  for (const command of ["add", "doctor"]) {
    const result = cli(p, command, "fr");
    assert.equal(result.status, 1);
    assert.match(result.stdout + result.stderr, /contains a wildcard \(\*\)\. Name the files with placeholders instead: .* \[namespace\] as the file name/);
  }
  assert.deepEqual(p.requests(), []);
  assert.equal(p.exists("translate.lock"), false);
});

test("JSON: a source kept outside the pattern protects its locale's directory: never requested, written, staged or listed", (t) => {
  const source = { title: "Hello", cta: "Buy" };
  const p = project(t, {
    "translate.config.json": { files: "locales/[locale]/common.json", source: "shared/locales/en/common.json" },
    "shared/locales/en/common.json": source,
    "locales/en/common.json": source,
    "locales/de/common.json": "{}\n",
  });
  const plan = passed(p.run(["--dry-run"]));
  assert.match(plan.stdout, /de\s+→ 2 keys \(dry-run\)\n/);
  assert.doesNotMatch(plan.stdout, /en\s+→/);
  const doctor = passed(cli(p, "doctor"));
  assert.match(doctor.stdout, /1 target locale: de\n/);
  assert.doesNotMatch(doctor.stdout + doctor.stderr, /already hold/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(Object.keys(sent(p)), ["de"]);
  // The prompt names the source language from the source file's directory.
  assert.match(p.requests()[0].system, /from English into German\./);
  assert.equal(p.read("locales/en/common.json"), JSON.stringify(source));
  assert.equal(p.read("locales/de/common.json"), JSON.stringify({ title: "[T] Hello", cta: "[T] Buy" }, null, 2) + "\n");
  for (const locale of ["en", "EN"]) assert.match(failed(p.run([`--locales=${locale}`], { replies: [{ tag: "X" }] })).stderr, new RegExp(`Invalid target locale '${locale}'`));
  const added = passed(cli(p, "add", "en"));
  assert.match(added.stdout + added.stderr, /"en" is the source locale\. Skipping\./);
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));
  const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
  git("init", "-q");
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(git("diff", "--cached", "--name-only"), "locales/de/common.json\ntranslate.lock");
});

test("JSON: a source in a folder named like a language code (src/) leaves the prompt's source language unnamed", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "public/locales/[locale]/common.json", source: "src/common.json" },
    "src/common.json": { title: "Hello" },
    "public/locales/de/common.json": "{}\n",
  });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(Object.keys(sent(p)), ["de"]);
  assert.match(p.requests()[0].system, /from the source language into German\./);
});

test("doctor and the adopt hint do not count links to the source as targets, as the run does not", (t) => {
  const p = i18next(t, { "locales/de/translation.json": { home: { title: "Willkommen" } }, "locales/pt_BR/translation.json": "{}\n" });
  symlinkSync(join(p.cwd, "locales", "en"), join(p.cwd, "locales", "en-US"), "junction");
  mkdirSync(join(p.cwd, "locales", "fr"), { recursive: true });
  linkSync(join(p.cwd, "locales", "en", "translation.json"), join(p.cwd, "locales", "fr", "translation.json"));
  const doctor = cli(p, "doctor");
  assert.match(doctor.stdout, /2 target locales: de, pt_BR\n/);
  assert.match(doctor.stdout + doctor.stderr, /1 target catalog already holds translations \(de\) and the lock file records none of them/);
  const plan = passed(p.run(["--dry-run"]));
  assert.doesNotMatch(plan.stdout, /(en-US|fr)\s+→/);
  // A file name pattern: a hard link to the source under a locale's name.
  const q = project(t, { "translate.config.json": { files: "l10n/app_[locale].arb" }, "l10n/app_en.arb": '{ "a": "A" }', "l10n/app_de.arb": '{ "a": "Ä" }' });
  linkSync(join(q.cwd, "l10n", "app_en.arb"), join(q.cwd, "l10n", "app_en_US.arb"));
  const flat = cli(q, "doctor");
  assert.match(flat.stdout, /1 target locale: de\n/);
  assert.match(flat.stdout + flat.stderr, /1 target catalog already holds translations \(de\)/);
});

test("JSON: a directory where a catalog file belongs is reported in one line and kept pending; the others go ahead", (t) => {
  const p = i18next(t);
  mkdirSync(join(p.cwd, "locales", "es", "translation.json"), { recursive: true });
  const line = new RegExp(`^\\[translate\\] ${escape(shown("locales/es/translation.json"))} is a directory, not a catalog file\\. Move it out of the way and run again\\.$`, "m");
  const plan = failed(p.run(["--dry-run"]));
  assert.match(plan.stderr, line);
  assert.doesNotMatch(plan.stderr, /EISDIR|\n\s+at /);
  const result = failed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.match(result.stderr, line);
  assert.match(result.stderr, /1 target catalog could not be read and was left untouched: es\./);
  assert.deepEqual(Object.keys(sent(p)).sort(), ["de", "pt_BR"]);
  // es is pending, so the shared hashes wait for it and the others record their own.
  assert.deepEqual([p.lock().hashes.footer, p.lock().localeHashes.de.footer, p.lock().localeHashes.pt_BR.footer], [undefined, hash("Bye"), hash("Bye")]);
  assert.match(failed(p.run(["--check", "--locales=es"])).stderr, line);
  passed(p.run(["--check", "--locales=de"]));
  const added = cli(p, "add", "es");
  assert.equal(added.status, 1, added.stdout + added.stderr);
  assert.match(added.stdout + added.stderr, new RegExp(`${escape(shown("locales/es/translation.json"))} is a directory, not a catalog file\\.`));
});

test('JSON: a link to nothing where a listed locale\'s directory belongs is reported before anything is paid for', (t) => {
  const p = i18next(t, { "translate.config.json": { files: "locales/[locale]/translation.json", locales: ["de", "ja"] } });
  symlinkSync(join(p.cwd, "missing"), join(p.cwd, "locales", "ja"), "junction");
  const line = new RegExp(`^\\[translate\\] ${escape(shown("locales/ja"))} is a symbolic link to .*missing[\\\\/]?, which does not exist, so ${escape(shown("locales/ja/translation.json"))} cannot be written\\. Create what it points to or remove the link, and run again\\.$`, "m");
  for (const args of [["--dry-run"], ["--locales=ja"]]) {
    const result = failed(p.run(args, { replies: [] }));
    assert.match(result.stderr, line);
    assert.doesNotMatch(result.stderr, /ENOENT|\n\s+at /);
  }
  assert.deepEqual(p.requests(), []);
  const result = failed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(result.stderr, line);
  assert.deepEqual(Object.keys(sent(p)), ["de"]);
  assert.equal(p.exists("missing"), false);
  // The lock is saved for de; ja stays pending.
  assert.equal(p.lock().localeHashes.de.footer, hash("Bye"));
  passed(p.run(["--check", "--locales=de"]));
  const added = cli(p, "add", "ja");
  assert.equal(added.status, 1, added.stdout + added.stderr);
  assert.match(added.stdout + added.stderr, /is a symbolic link to .*missing[\\/]?, which does not exist, so .* cannot be created\./);
});

// --- YAML: Rails, with the locale root from the directory ---------------------
const RAILS_SOURCE = "---\nen:\n  hello: \"Hello %{name}\"\n  title: Welcome\n  number:\n    precision: 2\n";

test("YAML: config/locales/[locale]/main.yml takes the Rails locale root from the directory", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "config/locales/[locale]/main.yml" },
    "config/locales/en/main.yml": RAILS_SOURCE,
    "config/locales/en/devise.yml": "en:\n  devise: untouched\n",
    "config/locales/models/main.yml": "en:\n  models: untouched\n",
  });
  assert.match(passed(p.run(["--dry-run"])).stdout, new RegExp(`No target locales found — add one with \`autoglot add <locale>\` \\(files are named ${escape(join("[locale]", "main.yml"))} in ${escape(shown("config/locales"))}\\)`));
  passed(cli(p, "add", "de", "pt_br"));
  assert.equal(p.read("config/locales/de/main.yml"), "---\nde: {}\n");
  assert.equal(p.read("config/locales/pt-BR/main.yml"), "---\npt-BR: {}\n");

  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { hello: "Hello %{name}", title: "Welcome" }, "pt-BR": { hello: "Hello %{name}", title: "Welcome" } });
  assert.match(p.requests().find(({ user }) => user.includes("(de)")).system, /from English into German\./);
  assert.equal(p.read("config/locales/de/main.yml"), "---\nde:\n  hello: \"[T] Hello %{name}\"\n  title: \"[T] Welcome\"\n  number:\n    precision: 2\n");
  assert.equal(p.read("config/locales/pt-BR/main.yml"), "---\npt-BR:\n  hello: \"[T] Hello %{name}\"\n  title: \"[T] Welcome\"\n  number:\n    precision: 2\n");
  assert.equal(p.read("config/locales/models/main.yml"), "en:\n  models: untouched\n");
  assert.equal(p.read("translate.lock"), ["version: 1", "source: config/locales/en/main.yml", "hashes:", `  hello: ${hash("Hello %{name}")}`, `  title: ${hash("Welcome")}`, ""].join("\n"));
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));

  p.write("config/locales/en/main.yml", RAILS_SOURCE.replace("Welcome", "Welcome back"));
  passed(p.run(["--locales=pt_BR"], { replies: [{ tag: "U" }] }));
  assert.deepEqual(sent(p), { "pt-BR": { title: "Welcome back" } });
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: de\n/);

  // A target rooted under another locale than its directory's is refused, not rewritten.
  p.write("config/locales/es/main.yml", "en:\n  title: Bienvenido\n");
  const result = failed(p.run([], { replies: [{ tag: "V" }] }));
  assert.match(result.stderr, new RegExp(`^\\[translate\\] ${escape(shown("config/locales/es/main.yml"))}: expected one top-level key "es:" holding every message, like "en:" in the source file$`, "m"));
  assert.equal(p.read("config/locales/es/main.yml"), "en:\n  title: Bienvenido\n");
  assert.deepEqual(Object.keys(sent(p)), ["de"]);
});

// --- ARB: @@locale from the directory ------------------------------------------
test("ARB: l10n/[locale]/app.arb writes each target's @@locale from its directory", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "l10n/[locale]/app.arb" },
    "l10n/en/app.arb": '{\n  "@@locale": "en",\n  "title": "Shop",\n  "@title": { "description": "App bar" },\n  "greeting": "Hello {name}"\n}\n',
    "l10n/de/app.arb": '{\n  "@@locale": "de",\n  "title": "Laden"\n}\n',
  });
  passed(cli(p, "add", "pt-BR", "zh-hans"));
  assert.equal(p.read("l10n/pt_BR/app.arb"), '{\n  "@@locale": "pt_BR"\n}\n');
  assert.equal(p.read("l10n/zh_Hans/app.arb"), '{\n  "@@locale": "zh_Hans"\n}\n');
  // de holds a translation and the lock knows nothing yet: adopt it.
  assert.match(passed(p.run(["--adopt"])).stdout, /^\[translate\] de\s+1\s+0\s+1\s+0\s+0\s+0$/m);
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { greeting: "Hello {name}" }, pt_BR: { title: "Shop", greeting: "Hello {name}" }, zh_Hans: { title: "Shop", greeting: "Hello {name}" } });
  assert.equal(p.read("l10n/de/app.arb"), '{\n  "@@locale": "de",\n  "title": "Laden",\n  "greeting": "[T] Hello {name}"\n}\n');
  assert.equal(p.read("l10n/pt_BR/app.arb"), '{\n  "@@locale": "pt_BR",\n  "title": "[T] Shop",\n  "greeting": "[T] Hello {name}"\n}\n');
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));
});

// --- every format: first run, replay, one changed key --------------------------
for (const [format, source, target, locale, empty] of [
  [json, ["src/i18n/[locale]/strings.json", '{ "a": "A", "b": { "c": "C" } }'], "src/i18n/de/strings.json", "de", "{}\n"],
  [yaml, ["i18n/[locale]/strings.yml", "a: A\nb:\n  c: C\n"], "i18n/de/strings.yml", "de", "{}\n"],
  [arb, ["i18n/[locale]/strings.arb", '{ "a": "A", "b": "C" }'], "i18n/de/strings.arb", "de", "{}\n"],
  [properties, ["i18n/[locale]/strings.properties", "a=A\nb.c=C\n"], "i18n/de/strings.properties", "de", ""],
]) {
  test(`${format.label}: one directory per locale translates, replays and resends only a changed key`, (t) => {
    const [pattern, text] = source;
    const p = project(t, { "translate.config.json": { files: pattern }, [pattern.replace("[locale]", "en")]: text });
    passed(cli(p, "add", locale));
    assert.equal(p.read(target), empty);
    passed(p.run([], { replies: [{ tag: "T" }] }));
    const keys = Object.keys(sent(p)[locale]);
    assert.equal(keys.length, 2);
    const written = format.parse(p.read(target), { file: target, locale }).messages;
    assert.match(JSON.stringify(written), /\[T\] A/);
    passed(p.run([]));
    assert.deepEqual(p.requests(), []);
    p.write(pattern.replace("[locale]", "en"), text.replace("A", "Changed"));
    passed(p.run([], { replies: [{ tag: "U" }] }));
    assert.deepEqual(sent(p), { [locale]: { a: "Changed" } });
    passed(p.run(["--check"]));
  });
}

// --- the example ---------------------------------------------------------------
test("examples/i18next-dirs prints the dry run its README shows, with no key and no write", (t) => {
  const example = fileURLToPath(new URL("../examples/i18next-dirs/", import.meta.url));
  const temp = scratch(t, {});
  const target = join(example, "locales", "de", "translation.json");
  const before = readFileSync(target, "utf8");
  const result = passed(spawnSync(process.execPath, [CLI, "--dry-run"], {
    cwd: example, env: safeEnv({ TMPDIR: temp, TEMP: temp, CI: "", GITHUB_STEP_SUMMARY: "" }), encoding: "utf8", timeout: 15000,
  }));
  // A Windows checkout may have CRLF line endings.
  const readme = readFileSync(join(example, "README.md"), "utf8").replaceAll("\r\n", "\n");
  assert.equal(result.stdout, /The dry run exits with status `0` and prints these lines\.\n\n```text\n([^`]+)```/.exec(readme)[1]);
  assert.equal(result.stderr, "");
  assert.equal(existsSync(join(example, "translate.lock")), false);
  assert.equal(readFileSync(target, "utf8"), before);
});
