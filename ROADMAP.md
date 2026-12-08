# autoglot roadmap

Public plan for what's shipped, what's queued, and what we deliberately won't build. Issues and discussions welcome — [open one](https://github.com/ffcabbar/autoglot/issues).

## Now — v0.10.0 ✅

- `autoglot` translation engine
  - Anthropic Claude with forced tool use (structured output), the default provider
  - 429 retry-after, placeholder validation + retry, parallel locales
  - Languine lock-file importer
- Other providers through `--provider` (additive — Anthropic stays default)
  - OpenAI and xAI (Responses API with a forced function call)
  - OpenAI-compatible endpoints (Chat Completions with a forced function call): DeepSeek, OpenRouter, Groq, Mistral, Together AI, Ollama, and any other endpoint through `--base-url`
  - Gemini (forced function calling)
- File formats: JSON, Flutter ARB, YAML, Java `.properties` and Apple `.strings`, one file per locale, with a `[locale]` file name pattern (`files`) and a `locales` list
- One directory per locale with one catalog file each — `[locale]` as a directory name in `files` (`"files": "locales/[locale]/translation.json"`), for every format
- Several files per locale, one per namespace — `[namespace]` as the file name in `files` (`"files": "public/locales/[locale]/[namespace].json"`), for every format, with one lock file per namespace (`translate.[namespace].lock`)
- Apple `.strings` in Xcode's `[locale].lproj` directories (`"files": "MyApp/[locale].lproj/Localizable.strings"`), read as Apple's reader reads them, in their own UTF-8 or UTF-16 encoding, with `printf` placeholders checked; `.stringsdict` is left alone and reported
- `autoglot --adopt` — record the translations a project already has as current in the lock file, with no provider request, so the first run sends only what is missing
- `autoglot init` — interactive scaffold for 6 frameworks (Next.js App + Pages Router, Expo, React Native, Vite + React, Vue / Nuxt)
- `autoglot init --locales=de,pt-BR` — unattended setup (CI / Codespaces / Replit scaffolding)
- `autoglot init --install` — optional auto-install with package-manager auto-detect (npm / yarn / pnpm / bun)
- `autoglot add <locale>` — append target locale files
- `autoglot doctor` — read-only health check of config + workflow + secrets
- `autoglot extract` — find hardcoded user-facing strings; suggest keys
- `autoglot extract --write` — merge candidates into `messages/en.json` (existing keys protected)
- GitHub Action with auto-commit + PR comment

## Next

- [x] Android `strings.xml` in `values-[locale]` directories, checked against aapt2 in CI (unreleased)
- [x] Plural groups: Android `<plurals>` translated as one message per group, in the plural categories each target language uses, checked form by form (unreleased). PO `msgid_plural`, XLIFF and `.xcstrings` plural variations will reuse them
- [ ] More formats: PO, XLIFF, `.xcstrings` String Catalogs, `.stringsdict` plurals
- [ ] Namespaces in subdirectories of a locale directory (`locales/en/admin/users.json`) and the file name form `locales/[namespace].[locale].json`
- [ ] Built-in prices for non-Anthropic models (today: set `pricing` in the config)
- [ ] Provider-fallback chain

## Later

- [ ] Glossary auto-suggestion: scan extracted strings, propose frequent brand terms as glossary entries
- [ ] Richer PR comment — per-locale diff preview with copy-paste-friendly fences
- [ ] `autoglot lint` — detect unused keys in source code (inverse of `extract`)
- [ ] Multi-source workflows: translate `en+es` → `fr,de` in parallel (not just `en` → everything else)
- [ ] `autoglot bench --providers=anthropic,openai,gemini` — quality + cost comparison on a small sample
- [ ] Pluggable post-processors (profanity filter, brand voice, length cap for UI buttons)

## v1.0

- Public API stability commitment (CLI flags, config schema, lock file format)
- Lock file format frozen; migration tool ships for any future breaking change
- Semver guarantees on the npm package and `ffcabbar/autoglot@v1` action ref

## Out of scope

These are intentional non-goals — the product is the bot, not a service:

- Hosted SaaS / dashboard / web UI
- Sign-up, accounts, or any centralized user state
- Auto-modifying user's framework config files (`next.config.js`, `_app.tsx`, etc.) — we print explicit wiring instructions instead, so the user owns their config
- Vendor lock-in: lock files are plain YAML, messages are plain JSON, the action is a thin wrapper around the CLI

## Have an idea?

Open an [issue](https://github.com/ffcabbar/autoglot/issues) with the use case. The bar for inclusion: would a typical npm dev tool ship this? If yes, it's a candidate. If it requires running a backend on our side, no.
