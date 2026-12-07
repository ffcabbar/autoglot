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
import { resolve, isAbsolute, dirname, extname, join } from "node:path";
import { LOCALE_PLACEHOLDER, checkNamespaceToken, checkPatternText, parseLocaleList, parsePattern } from "./catalogs.mjs";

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

  // [namespace] is reserved for several files per locale, which a later
  // version adds. Refused wherever it is written, also in a config value a
  // flag overrides, before any other check and before anything is read.
  for (const [setting, value] of [
    ["--files", args.files], ["--source", args.source], ["--messages-dir", args["messages-dir"]], ["--lock-file", args["lock-file"]],
    ['"files"', config?.__rawFiles], ['"source"', config?.__rawSource], ['"messagesDir"', config?.__rawMessagesDir], ['"lockFile"', config?.__rawLockFile],
  ]) checkNamespaceToken(setting, value);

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
      source: explicitSource || files.replace(LOCALE_PLACEHOLDER, "en"),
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
