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
//                  public/locales/[locale]/common.json
// The format comes from the extension (see ./formats/index.mjs).

import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, extname, join, sep } from "node:path";
import { flatten, parseLockYaml } from "./helpers.mjs";
import { FORMATS, formatForFile, readCatalog } from "./formats/index.mjs";
import { sameLocale } from "./formats/shared.mjs";

export const LOCALE_PLACEHOLDER = "[locale]";
// Reserved for several catalog files per locale (one per namespace), which a
// later version adds. Matched exactly as written, like [locale]: [Namespace]
// or [ns] are ordinary directory or file names.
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

const PATTERN_EXAMPLES = `for example "lib/l10n/app_${LOCALE_PLACEHOLDER}.arb" or "locales/${LOCALE_PLACEHOLDER}/common.json"`;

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
    throw new Error(`"files" (${pattern}) contains a wildcard (${wildcard[0]}). Several files per locale are not supported yet: name one file, with ${LOCALE_PLACEHOLDER} in the file name or as a directory name, ${PATTERN_EXAMPLES}.`);
  }
  const at = segments.findIndex((segment) => segment.includes(LOCALE_PLACEHOLDER));
  if (at !== -1 && segments.slice(at + 1).includes("..")) {
    throw new Error(`"files" (${pattern}) has ".." after ${LOCALE_PLACEHOLDER}. The path from the locale directory to the file must lead down into it, as in "locales/${LOCALE_PLACEHOLDER}/common.json".`);
  }
}

// Refuses [namespace] in a path setting as it was written (`setting` names
// it: "files", --lock-file). This version would take it literally and write
// a file named [namespace].json or translate.[namespace].lock. Throws a
// one-line error.
export function checkNamespaceToken(setting, value) {
  if (typeof value !== "string" || !value.includes(NAMESPACE_PLACEHOLDER)) return;
  throw new Error(`${setting} (${value}) contains ${NAMESPACE_PLACEHOLDER}. Several files per locale (one per namespace) are not supported yet in this version: name one catalog file per locale, as in "locales/${LOCALE_PLACEHOLDER}/common.json", and run autoglot once per namespace, each with its own config file and lock file.`);
}

// Validates a "files" pattern and returns its parts. Throws a one-line error.
// With [locale] in the file name: { dir, prefix, suffix }. With [locale] as
// a directory name: { dir, prefix: "", suffix: "", rest }, where `dir` holds
// the locale directories and `rest` lists the path segments from a locale
// directory down to the catalog file (["common.json"]).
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
  formatForFile(pattern);
  return { dir: dirname(pattern), prefix: name.slice(0, at), suffix };
}

// One directory per locale: [locale] is a whole directory name, and the rest
// of the pattern is the fixed path of the catalog file inside it.
function localeDirectoryPattern(pattern, name) {
  const rest = [name];
  let at = dirname(pattern);
  while (basename(at) !== LOCALE_PLACEHOLDER) {
    if (basename(at).includes(LOCALE_PLACEHOLDER) || dirname(at) === at) {
      throw new Error(`"files" (${pattern}) has ${LOCALE_PLACEHOLDER} inside the directory name ${basename(at)}. As a directory, ${LOCALE_PLACEHOLDER} must be the whole name, as in "locales/${LOCALE_PLACEHOLDER}/common.json".`);
    }
    rest.unshift(basename(at));
    at = dirname(at);
  }
  formatForFile(pattern);
  return { dir: dirname(at), prefix: "", suffix: "", rest };
}

/**
 * @param {{ source: string, messagesDir: string, files?: string|null, locales?: string[]|null }} paths from resolvePaths()
 */
export function catalogLayout({ source, messagesDir, files = null, locales = null }) {
  // Without a pattern, a source file with any other name is JSON, as it
  // always was: locales/en, en.json5, messages.en.
  let format = FORMATS[0];
  let unknownExtension = false;
  try {
    format = formatForFile(files ?? source);
  } catch (error) {
    if (files) throw error;
    unknownExtension = true;
  }
  // The layout autoglot has always had. Nothing about it may change.
  const legacyJson = !files && format.name === "json";
  // pt-BR and pt_BR (and PT-br) name the same catalog everywhere except in
  // the legacy JSON layout, where names are compared as they always were.
  const same = (a, b) => (legacyJson ? a === b : sameLocale(a, b));
  const listed = locales ? (locale) => locales.some((entry) => same(entry, locale)) : null;
  const { dir, prefix, suffix, rest = null } = files
    ? parsePattern(files)
    : { dir: messagesDir, prefix: "", suffix: legacyJson ? ".json" : extname(source) };
  // One directory per locale (public/locales/[locale]/common.json).
  const localeDirs = rest !== null;
  // A new file also gets the usual letter case: fr-ca becomes fr_CA or fr-CA,
  // zh-hans-cn becomes zh_Hans_CN. Existing files keep their own spelling.
  const cased = (locale) => locale.split(/([-_])/).map((part, index) => (index === 0 ? part.toLowerCase()
    : /^[A-Za-z]{4}$/.test(part) ? part[0].toUpperCase() + part.slice(1).toLowerCase()
      : /^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : part)).join("");
  // A new locale directory of JSON catalogs is spelled as i18next and
  // next-i18next spell it (pt-BR). A JSON file name keeps the given separator.
  const spell = (locale) => (legacyJson ? locale
    : format.name === "arb" || format.name === "properties" ? cased(locale).replaceAll("-", "_")
      : format.name === "yaml" || (localeDirs && format.name === "json") ? cased(locale).replaceAll("_", "-") : cased(locale));
  const pathFor = localeDirs
    ? (locale) => join(dir, locale, ...rest)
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
    const locale = name.slice(prefix.length, name.length - suffix.length);
    if (listed) return listed(locale) ? locale : null;
    return legacyJson || isLocaleName(locale) ? locale : null;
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
      if (twin) throw new Error(`${pathFor(locale)} and ${pathFor(twin)} are two files for the same locale. Keep one of them.`);
    }
    return found;
  };
  // With one directory per locale, a directory is a catalog when its name is
  // a locale and it holds the catalog file; other directories are not read.
  const onDisk = () => unique(existsSync(dir)
    ? readdirSync(dir).map(localeOf).filter((locale) => locale !== null && (!localeDirs || present(pathFor(locale))))
    : []);
  // In directory order, as the file system returns them. With a "locales"
  // list, exactly the listed locales, whether their files exist yet or not.
  const names = () => {
    const found = onDisk();
    if (!listed) return found;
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
    if (!existsSync(dir)) return spell(locale);
    if (localeDirs) {
      const entries = readdirSync(dir).filter((name) => sameLocale(name, locale));
      const catalogs = unique(entries.filter((name) => present(pathFor(name))));
      if (catalogs.length) return catalogs[0];
      const directories = entries.filter((name) => isDirectory(join(dir, name)));
      return directories.length === 1 ? directories[0] : spell(locale);
    }
    const candidates = unique(readdirSync(dir).map((name) => {
      if (name.length <= prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return null;
      return name.slice(prefix.length, name.length - suffix.length);
    }).filter((name) => name !== null && sameLocale(name, locale)));
    return candidates[0] ?? spell(locale);
  };
  // With one directory per locale: the directory name of a path that ends
  // like a catalog of the pattern (".../en/common.json" gives "en"), or null.
  // A source file kept outside the pattern (shared/locales/en/common.json)
  // still names its locale this way, as a file name does in the other layouts.
  const directoryOf = (path) => {
    const tail = [];
    for (let at = path, index = 0; index <= rest.length; index++, at = dirname(at)) tail.unshift(basename(at));
    return rest.every((part, index) => tail[index + 1] === part) ? tail[0] : null;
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
      return existsSync(dir) && readdirSync(dir).some((entry) => sameLocale(entry, name) && isDirectory(join(dir, entry))) ? name : null;
    } catch {
      return null;
    }
  };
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
    prefix,
    suffix,
    // True with one directory per locale; then `rest` is the path segments
    // from a locale directory to its catalog file (["common.json"]).
    localeDirs,
    rest,
    // For messages: "app_[locale].arb", or "[locale]/common.json".
    pattern: localeDirs ? join(LOCALE_PLACEHOLDER, ...rest) : `${prefix}${LOCALE_PLACEHOLDER}${suffix}`,
    // The source's own locale never depends on the "locales" list of targets.
    sourceLocale: legacyJson ? basename(source, ".json") : localeDirs ? sourceDirectoryLocale() : sourceLocaleOf(basename(source)),
    pathFor,
    // Whether the catalog of `locale` is the source file. With the file name
    // pattern, by file name, as always. With one directory per locale, by
    // path, or when the source file ends in the same locale directory and
    // file name (shared/locales/en/common.json is the source for
    // locales/en/common.json), the directory form of the same rule.
    isSource: (locale, sourcePath) => (localeDirs
      ? pathFor(locale).toLowerCase() === sourcePath.toLowerCase() || (directoryOf(sourcePath) !== null && sameLocale(directoryOf(sourcePath), locale))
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
          const path = join(dir, locale, ...rest.slice(0, index));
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
