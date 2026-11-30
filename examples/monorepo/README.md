# Monorepo example

The sample app lives in `apps/web`. Its catalogs and config stay together, and the workflow under `.github/workflows/` selects that config from the checkout root and watches the app’s config and catalogs. With a custom config, init uses the configured source and target catalog paths to generate those filters.

From the autoglot source checkout, preview the fixture without an API key.

```sh
cd examples/monorepo
node ../../bin/cli.mjs --dry-run --config=apps/web/translate.config.json
```

The preview reports three keys to translate for German. To reproduce the setup in your own Git checkout, run `npx autoglot init --locales=de` from `apps/web` and review the generated files.
