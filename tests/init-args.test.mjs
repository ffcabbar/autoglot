import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { parseInitArgs } from "../bin/init.mjs";
import { safeEnv } from "./fixtures/test-env.mjs";

const ACTION_CLI = fileURLToPath(new URL("../.github/scripts/action-cli.mjs", import.meta.url));
const CLI = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));

describe("parseInitArgs", () => {
  test("defaults: install off, pm null", () => {
    assert.deepEqual(parseInitArgs([]), { install: false, installExplicit: false, pm: null, locales: null });
  });

  test("--install turns install on and marks explicit", () => {
    assert.deepEqual(parseInitArgs(["--install"]), { install: true, installExplicit: true, pm: null, locales: null });
  });

  test("--no-install marks explicit and keeps install off", () => {
    assert.deepEqual(parseInitArgs(["--no-install"]), { install: false, installExplicit: true, pm: null, locales: null });
  });

  test("--pm=pnpm sets pm", () => {
    assert.equal(parseInitArgs(["--pm=pnpm"]).pm, "pnpm");
    assert.equal(parseInitArgs(["--pm=bun"]).pm, "bun");
    assert.equal(parseInitArgs(["--pm=yarn"]).pm, "yarn");
    assert.equal(parseInitArgs(["--pm=npm"]).pm, "npm");
  });

  test("unknown --pm value is ignored", () => {
    assert.equal(parseInitArgs(["--pm=cargo"]).pm, null);
  });

  test("combines flags", () => {
    assert.deepEqual(parseInitArgs(["--install", "--pm=pnpm", "--locales=de, pt-BR, de"]), {
      install: true,
      installExplicit: true,
      pm: "pnpm",
      locales: ["de", "pt-BR"],
    });
  });

  test("unknown flags are ignored (forward-compat)", () => {
    assert.deepEqual(parseInitArgs(["--future-flag"]), { install: false, installExplicit: false, pm: null, locales: null });
  });
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "autoglot-init-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

function runInit(cwd, ...args) {
  const result = spawnSync(process.execPath, [CLI, "init", ...args], {
    cwd,
    env: safeEnv({ CI: "true" }),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

test("init --locales scaffolds with closed stdin and preserves existing files across runs", (t) => {
  const cwd = fixture(t);
  const originalGerman = '{"welcome":"Willkommen"}\n';
  const originalWorkflow = "name: Existing workflow\n";
  writeFileSync(join(cwd, "package.json"), JSON.stringify({
    dependencies: { react: "*" },
    devDependencies: { vite: "*" },
  }));
  mkdirSync(join(cwd, "messages"));
  mkdirSync(join(cwd, ".github", "workflows"), { recursive: true });
  writeFileSync(join(cwd, "messages", "de.json"), originalGerman);
  writeFileSync(join(cwd, ".github", "workflows", "translate.yml"), originalWorkflow);

  const first = runInit(cwd, "--locales=de,pt-BR,new");
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stdout, /Which target locales|Add another locale|Proceed\?|Install runtime packages now|Installing with/);
  assert.deepEqual(readdirSync(join(cwd, "messages")).sort(), ["de.json", "en.json", "new.json", "pt-BR.json"]);
  assert.equal(readFileSync(join(cwd, "messages", "pt-BR.json"), "utf8"), "{}\n");
  const generated = readFileSync(join(cwd, "src", "i18n.ts"), "utf8");
  assert.match(generated, /"pt-BR": \{ translation: locale_pt_BR \}/);
  assert.match(generated, /import locale_new from "\.\.\/messages\/new\.json"/);
  assert.equal(JSON.parse(readFileSync(join(cwd, "translate.config.json"), "utf8")).source, "messages/en.json");

  const second = runInit(cwd, "--locales=de,pt-BR,new");
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /Wrote 0 files, skipped 7 existing files/);
  assert.equal(readFileSync(join(cwd, "messages", "de.json"), "utf8"), originalGerman);
  assert.equal(readFileSync(join(cwd, ".github", "workflows", "translate.yml"), "utf8"), originalWorkflow);
});

test("init --locales rejects invalid lists before creating files", (t) => {
  const cwd = fixture(t);
  for (const flag of ["--locales", "--locales=", "--locales=de,", "--locales=en,de", "--locales=de,../fr"]) {
    const result = runInit(cwd, flag);
    assert.equal(result.status, 1, flag);
    assert.match(result.stderr, /expected target locale codes/);
    assert.deepEqual(readdirSync(cwd), []);
  }
});

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("nested init generates a root workflow whose config works from the checkout root", (t) => {
  const root = fixture(t);
  git(root, "init");
  const app = join(root, "apps", "web");
  mkdirSync(app, { recursive: true });
  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);

  const workflowDir = join(root, ".github", "workflows");
  const [workflowName, ...otherFiles] = readdirSync(workflowDir);
  assert.match(workflowName, /^translate-[a-f0-9]+\.yml$/);
  assert.deepEqual(otherFiles, []);
  assert.match(result.stdout, new RegExp(workflowName));
  const workflow = readFileSync(join(workflowDir, workflowName), "utf8");
  assert.match(workflow, /- "apps\/web\/messages\/\*\.json"/);
  assert.match(workflow, /- "apps\/web\/translate\.config\.json"/);
  const configInput = JSON.parse(workflow.match(/^ {10}config: (.+)$/m)[1]);
  assert.equal(configInput, "apps/web/translate.config.json");
  assert.equal(readFileSync(join(app, "messages", "de.json"), "utf8"), "{}\n");
  assert.equal(existsSync(join(app, ".github")), false);
  assert.equal(existsSync(join(root, "messages")), false);
  assert.equal(existsSync(join(root, "translate.config.json")), false);

  const preview = spawnSync(process.execPath, [CLI, "--dry-run", `--config=${configInput}`], {
    cwd: root, encoding: "utf8", timeout: 5000, env: safeEnv(),
  });
  assert.ifError(preview.error);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /de\s+→ 3 keys/);

  writeFileSync(join(app, "translate.lock"), "");
  const stage = spawnSync(process.execPath, [ACTION_CLI, "stage"], {
    cwd: root, encoding: "utf8", timeout: 5000, env: safeEnv({ AUTOGLOT_CONFIG: configInput }),
  });
  assert.ifError(stage.error);
  assert.equal(stage.status, 0, stage.stderr);
  assert.equal(git(root, "diff", "--cached", "--name-only"), "apps/web/messages/de.json\napps/web/translate.lock");

  const customizedWorkflow = `# Project customization\n${workflow}`;
  writeFileSync(join(workflowDir, workflowName), customizedWorkflow);
  const second = runInit(app, "--locales=de,fr");
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /Wrote 1 file, skipped 4 existing files/);
  assert.equal(readFileSync(join(app, "messages", "fr.json"), "utf8"), "{}\n");
  assert.equal(readFileSync(join(workflowDir, workflowName), "utf8"), customizedWorkflow);
});

test("nested init preserves the root workflow and creates a separate workflow for each app", (t) => {
  const root = fixture(t);
  git(root, "init");
  const standalone = runInit(root, "--locales=de");
  assert.equal(standalone.status, 0, standalone.stderr);
  const workflowDir = join(root, ".github", "workflows");
  const rootWorkflow = readFileSync(join(workflowDir, "translate.yml"), "utf8");
  assert.match(rootWorkflow, /- messages\/en\.json/);
  assert.doesNotMatch(rootWorkflow, /config:/);

  for (const name of ["web", "mobile"]) {
    const app = join(root, "apps", name);
    mkdirSync(app, { recursive: true });
    const result = runInit(app, "--locales=de");
    assert.equal(result.status, 0, result.stderr);
  }

  const workflows = readdirSync(workflowDir).map((name) => readFileSync(join(workflowDir, name), "utf8"));
  assert.equal(workflows.length, 3);
  assert.ok(workflows.includes(rootWorkflow));
  assert.equal(workflows.filter((content) => content.includes('config: "apps/web/translate.config.json"')).length, 1);
  assert.equal(workflows.filter((content) => content.includes('config: "apps/mobile/translate.config.json"')).length, 1);
  assert.equal(new Set(workflows.map((content) => content.match(/^  group: (.+)$/m)[1])).size, 3);
});

test("nested init refuses a symlinked workflow directory before writing scaffold files", (t) => {
  const root = fixture(t);
  const outside = fixture(t);
  git(root, "init");
  const app = join(root, "apps", "web");
  mkdirSync(app, { recursive: true });
  symlinkSync(outside, join(root, ".github"), "junction");

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /refusing to follow symbolic link/);
  assert.deepEqual(readdirSync(outside), []);
  assert.deepEqual(readdirSync(app), []);
});

function workflowFilters(workflow) {
  return [...workflow.matchAll(/^      - ("[^\n]+")$/gm)].map(([, value]) => JSON.parse(value));
}

test("nested init watches the configured source and target catalogs", (t) => {
  const root = fixture(t);
  git(root, "init");
  const app = join(root, "apps", "web");
  const targets = join(root, "packages", "copy");
  mkdirSync(join(app, "locales"), { recursive: true });
  mkdirSync(targets, { recursive: true });
  const config = JSON.stringify({ source: "locales/es.json", messagesDir: "../../packages/copy", lockFile: "translate.lock" });
  writeFileSync(join(app, "translate.config.json"), config);
  writeFileSync(join(app, "locales", "es.json"), '{"welcome":"Hello"}\n');
  writeFileSync(join(targets, "de.json"), '{"welcome":"Hallo"}\n');

  const sourceAsTarget = runInit(app, "--locales=es");
  assert.equal(sourceAsTarget.status, 1);
  assert.match(sourceAsTarget.stderr, /expected target locale codes other than es/);

  const result = runInit(app, "--locales=de,en");
  assert.equal(result.status, 0, result.stderr);
  const workflowDir = join(root, ".github", "workflows");
  const [workflowName] = readdirSync(workflowDir);
  const workflow = readFileSync(join(workflowDir, workflowName), "utf8");
  assert.deepEqual(workflowFilters(workflow), [
    "packages/copy/*.json",
    "apps/web/locales/es.json",
    "apps/web/translate.config.json",
  ]);
  assert.equal(readFileSync(join(app, "translate.config.json"), "utf8"), config);
  assert.equal(existsSync(join(app, "messages")), false);

  assert.equal(readFileSync(join(targets, "de.json"), "utf8"), '{"welcome":"Hallo"}\n');
  assert.equal(readFileSync(join(targets, "en.json"), "utf8"), "{}\n");

  const configInput = JSON.parse(workflow.match(/^ {10}config: (.+)$/m)[1]);
  const preview = spawnSync(process.execPath, [CLI, "--dry-run", `--config=${configInput}`], {
    cwd: root, encoding: "utf8", timeout: 5000, env: safeEnv(),
  });
  assert.ifError(preview.error);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /en\s+→ 1 keys/);
});

test("nested init scaffolds app-local defaults for a partial config and waits for explicit paths before writing CI", (t) => {
  const root = fixture(t);
  git(root, "init");
  const app = join(root, "apps", "web");
  mkdirSync(app, { recursive: true });
  const config = { glossary: ["MyApp"], lockFile: "state/catalog.lock" };
  const configFile = join(app, "translate.config.json");
  const originalConfig = JSON.stringify(config);
  writeFileSync(configFile, originalConfig);

  const first = runInit(app, "--locales=de");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /"source": "messages\/en\.json", "messagesDir": "messages"/);
  assert.doesNotMatch(first.stdout, /"lockFile":/);
  assert.equal(readFileSync(configFile, "utf8"), originalConfig);
  assert.deepEqual(readdirSync(join(app, "messages")).sort(), ["de.json", "en.json"]);
  assert.equal(existsSync(join(root, "messages")), false);
  assert.equal(existsSync(join(root, ".github")), false);

  const local = spawnSync(process.execPath, [CLI, "--dry-run"], {
    cwd: app, encoding: "utf8", timeout: 5000, env: safeEnv(),
  });
  assert.ifError(local.error);
  assert.equal(local.status, 0, local.stderr);
  assert.match(local.stdout, /de\s+→ 3 keys/);

  writeFileSync(configFile, JSON.stringify({
    ...config, source: "messages/en.json", messagesDir: "messages",
  }));
  const second = runInit(app, "--locales=de");
  assert.equal(second.status, 0, second.stderr);
  const workflowDir = join(root, ".github", "workflows");
  const [workflowName] = readdirSync(workflowDir);
  const workflow = readFileSync(join(workflowDir, workflowName), "utf8");
  const configInput = JSON.parse(workflow.match(/^ {10}config: (.+)$/m)[1]);

  const preview = spawnSync(process.execPath, [CLI, "--dry-run", `--config=${configInput}`], {
    cwd: root, encoding: "utf8", timeout: 5000, env: safeEnv(),
  });
  assert.ifError(preview.error);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.stdout, local.stdout);

  mkdirSync(join(app, "state"));
  writeFileSync(join(app, config.lockFile), "");
  writeFileSync(join(root, "translate.lock"), "");
  const stage = spawnSync(process.execPath, [ACTION_CLI, "stage"], {
    cwd: root, encoding: "utf8", timeout: 5000, env: safeEnv({ AUTOGLOT_CONFIG: configInput }),
  });
  assert.ifError(stage.error);
  assert.equal(stage.status, 0, stage.stderr);
  assert.equal(git(root, "diff", "--cached", "--name-only"), "apps/web/messages/de.json\napps/web/state/catalog.lock");
});

test("nested init leaves catalogs outside the checkout for manual setup", (t) => {
  const parent = fixture(t);
  const root = join(parent, "repo");
  const app = join(root, "apps", "web");
  const outside = join(parent, "outside");
  mkdirSync(app, { recursive: true });
  mkdirSync(outside);
  git(root, "init");
  writeFileSync(join(app, "translate.config.json"), JSON.stringify({
    source: "../../../outside/en.json", messagesDir: "../../../outside",
  }));

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(existsSync(join(root, ".github")), false);
  assert.equal(existsSync(join(app, "messages")), false);
});

test("nested init leaves mixed-case Git metadata paths for manual setup", (t) => {
  const root = fixture(t);
  const app = join(root, "apps", "web");
  mkdirSync(app, { recursive: true });
  git(root, "init");
  writeFileSync(join(app, "translate.config.json"), JSON.stringify({
    source: "../../.GIT/en.json", messagesDir: "../../.GIT",
  }));

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Configured catalog paths require manual setup/);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.equal(existsSync(join(root, ".GIT", "en.json")), false);
  assert.equal(existsSync(join(root, ".GIT", "de.json")), false);
  assert.equal(existsSync(join(root, ".github")), false);
});

test("nested init leaves a default messages directory linked to Git metadata for manual setup", (t) => {
  const root = fixture(t);
  const app = join(root, "apps", "web");
  mkdirSync(app, { recursive: true });
  git(root, "init");
  const metadata = join(root, ".git");
  const entries = readdirSync(metadata).sort();
  symlinkSync(metadata, join(app, "messages"), "junction");

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Configured catalog paths require manual setup/);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.deepEqual(readdirSync(metadata).sort(), entries);
  assert.equal(existsSync(join(root, ".github")), false);
});

test("nested init leaves workflow setup manual for expression-like paths", (t) => {
  const root = fixture(t);
  git(root, "init");
  const app = join(root, "apps", '${{ github.actor }}');
  mkdirSync(app, { recursive: true });

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.equal(existsSync(join(root, ".github")), false);
  assert.equal(readFileSync(join(app, "messages", "de.json"), "utf8"), "{}\n");
});

test("nested init scaffolds app catalogs through a symlinked messages directory", (t) => {
  const root = fixture(t);
  git(root, "init");
  const app = join(root, "apps", "web");
  const shared = join(root, "shared");
  mkdirSync(app, { recursive: true });
  mkdirSync(shared);
  symlinkSync(shared, join(app, "messages"), "junction");

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(shared).sort(), ["de.json", "en.json"]);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.equal(existsSync(join(root, ".github")), false);
});

test("nested init leaves a default messages directory linked outside the checkout for manual setup", (t) => {
  const parent = fixture(t);
  const root = join(parent, "repo");
  const app = join(root, "apps", "web");
  const outside = join(parent, "outside");
  mkdirSync(app, { recursive: true });
  mkdirSync(outside);
  git(root, "init");
  symlinkSync(outside, join(app, "messages"), "junction");

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Configured catalog paths require manual setup/);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(existsSync(join(root, ".github")), false);
});

test("nested init preserves a linked source and leaves workflow setup manual", (t) => {
  const root = fixture(t);
  git(root, "init");
  const app = join(root, "apps", "web");
  const messages = join(app, "messages");
  mkdirSync(messages, { recursive: true });
  writeFileSync(join(root, "shared-en.json"), '{"hello":"Hello"}');
  symlinkSync("../../../shared-en.json", join(messages, "en.json"), "file");

  const result = runInit(app, "--locales=de");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /configure the workflow manually/);
  assert.equal(existsSync(join(root, ".github")), false);
  assert.equal(readFileSync(join(messages, "en.json"), "utf8"), '{"hello":"Hello"}');
  assert.equal(readFileSync(join(messages, "de.json"), "utf8"), "{}\n");
});

for (const dangling of [false, true]) {
  test(`nested init leaves workflow setup manual for a ${dangling ? "dangling" : "valid"} config symlink`, (t) => {
    const parent = fixture(t);
    const root = join(parent, "repo");
    const app = join(root, "apps", "web");
    mkdirSync(app, { recursive: true });
    git(root, "init");

    const target = join(parent, "outside.config.json");
    const contents = JSON.stringify({
      source: "messages/en.json", messagesDir: "messages", lockFile: "translate.lock",
    });
    if (!dangling) writeFileSync(target, contents);
    const configPath = join(app, "translate.config.json");
    symlinkSync(target, configPath, "file");

    const result = runInit(app, "--locales=de");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /configure the workflow manually/);
    assert.equal(existsSync(join(root, ".github")), false);
    assert.equal(readlinkSync(configPath), target);
    if (dangling) assert.equal(existsSync(target), false);
    else assert.equal(readFileSync(target, "utf8"), contents);
    assert.match(stripVTControlCharacters(result.stdout), /EXISTS \(will skip\)  translate\.config\.json/);
    assert.equal(readFileSync(join(app, "messages", "de.json"), "utf8"), "{}\n");
  });
}
