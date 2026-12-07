// Several files per locale: "files": "public/locales/[locale]/[namespace].json".
// Each file of the source locale's directory is a namespace, translated as a
// catalog of its own with its own lock file (translate.<namespace>.lock).
// Pattern parsing, discovery, then end-to-end runs of the CLI, add, doctor,
// init and the Action's staging step against a simulated provider. Nothing
// here reaches a network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { caseTwins, catalogLayout } from "../bin/catalogs.mjs";
import { resolvePaths } from "../bin/config.mjs";
import { hash, parseLockYaml } from "../bin/helpers.mjs";
import { ACTION_CLI, CLI, project } from "./fixtures/cli-fixture.mjs";
import { safeEnv } from "./fixtures/test-env.mjs";

const FILES = "public/locales/[locale]/[namespace].json";
const COMMON = { title: "Save", nav: { home: "Home" } };
const HOME = { hero: { cta: "Start now, {name}" } };

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}
function failed(result, status = 1) {
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
}
const shown = (path) => join(...path.split("/"));
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");
// What was sent, as "<locale>/<namespace>: <keys>", sorted.
const sent = (p) => p.requests().map(({ user, payload }) => `${/\(([^)]+)\)\.\n/.exec(user)[1]}/${/Namespace context:\n- ([^:]+):/.exec(user)[1]}: ${Object.keys(payload).join(",")}`).sort();
const lockOf = (p, ns) => parseLockYaml(p.read(`translate.${ns}.lock`));

// Every file of a project with its content, except what the fixture writes
// for each run and the git directory. Symbolic links by their target.
function tree(dir) {
  const out = {};
  const walk = (rel) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if ([".git", "replies.json", "requests.jsonl", "provider.mjs", "translate-summary.md"].includes(path)) continue;
      if (entry.isSymbolicLink()) out[path] = "-> link";
      else if (entry.isDirectory()) {
        out[`${path}/`] = null;
        walk(path);
      } else out[path] = readFileSync(join(dir, path), "utf8");
    }
  };
  walk("");
  return out;
}

// A next-i18next project: two namespaces in en, de and fr targets.
function nextI18next(t, extra = {}, config = {}) {
  return project(t, {
    "translate.config.json": { files: FILES, ...config },
    "public/locales/en/common.json": COMMON,
    "public/locales/en/home.json": HOME,
    "public/locales/de/common.json": {},
    "public/locales/fr/common.json": {},
    ...extra,
  });
}

// Answers every request as "[<locale>] <value>", after `wait` ms, except the
// requests of `fail` ("<locale>/<namespace>"), which get an HTTP 400.
const provider = ({ fail = "", wait = 0, failWait = 0 } = {}) => `
import { appendFileSync } from "node:fs";
globalThis.fetch = async (url, { body }) => {
  const request = JSON.parse(body);
  const user = request.messages[0].content;
  const locale = /\\(([^)]+)\\)\\.\\n/.exec(user)[1];
  const ns = /Namespace context:\\n- ([^:]+):/.exec(user)[1];
  const payload = JSON.parse(user.split("\\n\\nTranslate:\\n")[1]);
  appendFileSync("requests.jsonl", JSON.stringify({ system: request.system, user, payload }) + "\\n");
  if (locale + "/" + ns === ${JSON.stringify(fail)}) {
    await new Promise((resolve) => setTimeout(resolve, ${failWait}));
    return Response.json({ type: "error", error: { type: "invalid_request_error", message: "simulated failure" } }, { status: 400 });
  }
  await new Promise((resolve) => setTimeout(resolve, ${wait}));
  return Response.json({
    content: [{ type: "tool_use", name: "emit_translations", input: Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, "[" + locale + "] " + value])) }],
    usage: { input_tokens: 80, output_tokens: 20 },
  });
};
`;

// --- the pattern ---------------------------------------------------------------
describe("[namespace] as the file name in the [locale] directory", () => {
  const scratch = (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autoglot-ns-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  test("is accepted for every format: source in en, one lock file per namespace next to the config file", (t) => {
    const dir = scratch(t);
    for (const ext of [".json", ".arb", ".yaml", ".yml", ".properties"]) {
      writeFileSync(join(dir, "translate.config.json"), JSON.stringify({ files: `l10n/[locale]/[namespace]${ext}` }));
      const paths = resolvePaths({}, dir);
      assert.deepEqual([paths.namespaced, paths.source, paths.messagesDir, paths.lockFile], [true, join(dir, "l10n", "en", `[namespace]${ext}`), join(dir, "l10n"), join(dir, "translate.[namespace].lock")]);
      const layout = catalogLayout(paths);
      assert.equal(layout.format.extensions.includes(ext), true);
      assert.equal(layout.lockFor("common"), join(dir, "translate.common.lock"));
      assert.equal(layout.sourceFor("common"), join(dir, "l10n", "en", `common${ext}`));
    }
    // From a subdirectory the config is found and its directory holds the lock files.
    mkdirSync(join(dir, "src"));
    assert.equal(resolvePaths({}, join(dir, "src")).lockFile, join(dir, "translate.[namespace].lock"));
    // As a flag, against the working directory; with [locale] at the top.
    rmSync(join(dir, "translate.config.json"));
    const flag = resolvePaths({ files: "[locale]/[namespace].json", source: "en-US/[namespace].json", "lock-file": "locks/[namespace].lock" }, dir);
    assert.deepEqual([flag.source, flag.messagesDir, flag.lockFile], [join(dir, "en-US", "[namespace].json"), dir, join(dir, "locks", "[namespace].lock")]);
    // "$" in a namespace is a character, not a replacement pattern.
    assert.equal(catalogLayout(flag).lockFor("a$&b"), join(dir, "locks", "a$&b.lock"));
  });

  test("source and lockFile follow it; messagesDir and \"namespaces\" are refused", (t) => {
    const dir = scratch(t);
    const config = (body, args = {}) => {
      writeFileSync(join(dir, "translate.config.json"), JSON.stringify({ files: FILES, ...body }));
      return resolvePaths(args, dir);
    };
    assert.equal(config({ source: "public/locales/en-US/[namespace].json" }).source, join(dir, "public", "locales", "en-US", "[namespace].json"));
    assert.equal(config({ lockFile: "locks/i18n.[namespace].lock" }).lockFile, join(dir, "locks", "i18n.[namespace].lock"));
    assert.equal(config({ namespaces: {} }).namespaced, true);
    const refused = [
      [{ source: "public/locales/en/common.json" }, {}, `"source" (public/locales/en/common.json) names one file, but "files" (${FILES}) names one file per namespace. Leave "source" out for the en directory, or write it with [namespace] as the file name for another source locale, as in "public/locales/en-US/[namespace].json".`],
      [{}, { source: "public/locales/en/common.json" }, `--source (public/locales/en/common.json) names one file, but "files" (${FILES}) names one file per namespace. Leave "source" out for the en directory, or write it with [namespace] as the file name for another source locale, as in "public/locales/en-US/[namespace].json".`],
      ...["shared/en/[namespace].json", "public/locales/en/sub/[namespace].json", "public/[namespace].json", "public/locales/en/[namespace]/x.json", "public/locales/[locale]/[namespace].json", "public/locales/en/app_[namespace].json"].map((source) =>
        [{ source }, {}, `"source" (${source}) is not in "files" (${FILES}). With several files per locale, "source" is the pattern with the source locale's directory in place of [locale], as in "public/locales/en-US/[namespace].json", or left out for en.`]),
      [{ lockFile: "translate.lock" }, {}, `"lockFile" (translate.lock) names one lock file, but "files" (${FILES}) names one file per namespace, and each namespace has its own lock file. Put [namespace] in its file name, as in "translate.[namespace].lock", or leave it out for that name.`],
      [{}, { "lock-file": "translate.lock" }, `--lock-file (translate.lock) names one lock file, but "files" (${FILES}) names one file per namespace, and each namespace has its own lock file. Put [namespace] in its file name, as in "translate.[namespace].lock", or leave it out for that name.`],
      [{ lockFile: "locks/[namespace]/translate.lock" }, {}, '"lockFile" (locks/[namespace]/translate.lock) must contain [namespace] once, in the file name, as in "translate.[namespace].lock".'],
      [{ lockFile: "[namespace].[namespace].lock" }, {}, '"lockFile" ([namespace].[namespace].lock) must contain [namespace] once, in the file name, as in "translate.[namespace].lock".'],
      [{ messagesDir: "public/locales" }, {}, `"messagesDir" (public/locales) cannot be used with several files per locale. Remove it: with "files" (${FILES}) the directory is the pattern's.`],
      [{}, { "messages-dir": "public/locales" }, `--messages-dir (public/locales) cannot be used with several files per locale. Remove it: with "files" (${FILES}) the directory is the pattern's.`],
      [{ namespaces: { admin: ["de"] } }, {}, `"namespaces" in ${join(dir, "translate.config.json")} is not supported with several files per locale yet: it limits top-level keys of one catalog file to some locales. Remove it to translate every namespace into every target locale.`],
      [{ source: "public/locales/en/[namespace].yml" }, {}, /^"source" \(.*\[namespace\]\.yml\) and "files" \(.*\[namespace\]\.json\) have different file extensions\./],
    ];
    for (const [body, args, message] of refused) assert.throws(() => config(body, args), { message });
  });

  test("a wildcard is refused with the [namespace] form; the file name form is not supported yet", (t) => {
    const dir = scratch(t);
    for (const pattern of ["public/locales/[locale]/*.json", "public/locales/*/*.json", "locales/*.json"]) {
      assert.throws(() => resolvePaths({ files: pattern }, dir), {
        message: new RegExp(`^"files" \\(${pattern.replace(/[[\]*.]/g, "\\$&")}\\) contains a wildcard \\(\\*\\)\\. .* and for several files per locale \\[namespace\\] as the file name, as in "public/locales/\\[locale\\]/\\[namespace\\]\\.json"\\.$`),
      });
    }
    assert.throws(() => resolvePaths({ files: "locales/[namespace].[locale].json" }, dir), /has \[locale\] and \[namespace\] in one file name, which is not supported yet/);
  });

  test("two namespaces whose names differ only in letter case are refused", (t) => {
    assert.deepEqual(caseTwins(["Common", "common", "home"]), ["Common", "common"]);
    assert.deepEqual(caseTwins(["common", "home", "HOME"]), ["home", "HOME"]);
    assert.equal(caseTwins(["common", "home"]), null);
    // On a file system that tells them apart, the run stops before it reads a target.
    const dir = scratch(t);
    writeFileSync(join(dir, "probe"), "");
    if (existsSync(join(dir, "PROBE"))) return t.diagnostic("case-insensitive file system: only the name check runs");
    const p = nextI18next(t, { "public/locales/en/Common.json": { a: "A" } });
    const result = failed(p.run([], { replies: [{ tag: "T" }] }));
    assert.equal(result.stderr, `[translate] ${join(realpathSync(p.cwd), "public", "locales", "en", "Common.json")} and ${join(realpathSync(p.cwd), "public", "locales", "en", "common.json")} are two namespaces whose names differ only in letter case. Keep one of them.\n`);
    assert.deepEqual(p.requests(), []);
  });
});

// --- one namespace as one catalog ----------------------------------------------
describe("each namespace is translated exactly as a run of that namespace on its own", () => {
  // The same files under two configurations: several files per locale, and
  // one config per namespace (the 0.8 workaround), both listing "locales".
  // Every lock file and target file must be byte for byte the same after
  // every step: adopting, translating, changing the source, a --locales run.
  for (const [name, ext, files] of [
    ["JSON", ".json", {
      "public/locales/en/common.json": COMMON,
      "public/locales/en/home.json": HOME,
      "public/locales/de/common.json": { title: "Speichern", extra: "stale" },
      "public/locales/fr/home.json": {},
    }],
    ["YAML with a locale root", ".yml", {
      "public/locales/en/common.yml": "en:\n  title: Save\n  nav:\n    home: Home\n",
      "public/locales/en/home.yml": "en:\n  hero:\n    cta: Start now, %{name}\n",
      "public/locales/de/common.yml": "de:\n  title: Speichern\n",
    }],
  ]) {
    test(name, (t) => {
      const locales = ["de", "fr", "it"];
      const several = project(t, { ...files, "translate.config.json": { files: `public/locales/[locale]/[namespace]${ext}`, locales } });
      const single = project(t, {
        ...files,
        "common.config.json": { files: `public/locales/[locale]/common${ext}`, lockFile: "translate.common.lock", locales },
        "home.config.json": { files: `public/locales/[locale]/home${ext}`, lockFile: "translate.home.lock", locales },
      });
      const replies = Array.from({ length: 20 }, () => ({ tag: "T" }));
      const step = (args, edit = {}) => {
        for (const p of [several, single]) for (const [path, content] of Object.entries(edit)) p.write(path, typeof content === "string" ? content : JSON.stringify(content));
        const one = passed(several.run(args, { replies }));
        const requests = several.requests().length;
        let other = 0;
        for (const ns of ["common", "home"]) {
          passed(single.run([`--config=${ns}.config.json`, ...args], { replies }));
          other += single.requests().length;
        }
        const strip = (all) => Object.fromEntries(Object.entries(all).filter(([path]) => !path.endsWith(".config.json")));
        assert.deepEqual(strip(tree(several.cwd)), strip(tree(single.cwd)), `after ${args.join(" ") || "a run"}`);
        assert.equal(requests, other);
        return one;
      };
      step(["--adopt"]);
      assert.equal(lockOf(several, "common").source, `public/locales/en/common${ext}`);
      step([]);
      step([]);
      const changed = ext === ".json"
        ? { "public/locales/en/common.json": { title: "Save all", nav: { home: "Home", about: "About" } } }
        : { "public/locales/en/common.yml": "en:\n  title: Save all\n  nav:\n    home: Home\n    about: About\n" };
      step(["--locales=de"], changed);
      step([]);
      step(["--adopt"]);
      passed(several.run(["--check"]));
    });
  }
});

// --- discovery -------------------------------------------------------------------
describe("which files are namespaces and which directories are targets", () => {
  test("only <name>.json files of the source directory; artifacts, other files and directories are reported and left alone", (t) => {
    const p = nextI18next(t, {
      "public/locales/en/.DS_Store": "x",
      "public/locales/en/common.missing.json": { title: "Save" },
      "public/locales/en/common_old.json": { title: "Old" },
      "public/locales/en/legacy_old.json": { gone: "Gone" },
      "public/locales/en/README.md": "# notes",
      "public/locales/en/admin/users.json": { list: "Users" },
      "public/locales/de/common.missing.json": { a: "b" },
    });
    const dry = passed(p.run(["--dry-run", "--summary-path=summary.md"]));
    const en = (name) => shown(`public/locales/en/${name}`);
    assert.equal(dry.stdout.split("\n")[0], `[translate] Not namespaces, left untouched: ${en(".DS_Store")}, ${en("README.md")}, ${en("common.missing.json")}, ${en("common_old.json")} (only .json files are namespaces, and not <name>.missing.json or <name>_old.json).`);
    const nested = `Not translated: ${en("admin")}/ (namespaces in subdirectories of a locale directory are not supported yet).`;
    assert.equal(dry.stderr, `[translate] ${nested}\n`);
    // legacy_old.json has no legacy.json: it is a namespace.
    assert.match(dry.stdout, /\[translate\] legacy_old: 1 new keys/);
    assert.match(dry.stdout, /de\/legacy_old → 1 keys \(dry-run\)/);
    assert.match(p.read("summary.md"), new RegExp(`- \\*\\*Warning:\\*\\* ${nested.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\n`));
    // --check reports the directory and is not failed by it.
    passed(p.run(["--adopt"]));
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    const check = passed(p.run(["--check"]));
    assert.equal(check.stderr, `[translate] ${nested}\n`);
    assert.equal(p.read("public/locales/en/common.missing.json"), JSON.stringify({ title: "Save" }));
    assert.equal(p.read("public/locales/de/common.missing.json"), JSON.stringify({ a: "b" }));
    assert.equal(p.exists("public/locales/de/admin"), false);
    assert.equal(p.exists("public/locales/de/common_old.json"), false);
  });

  test("a target directory gets every namespace file it lacks, and --check counts it as pending", (t) => {
    const p = nextI18next(t);
    // de and fr hold common.json only. One run of each namespace on its own
    // would not find home.json in either; several files per locale creates it.
    const check = failed(p.run(["--check"]));
    assert.match(check.stdout, /Locales needing updates \(home\): de, fr\n/);
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "de/home: hero.cta", "fr/common: title,nav.home", "fr/home: hero.cta"]);
    assert.deepEqual(JSON.parse(p.read("public/locales/fr/home.json")), { hero: { cta: "[T] Start now, {name}" } });
    passed(p.run(["--check"]));
    // A namespace added to the source is a new file in every target directory.
    p.write("public/locales/en/footer.json", JSON.stringify({ copy: "© ACME" }));
    assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates \(footer\): de, fr\n/);
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/footer: copy", "fr/footer: copy"]);
    assert.equal(lockOf(p, "footer").source, "public/locales/en/footer.json");
  });

  test("a directory with only files that are not translations, or with none, is not a target and nothing is created in it", (t) => {
    const p = nextI18next(t, {
      // nav is a language code (Navajo); its common.json is a neighbour.
      "public/locales/nav/common.json": { links: "x", footer: "y", header: "z" },
      "public/locales/es/notes.txt": "x",
      "public/locales/assets/common.json": {},
    });
    mkdirSync(join(p.cwd, "public/locales/it"));
    const before = tree(p.cwd);
    const run = passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "de/home: hero.cta", "fr/common: title,nav.home", "fr/home: hero.cta"]);
    assert.match(run.stderr, new RegExp(`Skipping ${shown("public/locales/nav/common.json").replace(/[\\/.]/g, "\\$&")}: fewer than half of its keys`));
    for (const path of ["public/locales/nav/common.json", "public/locales/es/notes.txt", "public/locales/assets/common.json"]) assert.equal(p.read(path), before[path]);
    for (const path of ["public/locales/nav/home.json", "public/locales/es/common.json", "public/locales/it/common.json", "public/locales/assets/home.json"]) assert.equal(p.exists(path), false, path);
    assert.match(run.stdout, /Not catalogs, left untouched: .*nav.common\.json \(1 file;/);
  });

  test("a file that is not a translation inside a target directory is skipped with a warning; files no namespace has are reported", (t) => {
    const p = nextI18next(t, {
      "public/locales/de/home.json": { slides: "a", banner: "b", promo: "c" },
      "public/locales/de/legacy.json": { old: "Alt" },
      "public/locales/de/legacy.missing.json": { x: "y" },
    });
    const run = passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "fr/common: title,nav.home", "fr/home: hero.cta"]);
    assert.deepEqual(JSON.parse(p.read("public/locales/de/home.json")), { slides: "a", banner: "b", promo: "c" });
    assert.match(run.stderr, /Skipping .*de.home\.json: fewer than half of its keys are keys of the source catalog/);
    assert.match(run.stdout, new RegExp(`\\[translate\\] No source namespace, left untouched: ${shown("public/locales/de/legacy.json").replace(/[\\/.]/g, "\\$&")} \\(there is no file of that name in ${shown("public/locales/en").replace(/[\\/.]/g, "\\$&")}\\)\\.\n`));
    assert.equal(p.read("public/locales/de/legacy.json"), JSON.stringify({ old: "Alt" }));
    // Not pending in --check: neither the neighbour nor the orphan.
    passed(p.run(["--check"]));
    assert.equal(lockOf(p, "home").localeHashes?.de, undefined);
  });

  test("two spellings of one locale that both hold a namespace file stop the run", (t) => {
    const p = nextI18next(t, { "public/locales/pt-BR/common.json": {}, "public/locales/pt_BR/home.json": {} });
    for (const args of [[], ["--check"], ["--dry-run"], ["--adopt"]]) {
      const result = failed(p.run(args, { replies: [{ tag: "T" }] }));
      assert.equal(result.stderr, `[translate] ${join(realpathSync(p.cwd), "public", "locales", "pt-BR")} and ${join(realpathSync(p.cwd), "public", "locales", "pt_BR")} are two directories for the same locale. Keep one of them.\n`);
      assert.deepEqual(p.requests(), []);
    }
    // One spelling: a new locale directory gets pt-BR, an existing one keeps its name for every namespace.
    rmSync(join(p.cwd, "public/locales/pt-BR"), { recursive: true });
    passed(p.run(["--locales=pt-br"], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["pt_BR/common: title,nav.home", "pt_BR/home: hero.cta"]);
    assert.equal(p.exists("public/locales/pt-BR"), false);
  });

  test("a file where a locale directory or a namespace file belongs is reported; the other targets go ahead", (t) => {
    const p = nextI18next(t);
    mkdirSync(join(p.cwd, "public/locales/fr/home.json"));
    const run = failed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.match(run.stderr, /home\.json is a directory, not a catalog file\. Move it out of the way and run again\.\n/);
    assert.match(run.stderr, /1 target catalog could not be read and was left untouched: fr\/home\. Fix the file named above and run again\.\n$/);
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "de/home: hero.cta", "fr/common: title,nav.home"]);
    // fr is still pending for home: de records its translation as its own.
    assert.deepEqual(Object.keys(lockOf(p, "home").hashes), []);
    assert.deepEqual(Object.keys(lockOf(p, "home").localeHashes), ["de"]);
  });

  test("a namespace source that cannot be read stops the run before anything is sent or written", (t) => {
    const p = nextI18next(t, { "public/locales/en/home.json": "{ broken" });
    const yaml = project(t, {
      "translate.config.json": { files: "config/locales/[locale]/[namespace].yml" },
      "config/locales/en/models.yml": "en:\n  user: User\n",
      "config/locales/en/views.yml": "en:\n  title: *alias\n",
      "config/locales/de/models.yml": "de: {}\n",
    });
    for (const project of [p, yaml]) {
      const before = tree(project.cwd);
      for (const args of [[], ["--dry-run"], ["--check"]]) {
        const result = failed(project.run(args, { replies: [{ tag: "T" }, { tag: "T" }] }));
        assert.match(result.stderr, project === p ? /SyntaxError/ : /views\.yml:2: unsupported YAML: an alias/);
        assert.deepEqual(project.requests(), []);
        assert.deepEqual(tree(project.cwd), before);
      }
    }
  });

  test("a file where a locale directory belongs stops that locale only, for every namespace", (t) => {
    const p = nextI18next(t, { "public/locales/it": "not a directory" });
    const run = failed(p.run(["--locales=de,it"], { replies: [{ tag: "T" }, { tag: "T" }] }));
    const it = shown("public/locales/it");
    for (const ns of ["common", "home"]) {
      assert.match(run.stderr, new RegExp(`${it.replace(/[\\/.]/g, "\\$&")} is a file, not a directory, so ${shown(`public/locales/it/${ns}.json`).replace(/[\\/.]/g, "\\$&")} cannot be written\\.`));
    }
    assert.match(run.stderr, /2 target catalogs could not be read and were left untouched: it\/common, it\/home\./);
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "de/home: hero.cta"]);
    assert.equal(p.read("public/locales/it"), "not a directory");
  });

  test("the source locale's directory is never a target, also through --locales", (t) => {
    const p = nextI18next(t);
    const result = failed(p.run(["--locales=en"], { replies: [{ tag: "T" }] }));
    assert.equal(result.stderr, "[translate] Invalid target locale 'en'. Use a locale code different from the source locale file.\n");
    passed(p.run(["--locales=it"], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["it/common: title,nav.home", "it/home: hero.cta"]);
    assert.equal(p.read("public/locales/en/common.json"), JSON.stringify(COMMON));
  });

  test("namespaceContext names namespaces; a key that names none is reported", (t) => {
    const p = nextI18next(t, {}, { namespaceContext: { home: "Landing page hero copy.", nav: "Navigation" } });
    const run = passed(p.run(["--locales=de"], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.match(run.stderr, /"namespaceContext" in .*translate\.config\.json names nav, which is not a namespace\. With several files per locale its keys are namespaces, the file names in .*en: common, home\.\n/);
    const users = p.requests().map(({ user }) => /Namespace context:\n([^\n]*)\n/.exec(user)[1]).sort();
    assert.deepEqual(users, ["- common: application copy", "- home: Landing page hero copy."]);
  });
});

// --- the run ---------------------------------------------------------------------
describe("translating several files per locale", () => {
  test("one summary for every namespace, with a row per file", (t) => {
    const p = nextI18next(t);
    passed(p.run(["--adopt"]));
    const run = passed(p.run(["--summary-path=summary.md"], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.match(run.stdout, /\[translate\] common: 2 new keys, 0 modified \(2 total delta\)\n\[translate\] home: 1 new keys, 0 modified \(1 total delta\)\n/);
    assert.match(run.stdout, /\[translate\] Files: {4}4 processed, 0 skipped \(namespaces: common, home\)\n/);
    const summary = p.read("summary.md");
    assert.match(summary, /Detected \*\*3 new keys\*\* in source\./);
    assert.match(summary, /- \*\*Namespaces:\*\* common, home\n- \*\*Files:\*\* 4 processed, 0 skipped \(up to date\)\n/);
    assert.match(summary, /\| Namespace \| Locale \| Keys \| Input tokens \| Output tokens \| Cost \|\n\|---\|---\|---\|---\|---\|---\|\n\| `common` \| `de` \| 2 \| 80 \| 20 \| \$0\.00018 \|\n\| `common` \| `fr` \| 2 \|.*\n\| `home` \| `de` \| 1 \|.*\n\| `home` \| `fr` \| 1 \|/);
    const idle = passed(p.run([]));
    assert.deepEqual(p.requests(), []);
    assert.match(idle.stdout, /de\/common → up to date \(skipped\)/);
    assert.match(idle.stdout, /Files: {4}0 processed, 4 skipped/);
  });

  test("a failed request stops the queue across namespaces; what completed is written and recorded, and the next run sends only the rest", (t) => {
    // Ten targets, eight at a time: the first one fails at once, so the last
    // two are never started; the seven in flight finish.
    const locales = ["de", "es", "fr", "it", "nl"];
    const p = nextI18next(t, Object.fromEntries(locales.flatMap((locale) => [[`public/locales/${locale}/common.json`, {}], [`public/locales/${locale}/home.json`, {}]])));
    p.write("provider.mjs", provider({ fail: "de/common", wait: 200 }));
    const run = failed(p.run([], { replies: [] }));
    assert.match(run.stderr, /Anthropic API 400/);
    const done = sent(p);
    assert.equal(done.length, 8);
    assert.deepEqual(done.slice(0, 1), ["de/common: title,nav.home"]);
    // Namespace by namespace, locale by locale: home/it and home/nl wait.
    assert.deepEqual(done, ["de/common: title,nav.home", "de/home: hero.cta", "es/common: title,nav.home", "es/home: hero.cta", "fr/common: title,nav.home", "fr/home: hero.cta", "it/common: title,nav.home", "nl/common: title,nav.home"]);
    assert.equal(p.read("public/locales/de/common.json"), "{}");
    assert.equal(p.read("public/locales/it/home.json"), "{}");
    assert.deepEqual(JSON.parse(p.read("public/locales/es/home.json")), { hero: { cta: "[es] Start now, {name}" } });
    // Each lock file records the targets its namespace completed.
    assert.deepEqual(Object.keys(lockOf(p, "common").localeHashes).sort(), ["es", "fr", "it", "nl"]);
    assert.deepEqual(Object.keys(lockOf(p, "home").localeHashes).sort(), ["de", "es", "fr"]);
    p.write("provider.mjs", provider());
    passed(p.run([], { replies: [] }));
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "it/home: hero.cta", "nl/home: hero.cta"]);
    passed(p.run(["--check"]));
  });

  test("the Action commits what a failed run completed, with both lock files", (t) => {
    const p = nextI18next(t);
    const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    passed(p.run(["--adopt"]));
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "fixture");
    p.write("provider.mjs", provider({ fail: "fr/home", failWait: 300 }));
    const env = p.env({ SUMMARY_PATH: join(p.cwd, "summary.md"), AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated" });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
    failed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
    assert.equal(p.exists("summary.md"), false);
    passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: { ...env, TRANSLATE_OUTCOME: "failure" }, encoding: "utf8", timeout: 15000 }));
    assert.equal(git("diff", "--cached", "--name-only"), ["public/locales/de/common.json", "public/locales/de/home.json", "public/locales/fr/common.json", "translate.common.lock", "translate.home.lock"].join("\n"));
  });
});

// --- first contact and the lock file of 0.8 ------------------------------------
describe("lock files", () => {
  test("no lock file for a namespace whose targets hold translations: the run stops before anything is sent; --adopt or an empty lock file go on", (t) => {
    const p = nextI18next(t, {
      "public/locales/de/common.json": { title: "Speichern" },
      "public/locales/de/home.json": { hero: { cta: "Jetzt starten, {name}" } },
    });
    const before = tree(p.cwd);
    const stop = failed(p.run([], { replies: [{ tag: "T" }] }));
    assert.equal(stop.stderr, "[translate] Target files already hold translations that their lock file does not record: de/common (translate.common.lock) and de/home (translate.home.lock). This run would translate every key again and overwrite them. Run `npx autoglot --adopt` first to record them as current, or, for a namespace that has no lock file yet, create an empty one to translate it again. Nothing was sent or written.\n");
    assert.deepEqual(p.requests(), []);
    assert.deepEqual(tree(p.cwd), before);
    const report = "[translate] Target files already hold translations that their lock file does not record: de/common (translate.common.lock) and de/home (translate.home.lock). A run stops until `npx autoglot --adopt` records them as current, or, for a namespace that has no lock file yet, until an empty one is created to translate it again.\n";
    assert.equal(failed(p.run(["--check"])).stdout.split("\n").filter((line) => line.includes("does not record")).join("\n") + "\n", report);
    assert.match(passed(p.run(["--dry-run"])).stdout, new RegExp(report.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    // A run of another locale stops too: its lock file would leave de unguarded.
    assert.equal(failed(p.run(["--locales=fr"], { replies: [{ tag: "T" }] })).stderr, stop.stderr);
    assert.deepEqual(p.requests(), []);
    assert.deepEqual(tree(p.cwd), before);
    // An empty lock file for home: start that namespace afresh. common still stops it.
    p.write("translate.home.lock", "");
    assert.match(failed(p.run([], { replies: [{ tag: "T" }] })).stderr, /^\[translate\] Target files already hold translations that their lock file does not record: de\/common \(translate\.common\.lock\)\. This run/);
    passed(p.run(["--adopt", "--locales=de"]));
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    // common: de had title; home: an empty lock adopted de's value as current.
    assert.deepEqual(sent(p), ["de/common: nav.home", "fr/common: title,nav.home", "fr/home: hero.cta"]);
    assert.deepEqual(JSON.parse(p.read("public/locales/de/home.json")), { hero: { cta: "Jetzt starten, {name}" } });
  });

  test("an empty lock file starts a namespace afresh: every key is translated", (t) => {
    const p = nextI18next(t, { "public/locales/de/common.json": { title: "Speichern" }, "translate.common.lock": "" });
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/common: title,nav.home", "de/home: hero.cta", "fr/common: title,nav.home", "fr/home: hero.cta"]);
  });

  test("a lock file that --adopt wrote for some locales still guards the others, also one that could not be read then; history is no first contact", (t) => {
    const reviewed = { title: "Enregistrer", nav: { home: "Accueil" } };
    const p = nextI18next(t, { "public/locales/de/common.json": { title: "Speichern", nav: { home: "Start" } }, "public/locales/fr/common.json": reviewed });
    passed(p.run(["--adopt", "--locales=de"]));
    assert.deepEqual(Object.keys(lockOf(p, "common").localeHashes), ["de"]);
    const before = tree(p.cwd);
    const line = "[translate] Target files already hold translations that their lock file does not record: fr/common (translate.common.lock). This run would translate every key again and overwrite them. Run `npx autoglot --adopt` first to record them as current, or, for a namespace that has no lock file yet, create an empty one to translate it again. Nothing was sent or written.\n";
    assert.equal(failed(p.run([], { replies: [{ tag: "T" }] })).stderr, line);
    assert.equal(failed(p.run(["--locales=de"], { replies: [{ tag: "T" }] })).stderr, line);
    assert.deepEqual(p.requests(), []);
    assert.deepEqual(tree(p.cwd), before);
    passed(p.run(["--adopt"]));
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/home: hero.cta", "fr/home: hero.cta"]);
    assert.deepEqual(JSON.parse(p.read("public/locales/fr/common.json")), reviewed);

    // --adopt with a target it cannot read records the others; once the file
    // is fixed, its translations are still guarded.
    const q = nextI18next(t, { "public/locales/de/common.json": { title: "Speichern", nav: { home: "Start" } }, "public/locales/fr/common.json": "{ broken" });
    assert.match(failed(q.run(["--adopt"])).stderr, /fr.common\.json: /);
    assert.deepEqual(Object.keys(lockOf(q, "common").localeHashes), ["de"]);
    q.write("public/locales/fr/common.json", JSON.stringify(reviewed));
    assert.match(failed(q.run([], { replies: [{ tag: "T" }] })).stderr, /^\[translate\] Target files already hold translations that their lock file does not record: fr\/common \(translate\.common\.lock\)\./);
    assert.deepEqual(q.requests(), []);

    // A lock file with history is no first contact: hand translations of a
    // new key, and a new locale with translations, go on as before.
    const r = nextI18next(t);
    passed(r.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    // A new key written in en and de by hand: sent to both, as with one file per locale.
    r.write("public/locales/en/common.json", JSON.stringify({ ...COMMON, about: "About" }));
    r.write("public/locales/de/common.json", JSON.stringify({ ...JSON.parse(r.read("public/locales/de/common.json")), about: "Über uns" }));
    passed(r.run([], { replies: [{ tag: "U" }, { tag: "U" }] }));
    assert.deepEqual(sent(r), ["de/common: about", "fr/common: about"]);
    // A new locale directory with translations of recorded messages: kept.
    r.write("public/locales/it/common.json", JSON.stringify({ title: "Salva", nav: { home: "Home" }, about: "Chi siamo" }));
    passed(r.run([], { replies: [{ tag: "V" }] }));
    assert.deepEqual(sent(r), ["it/home: hero.cta"]);
    assert.deepEqual(JSON.parse(r.read("public/locales/it/common.json")), { title: "Salva", nav: { home: "Home" }, about: "Chi siamo" });
  });

  test("a lock file that cannot be written does not keep the other namespaces from recording what was translated", (t) => {
    if (process.getuid?.() === 0) return t.diagnostic("root can write a read-only file");
    const p = nextI18next(t);
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    p.write("public/locales/en/common.json", JSON.stringify({ ...COMMON, title: "Save all" }));
    p.write("public/locales/en/home.json", JSON.stringify({ hero: { cta: "Go, {name}" } }));
    const common = p.read("translate.common.lock");
    chmodSync(join(p.cwd, "translate.common.lock"), 0o444);
    t.after(() => {
      try {
        chmodSync(join(p.cwd, "translate.common.lock"), 0o644);
      } catch { /* removed with the project */ }
    });
    const run = failed(p.run([], { replies: [{ tag: "U" }, { tag: "U" }, { tag: "U" }, { tag: "U" }] }));
    assert.match(run.stderr, /EACCES|EPERM/);
    assert.equal(p.read("translate.common.lock"), common);
    assert.match(p.read("translate.home.lock"), new RegExp(`hero\\.cta: ${hash("Go, {name}")}`));
    chmodSync(join(p.cwd, "translate.common.lock"), 0o644);
    passed(p.run([], { replies: [{ tag: "V" }, { tag: "V" }] }));
    assert.deepEqual(sent(p), ["de/common: title", "fr/common: title"]);
  });

  test("a translate.lock of another app is no leftover: a monorepo runs from its root and from the app", (t) => {
    const p = project(t, {
      // The root app: one file per locale, translate.lock in the root.
      "translate.config.json": { source: "messages/en.json", messagesDir: "messages" },
      "messages/en.json": { hello: "Hello" },
      "messages/de.json": {},
      // apps/web: several files per locale.
      "apps/web/translate.config.json": { files: FILES },
      "apps/web/public/locales/en/common.json": COMMON,
      "apps/web/public/locales/de/common.json": {},
    });
    const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    passed(p.run([], { replies: [{ tag: "T" }] }));
    const root = p.read("translate.lock");
    const web = ["--config=apps/web/translate.config.json"];
    assert.doesNotMatch(passed(p.run([...web, "--dry-run"])).stdout, /translate\.lock/);
    passed(p.run(web, { replies: [{ tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/common: title,nav.home"]);
    assert.equal(p.exists("apps/web/translate.common.lock"), true);
    passed(p.run([...web, "--check"]));
    assert.doesNotMatch(plain(passed(p.run(["doctor", ...web])).stdout), /translate\.lock/);
    // The Action from the root with its config input, and its staging step.
    const env = p.env({ AUTOGLOT_CONFIG: "apps/web/translate.config.json", SUMMARY_PATH: join(p.cwd, "summary.md"), AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated" });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
    passed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
    passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
    assert.equal(git("diff", "--cached", "--name-only"), "apps/web/public/locales/de/common.json\napps/web/translate.common.lock");
    git("reset", "-q");
    // From the app's own directory.
    const inApp = spawnSync(process.execPath, [CLI, "--check"], { cwd: join(p.cwd, "apps", "web"), env: p.env(), encoding: "utf8", timeout: 15000 });
    passed(inApp);
    assert.equal(p.read("translate.lock"), root);
    // A translate.lock next to the app's config that records another file is named, and left alone.
    p.write("apps/web/translate.lock", "version: 1\nsource: messages/en.json\nhashes:\n");
    assert.match(passed(p.run([...web, "--dry-run"])).stdout, new RegExp(`^\\[translate\\] ${shown("apps/web/translate.lock").replace(/[\\/.]/g, "\\$&")} is not read with several files per locale: each namespace has its own lock file \\(.*\\), and it records messages/en\\.json, which is not a namespace in .*\\. It is left as it is\\.\n`, "m"));
    // One that records a namespace of the app is found also behind the root's.
    const lock = p.read("apps/web/translate.common.lock");
    p.write("apps/web/translate.lock", lock);
    rmSync(join(p.cwd, "apps/web/translate.common.lock"));
    assert.equal(failed(p.run(web)).stderr, `[translate] ${shown("apps/web/translate.lock")} is the lock file of ${shown("apps/web/public/locales/en/common.json")} from when it was the only catalog. With several files per locale each namespace has its own lock file: rename it with \`git mv apps/web/translate.lock apps/web/translate.common.lock\` and run again. Nothing was sent or written.\n`);
  });

  test("translate.lock of a run with one file per locale stops every command until it is renamed; the run after the rename sends nothing", (t) => {
    // What 0.8 wrote for "files": "public/locales/[locale]/common.json".
    const p = project(t, {
      "translate.config.json": { files: "public/locales/[locale]/common.json" },
      "public/locales/en/common.json": COMMON,
      "public/locales/de/common.json": {},
      "public/locales/fr/common.json": {},
    });
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }] }));
    const lock = p.read("translate.lock");
    p.write("translate.config.json", JSON.stringify({ files: FILES }));
    const before = tree(p.cwd);
    const line = "translate.lock is the lock file of public/locales/en/common.json from when it was the only catalog. With several files per locale each namespace has its own lock file: rename it with `git mv translate.lock translate.common.lock` and run again. Nothing was sent or written.";
    for (const args of [[], ["--check"], ["--dry-run"], ["--adopt"], ["--adopt", "--dry-run"]]) {
      const result = failed(p.run(args, { replies: [{ tag: "T" }] }));
      assert.equal(result.stderr, `[translate] ${line.replace("public/locales/en/common.json", shown("public/locales/en/common.json"))}\n`);
      assert.deepEqual(p.requests(), []);
      assert.deepEqual(tree(p.cwd), before);
    }
    const doctor = plain(failed(p.run(["doctor"])).stdout);
    assert.match(doctor, /✗ {2}translate\.lock is the lock file of .*common\.json from when it was the only catalog\. .*`git mv translate\.lock translate\.common\.lock` and run again\.\n/);
    // After the rename: the same lock file, and nothing to send.
    p.write("translate.common.lock", lock);
    rmSync(join(p.cwd, "translate.lock"));
    const idle = passed(p.run([], { replies: [] }));
    assert.deepEqual(p.requests(), []);
    assert.match(idle.stdout, /Files: {4}0 processed, 2 skipped/);
    assert.equal(p.read("translate.common.lock"), lock);
    passed(p.run(["--check"]));
    // A translate.lock of another catalog is named, and left alone.
    p.write("translate.lock", "version: 1\nsource: messages/en.json\nhashes:\n");
    assert.match(passed(p.run(["--dry-run"])).stdout, new RegExp(`^\\[translate\\] translate\\.lock is not read with several files per locale: each namespace has its own lock file \\(translate\\.\\[namespace\\]\\.lock\\), and it records messages/en\\.json, which is not a namespace in ${shown("public/locales/en").replace(/[\\/.]/g, "\\$&")}\\. It is left as it is\\.\n`, "m"));
    assert.equal(p.read("translate.lock"), "version: 1\nsource: messages/en.json\nhashes:\n");
    // Both files: keep one.
    p.write("translate.lock", lock);
    assert.match(failed(p.run([])).stderr, /translate\.lock is the lock file of .* and translate\.common\.lock exists too\. Keep the one that records the current translations as translate\.common\.lock, delete the other, and run again\./);
  });

  test("--adopt records each namespace in its own lock file", (t) => {
    const p = nextI18next(t, {
      "public/locales/de/common.json": { title: "Speichern", nav: { home: "Start" } },
      "public/locales/de/home.json": { hero: { cta: "" } },
      "public/locales/fr/common.json": { title: "Enregistrer" },
    });
    const dry = passed(p.run(["--adopt", "--dry-run"]));
    assert.equal(p.exists("translate.common.lock"), false);
    assert.match(dry.stdout, /\[translate\] Adopting existing translations \(dry-run\): no provider request, no catalog file is written\.\n\[translate\] Namespace common \(translate\.common\.lock\):\n/);
    assert.equal(dry.stdout.match(/Adopting existing translations/g).length, 1);
    assert.match(dry.stdout, /\[translate\] Namespace home \(translate\.home\.lock\):\n/);
    const adopt = passed(p.run(["--adopt"]));
    assert.match(adopt.stdout, /Adopted 3 translations in 2 locales → translate\.common\.lock\n/);
    assert.match(adopt.stdout, /Nothing to adopt\. translate\.home\.lock was left as it is\.\n/);
    assert.match(adopt.stdout, /Not adopted: 1 key with an empty value in the target \(de 1\)/);
    assert.equal(p.exists("translate.home.lock"), false);
    passed(p.run([], { replies: [{ tag: "T" }, { tag: "T" }, { tag: "T" }] }));
    assert.deepEqual(sent(p), ["de/home: hero.cta", "fr/common: nav.home", "fr/home: hero.cta"]);
  });

  test("--import-languine seeds the lock file of each namespace it has an entry for, all or nothing", (t) => {
    const languine = [
      "version: 1",
      "files:",
      "  public/locales/en/common.json:",
      "    title: 1bd3b3ec6e0ec6a37bdc2ebf7a2a8f7c",
      "    nav.home: 8cf04a9734132302f96da8e113e80ce5",
      "  public/locales/en/home.json:",
      "    hero.cta: 0123456789abcdef0123456789abcdef",
      "  src/other/en.json:",
      "    x: 8cf04a9734132302f96da8e113e80ce5",
      "",
    ].join("\n");
    const p = nextI18next(t, { "public/locales/en/footer.json": { copy: "©" }, "languine.lock": languine });
    const cwd = realpathSync(p.cwd);
    const dry = passed(p.run(["--import-languine", "--dry-run"]));
    assert.equal(dry.stdout, [
      `[translate] Dry run, nothing written: would import 2 hashes for common from ${join(cwd, "languine.lock")} → ${join(cwd, "translate.common.lock")}`,
      `[translate] Dry run, nothing written: would import 1 hashes for home from ${join(cwd, "languine.lock")} → ${join(cwd, "translate.home.lock")}`,
      `[translate] Not imported: 1 entry of ${join(cwd, "languine.lock")} that is no namespace in ${join(cwd, "public", "locales", "en")}: "src/other/en.json"`,
      `[translate] No entry in ${join(cwd, "languine.lock")} for footer: no lock file is imported for it.`,
      "",
    ].join("\n"));
    assert.equal(p.exists("translate.common.lock"), false);
    passed(p.run(["--import-languine"]));
    assert.equal(p.read("translate.common.lock"), "version: 1\nsource: public/locales/en/common.json\nhashes:\n  title: 1bd3b3ec6e0ec6a37bdc2ebf7a2a8f7c\n  nav.home: 8cf04a9734132302f96da8e113e80ce5\n");
    assert.equal(p.read("translate.home.lock"), "version: 1\nsource: public/locales/en/home.json\nhashes:\n  hero.cta: 0123456789abcdef0123456789abcdef\n");
    assert.equal(p.exists("translate.footer.lock"), false);
    // A second import would replace history: nothing is written.
    p.write("translate.home.lock", "");
    const before = tree(p.cwd);
    assert.match(failed(p.run(["--import-languine"])).stderr, /translate\.common\.lock already exists and the import would replace the translation history it records\./);
    assert.deepEqual(tree(p.cwd), before);
    // A namespace the import does not seed may not have history either.
    rmSync(join(cwd, "translate.common.lock"));
    p.write("translate.footer.lock", "version: 1\nsource: public/locales/en/footer.json\nhashes:\n  copy: 0123456789abcdef0123456789abcdef\n");
    const kept = tree(p.cwd);
    assert.match(failed(p.run(["--import-languine", "--dry-run"])).stderr, /translate\.footer\.lock already exists and the import would replace/);
    assert.match(failed(p.run(["--import-languine"])).stderr, /translate\.footer\.lock already exists and the import would replace/);
    assert.deepEqual(tree(p.cwd), kept);
    // No entry for any namespace.
    p.write("languine.lock", "version: 1\nfiles:\n  src/other/en.json:\n    x: 8cf04a9734132302f96da8e113e80ce5\n");
    assert.equal(failed(p.run(["--import-languine"])).stderr, `[translate] No entry in ${join(cwd, "languine.lock")} matches a namespace in ${join(cwd, "public", "locales", "en")}. Check --source or --config.\n`);
  });
});

// --- add, doctor, init and the Action ------------------------------------------
describe("commands with several files per locale", () => {
  test("add creates the locale's directory with an empty file per namespace, in the format's shape, and leaves existing files alone", (t) => {
    const p = nextI18next(t, { "public/locales/fr/home.json": { hero: { cta: "Commencer" } } });
    const result = passed(p.run(["add", "fr", "pt_br", "en", "it"]));
    const lines = plain(result.stdout + result.stderr);
    assert.match(lines, new RegExp(`${shown("public/locales/fr/common.json").replace(/[\\/.]/g, "\\$&")} already exists — leaving it alone\\.`));
    assert.match(lines, /"en" is the source locale\. Skipping\./);
    assert.equal(p.read("public/locales/pt-BR/common.json"), "{}\n");
    assert.equal(p.read("public/locales/pt-BR/home.json"), "{}\n");
    assert.equal(p.read("public/locales/it/home.json"), "{}\n");
    assert.equal(p.read("public/locales/fr/home.json"), JSON.stringify({ hero: { cta: "Commencer" } }));
    assert.match(lines, /autoglot will populate 4 new files on the next run/);
    // Rails YAML: the locale root; ARB: @@locale.
    const rails = project(t, {
      "translate.config.json": { files: "config/locales/[locale]/[namespace].yml" },
      "config/locales/en/models.yml": "en:\n  user: User\n",
      "config/locales/en/views.yml": "en:\n  title: Title\n",
    });
    passed(rails.run(["add", "de"]));
    assert.equal(rails.read("config/locales/de/models.yml"), "de: {}\n");
    assert.equal(rails.read("config/locales/de/views.yml"), "de: {}\n");
    const flutter = project(t, { "translate.config.json": { files: "l10n/[locale]/[namespace].arb" }, "l10n/en/app.arb": { "@@locale": "en", title: "T" } });
    passed(flutter.run(["add", "pt-br"]));
    assert.equal(flutter.read("l10n/pt_BR/app.arb"), '{\n  "@@locale": "pt_BR"\n}\n');
  });

  test("doctor lists the namespaces, their lock files and sources, and what the run leaves alone", (t) => {
    const p = nextI18next(t, {
      "public/locales/de/common.json": { title: "Speichern" },
      "public/locales/de/legacy.json": { old: "Alt" },
      "public/locales/de/home.json": { slides: "a", banner: "b", promo: "c" },
      "public/locales/en/.DS_Store": "x",
      "public/locales/en/admin/users.json": {},
      "translate.home.lock": "version: 1\nsource: public/locales/en/home.json\nhashes:\n",
      "translate.gone.lock": "version: 1\n",
    });
    const doctor = plain(passed(p.run(["doctor"])).stdout);
    const at = (path) => shown(path).replace(/[\\/.]/g, "\\$&");
    for (const line of [
      /✓ {2}Catalog format JSON, several files per locale named \[locale\].\[namespace\]\.json in public.locales\/: 2 namespaces \(common, home\)\.\n/,
      new RegExp(`ℹ {2}Not namespaces, left untouched: ${at("public/locales/en/.DS_Store")} `),
      new RegExp(`! {2}Not translated: ${at("public/locales/en/admin")}/ \\(namespaces in subdirectories`),
      new RegExp(`✓ {2}${at("public/locales/en/common.json")} parses with 2 keys\\.\n`),
      new RegExp(`✓ {2}${at("public/locales/en/home.json")} parses with 1 key\\.\n`),
      new RegExp(`ℹ {2}${at("public/locales/de/home.json")} is not treated as a target: fewer than half of its keys`),
      new RegExp(`ℹ {2}No source namespace, left untouched: ${at("public/locales/de/legacy.json")} `),
      /✓ {2}2 target locales: de, fr\n/,
      /! {2}Namespace common: 1 target catalog already holds translations \(de\) and the lock file records none of them, .* Run `npx autoglot --adopt` first to record them as current\. Until then, or until an empty translate\.common\.lock is created, the run stops before it sends anything\.\n/,
      /✓ {2}translate\.home\.lock has version 1 header\.\n/,
      new RegExp(`ℹ {2}translate\\.gone\\.lock is the lock file of no namespace: there is no ${at("public/locales/en/gone.json")}\\. autoglot leaves it alone`),
    ]) assert.match(doctor, line);
    assert.doesNotMatch(doctor, /Namespace home:/);
  });

  test("init with a [namespace] pattern scaffolds an empty file per namespace and a workflow on every locale file", (t) => {
    const p = project(t, {
      "translate.config.json": { files: FILES },
      "public/locales/en/common.json": COMMON,
      "public/locales/en/home.json": HOME,
    });
    passed(spawnSync("git", ["init", "-q"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 }));
    passed(p.run(["init", "--locales=de,pt_br", "--no-install"]));
    for (const path of ["public/locales/de/common.json", "public/locales/de/home.json", "public/locales/pt-BR/common.json", "public/locales/pt-BR/home.json"]) assert.equal(p.read(path), "{}\n");
    const workflow = p.read(".github/workflows/translate.yml");
    assert.match(workflow, /    paths:\n      - "public\/locales\/\*\/\*\.json"\n      - "translate\.config\.json"\n\n/);
    assert.match(failed(p.run(["--check"])).stdout, /Locales needing updates \(common\): de, pt-BR\n.*\n?.*Locales needing updates \(home\): de, pt-BR\n/);
  });

  test("a flag cannot switch a config between one file per locale and several: every command stops before anything is sent", (t) => {
    const p = nextI18next(t, { "public/locales/de/common.json": { title: "Speichern", nav: { home: "Start" } } });
    const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    passed(p.run(["--adopt"]));
    const before = tree(p.cwd);
    const config = join(realpathSync(p.cwd), "translate.config.json");
    const one = "public/locales/[locale]/common.json";
    const line = `--files (${one}) names one file per locale, but "files" in ${config} (${FILES}) names one file per namespace, each with its own lock file, which a run with --files would not read: every key would be sent again. Remove --files (in the Action, the files input), or change "files" in the config.`;
    for (const args of [[], ["--check"], ["--dry-run"], ["--adopt"], ["--import-languine"]]) {
      const result = failed(p.run([...args, `--files=${one}`], { replies: [{ tag: "T" }] }));
      assert.equal(result.stderr, `[translate] ${line}\n`);
    }
    for (const args of [["add", "fr"], ["doctor"]]) assert.match(plain(failed(p.run([...args, `--files=${one}`])).stdout), new RegExp(`✗ {2}${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n`));
    // The Action's files input: the run and its staging step.
    const env = p.env({ AUTOGLOT_FILES: one, SUMMARY_PATH: join(p.cwd, "summary.md"), AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated" });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
    assert.equal(failed(spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 })).stderr, `[translate] ${line}\n`);
    assert.equal(failed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 })).stderr, `[translate] ${line}\n`);
    assert.equal(git("diff", "--cached", "--name-only"), "");
    assert.deepEqual(p.requests(), []);
    assert.deepEqual(tree(p.cwd), before);
    // The other way round: a config of one file per locale and a [namespace] flag.
    p.write("translate.config.json", JSON.stringify({ files: one }));
    assert.equal(failed(p.run([`--files=${FILES}`, "--dry-run"])).stderr, `[translate] --files (${FILES}) names one file per namespace, but "files" in ${config} (${one}) names one file per locale, whose lock file a run with --files would not read: every key would be sent again. Change "files" in the config instead, and remove --files (in the Action, the files input).\n`);
    // A flag of the same kind is fine.
    p.write("translate.config.json", JSON.stringify({ files: FILES }));
    assert.match(failed(p.run([`--files=${FILES}`, "--check"])).stdout, /Locales needing updates \(common\): fr\n/);
  });

  test("doctor counts only lock files as lock files of no namespace", (t) => {
    const p = nextI18next(t, {
      "translate.config.json": { files: FILES, lockFile: "[namespace].json" },
      "package.json": { name: "app" },
      "gone.json": "version: 1\nsource: public/locales/en/gone.json\nhashes:\n",
    });
    const doctor = plain(passed(p.run(["doctor"])).stdout);
    assert.match(doctor, new RegExp(`ℹ {2}gone\\.json is the lock file of no namespace: there is no ${shown("public/locales/en/gone.json").replace(/[\\/.]/g, "\\$&")}\\.`));
    assert.doesNotMatch(doctor, /package\.json is the lock file|translate\.config\.json is the lock file/);
  });

  test("the Action stages the namespace lock files that exist and every namespace file the run treats as a target", (t) => {
    const p = nextI18next(t, {
      "public/locales/de/legacy.json": { old: "Alt" },
      "public/locales/nav/common.json": { links: "x", footer: "y", header: "z" },
    });
    const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
    git("init", "-q");
    // Git on Windows warns about line endings on stderr otherwise.
    git("config", "core.autocrlf", "false");
    // A junction on Windows, which needs no privilege; a symbolic link elsewhere.
    symlinkSync(join(p.cwd, "public", "locales", "de"), join(p.cwd, "public", "locales", "it"), "junction");
    const env = p.env({ SUMMARY_PATH: join(p.cwd, "summary.md") });
    const stage = () => {
      passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
      const staged = git("diff", "--cached", "--name-only");
      git("reset", "-q");
      return staged;
    };
    // No lock file yet: nothing for git to refuse.
    assert.equal(stage(), "public/locales/de/common.json\npublic/locales/fr/common.json");
    passed(p.run(["--adopt"]));
    passed(p.run(["--locales=de"], { replies: [{ tag: "T" }, { tag: "T" }] }));
    assert.equal(p.exists("translate.common.lock") && p.exists("translate.home.lock"), true);
    assert.equal(stage(), ["public/locales/de/common.json", "public/locales/de/home.json", "public/locales/fr/common.json", "translate.common.lock", "translate.home.lock"].join("\n"));
    // Only one of the two lock files.
    rmSync(join(p.cwd, "translate.home.lock"));
    assert.equal(stage(), ["public/locales/de/common.json", "public/locales/de/home.json", "public/locales/fr/common.json", "translate.common.lock"].join("\n"));
  });
});

// --- the example -----------------------------------------------------------------
test("examples/next-i18next prints the dry run its README shows, with no key and no write", (t) => {
  const example = fileURLToPath(new URL("../examples/next-i18next/", import.meta.url));
  const temp = mkdtempSync(join(tmpdir(), "autoglot-ns-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const before = tree(example);
  const result = passed(spawnSync(process.execPath, [CLI, "--dry-run"], {
    cwd: example, env: safeEnv({ TMPDIR: temp, TEMP: temp, CI: "", GITHUB_STEP_SUMMARY: "" }), encoding: "utf8", timeout: 15000,
  }));
  // A Windows checkout may have CRLF line endings.
  const readme = readFileSync(join(example, "README.md"), "utf8").replaceAll("\r\n", "\n");
  assert.equal(result.stdout, /The dry run exits with status `0` and prints these lines\.\n\n```text\n([^`]+)```/.exec(readme)[1]);
  assert.equal(result.stderr, "");
  assert.deepEqual(tree(example), before);
  assert.equal(existsSync(join(dirname(example), "next-i18next", "translate.common.lock")), false);
});
