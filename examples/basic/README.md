# Basic CLI example

From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/basic
node ../../bin/cli.mjs --dry-run
```

This example uses the included English, German, and Spanish catalogs with no saved lock file. The dry run exits with status `0` and includes these lines.

```text
[translate] de     → 7 keys (dry-run)
[translate] es     → 7 keys (dry-run)
[translate] Tokens:   0 in / 0 out
```

No API key is needed. The dry run leaves the catalogs and lock file untouched.
