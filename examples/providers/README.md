# Provider example

This example selects a provider other than Anthropic. From the root of the autoglot repository, run this with Node.js 20 or newer.

```bash
cd examples/providers
node ../../bin/cli.mjs --dry-run
```

The dry run needs no API key and sends no request. It exits with status `0` and includes these lines.

```text
[translate] de     → 3 keys (dry-run)
[translate] Provider: Ollama
[translate] Model:    example-model (dry-run)
[translate] Cost:     n/a
```

The cost is `n/a` because autoglot has no built-in price for this model. Add `"pricing": { "input": <usd>, "output": <usd> }` (USD per 1M tokens) to `translate.config.json` to get an estimate.

Providers other than Anthropic are verified against simulated responses only. They have not yet been run against the live APIs, so try one small locale first.

## How the provider is chosen

`translate.config.json` in this directory has six fields. These two select the provider and the model.

```json
{
  "provider": "ollama",
  "model": "example-model"
}
```

`example-model` is a placeholder, not a real model id. Replace it before a real run. The `ollama` provider talks to a local server at `http://localhost:11434/v1` and needs no key.

## Switch provider

Flags override the config, so you can preview another provider without editing the file. These commands are still keyless dry runs.

```bash
node ../../bin/cli.mjs --dry-run --provider=openai --model="<model-id>"
node ../../bin/cli.mjs --dry-run --provider=gemini --model="<model-id>"
node ../../bin/cli.mjs --dry-run --provider=openai-compatible --base-url=http://localhost:1234/v1 --model="<model-id>"
```

Each named provider has its endpoint built in. `openai-compatible` takes any other endpoint through `--base-url`.

## Translate for real

A real run sends your source strings to the provider and can incur charges. Set the key for your provider in the environment and drop `--dry-run`.

| Provider | Variable |
|---|---|
| `openai` | `OPENAI_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `ollama`, `openai-compatible` | none needed for a local server; `AUTOGLOT_API_KEY` if your endpoint wants one |
| any provider behind a gateway (`--base-url`) | `AUTOGLOT_API_KEY`, which is sent to whatever base URL is configured |

To run this example against a local [Ollama](https://ollama.com) server, set `"model"` to a model you have pulled that supports tool calling, then run `node ../../bin/cli.mjs`. No key is needed. If the model answers in prose instead of calling the tool, autoglot retries once and then stops without writing the catalog. Local models often have small context windows; add `"chunkSize": 25` to the config if replies are cut off.

See the [Providers section of the README](../../README.md#providers) for the full list.
