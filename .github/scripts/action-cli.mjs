import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogLayout, isForeignTarget } from "../../bin/catalogs.mjs";
import { readCatalog } from "../../bin/formats/index.mjs";
import { parseLockYaml } from "../../bin/helpers.mjs";
import { resolvePaths } from "../../bin/config.mjs";

const overrides = {
  source: process.env.AUTOGLOT_SOURCE,
  "messages-dir": process.env.AUTOGLOT_MESSAGES_DIR,
  "lock-file": process.env.AUTOGLOT_LOCK_FILE,
  files: process.env.AUTOGLOT_FILES,
  config: process.env.AUTOGLOT_CONFIG,
  // The action passes these inputs under private AUTOGLOT_INPUT_* names, so
  // an input that was left empty cannot blank out AUTOGLOT_MODEL,
  // AUTOGLOT_PROVIDER or AUTOGLOT_BASE_URL set with `env:` in the workflow.
  model: process.env.AUTOGLOT_INPUT_MODEL,
  provider: process.env.AUTOGLOT_INPUT_PROVIDER,
  "base-url": process.env.AUTOGLOT_INPUT_BASE_URL,
};

// Key inputs travel the same way. Keys reach the CLI through its environment
// only, never as an argument.
const env = { ...process.env };
for (const [input, name] of [
  ["AUTOGLOT_INPUT_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY"],
  ["AUTOGLOT_INPUT_API_KEY", "AUTOGLOT_API_KEY"],
]) {
  if (env[input]) env[name] = env[input];
}
for (const name of Object.keys(env)) {
  if (name.startsWith("AUTOGLOT_INPUT_")) delete env[name];
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

if (process.argv[2] === "stage") {
  // Stage the lock file and every catalog the layout names (any format),
  // except the source. Same resolver as the translation run itself.
  let paths, layout, namespaced = null;
  try {
    paths = resolvePaths(overrides);
    layout = catalogLayout(paths);
    // Several files per locale: every namespace lock file that exists (git
    // refuses a path that is not there) and every namespace file the run
    // treats as a target catalog, in real locale directories other than the
    // source's: the helper the run uses to find them.
    if (layout.namespaced) {
      const { namespaces } = layout.discover();
      namespaced = [...namespaces.map(layout.lockFor).filter(present), ...layout.catalogFiles(layout.readCatalogs(namespaces), { real: true })];
    }
  } catch (error) {
    // The translation step stopped on the same settings, wrote nothing and
    // already said why: there is nothing to stage and nothing to add.
    if (process.env.TRANSLATE_OUTCOME === "failure") process.exit(0);
    // Worded and prefixed as the translation step printed it.
    console.error(`[translate] ${error.message}`);
    process.exit(1);
  }
  const { source, messagesDir, lockFile } = paths;
  if (namespaced) {
    if (namespaced.length) run("git", ["--literal-pathspecs", "add", "--", ...namespaced]);
    process.exit(0);
  }
  let files = [];
  try {
    files = !existsSync(messagesDir) ? []
      : layout.localeDirs
        // One directory per locale: the catalog file in each directory named
        // after a locale (de/, or de.lproj/ for Xcode). Only real directories
        // and files: git cannot stage a path through a symbolic link.
        ? readdirSync(messagesDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && layout.localeOf(entry.name) !== null && inLocaleDirectory(entry.name))
          .map((entry) => layout.localeOf(entry.name))
          .filter((locale) => !layout.isSource(locale, source) && isCatalog(layout.pathFor(locale), locale))
          .map((locale) => layout.pathFor(locale))
        : readdirSync(messagesDir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && layout.localeOf(entry.name) !== null)
          .map((entry) => join(messagesDir, entry.name))
          .filter((path) => path !== source)
          .filter((path) => isCatalog(path));
  } catch (error) {
    // Two directories of one locale (values-iw and values-he): the
    // translation step stopped on them, wrote nothing and said why.
    if (process.env.TRANSLATE_OUTCOME === "failure") process.exit(0);
    console.error(`[translate] ${error.message}`);
    process.exit(1);
  }
  function inLocaleDirectory(name) {
    try {
      return layout.rest.every((part, index) => {
        const entry = lstatSync(join(messagesDir, name, ...layout.rest.slice(0, index + 1)));
        return index === layout.rest.length - 1 ? entry.isFile() : entry.isDirectory();
      });
    } catch {
      return false;
    }
  }
  // The run skips a file that only looks like a catalog by its name (see
  // isForeignTarget). Such a file is not staged either.
  function isCatalog(path, directoryLocale) {
    if (layout.legacyJson || layout.allowlist) return true;
    try {
      const locale = directoryLocale ?? layout.localeOf(path.slice(messagesDir.length + 1));
      const sourceCatalog = readCatalog(layout.format, source, { locale: layout.sourceLocale });
      const lock = existsSync(lockFile) ? parseLockYaml(readFileSync(lockFile, "utf8")) : { hashes: {} };
      return !isForeignTarget({ format: layout.format, locale, target: readCatalog(layout.format, path, { locale }), source: sourceCatalog, lock });
    } catch {
      // A file that cannot be read was not written by the run.
      return false;
    }
  }
  // A run that failed before it wrote the lock file (no API key on a first
  // run, say) leaves none to stage, and git refuses a path that is not there.
  const staged = [...(present(lockFile) ? [lockFile] : []), ...files];
  if (!staged.length) process.exit(0);
  run("git", ["--literal-pathspecs", "add", "--", ...staged]);
}

function present(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

// The commit step runs after a failed run too, and must not take the summary
// of an earlier run in the same job for this one's: a run that stops on a
// failed request writes none.
if (process.env.SUMMARY_PATH) rmSync(process.env.SUMMARY_PATH, { force: true });

const args = Object.entries(overrides)
  .filter(([, value]) => value)
  .map(([key, value]) => `--${key}=${value}`);
args.push(`--summary-path=${process.env.SUMMARY_PATH}`);

const version = process.env.AUTOGLOT_PACKAGE_VERSION;
if (version) {
  const npmArgs = ["--yes", "--package", `autoglot@${version}`, "--", "autoglot", ...args];
  if (process.platform === "win32") run("bash", ["-c", 'exec npx "$@"', "npx", ...npmArgs]);
  run("npx", npmArgs);
}

run(process.execPath, [fileURLToPath(new URL("../../bin/cli.mjs", import.meta.url)), ...args]);
