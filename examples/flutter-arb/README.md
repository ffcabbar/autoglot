# Flutter ARB example

A Flutter project keeps its catalogs as `lib/l10n/app_<locale>.arb`. One line of config tells autoglot the file name pattern:

```json
{
  "files": "lib/l10n/app_[locale].arb",
  "lockFile": "translate.lock"
}
```

The source file is the pattern with `en` as the locale (`lib/l10n/app_en.arb`). Set `"source"` as well if your template file is another one.

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/flutter-arb
node ../../bin/cli.mjs --dry-run
```

The dry run exits with status `0` and includes these lines.

```text
[translate] de     → 3 keys (dry-run)
[translate] pt_BR  → 3 keys (dry-run)
[translate] Tokens:   0 in / 0 out
```

No API key is needed. The dry run leaves the catalogs and lock file untouched.

What a real run does with these files:

- Only the three messages are sent. Keys that start with `@` (`@@locale`, `@greeting`, ...) are metadata and never reach the model.
- `app_de.arb` keeps `"@@locale": "de"`, and `app_pt_BR.arb` keeps `"@@locale": "pt_BR"`.
- The `@key` entries of `app_en.arb` are not copied into the targets. Flutter reads them from the template file.
- `cartItems` is an ICU plural. The translation must keep the `count` argument as a plural and keep `{count}`; the branch words are free to change.

Add another locale with `node ../../bin/cli.mjs add fr`. It creates `lib/l10n/app_fr.arb` with `"@@locale": "fr"`.
