#!/usr/bin/env node
// AI translation runner for i18n catalog files (JSON, ARB, YAML, .properties).
// Zero runtime deps. Talks to Anthropic by default, or to OpenAI, Gemini and
// OpenAI-compatible endpoints (see ./providers/), and keeps a tiny YAML lock file.
//
// What it does
//   Reads <source> (your en.json), diffs it against <lock-file> (md5 per key),
//   translates new/changed keys with an LLM, and writes results into
//   <messages-dir>/<locale>.json for every target locale. Keys deleted
//   from the source are stripped from every locale at zero AI cost.
//   Can seed its lock file from a languine.lock (--import-languine).
//
// Quickstart
//   1. Drop a translate.config.json next to your package.json:
//        {
//          "source": "messages/en.json",
//          "messagesDir": "messages",
//          "lockFile": "translate.lock"
//        }
//   2. Set ANTHROPIC_API_KEY in your env (or pick another provider: --help).
//   3. Run: npx <this-package>
//
// Flags
//   --check                     Exit 1 if translations or the shared lock need updates.
//   --dry-run                   Show plan, no AI call, no writes.
//   --locales=de,fr             Restrict run to specific locales.
//   --provider=<name>           Pick the AI provider (default: anthropic).
//   --model=<id>                Override the model.
//   --base-url=<url>            Override the provider's API base URL.
//   --config=<path>             Custom config file path.
//   --source=<path>             Override config.source.
//   --messages-dir=<path>       Override config.messagesDir.
//   --files=<pattern>           Catalog path pattern, e.g. lib/l10n/app_[locale].arb
//                               or locales/[locale]/common.json, or for several
//                               files per locale public/locales/[locale]/[namespace].json
//                               (one catalog and lock file per namespace).
//   --lock-file=<path>          Override config.lockFile.
//   --import-languine[=<path>]  Import a languine.lock to seed our lock file.
//   --adopt                     Record the translations already in the target
//                               files as current. No AI call, no catalog writes.

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, lstatSync, readdirSync, readlinkSync, renameSync, rmSync, accessSync, constants as fsConstants } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import {
  parseArgs,
  flatten,
  mergeOrdered,
  extractPlaceholders,
  setsEqual,
  hash,
  chunk,
  parseLockYaml,
  dumpLockYaml,
  parseLanguineLock,
  mapLanguineHashes,
  allowedTopLevelNamespaces,
  pickAllowedSource,
  pLimit,
  chunkByWeight,
  classifyAdoption,
  hasOwnKey,
  setOwn,
} from "./helpers.mjs";
import { resolvePaths } from "./config.mjs";
import { blockedMessage, catalogLayout, excludedNote, isForeignTarget, isLocaleName, leftoverLock, nestedDirectoriesNote, noTargetsMessage, orphansNote, emptyLockFile, unrecordedTargets } from "./catalogs.mjs";
import { CatalogError, SUPPORTED_EXTENSIONS, catalogBytes, holdsJson, readCatalog, untranslatedNote } from "./formats/index.mjs";
import { json as JSON_FORMAT } from "./formats/json.mjs";
import { sameLocale } from "./formats/shared.mjs";
import { checkPluralReply, cldrVersion, hasPluralRules, lackingNote, missingCategories, noPluralRulesMessage, pluralCategories, pluralHint, pluralRulesComplete, singleNumberCategories } from "./plurals.mjs";
import { GENERIC_KEY_ENV, ProviderError, providerHelpLines, requireApiKey, resolveProvider } from "./providers/index.mjs";
import { parseRetryAfter } from "./providers/shared.mjs";

// --- Constants ------------------------------------------------------------
const HELP_TEXT = `autoglot — AI-powered i18n translation bot

Usage
  npx autoglot [flags]

Flags
  --check                     Exit 1 if translations or the shared lock need updates.
                              With --locales, check only the selected catalogs.
  --dry-run                   Show the plan without calling AI or updating translations.
  --quiet                     Suppress per-locale progress (auto-disabled in CI).
  --locales=de,fr             Restrict run to specific locales.
                              Match filename casing to distinguish case variants.
  --provider=<name>           AI provider (default: anthropic). See Providers below.
  --model=<id>                Override the configured model (default: claude-haiku-4-5).
                              Required for every provider except anthropic.
  --base-url=<url>            Override the provider's API base URL.
                              Required for --provider=openai-compatible.
  --chunk-size=<n>            Keys per request (default: 200).
  --max-output-tokens=<n>     Output token limit per request.
  --allow-insecure-http       Allow sending an API key over plain http to a
                              host other than this machine.
  --source=<path>             Override config.source (default: messages/en.json).
  --messages-dir=<path>       Override config.messagesDir (default: messages).
  --files=<pattern>           Catalog path pattern with one [locale] in the file
                              name, e.g. lib/l10n/app_[locale].arb, or as a
                              directory name, e.g. locales/[locale]/common.json,
                              or for Apple .strings in Xcode's directories,
                              MyApp/[locale].lproj/Localizable.strings, or for
                              Android, res/values-[locale]/strings.xml.
                              Several files per locale: [namespace] as the file
                              name, e.g. public/locales/[locale]/[namespace].json.
                              The directory comes from the pattern: --messages-dir
                              may only repeat it, and is refused with [namespace].
                              Formats: .json .arb .yaml .yml .properties .strings
                              .xml (chosen from the source file).
  --lock-file=<path>          Override config.lockFile (default: translate.lock,
                              or translate.[namespace].lock with [namespace]).
  --config=<path>             Custom config file path (default: translate.config.json).
  --import-languine[=<path>]  Seed our lock file from a languine.lock and exit.
  --adopt                     Record the translations already in your target files
                              as current in the lock file and exit, so the next
                              run sends only what is missing. Makes no provider
                              request, needs no API key, writes no catalog file.
                              Works with --locales and --dry-run.
  --include-changed           With --adopt: also accept translations of keys whose
                              source text changed since the lock recorded them.
  --summary-path=<path>       Where to write the markdown summary.
  -v, --version               Print version and exit.
  -h, --help                  Print this help and exit.

Providers (--provider=<name>, with the API key variable each one reads)
${providerHelpLines().join("\n")}

Environment
  ANTHROPIC_API_KEY           Required when sending translation requests to Anthropic.
  AUTOGLOT_API_KEY            API key for the selected provider. Wins over the
                              provider's own variable, and is the only key read
                              when --base-url points away from the provider's
                              own endpoint.
  AUTOGLOT_PROVIDER, AUTOGLOT_MODEL, AUTOGLOT_BASE_URL
                              Defaults for --provider, --model and --base-url.
  API keys are read from the environment only, never from translate.config.json.

Docs
  https://github.com/ffcabbar/autoglot
`;
const DEFAULT_CHUNK_SIZE = 200;
const RATE_LIMIT_MAX_RETRIES = 5;
// Longest single wait for a 429 from a provider other than Anthropic.
const RATE_LIMIT_MAX_SLEEP_SEC = 120;
const LOCALE_CONCURRENCY = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// USD per 1M tokens for Anthropic models. Update when Anthropic pricing changes.
// Any other model runs with its cost reported as "n/a" unless the config sets
// "pricing": { "input": <usd>, "output": <usd> }.
const PRICING = {
  "claude-haiku-4-5": { input: 1.0, output: 5.0 },
  "claude-sonnet-4-6": { input: 3.0, output: 15.0 },
  "claude-opus-4-7": { input: 5.0, output: 25.0 },
};

const LOCALE_DISPLAY = new Intl.DisplayNames(["en"], { type: "language" });

// --- CLI ------------------------------------------------------------------
const args = parseArgs(process.argv.slice(2));
const CWD = process.cwd();

if (args.version || args.v) {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  console.log(pkg.version);
  process.exit(0);
}

if (args.help || args.h) {
  console.log(HELP_TEXT);
  process.exit(0);
}

let __paths;
try {
  __paths = resolvePaths(args, CWD);
} catch (err) {
  console.error(`[translate] ${err.message}`);
  process.exit(1);
}
let CATALOGS;
try {
  CATALOGS = catalogLayout(__paths);
} catch (err) {
  console.error(`[translate] ${err.message}`);
  process.exit(1);
}
const FORMAT = CATALOGS.format;
const CONFIG_PATH = __paths.configPath || resolvePath(args.config || "translate.config.json");
const config = __paths.config || { namespaces: {} };
// The catalog this run translates: its source file, lock file and targets.
// See catalogContext(). With several files per locale there is one per
// namespace instead, made by runNamespaces().
const MAIN = CATALOGS.namespaced ? null : catalogContext(__paths, CATALOGS);
const SUMMARY_FILE = args["summary-path"]
  ? resolvePath(args["summary-path"])
  : join(tmpdir(), "translate-summary.md");
const STEP_SUMMARY = process.env.GITHUB_STEP_SUMMARY;
// --adopt records what the target files already hold; see adoptExisting().
const ADOPT = "adopt" in args;
const adoptMisuse = ADOPT && args.adopt !== true
  ? "--adopt takes no value. Use --adopt, or --adopt --include-changed to also accept translations of keys whose source text changed."
  : "include-changed" in args && !ADOPT
    ? "--include-changed only applies to --adopt."
    : ADOPT && args["include-changed"] !== undefined && args["include-changed"] !== true
      ? "--include-changed takes no value."
      : ADOPT && (args.check || "import-languine" in args)
        ? `--adopt cannot be combined with ${args.check ? "--check" : "--import-languine"}. Run them one after the other.`
        : "";
if (adoptMisuse) {
  console.error(`[translate] ${adoptMisuse}`);
  process.exit(1);
}
// The importer needs no provider, so a provider setting can never block it.
if ("import-languine" in args) {
  // The import writes hashes shared by every locale and checks nothing, so a
  // flag that narrows or checks a translation run cannot apply to it.
  if (args.check) {
    console.error("[translate] --import-languine cannot be combined with --check. Preview the import with --import-languine --dry-run, or run --check on its own.");
    process.exit(1);
  }
  if (args.locales !== undefined) {
    console.error("[translate] --import-languine cannot be combined with --locales: the imported hashes apply to every locale. Run the import without --locales.");
    process.exit(1);
  }
  if (args["import-languine"] === "") {
    console.error("[translate] --import-languine= has no path. Pass --import-languine=<path to languine.lock>, or --import-languine alone to read ./languine.lock.");
    process.exit(1);
  }
  const src = typeof args["import-languine"] === "string"
    ? resolvePath(args["import-languine"])
    : resolvePath("languine.lock");
  if (MAIN) importLanguineLock(MAIN, src, { dryRun: Boolean(args["dry-run"]) });
  else importLanguineNamespaces(src, { dryRun: Boolean(args["dry-run"]) });
  process.exit(0);
}

let PROVIDER, PRICE, CHUNK_SIZE;
// Resolved from the environment right before the first request. Never printed.
let API_KEY = "";
const configKeyError = ["apiKey", "api_key", "apikey"].some((field) => Object.hasOwn(config, field))
  ? `Remove the API key from ${CONFIG_PATH}. Keys are read from the environment only (${GENERIC_KEY_ENV} or the provider's own variable).`
  : "";
if (!ADOPT) try {
  if (configKeyError) throw new Error(configKeyError);
  PROVIDER = resolveProvider({ args, config, env: process.env });
  for (const warning of PROVIDER.warnings) console.warn(`[translate] ${warning}`);
  PRICE = resolvePrice(PROVIDER, config.pricing);
  CHUNK_SIZE = resolveChunkSize(args["chunk-size"], config.chunkSize);
} catch (err) {
  console.error(`[translate] ${err.message}`);
  process.exit(1);
} else {
  // Adoption makes no request, so like the importer it needs no provider: a
  // provider, model or endpoint from a flag or the environment that a run
  // would refuse does not stop it. The config file is checked as a run checks
  // it, and what a run refuses there stops adoption with the same message.
  const settings = (file) => {
    const provider = resolveProvider({ args, config: file, env: process.env });
    resolvePrice(provider, file.pricing);
    resolveChunkSize(args["chunk-size"], file.chunkSize);
  };
  let refused = configKeyError;
  if (!refused) {
    try {
      settings(config);
    } catch (err) {
      // Refused only because of the config file when it passes without it.
      try {
        settings({});
        refused = err.message;
      } catch { /* a flag or the environment */ }
    }
  }
  if (refused) {
    console.error(`[translate] ${refused}`);
    process.exit(1);
  }
}
const MODEL = PROVIDER?.model;
const ALLOW_EMPTY = config.allowEmptyTranslations === true;
// --quiet suppresses per-locale and per-chunk progress lines. The summary
// (totals + per-locale table) always prints. CI runs default to verbose so
// workflow logs stay actionable when something goes wrong.
const QUIET = args.quiet === true && !process.env.CI;
const verbose = (...m) => { if (!QUIET) console.log(...m); };

// An error that is already a complete, one-line explanation. Printed without
// a stack trace. Successful locales are saved before it reaches here.
class Fatal extends Error {}

try {
  if (MAIN) await run(MAIN);
  else await runNamespaces();
} catch (error) {
  if (!(error instanceof Fatal)) throw error;
  console.error(`[translate] ${error.message}`);
  process.exit(1);
}

// --- Catalog context -----------------------------------------------------
// Everything that belongs to one catalog: the source file, the lock file that
// records its translations, and the layout that names its target files. A
// run works on one of them; every rule of the run applies to it unchanged.
function catalogContext(paths, layout, namespace = null) {
  return {
    // The namespace with several files per locale, otherwise null.
    namespace,
    // How a target is named in progress lines and errors: its locale, or
    // with several files per locale its locale and namespace (de/common).
    label: (locale) => (namespace === null ? locale : `${locale}/${namespace}`),
    // The width progress lines pad a label to.
    width: 6,
    // Whether messages that are the same for every catalog of a run print here.
    first: true,
    layout,
    files: paths.files,
    sourceFile: paths.source,
    messagesDir: paths.messagesDir,
    lockFile: paths.lockFile,
    // The source path written into the lock file, relative to it.
    lockSource: relative(dirname(paths.lockFile), paths.source).split(sep).join("/"),
    // What the format read from the source file besides its messages, once
    // planCatalog() has read it (for checkPlaceholders).
    sourceMeta: null,
    // The keys of the source's plural groups (see ./plurals.mjs).
    pluralKeys: new Set(),
  };
}

// --- Planning -------------------------------------------------------------
// Reads the source and lock file of a catalog, finds its targets and plans
// what each one needs. Sends nothing and writes nothing.
function planCatalog(ctx) {
  if (!existsSync(ctx.sourceFile)) {
    console.error(`[translate] Source file not found: ${ctx.sourceFile}`);
    console.error(`[translate] Set "source" in ${CONFIG_PATH} or pass --source=<path>.`);
    process.exit(1);
  }

  // Since 0.6.0 the extension chooses the format. A JSON source named
  // en.properties would otherwise be read as lines of junk keys.
  if (FORMAT.name !== "json" && holdsJson(FORMAT, readFileSync(ctx.sourceFile, "utf8"))) {
    const ext = extname(ctx.sourceFile);
    const rename = ctx.files
      ? `Rename it to ${basename(ctx.sourceFile, ext)}.json and change the extension in "files" to .json`
      : `Rename it to ${basename(ctx.sourceFile, ext)}.json (or set "source" to a .json file)`;
    const rewrite = FORMAT.name === "yaml" ? ", or rewrite it as block-style YAML" : "";
    throw new Fatal(`${displayPath(ctx.sourceFile)} contains JSON, but its ${ext} extension makes autoglot read it as ${FORMAT.label}. ${rename}${rewrite}. Nothing was written.`);
  }
  let source, sourceMeta;
  try {
    ({ messages: source, meta: sourceMeta } = readCatalogFile(ctx.sourceFile, ctx.layout.sourceLocale));
  } catch (error) {
    // Nothing is translated or written from a source that cannot be read.
    if (error instanceof CatalogError) throw new Fatal(error.message);
    // Adoption reports a JSON source that does not parse in one line too.
    if (ADOPT && error instanceof SyntaxError) throw new Fatal(`${displayPath(ctx.sourceFile)}: ${error.message}`);
    if (ctx.layout.unknownExtension && error instanceof SyntaxError) {
      console.error(`[translate] ${ctx.sourceFile} was read as JSON because its file extension names no supported format (${SUPPORTED_EXTENSIONS.join(", ")}).`);
    }
    throw error;
  }
  ctx.sourceMeta = sourceMeta;
  ctx.pluralKeys = new Set(FORMAT.pluralKeys?.(sourceMeta) ?? []);
  const sourceFlat = flatten(source);
  const lock = loadLock(ctx);
  const sourceFile = statSync(ctx.sourceFile, { bigint: true });
  const catalogPath = ctx.layout.pathFor;
  const isSourceAlias = (path) => {
    const candidate = statSync(path, { bigint: true, throwIfNoEntry: false });
    return candidate?.dev === sourceFile.dev && candidate.ino === sourceFile.ino;
  };
  let catalogs;
  try {
    catalogs = ctx.layout.list();
  } catch (error) {
    // Two files for one locale: a complete one-line explanation.
    if (error.code || ctx.layout.legacyJson) throw error;
    throw new Fatal(error.message);
  }
  if (ctx.layout.allowlist) {
    const targetsListed = catalogs.filter((locale) => !ctx.layout.isSource(locale, ctx.sourceFile));
    if (targetsListed.length < catalogs.length && ctx.first) {
      console.warn(`[translate] "locales" in ${CONFIG_PATH} lists the source locale; it is ignored.`);
    }
    if (!targetsListed.length) {
      throw new Fatal(noTargetsMessage(CONFIG_PATH));
    }
  }
  const discovered = catalogs.filter((locale) => {
    if (ctx.layout.isSource(locale, ctx.sourceFile)) return false;
    try {
      return !isSourceAlias(catalogPath(locale));
    } catch (error) {
      if (!error.code) throw error;
      // Keep unavailable catalogs pending. Validate their paths if selected.
      return true;
    }
  });
  const requested = args.locales === undefined
    ? discovered
    : typeof args.locales === "string"
      ? args.locales.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  if (args.locales !== undefined && requested.length === 0) {
    console.error("[translate] --locales requires a comma-separated list of target locale codes.");
    process.exit(1);
  }
  const selected = new Set();
  for (const asked of requested) {
    // pt-BR and pt_BR name the same catalog: the one whose file exists, or
    // for a new file the spelling this format's tools use.
    let locale = asked;
    if (args.locales !== undefined && !ctx.layout.legacyJson && /^[^\\/]+$/.test(asked)) {
      try {
        locale = ctx.layout.resolveName(asked);
      } catch (error) {
        if (error.code) throw error;
        throw new Fatal(error.message);
      }
    }
    let validLocale = true;
    try {
      // Flutter and Java write pt_BR; JSON catalogs keep the strict check.
      Intl.getCanonicalLocales(ctx.layout.legacyJson ? locale : locale.replaceAll("_", "-"));
    } catch {
      validLocale = false;
    }
    // With a "locales" list in the config, only what it lists can be selected.
    if (ctx.layout.allowlist && !ctx.layout.allowlist(locale)) {
      console.error(`[translate] Target locale '${asked}' is not in "locales" in ${CONFIG_PATH}. Add it there to translate it.`);
      process.exit(1);
    }
    // Otherwise, outside the JSON default layout, a catalog name must be a
    // locale, so --locales=models can never select models.yml for rewriting.
    if (!ctx.layout.legacyJson && !ctx.layout.allowlist && !isLocaleName(locale)) validLocale = false;
    const path = catalogPath(locale);
    // A file where the locale's directory belongs is not the source, and some
    // Node versions throw for a path under a file; the plan reports it. With
    // one directory per locale, the source's own locale directory is refused
    // also when the source file is kept outside the pattern.
    if (!validLocale || path.toLowerCase() === ctx.sourceFile.toLowerCase() || (ctx.layout.localeDirs && ctx.layout.isSource(locale, ctx.sourceFile)) ||
      (!ctx.layout.blockedPath(locale) && isSourceAlias(path))) {
      console.error(`[translate] Invalid target locale '${asked}'. Use a locale code different from the source locale file.`);
      process.exit(1);
    }
    selected.add(resolveCatalogLocale(locale, true));
  }
  const targets = [...selected];

  function resolveCatalogLocale(locale, explicit = false) {
    if (typeof locale !== "string" || catalogs.includes(locale)) return locale;
    const matches = catalogs.filter((name) => name.toLowerCase() === locale.toLowerCase());
    if (explicit && matches.length > 1) {
      console.error(`[translate] Ambiguous target locale '${locale}'. Use an exact catalog name: ${matches.join(", ")}.`);
      process.exit(1);
    }
    if (matches.length === 1) {
      // Match the directory entry even when its symlink target is unavailable.
      try {
        if (lstatSync(catalogPath(locale), { throwIfNoEntry: false })) return matches[0];
      } catch (error) {
        if (explicit || !error.code) throw error;
      }
    }
    return locale;
  }

  const aliasConflicts = [];
  if (lock.localeHashes) {
    lock.localeHashes = normalizeLocaleHashes(lock, resolveCatalogLocale, aliasConflicts);
  }
  const namespaceConfig = {
    namespaces: Object.fromEntries(Object.entries(config.namespaces).map(([name, locales]) => [
      name, Array.isArray(locales) ? locales.map((locale) => resolveCatalogLocale(locale)) : locales,
    ])),
  };
  const sourceForLocale = (locale) =>
    pickAllowedSource(source, allowedTopLevelNamespaces(source, locale, namespaceConfig));

  const sourceHashes = new Map(Object.entries(sourceFlat).map(([key, value]) => [key, hash(value)]));
  // To --adopt, the null of two spellings that disagree is not "never
  // recorded": when one of them recorded an older source text, the
  // translation may be out of date. It is read, and written back, as that
  // older hash, so it is adopted only with --include-changed.
  if (ADOPT) {
    for (const { locale, key, recorded } of aliasConflicts) {
      const older = recorded.find((h) => h !== null && h !== sourceHashes.get(key));
      if (older !== undefined) lock.localeHashes[locale][key] = older;
    }
  }
  const newDelta = [];
  const changedDelta = [];
  for (const [key, h] of sourceHashes) {
    if (!Object.hasOwn(lock.hashes, key)) newDelta.push(key);
    else if (lock.hashes[key] !== h) changedDelta.push(key);
  }
  const removed = Object.keys(lock.hashes).filter((key) => !sourceHashes.has(key));
  // A target that cannot be read is never rewritten: its translations would be
  // lost. It is reported, left untouched and kept pending in the lock file,
  // while the other locales go ahead.
  const unreadable = [];
  // One line per target that keeps resources of its own (see keptIn).
  const keptNotes = [];
  const foreign = new Set();
  const skippedFiles = [];
  const notAdopted = [];
  const plans = targets.map((locale) => {
    const targetPath = catalogPath(locale);
    let existing = {};
    let existingMeta = null;
    // One directory per locale: a file where the locale's directory belongs,
    // a link there to nothing, or a directory where the catalog file belongs
    // is reported and left alone, before anything is paid for.
    const blocked = ctx.layout.blockedPath(locale);
    if (blocked) {
      console.error(`[translate] ${blockedMessage(blocked, targetPath, displayPath)}`);
      unreadable.push(locale);
      return null;
    }
    if (existsSync(targetPath)) {
      try {
        ({ messages: existing, meta: existingMeta } = readCatalogFile(targetPath, locale));
        if (ADOPT && (existing === null || typeof existing !== "object" || Array.isArray(existing))) {
          throw new CatalogError(`${displayPath(targetPath)}: expected an object of messages at the root of the file`);
        }
        // A discovered file whose content is not this catalog is not a target.
        if (!ctx.layout.legacyJson && !ctx.layout.allowlist && isForeignTarget({ format: FORMAT, locale, target: { messages: existing, meta: existingMeta }, source: { messages: source, meta: sourceMeta }, lock })) {
          if (args.locales !== undefined) {
            console.error(`[translate] Fewer than half of the keys in ${displayPath(targetPath)} are keys of the source catalog, so it is not treated as a translation of it. If it is one, add "locales": [..., "${locale}"] to ${CONFIG_PATH}.`);
            process.exit(1);
          }
          console.warn(`[translate] Skipping ${displayPath(targetPath)}: fewer than half of its keys are keys of the source catalog, so it is not treated as a translation of it. If it is one, list your target locales as "locales": [..., "${locale}"] in ${CONFIG_PATH}.`);
          foreign.add(locale);
          skippedFiles.push(displayPath(targetPath));
          if (ADOPT) {
            const keys = Object.keys(flatten(existing));
            // What a run would keep of the file's own (Android: its own <plurals>) is not removed.
            const keeps = new Set((FORMAT.keptIn?.({ meta: existingMeta, sourceMeta }) ?? { paths: [] }).paths.map((path) => path.join(".")));
            notAdopted.push({ locale, file: displayPath(targetPath), total: keys.length, extra: keys.filter((key) => !Object.hasOwn(sourceFlat, key) && !keeps.has(key)).length });
          }
          return null;
        }
        FORMAT.checkTarget?.({ meta: existingMeta, sourceMeta, locale }, { file: displayPath(targetPath) });
      } catch (error) {
        // A JSON target that does not parse stops a run as it always has.
        // Adoption reads only, so it reports the file and goes on.
        const adoptable = ADOPT && error instanceof SyntaxError;
        if (!(error instanceof CatalogError) && !adoptable) throw error;
        console.error(`[translate] ${adoptable ? `${displayPath(targetPath)}: ${error.message}` : error.message}`);
        unreadable.push(locale);
        return null;
      }
    }
    const existingFlat = flatten(existing);
    const filteredSource = sourceForLocale(locale);
    const allowedFlat = flatten(filteredSource);
    // Keys only this target has and keeps (a language's extra plural forms).
    const kept = FORMAT.targetOnly?.(filteredSource, existing) ?? [];
    // What the target holds of its own that the source does not translate
    // (Android: its copy of a translatable="false" string), kept as written.
    const own = existingMeta && FORMAT.keptIn?.({ meta: existingMeta, sourceMeta }, { file: displayPath(targetPath) });
    if (own) {
      kept.push(...own.paths);
      if (own.note) keptNotes.push(own.note);
    }
    // What the target holds that a run replaces with a translation although
    // it is not a message (Android: a <plurals> with a reference item).
    const replaced = existingMeta && FORMAT.replacedIn?.({ meta: existingMeta, sourceMeta }, { file: displayPath(targetPath) });
    if (replaced) keptNotes.push(replaced);
    const keptKeys = new Set(kept.map((path) => path.join(".")));
    const allowedKeys = Object.keys(allowedFlat);
    const keysToTranslate = allowedKeys.filter((key) =>
      !Object.hasOwn(existingFlat, key) || recordedHash(lock, locale, key) !== sourceHashes.get(key)
    );
    const hasOrphans = Object.keys(existingFlat).some((key) => !Object.hasOwn(allowedFlat, key) && !keptKeys.has(key));
    return { locale, targetPath, existing, existingMeta, filteredSource, allowedKeys, keysToTranslate, hasOrphans, kept, existingFlat, allowedFlat, keptKeys };
  }).filter(Boolean);
  const unreadableNote = unreadable.length
    ? `${unreadable.length} target ${unreadable.length === 1 ? "catalog" : "catalogs"} could not be read and ${unreadable.length === 1 ? "was" : "were"} left untouched: ${unreadable.join(", ")}. Fix the ${unreadable.length === 1 ? "file" : "files"} named above and run again.`
    : "";

  console.log(`[translate] ${ctx.namespace ?? "source"}: ${newDelta.length} new keys, ${changedDelta.length} modified (${newDelta.length + changedDelta.length} total delta)`);
  // A Localizable.stringsdict next to the source is left alone. With several
  // files per locale it is one of the files that are not namespaces.
  const untranslated = ctx.namespace === null ? untranslatedNote(FORMAT, ctx.sourceFile, displayPath, sourceMeta) : "";
  if (untranslated) console.log(`[translate] ${untranslated}`);
  for (const note of keptNotes) console.log(`[translate] ${note}`);
  // Plural groups a target keeps that lack categories its language uses: a
  // note, never a reason to translate them or to fail --check (see
  // lackingCategories).
  const lacking = lackingCategories(ctx, plans);
  if (lacking) console.log(`[translate] ${lacking}`);
  // When the format looks to be what stopped translation, that is said
  // instead of suggesting `autoglot add`.
  const strandedNote = targets.length ? "" : strandedCatalogsNote(ctx, lock, source, sourceMeta);
  if (targets.length === 0 && !strandedNote && ctx.namespace === null) {
    console.log(ctx.layout.legacyJson
      ? "[translate] No target locales found — drop a <locale>.json into messagesDir."
      : `[translate] No target locales found — add one with \`autoglot add <locale>\` (files are named ${ctx.layout.pattern} in ${displayPath(ctx.layout.dir)}).`);
  }
  if (strandedNote) console.log(`[translate] ${strandedNote}`);

  // Outside the JSON default layout, a target whose file could not be read
  // may not be a catalog at all: it gets no lock history it did not have.
  // A --locales run does not translate the other discovered files. One that
  // is a neighbour, not a catalog, must get no lock history either: with
  // history, every later run would take it for a target and rewrite it. When
  // `classify` is set they are sorted out, before anything is paid for or
  // recorded: a neighbour joins `foreign`, and a file that cannot be judged
  // for any reason counts as unread. Returns the unread locales.
  function sortOutUnselected(classify) {
    const unread = new Set(ctx.layout.legacyJson ? [] : unreadable);
    if (classify && !ctx.layout.legacyJson && !ctx.layout.allowlist) {
      for (const locale of discovered) {
        if (selected.has(locale)) continue;
        try {
          const target = readCatalogFile(catalogPath(locale), locale);
          if (isForeignTarget({ format: FORMAT, locale, target, source: { messages: source, meta: sourceMeta }, lock })) foreign.add(locale);
          else FORMAT.checkTarget?.({ meta: target.meta, sourceMeta, locale }, { file: displayPath(catalogPath(locale)) });
        } catch {
          unread.add(locale);
        }
      }
    }
    return unread;
  }

  return {
    ctx, source, sourceMeta, sourceFlat, lock, discovered, selected, targets, foreign, sourceForLocale, sourceHashes,
    newDelta, changedDelta, removed, unreadable, skippedFiles, notAdopted, plans, unreadableNote, strandedNote, sortOutUnselected, untranslated, keptNotes, lacking,
  };
}

// The plural groups that targets keep although they lack categories their
// language uses, as one line (see lackingNote in ./plurals.mjs), or "". A
// run and --check name the groups they do not send; --adopt every group it
// records.
function lackingCategories(ctx, plans) {
  if (!ctx.pluralKeys.size) return "";
  const found = [];
  for (const { locale, allowedKeys, existingFlat, keysToTranslate } of plans) {
    const categories = pluralCategories(locale);
    const sent = new Set(ADOPT ? [] : keysToTranslate);
    for (const key of allowedKeys) {
      if (!ctx.pluralKeys.has(key) || !Object.hasOwn(existingFlat, key) || sent.has(key) || typeof existingFlat[key] !== "string") continue;
      const missing = missingCategories(existingFlat[key], categories);
      if (missing.length) found.push({ label: ctx.label(locale), key, missing });
    }
  }
  return lackingNote(found);
}

// --- Main -----------------------------------------------------------------
async function run(ctx) {
  const unit = planCatalog(ctx);
  const {
    lock, sourceFlat, sourceHashes, sourceForLocale, notAdopted, skippedFiles, unreadable, discovered, selected, foreign, targets,
    newDelta, changedDelta, removed, plans, unreadableNote, strandedNote, sortOutUnselected, untranslated, keptNotes,
  } = unit;

  if (ADOPT) {
    // The files --locales leaves out are sorted out as for a run, also for a
    // dry run, whose plan must be the one an adoption carries out.
    const unread = sortOutUnselected(true);
    adoptExisting(ctx, {
      plans, lock, sourceFlat, sourceHashes, sourceForLocale, notAdopted, skippedFiles, unreadable, unread,
      notSelected: discovered.filter((locale) => !selected.has(locale) && !foreign.has(locale)),
      unprocessed: new Set([...discovered, ...targets].filter((locale) => !foreign.has(locale))),
      dryRun: Boolean(args["dry-run"]),
    });
    if (unreadable.length) throw new Fatal(unreadableNote);
    return;
  }

  if (args.check) {
    const delta = [...newDelta, ...changedDelta];
    const checkSharedLock = args.locales === undefined;
    if (checkSharedLock && delta.length) console.log("[translate] Delta keys:", delta.join(", "));
    if (checkSharedLock && removed.length) console.log("[translate] Removed source keys:", removed.join(", "));
    const pending = plans.filter(({ keysToTranslate, hasOrphans }) => keysToTranslate.length || hasOrphans);
    if (pending.length > 0) {
      console.log("[translate] Locales needing updates:", pending.map(({ locale }) => locale).join(", "));
    }
    if (unreadable.length) console.log(`[translate] ${unreadableNote}`);
    if (skippedFiles.length) console.log(`[translate] ${skippedNote(skippedFiles)}`);
    // Skipped files are not catalogs, so they are never pending. When they
    // were the only files found there is no target to bring up to date.
    if (skippedFiles.length && !plans.length && !unreadable.length) {
      console.log("[translate] No target catalogs to check.");
      return;
    }
    if (strandedNote || unreadable.length || pending.length || (checkSharedLock && (delta.length || removed.length))) process.exit(1);
    console.log("[translate] All selected locales up to date.");
    return;
  }

  const dryRun = Boolean(args["dry-run"]);
  const { perLocale, skipped, totalIn, totalOut, totalCost, endpointShown } = await translateUnits([unit], dryRun);

  const summary = renderSummary({
    provider: PROVIDER.name === "anthropic" ? null : PROVIDER.label,
    endpoint: PROVIDER.endpoint,
    endpointInStdout: !endpointShown,
    model: MODEL,
    processed: perLocale.length,
    skipped,
    totalIn,
    totalOut,
    totalCost,
    perLocale,
    dryRun,
    newKeys: newDelta.length,
    modifiedKeys: changedDelta.length,
    skippedFiles,
    warning: strandedNote,
    notes: [untranslated, ...keptNotes, unit.lacking, unit.noRules].filter(Boolean),
  });
  console.log("[translate] ──────────────────────────────────────");
  console.log(summary.stdout);
  if (STEP_SUMMARY && !dryRun) writeFileSync(STEP_SUMMARY, summary.markdown, { flag: "a" });
  if (!dryRun || args["summary-path"]) writeFileSync(SUMMARY_FILE, summary.markdown);
  if (unreadable.length) throw new Fatal(unreadableNote);
}

// --- Several files per locale ---------------------------------------------
// Every namespace is planned as a catalog of its own (planCatalog), with its
// own lock file, before anything is sent. Then one queue translates them
// all, and one summary covers them.
async function runNamespaces() {
  const layout = CATALOGS;
  const { namespaces, excluded, nested } = namespaceSources(layout);
  const leftover = leftoverLock({ layout, namespaces, cwd: CWD, configPath: __paths.config ? __paths.configPath : null, show: displayPath });
  if (leftover.stop) throw new Fatal(leftover.stop);
  if (leftover.note) console.log(`[translate] ${leftover.note}`);
  if (excluded.length) console.log(`[translate] ${excludedNote(layout, excluded, displayPath)}`);
  const nestedNote = nested.length ? nestedDirectoriesNote(nested, displayPath) : "";
  if (nestedNote) console.warn(`[translate] ${nestedNote}`);
  const unknownContext = Object.keys(config.namespaceContext ?? {}).filter((name) => !namespaces.includes(name));
  if (unknownContext.length) {
    console.warn(`[translate] "namespaceContext" in ${CONFIG_PATH} names ${unknownContext.join(", ")}, which ${unknownContext.length === 1 ? "is not a namespace" : "are not namespaces"}. With several files per locale its keys are namespaces, the file names in ${displayPath(layout.sourceDir)}: ${namespaces.join(", ")}.`);
  }
  let survey;
  try {
    survey = layout.survey(layout.readCatalogs(namespaces));
  } catch (error) {
    if (error.code) throw error;
    throw new Fatal(error.message);
  }
  if (survey.orphans.length) console.log(`[translate] ${orphansNote(layout, survey.orphans, displayPath)}`);

  const units = namespaces.map((ns, index) => planCatalog(namespaceContext(layout, ns, survey.targets, index === 0)));
  const width = Math.max(6, ...units.flatMap(({ ctx, plans }) => plans.map(({ locale }) => ctx.label(locale).length)));
  for (const { ctx } of units) ctx.width = width;
  if (!units.some(({ targets, strandedNote }) => targets.length || strandedNote)) {
    console.log(`[translate] No target locales found — add one with \`autoglot add <locale>\` (files are named ${layout.pattern} in ${displayPath(layout.dir)}).`);
  }
  const unreadable = units.flatMap(({ ctx, unreadable }) => unreadable.map((locale) => ctx.label(locale)));
  const unreadableNote = unreadable.length
    ? `${unreadable.length} target ${unreadable.length === 1 ? "catalog" : "catalogs"} could not be read and ${unreadable.length === 1 ? "was" : "were"} left untouched: ${unreadable.join(", ")}. Fix the ${unreadable.length === 1 ? "file" : "files"} named above and run again.`
    : "";
  const skippedFiles = units.flatMap(({ skippedFiles }) => skippedFiles);

  if (ADOPT) {
    for (const unit of units) {
      const { ctx, plans, lock, sourceFlat, sourceHashes, sourceForLocale, notAdopted, skippedFiles, unreadable, discovered, selected, foreign, targets } = unit;
      adoptExisting(ctx, {
        plans, lock, sourceFlat, sourceHashes, sourceForLocale, notAdopted, skippedFiles, unreadable, unread: unit.sortOutUnselected(true),
        notSelected: discovered.filter((locale) => !selected.has(locale) && !foreign.has(locale)),
        unprocessed: new Set([...discovered, ...targets].filter((locale) => !foreign.has(locale))),
        dryRun: Boolean(args["dry-run"]),
      });
    }
    if (unreadable.length) throw new Fatal(unreadableNote);
    return;
  }

  // Targets that hold translations their namespace's lock file records
  // nothing of: a run would translate all of them again and overwrite them.
  // Decided for each namespace and locale, so a lock file that --adopt wrote
  // for some locales still guards the others. Every target counts, also one
  // that --locales leaves out: once a run of another locale writes the lock
  // file, nothing would stop the next run. An empty lock file starts its
  // namespace from scratch.
  const firstContact = units.filter(({ ctx }) => !emptyLockFile(ctx.lockFile)).map((unit) => ({
    ctx: unit.ctx,
    locales: unrecordedTargets({ layout: unit.ctx.layout, lock: unit.lock, source: { messages: unit.source, meta: unit.sourceMeta }, sourcePath: unit.ctx.sourceFile }),
  })).filter(({ locales }) => locales.length);
  const firstContactFiles = listed(firstContact.map(({ ctx, locales }) => `${listed(locales.map((locale) => ctx.label(locale)))} (${displayPath(ctx.lockFile)})`));
  const firstContactReport = firstContact.length
    ? `Target files already hold translations that their lock file does not record: ${firstContactFiles}. A run stops until \`npx autoglot --adopt\` records them as current, or, for a namespace that has no lock file yet, until an empty one is created to translate it again.`
    : "";

  if (args.check) {
    const checkSharedLock = args.locales === undefined;
    let stale = false;
    for (const { ctx, newDelta, changedDelta, removed, plans, unreadable, strandedNote } of units) {
      const delta = [...newDelta, ...changedDelta];
      if (checkSharedLock && delta.length) console.log(`[translate] Delta keys (${ctx.namespace}):`, delta.join(", "));
      if (checkSharedLock && removed.length) console.log(`[translate] Removed source keys (${ctx.namespace}):`, removed.join(", "));
      const pending = plans.filter(({ keysToTranslate, hasOrphans }) => keysToTranslate.length || hasOrphans);
      if (pending.length > 0) console.log(`[translate] Locales needing updates (${ctx.namespace}):`, pending.map(({ locale }) => locale).join(", "));
      if (strandedNote || unreadable.length || pending.length || (checkSharedLock && (delta.length || removed.length))) stale = true;
    }
    if (unreadable.length) console.log(`[translate] ${unreadableNote}`);
    if (skippedFiles.length) console.log(`[translate] ${skippedNote(skippedFiles)}`);
    if (firstContactReport) console.log(`[translate] ${firstContactReport}`);
    if (skippedFiles.length && !units.some(({ plans }) => plans.length) && !unreadable.length) {
      console.log("[translate] No target catalogs to check.");
      return;
    }
    if (stale) process.exit(1);
    console.log("[translate] All selected locales up to date.");
    return;
  }

  const dryRun = Boolean(args["dry-run"]);
  if (firstContact.length && !dryRun) {
    throw new Fatal(`Target files already hold translations that their lock file does not record: ${firstContactFiles}. This run would translate every key again and overwrite them. Run \`npx autoglot --adopt\` first to record them as current, or, for a namespace that has no lock file yet, create an empty one to translate it again. Nothing was sent or written.`);
  }
  if (firstContactReport) console.log(`[translate] ${firstContactReport}`);
  const { perLocale, skipped, totalIn, totalOut, totalCost, endpointShown } = await translateUnits(units, dryRun);

  const summary = renderSummary({
    provider: PROVIDER.name === "anthropic" ? null : PROVIDER.label,
    endpoint: PROVIDER.endpoint,
    endpointInStdout: !endpointShown,
    model: MODEL,
    processed: perLocale.length,
    skipped,
    totalIn,
    totalOut,
    totalCost,
    perLocale,
    dryRun,
    newKeys: units.reduce((sum, { newDelta }) => sum + newDelta.length, 0),
    modifiedKeys: units.reduce((sum, { changedDelta }) => sum + changedDelta.length, 0),
    skippedFiles,
    warning: units.map(({ strandedNote }) => strandedNote).filter(Boolean).join(" "),
    namespaces,
    notes: [nestedNote, firstContactReport, ...units.flatMap(({ lacking, noRules }) => [lacking, noRules])].filter(Boolean),
  });
  console.log("[translate] ──────────────────────────────────────");
  console.log(summary.stdout);
  if (STEP_SUMMARY && !dryRun) writeFileSync(STEP_SUMMARY, summary.markdown, { flag: "a" });
  if (!dryRun || args["summary-path"]) writeFileSync(SUMMARY_FILE, summary.markdown);
  if (unreadable.length) throw new Fatal(unreadableNote);
}

// The catalog of one namespace: what a config with "files" naming its file
// (<dir>/[locale]/<ns><ext>) and "lockFile" naming its lock file resolves to.
// `targets` are the locale directories that are targets (see survey()).
function namespaceContext(layout, ns, targets, first) {
  const paths = { ...__paths, source: layout.sourceFor(ns), lockFile: layout.lockFor(ns), files: join(layout.dir, "[locale]", `${ns}${layout.ext}`) };
  return { ...catalogContext(paths, layout.layoutFor(ns, targets), ns), first };
}

// The namespaces of the source locale's directory, or a one-line error.
function namespaceSources(layout) {
  let found;
  try {
    found = layout.discover();
  } catch (error) {
    if (error.code) throw error;
    throw new Fatal(error.message);
  }
  if (!found.exists) {
    throw new Fatal(`Source directory not found: ${displayPath(layout.sourceDir)}. With "files" naming several files per locale, each ${layout.ext} file there is a namespace. Set "source" in ${CONFIG_PATH} (with [namespace] as the file name) or pass --source=<path>.`);
  }
  if (!found.namespaces.length) {
    throw new Fatal(`No source catalogs in ${displayPath(layout.sourceDir)}: with "files" naming several files per locale, each ${layout.ext} file there is a namespace.`);
  }
  return found;
}

// "a", "a and b", "a, b and c".
function listed(items) {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0] ?? "";
}

// --- Translating -----------------------------------------------------------
// Translates and writes the planned targets of one or more catalogs, then
// saves each catalog's lock file. Returns the numbers for the summary.
async function translateUnits(units, dryRun) {
  // A target that is not translated must get no lock history it did not
  // have; see sortOutUnselected().
  for (const unit of units) unit.unread = unit.sortOutUnselected(!dryRun);

  // The plural categories each target's groups are translated into, from
  // this Node.js: every target in a dry run, the ones that send a group in a
  // run. A language this Node.js has no plural rules for gets other alone, as
  // Android's ICU gives it, and is named once in the run and its summary.
  // A Node.js without plural rules at all (small-icu) would give every
  // language other alone: a run that would send a group stops before
  // anything is sent, and so does its dry run.
  if (!pluralRulesComplete() && units.some(({ ctx, plans }) => plans.some(({ keysToTranslate }) => keysToTranslate.some((key) => ctx.pluralKeys.has(key))))) {
    throw new Fatal(noPluralRulesMessage());
  }
  for (const unit of units) {
    const { ctx, plans } = unit;
    unit.noRules = "";
    if (!ctx.pluralKeys.size) continue;
    const shown = plans.filter(({ keysToTranslate }) => dryRun || keysToTranslate.some((key) => ctx.pluralKeys.has(key)));
    if (!shown.length) continue;
    const each = shown.map(({ locale }) => `${ctx.label(locale)} ${pluralCategories(locale).join(", ")}`);
    console.log(`[translate] Plural categories (${cldrVersion()}): ${each.join("; ")}`);
    const unknown = shown.filter(({ locale }) => !hasPluralRules(locale)).map(({ locale }) => ctx.label(locale));
    if (unknown.length) {
      unit.noRules = `This Node.js has no plural rules for ${listed(unknown)} (Intl.PluralRules, ${cldrVersion()}): plural groups are translated into ${unknown.length === 1 ? "it" : "them"} with the category other alone, as Android does for a language its ICU has no rules for.`;
      console.log(`[translate] ${unit.noRules}`);
    }
  }

  // The endpoint is printed once on stdout: before the first request when
  // there is one, otherwise with the summary. The markdown always has it.
  let endpointShown = false;
  if (!dryRun && units.some(({ plans }) => plans.some(({ keysToTranslate }) => keysToTranslate.length))) {
    try {
      API_KEY = requireApiKey(PROVIDER);
    } catch (err) {
      console.error(`[translate] ${err.message}`);
      process.exit(1);
    }
    // Name a non-default endpoint before the first request, so a call that
    // fails still shows where it went.
    if (PROVIDER.endpoint) {
      console.log(`[translate] Endpoint: ${PROVIDER.endpoint}`);
      endpointShown = true;
    }
  }

  for (const { ctx, targets } of units) if (!dryRun && targets.length) mkdirSync(ctx.messagesDir, { recursive: true });

  // Per-locale work runs in parallel up to LOCALE_CONCURRENCY. Each locale
  // writes its own file, so there's no contention. Aggregation into
  // perLocale/totals happens at synchronous points (push, +=) which are
  // safe in single-threaded JS.
  const perLocale = [];
  let totalIn = 0, totalOut = 0, totalCost = 0, skipped = 0;
  const limit = pLimit(LOCALE_CONCURRENCY);

  async function processLocale({ ctx, sourceFlat, sourceMeta }, { locale, targetPath, existing, existingMeta, filteredSource, keysToTranslate, hasOrphans, kept }) {
    const save = (merged) => {
      for (const path of kept) {
        const leaf = path[path.length - 1];
        const from = path.slice(0, -1).reduce((node, key) => node[key], existing);
        setOwn(path.slice(0, -1).reduce((node, key) => node[key], merged), leaf, from[leaf]);
      }
      const text = serializeCatalog(merged, { meta: existingMeta, sourceMeta, locale }, ctx.label(locale));
      // One directory per locale: a new locale gets its directory now.
      if (ctx.layout.localeDirs) mkdirSync(dirname(targetPath), { recursive: true });
      // In the target's own encoding where the format has a choice.
      writeFileSync(targetPath, catalogBytes(FORMAT, text, existingMeta));
    };
    if (keysToTranslate.length === 0) {
      if (!hasOrphans) {
        verbose(`[translate] ${ctx.label(locale).padEnd(ctx.width)} → up to date (skipped)`);
        skipped++;
        return;
      }
      if (dryRun) {
        verbose(`[translate] ${ctx.label(locale).padEnd(ctx.width)} → would remove orphan keys (dry-run)`);
        perLocale.push({ namespace: ctx.namespace, locale, keys: 0, inTok: 0, outTok: 0, cost: 0 });
        return;
      }
      save(mergeOrdered(filteredSource, existing, {}));
      verbose(`[translate] ${ctx.label(locale).padEnd(ctx.width)} → removed orphan keys`);
      perLocale.push({ namespace: ctx.namespace, locale, keys: 0, inTok: 0, outTok: 0, cost: 0 });
      return;
    }

    if (dryRun) {
      verbose(`[translate] ${ctx.label(locale).padEnd(ctx.width)} → ${keysToTranslate.length} keys (dry-run)`);
      perLocale.push({ namespace: ctx.namespace, locale, keys: keysToTranslate.length, inTok: 0, outTok: 0, cost: 0 });
      return;
    }

    // A plural group counts as the number of branches its reply has, so a
    // chunk of groups is not cut off at the output limit. A catalog without
    // groups is chunked exactly as it always was.
    const chunks = ctx.pluralKeys.size
      ? chunkByWeight(keysToTranslate, CHUNK_SIZE, (key) => (ctx.pluralKeys.has(key) ? pluralCategories(locale).length : 1))
      : chunk(keysToTranslate, CHUNK_SIZE);
    const translations = {};
    let usageIn = 0, usageOut = 0;
    for (const [idx, keys] of chunks.entries()) {
      const payload = Object.fromEntries(keys.map((k) => [k, sourceFlat[k]]));
      if (chunks.length > 1) {
        verbose(`[translate] ${ctx.label(locale).padEnd(ctx.width)} → chunk ${idx + 1}/${chunks.length} (${keys.length} keys)`);
      }
      const { translations: t, usage } = await translate(ctx, locale, payload);
      for (const [key, value] of Object.entries(t)) setOwn(translations, key, value);
      usageIn += usage.input_tokens;
      usageOut += usage.output_tokens;
    }

    save(mergeOrdered(filteredSource, existing, translations));

    const cost = PRICE ? (usageIn / 1e6) * PRICE.input + (usageOut / 1e6) * PRICE.output : 0;
    totalIn += usageIn;
    totalOut += usageOut;
    totalCost += cost;
    perLocale.push({ namespace: ctx.namespace, locale, keys: keysToTranslate.length, inTok: usageIn, outTok: usageOut, cost });
    verbose(`[translate] ${ctx.label(locale).padEnd(ctx.width)} → ${keysToTranslate.length} keys | in: ${usageIn} out: ${usageOut} | ${formatCost(cost, 5)}`);
  }

  // One queue for every catalog's targets: the first failure stops the
  // scheduling of all of them, and the ones in flight finish.
  let failure;
  const results = await Promise.all(units.flatMap((unit) => unit.plans.map((plan) => limit(async () => {
    if (failure) return;
    try {
      await processLocale(unit, plan);
      return [unit, plan.locale, plan.allowedKeys];
    } catch (reason) {
      // Set this before the limiter frees the slot for the next locale.
      failure ??= { reason };
    }
  }))));
  // Sort perLocale alphabetically so the summary table is stable across runs
  // (parallel completion order would otherwise scramble it).
  perLocale.sort((a, b) => (a.namespace ?? "").localeCompare(b.namespace ?? "") || a.locale.localeCompare(b.locale));

  // Each catalog saves its lock file with the targets it completed. One lock
  // file that cannot be written does not keep the others from recording
  // what was paid for: the first such error is thrown once all are saved.
  let saveError;
  for (const unit of dryRun ? [] : units) {
    const { ctx, lock, discovered, targets, foreign, plans, sourceForLocale, sourceHashes, removed, unread } = unit;
    const completed = new Map(results.filter((result) => result?.[0] === unit).map(([, locale, keys]) => [locale, keys]));
    if (!failure || completed.size) {
      const unprocessed = new Set([...discovered, ...targets].filter((locale) => !completed.has(locale) && !foreign.has(locale)));
      try {
        // A run that found no target it could read has no reason to forget a
        // hash: its source may be the wrong file, or read in the wrong format.
        if (!saveLock(ctx, lock, sourceForLocale, sourceHashes, removed, completed, unprocessed, { keepHistory: !plans.length, unread })) {
          console.log(`[translate] ${displayPath(ctx.lockFile)} left unchanged: this run found no target catalog it could read, and saving the lock would drop the hashes it records for keys the source does not have.`);
        }
      } catch (error) {
        if (!failure && !saveError) {
          saveError = error;
          continue;
        }
        console.error(`[translate] Could not save translation progress: ${error.message}`);
      }
    }
  }
  if (failure) throw failure.reason;
  if (saveError) throw saveError;
  return { perLocale, skipped, totalIn, totalOut, totalCost, endpointShown };
}

// --- Adopting existing translations (--adopt) ------------------------------
// Records the translations the target files already hold as translations of
// the current source text, so the next run sends only what is missing. It
// reads the catalogs and writes the lock file through saveLock(), the same
// way a run does: a locale is saved as completed, except for the keys it has
// to keep pending. No provider is called and no catalog file is written.
function adoptExisting(ctx, { plans, lock, sourceFlat, sourceHashes, sourceForLocale, unprocessed, notSelected, notAdopted, skippedFiles, unreadable, unread, dryRun }) {
  const say = (line) => console.log(`[translate] ${line}`);
  const lockName = displayPath(ctx.lockFile);
  const hasHistory = Object.keys(lock.hashes).length > 0 || Object.keys(lock.localeHashes ?? {}).length > 0;
  const includeChanged = args["include-changed"] === true;
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const perLocale = (rows, field) => rows.filter((row) => row[field]).map((row) => `${row.locale} ${row[field]}`).join(", ");

  const rows = plans.map((plan) => {
    const sorted = classifyAdoption({
      keys: plan.allowedKeys,
      source: sourceFlat,
      target: plan.existingFlat,
      sourceHashes,
      recorded: (key) => recordedHash(lock, plan.locale, key),
      includeChanged,
      allowEmpty: ALLOW_EMPTY,
    });
    const targetOnly = Object.keys(plan.existingFlat).filter((key) => !Object.hasOwn(plan.allowedFlat, key) && !plan.keptKeys.has(key)).length;
    const settled = new Set([...sorted.current, ...sorted.adopt]);
    return {
      locale: plan.locale, keys: plan.allowedKeys, existing: plan.existingFlat, sorted, targetOnly,
      adopted: sorted.adopt.length, current: sorted.current.length, missing: sorted.missing.length,
      empty: sorted.empty.length, changed: sorted.changed.length, identical: sorted.identical, staleAdopted: sorted.staleAdopted,
      // What the next run sends: the keys the target lacks and the keys that
      // are still not recorded as current.
      next: plan.allowedKeys.filter((key) => !Object.hasOwn(plan.existingFlat, key) || !settled.has(key)).length,
    };
  });
  // Every key a locale has to keep pending holds the shared hash back, as for
  // a locale a run leaves out. That includes a key the target lacks: it then
  // stays pending by its hash, not only by its absence, so a value that later
  // appears in the file by other means (an extraction tool, a merge, a hand
  // edit) is still sent. The locales that have the key record it as their own
  // until the one that lacks it is translated.
  const held = new Map(rows.map(({ locale, sorted, existing }) => [locale, {
    keep: new Set([...sorted.held, ...sorted.free]),
    inFile: new Set(Object.keys(existing)),
  }]));
  const total = (field) => rows.reduce((sum, row) => sum + row[field], 0);
  const adopted = total("adopted");

  if (ctx.first) say(`Adopting existing translations${dryRun ? " (dry-run)" : ""}: no provider request, no catalog file is written.`);
  if (ctx.namespace !== null) say(`Namespace ${ctx.namespace} (${lockName}):`);
  if (!hasHistory && rows.length) {
    say(`${lockName} ${existsSync(ctx.lockFile) ? "has no history" : "does not exist yet"}, so there is nothing to compare against: every translation found is accepted as a translation of the current source text.`);
  }
  if (rows.length) {
    const columns = [["locale", "locale"], ["adopted", "adopted"], ["current", "already current"], ["missing", "missing"], ["empty", "empty"], ["changed", "source changed"], ["targetOnly", "target-only"]];
    const width = ([field, title]) => Math.max(title.length, ...rows.map((row) => String(row[field]).length));
    const line = (cell) => columns.map((column, index) => (index === 0 ? cell(column).padEnd(width(column)) : cell(column).padStart(width(column)))).join("  ");
    say(line(([, title]) => title));
    for (const row of rows) say(line(([field]) => String(row[field])));
  } else {
    say("No target catalog to adopt.");
  }

  if (adopted === 0) {
    say(`Nothing to adopt. ${lockName} was left as it is.`);
  } else if (dryRun) {
    say(`Would adopt ${count(adopted, "translation")} in ${count(rows.filter((row) => row.adopted).length, "locale")} (dry-run: ${lockName} was not written).`);
  } else {
    const completed = new Map(rows.map(({ locale, keys }) => [locale, keys]));
    saveLock(ctx, lock, sourceForLocale, sourceHashes, [], completed, new Set([...unprocessed].filter((locale) => !completed.has(locale))), { held, unread });
    say(`Adopted ${count(adopted, "translation")} in ${count(rows.filter((row) => row.adopted).length, "locale")} → ${lockName}`);
  }

  if (total("staleAdopted")) {
    say(`${count(total("staleAdopted"), "adopted translation")} ${total("staleAdopted") === 1 ? "belongs" : "belong"} to a key whose source text changed since the lock recorded it (--include-changed): ${perLocale(rows, "staleAdopted")}. Check that they still match the source.`);
  }
  if (total("changed")) {
    say(`Not adopted: ${count(total("changed"), "key")} whose source text changed since the lock recorded it (${perLocale(rows, "changed")}). The translation may be out of date, so the next run translates it again. To accept those translations as current, run --adopt --include-changed.`);
  }
  if (total("empty")) {
    say(`Not adopted: ${count(total("empty"), "key")} with an empty value in the target (${perLocale(rows, "empty")}).${ALLOW_EMPTY ? "" : ' Set "allowEmptyTranslations": true in the config if empty translations are intended.'}`);
  }
  if (total("identical")) {
    say(`${count(total("identical"), "adopted value")} ${total("identical") === 1 ? "is" : "are"} identical to the source text (${perLocale(rows, "identical")}). autoglot cannot tell an untranslated copy from a translation; adopted keys are not sent again until their source text changes.`);
  }
  for (const { file, locale, total: keys, extra } of notAdopted) {
    say(`Not adopted: ${file} (see the warning above). If it is a translation of ${displayPath(ctx.sourceFile)}, add "locales": [..., "${locale}"] to ${displayPath(CONFIG_PATH)} and run --adopt again. Be aware that the next run then removes the ${extra} of its ${count(keys, "message")} that the source catalog does not have.`);
  }
  if (notSelected.length) say(`Not selected, not adopted: ${notSelected.join(", ")}.`);

  if (rows.length) {
    // A dry run writes nothing: what it predicts follows an adoption. A
    // catalog that could not be read is not counted, and is named below.
    const scope = unreadable.length ? " for the locales above" : args.locales === undefined ? "" : " for the selected locales";
    const next = dryRun ? `After adopting, the next run${scope} would send` : `The next run${scope} sends`;
    say(total("next")
      ? `${next} ${count(total("next"), "key")}: ${perLocale(rows, "next")}.`
      : `${next} nothing${unreadable.length ? "" : `: every key ${dryRun ? "would be" : "is"} recorded as translated`}.`);
  }
  if (total("targetOnly")) {
    say(`The next run also removes ${count(total("targetOnly"), "target-only key")} (keys the source catalog does not have, or that are outside the locale's namespaces): ${perLocale(rows, "targetOnly")}. Add them to the source first if they should stay.`);
  }
  if (skippedFiles.length) say(skippedNote(skippedFiles));
}

// --- Provider call --------------------------------------------------------
// Everything provider-independent lives here: the prompt, the 429 back-off,
// the retry-once on a missing or invalid structured reply, and the placeholder
// and line-break validation. The wire format is in ./providers/.
//
// Every provider is asked for a forced tool/function call (structured output)
// so the model can't corrupt the wire format with unescaped characters (e.g. a
// Lithuanian translation closing a quoted word with ASCII " instead of U+201D).
// A reply without a usable call is retried once and then fails; prose is never
// scraped for translations.
async function translate(ctx, locale, payload, attempt = 1, rateAttempt = 0, usage = { input_tokens: 0, output_tokens: 0 }) {
  const localeName = languageName(ctx, locale);
  let sourceLanguage = "the source language";
  try {
    if (ctx.layout.legacyJson) sourceLanguage = LOCALE_DISPLAY.of(basename(ctx.sourceFile, ".json"));
    else if (ctx.layout.sourceLocale) sourceLanguage = languageName(ctx, ctx.layout.sourceLocale);
  } catch { /* the source file can have a name other than a locale code */ }
  // With several files per locale, the namespace is the file's.
  const namespaces = ctx.namespace === null ? new Set(Object.keys(payload).map((k) => k.split(".")[0])) : [ctx.namespace];
  const nsCtx = [...namespaces]
    .map((n) => `- ${n}: ${(hasOwnKey(config.namespaceContext, n) && config.namespaceContext[n]) || "application copy"}`)
    .join("\n");
  const label = ctx.label(locale);

  const glossary = Array.isArray(config.glossary) && config.glossary.length
    ? ` Keep these product names verbatim: ${config.glossary.join(", ")}.`
    : "";
  // A request with plural groups asks for the target's categories (see
  // ./plurals.mjs). Any other request is exactly what it always was.
  const plural = Object.keys(payload).some((key) => ctx.pluralKeys.has(key));
  const categories = plural ? pluralCategories(locale) : null;
  const single = plural ? singleNumberCategories(locale) : null;
  const pluralLine = plural ? pluralHint(localeName, categories, single) : "";

  const system = `You are a professional localization engineer. Translate values from ${sourceLanguage} into ${localeName}. Preserve all placeholders like {name}, {count} exactly. Preserve ICU plural syntax verbatim ({count, plural, one {...} other {...}} — never translate one/other/few/many/zero or the # symbol). Preserve line breaks as actual newline characters, not literal backslash-n sequences.${FORMAT.promptHint ?? ""}${pluralLine}${glossary} Call the emit_translations tool with every input key mapped to its translated string — do not write prose outside the tool call.`;

  const user = `Target locale: ${localeName} (${locale}).\nNamespace context:\n${nsCtx}\n\nTranslate:\n${JSON.stringify(payload, null, 2)}`;

  let reply;
  try {
    reply = await PROVIDER.request({
      model: MODEL,
      system,
      user,
      toolDescription: `Emit ${localeName} translations keyed by the exact input dotted keys.`,
      apiKey: API_KEY,
      baseUrl: PROVIDER.baseUrl,
      maxOutputTokens: PROVIDER.maxOutputTokens,
      temperature: PROVIDER.temperature,
      options: PROVIDER.options,
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.status === null) {
      // No HTTP error to show: the network failed, the body was unreadable,
      // or the provider refused or blocked the request. None is worth a retry.
      const hint = error.body === "unreachable" && PROVIDER.def.unreachableHint ? ` ${PROVIDER.def.unreachableHint}` : "";
      throw new Fatal(`${PROVIDER.label}: ${label}: ${scrub(error.message)}${hint}`);
    }
    if (error.status === 429 && !error.retryable) {
      throw new Fatal(`${PROVIDER.label}: ${label}: quota or billing limit reached (429). Waiting will not clear it. ${scrub(error.body)}`);
    }
    if (error.status === 429 && rateAttempt < RATE_LIMIT_MAX_RETRIES) {
      const retryAfterSec = retryWait(error);
      console.warn(`[translate] ${label}: rate limited (429), sleeping ${retryAfterSec}s (retry ${rateAttempt + 1}/${RATE_LIMIT_MAX_RETRIES})`);
      await sleep(retryAfterSec * 1000 + 500);
      return translate(ctx, locale, payload, attempt, rateAttempt + 1, usage);
    }
    throw new Error(`${PROVIDER.label} API ${error.status}: ${scrub(error.body)}`);
  }

  usage.input_tokens += reply.usage.input_tokens;
  usage.output_tokens += reply.usage.output_tokens;
  // A cut-off reply is incomplete by definition. Asking again with the same
  // limit would cut it off again, so fail now instead of paying for a retry.
  if (reply.truncated) {
    const limit = PROVIDER.maxOutputTokens ? `the ${PROVIDER.maxOutputTokens}-token output limit` : "the model's output limit";
    throw new Error(`${label}: ${PROVIDER.label} stopped at ${limit} before finishing ${Object.keys(payload).length} keys. Nothing was written for this locale. Lower "chunkSize" (now ${CHUNK_SIZE}) or raise "maxOutputTokens" in translate.config.json.`);
  }
  if (!reply.translations) {
    // Anthropic wording is kept as it always was; other providers name themselves.
    const missing = PROVIDER.name === "anthropic" ? "tool_use block" : `emit_translations call from ${PROVIDER.label}`;
    if (attempt >= 2) throw new Error(`${label}: no ${missing} in response\nRaw:\n${scrub(reply.raw)}`);
    console.warn(`[translate] ${label} → missing ${missing}, retrying once`);
    return translate(ctx, locale, payload, attempt + 1, rateAttempt, usage);
  }
  const translations = reply.translations;
  // Validation errors name the provider too, except for Anthropic, whose
  // messages stay exactly as they were.
  const where = PROVIDER.name === "anthropic" ? label : `${label} (${PROVIDER.label})`;

  // A plural group's reply in the form the writer reads (see ./plurals.mjs).
  const written = {};
  for (const key of Object.keys(payload)) {
    if (!Object.hasOwn(translations, key) || typeof translations[key] !== "string") {
      if (attempt < 2) return translate(ctx, locale, payload, attempt + 1, rateAttempt, usage);
      throw new Error(`${where}: model omitted a translation for '${key}'`);
    }
    if (ctx.pluralKeys.has(key)) {
      // Each branch on its own: categories, placeholders, empty text and
      // line breaks, retried once like any other mismatch.
      const checked = checkPluralReply(String(payload[key]), translations[key], {
        categories, single, allowEmpty: ALLOW_EMPTY, check: (source, translation, extra) => placeholderMismatch(ctx, key, source, translation, extra),
      });
      if (checked.problem) {
        if (attempt < 2) return translate(ctx, locale, payload, attempt + 1, rateAttempt, usage);
        throw new Error(pluralProblem(where, key, checked.problem, localeName));
      }
      written[key] = checked.value;
      continue;
    }
    const mismatch = placeholderMismatch(ctx, key, payload[key], translations[key]);
    if (mismatch !== null) {
      if (attempt >= 2) throw new Error(`${where}: placeholder mismatch on '${key}'. ${mismatch}`);
      return translate(ctx, locale, payload, attempt + 1, rateAttempt, usage);
    }
    // An empty string for real text is a dropped translation, not a translation.
    if (!ALLOW_EMPTY && typeof payload[key] === "string" && payload[key].trim() !== "" && translations[key].trim() === "") {
      if (attempt < 2) return translate(ctx, locale, payload, attempt + 1, rateAttempt, usage);
      throw new Error(`${where}: empty translation for '${key}'. Set "allowEmptyTranslations": true in translate.config.json if empty targets are intended.`);
    }
    const sourceBreaks = String(payload[key]).match(/\n/g)?.length ?? 0;
    const translatedBreaks = translations[key].match(/\n/g)?.length ?? 0;
    if (sourceBreaks > 0 && sourceBreaks !== translatedBreaks) {
      if (attempt < 2) return translate(ctx, locale, payload, attempt + 1, rateAttempt, usage);
      throw new Error(`${where}: newline mismatch on '${key}'`);
    }
  }

  return { translations: Object.fromEntries(Object.keys(payload).map((key) => [key, Object.hasOwn(written, key) ? written[key] : translations[key]])), usage };
}

// Null when a translation keeps the placeholders of its source, else the
// details for the error. The format compares the two itself when it can
// (.strings: what a translation of plain text may hold depends on the
// source); otherwise any of the format's readings of the translation must
// equal one of the source's. `extra` is passed on for a plural branch: its
// category, and mayOmit for a form that stands for one number.
function placeholderMismatch(ctx, key, source, translation, extra = {}) {
  if (FORMAT.checkPlaceholders) return FORMAT.checkPlaceholders(String(source), translation, { key, sourceMeta: ctx.sourceMeta, ...extra });
  const srcSets = placeholdersOf(source);
  const outSets = placeholdersOf(translation);
  if (srcSets.some((a) => outSets.some((b) => setsEqual(a, b)))) return null;
  return `source=[${[...srcSets[0]].join(",")}] got=[${[...outSets[0]].join(",")}]`;
}

// The error for a plural group whose reply failed checkPluralReply twice.
function pluralProblem(where, key, { kind, category, detail }, language) {
  if (kind === "categories") return `${where}: plural categories on '${key}': ${detail} (the categories of ${language} in ${cldrVersion()})`;
  if (kind === "unreadable") return `${where}: plural message for '${key}' refused: ${detail}`;
  if (kind === "placeholder") return `${where}: placeholder mismatch on '${key}' (${category}). ${detail}`;
  if (kind === "empty") return `${where}: empty translation for '${key}' (${category}). Set "allowEmptyTranslations": true in translate.config.json if empty targets are intended.`;
  return `${where}: newline mismatch on '${key}' (${category})`;
}

// --- Helpers --------------------------------------------------------------
// A provider can echo request details in an error body. Keys are never
// interpolated into our own messages; this covers the provider's text.
function scrub(text) {
  const value = String(text ?? "");
  return API_KEY.length >= 12 ? value.replaceAll(API_KEY, "[redacted]") : value;
}

function resolvePrice(provider, pricing) {
  if (pricing !== undefined) {
    const valid = typeof pricing === "object" && pricing !== null &&
      ["input", "output"].every((field) => Number.isFinite(pricing[field]) && pricing[field] >= 0);
    if (!valid) throw new Error('"pricing" must look like { "input": 1.0, "output": 5.0 } (USD per 1M tokens).');
    return { input: pricing.input, output: pricing.output };
  }
  return provider.name === "anthropic" && Object.hasOwn(PRICING, provider.model) ? PRICING[provider.model] : null;
}

function resolveChunkSize(flag, configured) {
  const [raw, name] = flag !== undefined ? [flag, "--chunk-size"] : [configured, '"chunkSize"'];
  if (raw === undefined) return DEFAULT_CHUNK_SIZE;
  const n = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive integer.`);
  return n;
}

// Seconds to wait after a 429.
function retryWait(error) {
  // Anthropic: exactly what autoglot has always done with the header.
  if (PROVIDER.name === "anthropic") return Number(error.retryAfterHeader) || 60;
  const hinted = parseRetryAfter(error.retryAfterHeader) ?? error.retryAfterBodySec;
  if (hinted === null || hinted === undefined) return 60;
  return Math.min(Math.max(hinted, 0), RATE_LIMIT_MAX_SLEEP_SEC);
}

// "n/a" when the model has no known price, so an unpriced model never throws.
function formatCost(cost, digits) {
  return PRICE ? `$${cost.toFixed(digits)}` : "n/a";
}

function resolvePath(p) {
  return isAbsolute(p) ? p : resolve(CWD, p);
}

function readJSON(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

function displayPath(p) {
  return relative(CWD, p) || p;
}

// Reads a catalog in the project's format. JSON is read as it always was.
function readCatalogFile(p, locale) {
  return readCatalog(FORMAT, p, { file: displayPath(p), locale });
}

// Writes are checked before they reach the disk: the text must read back as
// exactly the messages it was made from, whatever a translation contains.
function serializeCatalog(messages, options, label = options.locale) {
  const text = FORMAT.serialize(messages, options);
  if (FORMAT.name === "json") return text;
  let back;
  try {
    back = JSON.stringify(Object.entries(flatten(FORMAT.parse(text, { file: "output", locale: options.locale }).messages)).sort());
  } catch (error) {
    if (!(error instanceof CatalogError)) throw error;
  }
  if (back !== JSON.stringify(Object.entries(flatten(messages)).sort())) {
    throw new Fatal(`${label}: the ${FORMAT.label} output did not read back as the translations it was written from. Nothing was written for this locale. Please report this at https://github.com/ffcabbar/autoglot/issues.`);
  }
  return text;
}

// A format can know its placeholder syntax better than the {name} check.
// It may offer more than one reading of a value.
function placeholdersOf(value) {
  return FORMAT.placeholderSets?.(value) ?? [extractPlaceholders(value)];
}

function languageName(ctx, locale) {
  if (ctx.layout.legacyJson) return LOCALE_DISPLAY.of(locale) || locale;
  try {
    return LOCALE_DISPLAY.of(locale.replaceAll("_", "-")) || locale;
  } catch {
    return locale;
  }
}

function loadLock(ctx) {
  if (!existsSync(ctx.lockFile)) return { version: 1, source: ctx.lockSource, hashes: {} };
  return parseLockYaml(readFileSync(ctx.lockFile, "utf8"), ctx.lockSource);
}

function recordedHash(lock, locale, key) {
  const overrides = lock.localeHashes?.[locale];
  if (overrides && Object.hasOwn(overrides, key)) return overrides[key];
  return Object.hasOwn(lock.hashes, key) ? lock.hashes[key] : null;
}

// A key that two spellings of one catalog record differently gets null: no
// single hash, so a run sends it. Each of those keys is also added to
// `conflicts` with the hashes the spellings recorded.
function normalizeLocaleHashes(lock, resolveCatalogLocale, conflicts = []) {
  const groups = new Map();
  for (const locale of Object.keys(lock.localeHashes)) {
    const catalog = resolveCatalogLocale(locale);
    if (!groups.has(catalog)) groups.set(catalog, []);
    groups.get(catalog).push(locale);
  }
  return Object.fromEntries([...groups].map(([catalog, aliases]) => {
    if (aliases.length === 1 && aliases[0] === catalog) return [catalog, lock.localeHashes[catalog]];
    const keys = new Set(aliases.flatMap((locale) => Object.keys(lock.localeHashes[locale])));
    // The on-disk spelling may have its own implicit shared history.
    if (!aliases.includes(catalog)) aliases.push(catalog);
    const hashes = Object.fromEntries([...keys].map((key) => {
      // Each saved spelling implicitly inherits shared hashes for its other keys.
      const candidates = new Set(aliases.map((locale) => recordedHash(lock, locale, key)));
      if (candidates.size > 1) conflicts.push({ locale: catalog, key, recorded: [...candidates] });
      return [key, candidates.size === 1 ? candidates.values().next().value : null];
    }));
    return [catalog, hashes];
  }));
}

// Returns false, writing nothing, when `keepHistory` is set and the new lock
// would no longer record a hash the current one records. Locales in `unread`
// keep the per-locale history they have and get none if they have none.
// `held` is only passed by --adopt. For each completed locale, `keep` names
// the keys that do not move to the current source hash: they stay at their
// recorded hash and hold the shared hash back, as for a locale left out.
// `inFile` names the keys its target file holds.
function saveLock(ctx, lock, sourceForLocale, sourceHashes, removed, completed, unprocessed, { keepHistory = false, unread = new Set(), held = null } = {}) {
  // Keep the v1 shared hash until every applicable locale has caught up.
  const pending = new Set();
  for (const locale of unprocessed) {
    for (const key of Object.keys(flatten(sourceForLocale(locale)))) {
      if (recordedHash(lock, locale, key) !== sourceHashes.get(key)) pending.add(key);
    }
  }
  for (const { keep } of held?.values() ?? []) for (const key of keep) pending.add(key);
  const hashes = { ...lock.hashes };
  const changedShared = new Set(removed);
  for (const key of removed) delete hashes[key];
  if (completed.size) {
    for (const [key, h] of sourceHashes) {
      if (pending.has(key) || (Object.hasOwn(hashes, key) && hashes[key] === h)) continue;
      hashes[key] = h;
      changedShared.add(key);
    }
  }

  const localeHashes = {};
  for (const [locale, keys] of completed) {
    const overrides = keys.filter((key) => changedFromShared(key, sourceHashes.get(key)))
      .map((key) => [key, sourceHashes.get(key)]);
    if (held) {
      // Adoption: held keys keep their recorded hash, and so does every key
      // outside this locale's list, because no catalog file was rewritten: its
      // own entries, and a key its file still holds a value of, recorded for
      // an older text, when the shared hash moves (a value outside its
      // namespaces). A key the file does not hold gets no entry: a locale
      // must not gain lock history for messages it does not have.
      const { keep, inFile } = held.get(locale);
      const listed = new Set(keys);
      const own = lock.localeHashes?.[locale] ?? {};
      const previous = [...new Set([...Object.keys(own), ...changedShared])].filter((key) => !listed.has(key) &&
        (Object.hasOwn(own, key) || (inFile.has(key) && recordedHash(lock, locale, key) !== null)));
      overrides.length = 0;
      for (const key of [...keys, ...previous]) {
        const h = keep.has(key) || !listed.has(key) ? recordedHash(lock, locale, key) : sourceHashes.get(key);
        if (changedFromShared(key, h)) overrides.push([key, h]);
      }
    }
    if (overrides.length) localeHashes[locale] = Object.fromEntries(overrides);
  }
  for (const locale of new Set([...unprocessed, ...Object.keys(lock.localeHashes ?? {})])) {
    if (completed.has(locale)) continue;
    if (unread.has(locale) && !Object.hasOwn(lock.localeHashes ?? {}, locale)) continue;
    // A removed key or an out-of-scope namespace can leave an untouched
    // translation on disk, so retain its history when the shared hash moves.
    const previous = lock.localeHashes?.[locale] ?? {};
    const keys = new Set([...Object.keys(previous), ...changedShared]);
    const overrides = [...keys].map((key) => [key, recordedHash(lock, locale, key)])
      .filter(([key, h]) => changedFromShared(key, h));
    if (!overrides.length && !unprocessed.has(locale)) {
      // An absent catalog needs one entry to stay tracked through convergence.
      overrides.push(...Object.entries(previous).slice(0, 1));
    }
    if (overrides.length) localeHashes[locale] = Object.fromEntries(overrides);
  }

  function changedFromShared(key, h) {
    return h !== (Object.hasOwn(hashes, key) ? hashes[key] : null);
  }

  const next = { ...lock, source: ctx.lockSource, hashes, localeHashes };
  if (keepHistory && forgetsHistory(lock, next)) return false;
  mkdirSync(dirname(ctx.lockFile), { recursive: true });
  writeFileSync(ctx.lockFile, dumpLockYaml(next));
  return true;
}

// True when `next` no longer records a hash that `lock` records: a shared
// hash, or a locale's own hash that the shared ones would not give it.
function forgetsHistory(lock, next) {
  return Object.keys(lock.hashes).some((key) => !Object.hasOwn(next.hashes, key)) ||
    Object.entries(lock.localeHashes ?? {}).some(([locale, hashes]) =>
      Object.entries(hashes).some(([key, h]) => recordedHash(next, locale, key) !== h));
}

// loadConfig moved to ./config.mjs (shared with add/doctor; resolves
// config-relative paths so monorepo invocations work from any subdir).

function importLanguineLock(ctx, srcPath, { dryRun }) {
  if (FORMAT.name !== "json") {
    console.error(`[translate] --import-languine reads JSON catalogs only; ${ctx.sourceFile} is ${FORMAT.label}.`);
    process.exit(1);
  }
  if (!existsSync(srcPath)) {
    console.error(`[translate] ${srcPath} not found.`);
    process.exit(1);
  }
  // Languine writes paths relative to the lock's own directory. Fall back to
  // the working directory only when nothing matches there, and never merge
  // entries: a path meant for another catalog must not supply a hash.
  let languine;
  try {
    languine = readFileSync(srcPath, "utf8");
  } catch (error) {
    console.error(error.code === "EISDIR" ? `[translate] ${srcPath} is a directory, not a languine.lock file.` : `[translate] Could not read ${srcPath}: ${error.message}`);
    process.exit(1);
  }
  const all = parseLanguineLock(languine);
  const matching = (base) => all.filter(({ path }) => resolve(base, path) === ctx.sourceFile);
  let files = matching(dirname(srcPath));
  if (!files.length) files = matching(CWD);
  if (!files.length) {
    console.error(`[translate] No entry in ${srcPath} matches ${ctx.sourceFile}. Check --source or --config.`);
    process.exit(1);
  }
  if (files.length > 1) {
    console.error(`[translate] ${files.length} entries in ${srcPath} match ${ctx.sourceFile}: ${files.map(({ path }) => JSON.stringify(path)).join(", ")}. Keep one and run the import again.`);
    process.exit(1);
  }
  if (!existsSync(ctx.sourceFile)) {
    console.error(`[translate] Source file not found: ${ctx.sourceFile}`);
    process.exit(1);
  }
  let source;
  try {
    source = readJSON(ctx.sourceFile);
  } catch (error) {
    console.error(`[translate] Could not read ${ctx.sourceFile} as JSON: ${error.message}`);
    process.exit(1);
  }
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    console.error(`[translate] ${ctx.sourceFile} must contain a JSON object at its root.`);
    process.exit(1);
  }
  const [{ entries, unreadable }] = files;
  const { hashes, arrays, stale } = mapLanguineHashes(source, entries);
  const refusal = lockRefusal(ctx.lockFile);
  if (!dryRun) {
    if (refusal) {
      console.error(`[translate] ${refusal}`);
      process.exit(1);
    }
    const lock = { version: 1, source: ctx.lockSource, hashes };
    try {
      mkdirSync(dirname(ctx.lockFile), { recursive: true });
      writeFileSync(ctx.lockFile, dumpLockYaml(lock));
    } catch (error) {
      if (!error.code) throw error;
      console.error(`[translate] Could not write ${ctx.lockFile}: ${error.message}`);
      process.exit(1);
    }
  }
  console.log(dryRun
    ? `[translate] Dry run, nothing written: would import ${Object.keys(hashes).length} hashes from ${srcPath} → ${ctx.lockFile}`
    : `[translate] Imported ${Object.keys(hashes).length} hashes from ${srcPath} → ${ctx.lockFile}`);
  // Say what was left out so the next run's cost is not a surprise.
  const examples = (keys) => {
    const shown = keys.slice(0, 3).map((key) => JSON.stringify(key)).join(", ");
    return keys.length > 3 ? `${shown} (+${keys.length - 3} more)` : shown;
  };
  const again = dryRun
    ? "would be translated again on the first run after the import"
    : "will be translated again on the next run";
  if (arrays.length) {
    console.log(`[translate] Not imported: ${arrays.length} array entries (autoglot hashes a whole array as one value; those arrays ${again}): ${examples(arrays)}`);
  }
  if (unreadable) {
    console.log(`[translate] Not imported: ${unreadable} lines in ${srcPath} that could not be read (their keys ${again}).`);
  }
  if (stale.length) {
    console.log(`[translate] Ignored: ${stale.length} entries that match no key in ${ctx.sourceFile}: ${examples(stale)}`);
  }
  // A preview fails the way the import would.
  if (refusal) {
    console.error(`[translate] ${refusal}`);
    process.exit(1);
  }
}

// --import-languine with several files per locale: each entry of the
// languine.lock "files:" list that is a namespace's source seeds that
// namespace's lock file. All or nothing: nothing is written unless every lock
// file can be, and no namespace may already have a lock file with history.
function importLanguineNamespaces(srcPath, { dryRun }) {
  const layout = CATALOGS;
  const stop = (line) => {
    console.error(`[translate] ${line}`);
    process.exit(1);
  };
  if (FORMAT.name !== "json") stop(`--import-languine reads JSON catalogs only; ${displayPath(layout.sourceDir)}/${layout.pattern.split(/[\\/]/).pop()} is ${FORMAT.label}.`);
  if (!existsSync(srcPath)) stop(`${srcPath} not found.`);
  let languine;
  try {
    languine = readFileSync(srcPath, "utf8");
  } catch (error) {
    stop(error.code === "EISDIR" ? `${srcPath} is a directory, not a languine.lock file.` : `Could not read ${srcPath}: ${error.message}`);
  }
  let namespaces;
  try {
    ({ namespaces } = namespaceSources(layout));
  } catch (error) {
    if (!(error instanceof Fatal)) throw error;
    stop(error.message);
  }
  const leftover = leftoverLock({ layout, namespaces, cwd: CWD, configPath: __paths.config ? __paths.configPath : null, show: displayPath });
  if (leftover.stop) stop(leftover.stop);
  if (leftover.note) console.log(`[translate] ${leftover.note}`);
  // Languine writes paths relative to the lock's own directory. Fall back to
  // the working directory only when nothing matches there, as for one file.
  const all = parseLanguineLock(languine);
  const matching = (base) => namespaces.map((ns) => ({ ns, files: all.filter(({ path }) => resolve(base, path) === layout.sourceFor(ns)) }));
  let matched = matching(dirname(srcPath));
  if (!matched.some(({ files }) => files.length)) matched = matching(CWD);
  if (!matched.some(({ files }) => files.length)) stop(`No entry in ${srcPath} matches a namespace in ${layout.sourceDir}. Check --source or --config.`);
  for (const { ns, files } of matched) {
    if (files.length > 1) stop(`${files.length} entries in ${srcPath} match ${layout.sourceFor(ns)}: ${files.map(({ path }) => JSON.stringify(path)).join(", ")}. Keep one and run the import again.`);
  }
  const imports = [];
  for (const { ns, files: [file] } of matched.filter(({ files }) => files.length)) {
    let source;
    try {
      source = readJSON(layout.sourceFor(ns));
    } catch (error) {
      stop(`Could not read ${layout.sourceFor(ns)} as JSON: ${error.message}`);
    }
    if (!source || typeof source !== "object" || Array.isArray(source)) stop(`${layout.sourceFor(ns)} must contain a JSON object at its root.`);
    const lockFile = layout.lockFor(ns);
    imports.push({ ns, lockFile, source: layout.sourceFor(ns), unreadable: file.unreadable, ...mapLanguineHashes(source, file.entries), lockSource: relative(dirname(lockFile), layout.sourceFor(ns)).split(sep).join("/") });
  }
  // The import starts the history of every namespace: one that it does not
  // seed must not have a lock file with history either.
  const exists = (path) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch {
      return true;
    }
  };
  const refusal = imports.map(({ lockFile }) => lockRefusal(lockFile)).find(Boolean) ??
    namespaces.filter((ns) => !imports.some((entry) => entry.ns === ns) && exists(layout.lockFor(ns))).map((ns) => lockRefusal(layout.lockFor(ns))).find(Boolean) ?? null;
  if (!dryRun) {
    if (refusal) stop(refusal);
    // All or nothing: every lock file is written under a temporary name
    // first, and renamed only when all of them could be written.
    const written = [];
    for (const { lockFile, hashes, lockSource } of imports) {
      const temporary = `${lockFile}.${process.pid}.tmp`;
      try {
        mkdirSync(dirname(lockFile), { recursive: true });
        writeFileSync(temporary, dumpLockYaml({ version: 1, source: lockSource, hashes }), { flag: "wx" });
        written.push([temporary, lockFile]);
      } catch (error) {
        for (const [path] of written) rmSync(path, { force: true });
        if (!error.code) throw error;
        stop(`Could not write ${lockFile}: ${error.message}. Nothing was imported.`);
      }
    }
    for (const [temporary, lockFile] of written) renameSync(temporary, lockFile);
  }
  const examples = (keys) => {
    const shown = keys.slice(0, 3).map((key) => JSON.stringify(key)).join(", ");
    return keys.length > 3 ? `${shown} (+${keys.length - 3} more)` : shown;
  };
  const again = dryRun
    ? "would be translated again on the first run after the import"
    : "will be translated again on the next run";
  for (const { ns, lockFile, source, hashes, arrays, stale, unreadable } of imports) {
    console.log(dryRun
      ? `[translate] Dry run, nothing written: would import ${Object.keys(hashes).length} hashes for ${ns} from ${srcPath} → ${lockFile}`
      : `[translate] Imported ${Object.keys(hashes).length} hashes for ${ns} from ${srcPath} → ${lockFile}`);
    if (arrays.length) console.log(`[translate] Not imported (${ns}): ${arrays.length} array entries (autoglot hashes a whole array as one value; those arrays ${again}): ${examples(arrays)}`);
    if (unreadable) console.log(`[translate] Not imported (${ns}): ${unreadable} lines in ${srcPath} that could not be read (their keys ${again}).`);
    if (stale.length) console.log(`[translate] Ignored (${ns}): ${stale.length} entries that match no key in ${source}: ${examples(stale)}`);
  }
  const unmatched = all.filter((file) => !matched.some(({ files }) => files.includes(file)));
  if (unmatched.length) console.log(`[translate] Not imported: ${unmatched.length} ${unmatched.length === 1 ? "entry" : "entries"} of ${srcPath} that ${unmatched.length === 1 ? "is" : "are"} no namespace in ${layout.sourceDir}: ${examples(unmatched.map(({ path }) => path))}`);
  const missing = namespaces.filter((ns) => !imports.some((entry) => entry.ns === ns));
  if (missing.length) console.log(`[translate] No entry in ${srcPath} for ${listed(missing)}: no lock file is ${dryRun ? "imported" : "written"} for ${missing.length === 1 ? "it" : "them"}.`);
  // A preview fails the way the import would.
  if (refusal) stop(refusal);
}

// Why the import cannot write its lock file, as one line, or null. The import
// and its dry run both ask, so a preview fails the way the import would.
//
// The import writes a whole new lock. Replacing one that records history
// (shared hashes for keys Languine lacks, per-locale overrides) would send
// those keys to the provider again, so only a missing or empty lock is written.
function lockRefusal(lockFile) {
  const again = "then run the import again.";
  let entry;
  try {
    entry = lstatSync(lockFile);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") return `${lockFile} could not be checked (${error.code}). Fix its permissions or pass another --lock-file, ${again}`;
  }
  if (entry) {
    let text;
    try {
      text = readFileSync(lockFile, "utf8");
    } catch (error) {
      if (error.code === "EISDIR") return `${lockFile} is a directory, not a lock file. Move it, or pass --lock-file=<path to a file>, ${again}`;
      if (error.code === "ENOENT" && entry.isSymbolicLink()) return `${lockFile} is a symbolic link to ${readlinkSync(lockFile)}, which does not exist. Remove the link or create the file it points to, ${again}`;
      return `${lockFile} exists but could not be read (${error.code}), so the import cannot tell whether it records translation history. Fix its permissions or move it, ${again}`;
    }
    // An empty or whitespace-only lock records nothing, so the import may replace it.
    if (text.trim() !== "") return `${lockFile} already exists and the import would replace the translation history it records. Move or delete it, ${again}`;
    return writable(lockFile) ? null : `${lockFile} is not writable. Fix its permissions or move it, ${again}`;
  }
  // A new file: the nearest directory on its path that exists must be one
  // autoglot can create the rest in.
  for (let dir = dirname(lockFile); ; dir = dirname(dir)) {
    let found;
    try {
      found = statSync(dir);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") return `${lockFile} cannot be created: ${dir} could not be checked (${error.code}). Fix its permissions or pass another --lock-file, ${again}`;
      if (error.code === "ENOENT" && lstatSync(dir, { throwIfNoEntry: false })) return `${lockFile} cannot be created: ${dir} is a symbolic link to ${readlinkSync(dir)}, which does not exist. Remove the link or create the directory it points to, ${again}`;
      if (dirname(dir) === dir) return null;
      continue;
    }
    if (!found.isDirectory()) return `${lockFile} cannot be created: ${dir} is a file, not a directory. Pass --lock-file=<path> in a directory, ${again}`;
    return writable(dir) ? null : `${lockFile} cannot be created: ${dir} is not writable. Fix its permissions or pass another --lock-file, ${again}`;
  }
}

function writable(path) {
  try {
    accessSync(path, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// Since 0.6.0 the source file's extension chooses the format, and targets
// have the same extension. When a source in another format finds no target,
// say so if translation looks to have stopped rather than not started: JSON
// translations of the source named like targets (what 0.5.0 translated,
// reading every source as JSON), or lock history for locales that now have
// no file. A JSON file counts only when its keys make it a translation of the
// source, by the rule that decides which discovered files are targets; the
// source locale's own JSON file never does. A new project has neither.
// Returns one line, or "".
function strandedCatalogsNote(ctx, lock, source, sourceMeta) {
  if (FORMAT.name === "json") return "";
  const { dir, prefix, pattern, sourceLocale } = ctx.layout;
  const isTranslation = (name, locale) => {
    if (!isLocaleName(locale) || (sourceLocale && sameLocale(locale, sourceLocale))) return false;
    try {
      const messages = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (!messages || typeof messages !== "object" || Array.isArray(messages)) return false;
      return !isForeignTarget({ format: JSON_FORMAT, locale, target: { messages, meta: null }, source: { messages: source, meta: sourceMeta }, lock });
    } catch {
      return false;
    }
  };
  // 0.5.0 wrote JSON next to the source only as one file per locale in one
  // directory, so with one directory per locale there is no such file.
  const json = (existsSync(dir) && !ctx.layout.localeDirs ? readdirSync(dir) : [])
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json") && isTranslation(name, name.slice(prefix.length, -".json".length)))
    .sort()
    .map((name) => displayPath(join(dir, name)));
  const history = Object.keys(lock.localeHashes ?? {}).filter((locale) => !existsSync(ctx.layout.pathFor(locale))).sort();
  if (!json.length && !history.length) return "";
  const and = (items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0]);
  const found = [
    ...(json.length ? [`${and(json)} ${json.length === 1 ? "is a JSON translation" : "are JSON translations"} of the source`] : []),
    ...(history.length ? [`${displayPath(ctx.lockFile)} records translations for ${and(history)}, which ${history.length === 1 ? "has" : "have"} no ${pattern} file`] : []),
  ];
  const ext = extname(ctx.sourceFile);
  const stem = basename(ctx.sourceFile, ext);
  const lines = [
    `No ${pattern} target found, but ${found.join(", and ")}.`,
    `Only ${pattern} files are targets: the source file's extension (${ext}) chooses the format.`,
  ];
  if (json.length) {
    // With a JSON twin next to the source, renaming it is no way out.
    lines.push(existsSync(join(dirname(ctx.sourceFile), `${stem}.json`))
      ? `Convert ${json.length === 1 ? "that file" : "those files"} to ${ext} to translate ${json.length === 1 ? "it" : "them"} from ${displayPath(ctx.sourceFile)}.`
      : `If ${displayPath(ctx.sourceFile)} holds JSON, rename it to ${stem}.json${ctx.files ? ' and change the extension in "files" to .json' : ""}; otherwise convert ${json.length === 1 ? "that file" : "those files"} to ${ext}.`);
  }
  return lines.join(" ");
}

// One line about files that look like catalogs by name and were left alone.
function skippedNote(files) {
  return `Not catalogs, left untouched: ${files.join(", ")} (${files.length} ${files.length === 1 ? "file" : "files"}; list your target locales in "locales" to include one).`;
}

// `namespaces` is given with several files per locale: then each row of the
// table is one namespace file, and `notes` are more warnings for the markdown.
function renderSummary({ provider, endpoint, endpointInStdout, model, processed, skipped, totalIn, totalOut, totalCost, perLocale, dryRun, newKeys, modifiedKeys, skippedFiles = [], warning = "", namespaces = null, notes = [] }) {
  const stdout = [
    ...(provider ? [`[translate] Provider: ${provider}`] : []),
    ...(endpoint && endpointInStdout ? [`[translate] Endpoint: ${endpoint}`] : []),
    `[translate] Model:    ${model}${dryRun ? " (dry-run)" : ""}`,
    namespaces
      ? `[translate] Files:    ${processed} processed, ${skipped} skipped (namespaces: ${namespaces.join(", ")})`
      : `[translate] Locales:  ${processed} processed, ${skipped} skipped`,
    `[translate] Tokens:   ${totalIn.toLocaleString()} in / ${totalOut.toLocaleString()} out`,
    `[translate] Cost:     ${formatCost(totalCost, 4)}`,
    ...(skippedFiles.length ? [`[translate] ${skippedNote(skippedFiles)}`] : []),
  ].join("\n");

  const rows = perLocale.map((r) => `|${namespaces ? ` \`${r.namespace}\` |` : ""} \`${r.locale}\` | ${r.keys} | ${r.inTok} | ${r.outTok} | ${formatCost(r.cost, 5)} |`).join("\n");
  const markdown = [
    "## Translation run summary",
    "",
    describeDelta(newKeys, modifiedKeys),
    "",
    ...(provider ? [`- **Provider:** ${provider}`] : []),
    ...(endpoint ? [`- **Endpoint:** ${endpoint}`] : []),
    `- **Model:** \`${model}\`${dryRun ? " (dry-run)" : ""}`,
    ...(namespaces ? [`- **Namespaces:** ${namespaces.join(", ")}`] : []),
    namespaces
      ? `- **Files:** ${processed} processed, ${skipped} skipped (up to date)`
      : `- **Locales:** ${processed} processed, ${skipped} skipped (up to date)`,
    `- **Tokens:** ${totalIn.toLocaleString()} in / ${totalOut.toLocaleString()} out`,
    `- **Cost:** ${formatCost(totalCost, 4)}`,
    ...(skippedFiles.length ? [`- **Skipped:** ${skippedNote(skippedFiles)}`] : []),
    ...(warning ? [`- **Warning:** ${warning}`] : []),
    // GitHub drops what reads as an HTML tag (<plurals>): shown as code.
    ...notes.map((note) => `- **Warning:** ${note.replace(/<(plurals|string|string-array)>/g, "`<$1>`")}`),
    "",
    ...(namespaces
      ? ["| Namespace | Locale | Keys | Input tokens | Output tokens | Cost |", "|---|---|---|---|---|---|", rows || "| _none_ | | | | | |"]
      : ["| Locale | Keys | Input tokens | Output tokens | Cost |", "|---|---|---|---|---|", rows || "| _none_ | | | | |"]),
    "",
  ].join("\n");

  return { stdout, markdown };
}

function describeDelta(newKeys, modifiedKeys) {
  if (!newKeys && !modifiedKeys) return "No source changes detected — backfill only.";
  const parts = [];
  if (newKeys) parts.push(`**${newKeys} new ${newKeys === 1 ? "key" : "keys"}**`);
  if (modifiedKeys) parts.push(`**${modifiedKeys} modified ${modifiedKeys === 1 ? "key" : "keys"}**`);
  return `Detected ${parts.join(" and ")} in source.`;
}
