# Android strings.xml example

An Android app keeps its default strings in `res/values/strings.xml` and one `values-<qualifier>` directory per language: `values-de/strings.xml`, `values-pt-rBR/strings.xml`. One line of config tells autoglot where the locale goes:

```json
{
  "files": "app/src/main/res/values-[locale]/strings.xml",
  "lockFile": "translate.lock"
}
```

The source file is `values/strings.xml` next to the `values-[locale]` directories. `<resources tools:locale="en">` names its language. Set `"source"` only if your strings are somewhere else.

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/android-xml
node ../../bin/cli.mjs --dry-run
```

The dry run exits with status `0` and prints these lines.

```text
[translate] source: 7 new keys, 0 modified (7 total delta)
[translate] Not translated: the <plurals> new_messages in app/src/main/res/values/strings.xml (plural groups are not translated yet: each translated file keeps its own <plurals> as they are).
[translate] de     → 7 keys (dry-run)
[translate] ──────────────────────────────────────
[translate] Model:    claude-haiku-4-5 (dry-run)
[translate] Locales:  1 processed, 0 skipped
[translate] Tokens:   0 in / 0 out
[translate] Cost:     $0.0000
```

No API key is needed. The dry run leaves the resource files and lock file untouched. `values-night/` is not a language, so it is not a target.

What a real run does with these files:

- Every `<string>` and every `<string-array>` item is translated. Array items are keyed `sort_orders.0`, `sort_orders.1`.
- `app_name` (`translatable="false"`) and `home_title` (a reference, `@string/app_name`) are not translated and not written to `values-de`.
- The model sees text as the app shows it (`Don't lose your work`, not `Don\'t lose your work`). The writer escapes it again for aapt2: `\'`, `\"`, `\n`, `\@` at the start.
- `<b>Save</b>` and `<xliff:g …>%1$s</xliff:g>` must come back exactly as written. `%1$s` and `%2$d` may change places, but must not be dropped or changed. `%d%% uploaded` must keep its `%%`.
- `values-de/strings.xml` gets the strings in the source's order, and its own `<plurals>` stay exactly as written. It already holds `welcome`: run `node ../../bin/cli.mjs --adopt` first to record that translation, so that the run keeps it as written instead of translating it again.
- `<plurals name="new_messages">` is not translated yet, and a new translated file gets none: Android falls back to `values/` for it.

Add another language with `node ../../bin/cli.mjs add pt-BR`. It creates `values-pt-rBR/strings.xml`, spelled the way Android spells it. A name with a script or a numeric region gets the `b+` form (`add sr-Latn` creates `values-b+sr+Latn`). Hebrew, Indonesian and Yiddish get the codes Android has always used (`add he` creates `values-iw`).
