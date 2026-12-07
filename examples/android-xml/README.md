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

The dry run exits with status `0` and prints these lines. The plural categories come from the Node.js that runs autoglot, which names its version and CLDR version on the second line (yours may differ).

```text
[translate] source: 8 new keys, 0 modified (8 total delta)
[translate] Plural categories (Node 24.11.0, CLDR 48.0): de one, other; pl one, few, many, other
[translate] de     → 8 keys (dry-run)
[translate] pl     → 8 keys (dry-run)
[translate] ──────────────────────────────────────
[translate] Model:    claude-haiku-4-5 (dry-run)
[translate] Locales:  2 processed, 0 skipped
[translate] Tokens:   0 in / 0 out
[translate] Cost:     $0.0000
```

No API key is needed. The dry run leaves the resource files and lock file untouched. `values-night/` is not a language, so it is not a target.

What a real run does with these files:

- Every `<string>` and every `<string-array>` item is translated. Array items are keyed `sort_orders.0`, `sort_orders.1`.
- `<plurals name="new_messages">` is one message, keyed `plurals/new_messages`. The model gets `{count, plural, one {%d new message} other {%d new messages}}` and must answer with the forms the target language uses: `one` and `other` for German, `one`, `few`, `many` and `other` for Polish. Each form is checked on its own: Polish `one` (only the number 1) may write the number as a word, every other form must keep `%d`. The translated file gets one `<item>` per form, in the order `zero`, `one`, `two`, `few`, `many`, `other`.
- `app_name` (`translatable="false"`) and `home_title` (a reference, `@string/app_name`) are not translated and not written to `values-de` or `values-pl`.
- The model sees text as the app shows it (`Don't lose your work`, not `Don\'t lose your work`). The writer escapes it again for aapt2: `\'`, `\"`, `\n`, `\@` at the start.
- `<b>Save</b>` and `<xliff:g …>%1$s</xliff:g>` must come back exactly as written. `%1$s` and `%2$d` may change places, but must not be dropped or changed. `%d%% uploaded` must keep its `%%`.
- `values-de/strings.xml` and `values-pl/strings.xml` get the strings in the source's order. They already hold `welcome` and `new_messages`: run `node ../../bin/cli.mjs --adopt` first to record those translations, so that the run keeps them as written instead of translating them again.
- The Polish `new_messages` was written by hand with `one` and `other` only. Once adopted it is kept as it is: a run translates a group again only when its English text changes. The run, `--check` and `autoglot doctor` name it in one line (`Plural groups without every category their language uses, kept as written: pl plurals/new_messages (few, many).`); Android shows its `other` text for the numbers that need `few` or `many`. To have it translated now, delete the `<plurals>` from `values-pl/strings.xml` and run again.

Add another language with `node ../../bin/cli.mjs add pt-BR`. It creates `values-pt-rBR/strings.xml`, spelled the way Android spells it. A name with a script or a numeric region gets the `b+` form (`add sr-Latn` creates `values-b+sr+Latn`). Hebrew, Indonesian and Yiddish get the codes Android has always used (`add he` creates `values-iw`).
