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

autoglot translates JSON message catalogs with Claude by default, or with OpenAI, Gemini, a local model, or [another provider](#providers). Edit your source locale, then run the CLI or let the GitHub Action commit the updated translations to your branch. Your runtime library, such as [next-intl](https://next-intl.dev/), [react-i18next](https://react.i18next.com/), or [Vue I18n](https://vue-i18n.intlify.dev/), reads the resulting files.

- **Incremental.** A committed lock file tracks source strings. autoglot translates new, changed, and missing keys and removes orphaned entries.
- **Runs where you work.** Use Node.js 20+ locally or in CI. The CLI has zero runtime dependencies and sends translation requests to the AI provider you choose, with your own API key.
- **Reviewable.** The GitHub Action commits JSON changes and can post token usage and estimated cost on an open PR.

## Quickstart

### Quickstart — CLI (no GitHub)

With Node.js 20 or newer, create an empty directory and preview German translations. The preview needs no Git repository, GitHub account, or API key.

```bash
mkdir autoglot-demo
cd autoglot-demo
npx --yes autoglot@0.4.3 init --locales=de
npx --yes autoglot@0.4.3 --dry-run
```

`init` creates the English and German JSON catalogs and `translate.config.json`. It also generates a GitHub workflow file that you can ignore for local use. The dry run exits with status `0` and includes these lines for the fresh starter catalog.

```text
[translate] de     → 3 keys (dry-run)
[translate] Tokens:   0 in / 0 out
```

To check whether translations are up to date, run this separately.

```bash
npx --yes autoglot@0.4.3 --check
```

On this fresh catalog, the check prints `Locales needing updates: de` and exits with status `1` because the German translations are pending. Both commands leave the catalogs and lock file untouched.

#### Generate translations

When you're ready to translate, edit `messages/en.json`, set `ANTHROPIC_API_KEY` in your environment, and run the CLI without a preview flag. This sends requests to Anthropic and can incur API charges.

```bash
npx --yes autoglot@0.4.3
```

To translate with a different provider, see [Providers](#providers).

For a dry run with existing catalogs, see the [basic example](https://github.com/ffcabbar/autoglot/tree/main/examples/basic).

### Set up an existing app

Run `npx autoglot init` in your app directory and choose your target locales. To set them without prompts, use `npx --yes autoglot@0.4.3 init --locales=de,pt-BR`. Setup creates missing files and skips existing paths. Add `--install` to install the suggested runtime libraries. If that install fails, unattended setup exits with an error after printing the retry command.

For GitHub automation, add `ANTHROPIC_API_KEY` to your repository secrets before pushing changes to the source catalog. To scaffold for another provider, pass `--provider=<name>`; setup then writes that provider to the config, uses its secret name in the workflow, and prints which secret to add.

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
npx autoglot add tr ja zh        # add new target locales (creates empty JSON files)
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

Add `ANTHROPIC_API_KEY` to your repo secrets, drop a `messages/en.json`, create one empty `messages/<locale>.json` per language. On every push the bot will diff, translate, commit the diff back, and post a cost summary.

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
| `api-key` | | API key for any other provider. Wins over `anthropic-api-key`. |
| `provider` | `anthropic` | One of the [providers](#providers). Falls back to `provider` in the config. |
| `model` | `claude-haiku-4-5` for Anthropic | Model id. Every other provider needs one, here or in the config. |
| `base-url` | the provider's endpoint | API base URL. Needed for `openai-compatible`. |
| `config` | `translate.config.json` | Path to the config file. |
| `source`, `messages-dir`, `lock-file` | from the config | Path overrides. |
| `commit` | `true` | Commit and push translation changes to the branch. |
| `pr-comment` | `true` | Post the cost summary on the open PR. |
| `package-version` | bundled CLI | Run a specific npm version of the CLI. |

Existing workflows that pass `anthropic-api-key` keep working unchanged. For another provider, pass its key through `api-key`.

```yaml
      - uses: ffcabbar/autoglot@v1
        with:
          provider: openai
          model: <model-id>
          api-key: ${{ secrets.OPENAI_API_KEY }}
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
| Formats | JSON | 15+ | 15+ | JSON |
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
| `openai` | `OPENAI_API_KEY` | `--provider=openai --model=<model-id>` | Chat Completions API. |
| `gemini` | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | `--provider=gemini --model=<model-id>` | Gemini API. If both variables are set, `GOOGLE_API_KEY` wins. |
| `xai` | `XAI_API_KEY` | `--provider=xai --model=<model-id>` | Grok models. |
| `deepseek` | `DEEPSEEK_API_KEY` | `--provider=deepseek --model=<model-id>` | |
| `openrouter` | `OPENROUTER_API_KEY` | `--provider=openrouter --model=<vendor/model-id>` | Pick a model that supports tool calling. |
| `groq` | `GROQ_API_KEY` | `--provider=groq --model=<model-id>` | |
| `mistral` | `MISTRAL_API_KEY` | `--provider=mistral --model=<model-id>` | |
| `together` | `TOGETHER_API_KEY` | `--provider=together --model=<model-id>` | |
| `ollama` | none | `--provider=ollama --model=<local-model>` | Local server at `http://localhost:11434/v1`. No key. |
| `openai-compatible` | `AUTOGLOT_API_KEY` (optional) | `--provider=openai-compatible --base-url=<url> --model=<model-id>` | Any endpoint that speaks the OpenAI Chat Completions format. |

Use the model ids from your provider's own documentation. Only Anthropic has a default model; every other provider needs `--model` or `"model"` in the config, and autoglot says so if it is missing.

**Other vendors and local servers.** `openai-compatible` works with any service that documents an OpenAI-compatible Chat Completions endpoint with tool calling, for example LM Studio's local server at `http://localhost:1234/v1`. If your vendor documents one (Alibaba Qwen on DashScope, Moonshot Kimi, Zhipu GLM, a vLLM server, and so on), take the base URL from its documentation and pass it with `--base-url` or `"baseUrl"`. autoglot ships presets only for endpoints checked against the vendor's documentation, so these have none. `--base-url` also overrides the endpoint of any named provider, for example to route Anthropic requests through a gateway.

**API keys.**

- Keys are read from environment variables only. autoglot refuses to run if `translate.config.json` contains an `apiKey` field, and there is no key flag.
- `AUTOGLOT_API_KEY` works for every provider and wins over the provider's own variable.
- `openai-compatible` and `ollama` read only `AUTOGLOT_API_KEY`, so a key for another vendor in your shell is never sent to an endpoint you typed in.
- The key is sent to the provider's base URL. If you change `baseUrl`, the key goes to that host.
- Your source strings are sent to the provider you select. Check that provider's data-handling terms.

**Structured output is required.** Every provider is asked for a forced tool or function call and autoglot reads only that call. If a model answers in prose, returns arguments that are not valid JSON, or omits a key, autoglot retries once and then fails without writing that locale. If a reply is cut off at the output limit, the run fails at once and tells you to lower `chunkSize` or raise `maxOutputTokens`. Ollama's OpenAI-compatible endpoint does not support forcing a tool call, so a local model has to choose the tool by itself; use a model with reliable tool calling.

**Request parameters.** Anthropic requests keep `max_tokens: 8192` and `temperature: 0`. For other providers autoglot sends no output limit unless you set `maxOutputTokens`, because reasoning models count their thinking against it. `temperature: 0` is sent where the provider documents it and left out for OpenAI and xAI; set `"temperature"` in the config to a number to send one, or to `null` to leave it out.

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
| `source` | `messages/en.json` | Path to your source-of-truth locale file. |
| `messagesDir` | `messages` | Where the other `<locale>.json` files live. |
| `lockFile` | `translate.lock` | Where to store md5 fingerprints. Commit it. |
| `provider` | `anthropic` | Which [provider](#providers) translates. |
| `model` | `claude-haiku-4-5` | Model id. The default applies to Anthropic only; other providers need one. |
| `baseUrl` | the provider's endpoint | API base URL. Required for `openai-compatible`. |
| `pricing` | built-in for listed Claude models | `{ "input": 1.0, "output": 5.0 }` in USD per 1M tokens. Enables cost reporting for any model. |
| `chunkSize` | `200` | Keys sent per request. Lower it if a reply is cut off. |
| `maxOutputTokens` | `8192` for Anthropic, provider default otherwise | Output token limit per request. |
| `temperature` | per provider | A number to send, or `null` to leave it out of the request. |
| `glossary` | `[]` | Product/brand names the model must keep verbatim. |
| `namespaceContext` | `{}` | Hint the model about each top-level namespace. Improves quality. |
| `namespaces` | `{}` | Map namespaces to their target locale lists. Other namespaces go to all target locales. |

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
--source=<path>          Override config.source.
--messages-dir=<path>    Override config.messagesDir.
--lock-file=<path>       Override config.lockFile.
--config=<path>          Custom config file path.
--import-languine[=path] Seed the lock file from languine.lock.
--summary-path=<path>   Write the Markdown translation summary here.
-v, --version            Print version and exit.
-h, --help               Print help and exit.
```

Each setting is resolved in this order: CLI flag, then `translate.config.json`, then environment (`AUTOGLOT_PROVIDER`, `AUTOGLOT_MODEL`, `AUTOGLOT_BASE_URL`), then the built-in default.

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

## Migrating from Languine

```bash
npx autoglot --import-languine=languine.lock
npx autoglot --dry-run
```

`languine.lock` sits next to `languine.json`. The importer reads the entry for your source JSON catalog and ignores entries for other files.

Keep your existing locale files and review the dry-run output before replacing the Languine workflow: it lists what will be translated. The import prints the entries it did not carry over. Any key it could not match to your source catalog appears as new and is re-translated, and array values are re-translated on the first run because Languine hashes each array item while autoglot hashes the whole array as one value.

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

ICU syntax (`{count, plural, one {# day} other {# days}}`) is preserved by the system prompt sent to the model. The placeholder validator covers `{name}` tokens; ICU structure is handled by the model and should be reviewed in the resulting JSON.

</details>

<details>
<summary><strong>Why JSON only?</strong></summary>

JSON covers ~95% of JS app i18n. Adding YAML / `.strings` / Android XML triples the test surface. We'd rather do JSON well than 15 formats badly. v0.3+ if there's demand.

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

- [x] **v0.1** — Anthropic, JSON, GitHub Action, Languine importer, parallel locales, lock file
- [x] Multi-provider — OpenAI, Gemini, xAI, DeepSeek, and OpenAI-compatible endpoints
- [ ] Provider-fallback chain
- [ ] **v0.3** — YAML / `.strings` / Android XML formats (gated on demand)
- [ ] **v0.4** — Hosted GitHub App (real bot avatar, one-click install) — paid tier, OSS still first-class

See the [roadmap](ROADMAP.md) for upcoming work and the [open issues](https://github.com/ffcabbar/autoglot/issues) for current maintenance tasks.

## Contributing

Issues, PRs, and bug reports welcome. The codebase is intentionally tiny:

- `bin/translate.mjs` (≈ 650 lines) — the translation engine
- `bin/providers/` — one small module per wire format (Anthropic, OpenAI-compatible, Gemini) plus the preset list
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
