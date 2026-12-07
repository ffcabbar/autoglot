#!/usr/bin/env node
// autoglot CLI dispatcher.
//
// Subcommands:
//   autoglot                  → run translation (default; reads translate.config.json)
//   autoglot init             → interactive scaffold for a new project
//   autoglot add <locale>     → add a new target locale
//   autoglot doctor           → health check of the current setup
//   autoglot --version | -v   → print version
//   autoglot --help | -h      → print help
//
// Anything that doesn't match a subcommand falls through to the
// translation engine, so action.yml's `npx -y autoglot --source=... --check`
// continues to work without changes.

import { readFileSync } from "node:fs";
import { providerHelpLines } from "./providers/index.mjs";

const argv = process.argv.slice(2);
const first = argv[0];

const HELP = `autoglot — AI-powered i18n translation bot

Usage
  npx autoglot                       Run translation (uses translate.config.json)
  npx autoglot init                  Interactive setup for a new project
  npx autoglot add <locale>          Add an empty target locale file
  npx autoglot doctor                Health check of your autoglot setup
  npx autoglot extract               Scan source files for hardcoded strings
  npx autoglot --version | -v        Print version
  npx autoglot --help | -h           Print help

init flags
  --locales=de,fr             Scaffold these target locales without prompts.
  --install                   Install runtime i18n library after scaffolding.
  --no-install                Skip the interactive install prompt.
  --pm=npm|yarn|pnpm|bun      Override the auto-detected package manager.
  --provider=<name>           Scaffold for this AI provider (default: anthropic).
  --model=<id>                Model id to write to translate.config.json.
  --base-url=<url>            API base URL to write to translate.config.json.

extract flags
  --write                     Merge candidates into messages/en.json (existing
                              keys are never overwritten).
  --source=<path>             Override the configured source catalog.
  --config=<path>             Select an autoglot configuration.
  --root=<path>               Override the directory to scan.

Translation flags (when no subcommand given)
  --check                     Exit 1 if translations or the shared lock need updates.
                              With --locales, check only the selected catalogs.
  --dry-run                   Show the plan without calling AI or updating translations.
  --quiet                     Suppress per-locale progress (auto-disabled in CI).
  --locales=de,fr             Restrict run to specific locales.
                              Match filename casing to distinguish case variants.
  --provider=<name>           AI provider (default: anthropic). See Providers below.
  --model=<id>                Override the configured model (default: claude-haiku-4-5).
                              Required for every provider except anthropic.
  --base-url=<url>            Override the provider's API base URL.
                              Required for --provider=openai-compatible.
  --chunk-size=<n>            Keys per request (default: 200).
  --max-output-tokens=<n>     Output token limit per request.
  --allow-insecure-http       Allow sending an API key over plain http to a
                              host other than this machine.
  --source=<path>             Override config.source (default: messages/en.json).
  --messages-dir=<path>       Override config.messagesDir (default: messages).
  --files=<pattern>           Catalog path pattern with one [locale] in the file
                              name, e.g. lib/l10n/app_[locale].arb, or as a
                              directory name, e.g. locales/[locale]/common.json,
                              or for Apple .strings in Xcode's directories,
                              MyApp/[locale].lproj/Localizable.strings, or for
                              Android, res/values-[locale]/strings.xml.
                              Several files per locale: [namespace] as the file
                              name, e.g. public/locales/[locale]/[namespace].json.
                              The directory comes from the pattern: --messages-dir
                              may only repeat it, and is refused with [namespace].
                              Formats: .json .arb .yaml .yml .properties .strings
                              .xml (chosen from the source file).
  --lock-file=<path>          Override config.lockFile (default: translate.lock,
                              or translate.[namespace].lock with [namespace]).
  --config=<path>             Custom config file path (default: translate.config.json).
  --import-languine[=<path>]  Seed our lock file from a languine.lock and exit.
  --adopt                     Record the translations already in your target files
                              as current in the lock file and exit, so the next
                              run sends only what is missing. Makes no provider
                              request, needs no API key, writes no catalog file.
                              Works with --locales and --dry-run.
  --include-changed           With --adopt: also accept translations of keys whose
                              source text changed since the lock recorded them.
  --summary-path=<path>       Where to write the markdown summary.

Providers (--provider=<name>, with the API key variable each one reads)
${providerHelpLines().join("\n")}

Environment
  ANTHROPIC_API_KEY           Required when sending translation requests to Anthropic.
  AUTOGLOT_API_KEY            API key for the selected provider. Wins over the
                              provider's own variable, and is the only key read
                              when --base-url points away from the provider's
                              own endpoint.
  AUTOGLOT_PROVIDER, AUTOGLOT_MODEL, AUTOGLOT_BASE_URL
                              Defaults for --provider, --model and --base-url.
  API keys are read from the environment only, never from translate.config.json.

Docs
  https://github.com/ffcabbar/autoglot
`;

if (first === "--version" || first === "-v") {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

if (first === "--help" || first === "-h" || first === "help") {
  process.stdout.write(HELP);
  process.exit(0);
}

if (first === "init") {
  const m = await import("./init.mjs");
  await m.run(argv.slice(1));
} else if (first === "add") {
  const m = await import("./add.mjs");
  await m.run(argv.slice(1));
  process.exit(0);
} else if (first === "doctor") {
  const m = await import("./doctor.mjs");
  await m.run(argv.slice(1));
  process.exit(0);
} else if (first === "extract") {
  const m = await import("./extract.mjs");
  await m.run(argv.slice(1));
  process.exit(process.exitCode ?? 0);
} else if (first && !first.startsWith("-")) {
  process.stderr.write(`autoglot: unknown subcommand '${first}'.\n`);
  process.stderr.write(`Run \`autoglot --help\` for the list of subcommands.\n`);
  process.exit(2);
} else {
  await import("./translate.mjs");
}
