// `autoglot add <locale> [<locale>...]` — add new target locales.
//
// Creates an empty target catalog in the project's format and naming
// (messages/<locale>.json by default; with one directory per locale, the
// directory and the file in it). The next run populates it.
// Idempotent: if the file already exists, we leave it alone.

import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, relative, basename, dirname } from "node:path";
import { info, ok, warn, err, step } from "./prompts.mjs";
import { resolvePaths, parseSharedFlags } from "./config.mjs";
import { catalogLayout, isLocaleName } from "./catalogs.mjs";
import { readCatalog } from "./formats/index.mjs";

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
    if (existsSync(localePath)) {
      info(`${displayPath} already exists — leaving it alone.`);
      already++;
      continue;
    }
    if (layout.localeDirs) {
      const blocked = layout.blockedPath(code);
      if (blocked) {
        err(`${relative(cwd, blocked) || blocked} is a file, not a directory, so ${displayPath} cannot be created. Move it out of the way and run again.`);
        process.exit(1);
      }
      mkdirSync(dirname(localePath), { recursive: true });
    }
    writeFileSync(localePath, layout.format.serialize({}, { meta: null, sourceMeta, locale: code }));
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
