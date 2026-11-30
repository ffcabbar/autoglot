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

import { readFileSync, writeFileSync, existsSync, mkdirSync, lstatSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { findRepoRoot } from "./config.mjs";
import { spawnSync } from "node:child_process";
import { ask, select, multiselect, confirm, info, ok, warn, err, step, c, closePrompts } from "./prompts.mjs";
import { detect, LOCALE_CATALOG } from "./detect.mjs";
import { detectPackageManager, installCommand, PACKAGE_MANAGERS } from "./pm.mjs";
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
    }
  }
  return opts;
}

function workflowFor(cwd) {
  const root = findRepoRoot(cwd) || cwd;
  const appDir = relative(root, cwd).split(sep).join("/");
  const workflowName = appDir
    ? `translate-${createHash("sha256").update(appDir).digest("hex").slice(0, 12)}`
    : "translate";
  const path = `.github/workflows/${workflowName}.yml`;
  return {
    baseDir: root,
    path,
    content: common.workflow({ appDir, workflowName }),
  };
}

// Check parents before mkdir so repository-controlled symlinks cannot redirect writes.
function scaffoldExists(baseDir, path) {
  let full = baseDir;
  for (const segment of path.split("/")) {
    full = join(full, segment);
    const entry = lstatSync(full, { throwIfNoEntry: false });
    if (!entry) return false;
    if (entry.isSymbolicLink()) throw new Error(`refusing to follow symbolic link: ${full}`);
  }
  return true;
}

export async function run(argv = []) {
  const opts = parseInitArgs(argv);
  const defaultLocale = "en";
  const nonInteractive = opts.locales !== null;
  if (nonInteractive && opts.locales.some((locale) => !LOCALE_CODE.test(locale) || locale === defaultLocale)) {
    process.stderr.write("autoglot init: expected target locale codes other than en, e.g. --locales=de,pt-BR.\n");
    process.exitCode = 1;
    return;
  }

  const cwd = process.cwd();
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
  if (fw.note) info(fw.note);

  // Pick locales
  step("Locales");
  let targetLocales = opts.locales;
  if (!nonInteractive) {
    const localeChoices = LOCALE_CATALOG.map((l) => ({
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
      if (LOCALE_CODE.test(customLocale)) {
        targetLocales.push(customLocale);
      } else {
        warn(`"${customLocale}" doesn't look like an ISO locale code. Skipping.`);
      }
    }
  }

  ok(`Source: ${defaultLocale} → Targets: ${targetLocales.join(", ")}`);

  // Note: we deliberately do NOT run `npm install` here. Auto-install of a
  // runtime i18n library is fragile (peer-dep mismatches across React 18/19,
  // RN versions, monorepo hoisting). We just print the command and let the
  // user own that step.
  //
  // Use the template's full runtimePackages list (e.g. RN needs both i18next
  // AND react-i18next, not just one) instead of the single fw.runtime label.
  let runtimeInstallHint = null;
  if (fw.runtime) {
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

  // Common files
  filesToWrite.push({
    path: "messages/en.json",
    content: common.exampleEnJson(),
  });
  for (const loc of targetLocales) {
    filesToWrite.push({
      path: `messages/${loc}.json`,
      content: common.emptyLocale(),
      });
  }
  filesToWrite.push({
    path: "translate.config.json",
    content: common.translateConfig({ source: "messages/en.json", messagesDir: "messages" }),
  });
  const workflow = workflowFor(cwd);
  filesToWrite.push(workflow);

  // Framework-specific files
  let followupNotes = [];
  const tpl = TEMPLATES[fw.key];
  if (tpl) {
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
      const exists = scaffoldExists(baseDir, f.path);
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
    if (scaffoldExists(baseDir, f.path)) {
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
  numbered.push(
    `Add ${c.bold}ANTHROPIC_API_KEY${c.reset} to your repo secrets:\n      ${c.dim}gh secret set ANTHROPIC_API_KEY${c.reset}`,
    `Edit ${c.bold}messages/en.json${c.reset} with real strings.`,
    workflow.baseDir === cwd
      ? `Push to a branch — autoglot will translate and commit \`messages/<locale>.json\` files.`
      : `Review ${relative(cwd, join(workflow.baseDir, workflow.path))}, then push to a branch.`,
  );
  for (const note of followupNotes) numbered.push(note);
  numbered.forEach((note, i) => {
    process.stdout.write(`  ${c.dim}${i + 1}.${c.reset} ${note}\n`);
  });

  process.stdout.write(`\nMore: ${c.cyan}https://github.com/ffcabbar/autoglot${c.reset}\n`);
  closePrompts();
}
