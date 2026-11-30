// Framework-agnostic templates: workflow, config, example messages.
// Pure functions returning strings. No I/O.

/**
 * Generate the GitHub Actions workflow.
 * @param {{ messagesDir?: string, appDir?: string, workflowName?: string }} [opts]
 */
export function workflow(opts = {}) {
  const { messagesDir = "messages", appDir = "", workflowName = "translate" } = opts;
  const config = appDir ? `${appDir}/translate.config.json` : "translate.config.json";
  // Escape GitHub's glob operators in the literal part of each path filter.
  const pattern = (path) => path.replace(/[\\*?+![\]]/g, "\\$&");
  // Fall back to a directory glob for expression-like names so GitHub sees a
  // literal filter, and decode the config input only after expression parsing.
  const appPattern = appDir.split("/").map((part) =>
    part.includes("${{") ? "*" : pattern(part)).join("/");
  const paths = appDir
    ? [`${appPattern}/${pattern(messagesDir)}/*.json`, `${appPattern}/translate.config.json`].map((path) => JSON.stringify(path))
    : [`${messagesDir}/en.json`, config];
  const configPath = /^\s/.test(config) ? `./${config}` : config;
  const configInput = configPath.includes("${{")
    ? `\${{ fromJSON('${JSON.stringify(configPath).replaceAll("$", "\\u0024").replaceAll("'", "''")}') }}`
    : configPath;
  return `name: ${workflowName}
on:
  push:
    branches: ["**"]
    paths:
${paths.map((path) => `      - ${path}`).join("\n")}

concurrency:
  group: ${workflowName}-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  translate:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: ffcabbar/autoglot@v1
        with:
          anthropic-api-key: \${{ secrets.ANTHROPIC_API_KEY }}
${appDir ? `          config: ${JSON.stringify(configInput)}\n` : ""}`;
}

/**
 * Generate translate.config.json for the project.
 * @param {{ source?: string, messagesDir?: string, model?: string, glossary?: string[] }} [opts]
 */
export function translateConfig(opts = {}) {
  const cfg = {
    source: opts.source || "messages/en.json",
    messagesDir: opts.messagesDir || "messages",
    lockFile: opts.lockFile || "translate.lock",
    model: opts.model || "claude-haiku-4-5",
    glossary: opts.glossary || [],
  };
  return JSON.stringify(cfg, null, 2) + "\n";
}

/**
 * The example en.json that init scaffolds.
 */
export function exampleEnJson() {
  return JSON.stringify(
    {
      common: {
        appName: "MyApp",
      },
      home: {
        title: "Welcome",
        cta: "Get started",
      },
    },
    null,
    2,
  ) + "\n";
}

export function emptyLocale() {
  return "{}\n";
}

export function localeImportName(locale) {
  return `locale_${locale.replace(/[^a-zA-Z0-9_$]/g, "_")}`;
}
