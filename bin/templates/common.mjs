// Framework-agnostic templates: workflow, config, example messages.
// Pure functions returning strings. No I/O.

/**
 * Generate the GitHub Actions workflow.
 */
export function workflow(opts = {}) {
  const { messagesDir = "messages", appDir = "", workflowName = "translate", keySecret = null, keyEnv = null,
    customCatalogs = false, sourcePath = `${appDir}/${messagesDir}/en.json`, targetDir = `${appDir}/${messagesDir}`,
    // Catalog file names are <prefix><locale><suffix>: "app_" + "de" + ".arb".
    catalogPrefix = "", catalogSuffix = ".json",
    // With one directory per locale, the path from a locale directory to its
    // catalog file, joined with "/": "common.json" for locales/de/common.json.
    catalogRest = null,
    // With one directory per locale, the fixed text around the locale in
    // each directory name: "" and ".lproj" for MyApp/de.lproj/. Separate from
    // catalogPrefix and catalogSuffix, whose defaults name JSON files.
    dirPrefix = "", dirSuffix = "",
    // With several files per locale (one per namespace), the extension of
    // the files in each locale directory: ".json" for locales/de/*.json.
    namespaceExt = null } = opts;
  const config = appDir ? `${appDir}/translate.config.json` : "translate.config.json";
  // Escape GitHub's glob operators in the literal part of each path filter.
  const pattern = (path) => path.replace(/[\\*?+![\]]/g, "\\$&");
  const targetPrefix = targetDir ? `${targetDir}/` : "";
  const coveredByGlob = (name) => namespaceExt !== null ? true
    : catalogRest !== null
    ? name.indexOf("/") > dirPrefix.length + dirSuffix.length && name.slice(name.indexOf("/") + 1) === catalogRest &&
      name.startsWith(dirPrefix) && name.slice(0, name.indexOf("/")).endsWith(dirSuffix)
    : !name.includes("/") && name.length > catalogPrefix.length + catalogSuffix.length &&
      name.startsWith(catalogPrefix) && name.endsWith(catalogSuffix);
  const paths = appDir || customCatalogs
    ? [
      // "*" in a GitHub path filter stops at "/": one locale directory deep.
      // The source locale's files are in one of those directories too.
      namespaceExt !== null
        ? `${pattern(targetPrefix)}*/*${pattern(namespaceExt)}`
        : catalogRest !== null
        ? `${pattern(targetPrefix)}${pattern(dirPrefix)}*${pattern(dirSuffix)}/${pattern(catalogRest)}`
        : `${pattern(targetPrefix)}${pattern(catalogPrefix)}*${pattern(catalogSuffix)}`,
      ...(sourcePath.startsWith(targetPrefix) && coveredByGlob(sourcePath.slice(targetPrefix.length))
        ? [] : [pattern(sourcePath)]),
      pattern(config),
    ].map((path) => JSON.stringify(path))
    : [`${messagesDir}/en.json`, config];
  const configInput = /^\s/.test(config) ? `./${config}` : config;
  // Anthropic keeps its original input. Other providers pass their key through
  // the generic `api-key` input; the provider itself is read from the config.
  // `keySecret: ""` means the provider needs no key.
  //
  // `keyEnv` names a vendor's own variable. It is passed as step `env:`, not
  // through `api-key`, because the vendor variable is only ever sent to that
  // vendor's own host, while `api-key` follows whatever base URL is configured.
  // `api-key` is for gateways and `openai-compatible`, where that is the point.
  const inputs = [
    ...(keyEnv ? []
      : keySecret === null ? ["anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}"]
      : keySecret ? [`api-key: \${{ secrets.${keySecret} }}`] : []),
    ...(appDir ? [`config: ${JSON.stringify(configInput)}`] : []),
  ];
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
${keyEnv ? `        env:\n          ${keyEnv}: \${{ secrets.${keyEnv} }}\n` : ""}${inputs.length ? `        with:\n${inputs.map((line) => `          ${line}\n`).join("")}` : ""}`;
}

/**
 * Generate translate.config.json for the project.
 * Without `provider` this is the Anthropic config it has always been. With one,
 * `model` is written only when given: other providers have no default model.
 * @param {{ source?: string, messagesDir?: string, model?: string, glossary?: string[], provider?: string, baseUrl?: string }} [opts]
 */
export function translateConfig(opts = {}) {
  const cfg = {
    source: opts.source || "messages/en.json",
    messagesDir: opts.messagesDir || "messages",
    lockFile: opts.lockFile || "translate.lock",
    ...(opts.provider && opts.provider !== "anthropic"
      ? {
        provider: opts.provider,
        ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
        ...(opts.model ? { model: opts.model } : {}),
      }
      : {
        ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
        model: opts.model || "claude-haiku-4-5",
      }),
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
