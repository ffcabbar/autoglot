// `--adopt`: recording the translations a project already has as current.
// End-to-end runs of the CLI against a simulated provider, for JSON, YAML,
// ARB and .properties. Nothing here reaches a network, and no adopt run is
// given an API key or a reply to return.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { classifyAdoption, hash } from "../bin/helpers.mjs";
import { CLI, project } from "./fixtures/cli-fixture.mjs";

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}
function failed(result, status = 1) {
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
}
// The payload of every request, keyed by the locale it was for.
const sent = (p) => Object.fromEntries(p.requests().map(({ user, payload }) => [/\(([^)]+)\)\.\n/.exec(user)[1], payload]));
// Every file of the project except what the test harness itself writes.
function tree(p, dir = "") {
  const out = {};
  for (const entry of readdirSync(join(p.cwd, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (["replies.json", "requests.jsonl", "provider.mjs"].includes(path)) continue;
    if (entry.isDirectory()) Object.assign(out, tree(p, path));
    else out[path] = readFileSync(join(p.cwd, path), "utf8");
  }
  return out;
}
// An adopt run: no API key, no reply to give, and no request made.
function adopt(p, ...flags) {
  const before = tree(p);
  const result = p.run(["--adopt", ...flags]);
  assert.deepEqual(p.requests(), [], "an adopt run made a provider request");
  const after = tree(p);
  for (const files of [before, after]) for (const path of Object.keys(files)) if (path.endsWith(".lock")) delete files[path];
  assert.deepEqual(after, before, "an adopt run wrote a file other than the lock");
  return result;
}
const row = (stdout, locale) => new RegExp(`^\\[translate\\] ${locale}\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)$`, "m").exec(stdout)?.slice(1).map(Number);

// Translates a project with the simulated provider, then throws the lock away
// and adopts the result: the lock must come back byte for byte, and the next
// run must have nothing to send.
function adoptsWhatARunWrote(p, locales) {
  passed(p.run([], { replies: locales.map(() => ({ tag: "T" })) }));
  assert.equal(p.requests().length, locales.length);
  const written = p.read("translate.lock");
  rmSync(join(p.cwd, "translate.lock"));
  failed(p.run(["--check"]));
  assert.match(passed(adopt(p, "--dry-run")).stdout, /After adopting, the next run would send nothing: every key would be recorded as translated\./);
  assert.equal(p.exists("translate.lock"), false);
  const result = passed(adopt(p));
  assert.equal(p.read("translate.lock"), written);
  assert.match(result.stdout, /The next run sends nothing: every key is recorded as translated\./);
  passed(p.run(["--check"]));
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  // Adopting again changes nothing.
  assert.match(passed(adopt(p)).stdout, /Nothing to adopt\. translate\.lock was left as it is\./);
  assert.equal(p.read("translate.lock"), written);
  return result;
}

// --- the classification ------------------------------------------------------
test("classifyAdoption sorts keys by what the target holds and what the lock records", () => {
  const source = { a: "A", b: "B", c: "C", d: "D", e: "E", f: "F", g: "  ", n: 3, list: ["x"] };
  const sourceHashes = new Map(Object.entries(source).map(([key, value]) => [key, hash(value)]));
  const recorded = (key) => ({ b: hash("B"), c: hash("old C"), e: hash("old E"), f: hash("F") })[key] ?? null;
  const target = { a: "a", b: "", c: "c", d: "", g: "", n: 4, list: null };
  const base = { keys: Object.keys(source), source, target, sourceHashes, recorded };
  assert.deepEqual(classifyAdoption(base), {
    current: ["b"], adopt: ["a", "g", "n"], changed: ["c"], empty: ["d", "list"], missing: ["e", "f"],
    held: ["c", "d", "e", "list"], free: [], staleAdopted: 0, identical: 0,
  });
  const all = classifyAdoption({ ...base, includeChanged: true, allowEmpty: true });
  assert.deepEqual(all.adopt, ["a", "c", "d", "g", "n"]);
  assert.deepEqual([all.changed, all.empty, all.held, all.staleAdopted], [[], ["list"], ["e", "list"], 1]);
  // Without history a missing key is held by nothing but its absence.
  const fresh = classifyAdoption({ ...base, target: { a: "A", d: 5 }, recorded: () => null });
  assert.deepEqual([fresh.adopt, fresh.empty, fresh.identical], [["a"], ["d"], 1]);
  assert.deepEqual(fresh.free, fresh.missing);
  assert.deepEqual(fresh.held, ["d"]);
});

// --- JSON --------------------------------------------------------------------
const SOURCE = { home: { title: "Welcome", cta: "Buy {count} now" }, bye: "Goodbye", ok: "OK" };

test("JSON: adopting a fully translated project writes the lock a run would have written", (t) => {
  const p = project(t, { "messages/en.json": SOURCE, "messages/de.json": {}, "messages/fr.json": {} });
  const result = adoptsWhatARunWrote(p, ["de", "fr"]);
  assert.match(result.stdout, /translate\.lock does not exist yet, so there is nothing to compare against: every translation found is accepted/);
  assert.match(result.stdout, /Adopted 8 translations in 2 locales → translate\.lock/);
  assert.deepEqual(row(result.stdout, "de"), [4, 0, 0, 0, 0, 0]);
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: messages/en.json", "hashes:",
    `  home.title: ${hash("Welcome")}`, `  home.cta: ${hash("Buy {count} now")}`, `  bye: ${hash("Goodbye")}`, `  ok: ${hash("OK")}`, "",
  ].join("\n"));

  // Afterwards one edited source string is the only thing sent, to every locale.
  p.write("messages/en.json", JSON.stringify({ ...SOURCE, bye: "See you" }));
  passed(p.run([], { replies: [{ tag: "U" }, { tag: "U" }] }));
  assert.deepEqual(sent(p), { de: { bye: "See you" }, fr: { bye: "See you" } });
});

test("JSON: missing and empty keys stay pending, target-only keys are counted and left alone", (t) => {
  const de = { home: { title: "Willkommen", cta: "" }, bye: "Tschüss", extra: "nur hier", old: { a: "b" } };
  const fr = { home: { title: "Bienvenue", cta: "Achetez {count}" }, bye: "Au revoir", ok: "OK" };
  const p = project(t, { "messages/en.json": SOURCE, "messages/de.json": de, "messages/fr.json": fr, "messages/ja.json": {} });
  const plan = passed(adopt(p, "--dry-run"));
  assert.equal(p.exists("translate.lock"), false);
  assert.match(plan.stdout, /Adopting existing translations \(dry-run\)/);
  assert.match(plan.stdout, /Would adopt 6 translations in 2 locales \(dry-run: translate\.lock was not written\)\./);
  assert.match(plan.stdout, /After adopting, the next run would send 6 keys: de 2, ja 4\./);

  const result = passed(adopt(p));
  assert.equal(result.stdout.replace("Adopting existing translations:", "Adopting existing translations (dry-run):")
    .replace("Adopted 6 translations in 2 locales → translate.lock", "Would adopt 6 translations in 2 locales (dry-run: translate.lock was not written).")
    .replace("The next run sends 6 keys", "After adopting, the next run would send 6 keys"), plan.stdout);
  // adopted, already current, missing, empty, source changed, target-only
  assert.deepEqual(row(result.stdout, "de"), [2, 0, 1, 1, 0, 2]);
  assert.deepEqual(row(result.stdout, "fr"), [4, 0, 0, 0, 0, 0]);
  assert.deepEqual(row(result.stdout, "ja"), [0, 0, 4, 0, 0, 0]);
  assert.match(result.stdout, /Not adopted: 1 key with an empty value in the target \(de 1\)\. Set "allowEmptyTranslations": true/);
  assert.match(result.stdout, /1 adopted value is identical to the source text \(fr 1\)\./);
  assert.match(result.stdout, /The next run sends 6 keys: de 2, ja 4\./);
  assert.match(result.stdout, /The next run also removes 2 target-only keys \(keys the source catalog does not have[^)]*\): de 2\./);
  // A key that one locale lacks or holds empty is held back for everyone, and
  // each locale that has it records it as its own. Japanese has nothing yet,
  // so no key reaches the shared hashes before its first run.
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: messages/en.json", "hashes:", "localeHashes:",
    "  de:", `    home.title: ${hash("Welcome")}`, `    bye: ${hash("Goodbye")}`,
    "  fr:", `    home.title: ${hash("Welcome")}`, `    home.cta: ${hash("Buy {count} now")}`, `    bye: ${hash("Goodbye")}`, `    ok: ${hash("OK")}`, "",
  ].join("\n"));

  const check = failed(p.run(["--check"]));
  assert.match(check.stdout, /Delta keys: home\.title, home\.cta, bye, ok\n/);
  assert.match(check.stdout, /Locales needing updates: de, ja\n/);
  assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ 2 keys \(dry-run\)\n\[translate\] fr\s+→ up to date \(skipped\)\n\[translate\] ja\s+→ 4 keys \(dry-run\)/);

  // The run sends exactly what is missing, then nothing.
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  assert.deepEqual(sent(p), {
    de: { "home.cta": "Buy {count} now", ok: "OK" },
    ja: { "home.title": "Welcome", "home.cta": "Buy {count} now", bye: "Goodbye", ok: "OK" },
  });
  assert.deepEqual(JSON.parse(p.read("messages/de.json")), { home: { title: "Willkommen", cta: "[T] Buy {count} now" }, bye: "Tschüss", ok: "[T] OK" });
  assert.deepEqual(JSON.parse(p.read("messages/fr.json")), fr);
  assert.equal(p.lock().localeHashes, undefined);
  assert.deepEqual(Object.keys(p.lock().hashes), ["home.title", "home.cta", "bye", "ok"]);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));
});

test("JSON: an empty translation is adopted when allowEmptyTranslations is set", (t) => {
  const p = project(t, {
    "translate.config.json": { allowEmptyTranslations: true },
    "messages/en.json": SOURCE,
    "messages/de.json": { home: { title: "Willkommen", cta: "" }, bye: "Tschüss", ok: null },
  });
  const result = passed(adopt(p));
  // null is not a translation, whatever the setting.
  assert.deepEqual(row(result.stdout, "de"), [3, 0, 0, 1, 0, 0]);
  assert.match(result.stdout, /Not adopted: 1 key with an empty value in the target \(de 1\)\.\n/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { ok: "OK" } });
});

test("JSON: --locales adopts the selected locales and leaves the others pending", (t) => {
  const translated = (tag) => ({ home: { title: `${tag} title`, cta: `${tag} {count}` }, bye: `${tag} bye`, ok: `${tag} ok` });
  const p = project(t, { "messages/en.json": SOURCE, "messages/de.json": translated("de"), "messages/fr.json": translated("fr") });
  const result = passed(adopt(p, "--locales=de"));
  assert.equal(row(result.stdout, "fr"), undefined);
  assert.match(result.stdout, /Not selected, not adopted: fr\./);
  assert.match(result.stdout, /The next run for the selected locales sends nothing/);
  // Exactly what `--locales=de` writes when a run translates only German.
  assert.deepEqual(p.lock().hashes, {});
  assert.deepEqual(Object.keys(p.lock().localeHashes), ["de"]);
  assert.equal(Object.keys(p.lock().localeHashes.de).length, 4);
  passed(p.run(["--check", "--locales=de"]));
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: fr\n/);
  assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ up to date \(skipped\)\n\[translate\] fr\s+→ 4 keys \(dry-run\)/);

  // Adopting the rest later gives the lock of one full adoption.
  passed(adopt(p, "--locales=fr"));
  const stepwise = p.read("translate.lock");
  rmSync(join(p.cwd, "translate.lock"));
  passed(adopt(p));
  assert.equal(p.read("translate.lock"), stepwise);
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run(["--check"]));
});

test("JSON: with a lock, a key whose source text changed is not adopted unless --include-changed is passed", (t) => {
  const p = project(t, { "messages/en.json": SOURCE, "messages/de.json": {}, "messages/fr.json": {} });
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  // The source changes one string, drops one key and gains one that only
  // German already has a translation for.
  const { ok: dropped, ...kept } = SOURCE;
  p.write("messages/en.json", JSON.stringify({ ...kept, bye: "See you", fresh: "New" }));
  p.write("messages/de.json", JSON.stringify({ ...JSON.parse(p.read("messages/de.json")), fresh: "Neu" }));
  const before = p.lock();

  const safe = passed(adopt(p));
  assert.doesNotMatch(safe.stdout, /nothing to compare against/);
  assert.deepEqual(row(safe.stdout, "de"), [1, 2, 0, 0, 1, 1]);
  assert.deepEqual(row(safe.stdout, "fr"), [0, 2, 1, 0, 1, 1]);
  assert.match(safe.stdout, /Adopted 1 translation in 1 locale → translate\.lock/);
  assert.match(safe.stdout, /Not adopted: 2 keys whose source text changed since the lock recorded it \(de 1, fr 1\)\.[^\n]* run --adopt --include-changed\./);
  assert.match(safe.stdout, /The next run sends 3 keys: de 1, fr 2\./);
  // Nothing recorded before is changed or dropped, including the removed key.
  // The new key is recorded for German only: French lacks it, so it stays out
  // of the shared hashes and pending for French by its hash too.
  assert.deepEqual(p.lock().hashes, before.hashes);
  assert.equal(p.lock().hashes.bye, hash("Goodbye"));
  assert.equal(p.lock().hashes.ok, hash("OK"));
  assert.deepEqual(p.lock().localeHashes, { de: { fresh: hash("New") } });
  assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ 1 keys \(dry-run\)\n\[translate\] fr\s+→ 2 keys \(dry-run\)/);
  const again = p.read("translate.lock");
  assert.match(passed(adopt(p)).stdout, /Nothing to adopt\. translate\.lock was left as it is\./);
  assert.equal(p.read("translate.lock"), again);

  const forced = passed(adopt(p, "--include-changed"));
  assert.deepEqual(row(forced.stdout, "de"), [1, 3, 0, 0, 0, 1]);
  assert.match(forced.stdout, /2 adopted translations belong to a key whose source text changed since the lock recorded it \(--include-changed\): de 1, fr 1\./);
  assert.match(forced.stdout, /The next run sends 1 key: fr 1\./);
  assert.equal(p.lock().hashes.bye, hash("See you"));
  assert.equal(p.lock().hashes.ok, hash("OK"));
  assert.deepEqual(p.lock().localeHashes, { de: { fresh: hash("New") } });
  passed(p.run([], { replies: [{ tag: "V" }] }));
  assert.deepEqual(sent(p), { fr: { fresh: "New" } });
  // The run then removes the dropped key from the targets and the lock, as always.
  assert.equal(JSON.parse(p.read("messages/de.json")).bye, "[T] Goodbye");
  assert.equal("ok" in JSON.parse(p.read("messages/de.json")), false);
  assert.deepEqual(Object.keys(p.lock().hashes).sort(), ["bye", "fresh", "home.cta", "home.title"]);
  passed(p.run(["--check"]));
});

// A key that a target lacks must stay pending there by its hash, not only by
// its absence: it can appear in the file before the next run (an extraction
// tool writes "", a merge brings an old value, someone copies the English).
test("JSON: a key one target lacks stays pending there after --adopt, even once it appears in the file", (t) => {
  for (const value of ["", "Cherry"]) {
    const p = project(t, {
      "messages/en.json": { a: "Apple", b: "Banana", c: "Cherry" },
      "messages/de.json": { a: "Apfel", b: "Banane", c: "Kirsche" },
      "messages/fr.json": { a: "Pomme", b: "Banane" },
    });
    const result = passed(adopt(p));
    assert.deepEqual(row(result.stdout, "fr"), [2, 0, 1, 0, 0, 0]);
    assert.deepEqual(p.lock().hashes, { a: hash("Apple"), b: hash("Banana") });
    assert.deepEqual(p.lock().localeHashes, { de: { c: hash("Cherry") } });

    p.write("messages/fr.json", JSON.stringify({ a: "Pomme", b: "Banane", c: value }));
    assert.match(failed(p.run(["--check"])).stdout, /Delta keys: c\n[^]*Locales needing updates: fr\n/);
    assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ up to date \(skipped\)\n\[translate\] fr\s+→ 1 keys \(dry-run\)/);
    passed(p.run([], { replies: [{ tag: "T" }] }));
    assert.deepEqual(sent(p), { fr: { c: "Cherry" } });
    assert.equal(p.lock().localeHashes, undefined);
    passed(p.run(["--check"]));
  }
});

test("JSON: --adopt keeps what a run left pending for a locale, and only adds what that locale has", (t) => {
  const p = project(t, { "messages/en.json": { a: "Apple", b: "Banana" }, "messages/de.json": {}, "messages/fr.json": {} });
  passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
  // The source grows and only German is translated.
  p.write("messages/en.json", JSON.stringify({ a: "Apple", b: "Banana", c: "Cherry", d: "Date" }));
  passed(p.run(["--locales=de"], { replies: [{ tag: "T" }] }));
  assert.deepEqual(p.lock().hashes, { a: hash("Apple"), b: hash("Banana") });
  assert.deepEqual(p.lock().localeHashes, { de: { c: hash("Cherry"), d: hash("Date") } });
  // French gets one of the new keys by hand.
  p.write("messages/fr.json", JSON.stringify({ ...JSON.parse(p.read("messages/fr.json")), d: "Datte" }));
  failed(p.run(["--check"]));

  const result = passed(adopt(p));
  assert.deepEqual(row(result.stdout, "de"), [0, 4, 0, 0, 0, 0]);
  assert.deepEqual(row(result.stdout, "fr"), [1, 2, 1, 0, 0, 0]);
  // d is recorded for everyone. c is not: French still lacks it.
  assert.deepEqual(p.lock().hashes, { a: hash("Apple"), b: hash("Banana"), d: hash("Date") });
  assert.deepEqual(p.lock().localeHashes, { de: { c: hash("Cherry") } });

  // c then appears in the French file without a translation: it is still sent.
  p.write("messages/fr.json", JSON.stringify({ ...JSON.parse(p.read("messages/fr.json")), c: "" }));
  assert.match(failed(p.run(["--check"])).stdout, /Delta keys: c\n[^]*Locales needing updates: fr\n/);
  passed(p.run([], { replies: [{ tag: "U" }] }));
  assert.deepEqual(sent(p), { fr: { c: "Cherry" } });
  assert.equal(JSON.parse(p.read("messages/fr.json")).d, "Datte");
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run(["--check"]));
});

test("JSON: a target that cannot be read is reported and not adopted while the others are", (t) => {
  const p = project(t, {
    "messages/en.json": SOURCE,
    "messages/de.json": { bye: "Tschüss" },
    "messages/fr.json": "{ not json",
    "messages/it.json": "[1, 2]",
  });
  const result = failed(adopt(p));
  assert.match(result.stderr, /^\[translate\] messages.fr\.json: .*JSON.*\n\[translate\] messages.it\.json: expected an object of messages at the root of the file\n/);
  assert.match(result.stderr, /\[translate\] 2 target catalogs could not be read and were left untouched: fr, it\. Fix the files named above and run again\.\n$/);
  assert.doesNotMatch(result.stderr, /\n\s+at /);
  assert.deepEqual(row(result.stdout, "de"), [1, 0, 3, 0, 0, 0]);
  // The plan covers the locales that were read, and says so.
  assert.match(result.stdout, /The next run for the locales above sends 3 keys: de 3\.\n/);
  // The unread locales stay pending, exactly as after a run that skipped them.
  assert.deepEqual(p.lock().hashes, {});
  assert.deepEqual(p.lock().localeHashes, { de: { bye: hash("Goodbye") } });

  // With every readable locale complete, it claims no more than that.
  p.write("messages/de.json", JSON.stringify({ home: { title: "Willkommen", cta: "Kaufen {count}" }, bye: "Tschüss", ok: "OK" }));
  for (const flags of [["--dry-run"], []]) {
    const complete = failed(adopt(p, ...flags));
    assert.match(complete.stdout, flags.length ? /After adopting, the next run for the locales above would send nothing\.\n/ : /The next run for the locales above sends nothing\.\n/);
    assert.doesNotMatch(complete.stdout, /every key/);
  }
});

test("JSON: namespaces restrict what a locale adopts, and the lock matches a run's", (t) => {
  const p = project(t, {
    "translate.config.json": { namespaces: { home: ["de"] } },
    "messages/en.json": SOURCE, "messages/de.json": {}, "messages/fr.json": {},
  });
  const result = adoptsWhatARunWrote(p, ["de", "fr"]);
  assert.deepEqual(row(result.stdout, "de"), [4, 0, 0, 0, 0, 0]);
  assert.deepEqual(row(result.stdout, "fr"), [2, 0, 0, 0, 0, 0]);
});

test("JSON: a value outside a locale's namespaces keeps the hash recorded for it when the shared hash moves", (t) => {
  const p = project(t, {
    "translate.config.json": { namespaces: { admin: ["fr"] } },
    "messages/en.json": { hi: "Hi", admin: { t: "Admin v2" } },
    "messages/de.json": { hi: "Hallo", admin: { t: "Admin v1 (de)" } },
    "messages/fr.json": { hi: "Salut", admin: { t: "Admin v2 (fr), updated by hand" } },
    "translate.lock": `version: 1\nsource: messages/en.json\nhashes:\n  hi: ${hash("Hi")}\n  admin.t: ${hash("Admin v1")}\n`,
  });
  const result = passed(adopt(p, "--include-changed"));
  assert.deepEqual(row(result.stdout, "fr"), [1, 1, 0, 0, 0, 0]);
  assert.deepEqual(row(result.stdout, "de"), [0, 1, 0, 0, 0, 1]);
  // French is recorded for the new text. German's value, outside its
  // namespaces and never looked at, stays recorded against the old one.
  assert.deepEqual(p.lock().hashes, { hi: hash("Hi"), "admin.t": hash("Admin v2") });
  assert.deepEqual(p.lock().localeHashes, { de: { "admin.t": hash("Admin v1") } });
  const lock = p.read("translate.lock");
  for (const flags of [["--include-changed"], []]) {
    assert.match(passed(adopt(p, ...flags)).stdout, /Nothing to adopt\./);
    assert.equal(p.read("translate.lock"), lock);
  }

  // With the namespace lifted, German's value is translated, not taken as current.
  p.write("translate.config.json", JSON.stringify({ namespaces: {} }));
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: de\n/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { "admin.t": "Admin v2" } });
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run(["--check"]));
});

test("JSON: a key two spellings of one catalog record differently counts as recorded for an older source text", (t) => {
  const p = project(t, {
    "messages/en.json": { k: "New", j: "Joy" },
    "messages/pt-br.json": { k: "Antigo", j: "Alegria" },
    // Written as pt-BR, for the file that is now pt-br.json.
    "translate.lock": `version: 1\nsource: messages/en.json\nhashes:\n  k: ${hash("New")}\nlocaleHashes:\n  pt-BR:\n    k: ${hash("Old")}\n`,
  });
  if (!p.exists("messages/pt-BR.json")) return t.skip("case-sensitive filesystem");
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: pt-br\n/);

  const result = passed(adopt(p));
  // adopted, already current, missing, empty, source changed, target-only
  assert.deepEqual(row(result.stdout, "pt-br"), [1, 0, 0, 0, 1, 0]);
  // The older hash is kept, under the catalog's own spelling.
  assert.deepEqual(p.lock().hashes, { k: hash("New"), j: hash("Joy") });
  assert.deepEqual(p.lock().localeHashes, { "pt-br": { k: hash("Old") } });
  const lock = p.read("translate.lock");
  assert.match(passed(adopt(p)).stdout, /Nothing to adopt\./);
  assert.equal(p.read("translate.lock"), lock);
  assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates: pt-br\n/);

  assert.deepEqual(row(passed(adopt(p, "--include-changed")).stdout, "pt-br"), [1, 1, 0, 0, 0, 0]);
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run(["--check"]));
});

test("--adopt needs no provider, rejects a value, and cannot be combined with --check or the importer", (t) => {
  const p = project(t, { "messages/en.json": SOURCE, "messages/de.json": { bye: "Tschüss" } });
  p.write("replies.json", "[]");
  // A provider setting that would stop a run does not stop an adoption.
  const env = p.env({ AUTOGLOT_PROVIDER: "openai", AUTOGLOT_BASE_URL: "not a url" });
  const cli = (...args) => spawnSync(process.execPath, ["--import", "./provider.mjs", CLI, ...args], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 });
  failed(cli("--dry-run"));
  assert.match(passed(cli("--adopt")).stdout, /Adopted 1 translation in 1 locale → translate\.lock/);
  assert.equal(p.exists("requests.jsonl"), false);
  const lock = p.read("translate.lock");

  for (const [args, message] of [
    [["--adopt=all"], /^\[translate\] --adopt takes no value\. Use --adopt, or --adopt --include-changed /],
    [["--include-changed"], /^\[translate\] --include-changed only applies to --adopt\.\n$/],
    [["--adopt", "--include-changed=yes"], /^\[translate\] --include-changed takes no value\.\n$/],
    [["--adopt", "--check"], /^\[translate\] --adopt cannot be combined with --check\. /],
    [["--adopt", "--import-languine"], /^\[translate\] --adopt cannot be combined with --import-languine\. /],
  ]) {
    assert.match(failed(p.run(args)).stderr, message);
  }
  assert.match(failed(p.run(["--adopt", "--locales=en"])).stderr, /Invalid target locale 'en'/);
  assert.match(failed(p.run(["--adopt", "--source=messages/nope.json"])).stderr, /Source file not found: /);
  assert.equal(p.read("translate.lock"), lock);
  assert.match(passed(p.run(["--help"])).stdout, /--adopt  +Record the translations already in your target files\n[^]*--include-changed  +With --adopt: /);

  // A project with nothing translated yet gets no lock file.
  const empty = project(t, { "messages/en.json": SOURCE, "messages/de.json": {} });
  assert.match(passed(adopt(empty)).stdout, /Nothing to adopt\. translate\.lock was left as it is\.\n[^]*The next run sends 4 keys: de 4\./);
  assert.equal(empty.exists("translate.lock"), false);
  const none = project(t, { "messages/en.json": SOURCE });
  assert.match(passed(adopt(none)).stdout, /No target catalog to adopt\./);
  assert.equal(none.exists("translate.lock"), false);
});

test("--adopt refuses a config file that a run refuses, with the same message", (t) => {
  for (const [config, message] of [
    [{ apiKey: "sk-test" }, /^\[translate\] Remove the API key from \S*translate\.config\.json\. Keys are read from the environment only /],
    [{ provider: "nope" }, /^\[translate\] Unknown provider 'nope'\. /],
    [{ allowEmptyTranslations: "yes" }, /^\[translate\] "allowEmptyTranslations" must be true or false\.\n$/],
    [{ pricing: { input: "1" } }, /^\[translate\] "pricing" must look like /],
    [{ chunkSize: 0 }, /^\[translate\] "chunkSize" must be a positive integer\.\n$/],
  ]) {
    const p = project(t, { "translate.config.json": config, "messages/en.json": SOURCE, "messages/de.json": { bye: "Tschüss" } });
    const run = failed(p.run(["--dry-run"]));
    const adopted = failed(adopt(p));
    assert.match(adopted.stderr, message);
    assert.equal(adopted.stderr, run.stderr);
    assert.equal(adopted.stdout, "");
    assert.equal(p.exists("translate.lock"), false);
  }
  // A key in the config is refused even when the environment would stop a run first.
  const p = project(t, { "translate.config.json": { apiKey: "sk-test" }, "messages/en.json": SOURCE, "messages/de.json": { bye: "Tschüss" } });
  p.write("replies.json", "[]");
  const env = p.env({ AUTOGLOT_PROVIDER: "openai", AUTOGLOT_BASE_URL: "not a url" });
  const result = spawnSync(process.execPath, ["--import", "./provider.mjs", CLI, "--adopt"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 });
  assert.match(failed(result).stderr, /^\[translate\] Remove the API key from /);
  assert.equal(p.exists("translate.lock"), false);
});

// --- YAML with a Rails locale root -------------------------------------------
const RAILS = { source: "config/locales/en.yml", messagesDir: "config/locales" };
const RAILS_SOURCE = "en:\n  title: Hello\n  greeting: Hi %{name}\n  blank: Text\n  none: More\n  limit: 3\n  days:\n    - Monday\n    - Tuesday\n";

test("YAML: a Rails project is adopted; empty and non-text values stay pending", (t) => {
  const p = project(t, {
    "translate.config.json": RAILS,
    "config/locales/en.yml": RAILS_SOURCE,
    "config/locales/de.yml": 'de:\n  title: Hallo\n  greeting: Hallo %{name}\n  blank: ""\n  none: ~\n  limit: 5\n  days:\n    - Montag\n    - Dienstag\n',
    "config/locales/models.yml": "en:\n  user: User\n",
  });
  const result = passed(adopt(p));
  // `limit` is a number, so it is no message. `none: ~` holds no text: missing.
  assert.deepEqual(row(result.stdout, "de"), [4, 0, 1, 1, 0, 0]);
  assert.match(result.stdout, /The next run sends 2 keys: de 2\./);
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: config/locales/en.yml", "hashes:",
    `  title: ${hash("Hello")}`, `  greeting: ${hash("Hi %{name}")}`,
    `  days.0: ${hash("Monday")}`, `  days.1: ${hash("Tuesday")}`, "",
  ].join("\n"));
  // A key no locale has a translation for is not recorded: it stays new.
  assert.match(failed(p.run(["--check"])).stdout, /Delta keys: blank, none\n[^]*Locales needing updates: de\n/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { blank: "Text", none: "More" } });
  assert.equal(p.read("config/locales/de.yml"), 'de:\n  title: Hallo\n  greeting: Hallo %{name}\n  blank: "[T] Text"\n  none: "[T] More"\n  limit: 5\n  days:\n    - Montag\n    - Dienstag\n');
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  passed(p.run(["--check"]));
});

test("YAML: a fully translated Rails project gets the lock a run would have written", (t) => {
  const p = project(t, { "translate.config.json": RAILS, "config/locales/en.yml": RAILS_SOURCE, "config/locales/de.yml": "de: {}\n", "config/locales/pt-BR.yml": "" });
  adoptsWhatARunWrote(p, ["de", "pt-BR"]);
});

test("YAML: a neighbour file is not adopted, and a large catalog next to a small source is pointed at \"locales\"", (t) => {
  // A full rails-i18n style de.yml: one of its five messages is in the source.
  const de = "de:\n  title: Hallo\n  date:\n    formats:\n      default: \"%d.%m.%Y\"\n      short: \"%e. %b\"\n    order:\n      - :day\n  errors:\n    blank: muss ausgefüllt werden\n    taken: ist bereits vergeben\n";
  const p = project(t, {
    "translate.config.json": RAILS,
    "config/locales/en.yml": "en:\n  title: Hello\n  greeting: Hi %{name}\n",
    "config/locales/de.yml": de,
    "config/locales/fr.yml": "fr:\n  title: Bonjour\n  greeting: Salut %{name}\n",
  });
  const result = passed(adopt(p));
  assert.match(result.stderr, /Skipping config.locales.de\.yml: fewer than half of its keys are keys of the source catalog/);
  assert.equal(row(result.stdout, "de"), undefined);
  assert.deepEqual(row(result.stdout, "fr"), [2, 0, 0, 0, 0, 0]);
  assert.match(result.stdout, /Not adopted: config.locales.de\.yml \(see the warning above\)\. If it is a translation of config.locales.en\.yml, add "locales": \[\.\.\., "de"\] to translate\.config\.json and run --adopt again\. Be aware that the next run then removes the 4 of its 5 messages that the source catalog does not have\./);
  assert.match(result.stdout, /Not catalogs, left untouched: config.locales.de\.yml /);
  // No history for the skipped file: it is still not a target afterwards.
  assert.equal(p.lock().localeHashes, undefined);
  assert.deepEqual(Object.keys(p.lock().hashes), ["title", "greeting"]);
  assert.match(passed(p.run([])).stderr, /Skipping config.locales.de\.yml/);
  assert.deepEqual(p.requests(), []);
  assert.equal(p.read("config/locales/de.yml"), de);
  // Naming it does not adopt it either.
  const lock = p.read("translate.lock");
  assert.match(failed(adopt(p, "--locales=de")).stderr, /Fewer than half of the keys in config.locales.de\.yml are keys of the source catalog[^]*add "locales": \[\.\.\., "de"\] to /);
  assert.equal(p.read("translate.lock"), lock);

  // Listed in "locales" it is a target: adopted, with the keys a run would remove counted.
  rmSync(join(p.cwd, "translate.lock"));
  p.write("translate.config.json", JSON.stringify({ ...RAILS, locales: ["de", "fr"] }));
  const listed = passed(adopt(p));
  assert.deepEqual(row(listed.stdout, "de"), [1, 0, 1, 0, 0, 4]);
  assert.match(listed.stdout, /The next run sends 1 key: de 1\./);
  assert.match(listed.stdout, /The next run also removes 4 target-only keys [^\n]*: de 4\. Add them to the source first if they should stay\./);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { greeting: "Hi %{name}" } });
});

test("YAML: a target that cannot be read is reported with its line and not adopted", (t) => {
  const p = project(t, {
    "translate.config.json": RAILS,
    "config/locales/en.yml": "en:\n  title: Hello\n",
    "config/locales/de.yml": "de:\n  title: Hallo\n",
    "config/locales/fr.yml": "fr:\n  title: *alias\n",
  });
  const result = failed(adopt(p));
  assert.match(result.stderr, /fr\.yml:2: unsupported YAML: an alias \(\*\)\n[^]*1 target catalog could not be read and was left untouched: fr\./);
  assert.deepEqual(p.lock().localeHashes, { de: { title: hash("Hello") } });
  // An unreadable source stops the adoption before anything is written.
  rmSync(join(p.cwd, "translate.lock"));
  p.write("config/locales/en.yml", "en:\n  title: *alias\n");
  assert.match(failed(adopt(p)).stderr, /^\[translate\] config.locales.en\.yml:2: unsupported YAML: an alias \(\*\)\n$/);
  assert.equal(p.exists("translate.lock"), false);
});

// --- ARB ---------------------------------------------------------------------
const ARB_SOURCE = '{\n  "@@locale": "en",\n  "appTitle": "Shop",\n  "@appTitle": { "description": "Shown in the app bar" },\n  "greeting": "Hello {name}",\n  "cart": "{count, plural, =0{No items} one{item} other{{count} items}}"\n}\n';
const ARB = { files: "lib/l10n/app_[locale].arb" };

test("ARB: metadata is not adopted, a partial target keeps its missing keys pending", (t) => {
  const p = project(t, {
    "translate.config.json": ARB,
    "lib/l10n/app_en.arb": ARB_SOURCE,
    "lib/l10n/app_de.arb": '{\n  "@@locale": "de",\n  "appTitle": "Laden",\n  "greeting": "Hallo {name}",\n  "cart": "{count, plural, =0{Leer} one{Artikel} other{{count} Artikel}}"\n}\n',
    "lib/l10n/app_pt_BR.arb": '{\n  "@@locale": "pt_BR",\n  "appTitle": "Loja",\n  "@appTitle": { "x-reviewed": true },\n  "legacy": "antigo"\n}\n',
    "lib/l10n/app_notes.arb": '{ "not": "a locale" }\n',
  });
  const result = passed(adopt(p));
  assert.deepEqual(row(result.stdout, "de"), [3, 0, 0, 0, 0, 0]);
  assert.deepEqual(row(result.stdout, "pt_BR"), [1, 0, 2, 0, 0, 1]);
  // The keys pt_BR lacks are recorded for German alone until pt_BR has them.
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: lib/l10n/app_en.arb", "hashes:", `  appTitle: ${hash("Shop")}`,
    "localeHashes:", "  de:", `    greeting: ${hash("Hello {name}")}`,
    `    cart: ${hash("{count, plural, =0{No items} one{item} other{{count} items}}")}`, "",
  ].join("\n"));
  assert.match(failed(p.run(["--check"])).stdout, /Delta keys: greeting, cart\n[^]*Locales needing updates: pt_BR\n/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { pt_BR: { greeting: "Hello {name}", cart: "{count, plural, =0{No items} one{item} other{{count} items}}" } });
  assert.match(p.read("lib/l10n/app_pt_BR.arb"), /"appTitle": "Loja",\n  "@appTitle": \{\n    "x-reviewed": true\n  \},\n  "greeting": "\[T\] Hello \{name\}"/);
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run(["--check"]));
});

test("ARB: a fully translated project gets the lock a run would have written", (t) => {
  const p = project(t, { "translate.config.json": ARB, "lib/l10n/app_en.arb": ARB_SOURCE, "lib/l10n/app_de.arb": "{}\n", "lib/l10n/app_pt_BR.arb": "{}\n" });
  adoptsWhatARunWrote(p, ["de", "pt_BR"]);
});

// --- Java properties ---------------------------------------------------------
const JAVA = { files: "src/messages_[locale].properties" };
const JAVA_SOURCE = "checkout.title=Checkout\ncheckout.total=Total: {0}\nfarewell=Goodbye\n";

test("properties: flat keys are adopted, an empty value and a missing key stay pending", (t) => {
  const p = project(t, {
    "translate.config.json": JAVA,
    "src/messages_en.properties": JAVA_SOURCE,
    "src/messages_de.properties": "# reviewed\ncheckout.title=Kasse\ncheckout.total=\nunused=alt\n",
    "src/messages_fr.properties": "checkout.title=Paiement\ncheckout.total=Total : {0}\nfarewell=Au revoir\n",
  });
  const result = passed(adopt(p, "--locales=de,fr"));
  assert.deepEqual(row(result.stdout, "de"), [1, 0, 1, 1, 0, 1]);
  assert.deepEqual(row(result.stdout, "fr"), [3, 0, 0, 0, 0, 0]);
  // German holds checkout.total empty and lacks farewell: French records both.
  assert.equal(p.read("translate.lock"), [
    "version: 1", "source: src/messages_en.properties", "hashes:",
    `  checkout.title: ${hash("Checkout")}`,
    "localeHashes:", "  fr:", `    checkout.total: ${hash("Total: {0}")}`, `    farewell: ${hash("Goodbye")}`, "",
  ].join("\n"));
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(sent(p), { de: { "checkout.total": "Total: {0}", farewell: "Goodbye" } });
  assert.equal(p.read("src/messages_de.properties"), "checkout.title=Kasse\ncheckout.total=[T] Total: {0}\nfarewell=[T] Goodbye\n");
  assert.equal(p.lock().localeHashes, undefined);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
});

test("properties: a fully translated project gets the lock a run would have written", (t) => {
  const p = project(t, { "translate.config.json": JAVA, "src/messages_en.properties": JAVA_SOURCE, "src/messages_de.properties": "", "src/messages_pt_BR.properties": "" });
  adoptsWhatARunWrote(p, ["de", "pt_BR"]);
});

// --- every format: an existing lock, --dry-run and --locales -----------------
for (const [name, files, sourcePath, edit, key, value, locale, other] of [
  ["YAML", { "translate.config.json": RAILS, "config/locales/en.yml": RAILS_SOURCE, "config/locales/de.yml": "de: {}\n", "config/locales/pt-BR.yml": "" },
    "config/locales/en.yml", ["title: Hello", "title: Hello there"], "title", "Hello there", "pt-BR", "de"],
  ["ARB", { "translate.config.json": ARB, "lib/l10n/app_en.arb": ARB_SOURCE, "lib/l10n/app_de.arb": "{}\n", "lib/l10n/app_pt_BR.arb": "{}\n" },
    "lib/l10n/app_en.arb", ['"Shop"', '"Store"'], "appTitle", "Store", "pt_BR", "de"],
  ["properties", { "translate.config.json": JAVA, "src/messages_en.properties": JAVA_SOURCE, "src/messages_de.properties": "", "src/messages_pt_BR.properties": "" },
    "src/messages_en.properties", ["farewell=Goodbye", "farewell=See you"], "farewell", "See you", "pt_BR", "de"],
]) {
  test(`${name}: after a source edit, --adopt keeps the changed key pending unless --include-changed is passed`, (t) => {
    const p = project(t, files);
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
    const recorded = p.lock().hashes[key];
    p.write(sourcePath, p.read(sourcePath).replace(...edit));
    const lock = p.read("translate.lock");

    // The safe default, as a plan and for real: nothing is adopted.
    for (const flags of [["--dry-run"], []]) {
      const safe = passed(adopt(p, `--locales=${locale}`, ...flags));
      assert.equal(row(safe.stdout, locale)[0], 0);
      assert.equal(row(safe.stdout, locale)[4], 1);
      assert.equal(row(safe.stdout, other), undefined);
      assert.match(safe.stdout, /Nothing to adopt\. translate\.lock was left as it is\./);
      const next = flags.length ? "After adopting, the next run for the selected locales would send" : "The next run for the selected locales sends";
      assert.match(safe.stdout, new RegExp(`${next} 1 key: ${locale} 1\\.`));
      assert.equal(p.read("translate.lock"), lock);
    }
    // The override, as a plan (nothing written) and for real.
    assert.match(passed(adopt(p, `--locales=${locale}`, "--include-changed", "--dry-run")).stdout, /Would adopt 1 translation in 1 locale \(dry-run: translate\.lock was not written\)\./);
    assert.equal(p.read("translate.lock"), lock);
    const forced = passed(adopt(p, `--locales=${locale}`, "--include-changed"));
    assert.equal(row(forced.stdout, locale)[0], 1);
    assert.match(forced.stdout, new RegExp(`Not selected, not adopted: ${other}\\.`));
    // One locale has caught up: its own entry, the shared hash unchanged.
    assert.deepEqual(p.lock().localeHashes, { [locale]: { [key]: hash(value) } });
    assert.equal(p.lock().hashes[key], recorded);
    passed(p.run(["--check", `--locales=${locale}`]));

    // The run sends the changed key to the other locale only, and the lock converges.
    passed(p.run([], { replies: [{ tag: "U" }] }));
    assert.deepEqual(sent(p), { [other]: { [key]: value } });
    assert.equal(p.lock().localeHashes, undefined);
    assert.equal(p.lock().hashes[key], hash(value));
    passed(p.run(["--check"]));
  });
}

test("--adopt follows --source, --messages-dir, --lock-file, --files and --config", (t) => {
  const p = project(t, {
    "i18n/en.json": SOURCE, "i18n/de.json": { bye: "Tschüss" },
    "lib/app_en.arb": ARB_SOURCE, "lib/app_de.arb": '{ "appTitle": "Laden" }\n',
    "cfg/t.json": { source: "../src/messages_en.properties", files: "../src/messages_[locale].properties", lockFile: "java.lock" },
    "src/messages_en.properties": JAVA_SOURCE, "src/messages_de.properties": "farewell=Tschüss\n",
  });
  assert.match(passed(adopt(p, "--source=i18n/en.json", "--messages-dir=i18n", "--lock-file=locks/json.lock")).stdout, /Adopted 1 translation in 1 locale → locks.json\.lock/);
  assert.equal(p.read("locks/json.lock"), `version: 1\nsource: ../i18n/en.json\nhashes:\n  bye: ${hash("Goodbye")}\n`);
  passed(adopt(p, "--source=lib/app_en.arb", "--files=lib/app_[locale].arb", "--lock-file=arb.lock"));
  assert.equal(p.read("arb.lock"), `version: 1\nsource: lib/app_en.arb\nhashes:\n  appTitle: ${hash("Shop")}\n`);
  passed(adopt(p, "--config=cfg/t.json"));
  assert.equal(p.read("cfg/java.lock"), `version: 1\nsource: ../src/messages_en.properties\nhashes:\n  farewell: ${hash("Goodbye")}\n`);
  assert.equal(p.exists("translate.lock"), false);
  // A JSON source that does not parse is one line, with nothing written.
  p.write("i18n/en.json", "{ broken");
  rmSync(join(p.cwd, "locks/json.lock"));
  const broken = failed(adopt(p, "--source=i18n/en.json", "--messages-dir=i18n", "--lock-file=locks/json.lock"));
  assert.match(broken.stderr, /^\[translate\] i18n.en\.json: .*JSON.*\n$/);
  assert.equal(p.exists("locks/json.lock"), false);
});

test("YAML: a neighbour left out by --locales gets no lock entry, so it is still skipped afterwards", (t) => {
  for (const namespaces of [undefined, { admin: ["fr"] }]) {
    const p = project(t, {
      "translate.config.json": { source: "locales/en.yml", messagesDir: "locales", ...(namespaces ? { namespaces } : {}) },
      "locales/en.yml": "title: Hello\nadmin:\n  x: Admin\n",
      "locales/fr.yml": "title: Bonjour\nadmin:\n  x: Administration\n",
      // "nav" is a language code; this file is a menu, not a catalog.
      "locales/nav.yml": "home: /\nabout: /about\ncontact: /contact\n",
      "locales/it.yml": "title: Ciao\n",
    });
    const result = passed(adopt(p, "--locales=fr"));
    assert.match(result.stdout, /Not selected, not adopted: it\./);
    assert.equal(Object.hasOwn(p.lock().localeHashes ?? {}, "nav"), false);
    const next = passed(p.run(["--dry-run"]));
    assert.match(next.stderr, /Skipping locales.nav\.yml: /);
    assert.match(next.stdout, new RegExp(`it\\s+→ ${namespaces ? 1 : 2} keys \\(dry-run\\)`));
    assert.doesNotMatch(next.stdout, /nav\s+→/);
  }
});

test("YAML: a file left out by --locales that cannot be read gets no lock entry, so unrelated content later is still skipped", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales", namespaces: { admin: ["fr"] } },
    "locales/en.yml": "title: Hello\nadmin:\n  panel: Panel\n",
    "locales/fr.yml": "title: Bonjour\nadmin:\n  panel: Tableau\n",
    "locales/id.yml": "x: *alias\n",
  });
  for (const flags of [["--dry-run"], []]) {
    assert.match(passed(adopt(p, "--locales=fr", ...flags)).stdout, /Not selected, not adopted: id\./);
  }
  assert.equal(Object.hasOwn(p.lock().localeHashes ?? {}, "id"), false);
  const other = "x: 1\ny: two\nz: three\n";
  p.write("locales/id.yml", other);
  const next = passed(p.run(["--dry-run"]));
  assert.match(next.stderr, /Skipping locales.id\.yml: /);
  assert.doesNotMatch(next.stdout, /id\s+→/);
});

test("--adopt keeps the lock as it is when no target can be read, and stops on a source in the wrong format", (t) => {
  const lock = `version: 1\nsource: locales/en.yml\nhashes:\n  title: ${hash("Hello")}\n  gone: ${hash("Gone")}\nlocaleHashes:\n  de:\n    title: ${hash("Hi")}\n`;
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales" },
    "locales/en.yml": "title: Hello\n",
    "locales/de.yml": "title: *alias\n",
    "translate.lock": lock,
  });
  for (const flags of [[], ["--include-changed"], ["--dry-run"]]) {
    assert.match(failed(adopt(p, ...flags)).stderr, /1 target catalog could not be read and was left untouched: de\./);
    assert.equal(p.read("translate.lock"), lock);
  }
  // A .properties source that holds JSON stops adoption as it stops a run.
  const java = project(t, {
    "translate.config.json": { files: "src/messages_[locale].properties" },
    "src/messages_en.properties": JSON.stringify({ title: "Hello" }),
    "src/messages_de.properties": "title=Hallo\n",
  });
  const run = failed(java.run(["--dry-run"]));
  assert.match(run.stderr, /contains JSON, but its \.properties extension/);
  assert.equal(failed(adopt(java)).stderr, run.stderr);
  assert.equal(java.exists("translate.lock"), false);
});

test("YAML: an empty target gets no lock entry for a key outside its namespaces, so unrelated content later is still skipped", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "locales/en.yml", messagesDir: "locales", namespaces: { admin: ["fr"] } },
    "locales/en.yml": "hi: Hi\nadmin:\n  t: Admin v2\n",
    "locales/fr.yml": "hi: Salut\nadmin:\n  t: Admin v2 (fr)\n",
    "locales/de.yml": "",
    "translate.lock": `version: 1\nsource: locales/en.yml\nhashes:\n  hi: ${hash("Hi")}\n  admin.t: ${hash("Admin v1")}\n`,
  });
  assert.deepEqual(row(passed(adopt(p, "--include-changed")).stdout, "fr"), [1, 1, 0, 0, 0, 0]);
  // German's file holds no value of admin.t, so it has nothing to keep.
  assert.deepEqual(p.lock().hashes, { hi: hash("Hi"), "admin.t": hash("Admin v2") });
  assert.equal(p.lock().localeHashes, undefined);
  // A file that is not a catalog of these messages, later saved under that name, is still skipped.
  const other = "x: 1\ny: two\nz: three\n";
  p.write("locales/de.yml", other);
  const next = passed(p.run(["--dry-run"]));
  assert.match(next.stderr, /Skipping locales.de\.yml: /);
  assert.doesNotMatch(next.stdout, /de\s+→/);
  passed(p.run([]));
  assert.deepEqual(p.requests(), []);
  assert.equal(p.read("locales/de.yml"), other);
});

// --- init and doctor ---------------------------------------------------------
test("doctor and init point at --adopt when targets hold translations and the lock records nothing", (t) => {
  const p = project(t, {
    "translate.config.json": { source: "messages/en.json", messagesDir: "messages", lockFile: "translate.lock" },
    "messages/en.json": SOURCE, "messages/de.json": { bye: "Tschüss" }, "messages/fr.json": {}, "messages/it.json": { bye: "" },
  });
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: p.cwd, env: p.env(), encoding: "utf8", timeout: 15000 });
  const hint = /1 target catalog already holds translations \(de\) and the lock file records none of them, so the first run would translate every key again and overwrite them\. Run `npx autoglot --adopt` first to record them as current\./;
  assert.match(cli("doctor").stdout, hint);
  passed(spawnSync("git", ["init", "-q"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 }));
  const init = passed(cli("init", "--locales=de,fr"));
  assert.match(init.stdout, /Next steps[^]*\d+\.[^\n]* 1 target catalog already holds translations \(de\)[^\n]*`npx autoglot --adopt`/);

  passed(adopt(p));
  assert.doesNotMatch(cli("doctor").stdout, /--adopt/);
  assert.doesNotMatch(passed(cli("init", "--locales=de,fr")).stdout, /--adopt/);
  // Nothing to say about a project whose targets are still empty.
  const fresh = project(t, { "messages/en.json": SOURCE, "messages/de.json": {} });
  assert.doesNotMatch(passed(spawnSync(process.execPath, [CLI, "doctor"], { cwd: fresh.cwd, env: fresh.env(), encoding: "utf8", timeout: 15000 })).stdout, /--adopt/);
});
