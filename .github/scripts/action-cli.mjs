import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePaths } from "../../bin/config.mjs";

const overrides = {
  source: process.env.AUTOGLOT_SOURCE,
  "messages-dir": process.env.AUTOGLOT_MESSAGES_DIR,
  "lock-file": process.env.AUTOGLOT_LOCK_FILE,
  config: process.env.AUTOGLOT_CONFIG,
  // The action passes these inputs under private AUTOGLOT_INPUT_* names, so
  // an input that was left empty cannot blank out AUTOGLOT_MODEL,
  // AUTOGLOT_PROVIDER or AUTOGLOT_BASE_URL set with `env:` in the workflow.
  model: process.env.AUTOGLOT_INPUT_MODEL,
  provider: process.env.AUTOGLOT_INPUT_PROVIDER,
  "base-url": process.env.AUTOGLOT_INPUT_BASE_URL,
};

// Key inputs travel the same way. Keys reach the CLI through its environment
// only, never as an argument.
const env = { ...process.env };
for (const [input, name] of [
  ["AUTOGLOT_INPUT_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY"],
  ["AUTOGLOT_INPUT_API_KEY", "AUTOGLOT_API_KEY"],
]) {
  if (env[input]) env[name] = env[input];
}
for (const name of Object.keys(env)) {
  if (name.startsWith("AUTOGLOT_INPUT_")) delete env[name];
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

if (process.argv[2] === "stage") {
  const { source, messagesDir, lockFile } = resolvePaths(overrides);
  const files = existsSync(messagesDir)
    ? readdirSync(messagesDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => join(messagesDir, entry.name))
      .filter((path) => path !== source)
    : [];
  run("git", ["--literal-pathspecs", "add", "--", lockFile, ...files]);
}

const args = Object.entries(overrides)
  .filter(([, value]) => value)
  .map(([key, value]) => `--${key}=${value}`);
args.push(`--summary-path=${process.env.SUMMARY_PATH}`);

const version = process.env.AUTOGLOT_PACKAGE_VERSION;
if (version) {
  const npmArgs = ["--yes", "--package", `autoglot@${version}`, "--", "autoglot", ...args];
  if (process.platform === "win32") run("bash", ["-c", 'exec npx "$@"', "npx", ...npmArgs]);
  run("npx", npmArgs);
}

run(process.execPath, [fileURLToPath(new URL("../../bin/cli.mjs", import.meta.url)), ...args]);
