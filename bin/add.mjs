// `autoglot add <locale> [<locale>...]` — add new target locales.
//
// Creates an empty target catalog in the project's format and naming
// (messages/<locale>.json by default; with one directory per locale, the
// directory and the file in it; with several files per locale, the
// directory and one file per namespace). The next run populates it.
// Idempotent: if the file already exists, we leave it alone.

import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, relative, basename, dirname } from "node:path";
import { info, ok, warn, err, step } from "./prompts.mjs";
import { resolvePaths, parseSharedFlags } from "./config.mjs";
import { blockedMessage, catalogLayout, isLocaleName } from "./catalogs.mjs";
import { catalogBytes, readCatalog } from "./formats/index.mjs";

export async function run(argv = []) {
  const { args, positional } = parseSharedFlags(argv);
  if (positional.length === 0) {
    err("Usage: autoglot add <locale> [<locale>...]");
    err("Example: autoglot add tr ja zh");
    process.exit(1);
  }

  const cwd = process.cwd();
  step("autoglot add");

  let paths;
  let layout;
  try {
    paths = resolvePaths(args, cwd);
    layout = catalogLayout(paths);
  } catch (e) {
    err(e.message);
    process.exit(1);
  }
  if (!paths.config) {
    warn("translate.config.json not found — using default messages/ dir. Run `autoglot init` first if this is a new project.");
  }
  if (layout.namespaced) return addNamespaces(layout, positional, cwd);

  if (!existsSync(paths.source)) {
    err(`Source file ${relative(cwd, paths.source) || paths.source} not found. Run \`autoglot init\` first.`);
    process.exit(1);
  }

  // An empty target mirrors the source where the format needs it: the locale
  // root of a Rails YAML file, "@@locale" in ARB. JSON starts as "{}".
  let sourceMeta = null;
  if (!layout.legacyJson) {
    try {
      sourceMeta = readCatalog(layout.format, paths.source, {
        file: relative(cwd, paths.source) || paths.source, locale: layout.sourceLocale,
      }).meta;
    } catch (e) {
      err(e.message);
      process.exit(1);
    }
  }

  let added = 0;
  let already = 0;
  for (const given of positional) {
    // Other formats also take pt_BR, pt-BR and zh-Hans, and the file gets the
    // spelling the format's tools expect (app_pt_BR.arb, pt-BR.yml).
    let code = given;
    try {
      // An existing app_pt_BR.arb is the catalog for both pt-BR and pt_BR.
      if (/^[^\\/]+$/.test(given)) code = layout.resolveName(given);
    } catch (e) {
      err(e.message);
      process.exit(1);
    }
    if (!(layout.legacyJson ? /^[a-z]{2,3}(-[A-Z]{2})?$/.test(code) : isLocaleName(code) || layout.allowlist?.(code))) {
      warn(`"${code}" doesn't look like an ISO locale code. Skipping.`);
      continue;
    }
    const localePath = layout.pathFor(code);
    // With one directory per locale, the source's own locale directory also
    // when the source file is kept outside the pattern.
    if (localePath.toLowerCase() === paths.source.toLowerCase() || (layout.localeDirs && layout.isSource(code, paths.source))) {
      warn(`"${code}" is the source locale. Skipping.`);
      continue;
    }
    const displayPath = relative(cwd, localePath) || localePath;
    const blocked = layout.blockedPath(code);
    if (blocked) {
      err(blockedMessage(blocked, localePath, (path) => relative(cwd, path) || path, "created"));
      process.exit(1);
    }
    if (existsSync(localePath)) {
      info(`${displayPath} already exists — leaving it alone.`);
      already++;
      continue;
    }
    if (layout.localeDirs) mkdirSync(dirname(localePath), { recursive: true });
    writeFileSync(localePath, catalogBytes(layout.format, layout.format.serialize({}, { meta: null, sourceMeta, locale: code })));
    ok(displayPath);
    if (layout.allowlist && !layout.allowlist(code)) {
      warn(`"${code}" is not in "locales" in translate.config.json. Add it there, or autoglot will not translate this file.`);
    }
    added++;
  }

  step("Next");
  if (added > 0) {
    info(`Push to a branch — autoglot will populate ${added} new file${added === 1 ? "" : "s"} on the next run.`);
  } else if (already > 0) {
    info("Nothing to do. All requested locales already exist.");
  }
}

// Several files per locale: the locale's directory, with an empty file for
// every namespace of the source, each shaped after its namespace's source.
// Files that exist are left alone.
function addNamespaces(layout, positional, cwd) {
  const show = (path) => relative(cwd, path) || path;
  let namespaces;
  try {
    ({ namespaces } = layout.discover());
  } catch (e) {
    err(e.message);
    process.exit(1);
  }
  if (!namespaces.length) {
    err(`No source catalogs in ${show(layout.sourceDir)}: each ${layout.ext} file there is a namespace. Run \`autoglot init\` first.`);
    process.exit(1);
  }
  const metas = new Map();
  for (const ns of namespaces) {
    try {
      metas.set(ns, readCatalog(layout.format, layout.sourceFor(ns), { file: show(layout.sourceFor(ns)), locale: layout.sourceLocale }).meta);
    } catch (e) {
      err(e.message);
      process.exit(1);
    }
  }

  let added = 0;
  let already = 0;
  for (const given of positional) {
    let code = given;
    try {
      if (/^[^\\/]+$/.test(given)) code = layout.resolveName(given);
    } catch (e) {
      err(e.message);
      process.exit(1);
    }
    if (!(isLocaleName(code) || layout.allowlist?.(code))) {
      warn(`"${code}" doesn't look like an ISO locale code. Skipping.`);
      continue;
    }
    if (layout.isSource(code)) {
      warn(`"${code}" is the source locale. Skipping.`);
      continue;
    }
    // Nothing is created for a locale while one of its files cannot be.
    const files = namespaces.map((ns) => ({ ns, catalog: layout.layoutFor(ns) })).map(({ ns, catalog }) => ({ ns, path: catalog.pathFor(code), blocked: catalog.blockedPath(code) }));
    for (const { path, blocked } of files) {
      if (blocked) {
        err(blockedMessage(blocked, path, show, "created"));
        process.exit(1);
      }
    }
    let created = 0;
    for (const { ns, path } of files) {
      if (existsSync(path)) {
        info(`${show(path)} already exists — leaving it alone.`);
        already++;
        continue;
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, catalogBytes(layout.format, layout.format.serialize({}, { meta: null, sourceMeta: metas.get(ns), locale: code })));
      ok(show(path));
      added++;
      created++;
    }
    if (created && layout.allowlist && !layout.allowlist(code)) {
      warn(`"${code}" is not in "locales" in translate.config.json. Add it there, or autoglot will not translate these files.`);
    }
  }

  step("Next");
  if (added > 0) {
    info(`Push to a branch — autoglot will populate ${added} new file${added === 1 ? "" : "s"} on the next run.`);
  } else if (already > 0) {
    info("Nothing to do. All requested locales already exist.");
  }
}
