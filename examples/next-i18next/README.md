# next-i18next example: several files per locale

next-i18next (and i18next with i18next-fs-backend or i18next-http-backend) keeps one directory per locale with one file per namespace: `public/locales/en/common.json`, `public/locales/en/home.json`, `public/locales/de/common.json`, … Put `[namespace]` where the file name goes:

```json
{
  "files": "public/locales/[locale]/[namespace].json",
  "namespaceContext": {
    "common": "Navigation and footer shown on every page.",
    "home": "Landing page hero and call to action."
  }
}
```

Every `.json` file in the source locale's directory (`public/locales/en/`) is a namespace. Each namespace is translated as a catalog of its own and has its own lock file next to the config: `translate.common.lock` and `translate.home.lock`. `namespaceContext` describes each namespace to the model.

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/next-i18next
node ../../bin/cli.mjs --dry-run
```

The dry run exits with status `0` and prints these lines.

```text
[translate] common: 3 new keys, 0 modified (3 total delta)
[translate] home: 3 new keys, 0 modified (3 total delta)
[translate] de/common → 3 keys (dry-run)
[translate] de/home   → 3 keys (dry-run)
[translate] ──────────────────────────────────────
[translate] Model:    claude-haiku-4-5 (dry-run)
[translate] Files:    2 processed, 0 skipped (namespaces: common, home)
[translate] Tokens:   0 in / 0 out
[translate] Cost:     $0.0000
```

No API key is needed. The dry run leaves the catalogs untouched and writes no lock file.

`public/locales/de/` holds only `common.json`. It is a target directory, so the run creates the `home.json` it lacks, as it does for a namespace you add to `public/locales/en/` later.

Which directories are targets:

- A directory named like a locale (`de`, `pt-BR`) is a target when one of its namespace files is a translation of that namespace (at least half of its keys are keys of the source file; an empty file always counts), when a namespace's lock file records translations for its locale, or when `"locales"` lists it. `autoglot add <locale>` creates it with an empty file per namespace.
- A file in a target directory whose keys are mostly not the source's is skipped with a warning and never written. A file that no namespace has (`de/legacy.json` without `en/legacy.json`) is reported and left alone.

Add another locale with `node ../../bin/cli.mjs add fr`. It creates `public/locales/fr/common.json` and `public/locales/fr/home.json`, each containing `{}`.
