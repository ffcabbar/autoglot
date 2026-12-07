// [namespace] has one place: the whole file name inside the [locale]
// directory of "files" (public/locales/[locale]/[namespace].json), with
// "source" and "lockFile" following it (see tests/namespaces.test.mjs).
// Anywhere else every command refuses it in "files", "source",
// "messagesDir" and "lockFile" (config, flags and the Action inputs that map
// to them) with one line, before anything is sent or written. Other
// bracketed names, such as Next.js's app/[lang]/, stay literal. Nothing here
// reaches a network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { resolvePaths } from "../bin/config.mjs";
import { ACTION_CLI, project } from "./fixtures/cli-fixture.mjs";

const RULE = '[namespace] must be the whole file name, directly inside the [locale] directory, as in "public/locales/[locale]/[namespace].json"';
// [namespace] in "source", "messagesDir" or "lockFile" while "files" has none.
const token = (setting, value) => `${setting} (${value}) contains [namespace], which only applies with several files per locale: then "files" has [namespace] as the file name, as in "public/locales/[locale]/[namespace].json".`;
// [namespace] in a "files" pattern, in a place it cannot be.
const PLACES = [
  ["locales/[namespace].[locale].json", (s, p) => `${s} (${p}) has [locale] and [namespace] in one file name, which is not supported yet. ${RULE}.`],
  ["locales/[locale].[namespace].json", (s, p) => `${s} (${p}) has [locale] and [namespace] in one file name, which is not supported yet. ${RULE}.`],
  ["locales/[namespace]/[locale].json", (s, p) => `${s} (${p}) has [namespace] in a directory name. ${RULE}.`],
  ["locales/[locale]/[namespace]/common.json", (s, p) => `${s} (${p}) has [namespace] in a directory name. ${RULE}.`],
  ["locales/[locale]/app_[namespace].json", (s, p) => `${s} (${p}) has [namespace] as part of the file name app_[namespace].json. ${RULE}.`],
  ["locales/[locale]/[namespace].missing.json", (s, p) => `${s} (${p}) has [namespace] as part of the file name [namespace].missing.json. ${RULE}.`],
  ["locales/[namespace].json", (s, p) => `${s} (${p}) does not have [namespace] directly inside the [locale] directory. ${RULE}.`],
  ["locales/[locale]/sub/[namespace].json", (s, p) => `${s} (${p}) does not have [namespace] directly inside the [locale] directory. ${RULE}.`],
  ["locales/[locale]/*/[namespace].json", (s, p) => `${s} (${p}) does not have [namespace] directly inside the [locale] directory. ${RULE}.`],
  ["[namespace]/[locale]/[namespace].json", (s, p) => `${s} (${p}) contains [namespace] more than once. ${RULE}.`],
  ["locales/[locale]/[namespace][namespace].json", (s, p) => `${s} (${p}) contains [namespace] more than once. ${RULE}.`],
];

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
}

// Every file and directory of a project with its content, except what the
// fixture itself writes for each run and the git directory.
function tree(dir) {
  const out = {};
  const walk = (rel) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (path === ".git" || path === "replies.json" || path === "requests.jsonl") continue;
      if (entry.isDirectory()) {
        out[`${path}/`] = null;
        walk(path);
      } else {
        out[path] = readFileSync(join(dir, path), "utf8");
      }
    }
  };
  walk("");
  return out;
}

// The command stopped with exit status 1 and one line that is exactly
// `line` (the only line naming [namespace]), sent nothing and changed no file.
function refused(p, before, result, line) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // doctor, add, init and extract print a coloured mark before the message.
  const lines = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
  assert.deepEqual(lines.filter((text) => text.includes("[namespace]")), [line]);
  assert.deepEqual(p.requests(), []);
  assert.deepEqual(tree(p.cwd), before);
}

describe("[namespace] in a path setting", () => {
  test("is refused anywhere in files but as the file name in the [locale] directory, in the config and as a flag", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autoglot-ns-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const config = (body, args = {}) => {
      writeFileSync(join(dir, "translate.config.json"), JSON.stringify(body));
      return resolvePaths(args, dir);
    };
    for (const [files, message] of PLACES) {
      assert.throws(() => config({ files }), { message: message('"files"', files) });
      rmSync(join(dir, "translate.config.json"));
      assert.throws(() => resolvePaths({ files }, dir), { message: message("--files", files) });
    }
    // The one place it can be.
    const paths = config({ files: "public/locales/[locale]/[namespace].json" });
    assert.equal(paths.namespaced, true);
    assert.equal(paths.source, join(dir, "public", "locales", "en", "[namespace].json"));
    assert.equal(paths.lockFile, join(dir, "translate.[namespace].lock"));
  });

  test("is refused in source, messagesDir and lockFile when files has none, in the config and as a flag", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autoglot-ns-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const config = (body, args = {}) => {
      writeFileSync(join(dir, "translate.config.json"), JSON.stringify(body));
      return resolvePaths(args, dir);
    };
    assert.throws(() => config({ source: "i18n/[namespace]/en.json" }), { message: token('"source"', "i18n/[namespace]/en.json") });
    assert.throws(() => config({ files: "locales/[locale]/common.json", source: "shared/[namespace]/en/common.json" }), { message: token('"source"', "shared/[namespace]/en/common.json") });
    assert.throws(() => config({ lockFile: "translate.[namespace].lock" }), { message: token('"lockFile"', "translate.[namespace].lock") });
    assert.throws(() => config({ files: "locales/[locale]/common.json", lockFile: "locks/[namespace]/translate.lock" }), { message: token('"lockFile"', "locks/[namespace]/translate.lock") });
    assert.throws(() => config({ messagesDir: "i18n/[namespace]" }), { message: token('"messagesDir"', "i18n/[namespace]") });
    rmSync(join(dir, "translate.config.json"));
    assert.throws(() => resolvePaths({ source: "i18n/[namespace]/en.json" }, dir), { message: token("--source", "i18n/[namespace]/en.json") });
    assert.throws(() => resolvePaths({ "lock-file": "translate.[namespace].lock" }, dir), { message: token("--lock-file", "translate.[namespace].lock") });
    assert.throws(() => resolvePaths({ "messages-dir": "i18n/[namespace]" }, dir), { message: token("--messages-dir", "i18n/[namespace]") });
    // Also in a config value that a flag overrides: the config is written
    // for several files per locale.
    assert.throws(() => config({ lockFile: "translate.[namespace].lock" }, { "lock-file": "translate.lock" }), { message: token('"lockFile"', "translate.[namespace].lock") });
    assert.throws(() => config({ source: "i18n/[namespace]/en.json" }, { source: "i18n/en.json" }), { message: token('"source"', "i18n/[namespace]/en.json") });
    // And a flag cannot drop [namespace] from "files", whatever "lockFile" says.
    const switched = `--files (locales/[locale]/common.json) names one file per locale, but "files" in ${join(dir, "translate.config.json")} (locales/[locale]/[namespace].json) names one file per namespace, each with its own lock file, which a run with --files would not read: every key would be sent again. Remove --files (in the Action, the files input), or change "files" in the config.`;
    assert.throws(() => config({ files: "locales/[locale]/[namespace].json" }, { files: "locales/[locale]/common.json" }), { message: switched });
    assert.throws(() => config({ files: "locales/[locale]/[namespace].json", lockFile: "translate.[namespace].lock" }, { files: "locales/[locale]/common.json" }), { message: switched });
    // A config "files" with [namespace] out of place is refused also under a flag.
    assert.throws(() => config({ files: "locales/[namespace]/[locale].json" }, { files: "locales/[locale]/common.json" }), { message: PLACES[2][1]('"files"', "locales/[namespace]/[locale].json") });
  });

  test("is checked as written: a project in a directory named [namespace] is not refused, and only the exact token is", (t) => {
    const parent = mkdtempSync(join(tmpdir(), "autoglot-ns-"));
    t.after(() => rmSync(parent, { recursive: true, force: true }));
    const dir = join(parent, "[namespace]", "app");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "translate.config.json"), JSON.stringify({ files: "locales/[locale]/common.json", lockFile: "translate.lock" }));
    const paths = resolvePaths({}, dir);
    assert.equal(paths.source, join(dir, "locales", "en", "common.json"));
    assert.equal(paths.lockFile, join(dir, "translate.lock"));
    assert.equal(resolvePaths({ files: "locales/[locale]/common.json", "lock-file": "x.lock" }, dir).lockFile, join(dir, "x.lock"));
    // An absolute value names the directory itself, so it holds the token as written.
    assert.throws(() => resolvePaths({ "lock-file": join(dir, "x.lock") }, dir), { message: token("--lock-file", join(dir, "x.lock")) });
    // Case variants and other names are read literally, as [Locale] is.
    for (const lockFile of ["translate.[Namespace].lock", "translate.[NAMESPACE].lock", "translate.[namespaces].lock", "translate.[ns].lock", "translate.namespace.lock"]) {
      assert.equal(resolvePaths({ "lock-file": lockFile }, dir).lockFile, join(dir, lockFile));
    }
    assert.throws(() => resolvePaths({ "lock-file": "[namespace].lock" }, dir), { message: token("--lock-file", "[namespace].lock") });
    // Several files per locale in such a directory: its own name is not counted.
    writeFileSync(join(dir, "translate.config.json"), JSON.stringify({ files: "locales/[locale]/[namespace].json" }));
    assert.equal(resolvePaths({}, dir).lockFile, join(dir, "translate.[namespace].lock"));
  });
});

describe("every command refuses [namespace] out of place with one line, sending and writing nothing", () => {
  const FILE_NAME_FORM = "locales/[namespace].[locale].json";
  const files = {
    "translate.config.json": { files: FILE_NAME_FORM, source: "locales/common.en.json", locales: ["de"] },
    "locales/common.en.json": { title: "Hello" },
    "locales/common.de.json": {},
  };
  const LINE = PLACES[0][1]('"files"', FILE_NAME_FORM);

  test("translate, --check, --dry-run, --adopt and --import-languine", (t) => {
    const p = project(t, files);
    const before = tree(p.cwd);
    for (const args of [[], ["--check"], ["--dry-run"], ["--adopt"], ["--adopt", "--dry-run"], ["--import-languine"], ["--import-languine", "--dry-run"], ["--locales=de"]]) {
      refused(p, before, p.run(args, { replies: [{ tag: "T" }] }), `[translate] ${LINE}`);
    }
  });

  test("add, doctor, init and extract", (t) => {
    const p = project(t, files);
    passed(spawnSync("git", ["init", "-q"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 }));
    const before = tree(p.cwd);
    for (const args of [["add", "fr"], ["doctor"], ["init", "--locales=de", "--no-install"], ["extract"], ["extract", "--write"]]) {
      refused(p, before, p.run(args, { replies: [{ tag: "T" }] }), `✗  ${LINE}`);
    }
  });

  test("source, messagesDir and lockFile without [namespace] in files, in the config and as flags", (t) => {
    const p = project(t, {
      "i18n/[namespace]/en.json": { title: "Hello" },
      "i18n/[namespace]/de.json": {},
      "messages/en.json": { title: "Hello" },
      "messages/de.json": {},
    });
    const before = tree(p.cwd);
    const configured = (body) => {
      p.write("translate.config.json", JSON.stringify(body));
      return tree(p.cwd);
    };
    const cases = [
      [{ source: "i18n/[namespace]/en.json", messagesDir: "i18n/[namespace]" }, '"source"', "i18n/[namespace]/en.json"],
      [{ lockFile: "translate.[namespace].lock" }, '"lockFile"', "translate.[namespace].lock"],
      [{ source: "messages/en.json", messagesDir: "i18n/[namespace]" }, '"messagesDir"', "i18n/[namespace]"],
    ];
    for (const [body, setting, value] of cases) {
      const state = configured(body);
      for (const args of [[], ["--check"], ["--dry-run"], ["--adopt"], ["--import-languine"]]) {
        refused(p, state, p.run(args, { replies: [{ tag: "T" }] }), `[translate] ${token(setting, value)}`);
      }
      for (const args of [["add", "fr"], ["doctor"]]) {
        refused(p, state, p.run(args, { replies: [{ tag: "T" }] }), `✗  ${token(setting, value)}`);
      }
    }
    rmSync(join(p.cwd, "translate.config.json"));
    for (const [args, setting, value] of [
      [["--source=i18n/[namespace]/en.json", "--messages-dir=i18n/[namespace]"], "--source", "i18n/[namespace]/en.json"],
      [["--lock-file=translate.[namespace].lock"], "--lock-file", "translate.[namespace].lock"],
      [["--messages-dir=i18n/[namespace]"], "--messages-dir", "i18n/[namespace]"],
    ]) {
      refused(p, before, p.run(args, { replies: [{ tag: "T" }] }), `[translate] ${token(setting, value)}`);
      refused(p, before, p.run([...args, "--check"], { replies: [{ tag: "T" }] }), `[translate] ${token(setting, value)}`);
      refused(p, before, p.run(["add", "fr", ...args], { replies: [{ tag: "T" }] }), `✗  ${token(setting, value)}`);
      refused(p, before, p.run(["doctor", ...args], { replies: [{ tag: "T" }] }), `✗  ${token(setting, value)}`);
    }
    for (const [files, message] of PLACES) {
      refused(p, before, p.run([`--files=${files}`, "--dry-run"], { replies: [{ tag: "T" }] }), `[translate] ${message("--files", files)}`);
    }
  });

  test("the Action's files, source and lock-file inputs, in the run and in the staging step", (t) => {
    const p = project(t, {
      "public/locales/en/common.json": { title: "Hello" },
      "public/locales/de/common.json": {},
      "locales/common.en.json": { title: "Hello" },
      "i18n/[namespace]/en.json": { title: "Hello" },
      "i18n/[namespace]/de.json": {},
      "messages/en.json": { title: "Hello" },
      "messages/de.json": {},
    });
    passed(spawnSync("git", ["init", "-q"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 }));
    p.write("replies.json", JSON.stringify([{ tag: "T" }]));
    const before = tree(p.cwd);
    for (const [inputs, line] of [
      [{ AUTOGLOT_FILES: FILE_NAME_FORM, AUTOGLOT_SOURCE: "locales/common.en.json" }, PLACES[0][1]("--files", FILE_NAME_FORM)],
      [{ AUTOGLOT_FILES: "public/locales/[namespace]/[locale].json" }, PLACES[2][1]("--files", "public/locales/[namespace]/[locale].json")],
      [{ AUTOGLOT_SOURCE: "i18n/[namespace]/en.json", AUTOGLOT_MESSAGES_DIR: "i18n/[namespace]" }, token("--source", "i18n/[namespace]/en.json")],
      [{ AUTOGLOT_LOCK_FILE: "translate.[namespace].lock" }, token("--lock-file", "translate.[namespace].lock")],
      [{ AUTOGLOT_MESSAGES_DIR: "i18n/[namespace]" }, token("--messages-dir", "i18n/[namespace]")],
    ]) {
      const env = p.env({ ...inputs, AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated", SUMMARY_PATH: join(p.cwd, "summary.md") });
      env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
      refused(p, before, spawnSync(process.execPath, [ACTION_CLI], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }), `[translate] ${line}`);
      refused(p, before, spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }), `[translate] ${line}`);
      assert.equal(passed(spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout, "");
      // In the commit step after the refused run: nothing to stage, and the
      // line is not printed a second time.
      const quiet = spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env: { ...env, TRANSLATE_OUTCOME: "failure" }, encoding: "utf8", timeout: 15000 });
      assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, "", ""]);
      assert.deepEqual(tree(p.cwd), before);
      assert.equal(passed(spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout, "");
    }
  });
});

test("only [namespace] is special: a Next.js app/[lang]/ directory and [Namespace] are read literally, as before", (t) => {
  const p = project(t, {
    "translate.config.json": { files: "app/[lang]/dictionaries/[locale].json", lockFile: "app/[lang]/translate.[Namespace].lock" },
    "app/[lang]/dictionaries/en.json": { title: "Hello", nav: { home: "Home" } },
    "app/[lang]/dictionaries/de.json": {},
  });
  const git = (...args) => passed(spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 })).stdout.trim();
  git("init", "-q");
  assert.match(passed(p.run(["--dry-run"])).stdout, /de\s+→ 2 keys \(dry-run\)\n/);
  passed(p.run([], { replies: [{ tag: "T" }] }));
  assert.deepEqual(p.requests().map(({ payload }) => payload), [{ title: "Hello", "nav.home": "Home" }]);
  assert.deepEqual(JSON.parse(p.read("app/[lang]/dictionaries/de.json")), { title: "[T] Hello", nav: { home: "[T] Home" } });
  assert.match(p.read("app/[lang]/translate.[Namespace].lock"), /^source: dictionaries\/en\.json$/m);
  assert.match(passed(p.run(["--check"])).stdout, /All selected locales up to date/);
  assert.match(passed(p.run(["add", "fr"])).stdout, /fr\.json/);
  assert.equal(p.read("app/[lang]/dictionaries/fr.json"), "{}\n");
  passed(p.run(["doctor"]));
  const env = p.env({ SUMMARY_PATH: join(p.cwd, "summary.md") });
  passed(spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 }));
  assert.equal(git("diff", "--cached", "--name-only"), "app/[lang]/dictionaries/de.json\napp/[lang]/dictionaries/fr.json\napp/[lang]/translate.[Namespace].lock");

  // The same project with [namespace] in place of the dictionaries directory.
  const before = tree(p.cwd);
  refused(p, before, p.run(["--files=app/[lang]/[namespace]/[locale].json", "--source=app/[lang]/dictionaries/en.json"], { replies: [{ tag: "T" }] }),
    `[translate] ${PLACES[2][1]("--files", "app/[lang]/[namespace]/[locale].json")}`);
});
