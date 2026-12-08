<h1 align="center">autoglot</h1>

<p align="center"><strong>One source catalog. Translations that keep up with your code.</strong></p>

<p align="center">
  <img src=".github/assets/hero-prism.webp" width="900" alt="A glass prism splits a single violet beam toward three tiles with different writing systems">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/autoglot"><img src="https://img.shields.io/npm/v/autoglot?color=8b5cf6" alt="npm version"></a>
  <a href="https://github.com/ffcabbar/autoglot/actions/workflows/ci.yml"><img src="https://github.com/ffcabbar/autoglot/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://github.com/ffcabbar/autoglot/tree/v1"><img src="https://img.shields.io/badge/GitHub%20Action-v1-8b5cf6?logo=githubactions&logoColor=white" alt="GitHub Action v1"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/autoglot?color=8b5cf6" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#providers">Providers</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#cli-flags">CLI reference</a>
</p>

autoglot translates message catalogs (JSON, Flutter ARB, YAML, Java `.properties`, Apple `.strings`, Android `strings.xml` (unreleased; not in 0.10.0); see [File formats](#file-formats)) with Claude by default, or with OpenAI, Gemini, a local model, or [another provider](#providers). Edit your source locale, then run the CLI or let the GitHub Action commit the updated translations to your branch. Your runtime library, such as [next-intl](https://next-intl.dev/), [react-i18next](https://react.i18next.com/), or [Vue I18n](https://vue-i18n.intlify.dev/), reads the resulting files.

- **Incremental.** A committed lock file tracks source strings. autoglot translates new, changed, and missing keys and removes orphaned entries.
- **Runs where you work.** Use Node.js 20+ locally or in CI. The CLI has zero runtime dependencies and sends translation requests to the AI provider you choose, with your own API key.
- **Reviewable.** The GitHub Action commits the translated catalog files and can post token usage and estimated cost on an open PR.

## Quickstart

### Quickstart — CLI (no GitHub)

With Node.js 20 or newer, create an empty directory and preview German translations. The preview needs no Git repository, GitHub account, or API key.

```bash
mkdir autoglot-demo
cd autoglot-demo
npx --yes autoglot@0.10.0 init --locales=de
npx --yes autoglot@0.10.0 --dry-run
```

`init` creates the English and German JSON catalogs and `translate.config.json`. It also generates a GitHub workflow file that you can ignore for local use. The dry run exits with status `0` and includes these lines for the fresh starter catalog.

```text
[translate] de     → 3 keys (dry-run)
[translate] Tokens:   0 in / 0 out
```

To check whether translations are up to date, run this separately.

```bash
npx --yes autoglot@0.10.0 --check
```

On this fresh catalog, the check prints `Locales needing updates: de` and exits with status `1` because the German translations are pending. Both commands leave the catalogs and lock file untouched.

#### Generate translations

When you're ready to translate, edit `messages/en.json`, set `ANTHROPIC_API_KEY` in your environment, and run the CLI without a preview flag. This sends requests to Anthropic and can incur API charges.

```bash
npx --yes autoglot@0.10.0
```

To translate with a different provider, see [Providers](#providers).

For a dry run with existing catalogs, see the [basic example](https://github.com/ffcabbar/autoglot/tree/main/examples/basic).

### Set up an existing app

Run `npx autoglot init` in your app directory and choose your target locales. To set them without prompts, use `npx --yes autoglot@0.10.0 init --locales=de,pt-BR`. Setup creates missing files and skips existing paths. Add `--install` to install the suggested runtime libraries. If that install fails, unattended setup exits with an error after printing the retry command.

If the app already has translated catalogs, run `npx autoglot --adopt` before the first translation run. Without it, the first run translates every key again and overwrites them. See [Adopting existing translations](#adopting-existing-translations).

For GitHub automation, add `ANTHROPIC_API_KEY` to your repository secrets before pushing changes to the source catalog. To scaffold for another provider, pass `--provider=<name>`; setup then writes that provider to the config, uses its secret name in the workflow, and prints which secret to add. For a provider that runs on your machine, such as `ollama`, setup skips the GitHub workflow, because a GitHub runner cannot reach it.

### Supported frameworks

| Framework | Runtime library | What `init` scaffolds |
|---|---|---|
| **Next.js (App Router)** | `next-intl` | `src/i18n/routing.ts`, `src/i18n/request.ts`, `src/middleware.ts`, plus a starter `src/app/[locale]/layout.tsx` + `page.tsx` if no `[locale]` segment exists. [Repository example](https://github.com/ffcabbar/autoglot/tree/main/examples/nextjs) |
| **Next.js (Pages Router)** | `next-i18next` | Messages + workflow only; prints precise wiring steps (next.config.js i18n block, `appWithTranslation` HOC, `serverSideTranslations` in pages) |
| **Expo** | `i18next` + `react-i18next` + `expo-localization` | `src/i18n/index.ts` with device-locale auto-detect on app start. [Android repository example](https://github.com/ffcabbar/autoglot/tree/main/examples/expo-android) |
| **React Native (bare)** | `i18next` + `react-i18next` | `src/i18n/index.ts` with all locales registered |
| **Vite + React** | `i18next` + `react-i18next` | `src/i18n.ts` |
| **Vue / Nuxt** | `vue-i18n` | `src/i18n.ts` (Composition API mode) |
| **Generic / unknown** | (your choice) | Messages + workflow only — pair with any i18n library that reads JSON |

Install the runtime package and configure the GitHub secret.

```bash
# 1. Install the runtime i18n library — or let init do it:
npx autoglot init --install            # detects npm/yarn/pnpm/bun automatically
# (or run manually, e.g.: npm install next-intl)

# 2. Add your Anthropic API key as a repo secret
gh secret set ANTHROPIC_API_KEY

# 3. Edit messages/en.json with real strings, then push.
```

## Other commands

```bash
npx autoglot                     # run translation (the default; same as before)
npx autoglot init                # interactive scaffold (above)
npx autoglot init --install      # …and auto-install runtime libs (--pm=pnpm to override)
npx autoglot add tr ja zh        # add new target locales (creates empty catalog files)
npx autoglot doctor              # health check the setup
npx autoglot extract             # scan source for hardcoded strings and suggest keys
npx autoglot extract --write     # …and merge them into messages/en.json (existing keys protected)
npx autoglot --help              # full flag list
```

### Monorepo

Run `autoglot init` in each app directory within your Git checkout. For example, run `npx autoglot init --locales=de` from `apps/web`.

Init creates an app-specific `translate-<id>.yml` in the repository root’s `.github/workflows/` directory. The workflow passes the app’s config to the Action and watches the config, source catalog, and target locale JSON files. Init uses the catalog paths from an existing app config and creates missing requested locale files at the configured destination. Use relative paths inside the checkout for generated workflows. If an existing app config omits `source`, `messagesDir`, or `lockFile`, init uses app-local defaults for scaffolding and prints the missing entries. Add those entries and rerun init to generate the workflow. If init reports that it cannot generate a scoped workflow, set it up manually. Each app gets its own workflow, and init skips existing files. If you already have a workflow for this app, keep only the one you want to run. If an earlier init put a workflow in the app’s own `.github/workflows/` directory, review the new root workflow before removing the old copy.

Translation, `add`, and `doctor` look for the config in the current directory and its parents. To select an app from the repository root, pass `--config=apps/web/translate.config.json`. Paths inside the config are relative to the config file. See the [monorepo example](https://github.com/ffcabbar/autoglot/tree/main/examples/monorepo) for an offline dry run.

## Quickstart — GitHub Action (manual setup)

Copy this workflow to `.github/workflows/translate.yml` to set up the Action by hand.

```yaml
# .github/workflows/translate.yml
name: translate
on:
  push:
    branches: ["**"]
    paths:
      - messages/en.json
      - translate.config.json

concurrency:
  group: translate-${{ github.ref }}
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
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

Add `ANTHROPIC_API_KEY` to your repo secrets, drop a `messages/en.json`, create one empty `messages/<locale>.json` per language. On every push the bot will diff, translate, commit the diff back, and post a cost summary. If a locale fails, the translations completed before the failure are still committed with the lock entries that record them, so the next run does not pay for them again, and the job still fails (no cost comment is posted for that run).

### Want it to run on pull requests instead?

Switch the trigger to `pull_request` and tell `actions/checkout` to use the PR's source branch. The job below runs on pull requests from branches in the same repository.

```yaml
on:
  pull_request:
    paths:
      - messages/en.json

jobs:
  translate:
    runs-on: ubuntu-latest
    if: github.event.pull_request.head.repo.full_name == github.repository
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.head_ref }}   # ← required for pull_request runs
      - uses: ffcabbar/autoglot@v1
        with:
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

The action detects pull_request events automatically and pushes translations to the PR's source branch. If you forget the `ref:` line, autoglot prints an error explaining how to fix it instead of silently doing the wrong thing.

### Action inputs

| Input | Default | What it does |
|---|---|---|
| `anthropic-api-key` | | Anthropic API key. Needed when the provider is `anthropic`. |
| `api-key` | | Unbound key for a gateway or an `openai-compatible` endpoint. It is sent to whatever `base-url` / `baseUrl` is configured. For a vendor at its own endpoint, use step `env:` with the vendor variable instead (see below). |
| `provider` | `anthropic` | One of the [providers](#providers). Falls back to `provider` in the config. |
| `model` | `claude-haiku-4-5` for Anthropic | Model id. Every other provider needs one, here or in the config. |
| `base-url` | the provider's endpoint | API base URL. Needed for `openai-compatible`. |
| `config` | `translate.config.json` | Path to the config file. |
| `source`, `messages-dir`, `files`, `lock-file` | from the config | Path overrides. `files` is a catalog path pattern with one `[locale]`, in the file name or as a directory name (for Apple `.strings`, also `[locale].lproj`; for Android, `values-[locale]`, unreleased; not in 0.10.0). With `files` the catalog directory comes from the pattern, so leave `messages-dir` out: with one file per locale it may only name that same directory, and with several files per locale it is refused. For several files per locale (one per namespace), `files` has `[namespace]` as the file name (`public/locales/[locale]/[namespace].json`), and `lock-file` holds `[namespace]` once, in its file name (default `translate.[namespace].lock`). |
| `commit` | `true` | Commit and push translation changes to the branch. |
| `pr-comment` | `true` | Post the cost summary on the open PR. |
| `package-version` | bundled CLI | Run a specific npm version of the CLI. |

Existing workflows that pass `anthropic-api-key` keep working unchanged. For another vendor, pass its key as step `env:` under the vendor's own variable name. `autoglot init --provider=<name>` generates this.

```yaml
      - uses: ffcabbar/autoglot@v1
        env:
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
        with:
          provider: openai
          model: <model-id>
```

A vendor variable (and `anthropic-api-key`, which fills `ANTHROPIC_API_KEY`) is only ever sent to that vendor's own host, so a `baseUrl` added to `translate.config.json` cannot redirect it. Use the `api-key` input only when you mean to send a key to a gateway or an `openai-compatible` endpoint. That key is unbound: it goes to whatever base URL is configured, so review changes to `baseUrl` as carefully as changes to the workflow.

```yaml
      - uses: ffcabbar/autoglot@v1
        with:
          provider: openai-compatible
          base-url: https://<your-gateway>/v1
          model: <model-id>
          api-key: ${{ secrets.AUTOGLOT_API_KEY }}
```

If the selected provider needs a key and none is passed, the run stops with an error that names the missing variable before any request is sent.

## vs. the alternatives

| | **autoglot** | Languine | Lokalise / Crowdin / Phrase | i18n-ai-translate |
|---|:---:|:---:|:---:|:---:|
| License | **MIT** | MIT | Proprietary | MIT |
| Accounts needed | Model provider | Vercel (hosting, database, AI Gateway) | Vendor account | Model provider (none with local Ollama) |
| Server to deploy | **None** | Your own Vercel app + Postgres | n/a (vendor-hosted) | None |
| Dashboard | None | On your deployment | Vendor-hosted (required) | None |
| GitHub Action | **Yes (built-in)** | Yes (calls your deployment) | Plugin | No |
| Bot commits the diff back | **Yes** | Yes | Manual | No |
| Cost | Model usage at provider rates | Model usage via Vercel AI Gateway, plus hosting | $5–$50 per ~1k-key PR | Model usage at provider rates |
| Dependencies | **0** | 30 (CLI) | n/a (SaaS) | several |
| Multi-provider | **Yes** | One model, any Vercel AI Gateway provider | n/a | Yes |
| Formats | JSON, ARB, YAML, `.properties`, `.strings`, Android `strings.xml` (unreleased; not in 0.10.0) | 15+ | 15+ | JSON |
| Self-hosted | **Yes** | Yes | No | Yes |

[Languine](https://github.com/languine-ai/languine) v4 is MIT-licensed and self-hosted: you deploy its web app to your own Vercel account with a Postgres database, then point its CLI and Action at that deployment. It reads many more file formats than autoglot. autoglot has no deployment, database, or login: one `npx` command and your own provider key.

## Providers

Anthropic is the default, and nothing changes for existing projects. To use another provider, set a provider, a model, and that provider's API key. Catalogs, the lock file, checks, and the Action work the same way with every provider.

```bash
export OPENAI_API_KEY=...          # your own key, read from the environment
npx autoglot --provider=openai --model=<model-id>
```

Or keep the choice in `translate.config.json`.

```json
{
  "provider": "openai",
  "model": "<model-id>"
}
```

| Provider | API key variable | Example | Notes |
|---|---|---|---|
| `anthropic` *(default)* | `ANTHROPIC_API_KEY` | `--model=claude-haiku-4-5` | Default model `claude-haiku-4-5`. |
| `openai` | `OPENAI_API_KEY` | `--provider=openai --model=<model-id>` | Responses API, with `store: false` (see the note below). |
| `gemini` | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | `--provider=gemini --model=<model-id>` | `generateContent` API. If both variables are set, `GOOGLE_API_KEY` wins. |
| `xai` | `XAI_API_KEY` | `--provider=xai --model=<model-id>` | Responses API, with `store: false`. |
| `deepseek` | `DEEPSEEK_API_KEY` | `--provider=deepseek --model=<model-id>` | Thinking mode is turned off for the request, because it rejects a forced tool call. |
| `openrouter` | `OPENROUTER_API_KEY` | `--provider=openrouter --model=<vendor/model-id>` | Pick a model that supports tool calling. |
| `groq` | `GROQ_API_KEY` | `--provider=groq --model=<model-id>` | |
| `mistral` | `MISTRAL_API_KEY` | `--provider=mistral --model=<model-id>` | |
| `together` | `TOGETHER_API_KEY` | `--provider=together --model=<model-id>` | |
| `ollama` | none | `--provider=ollama --model=<local-model>` | Local server at `http://localhost:11434/v1`. No key. |
| `openai-compatible` | `AUTOGLOT_API_KEY` (optional) | `--provider=openai-compatible --base-url=<url> --model=<model-id>` | Any endpoint that speaks the OpenAI Chat Completions format. |

Use the model ids from your provider's own documentation. Only Anthropic has a default model; every other provider needs `--model` or `"model"` in the config, and autoglot says so if it is missing.

**Other vendors and local servers.** `openai-compatible` is for any service that documents an OpenAI-compatible Chat Completions endpoint with tool calling, for example LM Studio's local server at `http://localhost:1234/v1`. If your vendor documents one (Alibaba Qwen on DashScope, Moonshot Kimi, Zhipu GLM, a vLLM server, and so on), take the base URL from its documentation and pass it with `--base-url` or `"baseUrl"`. None of these has been tried, and autoglot ships no preset for them.

**Base URLs.**

- Give the API base, not the full endpoint: `https://api.example.com/v1`, not `https://api.example.com/v1/chat/completions`. autoglot adds the path and rejects a pasted endpoint, a query string, a fragment, or a URL with a username or password.
- For `anthropic`, the base is the API root. `https://gateway.example` and `https://gateway.example/v1` both send to `/v1/messages`.
- A `baseUrl` belongs to the provider it was written for. If the config sets `provider` and `baseUrl` and you pick a different provider with `--provider`, the config's `baseUrl` and `model` are ignored (with a warning for the URL), and you pass `--model` yourself. The same holds for `AUTOGLOT_BASE_URL` and `AUTOGLOT_MODEL` against a provider set in the config.
- Whenever requests go anywhere other than the provider's own endpoint, the run prints an `Endpoint:` line and adds it to the summary.
- Redirects are not followed.

**API keys.**

- Keys are read from environment variables only. autoglot refuses to run if `translate.config.json` contains an `apiKey` field, and there is no key flag.
- `AUTOGLOT_API_KEY` works for every provider and wins over the provider's own variable.
- A vendor variable such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is used only for that vendor's own host. **To route any provider through a gateway or proxy, set `AUTOGLOT_API_KEY`** (Action input `api-key`). With a custom base URL and only the vendor variable set, the run stops before any request and names the host. This keeps an edited `baseUrl` from carrying a vendor key to another server.
- `openai-compatible` and `ollama` read only `AUTOGLOT_API_KEY`.
- `AUTOGLOT_API_KEY` is sent to whatever base URL is configured. Review changes to `baseUrl` in `translate.config.json` as you would review a change to a workflow.
- A key is not sent over plain `http` to another machine. Use `https`, or set `"allowInsecureHttp": true` (or `--allow-insecure-http`) if you accept the risk. `http://localhost` is allowed.
- Your source strings are sent to the provider you select. Check that provider's data-handling terms. For OpenAI and xAI, `store: false` only turns off the stored response object that could be fetched or continued later; it does not change the provider's own retention, such as abuse monitoring.

**Structured output is required.** Every provider is asked for a forced tool or function call and autoglot reads only that call. If a model answers in prose, returns arguments that are not valid JSON, omits a key, or returns an empty string for real text (unless `allowEmptyTranslations` is set), autoglot retries once and then fails without writing that locale. If a reply is cut off at the output limit, or the provider refuses, blocks, or reports an error inside the reply, the run fails at once without a second request. One exception: a Gemini reply marked `MALFORMED_FUNCTION_CALL` is retried once like any other malformed call. Ollama's OpenAI-compatible endpoint does not support forcing a tool call, so a local model has to choose the tool by itself; use a model with reliable tool calling. Local models often have small context windows, so lower `chunkSize` (for example `"chunkSize": 25`) if replies are cut off or keys go missing.

**Rate limits.** A `429` is retried up to five times. For Anthropic the wait is the `retry-after` seconds, or 60 when the header is missing, exactly as before. For other providers `retry-after` may be seconds or a date, and each wait is kept between 0 and 120 seconds. A `429` that reports exhausted quota or credit is not retried.

**Request parameters.** Anthropic requests keep `max_tokens: 8192` and `temperature: 0`. For other providers autoglot sends no output limit unless you set `maxOutputTokens`, because reasoning models count their thinking against it. `temperature: 0` is sent where the provider documents it and left out for OpenAI; set `"temperature"` in the config to a number to send one, or to `null` to leave it out.

See [`examples/providers`](https://github.com/ffcabbar/autoglot/tree/main/examples/providers) for a keyless dry run with a non-default provider.

## Configuration

`translate.config.json` (optional — sensible defaults):

```json
{
  "source": "messages/en.json",
  "messagesDir": "messages",
  "lockFile": "translate.lock",
  "model": "claude-haiku-4-5",
  "glossary": ["MyApp", "Stripe", "API"],
  "namespaceContext": {
    "checkout": "Payment checkout form copy.",
    "dashboard": "Merchant dashboard navigation and forms."
  },
  "namespaces": {
    "dashboard": ["es", "de"]
  }
}
```

| Field | Default | What it does |
|---|---|---|
| `source` | `messages/en.json` | Path to your source-of-truth locale file. Its extension picks the [file format](#file-formats). |
| `messagesDir` | `messages` | Where the other `<locale>.json` files live. |
| `files` | none | Catalog path pattern with one `[locale]`, in the file name (`lib/l10n/app_[locale].arb`) or as a directory name (`public/locales/[locale]/common.json`, or `MyApp/[locale].lproj/Localizable.strings` for Apple `.strings`, or `app/src/main/res/values-[locale]/strings.xml` for Android, unreleased; not in 0.10.0). For several files per locale, `[namespace]` as the file name (`public/locales/[locale]/[namespace].json`). The catalog directory then comes from the pattern: leave `messagesDir` out (with one file per locale it may only name that same directory; with several files per locale it is refused). See [File names](#file-names). |
| `locales` | none | The exact list of target locales, such as `["de", "fr", "pt-BR"]`. Without it, target files are found by name. See [File names](#file-names). |
| `lockFile` | `translate.lock` | Where to store md5 fingerprints. Commit it. The default `translate.lock` is in the working directory. With several files per locale there is one per namespace, by default `translate.[namespace].lock` in the config file's directory (the working directory without a config file). |
| `provider` | `anthropic` | Which [provider](#providers) translates. |
| `model` | `claude-haiku-4-5` | Model id. The default applies to Anthropic only; other providers need one. |
| `baseUrl` | the provider's endpoint | API base URL. Required for `openai-compatible`. |
| `pricing` | built-in for listed Claude models | `{ "input": 1.0, "output": 5.0 }` in USD per 1M tokens. Enables cost reporting for any model. |
| `chunkSize` | `200` | Keys sent per request. Lower it if a reply is cut off. |
| `maxOutputTokens` | `8192` for Anthropic, provider default otherwise | Output token limit per request. |
| `temperature` | per provider | A number to send, or `null` to leave it out of the request. |
| `allowInsecureHttp` | `false` | Allow sending an API key over plain `http` to a host other than this machine. |
| `allowEmptyTranslations` | `false` | Accept an empty string as the translation of non-empty source text. By default that is retried once and then rejected. |
| `glossary` | `[]` | Product/brand names the model must keep verbatim. |
| `namespaceContext` | `{}` | Hint the model about each top-level namespace (with several files per locale, each namespace file). Improves quality. |
| `namespaces` | `{}` | Map namespaces to their target locale lists. Other namespaces go to all target locales. Not supported with several files per locale yet. |

## File formats

The format is chosen from the extension of the source file. Target files use the same extension. A source file with any other extension, or none, is read as JSON, as in earlier versions; a `files` pattern with an unsupported extension is an error. The exceptions are `.xcstrings`, `.stringsdict`, `.po`, `.pot`, `.xlf` and `.xliff`, catalogs of other tools that autoglot does not read yet. Without `files`, a `source` with one of these extensions stops the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add`, `init` and the Action before anything is sent or written, with a one-line error that lists the supported extensions; `doctor` reports that error and exits with status `1`, and `extract --write` refuses to merge into such a file.

A JSON catalog named `.properties`, `.yaml` or `.yml` is not read as JSON: the run stops with an error that says to rename it. When a source in another format finds no target catalog but the catalog directory holds JSON translations of it named like targets (`de.json` next to `en.arb`), or the lock file records translations for locales that have no file, the run prints a line that names them and `--check` exits with status `1`. A run that finds no target catalog it can read never removes hashes from the lock file. The hash of a key deleted from the source then stays until a run reads a target, so if the key comes back with the same text, a target that already holds a value for it is taken as translated, as any pre-filled new target is.

| Format | Extensions | What is translated | What a target file keeps | Limits |
|---|---|---|---|---|
| JSON | `.json` | Every value of a nested object | Source key order | Unchanged from earlier versions. |
| ARB (Flutter) | `.arb` | Every key that does not start with `@` | `@@locale` set to the target's own locale; the target's own other `@@` entries, and its `@key` entries for messages that still exist | Message values must be strings. The source's `@key` entries (descriptions, placeholders) are not copied: Flutter reads them from the template file. A key that is a whole number (`"404"`) is written before the other keys. |
| YAML (Rails, i18next) | `.yaml`, `.yml` | String values of nested mappings; lists of strings, item by item | Source structure, key order and key spelling; the Rails locale root, rewritten to the target locale; values that are not text | A documented subset, see below. Comments are not copied. |
| Java properties | `.properties` | Every value | Source key order | Read and written as UTF-8. Comments are not copied. |
| Apple `.strings` | `.strings` | Every `key = value;` entry | Source key order; the source's comment above each entry; the target's own leading file comment, encoding (UTF-8 or UTF-16) and byte order mark; the exact text of values it already holds | A documented subset, see [Apple .strings](#apple-strings). `.stringsdict` files are not read or written. |
| Android `strings.xml` (unreleased; not in 0.10.0) | `.xml` | Every `<string>`, every `<string-array>` item and every `<plurals>` (one message per group, in the categories the target language uses), except `translatable="false"` and references (`@string/name`) | Source order; the target's own text before `<resources>` and its `<resources …>` start tag; the exact bytes of strings and plural groups it already holds; its own `<plurals>` the source does not have, as written | Read with aapt2's rules, see [Android strings.xml](#android-stringsxml). Only with `files` naming `values-[locale]` directories. |

Not supported: gettext PO, Apple `.stringsdict` / `.xcstrings` (String Catalogs), XLIFF, Markdown. A locale has one catalog file, either all in one directory (`messages/de.json`) or one directory per locale (`locales/de/translation.json`, `MyApp/de.lproj/Localizable.strings`, `res/values-de/strings.xml`), or several files in its own directory, one per i18next namespace (`locales/de/common.json` and `locales/de/footer.json`): see [File names](#file-names).

Rules that hold for every format:

- `translate.lock` is the same for all of them: one md5 per dotted key. A JSON project's lock file does not change.
- A source file that cannot be read stops the run before anything is sent or written.
- A target file that cannot be read is reported with its file and line, left untouched and kept pending. The other locales are still translated, and the run exits with status `1`.
- Every ARB, YAML, `.properties`, `.strings` and Android file is checked before it is written: it must read back as exactly the translations it was made from, whatever characters a translation contains. JSON files are written as before, without this check.
- **First run on a project that already has translations.** `translate.lock` is what tells autoglot that a translation is current. Without a lock file, the first run translates every key again and overwrites the translations already in the target files. Run `npx autoglot --adopt` first to record them as current: see [Adopting existing translations](#adopting-existing-translations). Every run, adopted or not, removes keys that only a target has. Commit your target files before the first run and review the diff.
- A key that exists only in a target file is removed on the next write (with one exception for Rails plural forms, below), and comments in target files are not kept (except in `.strings` files, and before `<resources>` in Android files, below).
- Target files are written with LF line endings. Source files may use LF or CRLF.
- Files other than JSON must be valid UTF-8. `.strings` files may also be UTF-16 with a byte order mark.

### File names

By default a catalog is `<messagesDir>/<locale>` plus the source file's extension, so a Rails project needs no extra setting:

```json
{ "source": "config/locales/en.yml", "messagesDir": "config/locales" }
```

When the file name holds more than the locale, give the pattern in `files` (or `--files=`, or the Action's `files` input) instead of `messagesDir`:

```json
{ "files": "lib/l10n/app_[locale].arb" }
```

```json
{ "source": "src/main/resources/messages.properties", "files": "src/main/resources/messages_[locale].properties" }
```

When each locale has its own directory with one catalog file of a fixed name in it, put `[locale]` where the directory name goes. i18next and react-i18next:

```json
{ "files": "locales/[locale]/translation.json" }
```

next-i18next with a single namespace:

```json
{ "files": "public/locales/[locale]/common.json" }
```

The same works for every format, for example `config/locales/[locale]/main.yml` (the Rails locale root of each file is its directory's locale) or `l10n/[locale]/app.arb` (each file's `@@locale` is its directory's locale). For several files per locale (next-i18next with more than one namespace), see [Several files per locale](#several-files-per-locale).

Xcode keeps one `.lproj` directory per locale. For Apple `.strings` files, and only for them, `[locale]` may be followed by `.lproj` in the directory name:

```json
{ "files": "MyApp/[locale].lproj/Localizable.strings" }
```

The source is `MyApp/en.lproj/Localizable.strings` unless `source` names another file, such as `MyApp/Base.lproj/Localizable.strings` or the file of another development language. `Base.lproj` is never a target, and `"locales"` cannot list it. With the source in `Base.lproj`, an `en.lproj` next to it is a target like any other locale; list your targets in `"locales"` to leave it out. Always give `.strings` catalogs a `files` pattern. Outside Xcode's directories that is a pattern like any other, such as `"files": "res/[locale].strings"`. A `.strings` `source` in an `.lproj` directory, or in a directory inside one, without `files` stops the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add`, `doctor`, `init`, `extract --write` and the Action with a one-line error that gives the `files` value to use, such as `"files": "MyApp/[locale].lproj/Localizable.strings"`, before anything is sent or written.

Android keeps one `values-<qualifier>` directory per language next to the default `values/`. For Android `.xml` files (unreleased; not in 0.10.0), and only for them, `[locale]` is written `values-[locale]`, and that is the only pattern an `.xml` file can have:

```json
{ "files": "app/src/main/res/values-[locale]/strings.xml" }
```

The source is `values/strings.xml` in the same `res` directory unless `source` names another file, and its language is the one `<resources tools:locale="en">` names (in the prompt, and `values-en/` is then not a target). A directory is a target only when its qualifier is a locale and nothing else, read the way Android reads it: a language of two or three letters, optionally `-r` and a region (`values-de`, `values-pt-rBR`), or `b+` and a BCP 47 tag (`values-b+sr+Latn`, `values-b+es+419`). `values-night`, `values-v21`, `values-land`, `values-de-land`, `values-sw600dp`, `values-car` (the car UI mode) and the build's pseudo-locales (`values-en-rXA`, `values-ar-rXB`) are never targets, and neither is a directory without the catalog file. A locale is named by its BCP 47 tag everywhere autoglot shows or takes one, and in `translate.lock`: `pt-BR` for `values-pt-rBR`, `sr-Latn` for `values-b+sr+Latn`, `he` for `values-iw`. Only Android's old codes for Hebrew, Indonesian and Yiddish (`iw`, `in`, `ji`) are read as other names; `values-tl` (Filipino) is `tl`, not `fil`. `"locales"`, `--locales`, `add` and `init` take either spelling (`pt-BR`, `pt_BR`, `pt-rBR`; `he`, `iw`). An existing directory keeps its spelling; a new one is spelled the way Android spells it: `values-pt-rBR`, `values-b+sr+Latn` (the `b+` form only for a script or a numeric region), and the codes Android has always used for Hebrew, Indonesian and Yiddish (`values-iw`, `values-in`, `values-ji`). Two directories that hold the file for one locale (`values-iw` and `values-he`, `values-pt-rBR` and `values-b+pt+BR`) stop the run, and the Action's staging step, until one is removed. `add`, `--locales` and `"locales"` refuse the pseudo-locales `en-XA` and `ar-XB`. Directories inside `values-[locale]` and `donottranslate.xml` (where Android projects keep the strings that are never translated) are refused as patterns. Other resource files (`arrays.xml`) are a second config with its own `lockFile`, run with `--config=`. An `.xml` `source` without `files` stops the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add`, `doctor`, `init`, `extract --write` and the Action with a one-line error that gives the `files` value to use when the source is in a `values` directory, such as `"files": "app/src/main/res/values-[locale]/strings.xml"`, before anything is sent or written.

- `[locale]` must appear exactly once: in the file name, or as one whole directory name (or as `[locale].lproj` for `.strings` files, or `values-[locale]` for Android `.xml` files). A pattern with `[locale]` twice, in a directory name and the file name, or as part of any other directory name (`lang-[locale]`, or `[locale].lproj` or `values-[locale]` for another format) is refused, and so is an `.xml` pattern that is not `values-[locale]`.
- `[namespace]` has one place: the whole file name directly inside the `[locale]` directory (`public/locales/[locale]/[namespace].json`), with `source` and `lockFile` following it (see [Several files per locale](#several-files-per-locale)). Anywhere else in `files`, `source`, `messagesDir` or `lockFile` (and `--files`, `--source`, `--messages-dir`, `--lock-file` and the Action inputs) it is refused with a one-line error before anything is sent or written. Other bracketed names, such as Next.js's `app/[lang]/dictionaries/[locale].json`, and `[Namespace]` in another letter case, are ordinary names.
- A pattern with `[locale]` as a directory name, or with no `[locale]`, is refused when it contains `*` or `?` (`locales/[locale]/*.json`): it names files with placeholders, not a glob. For one file per namespace, write `[namespace]` where the `*` was.
- `..` before `[locale]` is resolved like any other path: against the config file's directory for `"files"` in the config, and against the working directory for `--files` and the Action's `files` input. `..` after `[locale]` is refused, and so is a pattern that ends with the `[locale]` directory (`locales/[locale]/`) instead of a file name.
- Without `source`, the source file is the pattern with `en` as the locale (`locales/en/translation.json`), or for Android `values/` (`res/values/strings.xml`). Set `source` when it is another file, for example Java's `messages.properties`.
- A `source` outside the pattern that ends in the same locale directory and file name (`shared/locales/en/common.json` for `locales/[locale]/common.json`) keeps `locales/en/common.json` from ever being a target, as a file with the source's file name is not in the other layouts, and names the source language in the prompt when `locales/en/` exists. A source in a folder that only happens to be named like a language code (`src/common.json`) names none. A `source` with another file name (`src/en.json`) protects nothing: a `locales/en/common.json` next to it would be translated like any target, as before. List your targets in `"locales"` in that case.
- `files` together with a `messagesDir` that names another directory, or a `source` with another extension, is an error. With one directory per locale, `messagesDir` may only name the directory that holds the locale directories. autoglot never picks one of two contradicting settings.

Which files are targets:

- **JSON projects without `files`:** every `*.json` in `messagesDir` except the source, as before.
- **Every other project** (ARB, YAML, `.properties`, or any project that sets `files`): a file is a target only if the locale part of its name is a known language code, optionally followed by a known script and a known region: `de`, `pt-BR`, `pt_BR`, `zh-Hans`, `zh_Hant_TW`. `models.yml`, `faq.yml`, `app_config.yml`, `devise.en.yml` or `messages_dev.properties` next to your catalogs are not targets and are never written.
- **One directory per locale:** a directory is a target only if its name is a locale by the same rule and it holds the catalog file at the pattern's path. Other directories (`common/`, `assets/`, `shared/`) are never read, and a locale directory without the file (one that holds only other namespaces, say) is left alone unless `"locales"` lists it, `--locales` selects it or `autoglot add` creates the file in it.
- With one directory per locale and a fixed file name, ordinary directories whose names are also language codes (`new/`, `src/`, `pro/`, `nav/`) are candidates too: one that holds an empty file of that name, or one whose keys match the source's, becomes a target. In a project with such directories next to the locale directories, list your targets in `"locales"`.
- Symbolic links: a locale directory or catalog file that is a symbolic link is written through the link, but the Action's staging step skips it, so the lock file records translations whose files are not committed; and a link between two targets is translated twice. They are not supported with the Action: list the real targets in `"locales"` to leave the links out.
- Some ordinary words are also language codes (`nav`, `bak`, `new`). So a file found by name that already has content and no history in `translate.lock` is a target only if at least half of its own keys are keys of the source catalog (a real translation is a subset of the source, apart from a few stale keys). Every value counts as content, including numbers and flags. Otherwise the file is skipped with a warning and never written or staged; the run lists the skipped files in its summary and still exits with status `0`, `--check` does not count them as pending, and `autoglot doctor` names them. An empty file is always a target.
- **`"locales"` in the config** replaces all of this with an exact list: `"locales": ["de", "fr", "pt-BR"]`. Only the listed locales are targets, in every format including JSON; a listed locale without a file gets one on the next run; no other file is read or written. Use it to include a file the rules above skip, or to keep autoglot away from everything else in the directory. `--locales=` selects from the list and refuses a locale that is not on it. A list with no target locale in it is an error; the source locale in the list is ignored with a warning.
- Outside the JSON default layout, `pt-BR`, `pt_BR` and `PT-br` name the same catalog in `--locales`, in `"locales"`, and in `add` and `init`: the file that exists is used, and a new file gets the spelling and letter case of its ecosystem (`add fr-ca` creates `app_fr_CA.arb`). Two files for one locale (`app_pt_BR.arb` and `app_pt-BR.arb`, or `locales/pt_BR/translation.json` and `locales/pt-BR/translation.json`) stop the run until one is removed.
- With one directory per locale, a new locale directory is spelled `pt-BR` for JSON and YAML (i18next, next-i18next and Rails write a hyphen), `pt-BR.lproj` for `.strings` (as Xcode writes it), `values-pt-rBR` for Android, and `pt_BR` for ARB and `.properties` (Flutter and Java write an underscore). An existing directory of the locale keeps its own spelling, even when it does not hold the catalog file yet.

`autoglot add <locale>` creates an empty target with the right name and shape (`de: {}` for Rails, `"@@locale": "de"` for ARB), and with one directory per locale the directory too. `add` and `init` accept both `pt-BR` and `pt_BR` for these formats and write the spelling each ecosystem uses: `app_pt_BR.arb` and `messages_pt_BR.properties` with an underscore, `pt-BR.yml` and `pt-BR.lproj/` with a hyphen, `values-pt-rBR/` for Android. `autoglot doctor` prints the detected format and pattern. `autoglot init` scaffolds starter catalogs for JSON only; for another format or a `files` pattern, write `translate.config.json` by hand, then run `autoglot add <locale>`. Running `init` on such a project adds the empty targets (in their own directories, with one directory per locale) and a workflow that triggers on your catalog files (`public/locales/*/common.json`, `MyApp/*.lproj/Localizable.strings`, `app/src/main/res/values-*/strings.xml` and the source `app/src/main/res/values/strings.xml`). `--import-languine` and `autoglot extract --write` work with JSON catalogs only.

Runnable examples: [`examples/flutter-arb`](https://github.com/ffcabbar/autoglot/tree/main/examples/flutter-arb), [`examples/rails-yaml`](https://github.com/ffcabbar/autoglot/tree/main/examples/rails-yaml), for one directory per locale [`examples/i18next-dirs`](https://github.com/ffcabbar/autoglot/tree/main/examples/i18next-dirs), [`examples/ios-strings`](https://github.com/ffcabbar/autoglot/tree/main/examples/ios-strings) and [`examples/android-xml`](https://github.com/ffcabbar/autoglot/tree/main/examples/android-xml), and for several files per locale [`examples/next-i18next`](https://github.com/ffcabbar/autoglot/tree/main/examples/next-i18next).

### Several files per locale

next-i18next, and i18next with a file backend, keep one file per namespace in each locale's directory: `public/locales/en/common.json`, `public/locales/en/home.json`, `public/locales/de/common.json`, … Write `[namespace]` as the file name:

```json
{ "files": "public/locales/[locale]/[namespace].json" }
```

Every file with the pattern's extension directly in the source locale's directory (`public/locales/en/`) is a namespace, and each namespace is translated as a catalog of its own: the rules above apply to `public/locales/[locale]/common.json`, then to `public/locales/[locale]/home.json`, and so on. Each namespace has its own lock file, `translate.common.lock`, `translate.home.lock`, next to the config file. Each is exactly the lock file a run of that namespace on its own writes, in the same format as `translate.lock`. Every namespace is planned before the first request is sent, all files share one queue of requests, and one summary covers them, with a row per namespace and locale. When a request fails, the files already translated are written and recorded in their namespace's lock file, as for one file per locale.

- `source` is left out for `en`, or written with `[namespace]` for another source locale: `"source": "public/locales/en-US/[namespace].json"`. A `source` that names one file, or a path outside the pattern, is refused.
- `lockFile` is left out for `translate.[namespace].lock`, or must hold `[namespace]` once, in its file name: `"lockFile": "locks/[namespace].lock"`. A lock file without `[namespace]` is refused.
- `messagesDir` and the `"namespaces"` key (which limits top-level keys of one file to some locales) are refused with this pattern. `namespaceContext` keys name namespaces, so the prompt says which file a key comes from; a key that names no namespace is reported.
- Left out of the namespaces, and reported once per run: dotfiles, files with another extension, and the files i18next tools write next to a catalog, `<namespace>.missing.json` (i18next-fs-backend's `addPath`) and `<namespace>_old.json` when `<namespace>.json` exists (i18next-parser's `createOldCatalogs`). Two namespaces whose names differ only in letter case stop the run.
- A locale directory is a target when one of its namespace files is a translation of that namespace (the rule for files found by name, applied to each file against its namespace's source and lock file; an empty file always counts), when a namespace's lock file records translations for its locale, when `"locales"` lists it, or when `--locales` or `autoglot add` names it. In a target directory, a namespace file that is missing is created by the run, and `--check` counts it as pending. This differs from running each namespace on its own, where only a directory that holds that namespace's file is found. A directory that holds only files that are not translations is not a target and nothing is created in it.
- In a target directory, a namespace file whose keys are mostly not the source's is skipped with a warning and never written or staged. A file that no namespace has (`de/legacy.json` with no `en/legacy.json`) is reported and left alone; it is not pending and not staged. A lock file of a namespace that no longer exists is left alone, and `autoglot doctor` names it.
- Two spellings of one locale (`pt_BR/` and `pt-BR/`) that both hold a namespace file stop the run. A new locale directory is spelled as for one directory per locale, and every namespace of a locale goes into the same directory.
- `--check`, `--dry-run`, `--locales`, `--adopt` (one lock file per namespace) and `--import-languine` work across namespaces. The import maps each `files:` entry of `languine.lock` that is a namespace's source to that namespace's lock file and reports the entries it did not use; it writes nothing when any namespace already has a lock file that is not empty. `autoglot add <locale>` creates the directory with an empty file per namespace, in each format's shape, and leaves existing files alone. `autoglot doctor` lists the namespaces, checks each lock file and names what the run leaves alone. `autoglot init` with such a config scaffolds an empty file per namespace for each target locale and a workflow that triggers on `public/locales/*/*.json`. The Action stages every namespace lock file that exists and every namespace file the run treats as a target.
- Not supported yet: `[namespace]` in the file name next to `[locale]` (`locales/[namespace].[locale].json`), and namespaces in subdirectories of a locale directory (`en/admin/users.json`), which are not translated: the run, its summary and `doctor` print a warning. `autoglot extract` does not work with several files per locale.

**First run with several files per locale.** A target file that holds translations its namespace's lock file records nothing of stops the run before anything is sent, because the run would translate every key again and overwrite them. That is the case when the namespace has no lock file yet, and for every locale that `--adopt` left out (`--adopt --locales=de` records `de` only, and a target it could not read is not recorded). Every target counts, also one that `--locales` leaves out. Run `npx autoglot --adopt` first (see [Adopting existing translations](#adopting-existing-translations)); it records each namespace in its own lock file. To translate a namespace from scratch instead, create its lock file empty (`touch translate.home.lock`). `--check` and `--dry-run` report the files this applies to. A lock file with history covers what it records: a new locale directory with translations of recorded messages keeps them, and a key added to the source is sent to every locale, as with one file per locale.

**A flag cannot switch the config.** `--files` (or the Action's `files` input) without `[namespace]` over a config whose `"files"` has it, or the other way round, stops every command that reads `--files` (the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add` and `doctor`) and the Action with a one-line error: the run would not read the other mode's lock files and would send every key again. When you change `"files"` in the config, remove a `files:` input from the workflow.

**Coming from one namespace with 0.8** (`"files": "public/locales/[locale]/common.json"`): rename the lock file for that namespace, then change `files` (and drop a `files:` input from the workflow, see above). A `translate.lock` left in place next to the config file or in the working directory that records that namespace stops the run, `--check`, `--dry-run`, `--adopt` and `--import-languine` with a one-line error, before anything is sent, and the error gives the command:

```bash
git mv translate.lock translate.common.lock
```

The next run sends nothing for `common`. A namespace whose files already hold translations still needs `--adopt` once. A `translate.lock` that records another file, such as the lock file of another app at the root of a monorepo, is left alone; next to the config file it is named in one line.

**Coming from one config file per namespace** (the workaround before this version, with a lock file per config): point `lockFile` at the names you used, such as `"lockFile": "translate.[namespace].lock"` for `translate.common.lock` and `translate.home.lock`, or `"lockFile": "locks/[namespace].lock"`, then delete the per-namespace config files. The lock files are read as they are. One thing changes: a target directory that lacks a namespace's file now gets it, translated on the next run (before, a namespace's config only found the directories that held its file). Run `npx autoglot --dry-run` first to see which files that adds and what they cost.

Runnable example: [`examples/next-i18next`](https://github.com/ffcabbar/autoglot/tree/main/examples/next-i18next).

### ARB

Keys that start with `@` are never sent to the model. A target's `@@` entries always stay; its `@key` entry stays as long as the message `key` exists and is removed together with a message that was deleted from the source. A target gets `@@locale` when the source file or the target already has one. ICU messages are checked by argument: a translation of `{count, plural, one{item} other{{count} items}}` must still contain `count` as a plural and `{count}` as a plain argument. Plural and select branch keywords (`one`, `few`, `=0`, `male`) and the text inside branches are not checked, because languages need different plural categories. Text that is not well-formed ICU falls back to the plain `{name}` check. An apostrophe is read both ways, as text (Flutter's default, so `l'{item}` keeps its placeholder) and as ICU quoting (`use-escaping: true`); a translation passes if either reading has the source's arguments.

### YAML

autoglot reads YAML with its own parser for a strict subset, and stops with the file, line and construct for anything outside it.

- Supported: one document (optionally opened with `---`); nested block mappings; plain, single-quoted and double-quoted keys and values, on one line or folded over several, with all double-quote escapes; literal `|` and folded `>` block scalars with `+` / `-` chomping and an indentation digit; lists of scalars written as `- item` lines or as a one-line `[a, b]`; comments; empty values; `{}` and `[]`.
- Refused: anchors `&`, aliases `*`, tags `!`, merge keys `<<`, complex keys `?`, flow mappings `{a: b}`, lists that contain mappings or lists, `[ ]` lists over several lines, more than one document, `%` directives, tabs used for indentation, duplicate keys, and a few things that YAML readers disagree about (a block scalar on the last line of a file that has no final line break; a raw U+2028, U+2029 or U+0085 character, which Ruby reads as a line break).
- A list is translated item by item. The items of `day_names` are the lock keys `day_names.0`, `day_names.1`, and so on. This differs from JSON catalogs, where an array is one value with one hash.
- Values that are not text are never sent and never retyped: numbers and anything shaped like one, `true` / `false`, `null` / `~` / an empty value, dates, and Ruby symbols (a plain value that starts with a colon, like `:year`). A target keeps its own such value if it has one and otherwise gets the source's, character for character.
- A plain `yes`, `no`, `on`, `off`, `y` or `n` is a boolean for YAML 1.1 readers such as Ruby and a string for YAML 1.2 readers. autoglot refuses it and asks you to quote it.
- Rails locale root: when the only top-level key of a file is its own locale (`en:` in `en.yml`), the messages are what is under it and each target is written under its own locale (`de:`). The root is not part of the lock keys. A target that is rooted differently from the source is refused instead of being rewritten.
- Rails plural forms: under a mapping whose source keys are all plural categories (`zero`, `one`, `two`, `few`, `many`, `other`), plural categories that only the target has are kept, after the source's keys. A Russian file keeps the `few` and `many` a translator added. autoglot does not create missing categories: it translates the keys the source has (`one`, `other`), and the extra forms a language needs must be added by hand. Kept forms are also not refreshed: when the source's plural text changes, `one` and `other` are translated again and `few` and `many` stay as they were until someone updates them.
- A value with an ICU plural or select (`{n, plural, one {file} other {files}}`) is checked by its arguments, as in ARB, so the words in its branches are free.
- Placeholders are compared as written: `%{name}`, a bare `{name}` and `%<name>d` are different things, and `%<name>d` must keep its conversion letter. Their order, and the width or precision of `%<name>d`, are free. `printf`-style `%s` and `%d` are not checked.
- Typing that only Ruby's YAML reader applies is not modelled: a mixed-case `tRue`, or a multi-line unquoted value in which one line is exactly `yes`, is text to autoglot.
- Unicode spaces (a no-break space, an ideographic space) are content, never trimmed. In targets they are written as escapes inside double quotes (`"Prix\_:"`) so they stay visible.
- Writing: keys are copied exactly as the source spells them. A translated string is written plain only when that is safe for both YAML 1.1 and YAML 1.2 readers; otherwise it is double-quoted with escapes. Block scalars in the source become double-quoted strings in targets.

### Java properties

Files are read the way `java.util.Properties` reads them: `key=value`, `key:value` and `key value`; `#` and `!` comments; a trailing backslash continuing a line; the escapes `\t`, `\n`, `\r`, `\f`, `\uXXXX` and a backslash before any other character. A key that appears twice keeps its last value. A malformed `\uXXXX` is an error.

- Keys are flat. `checkout.title` is one key, dots included, and that is its key in `translate.lock`.
- Encoding: files are read and written as UTF-8, and text outside ASCII is written as it is. If the source file itself uses `\uXXXX` escapes and contains no character outside ASCII, targets use `\uXXXX` too. Invisible characters (no-break spaces, zero-width characters, the byte order mark) are always written as `\uXXXX`. A file in ISO-8859-1 is refused; convert it to UTF-8 first.
- A value with an ICU plural or select is checked by its arguments, as in ARB, so the words in its branches are free.
- Placeholders: numbered arguments (`{0}`, `{1,number}`) and named ones (`{name}`) must appear in the translation with the same format type (`number`, `date`, `choice`); their order and the format style are free. `printf`-style `%s` is not checked, and neither is `MessageFormat` quoting such as `'{0}'`.
- `MessageFormat` rules such as doubling an apostrophe in a message with arguments are not checked. The model is told to follow the source's convention.
- The parser follows the `java.util.Properties` specification and was compared with two JavaScript parsers; it has not been run against a Java runtime.

### Apple .strings

Files are read the way Apple's own reader reads them (`plutil`, and Xcode when it builds the app): `"key" = "value";` entries, keys and values in double or single quotes or unquoted (letters, digits and `_ $ / : . -`), `/* */` and `//` comments, and inside quotes the escapes `\"`, `\'`, `\\`, `\n`, `\t`, `\r`, `\a`, `\b`, `\f`, `\v`, `\U` with 1 to 4 hex digits, octal `\101` up to `\177`, and a backslash before any other character meaning that character. That includes `\u`: for Apple, `"caf\u00e9"` is `cafu00e9`, not `café`. A `//` comment ends at a line break, U+2028 or U+2029. The reader was compared with `plutil` on every case in its tests.

- Refused, with the file and line: `"key";` without a value (Apple reads it as `"key" = "key";`), dictionary, list and data values, a file wrapped in `{ }`, a duplicate key, a missing `=` or `;`, a string or `/*` comment that is never closed, `\U` with no hex digit (Apple reads U+0000), octal escapes above `\177` (Apple reads them in the old NeXTSTEP encoding), and any other character where an entry should start, such as a second `;` or a byte order mark in the middle of the file: Apple's reader stops there without an error and ignores the rest of the file, so a run would otherwise translate keys the app never sees. An empty file is read as a file with no entries.
- Keys are flat: `settings.title` and `Open Settings` are one key each, and that is their key in `translate.lock`. Keys that are the English text, as `NSLocalizedString("Open Settings", comment: "")` writes them, are sent to the model like any other key.
- Encoding: UTF-8 with or without a byte order mark, and UTF-16 (little or big endian) with one, as Xcode reads them. `genstrings` writes UTF-16 with a byte order mark. A target is written in its own encoding with its own byte order mark; a new target is UTF-8 without one, which Xcode reads and git shows as text. UTF-16 without a byte order mark, other encodings such as ISO-8859-1, and the binary property lists Xcode compiles `.strings` files into for a built app are refused.
- Comments: each entry is written with the comment directly above it in the source (the developer's note to translators, as `genstrings` writes it), and with a blank line where the source has one. A target keeps its own leading file comment (a comment followed by a blank line before the first entry, such as Xcode's `/* Localizable.strings */` header); a new target gets the source's. Other comments in a target are not kept.
- A value a target already holds is written back exactly as it was written, escapes included. Translations are written in double quotes, with `\"`, `\\`, `\n`, `\t` and `\r` escaped and other control characters, U+2028, U+2029, U+FEFF and unpaired surrogates (half of a character outside the BMP, which only a broken translation holds) written as `\UXXXX`, which Apple's reader reads back as the same code units. Keys are written exactly as the source writes them.
- Placeholders are read as `printf` conversions (`%@`, `%d`, `%ld`, `%1$@`, `%#@name@`), each with its argument: the `n$` it names, or its place among the unnumbered ones. A `*` width or precision takes an argument too.
  - A source with `%%`, or with a conversion that has no space flag (`%d`, `%@`, `%1$s`; the `% d` of `100% done` has one), is a format string. Its translation must have the same conversions: the same argument numbers, length modifiers (`%ld` is not `%d`; `%i` is `%d`), types and `*` widths. Their order is free when they are numbered (`%2$d … %1$@`); a numbered argument may appear once or several times; the flags `-`, `+`, space, `#` and `0`, and number widths and precisions, are free. `'` is not a flag for Foundation (`%'d` prints `'d` and takes no argument), so it starts no conversion. A stray `%`, one that starts no conversion, counts too: when the source has one, the translation has a stray `%` too, or writes it as `%%`, the form Foundation shows as a percent sign, or as `％`, `٪` or `﹪` (`Battery %d%` may become `Batterie %d %`, `Batterie %d %%` or `Batterie %d％`, but not `Batterie %d`); when the source has none, neither has the translation. When the source holds `%%`, the translation must hold a percent sign: `%%`, or `％`, `٪` or `﹪`, which are not printf syntax. So `%d%% off` may become `%d %% de réduction`, `%d％オフ` or `خصم %d٪`, but `%d de réduction`, which would show `50` where English shows `50%`, is retried. A percent written as a word (`%d Prozent Rabatt`) is refused too. The translation must also hold `%%` or a conversion without the space flag, or no `%` at all, so a lone `%` (`Sécurisé à 100 %`, `%d % de réduction`) is retried. A translation may add `%%` where the source has none (`%d percent off` → `%d %% de réduction`).
  - Any other source is plain text (`Up to 50% off`, `100% sure`: each `%` is followed by a space or starts no conversion). Its translation may use `%` as the language writes it (`Bis zu 50%iger Rabatt`, `50%-os kedvezmény`, `a felhasználók 50%-a`, `100 % lokal`, `%50lik indirim`), but must not hold what only a format string holds: `%%`, `%#@…@`, a numbered `%1$…` conversion without the space flag, or a conversion written directly after the `%` (no flag, width or precision) that is `%@` or is not followed by a letter or digit (`%@`, and `%d`, `%s` or `%ld` in `Hallo %d`).
  - A source in which what follows a `%` reads as a printf conversion (`最大50%OFF` holds `%O`, Hungarian `50%-os kedvezmény` holds `%-o`, `Bis zu 50%iger Rabatt` as the source holds `%i`, and Turkish `%50lik indirim` holds `%50li`) is read as a format string, so a natural translation of it is refused unless it happens to hold the same conversions. Where nothing after the `%` reads as a conversion (`50%Rabatt`, `100%Polyester`, `50%-ban`), the source is plain text. Translate such a value by hand, as below. For sources like these, the error names the `%` that made it a format string. When the letter after the `%` is one that format strings use (`100%free`, `50%discount`, `100%sicher` hold `%f`, `%d` and `%s`), the error lists the conversions, and when the translation writes them with a space (`100 % sûr`), it says that the source's `%` may be text.
  - A refused translation is asked for once more, with the same request (and with Anthropic's default settings at temperature 0), so it can be refused the same way on every run, and that locale is not written. To get past it, write the translation of that key into the target file by hand and run `npx autoglot --adopt --locales=<locale>` with that file's locale (`--locales=de`): adoption checks no placeholders, and the next run sends only the other keys. The error names only the first locale that was refused, and a failed request stops the queue, so other locales may not have been reached. After adopting, run again: the next run translates the locales it did not reach and names the next locale that is refused, if any. If the key's source text changed since the lock recorded it, run `npx autoglot --adopt --include-changed --locales=<locale>` instead. Without `--locales` it accepts the changed values of every locale it reads, including ones the failed run never reached, whose files still hold translations of the old text, and the next run would send nothing for them. With `--locales` it still accepts every other value of that locale whose source text changed, so update or delete those values first (a deleted value is translated on the next run).
  - `{name}` is not a placeholder in these files.
- A `.stringsdict` file next to the source with the same name (`Localizable.stringsdict`) is not read or written: its plural rules stay as they are in every locale. The run, its summary and `autoglot doctor` say so in one line.
- One table per config: for `InfoPlist.strings`, use a second config file with its own `lockFile` and run it with `--config=`. Several files per locale (`[namespace]`) are not supported with `[locale].lproj`.
- `--import-languine` and `autoglot extract --write` work with JSON catalogs only.

### Android strings.xml

Unreleased; not in 0.10.0. Files are read with the rules of aapt2, the tool that compiles an app's resources (AOSP `ResourceParser` and `StringBuilder`). A CI job compiles a file of hostile strings and the files autoglot writes with the Android SDK's aapt2 and checks that it reads every string, array item and plural item as autoglot does, text and styling spans included.

- Translated: every `<string>`, and every `<string-array>` item, keyed by its position: `planets.0`, `planets.1` (as YAML lists). An item that is a reference stays in its place and is not translated. A `<string name="planets.0">` next to `<string-array name="planets">` is refused: the two would share a key.
- Not translated: `translatable="false"`, a value that is a reference (`@string/app_name`, `@null`, `?attr/name`; `@username is taken` is text, as for aapt2), resources of other types (`<dimen>`, `<color>`, `<integer>`, `<item type="string">`, ...) and elements of other namespaces. None of them is written to a translated file, but a translated file's own copy of such a string, array or plural group (a French `support_url` where the source marks it `translatable="false"`) is kept as written, and the run, its summary and `--check` name it in one line, as they name `<plurals>` the source does not have. Android Lint's `ExtraTranslation` check may flag such a copy; autoglot keeps it and names it on every run, so delete a stale one by hand.
- `<plurals>`: each group is one message, keyed `plurals/<name>` in the lock file and the request (`@plurals/name` is how Android names it; no resource name holds a `/`, so a `<string>` with the same name, as Signal has, is a message of its own). See [Android plurals](#android-plurals).
- The model sees text as the app shows it: escapes (`\'`, `\"`, `\\`, `\n`, `\t`, `\@`, `\?`, `\#`, `\uXXXX`) read, white space outside `"…"` collapsed, ends trimmed when the string has no styling tag, CDATA read like any text (an apostrophe in it must be escaped too, as for aapt2). Only ASCII white space collapses: a no-break space stays. Styling tags (`<b>`, `</b>`, `<a href="…">`, `<annotation …>`) are passed as written, with their text translated; each `<xliff:g …>…</xliff:g>` is passed whole and must not be translated. A translation must keep every one of them, as often as the source has it, nested as XML requires (`</b>Speichern<b>` is retried). Only real elements are markup: text that looks like a tag (`Press &lt;Ctrl&gt;+S`) is text. A styling tag written as text (HTML in CDATA for `Html.fromHtml`) must stay as often as the source has it, with the same attributes, and nest where the source's do; a translation may not add one. Attributes may come in any order and with or without quotes (aapt2 drops the quotes of `<a href="#">` in CDATA, and `Html.fromHtml` reads `<a href=#>` the same), and `<br>`, `<br/>` and `<br />` are one tag, but a link that loses its `href` or points elsewhere (`<a href="https://de.wikipedia.org/…">` for `https://en.wikipedia.org/…`) is retried: the model is asked to keep every link target and URL as the source writes it, so write a localized target by hand and adopt it, as below. The model is asked to write plain text, without Android's backslash escapes; the writer escapes it.
- Placeholders are read as `java.util.Formatter` conversions, by the rules autoglot uses for Apple `.strings` (see [Apple .strings](#apple-strings)) with Java's syntax: flags `-#+ 0,(`, `%n` (a line separator), `%<s`, `%tY`, no length modifiers. `%%` is only ever two percent signs in a row: `Save 50%, 60%` holds none.
  - A source with `%%`, or with a conversion that has no space flag (`%d`, `%1$s`, `%n`; the `% o` of `50% off` has one), is a format string. Its translation must give each argument the same conversion letter: numbered ones may change places (`%2$d … %1$s`) and be used once or several times; flags, widths and precisions are free. It may drop the numbers when each conversion still gets its argument (`%s von %d` for `%1$s of %2$d`): aapt2 warns about several placeholders without numbers but builds the string, because the Android Gradle plugin runs it with `--legacy` (without it, aapt2 refuses the string). Unnumbered placeholders in an order that gives an argument another conversion (`%d von %s`) are retried. A stray `%` (one that starts no conversion) of the source stays, as `%`, `%%`, `％`, `٪` or `﹪`, and a translation adds none. When the source holds `%%`, the translation must hold a percent sign: `%%`, or `％`, `٪` or `﹪` (`%d％オフ`, `خصم %d٪`); a translation may add `%%` where the source has none.
  - Any other source is plain text (`Up to 50% off`, `100% sure`). Its translation may use `%` as the language writes it (`50%-os kedvezmény`, `Bis zu 50%iger Rabatt`, `%50lik indirim`, `100 % sûr`), but must not hold what only a format string holds: `%%`, a numbered `%1$…` or relative `%<…` conversion, or a conversion written directly after the `%` that is not followed by a letter or digit (`%s`, `%d!`). A source such as `20%off`, whose `%o` reads as a conversion, counts as a format string, as for `.strings`. A refused translation is asked for once more with the same request and can be refused again on every run; get past it by writing that translation by hand and adopting it, as described for `.strings` in [Apple .strings](#apple-strings).
  - `formatted="false"`: aapt2 does not check the string, but apps still pass such strings to `String.format` (aapt2 itself suggests `formatted="false"` for `%s invited %s`). A source with a conversion that only a format string holds (`%s`, `%1$s`, `%<s`, as the plain-text rule reads them) is checked exactly as a format string, `%` signs included: `%s invited %s` may become `%2$sを%1$sが招待しました` or `%s hat %s eingeladen`, and in `%s saved %s%%` the `%%` must stay, as a `% g` would take an argument. Any other `formatted="false"` source is plain text, and its translation may also keep a `%%` the source has (`Save 50%% now` → `Spare jetzt 50%%`), which the app shows as written. A source that mixes a literal `%` with a conversion is read as a format string all the same: in `50% off for %s users`, Java reads `% o` as a conversion (with the space flag), so `50 % de réduction pour %s` (`% d`) is refused, and so are most natural translations; `String.format` would fail on that source too, as `% o` cannot format the first argument. Write such a translation by hand into the target file and run `npx autoglot --adopt --locales=<locale>` with that file's locale, as described for `.strings` in [Apple .strings](#apple-strings), or write the source's literal percent sign as `%%`.
  - `{name}` placeholders must stay too, as often as the source has them.
- Refused, with the file and line: a DOCTYPE (aapt2 reads entities such as `&appname;` from one; autoglot does not), any entity other than `&amp; &lt; &gt; &quot; &apos;` and character references, `product="…"` variants, an unescaped apostrophe, `\u` without four hex digits or naming a UTF-16 surrogate (aapt2 compiles nothing for such an escape, a valid pair such as `\uD83E\uDDD8` included: write the character itself), a backslash that ends the text, a `"…"` part that runs into or out of an `<xliff:g>`, an element of another namespace inside a string, text that reads like the string's own markup (`&lt;b&gt;` next to `<b>`), a second resource of one type and name, and anything that is not well-formed XML. Some of these aapt2 compiles; autoglot refuses them rather than guess.
- In a translated file, a resource that is not a string, string array or plurals (`<dimen>` in `values-de/strings.xml`) is refused, and the locale is left untouched: the file is rewritten from the source's strings and would lose it. Move it to a file of its own.
- Writing: the target's own text before `<resources>` (an XML declaration, a licence comment) and its `<resources …>` start tag are kept; a new file gets `<?xml version="1.0" encoding="utf-8"?>` and the source's start tag without `tools:locale`. Then the strings and plural groups in source order, each with the source's start tag (`formatted="false"` and all), the target's own copies of strings the source does not translate, and the target's own `<plurals>` the source does not have. A string the target already holds keeps the bytes it was written with (`&#8230;`, CDATA, `"…"`), and so does a whole `<plurals>` whose message did not change. New text is escaped: `\'`, `\"`, `\\`, `\n`, `\t`, `\@` and `\?` at the start, `&amp; &lt; &gt;`, `\u0020` for a space aapt2 would drop or merge, and `\uXXXX` for control characters, no-break and other Unicode spaces, direction marks and the byte order mark. A namespace prefix the written strings need (`xmlns:xliff`) is added to a kept start tag that lacks it. Comments after the start tag are not kept, and the file is written with LF line endings.
- Files are UTF-8. Several files per locale (`[namespace]`) are not supported with `values-[locale]`.

### Android plurals

Unreleased; not in 0.10.0. A `<plurals>` group is translated as one message. The model gets its items as one ICU plural message, in the order `zero`, `one`, `two`, `few`, `many`, `other`, with the text as the app shows it:

```text
"plurals/new_messages": "{count, plural, one {%d new message} other {%d new messages}}"
```

and the request asks for exactly the plural categories the target language uses: `one`, `few`, `many` and `other` for Polish, all six for Arabic, `other` alone for Japanese. It also says, for that language, which branches may write the number as a word, leaving out the count's placeholder but keeping the markup and every other placeholder (below), and that every other branch keeps every placeholder and all the markup of the source's `other` form, even where the English `one` form leaves the number out (`one {Download finished} other {%s downloads finished}`, as NewPipe, Signal and Wikipedia write it). A plural group counts as its number of categories toward `chunkSize`, so a request of many groups is not cut off at the output limit; a catalog without groups is chunked as it always was. The reply is written back as one `<item quantity="…">` per category, in that order, each escaped as any new text is. So a translation always has the forms its language needs, also when the source has fewer, and every form is translated again when the English text changes.

What a reply must be, or it is asked for once more with the same request and then the locale fails, as for a placeholder mismatch:

- A plural message `{count, plural, …}` with exactly the target language's categories, each once. A missing category is refused, and so is an extra one: Android also reads `zero` and `two` for every language, but uses only those the language has (`zero` is never shown in English or German), so they are never written where they would be dead. Explicit cases (`=0 {…}`), `offset:`, `select`, another argument name and text around the message are refused.
- Each branch is checked on its own against the source's `other` form (a source without `other`, as in a Polish source, by its last form): the same placeholders, markup and `{name}` placeholders, by the rules above; text that is not empty; and as many line breaks as the source's form of that category, or its `other`. A branch for a category that stands for exactly one number in the target language (Polish `one`: 1; Arabic `zero`, `one`, `two`; Hebrew `one` and `two`) may write that number as a word: it may leave out the source's integer conversions (`%d`, `%o`, `%x`, `%X`), or the source's only conversion whatever its type (it is the count then: `zero {لا مشتركون}` for `%s subscribers`, as apps pass numbers formatted for the language as `%s`), never another one, and never add or change one (`%1$s ma jeden element` for `%1$s has %2$d items`, not `Jeden element`); it may also follow the source's own form of that category. A category that stands for several numbers keeps the number: Russian `one` is 1, 21, 31, …, French `one` is 0 and 1, Slovenian `one` is 1, 101, … (Android Lint's `ImpliedQuantity` check).
- Inside a branch, `#` and apostrophes are plain text, as in the file: `# éléments` would show a `#`, so a `#` the source does not have is refused, and so are `{count}` (a `{name}` placeholder the source does not have), doubled apostrophes (`d''éléments`, ICU quoting) and `{` or `}` that are not one of the source's `{name}` placeholders.

What is not a message, and left as it is:

- A group that is `translatable="false"`, that has no items, an item that is a reference (`@string/x`), or an item whose `{` and `}` do not pair up, as a plural message needs. The last two are named in one line by the run, its summary and `autoglot doctor`; a translated file keeps its own copy as written. A translated file's group whose braces do not pair up, where the source's group is translated, is refused with its line: a run would replace it unread. A translated file's group that is `translatable="false"`, has no items or has a reference item, where the source's group is translated, is replaced by a translation, as a string would be, and the run, `--check`, `--adopt` and `autoglot doctor` name it in one line.
- A translated file's own `<plurals>` the source does not have: kept as written, after the source's, and named in one line.

**Adopting.** `--adopt` reads a translated file's groups as messages, from their own items, so an existing project's plurals are adopted with its strings and not translated again. A group written by hand with fewer forms than its language uses (Polish `one` and `other`, without `few` and `many`) is adopted as it is. It stays as it is: a run translates a group again only when its source text changes, never because of its categories. The run, its summary, `--check` (without changing its exit status), `--adopt` and `autoglot doctor` name such groups in one line (`pl plurals/new_messages (few, many)`), which stays short in a large project: per locale the first two groups and how many more, for the first five locales; Android shows the `other` text for the numbers whose form is missing (AOSP `ResourcesImpl.getQuantityText` falls back to the `other` item). To have one translated now, delete it from its file and run again.

**Which Node.js decides the categories.** The categories come from the CLDR plural rules of the Node.js that runs autoglot (`Intl.PluralRules`), the rules Android applies through ICU on the device (AOSP `ResourcesImpl` uses ICU's `PluralRules.forLocale`). The GitHub Action runs autoglot on Node.js 22, the newest 22.x that `actions/setup-node` installs; a local run uses your own Node.js. `--dry-run` prints the categories for each locale, with the Node.js and CLDR versions (`Plural categories (Node 24.22.3, CLDR 48.0): de one, other; pl one, few, many, other`), and so does a run that sends a group. They decide only what a new translation must have and what the note above reports: never the lock file, a hash, or which keys are sent. So a machine whose Node.js has other rules (a laptop and CI on different versions) plans the same run, never rewrites or drops a form of a group it does not translate, and gets the same `--check` status; at most the note differs, and a group translated where a language has one more category keeps it elsewhere. Measured on Node.js 20.0 (CLDR 42), 22.0 (CLDR 44.1), 24.11 (CLDR 47) and 20.20, 22.23 and 24.22 (CLDR 48), about 190 languages: the categories differ for Sicilian (`many` from CLDR 47) and for Chuvash, Interlingue and Samogitian, which only CLDR 48 knows; for the others they are the same. Node.js lists them in another order on 20 and 22 than on 24; autoglot always uses the order above. A language this Node.js has no plural rules for (Klingon, Carib) gets `other` alone, as Android's ICU gives a language it has no rules for, and the run, its summary and `--dry-run` say so in one line. A Node.js with no plural rules at all (built with small-icu or without Intl, so that it does not know German, French and Polish) would give every language `other` alone: a run, or a dry run, that would send a plural group stops before anything is sent and says to use an official Node.js build. Everything else, a run with no group to send included, works as usual.

## CLI flags

```
--check                 Exit 1 when translations or the shared lock need updates.
--dry-run               Preview the translation plan without updating catalogs.
--quiet                  Suppress per-locale and per-chunk progress. CI keeps verbose logs.
--locales=de,fr          Restrict run to specific locales.
--provider=<name>        Pick the AI provider (default: anthropic).
--model=<id>             Override the configured model.
--base-url=<url>         Override the provider's API base URL.
--chunk-size=<n>         Keys per request (default: 200).
--max-output-tokens=<n>  Output token limit per request.
--allow-insecure-http    Allow sending an API key over plain http to another machine.
--source=<path>          Override config.source.
--messages-dir=<path>    Override config.messagesDir.
--files=<pattern>        Catalog path pattern with one [locale] in the file name, e.g.
                         lib/l10n/app_[locale].arb, or as a directory name, e.g.
                         locales/[locale]/common.json, or for Apple .strings
                         MyApp/[locale].lproj/Localizable.strings, or for Android
                         app/src/main/res/values-[locale]/strings.xml. Several files per
                         locale: [namespace] as the file name, e.g.
                         public/locales/[locale]/[namespace].json. The directory comes
                         from the pattern: --messages-dir may only repeat it, and is
                         refused with [namespace].
--lock-file=<path>       Override config.lockFile (default: translate.lock). With
                         [namespace] in files: one lock file per namespace, with
                         [namespace] once in its file name (default: translate.[namespace].lock).
--config=<path>          Custom config file path.
--import-languine[=path] Seed the lock file from languine.lock.
--adopt                  Record the translations already in the target files as current. No AI call.
--include-changed        With --adopt: also accept translations of keys whose source text changed.
--summary-path=<path>   Write the Markdown translation summary here.
-v, --version            Print version and exit.
-h, --help               Print help and exit.
```

Each setting is resolved in this order: CLI flag, then `translate.config.json`, then environment (`AUTOGLOT_PROVIDER`, `AUTOGLOT_MODEL`, `AUTOGLOT_BASE_URL`), then the built-in default. A model or base URL from a lower level is used only if that level was set up for the provider that ends up selected; see [Base URLs](#providers).

Use `--locales=es` to translate only Spanish. Later runs reuse that work if the source string is still the same and the translation is present. After an English edit in a project with Spanish and German catalogs, running `--locales=es` and then running without the flag sends the changed string once for Spanish and once for German. Existing v1 lock files work as-is. Keep the updated lock file with the catalogs so later runs can reuse the recorded progress.

On case-insensitive filesystems, `pt-br` refers to an existing `pt-BR.json` in both `--locales` and `namespaces` locale lists. A case-only rename carries the catalog's recorded progress to the new filename. If your filesystem has distinct catalogs that differ only in case, use the exact locale spelling from the filename.

With `--check --locales=es`, only the Spanish catalog is checked. Without `--locales`, `--check` also checks the shared lock and all discovered catalogs. Checks make no API calls.

After a fatal locale error, Autoglot stops starting queued locales and lets active locales finish. It saves successful work before exiting with the first error, so a rerun can pick up the remaining translations.

## Models and cost

| Model | Cost (per 1M tokens) | When to use |
|---|---|---|
| `claude-haiku-4-5` *(default)* | $1 in / $5 out | General translation |
| `claude-sonnet-4-6` | $3 in / $15 out | Copy that needs more nuance |
| `claude-opus-4-7` | $5 in / $25 out | Longer or more complex copy |

Cost depends on the catalog, target locales, and token usage. See [Anthropic’s pricing](https://platform.claude.com/docs/en/about-claude/pricing) for current rates.

Any model id is accepted, for every provider. autoglot has built-in prices for the three models above. For any other model, including every non-Anthropic one, the run reports token counts and shows the cost as `n/a`. To get a cost estimate, add the rates from your provider's pricing page to the config.

```json
{
  "provider": "openai",
  "model": "<model-id>",
  "pricing": { "input": 1.0, "output": 5.0 }
}
```

`pricing` is in USD per 1M tokens. It also overrides the built-in price of a listed model. The estimate uses the input and output token counts the provider reports and does not account for cache or batch discounts.

## Adopting existing translations

A project that already has translated catalogs but no `translate.lock` looks untranslated to autoglot: the lock file is what records that a translation is current. Without it, the first run sends every key again and replaces the translations you have. `--adopt` records what is already there, so the first run sends only what is missing.

```bash
npx autoglot --adopt --dry-run   # print the plan, write nothing
npx autoglot --adopt             # write translate.lock
npx autoglot --dry-run           # what the next run will send
```

`--adopt` makes no provider request and needs no API key or provider setting. A provider, model or endpoint set by a flag or the environment is not checked, but a config file that a run refuses (an API key in it, an unknown provider, a setting of the wrong type) stops it with the same message. It only writes the lock file, never a catalog. It works with `--config`, `--source`, `--messages-dir`, `--files`, `--lock-file` and `--locales`, and with every catalog format. It is a one-time local step, so the GitHub Action has no input for it: run it once, then commit `translate.lock`.

For each target locale it prints how many keys were:

| Column | Meaning | Next run |
|---|---|---|
| adopted | The target has a translation, and the lock did not record it as current. It is now recorded as a translation of the current source text. | not sent |
| already current | The lock already records the current source text. Left as it is. | not sent |
| missing | The target does not have the key. Unless the lock already records it as translated for this locale, it stays recorded as untranslated there, so it is sent even if a value for it appears in the file before the next run. | sent |
| empty | The target has an empty string for real source text, or a value that is not text. Adopted only when `allowEmptyTranslations` is set (empty strings). | sent |
| source changed | The lock records an older source text for this key, so the translation may be out of date. Not adopted unless you pass `--include-changed`. | sent |
| target-only | The target has a key the source does not have, or one outside the locale's `namespaces`. Not touched by `--adopt`. | removed |

After the table it says how many keys the next run sends, per locale. With `--dry-run` nothing is written, and it says what the next run would send after adopting.

What to know before you run it:

- **autoglot cannot tell whether a translation is up to date.** With no lock history there is nothing to compare against, so every translation found is accepted as a translation of the source text as it is now. If someone changed an English string after it was translated, that translation is now recorded as current and stays as it is until the English string changes again. If you know which strings changed, delete their keys from the target files before adopting and they will be translated.
- **With lock history, the default is the careful one.** A key whose source text changed since the lock recorded it is left pending. `--adopt --include-changed` accepts those translations too; use it when you have updated them by hand.
- **A target value that is a copy of the source text is adopted like any other.** The output counts the adopted values that are identical to the source, because they may be untranslated placeholders. Delete the ones that are, and the next run translates them.
- **A key that some target lacks is recorded per locale until that target has it.** It stays out of the shared hashes in `translate.lock` and is recorded for each locale that has a translation, so the lacking locale still gets it even if a value appears in its file first (an extraction tool that writes empty strings, a merge, a copied English string). Until that locale is translated, `--check` lists such keys under `Delta keys` and exits with status `1`, every run counts them as new source keys, and the lock holds an entry per locale for each of them. The entries fold into the shared hashes on the run that translates the lacking locale. A target that is still empty, such as one just created with `autoglot add`, holds back every key this way. A key the lock already records as translated for a locale, such as one deleted from its file by hand after a run, is pending there only because it is missing, as it is without `--adopt`.
- **The next run removes target-only keys.** This is what every run does, with or without `--adopt`, and it can be a surprise in an existing project: a `de.yml` that holds 500 rails-i18n keys next to an `en.yml` with 20 keeps only those 20. The adopt output counts these keys per locale. Add the keys you need to the source catalog first, or keep that file out of the catalog directory. The first time a run writes a target file it also puts the keys in the source's order and, outside JSON, drops the file's comments. Commit your target files before the first run and review the diff.
- **A file that is not treated as a target is not adopted.** Outside the JSON default layout, a file with no lock history whose keys are mostly not source keys is skipped (see [File names](#file-names)). If it is a translation, list it in `"locales"`, and read the previous point first.
- A target that cannot be read is reported and not adopted. The other locales are adopted, the plan after the table covers only them, and the command exits with status `1`.
- An existing lock keeps everything it records. Without `--include-changed`, `--adopt` only adds to it. A value outside a locale's `namespaces` stays in its file, so it keeps the hash the lock recorded for it. Running `--adopt` twice changes nothing the second time.
- `--adopt --locales=de` adopts German only. The other locales stay pending until they are adopted or translated.

With several files per locale, `--adopt` reads each namespace's files and writes its own lock file (`translate.common.lock`, `translate.home.lock`), and its output has a table per namespace. A target holding translations that its namespace's lock file does not record stops a translation run until it is adopted, also a locale that `--adopt --locales=…` left out (see [Several files per locale](#several-files-per-locale)).

`autoglot doctor` and `autoglot init` point here when they find translated targets and a lock file with no history.

## Migrating from Languine

```bash
npx autoglot --import-languine=languine.lock
npx autoglot --dry-run
```

`languine.lock` sits next to `languine.json`. The importer reads the entry for your source JSON catalog and ignores entries for other files. It prints the entries it did not carry over. Any key it could not match to your source catalog appears as new and is re-translated, and array values are re-translated on the first run because Languine hashes each array item while autoglot hashes the whole array as one value.

To preview the import first, add `--dry-run`: `npx autoglot --import-languine=languine.lock --dry-run` prints the same report (how many hashes it would import, what it would leave out and the lock file it would write) and writes nothing. The import only creates a lock file. If the lock file (`translate.lock` by default) already exists and is not empty, the import and its preview stop with an error and leave it untouched, because replacing it would drop the history it records and the next run would translate those keys again. Move or delete it, then run the import again. They also stop with an error when the lock file cannot be written: its path is a directory, a symbolic link to a file that does not exist, under a regular file, or not writable. `--import-languine` cannot be combined with `--check` or `--locales`. With several files per locale, each `files:` entry of `languine.lock` that is a namespace's source file seeds that namespace's lock file; the entries for other files are reported, and nothing is written if any namespace already has a lock file that is not empty.

After the import, keep your existing locale files and run `npx autoglot --dry-run`, the second command above, before replacing the Languine workflow. It previews the first translation run, writes nothing, and prints how many keys each locale would get. To see key names, run `npx autoglot --check`, which lists the new or changed source keys and the locales that need updates, and exits with status `1` while anything is pending.

To keep your translations of the keys the import leaves out instead, run `npx autoglot --adopt` after the import (the import only creates a lock file, so it comes first). If you come from another tool, or have no `languine.lock`, `--adopt` alone is enough: see [Adopting existing translations](#adopting-existing-translations).

## How it works

<p align="center">
  <img src=".github/assets/how-it-works.svg" alt="autoglot architecture: diff → translate → merge → commit" width="1100">
</p>

1. **Flatten** your source JSON to dotted keys: `{ "checkout.cta": "Pay now" }`.
2. **Diff** each value's md5 against the lock file. The shared hashes track progress across all applicable locales, and optional per-locale hashes record progress when locales differ.
3. **For each locale**: collect missing + changed keys, chunk into batches of 200, call the provider with a forced tool call (Anthropic [tool use](https://docs.anthropic.com/en/docs/build-with-claude/tool-use), or function calling elsewhere) so the response is structured JSON (not freeform).
4. **Validate** placeholders (`{name}`) match between source and translation; retry on mismatch.
5. **Merge** translations back into the locale's JSON, preserving source key order, dropping orphan keys.
6. **Update** the lock file, write a markdown summary, exit.

In CI, the action then commits the diff and posts the cost summary on the PR.

## FAQ

<details>
<summary><strong>Does it work with my framework?</strong></summary>

Yes. `npx autoglot init` has explicit support for **Next.js (App Router & Pages Router)**, **Expo**, **React Native (bare)**, **Vite + React**, and **Vue / Nuxt** — it scaffolds the right runtime setup for each. For anything else (Astro, SvelteKit, Solid, plain HTML, native mobile, server-side, ...) `init` runs in generic mode and just creates the messages + workflow; pair with whichever i18n library you already use that reads JSON.

</details>

<details>
<summary><strong>What about ICU plurals, dates, gender?</strong></summary>

ICU syntax (`{count, plural, one {# day} other {# days}}`) is preserved by the system prompt sent to the model. The placeholder validator covers `{name}` tokens; ICU structure is handled by the model and should be reviewed in the resulting JSON. For ARB files the validator also checks ICU arguments by name and kind (see [ARB](#arb)), and YAML and `.properties` values that hold an ICU plural or select are read the same way. Android `<plurals>` (unreleased; not in 0.10.0) are translated into the plural categories each target language uses, and checked form by form (see [Android plurals](#android-plurals)). JSON catalogs keep the plain check, which has a known limit: a plural or select branch that is a single word in braces, as in `one {file} other {files}`, is taken for a placeholder, so its translation is rejected. Write such branches with more than one word (`one {# file}`), or keep them out of JSON catalogs for now.

</details>

<details>
<summary><strong>Which file formats are supported?</strong></summary>

JSON, Flutter ARB, YAML (Rails and i18next style), Java `.properties`, Apple `.strings` and Android `strings.xml` with its `<plurals>` (unreleased; not in 0.10.0): one file per locale, all in one directory or one directory per locale (`locales/de/translation.json`, `MyApp/de.lproj/Localizable.strings`, `res/values-de/strings.xml`), or several files per locale, one per namespace (`locales/de/common.json`, `locales/de/home.json`). See [File formats](#file-formats) for what each one translates and keeps, and for the YAML, `.strings` and Android subsets. PO, Apple `.stringsdict` / `.xcstrings` and XLIFF are not supported yet.

</details>

<details>
<summary><strong>Can I use OpenAI, Gemini, Grok, DeepSeek, or a local model?</strong></summary>

Yes. Anthropic is the default, and `--provider` selects OpenAI, Gemini, xAI, DeepSeek, OpenRouter, Groq, Mistral, Together AI, Ollama, or any OpenAI-compatible endpoint. You bring the key and the model id. See [Providers](#providers).

</details>

<details>
<summary><strong>Is the bot a "real" GitHub bot with an avatar?</strong></summary>

The Action writes commits as GitHub’s built-in `github-actions[bot]` account.

</details>

<details>
<summary><strong>Can I run it without GitHub?</strong></summary>

Yes. `npx autoglot` works in any CI (GitLab, CircleCI, Jenkins, your laptop). The GitHub Action is just a thin wrapper that adds the `git commit` + `gh pr comment` ritual.

</details>

<details>
<summary><strong>How do I keep brand names from being translated?</strong></summary>

Add them to `glossary` in `translate.config.json`. They'll be passed to the model with explicit instruction to leave them verbatim.

</details>

## Roadmap

- [x] Anthropic, JSON catalogs, GitHub Action, Languine importer, parallel locales, lock file
- [x] Multi-provider — OpenAI, Gemini, xAI, DeepSeek, and OpenAI-compatible endpoints
- [x] File formats — ARB, YAML and Java `.properties` next to JSON, with a `[locale]` file name pattern
- [x] Adopt existing translations into the lock without translating them again (`--adopt`, 0.7.0)
- [x] One directory per locale with one catalog file each (`locales/[locale]/translation.json`, 0.8.0)
- [x] Several files per locale, one per namespace (`public/locales/[locale]/[namespace].json`, 0.9.0)
- [x] Apple `.strings` in `[locale].lproj` directories (0.10.0)
- [x] Android `strings.xml` in `values-[locale]` directories, `<plurals>` translated in each language's plural categories (unreleased)
- [ ] More formats — PO, `.xcstrings` / `.stringsdict`, XLIFF
- [ ] Namespaces in subdirectories of a locale directory (`locales/en/admin/users.json`) and the file name form `locales/[namespace].[locale].json`
- [ ] Provider-fallback chain

See the [roadmap](ROADMAP.md) for upcoming work and the [open issues](https://github.com/ffcabbar/autoglot/issues) for current maintenance tasks.

## Contributing

Issues, PRs, and bug reports welcome. The codebase is intentionally tiny:

- `bin/translate.mjs` (≈ 1,770 lines) — the translation engine
- `bin/formats/` — one module per catalog format (JSON, ARB, YAML, `.properties`, `.strings`, Android `strings.xml` with the XML reader `xml.mjs` and the `values-<qualifier>` codec `android-locale.mjs`)
- `bin/providers/` — one small module per wire format (Anthropic, OpenAI Responses, OpenAI-compatible Chat Completions, Gemini) plus the preset list
- `bin/helpers.mjs` — pure helpers
- `tests/helpers.test.mjs` — `node:test` suite, runs offline

```bash
git clone https://github.com/ffcabbar/autoglot
cd autoglot
npm test                                    # offline
cd examples/basic && node ../../bin/cli.mjs --dry-run
```

## Sponsor

If `autoglot` saves you the cost of a translation SaaS subscription, consider [sponsoring on GitHub](https://github.com/sponsors/ffcabbar). The whole project is one person's evenings.

## License

[MIT](./LICENSE) © ffcabbar

---

<p align="center">
  <sub>If autoglot helped you, a ⭐ on the repo is the best way to say thanks.</sub>
</p>
