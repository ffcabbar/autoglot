# Rails YAML example

A Rails app keeps one file per locale in `config/locales`, each under a top-level key that names its locale (`en:` in `en.yml`). The config is the same as for a JSON project, pointed at the YAML files:

```json
{
  "source": "config/locales/en.yml",
  "messagesDir": "config/locales",
  "lockFile": "translate.lock"
}
```

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/rails-yaml
node ../../bin/cli.mjs --dry-run
```

The dry run exits with status `0` and includes these lines.

```text
[translate] de     → 10 keys (dry-run)
[translate] fr     → 10 keys (dry-run)
[translate] Tokens:   0 in / 0 out
```

No API key is needed. The dry run leaves the catalogs and lock file untouched.

What a real run does with these files:

- `de.yml` is written under `de:` and `fr.yml` under `fr:`. The locale root is not part of the keys in `translate.lock`: the greeting is `home.greeting`, as it would be in a JSON project.
- The ten keys are the three strings under `home` and the seven day names. A list is translated item by item (`date.abbr_day_names.0` to `date.abbr_day_names.6`).
- `date.order` (Ruby symbols) and `number.precision` (a number) are not text. They are copied to the targets unchanged and never sent to the model. A target that already has its own value keeps it.
- `"Hello %{name}"` is quoted in the source because YAML does not allow a plain value to start with `%`. Translated strings are written plain when that is safe and double-quoted otherwise.
- Comments are not copied into the targets.

Only files named after a known language (`de.yml`, `pt-BR.yml`) are catalogs. A file such as `devise.en.yml` or `models.yml` next to them is left alone; to translate it, run autoglot a second time with its own config and `"files": "config/locales/devise.[locale].yml"`.

Add another locale with `node ../../bin/cli.mjs add es`. It creates `config/locales/es.yml` containing `es: {}`.
