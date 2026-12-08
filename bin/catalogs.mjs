// Where a project's catalog files are and what they are called. Everything
// that lists catalogs (translate, --check, --dry-run, --locales, add, doctor,
// init and the Action's staging step) goes through catalogLayout().
//
// One file per locale:
//   default        <messagesDir>/<locale><extension of the source file>
//   with "files"   the pattern's directory, with [locale] in the file name,
//                  for example lib/l10n/app_[locale].arb
//                  or one directory per locale, with [locale] as a whole
//                  directory name and a fixed file name, for example
//                  public/locales/[locale]/common.json, or as Xcode's
//                  [locale].lproj or Android's values-[locale]
// Several files per locale (one per namespace):
//   with "files"   [namespace] as the whole file name inside the [locale]
//                  directory, public/locales/[locale]/[namespace].json. Each
//                  file of the source locale's directory is a namespace, and
//                  each namespace is translated as a catalog of its own, with
//                  its own lock file (see namespaceLayout()).
// The format comes from the extension (see ./formats/index.mjs).

import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { flatten, parseLockYaml } from "./helpers.mjs";
import { FORMATS, formatForFile, readCatalog } from "./formats/index.mjs";
import { canonicalLocale, localeQualifier, qualifierLocale, sameAndroidLocale } from "./formats/android-locale.mjs";
import { sameLocale } from "./formats/shared.mjs";

export const LOCALE_PLACEHOLDER = "[locale]";
// Several catalog files per locale (one per namespace): the file name of a
// catalog in "files", and the namespace in "lockFile". Matched exactly as
// written, like [locale]: [Namespace] or [ns] are ordinary names.
export const NAMESPACE_PLACEHOLDER = "[namespace]";
// What a file name must hold where the locale goes, for a file to be found as
// a catalog: a known language, optionally a known script and a known region,
// joined by "-" or "_" (`de`, `pt-BR`, `pt_BR`, `zh-Hans`, `zh_Hant_TW`).
// Stricter than "any BCP 47 tag" on purpose: every file found this way gets
// rewritten, so models.yml, faq.yml, app_config.yml or devise.en.yml next to
// en.yml must never be taken for a locale. Anything else can be named in
// "locales" in the config.
const KNOWN = Object.fromEntries(["language", "script", "region"].map((type) => [type, new Intl.DisplayNames(["en"], { type, fallback: "none" })]));

export function isLocaleName(name) {
  const [language, ...rest] = String(name).split(/[-_]/);
  if (!/^[A-Za-z]{2,3}$/.test(language)) return false;
  const script = /^[A-Za-z]{4}$/.test(rest[0] ?? "") ? rest.shift() : undefined;
  const region = /^(?:[A-Za-z]{2}|[0-9]{3})$/.test(rest[0] ?? "") ? rest.shift() : undefined;
  if (rest.length) return false;
  try {
    return KNOWN.language.of(language) !== undefined &&
      (script === undefined || KNOWN.script.of(script) !== undefined) &&
      (region === undefined || KNOWN.region.of(region.toUpperCase()) !== undefined);
  } catch {
    return false;
  }
}

// Checks the optional "locales" list of the config. Returns it or null.
export function parseLocaleList(locales) {
  if (locales === undefined || locales === null) return null;
  const valid = Array.isArray(locales) && locales.every((locale) => typeof locale === "string" && /^[^\\/\s]+$/.test(locale) && !locale.startsWith("."));
  if (!valid) throw new Error('"locales" must be a list of target locale codes, for example ["de", "fr", "pt-BR"].');
  return [...new Set(locales)];
}

// What the run and doctor say about a "locales" list with no target in it.
export function noTargetsMessage(configPath) {
  return `"locales" in ${configPath} lists no target locale. List the locales to translate into, for example ["de", "fr"], or remove "locales" to find target files by name.`;
}

// A file that looks like a catalog by name but is something else. A real
// translation is a subset of the source: its keys are source keys, apart from
// a few stale ones. So a file with messages, with no history in the lock, is
// a catalog only if at least half of its own keys are keys of the source (or
// keys the lock file knows from an earlier source). Anything else would have
// its content replaced by translations of the source, and is skipped.
//
// `target` and `source` are what readCatalog returns. Every value counts, not
// only text: a file of numbers and flags has content too.
export function isForeignTarget({ format, locale, target, source, lock }) {
  const every = ({ messages, meta }) => format.allKeys?.(meta) ?? Object.keys(flatten(messages));
  const keys = every(target);
  if (!keys.length || Object.hasOwn(lock.localeHashes ?? {}, locale)) return false;
  // Under a rooted source (Rails, `en:` at the top), one top-level key that
  // is this file's locale or the source's locale root (`de: 3`, `de: ""`, a
  // bare `en:` inside de.yml) is a catalog gone wrong, not a neighbour: the
  // format reports it. Under a flat source the format has nothing to report,
  // so `nav: /navigation` in nav.yml is judged by its keys like any file.
  if (format.checkTarget && source.meta?.root != null && keys.length === 1 && [locale, source.meta?.root].some((name) => name && sameLocale(keys[0], name))) return false;
  const sourceKeys = new Set(every(source));
  // A section the target has left empty (`home:` with nothing under it) is
  // one value in the target and a group of keys in the source. Only an empty
  // value counts: `home: /` in nav.yml is a value of its own, not a section.
  const sections = new Set();
  for (const key of sourceKeys) {
    for (let dot = key.indexOf("."); dot !== -1; dot = key.indexOf(".", dot + 1)) sections.add(key.slice(0, dot));
  }
  const empty = new Set(format.emptyKeys?.(target.meta) ?? []);
  const known = (key) => sourceKeys.has(key) || (sections.has(key) && empty.has(key)) || Object.hasOwn(lock.hashes, key);
  // A copy of a rooted source file ("en:" inside es.yml) is a catalog with the
  // wrong root, which the format reports on its own.
  const unrooted = (key) => (format.checkTarget && key.includes(".") ? key.slice(key.indexOf(".") + 1) : key);
  const shared = Math.max(keys.filter(known).length, keys.filter((key) => known(unrooted(key))).length);
  return shared * 2 < keys.length;
}

// The target catalogs that already hold a translation of at least one source
// message while the lock file records nothing. A first run would translate
// all of it again and overwrite it; `--adopt` records it as current instead.
// For `init` and `doctor`. Never throws: a file that cannot be read is the
// run's to report. `source` is what readCatalog returns for the source file.
export function unadoptedTargets({ layout, lockFile, source, sourcePath }) {
  try {
    if (existsSync(lockFile)) {
      const lock = parseLockYaml(readFileSync(lockFile, "utf8"));
      if (Object.keys(lock.hashes).length || Object.keys(lock.localeHashes ?? {}).length) return [];
    }
    const sourceKeys = Object.entries(flatten(source.messages)).filter(([, value]) => typeof value === "string" && value.trim() !== "").map(([key]) => key);
    return layout.list().filter((locale) => {
      if (layout.isSource(locale, sourcePath) || sameFile(layout.pathFor(locale), sourcePath)) return false;
      try {
        const target = readCatalog(layout.format, layout.pathFor(locale), { locale });
        if (!layout.legacyJson && !layout.allowlist && isForeignTarget({ format: layout.format, locale, target, source, lock: { hashes: {} } })) return false;
        const flat = flatten(target.messages);
        return sourceKeys.some((key) => Object.hasOwn(flat, key) && typeof flat[key] === "string" && flat[key].trim() !== "");
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

// True when two paths name one file: a link to it, or the file itself. The
// run never takes such a file for a target. Never throws.
export function sameFile(a, b) {
  try {
    const one = statSync(a, { bigint: true, throwIfNoEntry: false });
    const two = one && statSync(b, { bigint: true, throwIfNoEntry: false });
    return Boolean(two) && one.dev === two.dev && one.ino === two.ino;
  } catch {
    return false;
  }
}

// One line on why a catalog cannot be written, from what a layout's
// blockedPath() returns. `show` formats a path; `verb` is "written" or "created".
export function blockedMessage({ path, reason }, target, show = (p) => p, verb = "written") {
  if (reason === "directory") return `${show(target)} is a directory, not a catalog file. Move it out of the way and run again.`;
  if (reason === "link") {
    let to = "a path";
    try {
      // Node 20 on Windows ends a junction's target with a separator.
      to = readlinkSync(path).replace(/[\\/]+$/, "");
    } catch { /* gone in the meantime */ }
    return `${show(path)} is a symbolic link to ${to}, which does not exist, so ${show(target)} cannot be ${verb}. Create what it points to or remove the link, and run again.`;
  }
  return `${show(path)} is a file, not a directory, so ${show(target)} cannot be ${verb}. Move it out of the way and run again.`;
}

// What `init` and `doctor` say about them.
export function adoptHint(locales) {
  return `${locales.length} target ${locales.length === 1 ? "catalog already holds" : "catalogs already hold"} translations (${locales.join(", ")}) and the lock file records none of them, so the first run would translate every key again and overwrite them. Run \`npx autoglot --adopt\` first to record them as current.`;
}

// --- Several files per locale: what the run, doctor and the Action say ----

// With several files per locale each namespace has its own lock file. A lock
// file of one namespace left at the default path of one file per locale
// (translate.lock, next to the config file or in the working directory, from
// a run of that namespace on its own) is not read, so its history would be
// lost and every key translated again. Returns { stop, note }: `stop` is one
// line when a translate.lock there records one of the namespaces (rename it,
// or keep one of the two), `note` one line when the translate.lock next to
// the namespace lock files records something else, which is left alone. A
// translate.lock elsewhere that records no namespace, such as the lock file
// of another app at the root of a monorepo, is none of this config's
// business. `configPath` is the config file that was read, or null. The
// `git mv` command is written with "/" on every system.
export function leftoverLock({ layout, namespaces, cwd, configPath, show = (p) => p }) {
  const own = new Set(namespaces.map((ns) => resolve(layout.lockFor(ns))));
  const home = dirname(resolve(layout.lockFor("_")));
  const paths = [...new Set([...(configPath ? [join(dirname(resolve(configPath)), "translate.lock")] : []), resolve(cwd, "translate.lock")])]
    .filter((path) => !own.has(path));
  const nothing = "Nothing was sent or written.";
  const command = (path) => show(path).split(sep).join("/");
  let note = "";
  for (const leftover of paths) {
    try {
      if (lstatSync(leftover, { throwIfNoEntry: false }) === undefined) continue;
    } catch {
      continue;
    }
    let recorded = "";
    try {
      recorded = parseLockYaml(readFileSync(leftover, "utf8")).source;
    } catch { /* named below without its source */ }
    const ns = recorded ? namespaces.find((name) => resolve(dirname(leftover), recorded) === resolve(layout.sourceFor(name))) : undefined;
    if (ns !== undefined) {
      const target = layout.lockFor(ns);
      if (existsSync(target)) {
        return { stop: `${show(leftover)} is the lock file of ${show(layout.sourceFor(ns))} from when it was the only catalog, and ${show(target)} exists too. Keep the one that records the current translations as ${show(target)}, delete the other, and run again. ${nothing}`, note: "" };
      }
      return { stop: `${show(leftover)} is the lock file of ${show(layout.sourceFor(ns))} from when it was the only catalog. With several files per locale each namespace has its own lock file: rename it with \`git mv ${command(leftover)} ${command(target)}\` and run again. ${nothing}`, note: "" };
    }
    if (!note && dirname(leftover) === home) {
      note = `${show(leftover)} is not read with several files per locale: each namespace has its own lock file (${show(layout.lockPattern)}), and ${recorded ? `it records ${recorded}, which is not a namespace in ${show(layout.sourceDir)}` : "it names no namespace"}. It is left as it is.`;
    }
  }
  return { stop: "", note };
}

// Files of the source locale's directory that are not namespaces.
export function excludedNote(layout, files, show = (p) => p) {
  return `Not namespaces, left untouched: ${files.map(show).join(", ")} (only ${layout.ext} files are namespaces, and not <name>.missing${layout.ext} or <name>_old${layout.ext}).`;
}

// Directories in the source locale's directory.
export function nestedDirectoriesNote(directories, show = (p) => p) {
  return `Not translated: ${directories.map((path) => `${show(path)}/`).join(", ")} (namespaces in subdirectories of a locale directory are not supported yet).`;
}

// Files in a target directory that no namespace of the source has.
export function orphansNote(layout, files, show = (p) => p) {
  return `No source namespace, left untouched: ${files.map(show).join(", ")} (there is no file of that name in ${show(layout.sourceDir)}).`;
}

// A lock file that exists and holds nothing: "translate this namespace from
// scratch", so no target is guarded (see unrecordedTargets()).
export function emptyLockFile(path) {
  try {
    return readFileSync(path, "utf8").trim() === "";
  } catch {
    return false;
  }
}

// The target catalogs of one catalog (a namespace) that a run would translate
// again and overwrite although they hold translations: a target holds a
// translation of a source message, and the lock records nothing that applies
// to it, neither hashes for its locale nor a shared hash of a message it
// holds. With several files per locale such a target stops the run (first
// contact). A lock written by `--adopt --locales=de` records de only, so the
// other locales are still guarded. `lock` is the parsed lock (empty when
// there is none). Never throws: a file that cannot be read is the run's to
// report.
export function unrecordedTargets({ layout, lock, source, sourcePath }) {
  try {
    const sourceKeys = Object.entries(flatten(source.messages)).filter(([, value]) => typeof value === "string" && value.trim() !== "").map(([key]) => key);
    const recorded = Object.keys(lock.localeHashes ?? {});
    return layout.list().filter((locale) => {
      if (layout.isSource(locale, sourcePath) || sameFile(layout.pathFor(locale), sourcePath)) return false;
      if (recorded.some((name) => sameLocale(name, locale))) return false;
      try {
        const target = readCatalog(layout.format, layout.pathFor(locale), { locale });
        if (!layout.allowlist && isForeignTarget({ format: layout.format, locale, target, source, lock })) return false;
        const flat = flatten(target.messages);
        const held = sourceKeys.filter((key) => Object.hasOwn(flat, key) && typeof flat[key] === "string" && flat[key].trim() !== "");
        return held.length > 0 && !held.some((key) => Object.hasOwn(lock.hashes, key));
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

// For `init` and `doctor`: the namespaces whose targets would stop a run
// (see unrecordedTargets()), as [{ ns, locales, missing }], `missing` when the
// namespace has no lock file yet. Never throws.
export function namespaceAdoptHints(layout) {
  try {
    const catalogs = layout.readCatalogs();
    const { targets } = layout.survey(catalogs);
    return catalogs.filter(({ name, source }) => source && !emptyLockFile(layout.lockFor(name))).map(({ name, source, lock }) => ({
      ns: name,
      locales: unrecordedTargets({ layout: layout.layoutFor(name, targets), lock, source, sourcePath: layout.sourceFor(name) }),
      missing: !existsSync(layout.lockFor(name)),
    })).filter(({ locales }) => locales.length);
  } catch {
    return [];
  }
}

const PATTERN_EXAMPLES = `for example "lib/l10n/app_${LOCALE_PLACEHOLDER}.arb" or "locales/${LOCALE_PLACEHOLDER}/common.json"`;
// A "source" with one of these extensions and no "files" stops every command
// instead of being read as JSON, as a source whose extension names no format
// is: these are catalogs autoglot does not read (yet), and JSON.parse
// accepts an .xcstrings String Catalog.
const NOT_JSON_SOURCES = [".xcstrings", ".stringsdict", ".po", ".pot", ".xlf", ".xliff"];
// The one place [namespace] may take in "files".
const NAMESPACE_FORM = `"public/locales/${LOCALE_PLACEHOLDER}/${NAMESPACE_PLACEHOLDER}.json"`;
const NAMESPACE_RULE = `${NAMESPACE_PLACEHOLDER} must be the whole file name, directly inside the ${LOCALE_PLACEHOLDER} directory, as in ${NAMESPACE_FORM}`;

// Checks a "files" pattern as it was written, before it is resolved to a
// full path: resolving would remove a ".." after [locale], and the directory
// the project is in may hold any character. Throws a one-line error.
// A pattern with [locale] in the file name is read as it always was, with
// "*" and "?" taken literally.
export function checkPatternText(pattern) {
  if (typeof pattern !== "string" || !pattern) return;
  const segments = pattern.split(sep === "\\" ? /[\\/]/ : "/");
  if (segments.length > 1 && segments[segments.length - 1] === "" && segments[segments.length - 2] === LOCALE_PLACEHOLDER) {
    throw new Error(`"files" (${pattern}) needs a file name after the ${LOCALE_PLACEHOLDER} directory, as in "locales/${LOCALE_PLACEHOLDER}/common.json".`);
  }
  const wildcard = /[*?]/.exec(pattern);
  if (wildcard && !segments[segments.length - 1].includes(LOCALE_PLACEHOLDER)) {
    throw new Error(`"files" (${pattern}) contains a wildcard (${wildcard[0]}). Name the files with placeholders instead: ${LOCALE_PLACEHOLDER} in the file name or as a directory name, ${PATTERN_EXAMPLES}, and for several files per locale ${NAMESPACE_PLACEHOLDER} as the file name, as in ${NAMESPACE_FORM}.`);
  }
  const at = segments.findIndex((segment) => segment.includes(LOCALE_PLACEHOLDER));
  if (at !== -1 && segments.slice(at + 1).includes("..")) {
    throw new Error(`"files" (${pattern}) has ".." after ${LOCALE_PLACEHOLDER}. The path from the locale directory to the file must lead down into it, as in "locales/${LOCALE_PLACEHOLDER}/common.json".`);
  }
}

// Checks where [namespace] is written in a "files" pattern, as it was
// written (the directory the project is in may hold any name). Returns true
// when the pattern names several files per locale, false when it has no
// [namespace]. Throws a one-line error for any other place. `setting` names
// the setting ("files", --files).
export function checkNamespacePattern(setting, pattern) {
  if (typeof pattern !== "string" || !pattern.includes(NAMESPACE_PLACEHOLDER)) return false;
  const segments = pattern.split(sep === "\\" ? /[\\/]/ : "/");
  const name = segments[segments.length - 1];
  if (pattern.split(NAMESPACE_PLACEHOLDER).length > 2) throw new Error(`${setting} (${pattern}) contains ${NAMESPACE_PLACEHOLDER} more than once. ${NAMESPACE_RULE}.`);
  if (!name.includes(NAMESPACE_PLACEHOLDER)) throw new Error(`${setting} (${pattern}) has ${NAMESPACE_PLACEHOLDER} in a directory name. ${NAMESPACE_RULE}.`);
  if (name.includes(LOCALE_PLACEHOLDER)) throw new Error(`${setting} (${pattern}) has ${LOCALE_PLACEHOLDER} and ${NAMESPACE_PLACEHOLDER} in one file name, which is not supported yet. ${NAMESPACE_RULE}.`);
  if (basename(name, extname(name)) !== NAMESPACE_PLACEHOLDER) throw new Error(`${setting} (${pattern}) has ${NAMESPACE_PLACEHOLDER} as part of the file name ${name}. ${NAMESPACE_RULE}.`);
  // A directory name with more than [locale] in it ([locale].lproj,
  // values-[locale]).
  const parent = segments[segments.length - 2] ?? "";
  if (parent !== LOCALE_PLACEHOLDER && parent.includes(LOCALE_PLACEHOLDER)) {
    const hint = parent === LPROJ_DIRECTORY ? ` For Apple .strings, give each table a config of its own, as in "files": "MyApp/${LPROJ_DIRECTORY}/Localizable.strings".`
      : parent === VALUES_DIRECTORY ? ` For Android, give each resource file a config of its own, as in "files": ${ANDROID_EXAMPLE}.` : "";
    throw new Error(`${setting} (${pattern}) has ${NAMESPACE_PLACEHOLDER} inside the directory ${parent}, but several files per locale need ${LOCALE_PLACEHOLDER} as the whole directory name, as in ${NAMESPACE_FORM}.${hint}`);
  }
  if (parent !== LOCALE_PLACEHOLDER) throw new Error(`${setting} (${pattern}) does not have ${NAMESPACE_PLACEHOLDER} directly inside the ${LOCALE_PLACEHOLDER} directory. ${NAMESPACE_RULE}.`);
  return true;
}

// Refuses [namespace] in a path setting as it was written (`setting` names
// it: "source", --lock-file) when "files" has none: it only applies with
// several files per locale. Throws a one-line error.
export function checkNamespaceToken(setting, value) {
  if (typeof value !== "string" || !value.includes(NAMESPACE_PLACEHOLDER)) return;
  throw new Error(`${setting} (${value}) contains ${NAMESPACE_PLACEHOLDER}, which only applies with several files per locale: then "files" has ${NAMESPACE_PLACEHOLDER} as the file name, as in ${NAMESPACE_FORM}.`);
}

// Validates a "files" pattern and returns its parts. Throws a one-line error.
// With [locale] in the file name: { dir, prefix, suffix }. With [locale] as
// a directory name: { dir, prefix, suffix, rest }, where `dir` holds the
// locale directories, `prefix` and `suffix` are the fixed text around the
// locale in their names ("" and ".lproj" for "[locale].lproj", "" and ""
// otherwise) and `rest` lists the path segments from a locale directory down
// to the catalog file (["common.json"]).
export function parsePattern(pattern) {
  if (typeof pattern !== "string" || !pattern) throw new Error('"files" must be a path with one [locale] placeholder, for example "lib/l10n/app_[locale].arb".');
  const name = basename(pattern);
  const count = pattern.split(LOCALE_PLACEHOLDER).length - 1;
  if (count === 0) throw new Error(`"files" (${pattern}) needs a ${LOCALE_PLACEHOLDER} placeholder in the file name or as a directory name, ${PATTERN_EXAMPLES}.`);
  const inName = name.split(LOCALE_PLACEHOLDER).length - 1;
  if (inName && inName < count) {
    throw new Error(`"files" (${pattern}) has ${LOCALE_PLACEHOLDER} in a directory name and in the file name. Use it once, in one of the two, ${PATTERN_EXAMPLES}.`);
  }
  if (count > 1) throw new Error(`"files" (${pattern}) must contain ${LOCALE_PLACEHOLDER} exactly once: in the file name or as one directory name, ${PATTERN_EXAMPLES}.`);
  if (!inName) return localeDirectoryPattern(pattern, name);
  const at = name.indexOf(LOCALE_PLACEHOLDER);
  const suffix = name.slice(at + LOCALE_PLACEHOLDER.length);
  if (!suffix.startsWith(".") && !extname(suffix)) {
    throw new Error(`"files" (${pattern}) must end with a file extension after ${LOCALE_PLACEHOLDER}.`);
  }
  if (formatForFile(pattern).name === "android") throw androidPatternError(pattern);
  return { dir: dirname(pattern), prefix: name.slice(0, at), suffix };
}

// Xcode's directory of one locale's resources.
const LPROJ_DIRECTORY = `${LOCALE_PLACEHOLDER}.lproj`;
// Android's: values-de, values-pt-rBR, values-b+sr+Latn (see
// ./formats/android-locale.mjs).
export const ANDROID_PREFIX = "values-";
const VALUES_DIRECTORY = `${ANDROID_PREFIX}${LOCALE_PLACEHOLDER}`;
const ANDROID_EXAMPLE = `"app/src/main/res/${VALUES_DIRECTORY}/strings.xml"`;

// An .xml file is read as Android string resources, which only live in
// values-<qualifier> directories.
function androidPatternError(pattern) {
  return new Error(`"files" (${pattern}) names .xml files, which autoglot reads as Android string resources: those are in ${VALUES_DIRECTORY} directories, as in ${ANDROID_EXAMPLE}.`);
}

// One directory per locale: [locale] is a whole directory name, and the rest
// of the pattern is the fixed path of the catalog file inside it. Two
// directory names have more than the locale in them: Xcode's
// "[locale].lproj", for Apple .strings files, and Android's
// "values-[locale]", for Android string resources (.xml). Anything else
// around the locale is refused: a locale directory of another tool is not
// just a locale code with fixed text around it.
function localeDirectoryPattern(pattern, name) {
  const rest = [name];
  let at = dirname(pattern);
  while (!basename(at).includes(LOCALE_PLACEHOLDER)) {
    if (dirname(at) === at) break;
    rest.unshift(basename(at));
    at = dirname(at);
  }
  if (basename(at) !== LOCALE_PLACEHOLDER) {
    // An unsupported extension is the more useful error.
    const affix = basename(at);
    const format = affix === LPROJ_DIRECTORY || affix === VALUES_DIRECTORY ? formatForFile(pattern) : null;
    if (affix === LPROJ_DIRECTORY && format?.name === "strings") return { dir: dirname(at), prefix: "", suffix: ".lproj", rest };
    if (affix === VALUES_DIRECTORY && format?.name === "android") {
      // aapt2 reads the files directly in a values directory.
      if (rest.length !== 1) throw new Error(`"files" (${pattern}) has directories inside ${VALUES_DIRECTORY}. Android reads resource files directly in it, as in ${ANDROID_EXAMPLE}.`);
      if (name.toLowerCase() === "donottranslate.xml") {
        throw new Error(`"files" (${pattern}) names donottranslate.xml, where Android projects keep the strings that are never translated. Name the file of strings to translate, as in ${ANDROID_EXAMPLE}.`);
      }
      return { dir: dirname(at), prefix: ANDROID_PREFIX, suffix: "", rest };
    }
    throw new Error(`"files" (${pattern}) has ${LOCALE_PLACEHOLDER} inside the directory name ${affix}. As a directory, ${LOCALE_PLACEHOLDER} must be the whole name, as in "locales/${LOCALE_PLACEHOLDER}/common.json", except for Apple .strings files in "${LPROJ_DIRECTORY}" directories, as in "MyApp/${LPROJ_DIRECTORY}/Localizable.strings", and Android string resources in "${VALUES_DIRECTORY}" directories, as in ${ANDROID_EXAMPLE}.`);
  }
  if (formatForFile(pattern).name === "android") throw androidPatternError(pattern);
  return { dir: dirname(at), prefix: "", suffix: "", rest };
}

// The source a "files" pattern names when "source" is not set: the
// pattern with "en" for [locale], or for Android the default resources in
// values/ (values-en/ is a translation into English, not the source).
export function defaultSource(files, pattern) {
  return pattern.rest && pattern.prefix === ANDROID_PREFIX ? join(pattern.dir, "values", ...pattern.rest) : files.replace(LOCALE_PLACEHOLDER, "en");
}

/**
 * @param {{ source: string, messagesDir: string, files?: string|null, locales?: string[]|null }} paths from resolvePaths()
 */
export function catalogLayout(paths) {
  return paths.namespaced ? namespaceLayout(paths) : fileLayout(paths);
}

// The first two names that differ only in letter case (Common and common), or
// null. Two such namespaces are one file on most file systems.
export function caseTwins(names) {
  for (const [index, name] of names.entries()) {
    const twin = names.slice(index + 1).find((other) => other.toLowerCase() === name.toLowerCase());
    if (twin) return [name, twin];
  }
  return null;
}

// Several files per locale: "files" is <dir>/[locale]/[namespace]<ext>.
// Every file <name><ext> directly in the source locale's directory is a
// namespace, and each namespace is translated as a catalog of its own: the
// fileLayout() of <dir>/[locale]/<name><ext>, with the lock file "lockFile"
// names for it (translate.<name>.lock). So every rule of one directory per
// locale applies to each namespace, and its lock file is the one a run of
// that namespace on its own writes. What is decided for a locale directory
// as a whole (is it a target, which spelling a new one gets) is decided here.
function namespaceLayout({ source, messagesDir: dir, files, lockFile, locales = null }) {
  const format = formatForFile(files);
  const ext = extname(files);
  const sourceDir = dirname(source);
  const sourceName = basename(sourceDir);
  const listed = locales ? (locale) => locales.some((entry) => sameLocale(entry, locale)) : null;
  const named = (ns) => `${ns}${ext}`;
  const sourceFor = (ns) => join(sourceDir, named(ns));
  // A function, so a "$" in a namespace is not read as a pattern.
  const lockFor = (ns) => join(dirname(lockFile), basename(lockFile).replace(NAMESPACE_PLACEHOLDER, () => ns));
  const kind = (path) => {
    try {
      const entry = statSync(path, { throwIfNoEntry: false });
      return entry?.isDirectory() ? "directory" : entry?.isFile() ? "file" : entry ? "other" : null;
    } catch {
      return null;
    }
  };
  const list = (path) => (kind(path) === "directory" ? readdirSync(path).sort() : []);
  // Files in a locale directory that are named like a catalog but are not
  // one: missing keys written by i18next-fs-backend (addPath
  // <ns>.missing.json) and the previous catalog kept by i18next-parser
  // (createOldCatalogs, <ns>_old.json).
  const artifact = (stem, names) => stem.endsWith(".missing") || (stem.endsWith("_old") && names.includes(named(stem.slice(0, -"_old".length))));
  // The spelling a new locale directory gets: pt-BR for JSON and YAML,
  // pt_BR for ARB and .properties, as for one directory per locale.
  const { spell } = fileLayout({ source: join(sourceDir, named("_")), messagesDir: dir, files: join(dir, LOCALE_PLACEHOLDER, named("_")), pattern: { dir, prefix: "", suffix: "", rest: [named("_")] } });

  let found = null;
  // The namespaces of the source locale's directory, sorted, and what is
  // left out there: dotfiles, files with another extension and the files
  // of i18next tools above (`excluded`), and directories (`nested`, not
  // translated). Throws a one-line error for two namespaces whose names
  // differ only in letter case: on most file systems they are one file.
  function discover() {
    if (found) return found;
    const names = list(sourceDir);
    const namespaces = [];
    const excluded = [];
    const nested = [];
    for (const name of names) {
      const path = join(sourceDir, name);
      const type = kind(path);
      const stem = name.slice(0, name.length - ext.length);
      if (name.startsWith(".")) excluded.push(path);
      else if (type === "directory") nested.push(path);
      else if (type !== "file" || !name.endsWith(ext) || !stem || artifact(stem, names) || stem.includes(LOCALE_PLACEHOLDER) || stem.includes(NAMESPACE_PLACEHOLDER)) excluded.push(path);
      else namespaces.push(stem);
    }
    const twins = caseTwins(namespaces);
    if (twins) throw new Error(`${sourceFor(twins[0])} and ${sourceFor(twins[1])} are two namespaces whose names differ only in letter case. Keep one of them.`);
    found = { exists: kind(sourceDir) === "directory", namespaces, excluded, nested };
    return found;
  }
  // The directories next to the source locale's that can be targets: named
  // like a locale (with "locales", listed there), not the source locale's.
  const localeDirectories = () => list(dir).filter((name) => !sameLocale(name, sourceName) &&
    (listed ? listed(name) : isLocaleName(name)) && kind(join(dir, name)) === "directory");
  const holdsNamespace = (name) => discover().namespaces.some((ns) => kind(join(dir, name, named(ns))) !== null);
  // Two spellings of one locale (pt_BR/ and pt-BR/) that both hold a
  // namespace file cannot both be its directory. Refuse to pick.
  const twoSpellings = (names) => {
    for (const [index, name] of names.entries()) {
      const twin = names.slice(index + 1).find((other) => sameLocale(other, name));
      if (twin) throw new Error(`${join(dir, name)} and ${join(dir, twin)} are two directories for the same locale. Keep one of them.`);
    }
  };
  // The directory a locale given by a person stands for (--locales, add,
  // init, "locales"): the one that holds a namespace file, or the only
  // directory of that locale, or for a new one the spelling above. Every
  // namespace of the locale goes into that one directory.
  function directoryName(locale) {
    const entries = list(dir).filter((name) => sameLocale(name, locale) && kind(join(dir, name)) === "directory");
    const holders = entries.filter(holdsNamespace);
    twoSpellings(holders);
    if (holders.length) return holders[0];
    return entries.length === 1 ? entries[0] : spell(locale);
  }
  // Whether the namespace file at `path` is a translation of the namespace's
  // source, by the rule for any file found by name (isForeignTarget): "yes",
  // "foreign", or null for a file that is not there or cannot be read, which
  // proves nothing.
  const judge = ({ source, lock }, path, locale) => {
    if (!source || kind(path) !== "file") return null;
    try {
      return isForeignTarget({ format, locale, target: readCatalog(format, path, { locale }), source, lock }) ? "foreign" : "yes";
    } catch {
      return null;
    }
  };
  const translates = (catalog, path, locale) => judge(catalog, path, locale) === "yes";
  // Each namespace with its source (what readCatalog returns, or null when
  // it cannot be read) and its lock (empty when there is none or it cannot
  // be read). Never throws: the run reports what cannot be read.
  function readCatalogs(namespaces = discover().namespaces) {
    return namespaces.map((name) => {
      let source = null;
      let lock = { hashes: {} };
      try {
        source = readCatalog(format, sourceFor(name), { locale: sourceLocale });
      } catch { /* the run reports it */ }
      try {
        if (existsSync(lockFor(name))) lock = parseLockYaml(readFileSync(lockFor(name), "utf8"));
      } catch { /* the run reports it */ }
      return { name, source, lock };
    });
  }
  // The locale directories that are targets, and the files in them that no
  // namespace has. A directory is a target when one of its namespace files
  // is a translation of that namespace's source, or when a namespace's lock
  // records translations for its locale. A namespace file it lacks is then
  // created by the run. A directory that holds only files that are not
  // translations (or none at all) is not a target, and nothing is created
  // in it. `catalogs` is what readCatalogs() returns. Throws a one-line
  // error for two spellings of one locale.
  function survey(catalogs) {
    const candidates = localeDirectories();
    twoSpellings(candidates.filter(holdsNamespace));
    // A lock records a locale under the spelling of its directory; another
    // spelling counts when it is the only directory of that locale.
    const recorded = (name, lock) => Object.keys(lock.localeHashes ?? {}).some((locale) => locale === name ||
      (sameLocale(locale, name) && candidates.filter((other) => sameLocale(other, name)).length === 1));
    const targets = candidates.filter((name) => catalogs.some((catalog) => recorded(name, catalog.lock) ||
      translates(catalog, join(dir, name, named(catalog.name)), name)));
    const namespaceFiles = new Set(discover().namespaces.map(named));
    const orphans = targets.flatMap((name) => {
      const names = list(join(dir, name));
      return names.filter((entry) => !entry.startsWith(".") && entry.endsWith(ext) && entry.length > ext.length && !namespaceFiles.has(entry) &&
        !artifact(entry.slice(0, -ext.length), names) && kind(join(dir, name, entry)) === "file").map((entry) => join(dir, name, entry));
    });
    // Namespace files that are not translations of their namespace (without
    // "locales"): skipped by the run with a warning, never written.
    const foreign = listed ? [] : candidates.flatMap((name) => catalogs.filter((catalog) => !recorded(name, catalog.lock) &&
      judge(catalog, join(dir, name, named(catalog.name)), name) === "foreign").map((catalog) => ({ locale: name, ns: catalog.name, path: join(dir, name, named(catalog.name)) })));
    return { targets, orphans, foreign };
  }
  // The namespace files that are target catalogs: in a locale directory
  // other than the source's, named after a namespace, and a translation of
  // it (with "locales", every listed one). With `real`, only real
  // directories and files, which git can stage: no symbolic links.
  function catalogFiles(catalogs, { real = false } = {}) {
    const is = (path, type) => {
      if (!real) return kind(path) === type;
      try {
        const entry = lstatSync(path, { throwIfNoEntry: false });
        return type === "directory" ? entry?.isDirectory() === true : entry?.isFile() === true;
      } catch {
        return false;
      }
    };
    return localeDirectories().filter((name) => is(join(dir, name), "directory")).flatMap((name) => catalogs
      .filter((catalog) => is(join(dir, name, named(catalog.name)), "file") && (listed !== null || translates(catalog, join(dir, name, named(catalog.name)), name)))
      .map((catalog) => join(dir, name, named(catalog.name))));
  }
  // Lock files named like a namespace's that belong to no namespace of the
  // source (translate.legacy.lock after en/legacy.json was removed), as
  // [{ path, ns }]. Only files that are lock files: with "[namespace].json"
  // as the name, package.json is not one.
  function orphanLocks() {
    const [prefix, suffix] = basename(lockFile).split(NAMESPACE_PLACEHOLDER);
    const { namespaces } = discover();
    const isLock = (path) => {
      try {
        return /^version:\s*1\b/m.test(readFileSync(path, "utf8"));
      } catch {
        return false;
      }
    };
    return list(dirname(lockFile)).filter((name) => name.length > prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix))
      .map((name) => ({ path: join(dirname(lockFile), name), ns: name.slice(prefix.length, name.length - suffix.length) }))
      .filter(({ ns, path }) => !namespaces.includes(ns) && isLock(path));
  }
  // The source's locale, as for one directory per locale.
  const sourceLocale = isLocaleName(sourceName) ? sourceName : null;
  return {
    namespaced: true,
    format,
    legacyJson: false,
    unknownExtension: false,
    allowlist: listed,
    localeDirs: true,
    dir,
    sourceDir,
    ext,
    // For messages: "[locale]/[namespace].json", and the path of that form
    // for a locale.
    pattern: join(LOCALE_PLACEHOLDER, named(NAMESPACE_PLACEHOLDER)),
    pathFor: (locale) => join(dir, locale, named(NAMESPACE_PLACEHOLDER)),
    lockPattern: lockFile,
    sourceLocale,
    spell,
    resolveName: directoryName,
    isSource: (locale) => sameLocale(locale, sourceName),
    sourceFor,
    lockFor,
    discover,
    readCatalogs,
    survey,
    catalogFiles,
    orphanLocks,
    // The catalog of one namespace. `targets` (from survey()) are the
    // locale directories that are targets whether they hold its file yet or
    // not; with "locales" the list decides, as for one directory per locale.
    layoutFor: (ns, targets = null) => fileLayout({
      source: sourceFor(ns), messagesDir: dir, files: join(dir, LOCALE_PLACEHOLDER, named(ns)), locales,
      pattern: { dir, prefix: "", suffix: "", rest: [named(ns)] },
      extraNames: targets && !listed ? () => targets : null,
      directoryName,
    }),
  };
}

// One file per locale. `pattern`, `extraNames` and `directoryName` are given
// only by namespaceLayout(), for the catalog of one namespace: the parsed
// pattern, the locale directories that are targets whether they hold its
// file yet or not, and the directory a locale given by a person stands for.
function fileLayout({ source, messagesDir, files = null, locales = null, pattern = null, extraNames = null, directoryName = null }) {
  // Without a pattern, a source file with any other name is JSON, as it
  // always was: locales/en, en.json5, messages.en.
  let format = FORMATS[0];
  let unknownExtension = false;
  try {
    format = formatForFile(files ?? source);
  } catch (error) {
    // Except for catalogs of other tools that JSON.parse may well accept
    // (an .xcstrings String Catalog is JSON), or that a later version may
    // read in their own format: taken for JSON, their keys would be junk.
    if (files || NOT_JSON_SOURCES.includes(extname(source).toLowerCase())) throw error;
    unknownExtension = true;
  }
  // The layout autoglot has always had. Nothing about it may change.
  const legacyJson = !files && format.name === "json";
  const { dir, prefix, suffix, rest = null } = pattern ?? (files
    ? parsePattern(files)
    : { dir: messagesDir, prefix: "", suffix: legacyJson ? ".json" : extname(source) });
  // One directory per locale (public/locales/[locale]/common.json).
  const localeDirs = rest !== null;
  // With one directory per locale, the fixed text around the locale in the
  // directory names: ".lproj" in Xcode's MyApp/de.lproj/. None otherwise.
  const affixed = localeDirs && (prefix !== "" || suffix !== "");
  // Android's values-<qualifier> directories: a locale is named by its BCP 47
  // tag (pt-BR for values-pt-rBR, he for values-iw), and the directory that
  // holds it is found on disk, or named for it (see androidDirectory).
  const android = affixed && format.name === "android";
  // pt-BR and pt_BR (and PT-br) name the same catalog everywhere except in
  // the legacy JSON layout, where names are compared as they always were.
  // For Android also iw and he, or pt-rBR and pt-BR.
  const same = (a, b) => (legacyJson ? a === b : sameLocale(a, b) || (android && sameAndroidLocale(a, b)));
  const listed = locales ? (locale) => locales.some((entry) => same(entry, locale)) : null;
  const localeDirectory = android ? (locale) => androidDirectory(locale) : affixed ? (locale) => `${prefix}${locale}${suffix}` : (locale) => locale;
  // The locale part of a directory name, or null when the name does not have
  // the fixed text around it. For Android, the BCP 47 tag of a qualifier that
  // is a locale and nothing else (values-night, values-de-land: null), and
  // not one of the pseudo-locales the build generates (en-rXA, ar-rXB).
  const localePart = android
    ? (name) => {
      const locale = name.startsWith(prefix) ? qualifierLocale(name.slice(prefix.length)) : null;
      return locale === null || /-X[AB]$/.test(locale) ? null : locale;
    }
    : affixed
      ? (name) => (name.length > prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix) ? name.slice(prefix.length, name.length - suffix.length) : null)
      : (name) => name;
  // Xcode's Base.lproj holds the base localization, which is never a target.
  if (affixed && !android && locales?.some((entry) => entry.toLowerCase() === "base")) {
    throw new Error(`"locales" lists Base, but ${localeDirectory("Base")} is Xcode's base localization, never a target. Remove it from "locales"; to translate from it, set "source" to its file.`);
  }
  // A new file also gets the usual letter case: fr-ca becomes fr_CA or fr-CA,
  // zh-hans-cn becomes zh_Hans_CN. Existing files keep their own spelling.
  const cased = (locale) => locale.split(/([-_])/).map((part, index) => (index === 0 ? part.toLowerCase()
    : /^[A-Za-z]{4}$/.test(part) ? part[0].toUpperCase() + part.slice(1).toLowerCase()
      : /^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : part)).join("");
  // A new locale directory of JSON catalogs is spelled as i18next and
  // next-i18next spell it (pt-BR). A JSON file name keeps the given separator.
  // Xcode names .lproj directories with a hyphen (pt-BR.lproj, zh-Hans.lproj).
  // An Android locale is named by its BCP 47 tag (pt-BR, also for pt_br or
  // the qualifier pt-rBR); its directory's spelling is androidDirectory's
  // business.
  const spell = (locale) => (legacyJson ? locale
    : android ? canonicalLocale(locale) ?? qualifierLocale(locale) ?? locale
      : format.name === "arb" || format.name === "properties" ? cased(locale).replaceAll("-", "_")
        : format.name === "yaml" || format.name === "strings" || (localeDirs && format.name === "json") ? cased(locale).replaceAll("_", "-") : cased(locale));
  const pathFor = localeDirs
    ? (locale) => join(dir, localeDirectory(locale), ...rest)
    : (locale) => join(dir, `${prefix}${locale}${suffix}`);
  // Whether a catalog file is there. A locale directory that holds no such
  // file (or a file where a directory should be) is not a catalog.
  const present = (path) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      if (error.code === "ENOTDIR") return false;
      throw error;
    }
  };
  const isDirectory = (path) => {
    try {
      return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
    } catch {
      return false;
    }
  };
  const localeOf = (name) => {
    if (name.length < prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return null;
    const locale = android ? localePart(name) : name.slice(prefix.length, name.length - suffix.length);
    if (locale === null) return null;
    if (listed) return listed(locale) ? locale : null;
    return legacyJson || isLocaleName(locale) ? locale : null;
  };
  // Android: the values-<qualifier> directories of a locale. Two of them that
  // both hold the catalog file (values-iw and values-he, values-pt-rBR and
  // values-b+pt+BR) cannot both be its directory: refuse to pick.
  const androidEntries = (locale) => {
    let entries = [];
    try {
      entries = existsSync(dir) ? readdirSync(dir).filter((name) => {
        const part = localePart(name);
        return part !== null && sameAndroidLocale(part, locale);
      }).sort() : [];
    } catch { /* not a directory: nothing is there */ }
    const holders = entries.filter((name) => present(join(dir, name, ...rest)));
    if (holders.length > 1) throw new Error(`${join(dir, holders[0], ...rest)} and ${join(dir, holders[1], ...rest)} are two files for the same locale (${canonicalLocale(locale) ?? locale}). Keep one of them.`);
    return { entries, holders };
  };
  // The directory of an Android locale: the one that holds the catalog file,
  // else the only directory of that locale, else a new one named the way
  // Android names it (values-pt-rBR, values-b+sr+Latn, values-iw for he).
  const androidDirectory = (locale) => {
    if (locale === LOCALE_PLACEHOLDER) return `${prefix}${locale}`;
    const { entries, holders } = androidEntries(locale);
    if (holders.length) return holders[0];
    const directories = entries.filter((name) => isDirectory(join(dir, name)));
    return directories.length === 1 ? directories[0] : `${prefix}${localeQualifier(locale) ?? locale}`;
  };
  const sourceLocaleOf = (name) => {
    if (name.length <= prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return null;
    const locale = name.slice(prefix.length, name.length - suffix.length);
    return isLocaleName(locale) ? locale : null;
  };
  // Two files for one locale (app_pt_BR.arb and app_pt-BR.arb, or
  // pt_BR/common.json and pt-BR/common.json) cannot both be the catalog.
  // Refuse to pick.
  const unique = (found) => {
    if (legacyJson) return found;
    for (const [index, locale] of found.entries()) {
      const twin = found.slice(index + 1).find((other) => sameLocale(other, locale));
      if (twin && android) androidEntries(locale);
      if (twin) throw new Error(`${pathFor(locale)} and ${pathFor(twin)} are two files for the same locale. Keep one of them.`);
    }
    return found;
  };
  // With one directory per locale, a directory is a catalog when its name is
  // a locale and it holds the catalog file; other directories are not read.
  const onDisk = () => unique(!existsSync(dir) ? []
    // Android: each directory on its own, as two can hold one locale.
    : android ? readdirSync(dir).filter((name) => localeOf(name) !== null && present(join(dir, name, ...rest))).map(localeOf)
      : readdirSync(dir).map(localeOf).filter((locale) => locale !== null && (!localeDirs || present(pathFor(locale)))));
  // In directory order, as the file system returns them. With a "locales"
  // list, exactly the listed locales, whether their files exist yet or not.
  const names = () => {
    const found = onDisk();
    if (!listed) return extraNames ? [...new Set([...found, ...extraNames()])] : found;
    // ["de", "DE"] or ["pt-BR", "pt_BR"] is one locale, not two.
    const missing = locales.filter((entry, index) => !found.some((locale) => same(locale, entry)) &&
      !locales.slice(0, index).some((earlier) => same(earlier, entry)))
      .map((entry) => (legacyJson ? entry : localeDirs ? resolveName(entry) : spell(entry)));
    return [...new Set([...found, ...missing])];
  };
  // The catalog name a locale given by a person stands for: the spelling of
  // its existing file, or for a new file the spelling the format's tools use.
  // With one directory per locale, an existing directory of that locale
  // without the catalog file (one that holds other files) keeps its spelling.
  const resolveName = (locale) => {
    if (legacyJson) return locale;
    if (android) {
      const name = spell(locale);
      // en-XA and ar-XB are the pseudo-locales the build generates.
      if (/-X[AB]$/i.test(name)) throw new Error(`${name} is a pseudo-locale, which the Android build generates (values-en-rXA, values-ar-rXB); it is never a target.`);
      androidEntries(locale);
      return name;
    }
    if (!existsSync(dir)) return spell(locale);
    if (localeDirs) {
      if (directoryName) return directoryName(locale);
      const entries = readdirSync(dir).map(localePart).filter((name) => name !== null && sameLocale(name, locale));
      const catalogs = unique(entries.filter((name) => present(pathFor(name))));
      if (catalogs.length) return catalogs[0];
      const directories = entries.filter((name) => isDirectory(join(dir, localeDirectory(name))));
      return directories.length === 1 ? directories[0] : spell(locale);
    }
    const candidates = unique(readdirSync(dir).map((name) => {
      if (name.length <= prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return null;
      return name.slice(prefix.length, name.length - suffix.length);
    }).filter((name) => name !== null && sameLocale(name, locale)));
    return candidates[0] ?? spell(locale);
  };
  // With one directory per locale: the locale of a path that ends like a
  // catalog of the pattern (".../en/common.json" and ".../en.lproj/x.strings"
  // give "en"), or null. A source file kept outside the pattern
  // (shared/locales/en/common.json) still names its locale this way, as a
  // file name does in the other layouts.
  const directoryOf = (path) => {
    const tail = [];
    for (let at = path, index = 0; index <= rest.length; index++, at = dirname(at)) tail.unshift(basename(at));
    return rest.every((part, index) => tail[index + 1] === part) ? localePart(tail[0]) : null;
  };
  // It names the source locale when the source file is in the pattern, or
  // when that locale has a directory next to the targets (the copy that
  // isSource() protects). A source in an unrelated folder whose name happens
  // to be a language code (src/common.json: Sardinian) names none.
  const sourceDirectoryLocale = () => {
    const name = directoryOf(source);
    if (name === null || !isLocaleName(name)) return null;
    if (pathFor(name).toLowerCase() === source.toLowerCase()) return name;
    try {
      return existsSync(dir) && readdirSync(dir).some((entry) => localePart(entry) !== null && sameLocale(localePart(entry), name) && isDirectory(join(dir, entry))) ? name : null;
    } catch {
      return null;
    }
  };
  // Android's default resources (values/) name no locale: the source file
  // can (<resources tools:locale="en">). Read once, when first asked.
  let fileLocale;
  const sourceFileLocale = () => {
    if (fileLocale === undefined) {
      try {
        fileLocale = format.sourceLocale(readCatalog(format, source, {}).meta);
      } catch {
        fileLocale = null;
      }
    }
    return fileLocale;
  };
  const sourceLocale = legacyJson ? basename(source, ".json") : localeDirs ? sourceDirectoryLocale() : sourceLocaleOf(basename(source));
  return {
    format,
    legacyJson,
    // True when the source file's extension names no format and JSON is assumed.
    unknownExtension,
    // The "locales" list of the config, or null when catalogs are discovered.
    allowlist: listed,
    // The spelling this format's tools expect in a file name: Flutter and
    // Java write pt_BR, Rails writes pt-BR. JSON names are left as given,
    // except for a new locale directory, which gets pt-BR.
    spell,
    resolveName,
    dir,
    // The fixed text around the locale in a file name (app_[locale].arb), or
    // with one directory per locale in a directory name ([locale].lproj).
    prefix,
    suffix,
    // True with one directory per locale; then `rest` is the path segments
    // from a locale directory to its catalog file (["common.json"]).
    localeDirs,
    rest,
    // For messages: "app_[locale].arb", "[locale]/common.json" or
    // "[locale].lproj/Localizable.strings".
    pattern: localeDirs ? join(localeDirectory(LOCALE_PLACEHOLDER), ...rest) : `${prefix}${LOCALE_PLACEHOLDER}${suffix}`,
    // The source's own locale never depends on the "locales" list of targets.
    // For Android, the source file's tools:locale when its directory names
    // none.
    get sourceLocale() {
      return android && sourceLocale === null ? sourceFileLocale() : sourceLocale;
    },
    pathFor,
    // Whether the catalog of `locale` is the source file. With the file name
    // pattern, by file name, as always. With one directory per locale, by
    // path, or when the source file ends in the same locale directory and
    // file name (shared/locales/en/common.json is the source for
    // locales/en/common.json), the directory form of the same rule. For
    // Android also the directory of the language values/ is written in
    // (values-en/ next to values/ with tools:locale="en").
    isSource: (locale, sourcePath) => (localeDirs
      ? pathFor(locale).toLowerCase() === sourcePath.toLowerCase() || (directoryOf(sourcePath) !== null && same(directoryOf(sourcePath), locale)) ||
        (android && sourceLocale === null && sourceFileLocale() !== null && same(sourceFileLocale(), locale))
      : basename(pathFor(locale)) === basename(sourcePath)),
    // With one directory per locale: why the catalog of `locale` cannot be
    // written, as { path, reason }, or null. The reason is "file" (a file
    // named de where the directory de/ belongs), "link" (a symbolic link
    // there to something that does not exist) or "directory" (a directory
    // where the catalog file belongs). A catalog file that is a link is
    // written through the link, as in the other layouts.
    blockedPath: (locale) => {
      if (!localeDirs) return null;
      try {
        for (let index = 0; index <= rest.length; index++) {
          const path = join(dir, localeDirectory(locale), ...rest.slice(0, index));
          const entry = lstatSync(path, { throwIfNoEntry: false });
          if (!entry) return null;
          const target = entry.isSymbolicLink() ? statSync(path, { throwIfNoEntry: false }) : entry;
          if (index === rest.length) return target?.isDirectory() ? { path, reason: "directory" } : null;
          if (!target) return { path, reason: "link" };
          if (!target.isDirectory()) return { path, reason: "file" };
        }
      } catch {
        return null;
      }
      return null;
    },
    localeOf,
    names,
    list: () => names().sort(),
  };
}
