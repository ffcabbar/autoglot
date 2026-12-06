// Where a project's catalog files are and what they are called. Everything
// that lists catalogs (translate, --check, --dry-run, --locales, add, doctor,
// init and the Action's staging step) goes through catalogLayout().
//
// One file per locale, all in one directory:
//   default        <messagesDir>/<locale><extension of the source file>
//   with "files"   the pattern's directory, with [locale] in the file name,
//                  for example lib/l10n/app_[locale].arb
// The format comes from the extension (see ./formats/index.mjs).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { flatten, parseLockYaml } from "./helpers.mjs";
import { FORMATS, formatForFile, readCatalog } from "./formats/index.mjs";
import { sameLocale } from "./formats/shared.mjs";

export const LOCALE_PLACEHOLDER = "[locale]";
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
      if (basename(layout.pathFor(locale)) === basename(sourcePath)) return false;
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

// What `init` and `doctor` say about them.
export function adoptHint(locales) {
  return `${locales.length} target ${locales.length === 1 ? "catalog already holds" : "catalogs already hold"} translations (${locales.join(", ")}) and the lock file records none of them, so the first run would translate every key again and overwrite them. Run \`npx autoglot --adopt\` first to record them as current.`;
}

// Validates a "files" pattern and returns its parts. Throws a one-line error.
export function parsePattern(pattern) {
  if (typeof pattern !== "string" || !pattern) throw new Error('"files" must be a path with one [locale] placeholder, for example "lib/l10n/app_[locale].arb".');
  const name = basename(pattern);
  const count = pattern.split(LOCALE_PLACEHOLDER).length - 1;
  if (count === 0) throw new Error(`"files" (${pattern}) needs a ${LOCALE_PLACEHOLDER} placeholder in the file name, for example "lib/l10n/app_[locale].arb".`);
  if (!name.includes(LOCALE_PLACEHOLDER)) {
    throw new Error(`"files" (${pattern}) has ${LOCALE_PLACEHOLDER} in a directory name. One directory per locale is not supported yet: ${LOCALE_PLACEHOLDER} must be in the file name.`);
  }
  if (count > 1) throw new Error(`"files" (${pattern}) must contain ${LOCALE_PLACEHOLDER} exactly once, in the file name.`);
  const at = name.indexOf(LOCALE_PLACEHOLDER);
  const suffix = name.slice(at + LOCALE_PLACEHOLDER.length);
  if (!suffix.startsWith(".") && !extname(suffix)) {
    throw new Error(`"files" (${pattern}) must end with a file extension after ${LOCALE_PLACEHOLDER}.`);
  }
  formatForFile(pattern);
  return { dir: dirname(pattern), prefix: name.slice(0, at), suffix };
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
  // A new file also gets the usual letter case: fr-ca becomes fr_CA or fr-CA,
  // zh-hans-cn becomes zh_Hans_CN. Existing files keep their own spelling.
  const cased = (locale) => locale.split(/([-_])/).map((part, index) => (index === 0 ? part.toLowerCase()
    : /^[A-Za-z]{4}$/.test(part) ? part[0].toUpperCase() + part.slice(1).toLowerCase()
      : /^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : part)).join("");
  const spell = (locale) => (legacyJson ? locale
    : format.name === "arb" || format.name === "properties" ? cased(locale).replaceAll("-", "_")
      : format.name === "yaml" ? cased(locale).replaceAll("_", "-") : cased(locale));
  const { dir, prefix, suffix } = files
    ? parsePattern(files)
    : { dir: messagesDir, prefix: "", suffix: legacyJson ? ".json" : extname(source) };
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
  // Two files for one locale (app_pt_BR.arb and app_pt-BR.arb) cannot both
  // be the catalog. Refuse to pick.
  const unique = (found) => {
    if (legacyJson) return found;
    for (const [index, locale] of found.entries()) {
      const twin = found.slice(index + 1).find((other) => sameLocale(other, locale));
      if (twin) throw new Error(`${join(dir, `${prefix}${locale}${suffix}`)} and ${join(dir, `${prefix}${twin}${suffix}`)} are two files for the same locale. Keep one of them.`);
    }
    return found;
  };
  const onDisk = () => unique(existsSync(dir) ? readdirSync(dir).map(localeOf).filter((locale) => locale !== null) : []);
  // In directory order, as the file system returns them. With a "locales"
  // list, exactly the listed locales, whether their files exist yet or not.
  const names = () => {
    const found = onDisk();
    if (!listed) return found;
    // ["de", "DE"] or ["pt-BR", "pt_BR"] is one locale, not two.
    const missing = locales.filter((entry, index) => !found.some((locale) => same(locale, entry)) &&
      !locales.slice(0, index).some((earlier) => same(earlier, entry))).map((entry) => (legacyJson ? entry : spell(entry)));
    return [...new Set([...found, ...missing])];
  };
  // The catalog name a locale given by a person stands for: the spelling of
  // its existing file, or for a new file the spelling the format's tools use.
  const resolveName = (locale) => {
    if (legacyJson) return locale;
    if (!existsSync(dir)) return spell(locale);
    const candidates = unique(readdirSync(dir).map((name) => {
      if (name.length <= prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return null;
      return name.slice(prefix.length, name.length - suffix.length);
    }).filter((name) => name !== null && sameLocale(name, locale)));
    return candidates[0] ?? spell(locale);
  };
  return {
    format,
    legacyJson,
    // True when the source file's extension names no format and JSON is assumed.
    unknownExtension,
    // The "locales" list of the config, or null when catalogs are discovered.
    allowlist: listed,
    // The spelling this format's tools expect in a file name: Flutter and
    // Java write pt_BR, Rails writes pt-BR. JSON names are left as given.
    spell,
    resolveName,
    dir,
    prefix,
    suffix,
    // For messages: "app_[locale].arb".
    pattern: `${prefix}${LOCALE_PLACEHOLDER}${suffix}`,
    // The source's own locale never depends on the "locales" list of targets.
    sourceLocale: legacyJson ? basename(source, ".json") : sourceLocaleOf(basename(source)),
    pathFor: (locale) => join(dir, `${prefix}${locale}${suffix}`),
    localeOf,
    names,
    list: () => names().sort(),
  };
}
