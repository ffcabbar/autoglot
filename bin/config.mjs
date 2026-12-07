// Shared config loading + path resolution used by add / doctor / translate.
//
// Two-axis path resolution:
//   - CLI flags resolve against CWD (POSIX convention).
//   - Config file values resolve against `path.dirname(configPath)` (so a
//     config at apps/mobile/translate.config.json saying "messages/en.json"
//     means apps/mobile/messages/en.json regardless of where you invoke from).
//
// `findConfig(cwd)` walks up from CWD looking for translate.config.json so
// `autoglot doctor` works from any subdirectory of a monorepo.

import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, isAbsolute, dirname, extname, join, basename } from "node:path";
import { LOCALE_PLACEHOLDER, NAMESPACE_PLACEHOLDER, checkNamespacePattern, checkNamespaceToken, checkPatternText, defaultSource, parseLocaleList, parsePattern } from "./catalogs.mjs";

/**
 * Walk up from `cwd` looking for `translate.config.json`. Returns the
 * absolute path of the first one found, or null if none up to the
 * filesystem root (or a `.git` directory — that's the repo boundary).
 */
export function findConfig(cwd, name = "translate.config.json") {
  let dir = resolve(cwd);
  const seen = new Set();
  while (!seen.has(dir)) {
    seen.add(dir);
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
    if (existsSync(join(dir, ".git"))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/**
 * Walk up from `cwd` looking for a `.git` directory. Returns the
 * absolute path of the repo root, or null if not in a git repo.
 */
export function findRepoRoot(cwd) {
  let dir = resolve(cwd);
  const seen = new Set();
  while (!seen.has(dir)) {
    seen.add(dir);
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/**
 * Resolve a path:
 *   - absolute → as-is
 *   - relative → against baseDir
 */
export function resolveAgainst(baseDir, p) {
  if (!p) return p;
  return isAbsolute(p) ? p : resolve(baseDir, p);
}

/**
 * Load the config file (if present) and resolve all path fields against
 * its directory. Returns null if the file doesn't exist; caller decides
 * whether to fall back to defaults.
 */
export function loadConfig(configPath) {
  if (!existsSync(configPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse ${configPath}: ${err.message}`);
  }
  const baseDir = dirname(resolve(configPath));
  const out = { ...parsed, namespaces: parsed.namespaces || {} };
  if (parsed.source) out.source = resolveAgainst(baseDir, parsed.source);
  if (parsed.messagesDir) out.messagesDir = resolveAgainst(baseDir, parsed.messagesDir);
  if (parsed.lockFile) out.lockFile = resolveAgainst(baseDir, parsed.lockFile);
  // As written, for the [namespace] check: the directory the config file is
  // in may hold any name.
  out.__rawSource = parsed.source;
  out.__rawMessagesDir = parsed.messagesDir;
  out.__rawLockFile = parsed.lockFile;
  if (typeof parsed.files === "string" && parsed.files) {
    out.files = resolveAgainst(baseDir, parsed.files);
    // As written, for the checks that resolving the path would defeat.
    out.__rawFiles = parsed.files;
  }
  out.__configDir = baseDir;
  out.__configPath = configPath;
  return out;
}

/**
 * Resolve the canonical "where do I look for stuff?" tuple from CLI args
 * and (optionally) a config file. Precedence: CLI flag > config value >
 * built-in default. CLI flags resolve vs. CWD; config values resolve vs.
 * the config file's directory (handled by loadConfig).
 *
 * @param {object} args parsed CLI flags ({ source, "messages-dir", "lock-file", config })
 * @param {string} cwd current working directory (defaults: process.cwd())
 * @returns {{
 *   cwd: string, configPath: string|null, config: object|null,
 *   source: string, messagesDir: string, lockFile: string, files: string|null
 * }}
 *
 * `files` is the optional catalog path pattern ("lib/l10n/app_[locale].arb",
 * or "public/locales/[locale]/common.json" for one directory per locale).
 * It replaces `messagesDir` (the directory is the pattern's: for one
 * directory per locale, the one that holds the locale directories) and, when no
 * `source` is given, names the source file too, with `en` as the locale. A
 * `messagesDir` or `source` that contradicts the pattern is an error, never a
 * silent choice between the two.
 */
export function resolvePaths(args, cwd = process.cwd()) {
  let configPath = null;
  if (args.config) {
    configPath = resolveAgainst(cwd, args.config);
  } else {
    configPath = findConfig(cwd);
  }

  const config = configPath ? loadConfig(configPath) : null;

  // [namespace] as the file name in "files" means several files per locale
  // (one per namespace). Anywhere else, or with "files" naming one file per
  // locale, it is refused before any other check and before anything is
  // read. Checked in the values as written: the directory the project is in
  // may hold any name.
  const raw = (field) => config?.[`__raw${field[0].toUpperCase()}${field.slice(1)}`];
  const setting = (flag, field) => (args[flag] ? [`--${flag}`, args[flag]] : [`"${field}"`, raw(field)]);
  const [filesSetting, rawFiles] = setting("files", "files");
  const namespaced = checkNamespacePattern(filesSetting, typeof rawFiles === "string" ? rawFiles : undefined);
  // The config's own "files" is checked also when --files replaces it, and a
  // flag cannot switch a config between one file per locale and several: the
  // lock files of the one are not read by the other, so every key would be
  // sent again and every translation overwritten.
  if (args.files && typeof args.files === "string" && typeof raw("files") === "string") {
    const configured = checkNamespacePattern('"files"', raw("files"));
    if (configured && !namespaced) {
      throw new Error(`--files (${args.files}) names one file per locale, but "files" in ${configPath} (${raw("files")}) names one file per namespace, each with its own lock file, which a run with --files would not read: every key would be sent again. Remove --files (in the Action, the files input), or change "files" in the config.`);
    }
    if (namespaced && !configured) {
      throw new Error(`--files (${args.files}) names one file per namespace, but "files" in ${configPath} (${raw("files")}) names one file per locale, whose lock file a run with --files would not read: every key would be sent again. Change "files" in the config instead, and remove --files (in the Action, the files input).`);
    }
  }
  if (namespaced) return namespacePaths(args, cwd, configPath, config, filesSetting, rawFiles, setting, raw);
  // Refused also in a config value that a flag overrides: the config is
  // written for several files per locale.
  for (const [flag, field] of [["source", "source"], ["messages-dir", "messagesDir"], ["lock-file", "lockFile"]]) {
    checkNamespaceToken(`--${flag}`, args[flag]);
    checkNamespaceToken(`"${field}"`, raw(field));
  }

  const source = args.source
    ? resolveAgainst(cwd, args.source)
    : config?.source
      ? config.source
      : resolve(cwd, "messages/en.json");

  // The optional exact list of target locales.
  const locales = parseLocaleList(config?.locales);

  const explicitMessagesDir = args["messages-dir"]
    ? resolveAgainst(cwd, args["messages-dir"])
    : config?.messagesDir || null;

  if (args.files === true || (config && "files" in config && typeof config.files !== "string")) {
    throw new Error(`"files" must be a path with one ${LOCALE_PLACEHOLDER} placeholder, for example "lib/l10n/app_${LOCALE_PLACEHOLDER}.arb".`);
  }
  const files = args.files ? resolveAgainst(cwd, args.files) : config?.files || null;
  if (!files) checkLprojSource(...(args.source ? ["--source", args.source] : ['"source"', raw("source")]));
  if (!files) checkAndroidSource(...(args.source ? ["--source", args.source] : ['"source"', raw("source")]));
  if (files) {
    checkPatternText(args.files ? args.files : config.__rawFiles);
    const pattern = parsePattern(files);
    if (explicitMessagesDir && resolve(explicitMessagesDir) !== resolve(pattern.dir)) {
      throw new Error(pattern.rest
        ? `"files" (${files}) and "messagesDir" (${explicitMessagesDir}) name different directories. Remove "messagesDir": with "files", the directory is the pattern's, the one that holds the ${LOCALE_PLACEHOLDER} directories (${pattern.dir}).`
        : `"files" (${files}) and "messagesDir" (${explicitMessagesDir}) name different directories. Remove "messagesDir": with "files", the directory is the pattern's.`);
    }
    const explicitSource = args.source ? source : config?.source || null;
    if (explicitSource && extname(explicitSource).toLowerCase() !== extname(files).toLowerCase()) {
      throw new Error(`"source" (${explicitSource}) and "files" (${files}) have different file extensions. Source and target catalogs must be the same format.`);
    }
    const lockFile = args["lock-file"]
      ? resolveAgainst(cwd, args["lock-file"])
      : config?.lockFile
        ? config.lockFile
        : resolve(cwd, "translate.lock");
    return {
      cwd, configPath, config,
      source: explicitSource || defaultSource(files, pattern),
      messagesDir: pattern.dir, lockFile, files, locales,
    };
  }

  const messagesDir = explicitMessagesDir || resolve(cwd, "messages");

  const lockFile = args["lock-file"]
    ? resolveAgainst(cwd, args["lock-file"])
    : config?.lockFile
      ? config.lockFile
      : resolve(cwd, "translate.lock");

  return { cwd, configPath, config, source, messagesDir, lockFile, files: null, locales };
}

// Several files per locale: "files" is <dir>/[locale]/[namespace]<ext>. The
// source is the pattern with the source locale as its directory (en unless
// "source" names another one, with [namespace] as the file name), and each
// namespace has its own lock file, translate.[namespace].lock next to the
// config file unless "lockFile" names another one with [namespace] in its
// file name. `messagesDir` and the "namespaces" key do not apply: refused.
// Returns what resolvePaths() returns, with `source` and `lockFile` holding
// [namespace] and `namespaced: true`.
function namespacePaths(args, cwd, configPath, config, filesSetting, rawFiles, setting, raw) {
  const files = args.files ? resolveAgainst(cwd, args.files) : config.files;
  for (const [dirSetting, rawDir] of [["--messages-dir", args["messages-dir"]], ['"messagesDir"', raw("messagesDir")]]) {
    if (rawDir) throw new Error(`${dirSetting} (${rawDir}) cannot be used with several files per locale. Remove it: with ${filesSetting} (${rawFiles}) the directory is the pattern's.`);
  }
  const sections = config?.namespaces;
  if (sections && (typeof sections !== "object" || Array.isArray(sections) || Object.keys(sections).length)) {
    throw new Error(`"namespaces" in ${configPath} is not supported with several files per locale yet: it limits top-level keys of one catalog file to some locales. Remove it to translate every namespace into every target locale.`);
  }
  checkPatternText(rawFiles);
  const pattern = parsePattern(files);
  const ext = extname(files);

  const [sourceSetting, rawSource] = setting("source", "source");
  let source = join(pattern.dir, "en", basename(files));
  if (rawSource) {
    const given = args.source ? resolveAgainst(cwd, args.source) : config.source;
    if (extname(given).toLowerCase() !== ext.toLowerCase()) {
      throw new Error(`"source" (${given}) and "files" (${files}) have different file extensions. Source and target catalogs must be the same format.`);
    }
    if (!rawSource.includes(NAMESPACE_PLACEHOLDER)) {
      throw new Error(`${sourceSetting} (${rawSource}) names one file, but ${filesSetting} (${rawFiles}) names one file per namespace. Leave "source" out for the en directory, or write it with ${NAMESPACE_PLACEHOLDER} as the file name for another source locale, as in "public/locales/en-US/${NAMESPACE_PLACEHOLDER}${ext}".`);
    }
    const localeDir = basename(dirname(given));
    if (rawSource.split(NAMESPACE_PLACEHOLDER).length > 2 || basename(given) !== basename(files) || resolve(dirname(dirname(given))) !== resolve(pattern.dir) ||
      localeDir.includes(LOCALE_PLACEHOLDER) || localeDir.includes(NAMESPACE_PLACEHOLDER)) {
      throw new Error(`${sourceSetting} (${rawSource}) is not in ${filesSetting} (${rawFiles}). With several files per locale, "source" is the pattern with the source locale's directory in place of ${LOCALE_PLACEHOLDER}, as in "public/locales/en-US/${NAMESPACE_PLACEHOLDER}${ext}", or left out for en.`);
    }
    source = given;
  }

  const [lockSetting, rawLock] = setting("lock-file", "lockFile");
  let lockFile = join(config ? dirname(resolve(configPath)) : cwd, `translate.${NAMESPACE_PLACEHOLDER}.lock`);
  if (rawLock) {
    if (!rawLock.includes(NAMESPACE_PLACEHOLDER)) {
      throw new Error(`${lockSetting} (${rawLock}) names one lock file, but ${filesSetting} (${rawFiles}) names one file per namespace, and each namespace has its own lock file. Put ${NAMESPACE_PLACEHOLDER} in its file name, as in "translate.${NAMESPACE_PLACEHOLDER}.lock", or leave it out for that name.`);
    }
    const name = rawLock.split(/[\\/]/).pop();
    if (rawLock.split(NAMESPACE_PLACEHOLDER).length > 2 || !name.includes(NAMESPACE_PLACEHOLDER)) {
      throw new Error(`${lockSetting} (${rawLock}) must contain ${NAMESPACE_PLACEHOLDER} once, in the file name, as in "translate.${NAMESPACE_PLACEHOLDER}.lock".`);
    }
    lockFile = args["lock-file"] ? resolveAgainst(cwd, args["lock-file"]) : config.lockFile;
  }
  return {
    cwd, configPath, config, source, messagesDir: pattern.dir, lockFile, files,
    locales: parseLocaleList(config?.locales), namespaced: true,
  };
}

// An Apple .strings source in an Xcode .lproj directory (MyApp/en.lproj/,
// or a directory inside one) with no "files" would be read in the default layout, where every locale is
// <messagesDir>/<locale>.strings: no target would be found, and `add` would
// create files Xcode never reads. Throws a one-line error that gives the
// "files" value to use, built from the source as written. `setting` names
// the setting ("source" or --source); `value` is the path as written.
function checkLprojSource(setting, value) {
  if (typeof value !== "string" || extname(value).toLowerCase() !== ".strings") return;
  const parts = value.split(/([\\/])/);
  // The .lproj directory nearest the file: parts alternate between names and
  // separators, and the last name is the file's.
  let at = parts.length - 3;
  while (at >= 0 && !/.\.lproj$/i.test(parts[at])) at -= 2;
  if (at < 0) return;
  parts[at] = `${LOCALE_PLACEHOLDER}.lproj`;
  const pattern = parts.join("");
  throw new Error(setting === "--source"
    ? `--source (${value}) is in an .lproj directory, but "files" is not set. Pass --files=${pattern} (in the Action, the files input), or set "files" in the config, so that each locale's file is found in its own .lproj directory.`
    : `"source" (${value}) is in an .lproj directory, but "files" is not set. Set "files": ${JSON.stringify(pattern)}, so that each locale's file is found in its own .lproj directory.`);
}

// An .xml source is read as Android string resources, which are found in
// their values-<qualifier> directories only with "files": in the default
// layout every locale would be <messagesDir>/<locale>.xml, which Android
// never reads. Throws a one-line error, with the "files" value to use when
// the source is in a values directory (res/values/strings.xml).
// `setting` names the setting ("source" or --source); `value` is the path as
// written.
function checkAndroidSource(setting, value) {
  if (typeof value !== "string" || extname(value).toLowerCase() !== ".xml") return;
  const parts = value.split(/([\\/])/);
  const values = parts.length >= 3 && /^values(?:-.+)?$/.test(parts[parts.length - 3]);
  if (!values) {
    throw new Error(`${setting} (${value}) is an .xml file, which autoglot reads as Android string resources, but "files" is not set. Set "files" to the values-${LOCALE_PLACEHOLDER} directories of your resources, as in "app/src/main/res/values-${LOCALE_PLACEHOLDER}/strings.xml".`);
  }
  parts[parts.length - 3] = `values-${LOCALE_PLACEHOLDER}`;
  const pattern = parts.join("");
  throw new Error(setting === "--source"
    ? `--source (${value}) is an Android resource file, but "files" is not set. Pass --files=${pattern} (in the Action, the files input), or set "files" in the config, so that each locale's file is found in its own values-${LOCALE_PLACEHOLDER} directory.`
    : `"source" (${value}) is an Android resource file, but "files" is not set. Set "files": ${JSON.stringify(pattern)}, so that each locale's file is found in its own values-${LOCALE_PLACEHOLDER} directory.`);
}

/**
 * Minimal flag parser for add/doctor: extracts --source, --messages-dir,
 * --lock-file, --config. Positional args (non-flag) are returned separately.
 */
export function parseSharedFlags(argv) {
  const args = {};
  const positional = [];
  for (const a of argv) {
    if (!a.startsWith("--")) { positional.push(a); continue; }
    const eq = a.indexOf("=");
    if (eq > 0) {
      args[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      args[a.slice(2)] = true;
    }
  }
  return { args, positional };
}
