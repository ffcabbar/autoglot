// `autoglot doctor` — health check.
//
// Verifies the setup is correct so launching CI for the first time doesn't
// fail at 2am. Read-only — never writes or modifies anything.

import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ok, warn, err, info, step } from "./prompts.mjs";
import { resolvePaths, parseSharedFlags, findRepoRoot } from "./config.mjs";
import { adoptHint, catalogLayout, excludedNote, isForeignTarget, leftoverLock, namespaceAdoptHints, nestedDirectoriesNote, noTargetsMessage, orphansNote, sameFile, unadoptedTargets } from "./catalogs.mjs";
import { readCatalog, untranslatedNote } from "./formats/index.mjs";
import { flatten, parseLockYaml } from "./helpers.mjs";
import { lackingNote, missingCategories, pluralCategories } from "./plurals.mjs";
import { GENERIC_KEY_ENV, keyNames, resolveApiKey, resolveProvider } from "./providers/index.mjs";

export async function run(argv = []) {
  const { args } = parseSharedFlags(argv);
  const cwd = process.cwd();
  step("autoglot doctor");

  let warnings = 0;
  let errors = 0;

  function w(msg) { warn(msg); warnings++; }
  function e(msg) { err(msg); errors++; }

  let paths;
  try {
    paths = resolvePaths(args, cwd);
  } catch (errObj) {
    e(errObj.message);
    process.exit(1);
  }

  // 1. translate.config.json
  if (paths.config) {
    ok(`${relative(cwd, paths.configPath) || paths.configPath} found and parses.`);
  } else if (args.config) {
    e(`Configuration file ${args.config} not found.`);
  } else {
    w("translate.config.json not found — autoglot will use defaults. Consider `autoglot init`.");
  }

  // 1b. Provider, model and endpoint (flags > config > environment > default)
  let provider = null;
  try {
    provider = resolveProvider({ args, config: paths.config || {}, env: process.env });
    for (const warning of provider.warnings) w(warning);
    if (provider.name !== "anthropic" || provider.endpoint) {
      ok(`Provider ${provider.name}, model ${provider.model}, endpoint ${provider.baseUrl}.`);
    }
    if (provider.customEndpoint && provider.def.keyEnv.length) {
      info(`The endpoint is not ${provider.label}'s own, so only AUTOGLOT_API_KEY (Action input: api-key) is used as the key.`);
    }
  } catch (errObj) {
    e(errObj.message);
  }
  const keyVars = provider ? keyNames(provider.def, provider.baseUrl) : ["ANTHROPIC_API_KEY"];
  const keyRequired = provider ? provider.def.keyRequired : true;

  // 2. Catalog format and file naming
  let layout = null;
  try {
    layout = catalogLayout(paths);
    if (layout.namespaced) {
      // Several files per locale: sections 2b, 3, 3b and 5 for each namespace.
      checkNamespaces(layout, paths, cwd, { w, e });
    } else if (!layout.legacyJson) {
      ok(`Catalog format ${layout.format.label}, files named ${layout.pattern} in ${relative(cwd, layout.dir) || layout.dir}/.`);
    }
  } catch (errObj) {
    e(errObj.message);
  }

  // 2b. Source file
  let sourceMessages = null;
  let sourceCatalog = null;
  const sourceDisplay = relative(cwd, paths.source) || paths.source;
  if (!layout || layout.namespaced) {
    // Reported above: the file type is not one autoglot reads.
  } else if (existsSync(paths.source)) {
    try {
      sourceCatalog = readCatalog(layout.format, paths.source, { file: sourceDisplay, locale: layout.sourceLocale });
      const sourceObj = sourceCatalog.messages;
      sourceMessages = sourceObj;
      const keys = countLeafKeys(sourceObj);
      if (keys === 0) w(`${sourceDisplay} has no keys yet. Add your strings before running autoglot.`);
      else ok(`${sourceDisplay} parses with ${keys} key${keys === 1 ? "" : "s"}.`);
      // Localizable.stringsdict next to Localizable.strings; Android <plurals>.
      const untranslated = untranslatedNote(layout.format, paths.source, (path) => relative(cwd, path) || path, sourceCatalog.meta);
      if (untranslated) info(untranslated);
    } catch (errObj) {
      e(layout.legacyJson ? `${sourceDisplay} failed to parse: ${errObj.message}` : `Source catalog failed to parse: ${errObj.message}`);
    }
  } else {
    e(`Source file ${sourceDisplay} not found.`);
  }

  // 3. Target locales
  if (layout && !layout.namespaced && existsSync(paths.messagesDir) && statSync(paths.messagesDir).isDirectory()) {
    let named = [];
    try {
      named = layout.names();
    } catch (errObj) {
      e(errObj.message);
    }
    // As in the run: not the source, and not a link to it under another name.
    named = named
      .filter((locale) => !layout.isSource(locale, paths.source) && !sameFile(layout.pathFor(locale), paths.source));
    // The same rule as the translation run: a file found by name whose
    // content is not this catalog is not a target.
    const skipped = layout.legacyJson || layout.allowlist || !sourceMessages ? [] : named.filter((locale) => {
      try {
        const lock = existsSync(paths.lockFile) ? parseLockYaml(readFileSync(paths.lockFile, "utf8")) : { hashes: {} };
        const target = readCatalog(layout.format, layout.pathFor(locale), { locale });
        return isForeignTarget({ format: layout.format, locale, target, source: sourceCatalog, lock });
      } catch {
        return false;
      }
    });
    const targets = named.filter((locale) => !skipped.includes(locale));
    for (const locale of skipped) {
      const file = relative(cwd, layout.pathFor(locale)) || layout.pathFor(locale);
      info(`${file} is not treated as a target: fewer than half of its keys are keys of the source catalog. autoglot will not write it. If it is a translation, list your target locales as "locales": [..., "${locale}"] in translate.config.json.`);
    }
    if (targets.length === 0 && layout.allowlist) {
      e(noTargetsMessage(paths.configPath));
    } else if (targets.length === 0) {
      w(`No target locale files in ${relative(cwd, paths.messagesDir) || paths.messagesDir}/. Add some with \`autoglot add <locale>\`.`);
    } else {
      ok(`${targets.length} target locale${targets.length === 1 ? "" : "s"}: ${targets.join(", ")}`);
    }
    // 3b. Translations that exist but that no lock file knows about.
    const unadopted = sourceCatalog ? unadoptedTargets({ layout, lockFile: paths.lockFile, source: sourceCatalog, sourcePath: paths.source }) : [];
    if (unadopted.length) w(adoptHint(unadopted));
    // 3c. Plural groups of the targets that lack categories their language
    // uses, and ones a run replaces although they are not messages.
    const lacking = sourceCatalog ? lackingCategories(layout, sourceCatalog, targets) : "";
    if (lacking) info(lacking);
    for (const note of sourceCatalog ? replacedNotes(layout, sourceCatalog, targets, cwd) : []) info(note);
  }

  // 4. Workflow — walk up to repo root, scan all .github/workflows/*.{yml,yaml}
  // for one that uses the action. Falls back to local .github/workflows/ if
  // not in a git repo.
  const workflowSearchRoot = findRepoRoot(cwd) || cwd;
  const workflowsDir = join(workflowSearchRoot, ".github/workflows");
  let foundWorkflow = null;
  if (existsSync(workflowsDir) && statSync(workflowsDir).isDirectory()) {
    const files = readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f));
    for (const f of files) {
      try {
        const txt = readFileSync(join(workflowsDir, f), "utf8");
        if (/\bffcabbar\/autoglot\b/.test(txt)) {
          foundWorkflow = { path: join(workflowsDir, f), content: txt };
          break;
        }
      } catch {/* skip unreadable */}
    }
  }

  if (foundWorkflow) {
    ok(`Workflow ${relative(cwd, foundWorkflow.path) || foundWorkflow.path} uses ffcabbar/autoglot.`);
    if (!provider) {
      info("Skipping the workflow key check until the provider setting above is fixed.");
    } else if (provider.name === "anthropic" && !provider.customEndpoint) {
      if (foundWorkflow.content.includes("ANTHROPIC_API_KEY")) {
        ok("Workflow references ANTHROPIC_API_KEY secret.");
      } else {
        w("Workflow doesn't reference ANTHROPIC_API_KEY. autoglot will fail without it.");
      }
    } else {
      const referenced = keyVars.find((name) => foundWorkflow.content.includes(name));
      // `anthropic-api-key` only fills ANTHROPIC_API_KEY, so it does not count here.
      const passesKey = /^\s*api-key\s*:/m.test(foundWorkflow.content);
      if (referenced) ok(`Workflow references ${referenced} secret.`);
      else if (passesKey) ok("Workflow passes an API key to the action.");
      else if (keyRequired) w(`Workflow doesn't reference ${keyVars.join(" or ")}. Provider ${provider.name} will fail without a key.`);
      else info(`Workflow passes no API key — fine if your ${provider.label} endpoint needs none.`);
    }
  } else if (existsSync(workflowsDir)) {
    w(`No workflow in ${relative(cwd, workflowsDir) || workflowsDir}/ references ffcabbar/autoglot. Run \`autoglot init\` or add one manually.`);
  } else {
    w(`.github/workflows/ not found at ${relative(cwd, workflowSearchRoot) || workflowSearchRoot}. Run \`autoglot init\` to create one.`);
  }

  // 5. lock file format (if exists)
  if (!layout?.namespaced && existsSync(paths.lockFile)) {
    const txt = readFileSync(paths.lockFile, "utf8");
    if (/^version:\s*1\b/m.test(txt)) {
      ok("translate.lock has version 1 header.");
    } else {
      w("translate.lock exists but doesn't look like an autoglot lock file.");
    }
  }

  // 6. API key in env (only relevant for local runs). The value is never printed.
  if (!provider) {
    info("Skipping the API key check until the provider setting above is fixed.");
  } else if (provider.name === "anthropic" && !provider.customEndpoint) {
    if (process.env.ANTHROPIC_API_KEY) {
      ok("ANTHROPIC_API_KEY set in current shell.");
    } else if (process.env[GENERIC_KEY_ENV]) {
      ok(`${GENERIC_KEY_ENV} set in current shell.`);
    } else {
      info("ANTHROPIC_API_KEY not set in this shell — fine for CI; only needed for local runs.");
    }
  } else {
    const { source } = resolveApiKey(provider.def, process.env, provider.baseUrl);
    if (source) ok(`${source} set in current shell.`);
    else if (keyRequired) info(`${keyVars[0]} not set in this shell — fine for CI; only needed for local runs.`);
    else info(`No API key set in this shell — fine if your ${provider.label} endpoint needs none.`);
  }

  // Summary
  step("Summary");
  if (errors > 0) {
    err(`${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}.`);
    process.exit(1);
  } else if (warnings > 0) {
    warn(`${warnings} warning${warnings === 1 ? "" : "s"}, no errors. autoglot will run but you might want to address these.`);
  } else {
    ok("All clear. autoglot is healthy.");
  }
}

// One line about the plural groups that target files hold without every
// category their language uses (see lackingNote), or "". A file that cannot
// be read is the run's to report.
function lackingCategories(layout, source, targets) {
  const keys = layout.format.pluralKeys?.(source.meta) ?? [];
  if (!keys.length) return "";
  const found = [];
  for (const locale of targets) {
    const categories = pluralCategories(locale);
    let messages;
    try {
      messages = flatten(readCatalog(layout.format, layout.pathFor(locale), { locale }).messages);
    } catch {
      continue;
    }
    for (const key of keys) {
      if (!Object.hasOwn(messages, key) || typeof messages[key] !== "string") continue;
      const missing = missingCategories(messages[key], categories);
      if (missing.length) found.push({ label: locale, key, missing });
    }
  }
  return lackingNote(found);
}

// What each target holds that a run replaces with a translation although it
// is not a message (Android: a <plurals> with a reference item), one line
// per target, as the run prints them (see replacedIn). A file that cannot be
// read is the run's to report.
function replacedNotes(layout, source, targets, cwd) {
  if (!layout.format.replacedIn) return [];
  return targets.flatMap((locale) => {
    const path = layout.pathFor(locale);
    try {
      const target = readCatalog(layout.format, path, { locale });
      return [layout.format.replacedIn({ meta: target.meta, sourceMeta: source.meta }, { file: relative(cwd, path) || path })].filter(Boolean);
    } catch {
      return [];
    }
  });
}

function countLeafKeys(obj) {
  if (typeof obj !== "object" || obj === null) return 1;
  if (Array.isArray(obj)) return 0;
  let n = 0;
  for (const k of Object.keys(obj)) n += countLeafKeys(obj[k]);
  return n;
}

// Several files per locale: the namespaces, their source files and lock
// files, the target directories, and what the run leaves alone.
function checkNamespaces(layout, paths, cwd, { w, e }) {
  const show = (path) => relative(cwd, path) || path;
  let found;
  try {
    found = layout.discover();
  } catch (errObj) {
    e(errObj.message);
    return;
  }
  const { namespaces, excluded, nested } = found;
  if (!found.exists) {
    e(`Source directory ${show(layout.sourceDir)} not found.`);
    return;
  }
  if (!namespaces.length) {
    e(`No source catalogs in ${show(layout.sourceDir)}: each ${layout.ext} file there is a namespace.`);
    return;
  }
  ok(`Catalog format ${layout.format.label}, several files per locale named ${layout.pattern} in ${show(layout.dir)}/: ${namespaces.length} namespace${namespaces.length === 1 ? "" : "s"} (${namespaces.join(", ")}).`);
  if (excluded.length) info(excludedNote(layout, excluded, show));
  if (nested.length) w(nestedDirectoriesNote(nested, show));
  const leftover = leftoverLock({ layout, namespaces, cwd, configPath: paths.config ? paths.configPath : null, show });
  if (leftover.stop) e(leftover.stop.replace(/ Nothing was sent or written\.$/, ""));
  if (leftover.note) info(leftover.note);

  const catalogs = layout.readCatalogs(namespaces);
  for (const { name, source } of catalogs) {
    const file = show(layout.sourceFor(name));
    if (!source) {
      try {
        readCatalog(layout.format, layout.sourceFor(name), { file, locale: layout.sourceLocale });
      } catch (errObj) {
        e(`Source catalog failed to parse: ${errObj.message}`);
      }
      continue;
    }
    const keys = countLeafKeys(source.messages);
    if (keys === 0) w(`${file} has no keys yet. Add your strings before running autoglot.`);
    else ok(`${file} parses with ${keys} key${keys === 1 ? "" : "s"}.`);
  }

  let survey;
  try {
    survey = layout.survey(catalogs);
  } catch (errObj) {
    e(errObj.message);
    return;
  }
  for (const { locale, path } of survey.foreign) {
    info(`${show(path)} is not treated as a target: fewer than half of its keys are keys of the source catalog. autoglot will not write it. If it is a translation, list your target locales as "locales": [..., "${locale}"] in translate.config.json.`);
  }
  if (survey.orphans.length) info(orphansNote(layout, survey.orphans, show));
  const targets = layout.allowlist ? paths.locales.filter((locale) => !layout.isSource(locale)) : survey.targets;
  if (targets.length === 0 && layout.allowlist) {
    e(noTargetsMessage(paths.configPath));
  } else if (targets.length === 0) {
    w(`No target locale directories in ${show(layout.dir)}/. Add some with \`autoglot add <locale>\`.`);
  } else {
    ok(`${targets.length} target locale${targets.length === 1 ? "" : "s"}: ${targets.join(", ")}`);
  }
  for (const { ns, locales, missing } of namespaceAdoptHints(layout)) {
    w(`Namespace ${ns}: ${adoptHint(locales)} Until then${missing ? `, or until an empty ${show(layout.lockFor(ns))} is created,` : ""} the run stops before it sends anything.`);
  }

  for (const ns of namespaces) {
    const lockFile = layout.lockFor(ns);
    if (!existsSync(lockFile)) continue;
    if (/^version:\s*1\b/m.test(readFileSync(lockFile, "utf8"))) ok(`${show(lockFile)} has version 1 header.`);
    else w(`${show(lockFile)} exists but doesn't look like an autoglot lock file.`);
  }
  for (const { path, ns } of layout.orphanLocks()) {
    info(`${show(path)} is the lock file of no namespace: there is no ${show(layout.sourceFor(ns))}. autoglot leaves it alone; delete it if that namespace is gone.`);
  }

}
