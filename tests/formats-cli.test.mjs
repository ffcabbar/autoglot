// End-to-end runs of the CLI on ARB, YAML and .properties projects, against a
// simulated provider. Nothing here reaches a network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { FORMATS } from "../bin/formats/index.mjs";
import { hash } from "../bin/helpers.mjs";
import { ACTION_CLI, CLI, project } from "./fixtures/cli-fixture.mjs";
import { ADVERSARIAL } from "./fixtures/seeded.mjs";

const [, arb, yaml, properties] = FORMATS;

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}
function failed(result, status = 1) {
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
}
const payloads = (p) => p.requests().map(({ payload }) => payload);

// --- Flutter ARB with a file name pattern ----------------------------------
const ARB_SOURCE = `{
  "@@locale": "en",
  "appTitle": "Shop",
  "@appTitle": { "description": "Shown in the app bar" },
  "greeting": "Hello {name}",
  "@greeting": { "placeholders": { "name": { "type": "String" } } },
  "cart": "{count, plural, =0{No items} one{item} other{{count} items}}",
  "@cart": { "placeholders": { "count": { "type": "int" } } }
}
`;

function flutter(t) {
  return project(t, {
    "translate.config.json": { files: "lib/l10n/app_[locale].arb" },
    "lib/l10n/app_en.arb": ARB_SOURCE,
    "lib/l10n/app_de.arb": "{}\n",
    "lib/l10n/app_pt_BR.arb": '{\n  "@@locale": "pt_BR",\n  "appTitle": "Loja",\n  "@appTitle": { "x-reviewed": true }\n}\n',
    "lib/l10n/app_notes.arb": '{ "not": "a locale" }\n',
    "lib/l10n/README.md": "not a catalog\n",
  });
}

test("ARB: app_[locale].arb is translated, replayed, updated and pruned like a JSON project", (t) => {
  const p = flutter(t);
  const plan = passed(p.run(["--dry-run"]));
  assert.match(plan.stdout, /de\s+→ 3 keys \(dry-run\)/);
  // Without lock history an existing translation is not known to be current, as for JSON.
  assert.match(plan.stdout, /pt_BR\s+→ 3 keys \(dry-run\)/);
  failed(p.run(["--check"]));

  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  // Metadata is never sent: only the three messages, by their own keys.
  const messages = { appTitle: "Shop", greeting: "Hello {name}", cart: "{count, plural, =0{No items} one{item} other{{count} items}}" };
  assert.deepEqual(payloads(p), [messages, messages]);
  assert.deepEqual(p.requests().map(({ system }) => /from (.+?) into (.+?)\./.exec(system).slice(1)).sort(), [["English", "Brazilian Portuguese"], ["English", "German"]]);
  assert.equal(p.read("lib/l10n/app_de.arb"), `{
  "@@locale": "de",
  "appTitle": "[T] Shop",
  "greeting": "[T] Hello {name}",
  "cart": "[T] {count, plural, =0{No items} one{item} other{{count} items}}"
}
`);
  // The target's own metadata stays; the source's @-entries are not copied.
  assert.equal(p.read("lib/l10n/app_pt_BR.arb"), `{
  "@@locale": "pt_BR",
  "appTitle": "[T] Shop",
  "@appTitle": {
    "x-reviewed": true
  },
  "greeting": "[T] Hello {name}",
  "cart": "[T] {count, plural, =0{No items} one{item} other{{count} items}}"
}
`);
  assert.equal(p.read("lib/l10n/app_notes.arb"), '{ "not": "a locale" }\n');
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: lib/l10n/app_en.arb", "hashes:",
    `  appTitle: ${hash("Shop")}`, `  greeting: ${hash("Hello {name}")}`,
    `  cart: ${hash("{count, plural, =0{No items} one{item} other{{count} items}}")}`, "",
  ].join("\n"));

  // Replay: nothing to do, no provider call.
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));

  // One edited string is the only thing sent again; a hand-edited translation stays.
  p.write("lib/l10n/app_pt_BR.arb", p.read("lib/l10n/app_pt_BR.arb").replace("[T] Shop", "Loja"));
  passed(p.run(["--check"]));
  p.write("lib/l10n/app_en.arb", ARB_SOURCE.replace("Hello {name}", "Hi {name}"));
  assert.match(failed(p.run(["--check"])).stdout, /Delta keys: greeting\n[^]*Locales needing updates: de, pt_BR\n/);
  passed(p.run([], { replies: [{ tag: "U" }, { tag: "U" }] }));
  assert.deepEqual(payloads(p), [{ greeting: "Hi {name}" }, { greeting: "Hi {name}" }]);
  assert.match(p.read("lib/l10n/app_de.arb"), /"appTitle": "\[T\] Shop",\n  "greeting": "\[U\] Hi \{name\}",/);

  // A deleted key leaves every target without a provider call; @@locale stays.
  p.write("lib/l10n/app_en.arb", '{\n  "@@locale": "en",\n  "appTitle": "Shop",\n  "@appTitle": { "description": "Shown in the app bar" },\n  "greeting": "Hi {name}"\n}\n');
  assert.deepEqual(Object.keys(arb.parse(p.read("lib/l10n/app_en.arb"), {}).messages), ["appTitle", "greeting"]);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  assert.equal(p.read("lib/l10n/app_de.arb"), '{\n  "@@locale": "de",\n  "appTitle": "[T] Shop",\n  "greeting": "[U] Hi {name}"\n}\n');
  assert.equal(p.read("lib/l10n/app_pt_BR.arb"), '{\n  "@@locale": "pt_BR",\n  "appTitle": "Loja",\n  "@appTitle": {\n    "x-reviewed": true\n  },\n  "greeting": "[U] Hi {name}"\n}\n');
  assert.deepEqual(Object.keys(p.lock().hashes), ["appTitle", "greeting"]);
  passed(p.run(["--check"]));
});

test("ARB: a locale written with an underscore keeps its own progress in the lock file", (t) => {
  const p = flutter(t);
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  p.write("lib/l10n/app_en.arb", ARB_SOURCE.replace('"Shop"', '"Store"'));
  passed(p.run(["--locales=pt_BR"], { replies: [{ tag: "V" }] }));
  assert.deepEqual(payloads(p), [{ appTitle: "Store" }]);
  assert.deepEqual(p.lock().localeHashes, { pt_BR: { appTitle: hash("Store") } });
  assert.equal(p.lock().hashes.appTitle, hash("Shop"));
  passed(p.run(["--check", "--locales=pt_BR"]));
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: de\n/);
  passed(p.run([], { replies: [{ tag: "V" }] }));
  assert.match(p.requests()[0].user, /German \(de\)/);
  assert.equal(p.requests().length, 1);
  assert.equal(p.lock().hashes.appTitle, hash("Store"));
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  failed(p.run(["--locales=en"]));
  assert.match(failed(p.run(["--locales=fr_FR@x"])).stderr, /Invalid target locale/);
  // A file name that is not a locale cannot be selected for rewriting.
  assert.match(failed(p.run(["--locales=notes"], { replies: [{ tag: "X" }] })).stderr, /Invalid target locale 'notes'/);
  assert.equal(p.read("lib/l10n/app_notes.arb"), '{ "not": "a locale" }\n');
  assert.deepEqual(p.requests(), []);
});

test("ARB: a hard link to the source under another locale's name is never a target", (t) => {
  const p = flutter(t);
  linkSync(join(p.cwd, "lib/l10n/app_en.arb"), join(p.cwd, "lib/l10n/app_xx.arb"));
  const plan = passed(p.run(["--dry-run"]));
  assert.doesNotMatch(plan.stdout, /xx\s+→/);
  assert.match(failed(p.run(["--locales=xx"], { replies: [{ tag: "X" }] })).stderr, /Invalid target locale 'xx'/);
  assert.match(failed(p.run(["--locales=EN"], { replies: [{ tag: "X" }] })).stderr, /Invalid target locale 'EN'/);
  assert.equal(p.read("lib/l10n/app_en.arb"), ARB_SOURCE);
  assert.deepEqual(p.requests(), []);
});

test("--locales cannot name a file that is not a locale, and extract --write refuses formats other than JSON", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" },
    "locales/en.yml": "title: Welcome\n",
    "locales/models.yml": "user: User\n",
    "src/App.jsx": "export default function App() { return <button>Save changes now</button>; }\n",
  });
  assert.match(failed(p.run(["--locales=models"], { replies: [{ tag: "X" }] })).stderr, /Invalid target locale 'models'/);
  assert.equal(p.read("locales/models.yml"), "user: User\n");
  assert.deepEqual(p.requests(), []);
  const extract = spawnSync(process.execPath, [CLI, "extract", "--write"], { cwd: p.cwd, env: p.env(), encoding: "utf8" });
  assert.equal(extract.status, 1, extract.stdout + extract.stderr);
  assert.match(extract.stdout + extract.stderr, /extract --write merges into JSON catalogs only; locales.en\.yml is not JSON\./);
  assert.equal(p.read("locales/en.yml"), "title: Welcome\n");
  // Without --write it stays the read-only report it always was.
  assert.equal(spawnSync(process.execPath, [CLI, "extract"], { cwd: p.cwd, env: p.env(), encoding: "utf8" }).status, 0);
});

test("ARB: plural arguments are checked, plural branch text is free", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "l10n/intl_[locale].arb" },
    "l10n/intl_en.arb": '{ "cart": "{count, plural, one{item} other{items}} for {name}" }',
    "l10n/intl_de.arb": "{}",
  });
  // A correct translation: the branch words change, the arguments do not.
  passed(p.run([], { replies: [{ input: { cart: "{count, plural, one{Artikel} other{Artikel}} für {name}" } }] }));
  assert.equal(p.read("l10n/intl_de.arb"), '{\n  "cart": "{count, plural, one{Artikel} other{Artikel}} für {name}"\n}\n');
  // A translation that flattens the plural is refused after one retry, and nothing is written.
  p.write("l10n/intl_de.arb", "{}");
  const bad = { input: { cart: "{count} Artikel für {name}" } };
  const result = failed(p.run([], { replies: [bad, bad] }));
  assert.match(result.stderr, /placeholder mismatch on 'cart'\. source=\[count,plural,name\] got=\[count,name\]/);
  assert.equal(p.read("l10n/intl_de.arb"), "{}");
});

// --- Rails YAML, default layout --------------------------------------------
const RAILS_SOURCE = `---
en:
  # greeting on the home page
  hello: "Hello %{name}"
  title: Welcome
  footer: |
    Line one
    Line two
  date:
    abbr_day_names: [Sun, Mon]
    order:
      - :year
      - :month
  number:
    precision: 2
`;

function rails(t, extra = {}) {
  return project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales" },
    "config/locales/en.yml": RAILS_SOURCE,
    "config/locales/devise.en.yml": "en:\n  devise:\n    failure: Invalid\n",
    "config/locales/models.yml": "en:\n  models: untouched\n",
    ...extra,
  });
}

test("YAML: a Rails locale file is translated under the target's own locale root", (t) => {
  const p = rails(t);
  assert.match(passed(p.run(["--dry-run"])).stdout, /No target locales found — add one with `autoglot add <locale>` \(files are named \[locale\]\.yml in config.locales\)/);
  passed(spawnSync(process.execPath, [CLI, "add", "de"], { cwd: p.cwd, env: p.env(), encoding: "utf8" }));
  assert.equal(p.read("config/locales/de.yml"), "---\nde: {}\n");

  passed(p.run([], { replies: [{ tag: "T" }] }));
  // Lock keys and request keys carry no locale root; list items are keyed by index.
  assert.deepEqual(payloads(p), [{
    hello: "Hello %{name}", title: "Welcome", footer: "Line one\nLine two\n", "date.abbr_day_names.0": "Sun", "date.abbr_day_names.1": "Mon",
  }]);
  assert.match(p.requests()[0].system, /from English into German\./);
  assert.equal(p.read("config/locales/de.yml"), `---
de:
  hello: "[T] Hello %{name}"
  title: "[T] Welcome"
  footer: "[T] Line one\\nLine two\\n"
  date:
    abbr_day_names:
      - "[T] Sun"
      - "[T] Mon"
    order:
      - :year
      - :month
  number:
    precision: 2
`);
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: config/locales/en.yml", "hashes:",
    `  hello: ${hash("Hello %{name}")}`, `  title: ${hash("Welcome")}`, `  footer: ${hash("Line one\nLine two\n")}`,
    `  date.abbr_day_names.0: ${hash("Sun")}`, `  date.abbr_day_names.1: ${hash("Mon")}`, "",
  ].join("\n"));
  // Files that are not <locale>.yml are not catalogs.
  assert.equal(p.read("config/locales/devise.en.yml"), "en:\n  devise:\n    failure: Invalid\n");
  assert.equal(p.read("config/locales/models.yml"), "en:\n  models: untouched\n");

  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));

  // A hand-edited target keeps its own values; only the edited source string is sent.
  p.write("config/locales/de.yml", p.read("config/locales/de.yml").replace('"[T] Welcome"', "Willkommen").replace("precision: 2", "precision: 3"));
  p.write("config/locales/en.yml", RAILS_SOURCE.replace("[Sun, Mon]", "[Sun, Monday]"));
  failed(p.run(["--check"]));
  passed(p.run([], { replies: [{ tag: "U" }] }));
  assert.deepEqual(payloads(p), [{ "date.abbr_day_names.1": "Monday" }]);
  assert.match(p.read("config/locales/de.yml"), /  title: Willkommen\n[^]*      - "\[T\] Sun"\n      - "\[U\] Monday"\n[^]*    precision: 3\n$/);

  // Deleting keys from the source removes them from the target, with no provider call.
  p.write("config/locales/en.yml", "---\nen:\n  title: Welcome\n  number:\n    precision: 2\n");
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  assert.equal(p.read("config/locales/de.yml"), "---\nde:\n  title: Willkommen\n  number:\n    precision: 3\n");
  assert.deepEqual(Object.keys(p.lock().hashes), ["title"]);
  passed(p.run(["--check"]));
});

test("YAML: a target that cannot be read is left untouched while the other locales go ahead", (t) => {
  const broken = "de:\n  title: &shared Willkommen\n  hello: *shared\n";
  const wrongRoot = "en:\n  title: Welcome\n";
  const p = rails(t, { "config/locales/de.yml": broken, "config/locales/es.yml": wrongRoot, "config/locales/fr.yml": "fr: {}\n" });
  const check = failed(p.run(["--check"]));
  assert.match(check.stderr, new RegExp(`^\\[translate\\] ${join("config", "locales", "de.yml").replaceAll("\\", "\\\\")}:2: unsupported YAML: an anchor \\(&\\)$`, "m"));
  assert.match(check.stderr, /es\.yml: expected one top-level key "es:" holding every message, like "en:" in the source file$/m);
  assert.match(check.stdout, /2 target catalogs could not be read and were left untouched: de, es\. Fix the files named above and run again\./);

  const run = failed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(run.stderr, /2 target catalogs could not be read and were left untouched: de, es\./);
  assert.equal(p.read("config/locales/de.yml"), broken);
  assert.equal(p.read("config/locales/es.yml"), wrongRoot);
  assert.match(p.read("config/locales/fr.yml"), /^---\nfr:\n  hello: "\[T\] Hello %\{name\}"\n/);
  assert.equal(p.requests().length, 1);
  // The unread locales stay pending: fr is done, de and es are not.
  passed(p.run(["--check", "--locales=fr"]));
  failed(p.run(["--check", "--locales=de"]));

  p.write("config/locales/de.yml", "de:\n  title: Willkommen\n");
  p.write("config/locales/es.yml", "");
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.equal(yaml.parse(p.read("config/locales/de.yml"), { locale: "de" }).messages.title, "[T] Welcome");
  assert.equal(yaml.parse(p.read("config/locales/es.yml"), { locale: "es" }).messages.title, "[T] Welcome");
  passed(p.run(["--check"]));
});

test("YAML: nothing is written from a source that cannot be read", (t) => {
  const p = rails(t, { "config/locales/de.yml": "de:\n  title: Willkommen\n", "config/locales/en.yml": "en:\n  title: Welcome\n  cta: yes\n" });
  for (const args of [[], ["--check"], ["--dry-run"]]) {
    const result = failed(p.run(args, { replies: [] }));
    assert.equal(result.stderr.trim(), `[translate] ${join("config", "locales", "en.yml")}:3: unsupported YAML: the plain value yes is a boolean for YAML 1.1 readers and a string for YAML 1.2 readers (quote it to make it text)`);
  }
  assert.equal(p.read("config/locales/de.yml"), "de:\n  title: Willkommen\n");
  assert.equal(p.exists("translate.lock"), false);
  assert.deepEqual(p.requests(), []);
});

test("YAML: a plain nested catalog without a locale root works with a .yaml extension and CRLF line endings", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yaml", messagesDir: "locales", namespaces: { admin: ["fr"] } },
    "locales/en.yaml": "home:\r\n  title: 'Welcome'\r\n  cta: Get started\r\nadmin:\r\n  title: Admin\r\n",
    "locales/de.yaml": "",
  });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(payloads(p), [{ "home.title": "Welcome", "home.cta": "Get started" }]);
  // Targets are written with LF line endings.
  assert.equal(p.read("locales/de.yaml"), 'home:\n  title: "[T] Welcome"\n  cta: "[T] Get started"\n');
  passed(p.run(["--check"]));
});

// --- Java .properties ------------------------------------------------------
const JAVA_SOURCE = `# Shop messages
checkout.title = Checkout
checkout.total = Total: {0}
greeting=Hello, \\
    world
404=Not found
`;

test("properties: flat dotted keys, a default-locale source file and a messages_[locale] pattern", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "src/messages.properties", files: "src/messages_[locale].properties" },
    "src/messages.properties": JAVA_SOURCE,
    "src/messages_de.properties": "# reviewed by Ana\ncheckout.title=Kasse\nold.key=weg\n",
    "src/messages_de_AT.properties": "",
    "src/other_fr.properties": "x=y\n",
  });
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  const messages = { "checkout.title": "Checkout", "checkout.total": "Total: {0}", greeting: "Hello, world", 404: "Not found" };
  assert.deepEqual(payloads(p), [messages, messages]);
  // The source file has no locale in its name, so the prompt does not guess one.
  assert.match(p.requests()[0].system, /from the source language into /);
  assert.deepEqual(p.requests().map(({ user }) => /Target locale: (.+)\.\n/.exec(user)[1]).sort(), ["Austrian German (de_AT)", "German (de)"]);
  // Keys stay flat and in source order, and the orphan key is gone.
  assert.equal(p.read("src/messages_de.properties"), "checkout.title=[T] Checkout\ncheckout.total=[T] Total: {0}\ngreeting=[T] Hello, world\n404=[T] Not found\n");
  assert.equal(p.read("src/messages_de_AT.properties"), "checkout.title=[T] Checkout\ncheckout.total=[T] Total: {0}\ngreeting=[T] Hello, world\n404=[T] Not found\n");
  assert.equal(p.read("src/other_fr.properties"), "x=y\n");
  assert.equal(p.read("src/messages.properties"), JAVA_SOURCE);
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: src/messages.properties", "hashes:",
    // The lock lists keys in JavaScript object order, as for JSON: whole numbers first.
    `  404: ${hash("Not found")}`, `  checkout.title: ${hash("Checkout")}`, `  checkout.total: ${hash("Total: {0}")}`, `  greeting: ${hash("Hello, world")}`, "",
  ].join("\n"));
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));

  // A reviewed translation stays; only the edited string is sent; a deleted key goes.
  p.write("src/messages_de.properties", p.read("src/messages_de.properties").replace("[T] Hello, world", "Hallo, Welt"));
  p.write("src/messages.properties", JAVA_SOURCE.replace("Checkout", "Check out").replace("404=Not found\n", ""));
  failed(p.run(["--check"]));
  passed(p.run(["--locales=de"], { replies: [{ tag: "U" }] }));
  assert.deepEqual(payloads(p), [{ "checkout.title": "Check out" }]);
  assert.equal(p.read("src/messages_de.properties"), "checkout.title=[U] Check out\ncheckout.total=[T] Total: {0}\ngreeting=Hallo, Welt\n");
});

test("properties: targets use \\uXXXX escapes when the source file does", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "i18n/app_[locale].properties" },
    "i18n/app_en.properties": "cafe=Caf\\u00e9\n",
    "i18n/app_de.properties": "",
  });
  passed(p.run([], { replies: [{ input: { cafe: "Café – geöffnet" } }] }));
  assert.equal(p.read("i18n/app_de.properties"), "cafe=Caf\\u00e9 \\u2013 ge\\u00f6ffnet\n");
  assert.equal(p.lock().hashes.cafe, hash("Café"));
});

// --- every format: translations are data -----------------------------------
for (const [format, files, target] of [
  [arb, { "translate.config.json": { files: "l10n/app_[locale].arb" }, "l10n/app_en.arb": (m) => JSON.stringify({ "@@locale": "en", ...m }) }, "l10n/app_de.arb"],
  [yaml, { "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" }, "locales/en.yml": (m) => `en:\n${Object.keys(m).map((k) => `  ${k}: ${JSON.stringify(m[k])}\n`).join("")}` }, "locales/de.yml"],
  [properties, { "translate.config.json": { files: "src/messages_[locale].properties" }, "src/messages_en.properties": (m) => Object.keys(m).map((k) => `${k}=${m[k]}\n`).join("") }, "src/messages_de.properties"],
]) {
  test(`${format.label}: whatever the model returns is written so that it reads back as exactly that string`, (t) => {
    // Empty and whitespace-only replies are refused earlier, as for JSON.
    const nasty = ADVERSARIAL.filter((value) => value.trim() !== "");
    // The source carries the same placeholders, so the placeholder check passes.
    const sourceMessages = Object.fromEntries(nasty.map((value, index) => [`k${index}`, value.includes("{") ? value : `Source text ${index}`]));
    const p = project(t, Object.fromEntries(Object.entries(files).map(([path, body]) => [path, typeof body === "function" ? body(sourceMessages) : body])));
    p.write(target, format.serialize({}, { meta: null, sourceMeta: null, locale: "de" }));
    const reply = Object.fromEntries(nasty.map((value, index) => [`k${index}`, value]));
    passed(p.run([], { replies: [{ input: reply }] }));
    const written = format.parse(p.read(target), { file: target, locale: "de" }).messages;
    assert.deepEqual(Object.entries(written).sort(), Object.entries(reply).sort());
    passed(p.run(["--check"]));
    assert.deepEqual(p.requests(), []);
  });
}

// --- layout errors, add, doctor, init, the Action ---------------------------
test("a pattern with several files per locale, or an unknown file type, stops before anything is read", (t) => {
  const p = project(t, { "locales/en/common.json": { a: "b" }, "res/strings.xml": "<resources/>" });
  let result = failed(p.run(["--files=locales/[locale]/*.json", "--dry-run"]));
  assert.equal(result.stderr, '[translate] "files" (locales/[locale]/*.json) contains a wildcard (*). Name the files with placeholders instead: [locale] in the file name or as a directory name, for example "lib/l10n/app_[locale].arb" or "locales/[locale]/common.json", and for several files per locale [namespace] as the file name, as in "public/locales/[locale]/[namespace].json".\n');
  result = failed(p.run(["--files=res/strings_[locale].po", "--dry-run"]));
  assert.match(result.stderr, /^\[translate\] Unsupported catalog file type "\.po" \(.*strings_\[locale\]\.po\)\. Supported: \.json, \.arb, \.yaml, \.yml, \.properties, \.strings, \.xml\.\n$/);
  // .xml is Android's, in values-[locale] directories only.
  result = failed(p.run(["--files=res/strings_[locale].xml", "--dry-run"]));
  assert.match(result.stderr, /^\[translate\] "files" \(.*strings_\[locale\]\.xml\) names \.xml files, which autoglot reads as Android string resources: those are in values-\[locale\] directories, as in "app\/src\/main\/res\/values-\[locale\]\/strings\.xml"\.\n$/);
  // Without a pattern, a source with any other extension is JSON, as it always was.
  p.write("res/strings.txt", "<resources/>");
  result = failed(p.run(["--source=res/strings.txt", "--messages-dir=res", "--dry-run"]));
  assert.match(result.stderr, /^\[translate\] .*strings\.txt was read as JSON because its file extension names no supported format \(\.json, \.arb, \.yaml, \.yml, \.properties, \.strings, \.xml\)\.\n[^]*SyntaxError/);
  // Except for catalogs of other tools, which stop the run before anything is read.
  p.write("res/strings.po", "");
  result = failed(p.run(["--source=res/strings.po", "--messages-dir=res", "--dry-run"]));
  assert.match(result.stderr, /^\[translate\] Unsupported catalog file type "\.po" \(.*strings\.po\)\. Supported: \.json, \.arb, \.yaml, \.yml, \.properties, \.strings, \.xml\.\n$/);
  // An .xml source is Android's, read with "files" only.
  result = failed(p.run(["--source=res/strings.xml", "--messages-dir=res", "--dry-run"]));
  assert.equal(result.stderr, '[translate] --source (res/strings.xml) is an .xml file, which autoglot reads as Android string resources, but "files" is not set. Set "files" to the values-[locale] directories of your resources, as in "app/src/main/res/values-[locale]/strings.xml".\n');
  p.write("translate.config.json", JSON.stringify({ files: "lib/app_[locale].arb", messagesDir: "messages" }));
  assert.match(failed(p.run(["--dry-run"])).stderr, /name different directories\. Remove "messagesDir"/);
  p.write("translate.config.json", JSON.stringify({ source: "lib/app_en.arb", messagesDir: "lib" }));
  p.write("lib/app_en.arb", '{ "a": "b" }');
  assert.match(failed(p.run(["--import-languine"])).stderr, /--import-languine reads JSON catalogs only/);
});

test("add creates empty targets in the project's format and naming; doctor reports both", (t) => {
  const p = flutter(t);
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: p.cwd, env: p.env(), encoding: "utf8" });
  const added = passed(cli("add", "fr", "zh_Hans", "en", "de", "bogus!"));
  assert.equal(p.read("lib/l10n/app_fr.arb"), '{\n  "@@locale": "fr"\n}\n');
  assert.equal(p.read("lib/l10n/app_zh_Hans.arb"), '{\n  "@@locale": "zh_Hans"\n}\n');
  assert.equal(p.read("lib/l10n/app_de.arb"), "{}\n");
  assert.equal(p.read("lib/l10n/app_en.arb"), ARB_SOURCE);
  assert.match(added.stdout + added.stderr, /"en" is the source locale\. Skipping\./);
  assert.match(added.stdout + added.stderr, /"bogus!" doesn't look like an ISO locale code\. Skipping\./);
  const doctor = cli("doctor");
  assert.match(doctor.stdout, /Catalog format ARB, files named app_\[locale\]\.arb in lib.l10n\/\./);
  assert.match(doctor.stdout, /app_en\.arb parses with 3 keys\./);
  assert.match(doctor.stdout, /4 target locales: de, fr, pt_BR, zh_Hans/);

  // Properties: an empty file. YAML without a locale root: an empty mapping.
  const java = project(t, { "translate.config.json": { files: "src/messages_[locale].properties" }, "src/messages_en.properties": "a=b\n" });
  passed(spawnSync(process.execPath, [CLI, "add", "de"], { cwd: java.cwd, env: java.env(), encoding: "utf8" }));
  assert.equal(java.read("src/messages_de.properties"), "");
  const yml = project(t, { "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" }, "locales/en.yml": "a: b\n" });
  passed(spawnSync(process.execPath, [CLI, "add", "de"], { cwd: yml.cwd, env: yml.env(), encoding: "utf8" }));
  assert.equal(yml.read("locales/de.yml"), "{}\n");
  // A source that cannot be read stops add before it writes anything.
  yml.write("locales/en.yml", "a: *alias\n");
  const refused = spawnSync(process.execPath, [CLI, "add", "fr"], { cwd: yml.cwd, env: yml.env(), encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.match(refused.stdout + refused.stderr, /en\.yml:1: unsupported YAML: an alias \(\*\)/);
  assert.equal(yml.exists("locales/fr.yml"), false);
  const sick = spawnSync(process.execPath, [CLI, "doctor"], { cwd: yml.cwd, env: yml.env(), encoding: "utf8" });
  assert.equal(sick.status, 1);
  assert.match(sick.stdout + sick.stderr, /Source catalog failed to parse: .*en\.yml:1: unsupported YAML: an alias \(\*\)/);
});

test("the Action translates and stages a non-JSON project through the files input", (t) => {
  const p = project(t, {
    "lib/l10n/app_en.arb": ARB_SOURCE,
    "lib/l10n/app_de.arb": "{}\n",
    "lib/l10n/app_notes.arb": "{}\n",
    "lib/l10n/extra.json": "{}\n",
  });
  const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8" })).stdout.trim();
  git("init", "-q");
  p.write("replies.json", JSON.stringify([{ tag: "T" }]));
  const env = p.env({
    AUTOGLOT_FILES: "lib/l10n/app_[locale].arb",
    AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated",
    SUMMARY_PATH: join(p.cwd, "summary.md"),
  });
  env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
  passed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.match(p.read("lib/l10n/app_de.arb"), /"appTitle": "\[T\] Shop"/);
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  // The lock file and the target catalog: not the source, not look-alike files.
  assert.equal(git("diff", "--cached", "--name-only"), "lib/l10n/app_de.arb\ntranslate.lock");
});

test("init adds empty targets and a workflow that triggers on the project's own catalog files", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "lib/l10n/app_[locale].arb", lockFile: "translate.lock" },
    "lib/l10n/app_en.arb": ARB_SOURCE,
  });
  passed(spawnSync("git", ["init", "-q"], { cwd: p.cwd, encoding: "utf8" }));
  const result = passed(spawnSync(process.execPath, [CLI, "init", "--locales=de,fr"], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(p.read("lib/l10n/app_de.arb"), '{\n  "@@locale": "de"\n}\n');
  assert.equal(p.read("lib/l10n/app_fr.arb"), '{\n  "@@locale": "fr"\n}\n');
  assert.equal(p.read("lib/l10n/app_en.arb"), ARB_SOURCE);
  assert.equal(p.exists("messages"), false, result.stdout);
  const workflow = p.read(".github/workflows/translate.yml");
  assert.match(workflow, /    paths:\n      - "lib\/l10n\/app_\*\.arb"\n      - "translate\.config\.json"\n/);
  assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ 3 keys \(dry-run\)/);
});

// --- JSON stays exactly as it was -------------------------------------------
test("JSON: files, lock and messages are byte-for-byte what autoglot has always written", (t) => {
  const source = { home: { title: "Welcome", "cta.primary": "Buy {count} now" }, 7: "seven", list: "a\nb", "sp ace": "café \"q\"" };
  const p = project(t, { "messages/en.json": source, "messages/de.json": { home: { title: "Willkommen" }, gone: "x" }, "messages/notes.json": {} });
  assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ 5 keys \(dry-run\)\n\[translate\] notes\s+→ 5 keys \(dry-run\)/);
  passed(p.run(["--locales=de"], { replies: [{ tag: "T" }] }));
  assert.deepEqual(payloads(p), [{ 7: "seven", "home.title": "Welcome", "home.cta.primary": "Buy {count} now", list: "a\nb", "sp ace": "café \"q\"" }]);
  assert.equal(p.read("messages/de.json"), JSON.stringify({
    7: "[T] seven", home: { title: "[T] Welcome", "cta.primary": "[T] Buy {count} now" }, list: "[T] a\nb", "sp ace": "[T] café \"q\"",
  }, null, 2) + "\n");
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: messages/en.json", "hashes:", "localeHashes:", "  de:",
    `    7: ${hash("seven")}`, `    home.title: ${hash("Welcome")}`, `    home.cta.primary: ${hash("Buy {count} now")}`, `    list: ${hash("a\nb")}`, `    sp ace: ${hash("café \"q\"")}`, "",
  ].join("\n"));
  assert.equal(p.read("messages/notes.json"), "{}");
  assert.match(passed(spawnSync(process.execPath, [CLI, "doctor"], { cwd: p.cwd, env: p.env(), encoding: "utf8" })).stdout, /messages.en\.json parses with 5 keys\.\n[^]*2 target locales: de, notes\n/);
});

// --- review round: neighbours, allowlist, elision, whitespace, plurals --------
const C = String.fromCharCode;
const NBSP = C(0xa0);
const cliRun = (p, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 });

test("files next to the catalogs are never rewritten: not by name, and not when the name is a real language code", (t) => {
  const neighbours = {
    "locales/app_config.yml": "timeout: thirty\n",
    "locales/faq.yml": "q1: What?\n",
    "locales/models.yml": "user: User\n",
    "locales/dev.yml": "debug: on-call notes\n",
    // "nav" (Navajo), "bak" (Bashkir) and "new" (Newari) are language codes.
    "locales/nav.yml": "home: Home link\nabout: About link\n",
    // One key of six is also a source key: still not a translation of the source.
    "locales/bak.yml": "greeting: Hi\nmenu: Menu\nlogo: Logo\nsearch: Search\nlogin: Log in\nlogout: Log out\n",
  };
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" },
    "locales/en.yml": "greeting: Hello\nbye: Goodbye\n",
    "locales/de.yml": "{}\n",
    // A real translation with stale keys: two of its three keys are source keys.
    "locales/fr.yml": "greeting: Salut\nbye: Au revoir\nstale: vieux\n",
    "locales/new.yml": "",
    ...neighbours,
  });
  const git = (...args) => spawnSync("git", args, { cwd: p.cwd, encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  const result = passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  assert.match(result.stderr, /Skipping locales.nav\.yml: fewer than half of its keys are keys of the source catalog, so it is not treated as a translation of it\. If it is one, list your target locales as "locales": \[\.\.\., "nav"\] in /);
  assert.match(result.stderr, /Skipping locales.bak\.yml: /);
  assert.equal(p.requests().length, 3);
  for (const [path, content] of Object.entries(neighbours)) assert.equal(p.read(path), content, path);
  // An empty new file, an empty mapping and a partly translated file are all targets.
  for (const locale of ["de", "fr", "new"]) assert.equal(p.read(`locales/${locale}.yml`), 'greeting: "[T] Hello"\nbye: "[T] Goodbye"\n');
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(git("diff", "--cached", "--name-only"), "locales/de.yml\nlocales/fr.yml\nlocales/new.yml\ntranslate.lock");
  // The skipped files do not keep the run or the check from finishing.
  assert.match(passed(p.run(["--check"])).stderr, /Skipping locales.nav\.yml/);
  assert.deepEqual(Object.keys(p.lock().localeHashes ?? {}), []);
  // Asking for one by name is refused, with the way to include it.
  const asked = failed(p.run(["--locales=nav"], { replies: [{ tag: "X" }] }));
  assert.match(asked.stderr, /Fewer than half of the keys in locales.nav\.yml are keys of the source catalog[^]*add "locales": \[\.\.\., "nav"\] to /);
  // doctor applies the same rule and says so.
  const doctor = cliRun(p, "doctor");
  assert.match(doctor.stdout, /3 target locales: de, fr, new\n/);
  assert.match(doctor.stdout, /locales.nav\.yml is not treated as a target: fewer than half of its keys are keys of the source catalog\. autoglot will not write it\./);
  assert.match(doctor.stdout, /locales.bak\.yml is not treated as a target/);
  assert.match(failed(p.run(["--locales=faq"], { replies: [{ tag: "X" }] })).stderr, /Invalid target locale 'faq'/);
  assert.equal(p.read("locales/nav.yml"), neighbours["locales/nav.yml"]);
  assert.deepEqual(p.requests(), []);
});

test("a Rails directory with a neighbour under a language-code name runs clean; a copy of the source under a locale name is reported", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales" },
    "config/locales/en.yml": "en:\n  title: Hello\n",
    "config/locales/de.yml": "de: {}\n",
    "config/locales/nav.yml": "en:\n  nav:\n    home: Home\n",
  });
  const result = passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(result.stderr, /Skipping config.locales.nav\.yml/);
  assert.equal(p.read("config/locales/nav.yml"), "en:\n  nav:\n    home: Home\n");
  assert.equal(p.read("config/locales/de.yml"), 'de:\n  title: "[T] Hello"\n');
  passed(p.run(["--check"]));
  p.write("config/locales/es.yml", "en:\n  title: Hello\n");
  assert.match(failed(p.run(["--check"])).stderr, /es\.yml: expected one top-level key "es:"/);
});

test("\"locales\" in the config is the exact list of targets, for every format and for JSON", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales", locales: ["de", "nav", "pt-BR"] },
    "locales/en.yml": "greeting: Hello\n",
    "locales/de.yml": "",
    "locales/fr.yml": "greeting: Salut\n",
    "locales/nav.yml": "home: Home link\n",
  });
  const plan = passed(p.run(["--dry-run"]));
  assert.match(plan.stdout, /de\s+→ 1 keys[^]*nav\s+→ 1 keys[^]*pt-BR\s+→ 1 keys/);
  assert.doesNotMatch(plan.stdout + plan.stderr, /fr\s+→|Skipping/);
  assert.match(failed(p.run(["--locales=fr"], { replies: [{ tag: "X" }] })).stderr, /Target locale 'fr' is not in "locales" in .*translate\.config\.json\. Add it there to translate it\./);
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  // A listed file is a catalog by the user's word: its other keys are orphans. A listed locale without a file gets one.
  assert.equal(p.read("locales/nav.yml"), 'greeting: "[T] Hello"\n');
  assert.equal(p.read("locales/pt-BR.yml"), 'greeting: "[T] Hello"\n');
  assert.equal(p.read("locales/fr.yml"), "greeting: Salut\n");
  passed(p.run(["--check"]));
  p.write("translate.config.json", JSON.stringify({ source: "locales/en.yml", messagesDir: "locales", locales: "de" }));
  assert.match(failed(p.run(["--dry-run"])).stderr, /^\[translate\] "locales" must be a list of target locale codes, for example \["de", "fr", "pt-BR"\]\.\n$/);

  const j = project(t, {
    "translate.config.json": { locales: ["de"] },
    "messages/en.json": { a: "A" }, "messages/de.json": {}, "messages/package.json": { name: "not-a-catalog" }, "messages/fr.json": { a: "x" },
  });
  passed(j.run([], { replies: [{ tag: "T" }] }));
  assert.equal(j.read("messages/de.json"), '{\n  "a": "[T] A"\n}\n');
  assert.equal(j.read("messages/package.json"), '{"name":"not-a-catalog"}');
  assert.equal(j.read("messages/fr.json"), '{"a":"x"}');
  passed(j.run(["--check"]));
});

test("properties and ARB: a name that is not a locale is not a catalog", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "r/messages.properties", files: "r/messages_[locale].properties" },
    "r/messages.properties": "a=A\n",
    "r/messages_de.properties": "",
    "r/messages_dev.properties": "db.url=jdbc:x\n",
    "r/messages_test.properties": "x=y\n",
  });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.equal(p.read("r/messages_de.properties"), "a=[T] A\n");
  assert.equal(p.read("r/messages_dev.properties"), "db.url=jdbc:x\n");
  assert.equal(p.read("r/messages_test.properties"), "x=y\n");
  const a = project(t, { "l/en.arb": '{ "a": "A" }', "l/de.arb": "{}", "l/app_de.arb": '{ "other": "file" }' });
  passed(a.run(["--files=l/[locale].arb"], { replies: [{ tag: "T" }] }));
  assert.equal(a.read("l/app_de.arb"), '{ "other": "file" }');
  assert.equal(a.read("l/de.arb"), '{\n  "a": "[T] A"\n}\n');
});

test("a source without a known extension is a JSON catalog, as it always was", (t) => {
  for (const name of ["en", "en.json5", "messages.en"]) {
    const p = project(t, { [`locales/${name}`]: { a: "A" }, "locales/de.json": {} });
    passed(p.run([`--source=locales/${name}`, "--messages-dir=locales"], { replies: [{ tag: "T" }] }));
    assert.equal(p.read("locales/de.json"), '{\n  "a": "[T] A"\n}\n', name);
    assert.equal(p.read(`locales/${name}`), '{"a":"A"}');
    passed(p.run([`--source=locales/${name}`, "--messages-dir=locales", "--check"]));
  }
});

test("ARB: an apostrophe before a placeholder is text, as Flutter reads it", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "l10n/app_[locale].arb" },
    "l10n/app_en.arb": JSON.stringify({
      itemOf: "The {item} of {owner}",
      seen: "{gender, select, male{He saw the {post}} other{They saw the {post}}} of {owner}",
      things: "{n, plural, one{One {thing}} other{{n} of the {thing}}}",
    }),
    "l10n/app_fr.arb": "{}",
    "l10n/app_it.arb": "{}",
  });
  const fr = { itemOf: "L'{item} de l'{owner}", seen: "{gender, select, male{Il a vu l'{post}} other{Ils ont vu l'{post}}} d'{owner}", things: "{n, plural, one{Un {thing}} other{{n} de l'{thing}}}" };
  const it = { itemOf: "L'{item} dell'{owner}", seen: "{gender, select, male{Ha visto l'{post}} other{Hanno visto l'{post}}} dell'{owner}", things: "{n, plural, one{Un'{thing}} other{{n} dell'{thing}}}" };
  passed(p.run([], { replies: [{ input: fr }, { input: it }] }));
  assert.deepEqual(arb.parse(p.read("l10n/app_fr.arb"), {}).messages, fr);
  assert.deepEqual(arb.parse(p.read("l10n/app_it.arb"), {}).messages, it);
  assert.match(p.requests()[0].system, /These are ICU messages from a Flutter ARB file/);
  // A placeholder that is really gone is still refused.
  p.write("l10n/app_fr.arb", "{}");
  p.write("l10n/app_it.arb", JSON.stringify(it));
  const bad = { input: { ...fr, itemOf: "L'article de l'{owner}" } };
  assert.match(failed(p.run(["--locales=fr"], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'itemOf'/);
});

test("YAML: no-break and other Unicode spaces are content, in targets and in translations", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" },
    "locales/en.yml": `total: Total\nprice: "Price: "\nwide: "${C(0x3000)}"\nplainwide: x${C(0x3000)}\n`,
    "locales/fr.yml": "",
  });
  assert.deepEqual(yaml.parse(p.read("locales/en.yml"), {}).messages, { total: "Total", price: "Price: ", wide: C(0x3000), plainwide: `x${C(0x3000)}` });
  passed(p.run([], { replies: [{ input: { total: `Total${NBSP}`, price: `Prix${NBSP}:${NBSP}`, wide: C(0x3000), plainwide: `x${C(0x3000)}` } }] }));
  assert.equal(p.read("locales/fr.yml"), 'total: "Total\\_"\nprice: "Prix\\_:\\_"\nwide: "\\u3000"\nplainwide: "x\\u3000"\n');
  // A hand-written plain value that ends in a no-break space keeps it when the file is rewritten.
  p.write("locales/fr.yml", `total: Somme${NBSP}\nprice: "Prix${NBSP}:${NBSP}"\nwide: "${C(0x3000)}"\nplainwide: "x${C(0x3000)}"\nold: gone\n`);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  assert.deepEqual(yaml.parse(p.read("locales/fr.yml"), {}).messages, { total: `Somme${NBSP}`, price: `Prix${NBSP}:${NBSP}`, wide: C(0x3000), plainwide: `x${C(0x3000)}` });
});

test("YAML: a target's own plural forms are kept; placeholders in Ruby syntax are checked", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales" },
    "config/locales/en.yml": 'en:\n  apples:\n    one: "%{count} apple"\n    other: "%{count} apples"\n  total: "%<amount>.2f for %{name}"\n  misc:\n    one: One\n    label: Label\n',
    "config/locales/ru.yml": "ru: {}\n",
  });
  const reply = { "apples.one": "%{count} яблоко", "apples.other": "%{count} яблок", total: "%{name}: %<amount>.2f", "misc.one": "Один", "misc.label": "Метка" };
  passed(p.run([], { replies: [{ input: reply }] }));
  assert.match(p.requests()[0].system, /Values may hold Ruby placeholders such as %\{name\} and %<count>d/);
  // A translator adds the forms Russian needs. They are not source keys.
  p.write("config/locales/ru.yml", p.read("config/locales/ru.yml").replace('    other: "%{count} яблок"\n', '    other: "%{count} яблок"\n    few: "%{count} яблока"\n    many: "%{count} яблок"\n'));
  passed(p.run(["--check"]));
  // Under a mapping that is not all plural categories, a target-only key is an ordinary orphan.
  p.write("config/locales/ru.yml", p.read("config/locales/ru.yml").replace("    label: Метка\n", "    label: Метка\n    few: stray\n"));
  failed(p.run(["--check"]));
  p.write("config/locales/en.yml", p.read("config/locales/en.yml").replace("Label", "A label"));
  passed(p.run([], { replies: [{ input: { "misc.label": "Подпись" } }] }));
  assert.equal(p.read("config/locales/ru.yml"), 'ru:\n  apples:\n    one: "%{count} яблоко"\n    other: "%{count} яблок"\n    few: "%{count} яблока"\n    many: "%{count} яблок"\n  total: "%{name}: %<amount>.2f"\n  misc:\n    one: Один\n    label: Подпись\n');
  passed(p.run(["--check"]));
  // Losing %<amount> is refused after one retry.
  p.write("config/locales/en.yml", p.read("config/locales/en.yml").replace("for %{name}", "paid by %{name}"));
  const bad = { input: { total: "%{name}: %{amount}" } };
  assert.match(failed(p.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'total'/);
});

test("properties: numbered arguments may move but not disappear", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "src/messages_[locale].properties" },
    "src/messages_en.properties": "moved={0} moved {1,number} files to {2}\nquote=It''s {0}\n",
    "src/messages_de.properties": "",
  });
  passed(p.run([], { replies: [{ input: { moved: "{1,number} Dateien nach {2} verschoben von {0}", quote: "Es ist {0}" } }] }));
  assert.match(p.requests()[0].system, /These are Java MessageFormat patterns: keep numbered arguments such as \{0\} and \{1,number\} exactly/);
  assert.equal(p.read("src/messages_de.properties"), "moved={1,number} Dateien nach {2} verschoben von {0}\nquote=Es ist {0}\n");
  p.write("src/messages_en.properties", "moved={0} moved {1,number} files to {2} today\nquote=It''s {0}\n");
  const bad = { input: { moved: "{0} hat {1,number} Dateien verschoben" } };
  assert.match(failed(p.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'moved'\. source=\[0,1,number,2\] got=\[0,1,number\]/);
});

test("JSON: the system prompt carries no format hint", (t) => {
  const p = project(t, { "messages/en.json": { a: "A" }, "messages/de.json": {} });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(p.requests()[0].system, /not literal backslash-n sequences\. Call the emit_translations tool/);
});

test("pathological nesting is a one-line error, not a stack trace", (t) => {
  const deep = Array.from({ length: 20000 }, (_, i) => `${" ".repeat(i)}k:`).join("\n") + " v\n";
  const p = project(t, { "translate.config.json": { source: "l/en.yml", messagesDir: "l" }, "l/en.yml": deep, "l/de.yml": "" });
  const result = failed(p.run(["--dry-run"]));
  assert.equal(result.stderr, `[translate] ${join("l", "en.yml")}: unsupported YAML: mappings nested too deeply to read\n`);
});

test("add and init agree on locale spelling per format, and init names the real files", (t) => {
  const p = project(t, { "translate.config.json": { files: "lib/l10n/app_[locale].arb", lockFile: "translate.lock" }, "lib/l10n/app_en.arb": ARB_SOURCE });
  spawnSync("git", ["init", "-q"], { cwd: p.cwd });
  const init = passed(cliRun(p, "init", "--locales=pt-BR,de"));
  assert.equal(p.read("lib/l10n/app_pt_BR.arb"), '{\n  "@@locale": "pt_BR"\n}\n');
  assert.equal(p.exists("lib/l10n/app_pt-BR.arb"), false);
  assert.match(init.stdout, /autoglot will translate and commit the `lib.l10n.app_<locale>\.arb` files\./);
  assert.doesNotMatch(init.stdout, /messages\/<locale>\.json|with real strings/);
  passed(cliRun(p, "add", "zh-Hant", "pt_BR"));
  assert.equal(p.read("lib/l10n/app_zh_Hant.arb"), '{\n  "@@locale": "zh_Hant"\n}\n');
  assert.equal(failed(cliRun(p, "init", "--locales=en")).status, 1);

  // Rails spells it pt-BR, and a new file is the empty root whatever else the source holds.
  const r = project(t, { "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales" }, "config/locales/en.yml": "en:\n  version: 2\n  enabled: true\n  title: Hello\n" });
  passed(cliRun(r, "add", "es", "pt_BR"));
  assert.equal(r.read("config/locales/es.yml"), "es: {}\n");
  assert.equal(r.read("config/locales/pt-BR.yml"), "pt-BR: {}\n");
  passed(r.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.equal(r.read("config/locales/es.yml"), 'es:\n  version: 2\n  enabled: true\n  title: "[T] Hello"\n');
});

// --- second review round ------------------------------------------------------
test("pt-BR and pt_BR name one catalog in every command; two files for one locale are refused", (t) => {
  const files = {
    "l/app_en.arb": '{ "@@locale": "en", "a": "A" }',
    "l/app_pt_BR.arb": '{ "@@locale": "pt_BR" }',
    "l/app_fr.arb": "{}",
  };
  const p = project(t, { "translate.config.json": { files: "l/app_[locale].arb" }, ...files });
  spawnSync("git", ["init", "-q"], { cwd: p.cwd });
  const git = (...args) => spawnSync("git", args, { cwd: p.cwd, encoding: "utf8" }).stdout.trim();
  // --dry-run, --check and a run with the hyphen spelling all use app_pt_BR.arb.
  assert.match(passed(p.run(["--dry-run", "--locales=pt-BR"])).stdout, /pt_BR\s+→ 1 keys \(dry-run\)/);
  assert.match(failed(p.run(["--check", "--locales=PT-br"])).stdout, /Locales needing updates: pt_BR\n/);
  passed(p.run(["--locales=pt-BR"], { replies: [{ tag: "T" }] }));
  assert.equal(p.read("l/app_pt_BR.arb"), '{\n  "@@locale": "pt_BR",\n  "a": "[T] A"\n}\n');
  assert.equal(p.exists("l/app_pt-BR.arb"), false);
  passed(p.run(["--check", "--locales=pt-BR"]));
  // A locale with no file yet gets the format's spelling.
  passed(p.run(["--locales=zh-Hant"], { replies: [{ tag: "T" }] }));
  assert.equal(p.exists("l/app_zh_Hant.arb"), true);
  assert.equal(p.exists("l/app_zh-Hant.arb"), false);
  // add and init find the existing file too.
  const added = passed(cliRun(p, "add", "pt-BR"));
  assert.match(added.stdout + added.stderr, /app_pt_BR\.arb already exists/);
  passed(cliRun(p, "init", "--locales=pt-BR,zh-Hant"));
  assert.equal(p.exists("l/app_pt-BR.arb"), false);

  // The same with a "locales" list written with hyphens.
  p.write("translate.config.json", JSON.stringify({ files: "l/app_[locale].arb", locales: ["fr", "pt-BR", "es-419"] }));
  const plan = passed(p.run(["--dry-run"]));
  assert.match(plan.stdout, /es_419\s+→ 1 keys[^]*fr\s+→ 1 keys[^]*pt_BR\s+→ up to date/);
  assert.doesNotMatch(plan.stdout, /pt-BR|zh_Hant/);
  assert.match(passed(cliRun(p, "doctor")).stdout, /3 target locales: (?=.*\bfr\b)(?=.*\bpt_BR\b)(?=.*\bes_419\b)/);
  passed(p.run(["--locales=pt_BR,fr"], { replies: [{ tag: "T" }] }));
  assert.match(failed(p.run(["--locales=zh-Hant"], { replies: [] })).stderr, /Target locale 'zh-Hant' is not in "locales"/);
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 }));
  assert.equal(git("diff", "--cached", "--name-only"), "l/app_fr.arb\nl/app_pt_BR.arb\ntranslate.lock");

  // Both spellings on disk: no command picks one.
  p.write("l/app_pt-BR.arb", "{}");
  for (const args of [["--dry-run"], ["--check"], ["--locales=pt-BR"]]) {
    assert.match(failed(p.run(args, { replies: [] })).stderr, /^\[translate\] .*app_pt[-_]BR\.arb and .*app_pt[-_]BR\.arb are two files for the same locale\. Keep one of them\.\n$/);
  }
  assert.match(failed(cliRun(p, "add", "pt-BR")).stdout + failed(cliRun(p, "add", "pt-BR")).stderr, /are two files for the same locale/);
  const sick = cliRun(p, "doctor");
  assert.equal(sick.status, 1);
  assert.match(sick.stdout + sick.stderr, /are two files for the same locale/);
});

test("Rails: pt_BR on the command line means pt-BR.yml", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales", locales: ["pt_BR"] },
    "config/locales/en.yml": "en:\n  a: A\n",
    "config/locales/pt-BR.yml": "pt-BR: {}\n",
  });
  passed(p.run(["--locales=pt_BR"], { replies: [{ tag: "T" }] }));
  assert.equal(p.read("config/locales/pt-BR.yml"), 'pt-BR:\n  a: "[T] A"\n');
  assert.equal(p.exists("config/locales/pt_BR.yml"), false);
  passed(p.run(["--check"]));
});

test("a neighbour holding only values that are not text is skipped, and a run that skips everything is coherent", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" },
    "locales/en.yml": "greeting: Hello\nretries: 2\n",
    "locales/zap.yml": "attempts: 3\nenabled: true\n",
    "locales/nav.yml": "home: Home\n",
  });
  const run = passed(p.run(["--summary-path=s.md"], { replies: [] }));
  assert.match(run.stdout, /\[translate\] Locales:  0 processed, 0 skipped\n[^]*\[translate\] Not catalogs, left untouched: locales.nav\.yml, locales.zap\.yml \(2 files; list your target locales in "locales" to include one\)\.\n$/);
  assert.match(p.read("s.md"), /- \*\*Skipped:\*\* Not catalogs, left untouched: locales.nav\.yml, locales.zap\.yml/);
  assert.equal(p.read("locales/zap.yml"), "attempts: 3\nenabled: true\n");
  assert.deepEqual(p.requests(), []);
  // --check does not call skipped files pending.
  const check = passed(p.run(["--check"]));
  assert.match(check.stdout, /Not catalogs, left untouched: [^]*No target catalogs to check\.\n$/);
  assert.doesNotMatch(check.stdout, /Locales needing updates/);
  // With a real target next to them, the check is about that target only.
  p.write("locales/de.yml", "");
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: de\n/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  // A target that shares the source's non-text keys is a catalog.
  assert.equal(p.read("locales/de.yml"), 'greeting: "[T] Hello"\nretries: 2\n');
  passed(p.run(["--check"]));
});

test("YAML: a raw line separator character is refused; a locales list without targets is an error", (t) => {
  const C2 = String.fromCharCode;
  for (const code of [0x2028, 0x2029, 0x85]) {
    assert.throws(() => yaml.parse(`a: ok\nb: one${C2(code)}two\n`, { file: "en.yml" }), {
      message: `en.yml:2: unsupported YAML: a raw U+${code.toString(16).toUpperCase().padStart(4, "0")} character (write it as an escape in a double-quoted value)`,
    });
  }
  assert.deepEqual(yaml.parse('b: "one\\Ltwo\\Pthree\\Nfour"\n', {}).messages, { b: `one${C2(0x2028)}two${C2(0x2029)}three${C2(0x85)}four` });

  const p = project(t, { "translate.config.json": { source: "l/en.yml", messagesDir: "l", locales: [] }, "l/en.yml": "a: A\n", "l/de.yml": "" });
  const empty = failed(p.run(["--dry-run"]));
  assert.match(empty.stderr, /^\[translate\] "locales" in .*translate\.config\.json lists no target locale\. List the locales to translate into, for example \["de", "fr"\], or remove "locales" to find target files by name\.\n$/);
  p.write("translate.config.json", JSON.stringify({ source: "l/en.yml", messagesDir: "l", locales: ["en"] }));
  assert.match(failed(p.run(["--check"])).stderr, /lists the source locale; it is ignored\.\n\[translate\] "locales" in .* lists no target locale\./);
  p.write("translate.config.json", JSON.stringify({ source: "l/en.yml", messagesDir: "l", locales: ["en", "de"] }));
  const mixed = passed(p.run(["--dry-run"]));
  assert.equal(mixed.stderr.match(/lists the source locale; it is ignored/g).length, 1);
  assert.match(mixed.stdout, /de\s+→ 1 keys/);
});

test("placeholders are compared as written: %{name} is not {name}, %<n>d is not %<n>s, {0,number} is not {0,date}", (t) => {
  const sets = (format, value) => [...format.placeholderSets(value)[0]].sort();
  assert.deepEqual(sets(yaml, "%{name} has {{count}} and %<total>.2f of %<kind>s"), ["%<kind>s", "%<total>f", "%{name}", "{count}"]);
  assert.notDeepEqual(sets(yaml, "{name}"), sets(yaml, "%{name}"));
  assert.notDeepEqual(sets(yaml, "%<n>d"), sets(yaml, "%<n>s"));
  // Order, width and precision are free.
  assert.deepEqual(sets(yaml, "%<n>5d von %{name}"), sets(yaml, "%{name} of %<n>d"));
  assert.deepEqual(sets(properties, "{1} of {0,number,integer} on {2,date,short}"), ["0,number", "1", "2,date"]);
  assert.deepEqual(sets(properties, "{2,date,long}: {0,number} / {1}"), sets(properties, "{1} of {0,number,integer} on {2,date,short}"));
  assert.notDeepEqual(sets(properties, "{0,date}"), sets(properties, "{0,number}"));
  assert.notDeepEqual(sets(properties, "{0}"), sets(properties, "{0,number}"));

  const p = project(t, { "translate.config.json": { source: "l/en.yml", messagesDir: "l" }, "l/en.yml": 'a: "%{name} paid %<sum>d"\n', "l/de.yml": "" });
  const bad = { input: { a: "{name} zahlte %<sum>s" } };
  assert.match(failed(p.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'a'/);
  passed(p.run([], { replies: [{ input: { a: "%<sum>d von %{name}" } }] }));
});

// --- final review round ---------------------------------------------------------
test("Rails stub targets are catalogs; a neighbour of only empty or non-text values is still skipped", (t) => {
  const neighbours = {
    "config/locales/nav.yml": "main:\nabout: ~\n",
    "config/locales/zap.yml": "attempts: 3\nenabled: true\n",
  };
  const p = project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales" },
    "config/locales/en.yml": "en:\n  hello: Hello\n  home:\n    title: Home\n",
    "config/locales/de.yml": "de:\n  home:\n",
    "config/locales/fr.yml": "fr:\n",
    "config/locales/es.yml": "es: ~\n",
    "config/locales/it.yml": "---\nit: null\n",
    ...neighbours,
  });
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: de, es, fr, it\n/);
  const run = passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
  assert.match(run.stdout, /Not catalogs, left untouched: config.locales.nav\.yml, config.locales.zap\.yml \(2 files/);
  for (const locale of ["de", "fr", "es"]) assert.equal(p.read(`config/locales/${locale}.yml`), `${locale}:\n  hello: "[T] Hello"\n  home:\n    title: "[T] Home"\n`);
  assert.match(p.read("config/locales/it.yml"), /^it:\n  hello: "\[T\] Hello"\n/);
  for (const [path, content] of Object.entries(neighbours)) assert.equal(p.read(path), content, path);
  passed(p.run(["--check"]));
  assert.match(cliRun(p, "doctor").stdout, /4 target locales: de, es, fr, it\n/);
});

test("a locales list names each locale once, new files get the usual letter case, and doctor reports an empty list", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "l/app_[locale].arb", locales: ["de", "DE", "pt-BR", "pt_BR", "zh-hans-cn"] },
    "l/app_en.arb": '{ "a": "A" }',
  });
  const plan = passed(p.run(["--dry-run"]));
  assert.deepEqual(plan.stdout.match(/^\[translate\] \S+\s+→ 1 keys/gm).map((line) => line.split(/\s+/)[1]), ["de", "pt_BR", "zh_Hans_CN"]);
  passed(p.run(["--locales=ZH-HANS-CN,de"], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.equal(p.exists("l/app_zh_Hans_CN.arb"), true);
  assert.equal(p.exists("l/app_de.arb"), true);
  passed(cliRun(p, "add", "pt-br"));
  assert.equal(p.exists("l/app_pt_BR.arb"), true);
  // An existing file keeps its own spelling.
  p.write("translate.config.json", JSON.stringify({ files: "l/app_[locale].arb" }));
  p.write("l/app_fr_ca.arb", "{}");
  assert.match(passed(cliRun(p, "add", "fr-CA")).stdout, /app_fr_ca\.arb already exists/);
  passed(cliRun(p, "add", "es-mx"));
  assert.equal(p.exists("l/app_es_MX.arb"), true);

  for (const locales of [[], ["en"]]) {
    p.write("translate.config.json", JSON.stringify({ files: "l/app_[locale].arb", locales }));
    const doctor = cliRun(p, "doctor");
    assert.equal(doctor.status, 1);
    assert.match(doctor.stdout + doctor.stderr, /"locales" in .*translate\.config\.json lists no target locale\. List the locales to translate into/);
  }
});

test("YAML and properties: an ICU plural with one-word branches is not a placeholder failure", (t) => {
  const y = project(t, {
    "translate.config.json": { source: "l/en.yml", messagesDir: "l" },
    "l/en.yml": 'files: "{n, plural, one {file} other {files}} for %{name}"\npick: "{kind, select, a {apple} other {fruit}}"\n',
    "l/de.yml": "",
  });
  passed(y.run([], { replies: [{ input: { files: "{n, plural, one {Datei} other {Dateien}} für %{name}", pick: "{kind, select, a {Apfel} other {Obst}}" } }] }));
  assert.equal(yaml.parse(y.read("l/de.yml"), {}).messages.files, "{n, plural, one {Datei} other {Dateien}} für %{name}");
  // The plural's own argument and the other placeholders are still required.
  y.write("l/de.yml", "");
  const bad = { input: { files: "{n, plural, one {Datei} other {Dateien}}", pick: "{kind, select, a {Apfel} other {Obst}}" } };
  assert.match(failed(y.run([], { replies: [bad, bad] })).stderr, /placeholder mismatch on 'files'/);

  const j = project(t, {
    "translate.config.json": { files: "m/messages_[locale].properties" },
    "m/messages_en.properties": "files={0} has {n, plural, one {file} other {files}}\n",
    "m/messages_de.properties": "",
  });
  passed(j.run([], { replies: [{ input: { files: "{0} hat {n, plural, one {Datei} other {Dateien}}" } }] }));
  assert.equal(j.read("m/messages_de.properties"), "files={0} hat {n, plural, one {Datei} other {Dateien}}\n");
});

test("a neighbour whose keys are section names of the source is skipped; stubs and wrong roots are not", (t) => {
  const source = "hello: Hello\nhome:\n  title: Home\nabout:\n  body: About us\n";
  const shapes = {
    "nav.yml": "home: /\nabout: /about\ncontact: /contact\n",
    "bak.yml": "home: Home page\nabout: About page\n",
    "new.yml": "new:\n  home: /\n  about: /about\n  contact: /contact\n",
    "fil.yml": "fil:\n  home: Home page\n  about: About page\n",
  };
  const p = project(t, {
    "translate.config.json": { source: "l/en.yml", messagesDir: "l" },
    "l/en.yml": source,
    "l/de.yml": "home:\nabout: ~\n",
    ...Object.fromEntries(Object.entries(shapes).map(([name, body]) => [`l/${name}`, body])),
  });
  const run = passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.match(run.stdout, /Not catalogs, left untouched: [^\n]* \(4 files/);
  for (const [name, body] of Object.entries(shapes)) assert.equal(p.read(`l/${name}`), body, name);
  assert.equal(p.read("l/de.yml"), 'hello: "[T] Hello"\nhome:\n  title: "[T] Home"\nabout:\n  body: "[T] About us"\n');
  assert.match(cliRun(p, "doctor").stdout, /1 target locale: de\n/);

  // Rooted: the same neighbours under en.yml's Rails layout, plus targets gone wrong.
  const r = project(t, {
    "translate.config.json": { source: "l/en.yml", messagesDir: "l" },
    "l/en.yml": `en:\n${source.replace(/^/gm, "  ").trimEnd()}\n`,
    "l/nav.yml": "nav:\n  home: /\n  about: /about\n  contact: /contact\n",
    "l/de.yml": "de:\n  home:\n  about: ~\n",
    "l/fr.yml": "fr:\n",
  });
  passed(r.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.equal(r.read("l/nav.yml"), "nav:\n  home: /\n  about: /about\n  contact: /contact\n");
  assert.match(r.read("l/de.yml"), /^de:\n  hello: "\[T\] Hello"\n  home:\n    title: "\[T\] Home"\n/);
  assert.match(r.read("l/fr.yml"), /^fr:\n  hello: "\[T\] Hello"\n/);
  for (const [name, body] of [["es.yml", 'es: ""\n'], ["it.yml", "it: 3\n"], ["pt.yml", "en:\n"]]) {
    r.write(`l/${name}`, body);
    const check = failed(r.run(["--check", `--locales=${name.slice(0, 2)}`]));
    assert.match(check.stderr, new RegExp(`${name.replace(".", "\\.")}: expected one top-level key "${name.slice(0, 2)}:" holding every message`), name);
    assert.equal(r.read(`l/${name}`), body);
  }
});

test("under a flat source, a file whose only key is its own name is a neighbour; under a rooted source it is a wrong root", (t) => {
  const neighbours = { "l/nav.yml": "nav: /navigation\n", "l/de.yml": "de: 3\n", "l/no.yml": "no: Nei\n" };
  const stubs = { "l/fr.yml": "fr:\n", "l/es.yml": "es: ~\n", "l/it.yml": "it: null\n", "l/pt.yml": "pt: {}\n", "l/nl.yml": "", "l/sv.yml": "home:\nabout:\n" };
  const p = project(t, {
    "translate.config.json": { source: "l/en.yml", messagesDir: "l" },
    "l/en.yml": "hello: Hello\nhome:\n  title: Home\n",
    ...neighbours,
    ...stubs,
  });
  assert.match(passed(cliRun(p, "doctor")).stdout, /6 target locales: es, fr, it, nl, pt, sv\n/);
  const run = passed(p.run([], { replies: Object.keys(stubs).map(() => ({ tag: "T" })) }));
  assert.match(run.stdout, /Not catalogs, left untouched: [^\n]* \(3 files/);
  for (const name of ["nav", "de", "no"]) assert.match(run.stderr, new RegExp(`Skipping l.${name}\\.yml: fewer than half of its keys`), name);
  for (const [path, content] of Object.entries(neighbours)) assert.equal(p.read(path), content, path);
  for (const path of Object.keys(stubs)) assert.equal(p.read(path), 'hello: "[T] Hello"\nhome:\n  title: "[T] Home"\n', path);
  passed(p.run(["--check"]));
  assert.match(cliRun(p, "doctor").stdout, /6 target locales: es, fr, it, nl, pt, sv\n/);

  // Rooted: the same shapes are a target with the wrong root, reported and left alone.
  const wrong = { "de.yml": 'de: ""\n', "es.yml": "es: 3\n", "it.yml": "it: Italiano\n", "pt.yml": "en:\n", "nl.yml": "en: x\n" };
  const rooted = { "fr.yml": "fr:\n", "sv.yml": "sv: ~\n", "da.yml": "da: null\n", "fi.yml": "fi:\n  home:\n", "pl.yml": "pl: {}\n", "cs.yml": "" };
  const r = project(t, {
    "translate.config.json": { source: "l/en.yml", messagesDir: "l" },
    "l/en.yml": "en:\n  hello: Hello\n  home:\n    title: Home\n",
    ...Object.fromEntries(Object.entries({ ...wrong, ...rooted }).map(([name, body]) => [`l/${name}`, body])),
  });
  const mixed = failed(r.run([], { replies: Object.keys(rooted).map(() => ({ tag: "T" })) }));
  assert.doesNotMatch(mixed.stdout + mixed.stderr, /Skipping|Not catalogs/);
  for (const [name, body] of Object.entries(wrong)) {
    const locale = name.slice(0, 2);
    assert.match(mixed.stderr, new RegExp(`${locale}\\.yml: expected one top-level key "${locale}:" holding every message`), name);
    assert.equal(r.read(`l/${name}`), body, name);
  }
  for (const name of Object.keys(rooted)) {
    const locale = name.slice(0, 2);
    assert.equal(r.read(`l/${name}`), `${locale}:\n  hello: "[T] Hello"\n  home:\n    title: "[T] Home"\n`, name);
  }
  assert.match(cliRun(r, "doctor").stdout, /11 target locales: /);
});

// --- a source named for one format that holds another ------------------------
const lockFor = (source, values) => ["version: 1", `source: ${source}`, "hashes:", ...Object.entries(values).map(([key, value]) => `  ${key}: ${hash(value)}`), ""].join("\n");

test("a .properties or YAML source that holds JSON stops the run, --check and --dry-run before anything is written", (t) => {
  const text = '\ufeff{\n  "hello": "Hello",\n  "nav": { "home": "Home" }\n}\n';
  const advice = {
    "Java properties": 'Rename it to en.json (or set "source" to a .json file).',
    YAML: 'Rename it to en.json (or set "source" to a .json file), or rewrite it as block-style YAML.',
  };
  for (const [source, label, content = text] of [["messages/en.properties", "Java properties"], ["messages/en.properties", "Java properties", "{}\n"], ["config/locales/en.yml", "YAML"]]) {
    const dir = source.slice(0, source.lastIndexOf("/"));
    const ext = source.slice(source.lastIndexOf("."));
    const lock = lockFor(source, { hello: "Hello", "nav.home": "Home" });
    const p = project(t, {
      "translate.config.json": { source, messagesDir: dir },
      [source]: content,
      [`${dir}/de.json`]: '{"hello":"Hallo","nav":{"home":"Start"}}',
      [`${dir}/fr${ext}`]: "",
      "translate.lock": lock,
    });
    for (const args of [[], ["--check"], ["--dry-run"], ["--locales=fr"]]) {
      const result = failed(p.run(args, { replies: [{ tag: "T" }] }));
      assert.equal(result.stdout, "", args.join(" "));
      assert.equal(result.stderr, `[translate] ${join(...source.split("/"))} contains JSON, but its ${ext} extension makes autoglot read it as ${label}. ${advice[label]} Nothing was written.\n`);
      assert.equal(p.read("translate.lock"), lock);
      assert.equal(p.read(`${dir}/fr${ext}`), "");
      assert.equal(p.exists("translate-summary.md"), false);
      assert.deepEqual(p.requests(), []);
    }
  }
  // Under a "files" pattern, the pattern's extension has to change too.
  const java = project(t, { "translate.config.json": { files: "src/messages_[locale].properties" }, "src/messages_en.properties": text });
  assert.equal(failed(java.run([])).stderr, `[translate] ${join("src", "messages_en.properties")} contains JSON, but its .properties extension makes autoglot read it as Java properties. Rename it to messages_en.json and change the extension in "files" to .json. Nothing was written.\n`);
});

test("a source read in the wrong format, with no target catalog, leaves the lock byte-identical", (t) => {
  // JSON with a comment and a trailing comma is not JSON, so it is read as .properties lines.
  const lock = lockFor("messages/en.properties", { hello: "Hello", bye: "Bye" });
  const p = project(t, {
    "translate.config.json": { source: "messages/en.properties", messagesDir: "messages" },
    "messages/en.properties": '{\n  // greeting\n  "hello": "Hello",\n  "bye": "Bye",\n}\n',
    "translate.lock": lock,
  });
  const result = passed(p.run([]));
  assert.equal(p.read("translate.lock"), lock);
  assert.match(result.stdout, /^\[translate\] translate\.lock left unchanged: this run found no target catalog it could read, and saving the lock would drop the hashes it records for keys the source does not have\.$/m);
  // Written as .properties, the same keys are up to date.
  p.write("messages/en.properties", "hello=Hello\nbye=Bye\n");
  passed(p.run(["--check"]));
  assert.doesNotMatch(passed(p.run([])).stdout, /left unchanged/);
  assert.equal(p.read("translate.lock"), lock);
});

test("JSON catalogs next to a source in another format, or lock history with no file, are reported and fail --check", (t) => {
  // 0.5.0 read every source as JSON: flat JSON in en.arb translated de.json and pt_BR.json.
  const source = '{\n  "hello": "Hello",\n  "bye": "Bye"\n}\n';
  const lock = lockFor("messages/en.arb", { hello: "Hello", bye: "Bye" });
  const p = project(t, {
    "translate.config.json": { source: "messages/en.arb", messagesDir: "messages" },
    "messages/en.arb": source,
    "messages/de.json": '{"hello":"Hallo","bye":"Tschüss"}',
    "messages/pt_BR.json": '{"hello":"Olá","bye":"Tchau"}',
    "messages/settings.json": "{}",
    // Named like a locale (Navajo, Indonesian), but not translations of the source.
    "messages/nav.json": '{"items":["/","/about"]}',
    "messages/id.json": "null",
    "translate.lock": lock,
  });
  const note = `[translate] No [locale].arb target found, but ${join("messages", "de.json")} and ${join("messages", "pt_BR.json")} are JSON translations of the source. Only [locale].arb files are targets: the source file's extension (.arb) chooses the format. If ${join("messages", "en.arb")} holds JSON, rename it to en.json; otherwise convert those files to .arb.`;
  const check = failed(p.run(["--check"]));
  assert.equal(check.stdout.split("\n").filter((line) => line === note).length, 1, check.stdout);
  assert.doesNotMatch(check.stdout, /All selected locales up to date|autoglot add/);
  for (const args of [["--dry-run", "--summary-path=plan.md"], []]) {
    const result = passed(p.run(args, { replies: [] }));
    assert.equal(result.stdout.split("\n").filter((line) => line === note).length, 1, result.stdout);
    // The note replaces the hint to add targets, which would not help here.
    assert.doesNotMatch(result.stdout, /No target locales found|autoglot add/);
    assert.ok(p.read(args.length ? "plan.md" : "translate-summary.md").includes(`\n- **Warning:** ${note.slice("[translate] ".length)}\n`));
  }
  assert.equal(p.read("translate.lock"), lock);
  assert.equal(p.read("messages/de.json"), '{"hello":"Hallo","bye":"Tschüss"}');
  assert.deepEqual(p.requests(), []);

  // With en.json next to en.arb, renaming is no way out; under "files", the pattern changes too.
  p.write("messages/en.json", "{}");
  assert.match(failed(p.run(["--check"])).stdout, /are JSON translations of the source\. Only \[locale\]\.arb files are targets: the source file's extension \(\.arb\) chooses the format\. Convert those files to \.arb to translate them from .*en\.arb\.\n/);
  const flutter = project(t, {
    "translate.config.json": { files: "lib/l10n/app_[locale].arb" },
    "lib/l10n/app_en.arb": source,
    "lib/l10n/app_de.json": '{"hello":"Hallo"}',
  });
  assert.match(failed(flutter.run(["--check"])).stdout, /app_de\.json is a JSON translation of the source\. [^\n]* If .*app_en\.arb holds JSON, rename it to app_en\.json and change the extension in "files" to \.json; otherwise convert that file to \.arb\.\n/);

  // History in the lock for locales whose catalog is gone is reported, with no advice to rename.
  const java = project(t, {
    "translate.config.json": { files: "src/messages_[locale].properties" },
    "src/messages_en.properties": "hello=Hello\n",
    "translate.lock": ["version: 1", "source: src/messages_en.properties", "hashes:", `  hello: ${hash("Hello")}`, "localeHashes:", "  de:", `    hello: ${hash("Hi")}`, "  fr:", `    hello: ${hash("Hi")}`, ""].join("\n"),
  });
  assert.match(failed(java.run(["--check"])).stdout, /^\[translate\] No messages_\[locale\]\.properties target found, but translate\.lock records translations for de and fr, which have no messages_\[locale\]\.properties file\. Only messages_\[locale\]\.properties files are targets: the source file's extension \(\.properties\) chooses the format\.$/m);

  // A project that has not added a target yet is not warned, and its --check passes.
  for (const files of [{}, { "messages/settings.json": "{}", "messages/en.json": "{}", "messages/nav.json": '{"items":["/"]}', "messages/de.json": '{"title":"Titel","menu":"Menü"}' }]) {
    const fresh = project(t, {
      "translate.config.json": { source: "messages/en.arb", messagesDir: "messages" },
      "messages/en.arb": source,
      "translate.lock": lock,
      ...files,
    });
    const clean = passed(fresh.run(["--check"]));
    assert.doesNotMatch(clean.stdout, /target found, but/);
    assert.match(clean.stdout, /No target locales found — add one with `autoglot add <locale>`/);
    assert.match(clean.stdout, /All selected locales up to date/);
  }
});

// --- neighbours and unreadable files in a --locales run ----------------------
const NEIGHBOUR = "x: 1\ny: two\nz: three\n";
function withNeighbour(t, files, config = {}) {
  return project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales", ...config },
    // An unrelated file whose name is a language code (Indonesian).
    "config/locales/id.yml": NEIGHBOUR,
    ...files,
  });
}
function neighbourUntouched(p) {
  assert.equal(p.read("config/locales/id.yml"), NEIGHBOUR);
  assert.equal(Object.hasOwn(p.lock().localeHashes ?? {}, "id"), false);
}

test("a neighbour file gets no lock history when a --locales run follows a removed source key", (t) => {
  const p = withNeighbour(t, { "config/locales/en.yml": "a: Apple\nb: Banana\nc: Cherry\n", "config/locales/fr.yml": "" });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  p.write("config/locales/en.yml", "a: Apple\nb: Banana\n");
  passed(p.run(["--locales=fr"], { replies: [] }));
  neighbourUntouched(p);
  assert.match(passed(p.run([], { replies: [{ tag: "X" }] })).stderr, /Skipping config.locales.id\.yml/);
  neighbourUntouched(p);
  assert.deepEqual(p.requests(), []);
});

test("a neighbour file gets no lock history from a --locales run over a namespace only one locale has", (t) => {
  const p = withNeighbour(t, { "config/locales/en.yml": "title: Hello\nadmin:\n  panel: Panel\n", "config/locales/fr.yml": "" }, { namespaces: { admin: ["fr"] } });
  passed(p.run(["--locales=fr"], { replies: [{ tag: "T" }] }));
  neighbourUntouched(p);
  passed(p.run([], { replies: [{ tag: "X" }] }));
  neighbourUntouched(p);
  assert.deepEqual(p.requests(), []);
});

test("under a rooted source, a neighbour file gets no lock history from a --locales run, so later runs still pass", (t) => {
  // With history, the neighbour would be a target with the wrong root, and every run would exit 1.
  const p = withNeighbour(t, { "config/locales/en.yml": "en:\n  a: Apple\n  b: Banana\n  c: Cherry\n", "config/locales/fr.yml": "fr: {}\n" });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  p.write("config/locales/en.yml", "en:\n  a: Apple\n  b: Banana\n");
  passed(p.run(["--locales=fr"], { replies: [] }));
  neighbourUntouched(p);
  passed(p.run([], { replies: [] }));
  passed(p.run(["--check"]));
  neighbourUntouched(p);
});

test("a target that cannot be read gets no new lock history, keeps the history it has, and stays pending", (t) => {
  const broken = "a: &x Apfel\nb: *x\n";
  const p = project(t, {
    "translate.config.json": { source: "config/locales/en.yml", messagesDir: "config/locales" },
    "config/locales/en.yml": "a: Apple\nb: Banana\nc: Cherry\n",
    "config/locales/fr.yml": "",
  });
  passed(p.run([], { replies: [{ tag: "T" }] }));
  p.write("config/locales/de.yml", broken);
  // Unselected and unread in a --locales run.
  p.write("config/locales/en.yml", "a: Apple\nb: Banana\n");
  passed(p.run(["--locales=fr"], { replies: [] }));
  assert.equal(p.lock().localeHashes, undefined);
  // Selected and unreadable in a full run.
  p.write("config/locales/en.yml", "a: Apple\n");
  assert.match(failed(p.run([], { replies: [] })).stderr, /1 target catalog could not be read and was left untouched: de\./);
  assert.equal(p.lock().localeHashes, undefined);
  assert.equal(p.read("config/locales/de.yml"), broken);
  failed(p.run(["--check", "--locales=de"]));

  // History it already has is kept.
  const lock = ["version: 1", "source: config/locales/en.yml", "hashes:", `  a: ${hash("Apple")}`, "localeHashes:", "  de:", `    a: ${hash("Apfel")}`, ""].join("\n");
  p.write("translate.lock", lock);
  p.write("config/locales/en.yml", "a: Apple\nb: Banana\n");
  passed(p.run(["--locales=fr"], { replies: [{ tag: "T" }] }));
  // de holds the shared hash of b back, so fr records its own.
  assert.deepEqual(p.lock().localeHashes, { fr: { b: hash("Banana") }, de: { a: hash("Apfel") } });
  // Fixed, de is translated: its recorded hash is not the source's.
  p.write("config/locales/de.yml", "a: Apfel\n");
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(p.requests().map(({ payload }) => payload), [{ a: "Apple", b: "Banana" }]);
  passed(p.run(["--check"]));

  // A JSON catalog under a "files" pattern that does not parse is unread the same way.
  const j = project(t, { "translate.config.json": { files: "i18n/[locale].json" }, "i18n/en.json": { a: "Apple", b: "Banana" }, "i18n/fr.json": {} });
  passed(j.run([], { replies: [{ tag: "T" }] }));
  j.write("i18n/de.json", "{ not json");
  j.write("i18n/en.json", JSON.stringify({ a: "Apple" }));
  passed(j.run(["--locales=fr"], { replies: [] }));
  assert.equal(j.lock().localeHashes, undefined);
  assert.equal(j.read("i18n/de.json"), "{ not json");
});

test("an unselected file that cannot be judged never costs a --locales run its lock", (t) => {
  // fr.json holds null: no catalog, and reading it as one throws.
  const p = project(t, {
    "translate.config.json": { files: "locales/[locale].json" },
    "locales/en.json": { a: "Hello", b: "Bye" },
    "locales/de.json": {},
    "locales/fr.json": "null\n",
  });
  const first = passed(p.run(["--locales=de"], { replies: [{ tag: "T" }] }));
  assert.equal(first.stderr, "");
  assert.deepEqual(payloads(p), [{ a: "Hello", b: "Bye" }]);
  assert.equal(p.read("locales/de.json"), '{\n  "a": "[T] Hello",\n  "b": "[T] Bye"\n}\n');
  assert.deepEqual(p.lock().localeHashes, { de: { a: hash("Hello"), b: hash("Bye") } });
  // Nothing paid for is asked for again.
  passed(p.run(["--locales=de"], { replies: [] }));
  assert.deepEqual(p.requests(), []);
  assert.equal(p.read("locales/fr.json"), "null\n");
});
