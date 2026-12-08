// `autoglot init` — scaffold a project with prompted or explicit target locales.
//
// Detects the framework and writes:
//   - messages/en.json (with example keys)
//   - messages/<locale>.json per chosen locale (empty)
//   - translate.config.json
//   - .github/workflows/translate.yml
//   - framework-specific files when supported (e.g. next-intl scaffold)
//
// Skips existing files.

import { readFileSync, writeFileSync, existsSync, mkdirSync, lstatSync, realpathSync } from "node:fs";
import { basename, join, dirname, relative, sep, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { adoptHint, catalogLayout, isLocaleName, namespaceAdoptHints, unadoptedTargets } from "./catalogs.mjs";
import { findRepoRoot, resolvePaths } from "./config.mjs";
import { catalogBytes, readCatalog } from "./formats/index.mjs";
import { spawnSync } from "node:child_process";
import { ask, select, multiselect, confirm, info, ok, warn, err, step, c, closePrompts } from "./prompts.mjs";
import { detect, LOCALE_CATALOG } from "./detect.mjs";
import { detectPackageManager, installCommand, PACKAGE_MANAGERS } from "./pm.mjs";
import { PROVIDERS, PROVIDER_NAMES, checkBaseUrl, isCustomEndpoint, isLoopback } from "./providers/index.mjs";
import * as common from "./templates/common.mjs";
import * as nextAppRouter from "./templates/nextjs-app-router.mjs";
import * as nextPagesRouter from "./templates/nextjs-pages-router.mjs";
import * as reactNative from "./templates/react-native.mjs";
import * as expo from "./templates/expo.mjs";
import * as viteReact from "./templates/vite-react.mjs";
import * as vueI18n from "./templates/vue-i18n.mjs";

const TEMPLATES = {
  "nextjs-app": nextAppRouter,
  "nextjs-pages": nextPagesRouter,
  "expo": expo,
  "react-native": reactNative,
  "vite-react": viteReact,
  "vue": vueI18n,
};
const LOCALE_CODE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/**
 * Parse `init`-specific flags. Unknown flags are ignored (forward-compat).
 *
 *   --locales=de,fr      scaffold for explicit target locales without prompts
 *   --install            opt-in: run the package manager to install runtime deps
 *   --pm=npm|yarn|pnpm|bun  override the auto-detected package manager
 *   --no-install         force off (useful in CI if a default ever flips)
 *   --provider=<name>    scaffold for an AI provider other than Anthropic
 *   --model=<id>         model id to write to translate.config.json
 *   --base-url=<url>     API base URL to write to translate.config.json
 *
 * `provider`, `model` and `baseUrl` appear in the result only when passed.
 */
export function parseInitArgs(argv) {
  const opts = { install: false, installExplicit: false, pm: null, locales: null };
  for (const arg of argv) {
    if (arg === "--install") {
      opts.install = true;
      opts.installExplicit = true;
    } else if (arg === "--no-install") {
      opts.install = false;
      opts.installExplicit = true;
    } else if (arg.startsWith("--pm=")) {
      const v = arg.slice("--pm=".length);
      if (PACKAGE_MANAGERS.includes(v)) opts.pm = v;
    } else if (arg === "--locales" || arg.startsWith("--locales=")) {
      const values = arg.slice("--locales=".length).split(",");
      opts.locales = [...new Set(values.map((value) => value.trim()))];
    } else if (arg === "--provider" || arg.startsWith("--provider=")) {
      // A bare flag (`--provider openai`) yields "" and is rejected by run().
      opts.provider = arg.slice("--provider=".length).trim();
    } else if (arg === "--model" || arg.startsWith("--model=")) {
      opts.model = arg.slice("--model=".length).trim();
    } else if (arg === "--base-url" || arg.startsWith("--base-url=")) {
      opts.baseUrl = arg.slice("--base-url=".length).trim();
    }
  }
  return opts;
}

const CONFIG_NAME = "translate.config.json";

// How the generated workflow hands the key to the action.
//   Anthropic at its own endpoint: the original `anthropic-api-key` input.
//   Another vendor at its own endpoint: step `env:` with the vendor variable,
//     which autoglot only ever sends to that vendor's host.
//   A gateway or `openai-compatible`: the `api-key` input, which follows the
//     configured base URL by design.
//   No key needed: nothing.
function workflowKey(provider, baseUrl) {
  if (!provider.keyRequired) return { keySecret: "" };
  const secret = keySecretName(provider, baseUrl);
  if (secret === "ANTHROPIC_API_KEY") return {};
  return secret === "AUTOGLOT_API_KEY" ? { keySecret: secret } : { keyEnv: secret };
}

// A vendor's own variable is only used for its own endpoint. Anywhere else
// the key has to arrive as AUTOGLOT_API_KEY.
function keySecretName(provider, baseUrl) {
  const custom = baseUrl ? isCustomEndpoint(provider, baseUrl) : !provider.baseUrl;
  return (!custom && provider.keyEnv[0]) || "AUTOGLOT_API_KEY";
}

function checkoutPath(root, full) {
  const path = relative(root, full);
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return null;
  const segments = path.split(sep);
  if (segments.some((segment) => {
    const name = segment.toLowerCase();
    if (process.platform === "win32") {
      // Win32 ignores trailing dots and spaces and can expose a DOS short name.
      return /^(?:\.git|git~1)[. ]*$/.test(name);
    }
    return name === ".git";
  })) return null;
  return segments.join("/");
}

function workflowFor(root, appDir, catalogs) {
  const workflowName = appDir
    ? `translate-${createHash("sha256").update(appDir).digest("hex").slice(0, 12)}`
    : "translate";
  return {
    baseDir: root,
    path: `.github/workflows/${workflowName}.yml`,
    content: common.workflow({ appDir, workflowName, ...catalogs }),
    protectParents: Boolean(appDir),
  };
}

function symlinkInPath(baseDir, path) {
  let full = baseDir;
  for (const segment of path.split("/")) {
    full = join(full, segment);
    const entry = lstatSync(full, { throwIfNoEntry: false });
    if (!entry) return null;
    if (entry.isSymbolicLink()) return full;
  }
  return null;
}

function scaffoldExists(file, cwd) {
  const baseDir = file.baseDir || cwd;
  if (file.protectParents) {
    const symlink = symlinkInPath(baseDir, dirname(file.path).split(sep).join("/"));
    if (symlink) throw new Error(`refusing to follow symbolic link: ${symlink}`);
  }
  // Preserve the entry itself, including a symbolic link with a missing target.
  return lstatSync(join(baseDir, file.path), { throwIfNoEntry: false }) !== undefined;
}

export async function run(argv = []) {
  const opts = parseInitArgs(argv);
  for (const [flag, value] of [["provider", opts.provider], ["model", opts.model], ["base-url", opts.baseUrl]]) {
    if (value === "") {
      process.stderr.write(`autoglot init: --${flag} needs a value, e.g. --${flag}=<value>.\n`);
      process.exitCode = 1;
      return;
    }
  }
  if (opts.baseUrl !== undefined) {
    try {
      opts.baseUrl = checkBaseUrl(opts.baseUrl, PROVIDERS[opts.provider || "anthropic"]?.api);
    } catch (error) {
      process.stderr.write(`autoglot init: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
  }
  if (opts.provider !== undefined && !Object.hasOwn(PROVIDERS, opts.provider)) {
    process.stderr.write(`autoglot init: unknown provider '${opts.provider}'. Known: ${PROVIDER_NAMES.join(", ")}.\n`);
    process.exitCode = 1;
    return;
  }
  const providerName = opts.provider || "anthropic";
  const provider = PROVIDERS[providerName];
  const defaultLocale = "en";
  const nonInteractive = opts.locales !== null;
  const cwd = process.cwd();
  const root = findRepoRoot(cwd) || cwd;
  const appDir = checkoutPath(root, cwd);
  if (appDir === null) {
    err("Run init from a working tree directory.");
    process.exitCode = 1;
    closePrompts();
    return;
  }
  const configPath = join(cwd, CONFIG_NAME);
  const defaultSource = join(cwd, "messages/en.json");
  const defaultMessagesDir = join(cwd, "messages");
  let resolved;
  let layout;
  const existingConfig = existsSync(configPath);
  let rawConfig = {};
  try {
    resolved = resolvePaths({ config: configPath }, cwd);
    layout = catalogLayout(resolved);
    if (existingConfig) rawConfig = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    err(error.message);
    process.exitCode = 1;
    closePrompts();
    return;
  }
  const { source, messagesDir, lockFile } = resolved;
  const sourceLocale = layout.legacyJson ? basename(source, ".json") : layout.sourceLocale ?? basename(source);
  // Other formats take pt_BR, pt-BR and zh-Hans too, and files get the
  // spelling the format's tools expect (app_pt_BR.arb, pt-BR.yml), as in `add`.
  const validLocale = (locale) => (layout.legacyJson ? LOCALE_CODE.test(locale) : isLocaleName(locale));
  if (nonInteractive && !layout.legacyJson) {
    try {
      opts.locales = [...new Set(opts.locales.map((locale) => (/^[^\\/]+$/.test(locale) ? layout.resolveName(locale) : locale)))];
    } catch (error) {
      process.stderr.write(`autoglot init: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
  }
  if (nonInteractive && opts.locales.some((locale) => !validLocale(locale) || locale === sourceLocale)) {
    process.stderr.write(`autoglot init: expected target locale codes other than ${sourceLocale}, e.g. --locales=de,pt-BR.\n`);
    process.exitCode = 1;
    return;
  }

  step("autoglot init");
  info(`cwd: ${c.dim}${cwd}${c.reset}`);

  const pkgPath = join(cwd, "package.json");
  let pkg = {};
  let hasPkg = false;
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      hasPkg = true;
    } catch (e) {
      warn(`Couldn't parse package.json: ${e.message}`);
    }
  } else {
    warn("No package.json found — running in generic mode (workflow + messages only).");
  }

  // Detect framework
  const present = new Set();
  for (const p of ["src/app", "app", "src/pages", "pages"]) {
    if (existsSync(join(cwd, p))) present.add(p);
  }
  const fw = detect(pkg, present);
  ok(`Detected: ${c.bold}${fw.label}${c.reset}`);
  // A format an app reads by itself needs no i18n library to pair it with.
  const nativeNotes = {
    strings: "We'll add translated .strings files and the workflow only. iOS and macOS apps read Localizable.strings themselves: no i18n library is needed.",
    android: "We'll add translated values-<locale>/ files and the workflow only. Android reads them as string resources: no i18n library is needed.",
  };
  if (fw.note) info(nativeNotes[layout.format.name] ?? fw.note);

  // Pick locales
  step("Locales");
  let targetLocales = opts.locales;
  if (!nonInteractive) {
    const localeCatalog = sourceLocale === defaultLocale
      ? LOCALE_CATALOG
      : [{ code: "en", label: "English (en)" }, ...LOCALE_CATALOG];
    const localeChoices = localeCatalog.filter((l) => l.code !== sourceLocale).map((l) => ({
      label: l.label,
      value: l.code,
      default: ["es", "de", "tr"].includes(l.code),
    }));
    targetLocales = await multiselect("Which target locales to translate into?", localeChoices);
    if (targetLocales.length === 0) {
      err("Need at least one target locale. Aborting.");
      process.exitCode = 1;
      closePrompts();
      return;
    }

    const customLocale = await ask("Add another locale not in the list? (ISO code, e.g. \"hi\")", "");
    if (customLocale) {
      if (validLocale(customLocale)) {
        targetLocales.push(customLocale);
      } else {
        warn(`"${customLocale}" doesn't look like an ISO locale code. Skipping.`);
      }
    }
  }

  const customCatalogs = source !== defaultSource || messagesDir !== defaultMessagesDir;
  const sourcePath = checkoutPath(root, source);
  const targetDir = checkoutPath(root, messagesDir);
  const appConfig = checkoutPath(root, configPath);
  const catalogPaths = [sourcePath, targetDir];
  const localCatalogs = !catalogPaths.includes(null) &&
    ![rawConfig.source, rawConfig.messagesDir, rawConfig.files].some((path) => typeof path === "string" && path && isAbsolute(path));
  const symlinkedCatalogs = (customCatalogs || appDir) && localCatalogs &&
    catalogPaths.some((path) => path && symlinkInPath(root, path));
  const externalDefaultMessagesDir = appDir && !customCatalogs && existsSync(defaultMessagesDir) &&
    checkoutPath(realpathSync(root), realpathSync(defaultMessagesDir)) === null;
  const scaffoldCatalogs = localCatalogs && !(customCatalogs && symlinkedCatalogs) &&
    !externalDefaultMessagesDir;
  const lockPath = checkoutPath(root, lockFile);
  const localLock = lockPath !== null && !(rawConfig.lockFile && isAbsolute(rawConfig.lockFile)) &&
    !(lockPath && symlinkInPath(root, lockPath));

  if (targetLocales.includes(sourceLocale)) {
    warn(`Skipping ${sourceLocale} because it is the configured source locale.`);
    targetLocales = targetLocales.filter((locale) => locale !== sourceLocale);
  }
  if (!targetLocales.length) {
    err("Need at least one target locale different from the source.");
    process.exitCode = 1;
    closePrompts();
    return;
  }

  ok(`Source: ${customCatalogs ? relative(cwd, source) : defaultLocale} → Targets: ${targetLocales.join(", ")}`);

  // Note: we deliberately do NOT run `npm install` here. Auto-install of a
  // runtime i18n library is fragile (peer-dep mismatches across React 18/19,
  // RN versions, monorepo hoisting). We just print the command and let the
  // user own that step.
  //
  // Use the template's full runtimePackages list (e.g. RN needs both i18next
  // AND react-i18next, not just one) instead of the single fw.runtime label.
  let runtimeInstallHint = null;
  if (fw.runtime && !customCatalogs) {
    const templateForHint = TEMPLATES[fw.key];
    const pkgs = templateForHint?.runtimePackages || [fw.runtime];
    const installed = hasPkg
      ? pkgs.every((p) => pkg.dependencies?.[p] || pkg.devDependencies?.[p])
      : false;
    if (installed) {
      ok(`${pkgs.join(" + ")} already installed.`);
    } else {
      runtimeInstallHint = pkgs.join(" ");
    }
  }

  // Build the file list
  step("Plan");
  const filesToWrite = [];

  if (scaffoldCatalogs && layout.namespaced) {
    // Several files per locale: an empty file per namespace of the source in
    // each target locale's directory, shaped after that namespace's source.
    let namespaces = [];
    try {
      ({ namespaces } = layout.discover());
      if (!namespaces.length) warn(`No source catalogs in ${relative(cwd, layout.sourceDir) || layout.sourceDir}. Create your ${layout.format.label} source catalogs (one file per namespace), then run \`autoglot add <locale>\`.`);
    } catch (error) {
      warn(`${error.message} Fix the source catalogs, then run \`autoglot add <locale>\`.`);
    }
    const metas = [];
    for (const ns of namespaces) {
      try {
        metas.push([ns, readCatalog(layout.format, layout.sourceFor(ns), { file: relative(cwd, layout.sourceFor(ns)) || layout.sourceFor(ns), locale: layout.sourceLocale }).meta]);
      } catch (error) {
        warn(`${error.message} Fix the source catalog, then run \`autoglot add <locale>\`.`);
        metas.length = 0;
        break;
      }
    }
    for (const loc of targetLocales) {
      for (const [ns, sourceMeta] of metas) {
        filesToWrite.push({
          baseDir: root,
          path: checkoutPath(root, layout.layoutFor(ns).pathFor(loc)),
          content: catalogBytes(layout.format, layout.format.serialize({}, { meta: null, sourceMeta, locale: loc })),
        });
      }
    }
  } else if (scaffoldCatalogs && !layout.legacyJson) {
    // Other formats: init never invents a source catalog. It adds the empty
    // target files, shaped after the source the project already has.
    let sourceMeta;
    try {
      if (existsSync(source)) {
        sourceMeta = readCatalog(layout.format, source, { file: relative(cwd, source) || source, locale: layout.sourceLocale }).meta;
      } else warn(`${relative(cwd, source) || source} not found. Create your ${layout.format.label} source catalog, then run \`autoglot add <locale>\`.`);
    } catch (error) {
      warn(`${error.message} Fix the source catalog, then run \`autoglot add <locale>\`.`);
    }
    for (const loc of sourceMeta !== undefined ? targetLocales : []) {
      filesToWrite.push({
        baseDir: root,
        path: checkoutPath(root, layout.pathFor(loc)),
        content: catalogBytes(layout.format, layout.format.serialize({}, { meta: null, sourceMeta, locale: loc })),
      });
    }
  } else if (scaffoldCatalogs) {
    filesToWrite.push({ baseDir: root, path: sourcePath, content: common.exampleEnJson() });
    for (const loc of targetLocales) {
      filesToWrite.push({
        baseDir: root,
        path: checkoutPath(root, join(messagesDir, `${loc}.json`)),
        content: common.emptyLocale(),
      });
    }
  } else {
    warn("Configured catalog paths require manual setup. Add any missing locale files in the configured messages directory.");
  }
  filesToWrite.push({
    path: CONFIG_NAME,
    content: common.translateConfig({ provider: providerName, model: opts.model, baseUrl: opts.baseUrl }),
  });

  const symlinkedWorkflowPaths = appDir && (symlinkedCatalogs || symlinkInPath(root, appConfig));
  const workflowPathsSupported = scaffoldCatalogs && localLock && !symlinkedWorkflowPaths &&
    ![...catalogPaths, appConfig].some((path) => path.includes("${{"));
  const missingPaths = appDir && existingConfig && workflowPathsSupported
    ? Object.entries({ source, messagesDir, lockFile })
      .filter(([key]) => !rawConfig[key] && !(key === "messagesDir" && rawConfig.files))
    : [];
  // A GitHub runner cannot reach a model server on this machine.
  const localEndpoint = provider.local || (opts.baseUrl ? isLoopback(opts.baseUrl) : false);
  let workflow;
  if (localEndpoint) {
    info(`Skipping the GitHub workflow: ${provider.label} runs on this machine, and a GitHub runner cannot reach it. Run \`npx autoglot\` locally, or point "baseUrl" at a server the runner can reach and add a workflow by hand.`);
  } else if (missingPaths.length) {
    const fields = missingPaths.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(checkoutPath(cwd, value))}`).join(", ");
    warn(`Add the missing app-relative paths to ${CONFIG_NAME} and rerun init to generate the workflow: ${fields}`);
  } else if (workflowPathsSupported) {
    workflow = workflowFor(root, appDir, {
      sourcePath, targetDir, customCatalogs,
      ...(layout.legacyJson ? {} : layout.namespaced ? { namespaceExt: layout.ext } : layout.localeDirs ? { catalogRest: layout.rest.join("/"), dirPrefix: layout.prefix, dirSuffix: layout.suffix } : { catalogPrefix: layout.prefix, catalogSuffix: layout.suffix }),
      ...workflowKey(provider, opts.baseUrl),
    });
    filesToWrite.push(workflow);
  } else {
    warn("Autoglot could not generate scoped checkout paths. Review the configured paths and configure the workflow manually.");
  }

  // Framework templates import the default catalog paths.
  let followupNotes = [];
  const tpl = TEMPLATES[fw.key];
  if (tpl && !customCatalogs) {
    const hasExistingApp = present.has("src/app") || present.has("app");
    const ctx = { defaultLocale, locales: [defaultLocale, ...targetLocales], hasExistingApp };
    for (const f of tpl.files(ctx)) {
      filesToWrite.push({ path: f.path, content: f.content });
    }
    followupNotes = tpl.followupNotes(ctx);
  }

  // Show plan
  for (const f of filesToWrite) {
    const baseDir = f.baseDir || cwd;
    try {
      const exists = scaffoldExists(f, cwd);
      const status = exists ? `${c.yellow}EXISTS (will skip)${c.reset}` : `${c.green}CREATE${c.reset}`;
      process.stdout.write(`  ${status}  ${relative(cwd, join(baseDir, f.path))}\n`);
    } catch (error) {
      err(error.message);
      process.exitCode = 1;
      closePrompts();
      return;
    }
  }

  if (!nonInteractive && !(await confirm("\nProceed?", true))) {
    info("Aborted.");
    closePrompts();
    return;
  }

  // Write files
  step("Writing");
  let written = 0;
  let skipped = 0;
  for (const f of filesToWrite) {
    const baseDir = f.baseDir || cwd;
    const full = join(baseDir, f.path);
    if (scaffoldExists(f, cwd)) {
      skipped++;
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    try {
      writeFileSync(full, f.content, { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      skipped++;
      continue;
    }
    ok(relative(cwd, full));
    written++;
  }

  // Final report
  step("Done");
  info(`Wrote ${written} file${written === 1 ? "" : "s"}, skipped ${skipped} existing file${skipped === 1 ? "" : "s"}.`);

  // Optionally install runtime deps. Default is OFF — auto-install across
  // monorepos / mixed React versions is fragile. Opt in with --install.
  let installSucceeded = false;
  let installFailed = false;
  if (runtimeInstallHint) {
    const pkgs = runtimeInstallHint.split(" ").filter(Boolean);
    let shouldInstall = opts.install;
    if (!nonInteractive && !opts.installExplicit) {
      shouldInstall = await confirm(
        `Install runtime packages now (${pkgs.join(", ")})?`,
        false,
      );
    }
    if (shouldInstall) {
      const pm = opts.pm || detectPackageManager(cwd);
      const [bin, ...args] = installCommand(pm, pkgs);
      step(`Installing with ${pm}`);
      info(`${c.dim}${bin} ${args.join(" ")}${c.reset}`);
      const res = spawnSync(bin, args, { stdio: "inherit", cwd });
      if (res.status === 0) {
        ok(`Installed ${pkgs.join(", ")} via ${pm}.`);
        installSucceeded = true;
      } else {
        warn(`${pm} install exited with code ${res.status ?? "?"}. You can re-run manually.`);
        installFailed = true;
        if (nonInteractive) process.exitCode = 1;
      }
    }
  }

  step("Next steps");
  const numbered = [];
  if (runtimeInstallHint && !installSucceeded) {
    const hintPm = opts.pm || detectPackageManager(cwd);
    const [bin, ...args] = installCommand(hintPm, runtimeInstallHint.split(" ").filter(Boolean));
    const label = installFailed
      ? `Retry installing the runtime i18n library:`
      : `Install the runtime i18n library:`;
    numbered.push(`${label}\n      ${c.dim}${bin} ${args.join(" ")}${c.reset}`);
  }
  if (providerName !== "anthropic") {
    // An existing config is never overwritten, so compare with what is on disk.
    let saved = {};
    try {
      saved = JSON.parse(readFileSync(configPath, "utf8"));
    } catch { /* reported by the translation run */ }
    const missing = [
      ...(saved.provider === providerName ? [] : [`"provider": "${providerName}"`]),
      ...(saved.model ? [] : ['"model": "<model-id>"']),
      ...(provider.baseUrl || saved.baseUrl ? [] : ['"baseUrl": "<url>"']),
    ];
    if (missing.length) {
      numbered.push(`Set ${missing.join(" and ")} in ${c.bold}${CONFIG_NAME}${c.reset} for ${provider.label}.`);
    }
  }
  if (provider.keyRequired) {
    const secret = keySecretName(provider, opts.baseUrl);
    numbered.push(
      `Add ${c.bold}${secret}${c.reset} to your repo secrets:\n      ${c.dim}gh secret set ${secret}${c.reset}`,
    );
  }
  if (scaffoldCatalogs && layout.legacyJson) numbered.push(`Edit ${c.bold}${relative(cwd, source)}${c.reset} with real strings.`);
  // Translations that were here before autoglot: record them before the first run.
  let unadopted = [];
  try {
    if (layout.namespaced) {
      for (const { ns, locales } of namespaceAdoptHints(layout)) numbered.push(`Namespace ${ns}: ${adoptHint(locales)}`);
    } else if (existsSync(source)) {
      unadopted = unadoptedTargets({
        layout, lockFile, sourcePath: source,
        source: readCatalog(layout.format, source, { file: relative(cwd, source) || source, locale: layout.sourceLocale }),
      });
    }
  } catch { /* reported by the translation run */ }
  if (unadopted.length) numbered.push(adoptHint(unadopted));
  if (workflow) {
    numbered.push(appDir
      ? `Review ${relative(cwd, join(root, workflow.path))}, then push to a branch.`
      : layout.legacyJson
        ? "Push to a branch — autoglot will translate and commit `messages/<locale>.json` files."
        : `Push to a branch — autoglot will translate and commit the \`${relative(cwd, layout.pathFor("<locale>"))}\` files.`);
  }
  for (const note of followupNotes) numbered.push(note);
  numbered.forEach((note, i) => {
    process.stdout.write(`  ${c.dim}${i + 1}.${c.reset} ${note}\n`);
  });

  process.stdout.write(`\nMore: ${c.cyan}https://github.com/ffcabbar/autoglot${c.reset}\n`);
  closePrompts();
}
