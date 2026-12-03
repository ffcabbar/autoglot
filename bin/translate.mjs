#!/usr/bin/env node
// AI translation runner for i18n locale JSON files.
// Zero runtime deps. Uses Anthropic's messages API + a tiny YAML lock file.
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
//   2. Set ANTHROPIC_API_KEY in your env.
//   3. Run: npx <this-package>
//
// Flags
//   --check                     Exit 1 if translations or the shared lock need updates.
//   --dry-run                   Show plan, no AI call, no writes.
//   --locales=de,fr             Restrict run to specific locales.
//   --model=<id>                Override the Anthropic model.
//   --config=<path>             Custom config file path.
//   --source=<path>             Override config.source.
//   --messages-dir=<path>       Override config.messagesDir.
//   --lock-file=<path>          Override config.lockFile.
//   --import-languine[=<path>]  Import a languine.lock to seed our lock file.

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, statSync, lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
} from "./helpers.mjs";
import { resolvePaths } from "./config.mjs";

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
  --model=<id>                Override the configured model (default: claude-haiku-4-5).
  --source=<path>             Override config.source (default: messages/en.json).
  --messages-dir=<path>       Override config.messagesDir (default: messages).
  --lock-file=<path>          Override config.lockFile (default: translate.lock).
  --config=<path>             Custom config file path (default: translate.config.json).
  --import-languine[=<path>]  Seed our lock file from a languine.lock and exit.
  --summary-path=<path>       Where to write the markdown summary.
  -v, --version               Print version and exit.
  -h, --help                  Print this help and exit.

Environment
  ANTHROPIC_API_KEY           Required when sending translation requests.

Docs
  https://github.com/ffcabbar/autoglot
`;
const CHUNK_SIZE = 200;
const RATE_LIMIT_MAX_RETRIES = 5;
const LOCALE_CONCURRENCY = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// USD per 1M tokens. Update when Anthropic pricing changes.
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
const CONFIG_PATH = __paths.configPath || resolvePath(args.config || "translate.config.json");
const config = __paths.config || { namespaces: {} };
const SOURCE_FILE = __paths.source;
const MESSAGES_DIR = __paths.messagesDir;
const LOCK_FILE = __paths.lockFile;
const LOCK_SOURCE = relative(dirname(LOCK_FILE), SOURCE_FILE).split(sep).join("/");
const SUMMARY_FILE = args["summary-path"]
  ? resolvePath(args["summary-path"])
  : join(tmpdir(), "translate-summary.md");
const STEP_SUMMARY = process.env.GITHUB_STEP_SUMMARY;
const MODEL = args.model || config.model || "claude-haiku-4-5";
// --quiet suppresses per-locale and per-chunk progress lines. The summary
// (totals + per-locale table) always prints. CI runs default to verbose so
// workflow logs stay actionable when something goes wrong.
const QUIET = args.quiet === true && !process.env.CI;
const verbose = (...m) => { if (!QUIET) console.log(...m); };

if (!PRICING[MODEL]) {
  console.error(`[translate] Unknown model '${MODEL}'. Known: ${Object.keys(PRICING).join(", ")}`);
  process.exit(1);
}

if ("import-languine" in args) {
  const src = typeof args["import-languine"] === "string"
    ? resolvePath(args["import-languine"])
    : resolvePath("languine.lock");
  importLanguineLock(src);
  process.exit(0);
}

await run();

// --- Main -----------------------------------------------------------------
async function run() {
  if (!existsSync(SOURCE_FILE)) {
    console.error(`[translate] Source file not found: ${SOURCE_FILE}`);
    console.error(`[translate] Set "source" in ${CONFIG_PATH} or pass --source=<path>.`);
    process.exit(1);
  }

  const source = readJSON(SOURCE_FILE);
  const sourceFlat = flatten(source);
  const lock = loadLock();
  const sourceFile = statSync(SOURCE_FILE, { bigint: true });
  const catalogPath = (locale) => join(MESSAGES_DIR, `${locale}.json`);
  const isSourceAlias = (path) => {
    const candidate = statSync(path, { bigint: true, throwIfNoEntry: false });
    return candidate?.dev === sourceFile.dev && candidate.ino === sourceFile.ino;
  };
  const catalogs = discoverCatalogLocales();
  const discovered = catalogs.filter((locale) => {
    if (`${locale}.json` === basename(SOURCE_FILE)) return false;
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
  for (const locale of requested) {
    let validLocale = true;
    try {
      Intl.getCanonicalLocales(locale);
    } catch {
      validLocale = false;
    }
    const path = catalogPath(locale);
    if (!validLocale || path.toLowerCase() === SOURCE_FILE.toLowerCase() || isSourceAlias(path)) {
      console.error(`[translate] Invalid target locale '${locale}'. Use a locale code different from the source locale file.`);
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

  if (lock.localeHashes) {
    lock.localeHashes = normalizeLocaleHashes(lock, resolveCatalogLocale);
  }
  const namespaceConfig = {
    namespaces: Object.fromEntries(Object.entries(config.namespaces).map(([name, locales]) => [
      name, Array.isArray(locales) ? locales.map((locale) => resolveCatalogLocale(locale)) : locales,
    ])),
  };
  const sourceForLocale = (locale) =>
    pickAllowedSource(source, allowedTopLevelNamespaces(source, locale, namespaceConfig));

  const sourceHashes = new Map(Object.entries(sourceFlat).map(([key, value]) => [key, hash(value)]));
  const newDelta = [];
  const changedDelta = [];
  for (const [key, h] of sourceHashes) {
    if (!Object.hasOwn(lock.hashes, key)) newDelta.push(key);
    else if (lock.hashes[key] !== h) changedDelta.push(key);
  }
  const removed = Object.keys(lock.hashes).filter((key) => !sourceHashes.has(key));
  const plans = targets.map((locale) => {
    const targetPath = catalogPath(locale);
    const existing = existsSync(targetPath) ? readJSON(targetPath) : {};
    const existingFlat = flatten(existing);
    const filteredSource = sourceForLocale(locale);
    const allowedFlat = flatten(filteredSource);
    const allowedKeys = Object.keys(allowedFlat);
    const keysToTranslate = allowedKeys.filter((key) =>
      !Object.hasOwn(existingFlat, key) || recordedHash(lock, locale, key) !== sourceHashes.get(key)
    );
    const hasOrphans = Object.keys(existingFlat).some((key) => !Object.hasOwn(allowedFlat, key));
    return { locale, targetPath, existing, filteredSource, allowedKeys, keysToTranslate, hasOrphans };
  });

  console.log(`[translate] source: ${newDelta.length} new keys, ${changedDelta.length} modified (${newDelta.length + changedDelta.length} total delta)`);
  if (targets.length === 0) {
    console.log("[translate] No target locales found — drop a <locale>.json into messagesDir.");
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
    if (pending.length || (checkSharedLock && (delta.length || removed.length))) process.exit(1);
    console.log("[translate] All selected locales up to date.");
    return;
  }

  const dryRun = Boolean(args["dry-run"]);
  if (!dryRun && plans.some(({ keysToTranslate }) => keysToTranslate.length) && !process.env.ANTHROPIC_API_KEY) {
    console.error("[translate] ANTHROPIC_API_KEY is not set.");
    process.exit(1);
  }

  if (!dryRun && targets.length) mkdirSync(MESSAGES_DIR, { recursive: true });

  // Per-locale work runs in parallel up to LOCALE_CONCURRENCY. Each locale
  // writes its own file, so there's no contention. Aggregation into
  // perLocale/totals happens at synchronous points (push, +=) which are
  // safe in single-threaded JS.
  const perLocale = [];
  let totalIn = 0, totalOut = 0, totalCost = 0, skipped = 0;
  const limit = pLimit(LOCALE_CONCURRENCY);

  async function processLocale({ locale, targetPath, existing, filteredSource, keysToTranslate, hasOrphans }) {
    if (keysToTranslate.length === 0) {
      if (!hasOrphans) {
        verbose(`[translate] ${locale.padEnd(6)} → up to date (skipped)`);
        skipped++;
        return;
      }
      if (dryRun) {
        verbose(`[translate] ${locale.padEnd(6)} → would remove orphan keys (dry-run)`);
        perLocale.push({ locale, keys: 0, inTok: 0, outTok: 0, cost: 0 });
        return;
      }
      const merged = mergeOrdered(filteredSource, existing, {});
      writeFileSync(targetPath, JSON.stringify(merged, null, 2) + "\n");
      verbose(`[translate] ${locale.padEnd(6)} → removed orphan keys`);
      perLocale.push({ locale, keys: 0, inTok: 0, outTok: 0, cost: 0 });
      return;
    }

    if (dryRun) {
      verbose(`[translate] ${locale.padEnd(6)} → ${keysToTranslate.length} keys (dry-run)`);
      perLocale.push({ locale, keys: keysToTranslate.length, inTok: 0, outTok: 0, cost: 0 });
      return;
    }

    const chunks = chunk(keysToTranslate, CHUNK_SIZE);
    const translations = {};
    let usageIn = 0, usageOut = 0;
    for (const [idx, keys] of chunks.entries()) {
      const payload = Object.fromEntries(keys.map((k) => [k, sourceFlat[k]]));
      if (chunks.length > 1) {
        verbose(`[translate] ${locale.padEnd(6)} → chunk ${idx + 1}/${chunks.length} (${keys.length} keys)`);
      }
      const { translations: t, usage } = await translate(locale, payload);
      Object.assign(translations, t);
      usageIn += usage.input_tokens;
      usageOut += usage.output_tokens;
    }

    const merged = mergeOrdered(filteredSource, existing, translations);
    writeFileSync(targetPath, JSON.stringify(merged, null, 2) + "\n");

    const cost = (usageIn / 1e6) * PRICING[MODEL].input + (usageOut / 1e6) * PRICING[MODEL].output;
    totalIn += usageIn;
    totalOut += usageOut;
    totalCost += cost;
    perLocale.push({ locale, keys: keysToTranslate.length, inTok: usageIn, outTok: usageOut, cost });
    verbose(`[translate] ${locale.padEnd(6)} → ${keysToTranslate.length} keys | in: ${usageIn} out: ${usageOut} | $${cost.toFixed(5)}`);
  }

  let failure;
  const results = await Promise.all(plans.map((plan) => limit(async () => {
    if (failure) return;
    try {
      await processLocale(plan);
      return [plan.locale, plan.allowedKeys];
    } catch (reason) {
      // Set this before the limiter frees the slot for the next locale.
      failure ??= { reason };
    }
  })));
  // Sort perLocale alphabetically so the summary table is stable across runs
  // (parallel completion order would otherwise scramble it).
  perLocale.sort((a, b) => a.locale.localeCompare(b.locale));

  if (!dryRun) {
    const completed = new Map(results.filter(Boolean));
    if (!failure || completed.size) {
      const unprocessed = new Set([...discovered, ...targets].filter((locale) => !completed.has(locale)));
      try {
        saveLock(lock, sourceForLocale, sourceHashes, removed, completed, unprocessed);
      } catch (error) {
        if (!failure) throw error;
        console.error(`[translate] Could not save translation progress: ${error.message}`);
      }
    }
  }
  if (failure) throw failure.reason;

  const summary = renderSummary({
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
  });
  console.log("[translate] ──────────────────────────────────────");
  console.log(summary.stdout);
  if (STEP_SUMMARY && !dryRun) writeFileSync(STEP_SUMMARY, summary.markdown, { flag: "a" });
  if (!dryRun || args["summary-path"]) writeFileSync(SUMMARY_FILE, summary.markdown);
}

// --- Anthropic call -------------------------------------------------------
// Uses tool use (structured outputs) so the model can't corrupt the wire
// format with unescaped characters — the API returns `input` as a pre-parsed
// object, eliminating a whole class of JSON parse failures (e.g. a Lithuanian
// translation closing a quoted word with ASCII " instead of U+201D).
async function translate(locale, payload, attempt = 1, rateAttempt = 0, usage = { input_tokens: 0, output_tokens: 0 }) {
  const localeName = LOCALE_DISPLAY.of(locale) || locale;
  let sourceLanguage = "the source language";
  try {
    sourceLanguage = LOCALE_DISPLAY.of(basename(SOURCE_FILE, ".json"));
  } catch { /* the source file can have a name other than a locale code */ }
  const namespaces = new Set(Object.keys(payload).map((k) => k.split(".")[0]));
  const nsCtx = [...namespaces]
    .map((n) => `- ${n}: ${(config.namespaceContext && config.namespaceContext[n]) || "application copy"}`)
    .join("\n");

  const glossary = Array.isArray(config.glossary) && config.glossary.length
    ? ` Keep these product names verbatim: ${config.glossary.join(", ")}.`
    : "";

  const system = `You are a professional localization engineer. Translate values from ${sourceLanguage} into ${localeName}. Preserve all placeholders like {name}, {count} exactly. Preserve ICU plural syntax verbatim ({count, plural, one {...} other {...}} — never translate one/other/few/many/zero or the # symbol). Preserve line breaks as actual newline characters, not literal backslash-n sequences.${glossary} Call the emit_translations tool with every input key mapped to its translated string — do not write prose outside the tool call.`;

  const user = `Target locale: ${localeName} (${locale}).\nNamespace context:\n${nsCtx}\n\nTranslate:\n${JSON.stringify(payload, null, 2)}`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 8192,
      temperature: 0,
      system,
      messages: [{ role: "user", content: user }],
      tools: [{
        name: "emit_translations",
        description: `Emit ${localeName} translations keyed by the exact input dotted keys.`,
        input_schema: {
          type: "object",
          additionalProperties: { type: "string" },
        },
      }],
      tool_choice: { type: "tool", name: "emit_translations" },
    }),
  });

  if (!res.ok) {
    if (res.status === 429 && rateAttempt < RATE_LIMIT_MAX_RETRIES) {
      const retryAfterSec = Number(res.headers.get("retry-after")) || 60;
      console.warn(`[translate] ${locale}: rate limited (429), sleeping ${retryAfterSec}s (retry ${rateAttempt + 1}/${RATE_LIMIT_MAX_RETRIES})`);
      await sleep(retryAfterSec * 1000 + 500);
      return translate(locale, payload, attempt, rateAttempt + 1, usage);
    }
    throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  }

  const body = await res.json();
  usage.input_tokens += body.usage?.input_tokens ?? 0;
  usage.output_tokens += body.usage?.output_tokens ?? 0;
  const toolUse = body.content?.find((c) => c.type === "tool_use" && c.name === "emit_translations");
  if (!toolUse || typeof toolUse.input !== "object" || toolUse.input === null) {
    if (attempt >= 2) throw new Error(`${locale}: no tool_use block in response\nRaw:\n${JSON.stringify(body.content)}`);
    console.warn(`[translate] ${locale} → missing tool_use block, retrying once`);
    return translate(locale, payload, attempt + 1, rateAttempt, usage);
  }
  const translations = toolUse.input;

  for (const key of Object.keys(payload)) {
    if (!Object.hasOwn(translations, key) || typeof translations[key] !== "string") {
      if (attempt < 2) return translate(locale, payload, attempt + 1, rateAttempt, usage);
      throw new Error(`${locale}: model omitted a translation for '${key}'`);
    }
    const srcP = extractPlaceholders(payload[key]);
    const outP = extractPlaceholders(translations[key]);
    if (!setsEqual(srcP, outP)) {
      if (attempt >= 2) throw new Error(`${locale}: placeholder mismatch on '${key}'. source=[${[...srcP].join(",")}] got=[${[...outP].join(",")}]`);
      return translate(locale, payload, attempt + 1, rateAttempt, usage);
    }
    const sourceBreaks = String(payload[key]).match(/\n/g)?.length ?? 0;
    const translatedBreaks = translations[key].match(/\n/g)?.length ?? 0;
    if (sourceBreaks > 0 && sourceBreaks !== translatedBreaks) {
      if (attempt < 2) return translate(locale, payload, attempt + 1, rateAttempt, usage);
      throw new Error(`${locale}: newline mismatch on '${key}'`);
    }
  }

  return { translations: Object.fromEntries(Object.keys(payload).map((key) => [key, translations[key]])), usage };
}

// --- Helpers --------------------------------------------------------------
function resolvePath(p) {
  return isAbsolute(p) ? p : resolve(CWD, p);
}

function readJSON(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

function loadLock() {
  if (!existsSync(LOCK_FILE)) return { version: 1, source: LOCK_SOURCE, hashes: {} };
  return parseLockYaml(readFileSync(LOCK_FILE, "utf8"), LOCK_SOURCE);
}

function recordedHash(lock, locale, key) {
  const overrides = lock.localeHashes?.[locale];
  if (overrides && Object.hasOwn(overrides, key)) return overrides[key];
  return Object.hasOwn(lock.hashes, key) ? lock.hashes[key] : null;
}

function normalizeLocaleHashes(lock, resolveCatalogLocale) {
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
      return [key, candidates.size === 1 ? candidates.values().next().value : null];
    }));
    return [catalog, hashes];
  }));
}

function saveLock(lock, sourceForLocale, sourceHashes, removed, completed, unprocessed) {
  // Keep the v1 shared hash until every applicable locale has caught up.
  const pending = new Set();
  for (const locale of unprocessed) {
    for (const key of Object.keys(flatten(sourceForLocale(locale)))) {
      if (recordedHash(lock, locale, key) !== sourceHashes.get(key)) pending.add(key);
    }
  }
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
    if (overrides.length) localeHashes[locale] = Object.fromEntries(overrides);
  }
  for (const locale of new Set([...unprocessed, ...Object.keys(lock.localeHashes ?? {})])) {
    if (completed.has(locale)) continue;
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

  mkdirSync(dirname(LOCK_FILE), { recursive: true });
  writeFileSync(LOCK_FILE, dumpLockYaml({ ...lock, source: LOCK_SOURCE, hashes, localeHashes }));
}

// loadConfig moved to ./config.mjs (shared with add/doctor; resolves
// config-relative paths so monorepo invocations work from any subdir).

function discoverCatalogLocales() {
  if (!existsSync(MESSAGES_DIR)) return [];
  return readdirSync(MESSAGES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}

function importLanguineLock(srcPath) {
  if (!existsSync(srcPath)) {
    console.error(`[translate] ${srcPath} not found.`);
    process.exit(1);
  }
  // Languine writes paths relative to the lock's own directory. Fall back to
  // the working directory only when nothing matches there, and never merge
  // entries: a path meant for another catalog must not supply a hash.
  const all = parseLanguineLock(readFileSync(srcPath, "utf8"));
  const matching = (base) => all.filter(({ path }) => resolve(base, path) === SOURCE_FILE);
  let files = matching(dirname(srcPath));
  if (!files.length) files = matching(CWD);
  if (!files.length) {
    console.error(`[translate] No entry in ${srcPath} matches ${SOURCE_FILE}. Check --source or --config.`);
    process.exit(1);
  }
  if (files.length > 1) {
    console.error(`[translate] ${files.length} entries in ${srcPath} match ${SOURCE_FILE}: ${files.map(({ path }) => JSON.stringify(path)).join(", ")}. Keep one and run the import again.`);
    process.exit(1);
  }
  if (!existsSync(SOURCE_FILE)) {
    console.error(`[translate] Source file not found: ${SOURCE_FILE}`);
    process.exit(1);
  }
  let source;
  try {
    source = readJSON(SOURCE_FILE);
  } catch (error) {
    console.error(`[translate] Could not read ${SOURCE_FILE} as JSON: ${error.message}`);
    process.exit(1);
  }
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    console.error(`[translate] ${SOURCE_FILE} must contain a JSON object at its root.`);
    process.exit(1);
  }
  const [{ entries, unreadable }] = files;
  const { hashes, arrays, unstorable, stale } = mapLanguineHashes(source, entries);
  const lock = { version: 1, source: LOCK_SOURCE, hashes };
  mkdirSync(dirname(LOCK_FILE), { recursive: true });
  writeFileSync(LOCK_FILE, dumpLockYaml(lock));
  console.log(`[translate] Imported ${Object.keys(hashes).length} hashes from ${srcPath} → ${LOCK_FILE}`);
  // Say what was left out so the next run's cost is not a surprise.
  const examples = (keys) => {
    const shown = keys.slice(0, 3).map((key) => JSON.stringify(key)).join(", ");
    return keys.length > 3 ? `${shown} (+${keys.length - 3} more)` : shown;
  };
  const again = "will be translated again on the next run";
  if (arrays.length) {
    console.log(`[translate] Not imported: ${arrays.length} array entries (autoglot hashes a whole array as one value; those arrays ${again}): ${examples(arrays)}`);
  }
  if (unstorable.length) {
    console.log(`[translate] Not imported: ${unstorable.length} entries whose key the lock file cannot store (they ${again}): ${examples(unstorable)}`);
  }
  if (unreadable) {
    console.log(`[translate] Not imported: ${unreadable} lines in ${srcPath} that could not be read (their keys ${again}).`);
  }
  if (stale.length) {
    console.log(`[translate] Ignored: ${stale.length} entries that match no key in ${SOURCE_FILE}: ${examples(stale)}`);
  }
}

function renderSummary({ model, processed, skipped, totalIn, totalOut, totalCost, perLocale, dryRun, newKeys, modifiedKeys }) {
  const stdout = [
    `[translate] Model:    ${model}${dryRun ? " (dry-run)" : ""}`,
    `[translate] Locales:  ${processed} processed, ${skipped} skipped`,
    `[translate] Tokens:   ${totalIn.toLocaleString()} in / ${totalOut.toLocaleString()} out`,
    `[translate] Cost:     $${totalCost.toFixed(4)}`,
  ].join("\n");

  const rows = perLocale.map((r) => `| \`${r.locale}\` | ${r.keys} | ${r.inTok} | ${r.outTok} | $${r.cost.toFixed(5)} |`).join("\n");
  const markdown = [
    "## Translation run summary",
    "",
    describeDelta(newKeys, modifiedKeys),
    "",
    `- **Model:** \`${model}\`${dryRun ? " (dry-run)" : ""}`,
    `- **Locales:** ${processed} processed, ${skipped} skipped (up to date)`,
    `- **Tokens:** ${totalIn.toLocaleString()} in / ${totalOut.toLocaleString()} out`,
    `- **Cost:** $${totalCost.toFixed(4)}`,
    "",
    "| Locale | Keys | Input tokens | Output tokens | Cost |",
    "|---|---|---|---|---|",
    rows || "| _none_ | | | | |",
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
