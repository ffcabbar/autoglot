# Apple .strings example

An Xcode project keeps one `.lproj` directory per locale, each with the same `Localizable.strings`: `MyApp/en.lproj/Localizable.strings`, `MyApp/de.lproj/Localizable.strings`. One line of config tells autoglot where the locale goes:

```json
{
  "files": "MyApp/[locale].lproj/Localizable.strings",
  "lockFile": "translate.lock"
}
```

The source file is the pattern with `en` as the locale (`MyApp/en.lproj/Localizable.strings`). If your strings live in `Base.lproj` or your development language is another one, set `"source"` to that file as well. `Base.lproj` is never a target.

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/ios-strings
node ../../bin/cli.mjs --dry-run
```

The dry run exits with status `0` and prints these lines.

```text
[translate] source: 6 new keys, 0 modified (6 total delta)
[translate] Not translated: MyApp/en.lproj/Localizable.stringsdict (autoglot does not read or write .stringsdict files yet: plural rules stay as they are in every locale).
[translate] de     → 6 keys (dry-run)
[translate] ──────────────────────────────────────
[translate] Model:    claude-haiku-4-5 (dry-run)
[translate] Locales:  1 processed, 0 skipped
[translate] Tokens:   0 in / 0 out
[translate] Cost:     $0.0000
```

No API key is needed. The dry run leaves the catalogs and lock file untouched.

What a real run does with these files:

- Every `key = value;` entry is translated. The model sees values as the app shows them (`Tap "Save"`, not `Tap \"Save\"`), and the writer escapes them again.
- Placeholders are checked as `printf` conversions: `%@` stays `%@`, `%2$ld` stays a `long` argument, and `%1$@ … %2$ld` may change places only with their numbers. `%d%% uploaded` must stay a format string, so a translation with a lone `%` is retried.
- `de.lproj/Localizable.strings` gets the entries in the source's order, each with the comment above it in the source (the developer's note to translators), and keeps its own leading `/* Localizable.strings */` comment.
- A target keeps its encoding: `genstrings` writes UTF-16 with a byte order mark, and such a file stays UTF-16. A new target is UTF-8.
- `Localizable.stringsdict` is not read or written: its plural rules stay as they are in every locale.

Add another locale with `node ../../bin/cli.mjs add pt_BR`. It creates `MyApp/pt-BR.lproj/Localizable.strings`, spelled as Xcode spells it, with the source's leading comment.

`InfoPlist.strings` is a second table: give it a config file of its own (`"files": "MyApp/[locale].lproj/InfoPlist.strings"` with another `lockFile`) and run autoglot with `--config=`.
