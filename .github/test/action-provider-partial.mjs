// Simulated Anthropic endpoint for a run in which one locale fails after
// another was translated. The locale named in AUTOGLOT_TEST_FAIL_LOCALE gets
// an HTTP 400 once the others have answered; every other locale is
// translated. Each request's locale is appended to
// $RUNNER_TEMP/partial-requests.txt. No network, no real key.
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const TRANSLATIONS = { es: "Hola, {name}!", fr: "Bonjour, {name} !" };

globalThis.fetch = async (url, request) => {
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  const body = JSON.parse(request.body);
  assert.equal(body.model, "claude-sonnet-4-6");
  const locale = /\(([^)]+)\)\.\n/.exec(body.messages[0].content)[1];
  assert.deepEqual(JSON.parse(body.messages[0].content.split("\n\nTranslate:\n")[1]), {
    hello: "Hello, {name}!",
  });
  appendFileSync(join(process.env.RUNNER_TEMP, "partial-requests.txt"), `${locale}\n`);
  if (locale === process.env.AUTOGLOT_TEST_FAIL_LOCALE) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return Response.json({ type: "error", error: { type: "invalid_request_error", message: `simulated failure for ${locale}` } }, { status: 400 });
  }
  return Response.json({
    content: [{ type: "tool_use", name: "emit_translations", input: { hello: TRANSLATIONS[locale] } }],
    usage: { input_tokens: 80, output_tokens: 20 },
  });
};
