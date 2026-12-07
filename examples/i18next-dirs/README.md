# i18next example: one directory per locale

i18next and react-i18next keep one directory per locale with the same file name in each: `locales/en/translation.json`, `locales/de/translation.json`. One line of config tells autoglot where the locale goes in the path:

```json
{
  "files": "locales/[locale]/translation.json",
  "lockFile": "translate.lock"
}
```

The source file is the pattern with `en` as the locale (`locales/en/translation.json`). Set `"source"` as well if your source locale is another one. For next-i18next with a single namespace, the pattern is `public/locales/[locale]/common.json`.

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/i18next-dirs
node ../../bin/cli.mjs --dry-run
```

The dry run exits with status `0` and prints these lines.

```text
[translate] source: 7 new keys, 0 modified (7 total delta)
[translate] de     → 7 keys (dry-run)
[translate] ──────────────────────────────────────
[translate] Model:    claude-haiku-4-5 (dry-run)
[translate] Locales:  1 processed, 0 skipped
[translate] Tokens:   0 in / 0 out
[translate] Cost:     $0.0000
```

No API key is needed. The dry run leaves the catalogs and lock file untouched.

Which directories are targets:

- A directory is a target when its name is a known locale (`de`, `pt-BR`, `zh-Hans`) and it holds `translation.json`. Directories such as `common/` or `assets/` are never read, and a locale directory without `translation.json` is left alone.
- `"locales": ["de", "fr"]` in the config makes the list exact. A listed locale without a directory gets `locales/fr/translation.json` on the next run.
- `pt-BR` and `pt_BR` name the same locale. A new directory is spelled `pt-BR`, as i18next spells it; an existing `pt_BR/` keeps its name.

Add another locale with `node ../../bin/cli.mjs add fr`. It creates `locales/fr/translation.json` containing `{}`.

For several files per locale, one per namespace (`locales/[locale]/[namespace].json`), see [`examples/next-i18next`](../next-i18next).
