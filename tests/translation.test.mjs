import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dumpLockYaml, flatten, hash, parseLockYaml } from "../bin/helpers.mjs";

const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const preload = `
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";

const replies = JSON.parse(readFileSync("replies.json", "utf8"));
let cursor = 0;
globalThis.fetch = async (url, { body, headers, method }) => {
  const request = JSON.parse(body);
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(method, "POST");
  assert.equal(headers["x-api-key"], "simulated");
  assert.equal(headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(request.tool_choice, { type: "tool", name: "emit_translations" });
  const payload = JSON.parse(request.messages[0].content.split("\\n\\nTranslate:\\n")[1]);
  appendFileSync("requests.jsonl", JSON.stringify({ model: request.model, system: request.system, user: request.messages[0].content, payload }) + "\\n");
  const reply = replies[cursor++];
  assert.ok(reply, "unexpected Anthropic call");
  if (reply.defer) await new Promise((resolve) => setImmediate(resolve));
  if (reply.status === 429) return new Response("", { status: 429, headers: { "retry-after": "0.001" } });
  if (reply.status) return new Response("simulated provider failure", { status: reply.status });
  const input = reply.echo ? payload : reply.input;
  return Response.json({
    content: reply.noTool ? [] : [{ type: "tool_use", name: "emit_translations", input }],
    usage: { input_tokens: 80, output_tokens: 20 }
  });
};
`;

function fixture(t, source, locales = {}, lockSource) {
  const cwd = mkdtempSync(join(tmpdir(), "autoglot-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const exists = (path) => existsSync(join(cwd, path));
  const read = (path) => readFileSync(join(cwd, path), "utf8");
  const rename = (from, to) => renameSync(join(cwd, from), join(cwd, to));
  const remove = (path) => rmSync(join(cwd, path));
  const link = (from, to) => linkSync(join(cwd, from), join(cwd, to));
  const symlink = (from, to) => symlinkSync(from, join(cwd, to), "file");
  function write(path, content) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const json = (path, body) => write(path, JSON.stringify(body));
  json("messages/en.json", source);
  for (const [locale, body] of Object.entries(locales)) json(`messages/${locale}.json`, body);
  if (lockSource) {
    const hashes = Object.entries(flatten(lockSource)).map(([key, value]) => `  ${key}: ${hash(value)}`);
    write("translate.lock", ["version: 1", "source: /old/runner/messages/en.json", "hashes:", ...hashes, ""].join("\n"));
  }
  write("provider.mjs", preload);
  function run(args = [], { replies = [], key = false, ci = false } = {}) {
    const env = {
      ...process.env,
      // A developer's own provider settings must not change what these tests do.
      ...Object.fromEntries(["AUTOGLOT_PROVIDER", "AUTOGLOT_MODEL", "AUTOGLOT_BASE_URL", "AUTOGLOT_API_KEY"].map((name) => [name, ""])),
      // Removes the real fetch from the child; provider.mjs then installs the fake.
      NODE_OPTIONS: `--import=${new URL("./fixtures/no-network.mjs", import.meta.url).href}`,
      TMPDIR: cwd,
      TEMP: cwd,
      CI: ci ? "true" : "",
      ANTHROPIC_API_KEY: key ? "simulated" : "",
      GITHUB_STEP_SUMMARY: join(cwd, "step.md"),
    };
    json("replies.json", replies);
    rmSync(join(cwd, "requests.jsonl"), { force: true });
    return spawnSync(process.execPath, ["--import", "./provider.mjs", cli, ...args], { cwd, env, encoding: "utf8", timeout: 15000 });
  }
  const requests = () => exists("requests.jsonl") ? read("requests.jsonl").trim().split("\n").map(JSON.parse) : [];
  const lock = () => parseLockYaml(read("translate.lock"));
  const locale = (code) => JSON.parse(read(`messages/${code}.json`));
  return { cwd, run, write, json, read, rename, remove, link, symlink, exists, requests, lock, locale };
}

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
}

test("translates a flat catalog, forwards config hints, writes summaries, and skips on replay", (t) => {
  const f = fixture(t, { "home.button": "Buy now", "billing.title": "Billing", legal: { title: "Terms" } }, { es: { obsolete: "viejo" } });
  f.json("translate.config.json", {
    model: "claude-opus-4-7", glossary: ["MyApp"], namespaceContext: { home: "Page copy" }, namespaces: { billing: ["de"], legal: ["de"] }
  });
  const result = f.run(["--summary-path=report.md", "--quiet"], {
    key: true, replies: [{ input: { "home.button": "Comprar" } }]
  });
  passed(result);
  assert.doesNotMatch(result.stdout, /es\s+→/);
  assert.deepEqual(f.locale("es"), { "home.button": "Comprar" });
  assert.equal(f.lock().source, "messages/en.json");
  assert.match(f.requests()[0].system, /English into Spanish.*MyApp/);
  assert.match(f.requests()[0].user, /home: Page copy/);
  assert.deepEqual(f.requests()[0].payload, { "home.button": "Buy now" });
  assert.match(f.read("report.md"), /\| `es` \| 1 \| 80 \| 20 \| \$0\.00090/);
  assert.equal(f.read("step.md"), f.read("report.md"));
  passed(f.run(["--summary-path=report.md"]));
  assert.deepEqual(f.requests(), []);
  passed(f.run(["--check"]));
});

test("keys the plain lock line cannot hold are translated once", (t) => {
  const source = { "#tag": "Tag", "": "Empty", " lead": "Lead", "trail ": "Trail", "a: b": "Colon", "a\nb": "Line" };
  const f = fixture(t, source, { es: {}, de: {} });
  passed(f.run(["--locales=es"], { key: true, replies: [{ echo: true }] }));
  assert.equal(f.requests().length, 1);
  assert.deepEqual(f.locale("es"), source);
  passed(f.run(["--check", "--locales=es"]));
  passed(f.run([], { key: true, replies: [{ echo: true }] }));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /German \(de\)/);
  const hashes = Object.fromEntries(Object.entries(source).map(([key, value]) => [key, hash(value)]));
  assert.deepEqual(f.lock(), { version: 1, source: "messages/en.json", hashes });
  const lock = f.read("translate.lock");
  passed(f.run([], { key: true }));
  assert.deepEqual(f.requests(), []);
  assert.equal(f.read("translate.lock"), lock);
  passed(f.run(["--check"]));

  // A lock written by 0.4.3 for the same catalog costs one more pass, then settles.
  f.write("translate.lock", ["version: 1", "source: messages/en.json", "hashes:", ...Object.entries(hashes).map(([key, h]) => `  ${key}: ${h}`), ""].join("\n"));
  assert.equal(f.run(["--check"]).status, 1);
  passed(f.run([], { key: true, replies: [{ echo: true }, { echo: true }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ "#tag": "Tag", "": "Empty", "a\nb": "Line" }, { "#tag": "Tag", "": "Empty", "a\nb": "Line" }]);
  assert.equal(f.read("translate.lock"), lock);
  passed(f.run(["--check"]));
});

test("a locale-limited run, full run, and replay make 1 Spanish, 1 German, and 0 requests", (t) => {
  const f = fixture(t, { key: "New" }, { es: { key: "Viejo" }, de: { key: "Alt" } }, { key: "Old" });
  passed(f.run(["--locales=es,es", "--summary-path=report.md"], { key: true, replies: [{ input: { key: "Nuevo" } }] }));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /Spanish \(es\)/);
  assert.deepEqual(f.requests()[0].payload, { key: "New" });
  assert.deepEqual(f.locale("es"), { key: "Nuevo" });
  assert.deepEqual(f.locale("de"), { key: "Alt" });
  assert.equal(f.lock().hashes.key, hash("Old"));
  assert.deepEqual(f.lock().localeHashes, { es: { key: hash("New") } });

  const before = f.read("translate.lock");
  passed(f.run(["--check", "--locales=es"]));
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: de\n/);
  const preview = f.run(["--dry-run"], { ci: true });
  passed(preview);
  assert.match(preview.stdout, /de\s+→ 1 keys \(dry-run\)/);
  assert.match(preview.stdout, /es\s+→ up to date \(skipped\)/);
  assert.deepEqual(f.requests(), []);
  assert.equal(f.read("translate.lock"), before);

  passed(f.run(["--summary-path=report.md"], { key: true, replies: [{ input: { key: "Neu" } }] }));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /German \(de\)/);
  assert.deepEqual(f.requests()[0].payload, { key: "New" });
  assert.deepEqual(f.locale("es"), { key: "Nuevo" });
  assert.deepEqual(f.locale("de"), { key: "Neu" });
  assert.equal(f.lock().hashes.key, hash("New"));
  assert.equal(f.lock().version, 1);
  assert.equal(f.lock().localeHashes, undefined);
  const settled = f.read("translate.lock");
  passed(f.run(["--summary-path=report.md"]));
  assert.deepEqual(f.requests(), []);
  assert.equal(f.read("translate.lock"), settled);
  passed(f.run(["--check"]));
});

test("separate selected runs handle subsequent source edits and converge on the shared hash", (t) => {
  const f = fixture(t, { key: "Second" }, { es: { key: "Primero" }, de: { key: "Erste" } }, { key: "First" });
  const options = { key: true, replies: [{ echo: true }] };
  passed(f.run(["--locales=es"], options));
  f.json("messages/en.json", { key: "Third" });
  passed(f.run(["--locales=de"], options));
  assert.deepEqual(f.lock().localeHashes, { de: { key: hash("Third") }, es: { key: hash("Second") } });
  passed(f.run(["--locales=es"], options));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "Third" }]);
  assert.equal(f.lock().hashes.key, hash("Third"));
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("case aliases share the discovered catalog's history on case-insensitive filesystems", (t) => {
  const f = fixture(t, { key: "New" }, { "pt-BR": { key: "Antigo" }, de: { key: "Alt" } }, { key: "Old" });
  if (!f.exists("messages/pt-br.json")) return t.skip("case-sensitive filesystem");
  f.json("translate.config.json", { namespaces: { key: ["pt-BR", "de"] } });

  passed(f.run(["--locales=pt-br"], { key: true, replies: [{ input: { key: "Novo" } }] }));
  assert.equal(f.requests().length, 1);
  assert.deepEqual(f.lock().localeHashes, { "pt-BR": { key: hash("New") } });
  const preview = f.run(["--dry-run"]);
  passed(preview);
  assert.match(preview.stdout, /pt-BR\s+→ up to date \(skipped\)/);

  f.json("messages/en.json", { key: "Old" });
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-BR\n/);
  passed(f.run(["--locales=pt-br,pt-BR,PT-br"], { key: true, replies: [{ input: { key: "Antigo" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "Old" }]);
  passed(f.run(["--check"]));
});

test("case-only catalog renames clear superseded overrides across successive source edits", (t) => {
  const f = fixture(t, { key: "Intermediate" }, { de: { key: "Alt" }, "pt-BR": { key: "Antigo" } }, { key: "Old" });
  if (!f.exists("messages/pt-br.json")) return t.skip("case-sensitive filesystem");
  const renameCatalog = (from, to) => {
    f.rename(`messages/${from}.json`, "portuguese.json");
    f.rename("portuguese.json", `messages/${to}.json`);
  };

  passed(f.run(["--locales=pt-BR"], { key: true, replies: [{ input: { key: "Intermediário" } }] }));
  assert.deepEqual(f.lock().localeHashes, { "pt-BR": { key: hash("Intermediate") } });
  renameCatalog("pt-BR", "pt-br");

  f.json("messages/en.json", { key: "Latest" });
  passed(f.run([], { key: true, replies: [{ input: { key: "Neueste" } }, { input: { key: "Mais recente" } }] }));
  assert.equal(f.requests().length, 2);
  assert.match(f.requests()[1].user, /\(pt-br\)/);
  assert.deepEqual(f.locale("pt-br"), { key: "Mais recente" });
  const latestLock = f.lock();

  renameCatalog("pt-br", "pt-BR");
  f.json("messages/en.json", { key: "Intermediate" });
  const check = f.run(["--check", "--locales=pt-BR"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-BR\n/);
  assert.equal(latestLock.hashes.key, hash("Latest"));
  assert.equal(latestLock.localeHashes, undefined);
  passed(f.run([], { key: true, replies: [{ input: { key: "Zwischenstand" } }, { input: { key: "Intermediário" } }] }));
  assert.equal(f.requests().length, 2);
  assert.deepEqual(f.locale("pt-BR"), { key: "Intermediário" });
  passed(f.run(["--check"]));
});

test("a restored catalog with different casing stays pending when its history is ambiguous", (t) => {
  const f = fixture(t, { key: "Intermediate" }, { de: { key: "Alt" }, "pt-BR": { key: "Antigo" } }, { key: "Old" });
  if (!f.exists("messages/pt-br.json")) return t.skip("case-sensitive filesystem");
  passed(f.run(["--locales=pt-BR"], { key: true, replies: [{ input: { key: "Intermediário" } }] }));
  f.rename("messages/pt-BR.json", "portuguese.json");
  f.json("messages/en.json", { key: "Latest" });
  passed(f.run([], { key: true, replies: [{ input: { key: "Neueste" } }] }));
  assert.deepEqual(f.lock().localeHashes, { "pt-BR": { key: hash("Intermediate") } });

  f.rename("portuguese.json", "messages/pt-br.json");
  const check = f.run(["--check", "--locales=pt-br"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-br\n/);
  passed(f.run(["--locales=de"]));
  assert.deepEqual(f.requests(), []);
  assert.deepEqual(f.lock().localeHashes, { "pt-br": { key: null } });
  passed(f.run([], { key: true, replies: [{ input: { key: "Mais recente" } }] }));
  assert.equal(f.requests().length, 1);
  assert.deepEqual(f.locale("pt-br"), { key: "Mais recente" });
  assert.equal(f.lock().localeHashes, undefined);
});

test("a lock copied from a case-sensitive filesystem cannot mark the untranslated case variant current", (t) => {
  const f = fixture(t, { key: "New" }, { "pt-br": { key: "Antigo" } });
  if (!f.exists("messages/pt-BR.json")) return t.skip("case-sensitive filesystem");
  // Emitted after translating only pt-BR with both case variants on disk.
  f.write("translate.lock", `version: 1
source: messages/en.json
hashes:
  key: c7268757fbabf48019f4984933539d8a
localeHashes:
  pt-BR:
    key: 03c2e7e41ffc181a4e84080b4710e81e
`);

  const check = f.run(["--check", "--locales=pt-br"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-br\n/);
  assert.deepEqual(f.requests(), []);

  passed(f.run([], { key: true, replies: [{ input: { key: "Novo" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "New" }]);
  assert.deepEqual(f.locale("pt-br"), { key: "Novo" });
  assert.equal(f.lock().hashes.key, hash("New"));
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
  passed(f.run());
  assert.deepEqual(f.requests(), []);
});

test("conflicting saved case aliases leave uncertain keys pending", (t) => {
  const source = { key: "Latest", keep: "Same" };
  const f = fixture(t, source, { de: source, "pt-BR": { key: "Stale", keep: "Igual" } }, source);
  if (!f.exists("messages/pt-br.json")) return t.skip("case-sensitive filesystem");
  const lock = f.lock();
  lock.localeHashes = { "pt-BR": { key: hash("Latest") }, "pt-br": { key: hash("Intermediate") } };
  f.write("translate.lock", dumpLockYaml(lock));

  const check = f.run(["--check", "--locales=pt-BR"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-BR\n/);
  passed(f.run(["--locales=de"]));
  assert.deepEqual(f.lock().localeHashes, { "pt-BR": { key: null } });
  passed(f.run([], { key: true, replies: [{ input: { key: "Mais recente" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "Latest" }]);
  assert.deepEqual(f.locale("pt-BR"), { key: "Mais recente", keep: "Igual" });
  assert.equal(f.lock().localeHashes, undefined);
});

test("namespace aliases keep an unselected catalog pending and translate its selected spelling", (t) => {
  const f = fixture(t, { title: "New" }, { "pt-BR": { title: "Antigo" }, es: {} }, { title: "Old" });
  if (!f.exists("messages/pt-br.json")) return t.skip("case-sensitive filesystem");
  f.json("translate.config.json", { namespaces: { title: ["pt-br"] } });

  passed(f.run(["--locales=es"]));
  assert.deepEqual(f.requests(), []);
  assert.equal(f.lock().hashes.title, hash("Old"));
  const check = f.run(["--check", "--locales=pt-BR"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-BR\n/);

  passed(f.run(["--locales=pt-br"], { key: true, replies: [{ input: { title: "Novo" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ title: "New" }]);
  assert.deepEqual(f.locale("pt-BR"), { title: "Novo" });
  assert.equal(f.lock().hashes.title, hash("New"));
  passed(f.run([]));
  assert.deepEqual(f.requests(), []);
});

test("exact case-sensitive catalog names stay distinct and ambiguous spellings are rejected", (t) => {
  const f = fixture(t, { key: "New" }, { "pt-BR": { key: "Antigo" } }, { key: "Old" });
  if (f.exists("messages/pt-br.json")) return t.skip("case-insensitive filesystem");

  passed(f.run(["--locales=pt-br"], { key: true, replies: [{ input: { key: "Novo" } }] }));
  assert.deepEqual(f.locale("pt-BR"), { key: "Antigo" });
  assert.deepEqual(f.locale("pt-br"), { key: "Novo" });
  assert.deepEqual(f.lock().localeHashes, { "pt-br": { key: hash("New") } });
  const ambiguous = f.run(["--locales=PT-br"]);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /Ambiguous target locale 'PT-br'.*pt-BR.*pt-br/);
  assert.equal(f.exists("messages/PT-br.json"), false);
  passed(f.run(["--check", "--locales=pt-br"]));
  assert.equal(f.run(["--check", "--locales=pt-BR"]).status, 1);

  f.json("translate.config.json", { namespaces: { title: ["pt-br"] } });
  f.json("messages/en.json", { key: "New", title: "Title" });
  passed(f.run(["--locales=pt-BR"], { key: true, replies: [{ input: { key: "Novo BR" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "New" }]);
  assert.deepEqual(f.locale("pt-BR"), { key: "Novo BR" });
  assert.equal(f.lock().hashes.title, undefined);
  passed(f.run(["--locales=pt-br"], { key: true, replies: [{ input: { title: "Título" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ title: "Title" }]);
  passed(f.run(["--check"]));
});

test("an absent case variant keeps its own history when a distinct catalog advances", (t) => {
  const f = fixture(t, { key: "Intermediate" }, { "pt-BR": { key: "Antigo BR" } }, { key: "Old" });
  if (f.exists("messages/pt-br.json")) return t.skip("case-insensitive filesystem");
  f.json("messages/pt-br.json", { key: "Antigo" });
  passed(f.run(["--locales=pt-BR"], { key: true, replies: [{ input: { key: "Intermediário" } }] }));
  f.rename("messages/pt-BR.json", "portuguese.json");
  f.json("messages/en.json", { key: "Latest" });
  passed(f.run([], { key: true, replies: [{ input: { key: "Mais recente" } }] }));
  assert.deepEqual(f.lock().localeHashes, { "pt-BR": { key: hash("Intermediate") } });

  f.rename("portuguese.json", "messages/pt-BR.json");
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: pt-BR\n/);
  passed(f.run([], { key: true, replies: [{ input: { key: "Mais recente BR" } }] }));
  assert.equal(f.requests().length, 1);
  assert.deepEqual(f.locale("pt-BR"), { key: "Mais recente BR" });
  assert.deepEqual(f.locale("pt-br"), { key: "Mais recente" });
});

test("source aliases are excluded from discovery and rejected when selected", (t) => {
  const f = fixture(t, { key: "New" }, { de: { key: "Alt" } }, { key: "Old" });
  f.link("messages/en.json", "messages/es.json");
  const sourcePath = f.exists("messages/EN.json") ? "messages/EN.json" : "messages/en.json";
  const args = [`--source=${sourcePath}`];
  for (const locale of ["en", "es"]) {
    const invalid = f.run([...args, `--locales=${locale}`], { key: true });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, new RegExp(`Invalid target locale '${locale}'`));
    assert.deepEqual(f.requests(), []);
  }
  passed(f.run(args, { key: true, replies: [{ input: { key: "Neu" } }] }));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /German \(de\)/);
  assert.deepEqual(f.locale("en"), { key: "New" });
  passed(f.run([...args, "--check"]));
});

test("an unselected symlink loop stays pending while selected bad paths and source aliases fail", (t) => {
  const f = fixture(t, { title: "New" }, { es: { title: "Viejo" } }, { title: "Old" });
  try {
    f.symlink("pt.json", "messages/pt.json");
    f.symlink("en.json", "messages/fr.json");
  } catch (error) {
    if (["EACCES", "ENOSYS", "EPERM"].includes(error.code)) return t.skip("file symlinks unavailable");
    throw error;
  }

  passed(f.run(["--locales=es"], { key: true, replies: [{ input: { title: "Nuevo" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ title: "New" }]);
  assert.deepEqual(f.locale("es"), { title: "Nuevo" });
  assert.equal(f.lock().hashes.title, hash("Old"));
  assert.deepEqual(f.lock().localeHashes, { es: { title: hash("New") } });
  passed(f.run(["--check", "--locales=es"]));

  for (const [args, error] of [
    [[], /ELOOP.*pt\.json/],
    [["--locales=pt"], /ELOOP.*pt\.json/],
    [["--locales=fr"], /Invalid target locale 'fr'/],
  ]) {
    const invalid = f.run(args, { key: true });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, error);
    assert.deepEqual(f.requests(), []);
  }
  assert.deepEqual(f.locale("en"), { title: "New" });

  f.remove("messages/pt.json");
  f.json("messages/pt.json", { title: "Antigo" });
  passed(f.run([], { key: true, replies: [{ input: { title: "Novo" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ title: "New" }]);
  assert.match(f.requests()[0].user, /Portuguese \(pt\)/);
  passed(f.run(["--check"]));
});

test("a source revert updates only the locale that translated the intermediate value", (t) => {
  const f = fixture(t, { key: "New" }, { es: { key: "Viejo" }, de: { key: "Alt" } }, { key: "Old" });
  passed(f.run(["--locales=es"], { key: true, replies: [{ input: { key: "Nuevo" } }] }));
  f.json("messages/en.json", { key: "Old" });
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: es\n/);
  passed(f.run(["--check", "--locales=de"]));
  passed(f.run([], { key: true, replies: [{ input: { key: "Viejo" } }] }));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /Spanish \(es\)/);
  assert.deepEqual(f.requests()[0].payload, { key: "Old" });
  assert.deepEqual(f.locale("de"), { key: "Alt" });
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("restoring a temporarily absent catalog after a source revert reports its stale translation", (t) => {
  const f = fixture(t, { key: "New" }, { es: { key: "Viejo" }, de: { key: "Alt" } }, { key: "Old" });
  passed(f.run(["--locales=es"], { key: true, replies: [{ input: { key: "Nuevo" } }] }));
  const saved = f.read("messages/es.json");
  f.remove("messages/es.json");
  f.json("messages/en.json", { key: "Old" });
  passed(f.run(["--locales=de"]));
  assert.deepEqual(f.requests(), []);
  assert.deepEqual(f.lock().localeHashes, { es: { key: hash("New") } });

  f.write("messages/es.json", saved);
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: es\n/);
  passed(f.run([], { key: true, replies: [{ input: { key: "Viejo" } }] }));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "Old" }]);
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("an absent catalog retains history while partial and full runs move the shared baseline", (t) => {
  const f = fixture(t, { key: "Second", keep: "Original" }, {
    es: { key: "Primero", keep: "Original ES" }, de: { key: "Erste", keep: "Original DE" },
  }, { key: "First", keep: "Original" });
  const options = { key: true, replies: [{ echo: true }] };
  passed(f.run(["--locales=es"], options));
  const saved = f.read("messages/es.json");
  f.remove("messages/es.json");

  passed(f.run(["--locales=de"], options));
  assert.equal(f.lock().hashes.key, hash("Second"));
  f.json("messages/en.json", { key: "First", keep: "Edited" });
  passed(f.run([], options));
  assert.deepEqual(f.lock().hashes, { key: hash("First"), keep: hash("Edited") });
  assert.deepEqual(f.lock().localeHashes, { es: { key: hash("Second"), keep: hash("Original") } });
  passed(f.run(["--check"]));

  f.write("messages/es.json", saved);
  const check = f.run(["--check", "--locales=es"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: es\n/);
  passed(f.run([], options));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "First", keep: "Edited" }]);
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("a missing locale or translation is filled even when its source hash is already recorded", (t) => {
  const source = { key: "New", keep: "Keep" };
  const f = fixture(t, source, { de: { key: "Alt", keep: "Behalten" } }, { ...source, key: "Old" });
  const options = { key: true, replies: [{ echo: true }] };
  assert.equal(f.run(["--check", "--locales=es"]).status, 1);
  passed(f.run(["--locales=es"], options));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [source]);
  assert.deepEqual(f.locale("es"), source);
  f.json("messages/es.json", { keep: "Conservar" });
  assert.equal(f.run(["--check", "--locales=es"]).status, 1);
  passed(f.run(["--locales=es"], options));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ key: "New" }]);
  passed(f.run([], options));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /German \(de\)/);
  passed(f.run(["--check"]));
});

test("namespace restrictions leave shared keys pending only for applicable locales", (t) => {
  const source = { common: { title: "New" }, account: { title: "Profile" }, "admin.title": "Admin" };
  const f = fixture(t, source, { es: { "admin.title": "Admin" }, de: {} });
  f.json("translate.config.json", { namespaces: { account: ["es"], admin: ["de"] } });
  const options = { key: true, replies: [{ echo: true }] };
  passed(f.run(["--locales=es"], options));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ "common.title": "New", "account.title": "Profile" }]);
  assert.deepEqual(f.lock().hashes, { "account.title": hash("Profile") });
  assert.equal(f.lock().localeHashes.es["common.title"], hash("New"));
  assert.deepEqual(f.locale("es"), { common: source.common, account: source.account });
  passed(f.run([], options));
  assert.deepEqual(f.requests().map(({ payload }) => payload), [{ "common.title": "New", "admin.title": "Admin" }]);
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("untouched keys retain their locale history when a namespace is disabled or a source key is removed", (t) => {
  const oldSource = { account: { title: "Account" }, restored: "Restored" };
  const f = fixture(t, { account: { title: "Profile" } }, {
    es: { account: { title: "Cuenta" }, restored: "Restaurado" },
    de: { account: { title: "Konto" }, restored: "Wiederhergestellt" },
  }, oldSource);
  f.json("translate.config.json", { namespaces: { account: ["es"] } });
  const options = { key: true, replies: [{ echo: true }] };
  passed(f.run(["--locales=es"], options));
  assert.deepEqual(f.lock().localeHashes, { de: { restored: hash("Restored"), "account.title": hash("Account") } });
  assert.equal(f.lock().hashes["account.title"], hash("Profile"));
  assert.equal(f.lock().hashes.restored, undefined);
  f.json("translate.config.json", {});
  f.json("messages/en.json", { account: { title: "Profile" }, restored: "Restored" });
  passed(f.run([], { key: true, replies: [{ echo: true }, { echo: true }] }));
  const requests = f.requests();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.find(({ user }) => user.includes("(de)")).payload, { "account.title": "Profile" });
  assert.deepEqual(requests.find(({ user }) => user.includes("(es)")).payload, { restored: "Restored" });
  assert.equal(f.locale("de").restored, "Wiederhergestellt");
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("a failed locale stays pending while successful work is recorded for the retry", (t) => {
  const f = fixture(t, { key: "New" }, { es: { key: "Viejo" }, de: { key: "Alt" } }, { key: "Old" });
  const failed = f.run([], { key: true, replies: [{ status: 500 }, { input: { key: "Nuevo" } }] });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Anthropic API 500: simulated provider failure/);
  assert.equal(f.requests().length, 2);
  assert.deepEqual(f.locale("de"), { key: "Alt" });
  assert.deepEqual(f.locale("es"), { key: "Nuevo" });
  assert.deepEqual(f.lock().localeHashes, { es: { key: hash("New") } });
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: de\n/);
  passed(f.run([], { key: true, replies: [{ input: { key: "Neu" } }] }));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].user, /German \(de\)/);
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("a fatal provider error leaves queued locales unstarted and saves the in-flight successes", (t) => {
  const locales = ["de", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "sv", "tr"];
  const catalogs = Object.fromEntries(locales.map((locale) => [locale, { key: `Old ${locale}` }]));
  const f = fixture(t, { key: "New" }, catalogs, { key: "Old" });
  const requestedLocales = () => f.requests().map(({ user }) => user.match(/\(([^()]+)\)\./)[1]);
  // Defer successes to the next event-loop turn so the first error is observed
  // before any successful job can free a slot.
  const replies = [{ status: 500 }, ...locales.slice(1).map(() => ({ echo: true, defer: true }))];
  const failed = f.run([], { key: true, replies });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Anthropic API 500: simulated provider failure/);
  const completed = locales.slice(1, 8);
  const pending = [locales[0], ...locales.slice(8)];
  assert.deepEqual(requestedLocales(), locales.slice(0, 8));
  for (const locale of completed) assert.deepEqual(f.locale(locale), { key: "New" });
  for (const locale of pending) assert.deepEqual(f.locale(locale), { key: `Old ${locale}` });
  assert.equal(f.lock().hashes.key, hash("Old"));
  assert.deepEqual(f.lock().localeHashes, Object.fromEntries(completed.map((locale) => [locale, { key: hash("New") }])));

  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Locales needing updates: de, pt, sv, tr\n/);
  passed(f.run([], { key: true, replies: pending.map(() => ({ echo: true })) }));
  assert.deepEqual(requestedLocales(), pending);
  assert.equal(f.lock().hashes.key, hash("New"));
  assert.equal(f.lock().localeHashes, undefined);
  passed(f.run(["--check"]));
});

test("a later in-flight failure does not replace the first provider error", (t) => {
  const f = fixture(t, { key: "New" }, { de: { key: "Alt" }, es: { key: "Viejo" } }, { key: "Old" });
  const before = f.read("translate.lock");
  const failed = f.run([], { key: true, replies: [{ status: 503, defer: true }, { status: 500 }] });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Anthropic API 500: simulated provider failure/);
  assert.equal(f.requests().length, 2);
  assert.equal(f.read("translate.lock"), before);
});

test("check catches deleted keys, missing translations and orphans; pruning uses zero API calls", (t) => {
  const f = fixture(t, { title: "Title", body: "Body" }, { es: { title: "Título", old: "Viejo" }, de: { title: "Titel", body: "Inhalt" } }, { title: "Title", body: "Body", old: "Old" });
  const before = f.read("translate.lock");
  const result = f.run(["--check"]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Removed source keys: old/);
  assert.match(result.stdout, /Locales needing updates: es/);
  assert.equal(f.read("translate.lock"), before);
  f.json("messages/es.json", { title: "Título", old: "Viejo", body: "Texto" });
  passed(f.run(["--summary-path=report.md"]));
  assert.deepEqual(f.locale("es"), { title: "Título", body: "Texto" });
  assert.equal(f.lock().hashes.old, undefined);
  assert.deepEqual(f.requests(), []);
  passed(f.run(["--check"]));
});

test("a run with no target catalog keeps the lock's hashes for deleted keys; the first run with a target drops them", (t) => {
  const f = fixture(t, { a: "Hello" }, {}, { a: "Hello", gone: "Bye" });
  const before = f.read("translate.lock");
  const result = f.run();
  passed(result);
  assert.equal(f.read("translate.lock"), before);
  assert.match(result.stdout, /^\[translate\] translate\.lock left unchanged: this run found no target catalog it could read, and saving the lock would drop the hashes it records for keys the source does not have\.$/m);
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Removed source keys: gone\n/);

  // With a target, the deleted key leaves the lock and the catalog, with no request.
  f.json("messages/de.json", { a: "Hallo", gone: "Tschüss" });
  const pruned = f.run();
  passed(pruned);
  assert.doesNotMatch(pruned.stdout, /left unchanged/);
  assert.deepEqual(f.requests(), []);
  assert.deepEqual(f.locale("de"), { a: "Hallo" });
  assert.equal(f.read("translate.lock"), `version: 1\nsource: messages/en.json\nhashes:\n  a: ${hash("Hello")}\n`);
  passed(f.run(["--check"]));

  // A target that is read counts even when it needs nothing: the deleted key leaves the lock.
  const current = fixture(t, { a: "Hello" }, { de: { a: "Hallo" } }, { a: "Hello", r: "Remove me" });
  const skippedRun = current.run();
  passed(skippedRun);
  assert.match(skippedRun.stdout, /Locales:  0 processed, 1 skipped/);
  assert.doesNotMatch(skippedRun.stdout, /left unchanged/);
  assert.deepEqual(current.lock().hashes, { a: hash("Hello") });

  // A new project with no target yet still gets its lock, as before.
  const fresh = fixture(t, { a: "Hello" });
  const first = fresh.run();
  passed(first);
  assert.doesNotMatch(first.stdout, /left unchanged/);
  assert.equal(fresh.read("translate.lock"), "version: 1\nsource: messages/en.json\nhashes:\n");
});

test("dry-run makes no network requests or catalog writes, and CI keeps verbose logs", (t) => {
  const f = fixture(t, { key: "Hello" }, { es: {} });
  const result = f.run(["--dry-run", "--quiet", "--summary-path=plan.md"], { ci: true });
  passed(result);
  assert.match(result.stdout, /es\s+→ 1 keys \(dry-run\)/);
  assert.match(f.read("plan.md"), /dry-run/);
  assert.equal(f.exists("translate.lock"), false);
  assert.equal(f.exists("step.md"), false);
  assert.deepEqual(f.locale("es"), {});
  assert.deepEqual(f.requests(), []);
  assert.equal(f.run([]).status, 1);
});

test("retries throttling and invalid placeholders, totals paid responses and protects unchanged entries", (t) => {
  const f = fixture(t, { key: "Hello {name}", keep: "Keep" }, { es: { keep: "Conservar" } }, { keep: "Keep" });
  const result = f.run(["--summary-path=report.md"], {
    key: true, replies: [{ status: 429 }, { input: { key: "Hola" } }, { input: { key: "Hola {name}", keep: "Cambiar" } }]
  });
  passed(result);
  assert.match(result.stderr, /rate limited \(429\)/);
  assert.deepEqual(f.locale("es"), { key: "Hola {name}", keep: "Conservar" });
  assert.match(f.read("report.md"), /\| `es` \| 1 \| 160 \| 40 \|/);
  assert.equal(f.requests().length, 3);
});

test("retries missing tool calls and never records repeated omissions or literal escaped newlines as done", (t) => {
  const f = fixture(t, { key: "First\nSecond" }, { es: {} });
  for (const [error, replies] of [
    [/omitted a translation/, [{ noTool: true }, { input: {} }]],
    [/newline mismatch/, [{ input: { key: "Primero\\nSegundo" } }, { input: { key: "Primero\\nSegundo" } }]]
  ]) {
    const result = f.run([], { key: true, replies });
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.equal(f.requests().length, 2);
    assert.equal(f.exists("translate.lock"), false);
    assert.deepEqual(f.locale("es"), {});
  }
  passed(f.run(["--summary-path=report.md"], { key: true, replies: [{ input: { key: "Primero\nSegundo" } }] }));
  assert.equal(f.locale("es").key, "Primero\nSegundo");
});

test("chunks large catalogs and supports locale creation, non-English source and path overrides", (t) => {
  const f = fixture(t, {});
  const source = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`key${i}`, `Wert ${i}`]));
  f.json("i18n/de.json", source);
  const args = ["--source=i18n/de.json", "--messages-dir=i18n", "--lock-file=state/current.lock"];
  const result = f.run([...args, "--locales=es-419", "--summary-path=report.md"], { key: true, replies: [{ echo: true }, { echo: true }] });
  passed(result);
  assert.deepEqual(f.requests().map(({ payload }) => Object.keys(payload).length), [200, 1]);
  assert.match(f.requests()[0].system, /German into Latin American Spanish/);
  assert.deepEqual(JSON.parse(f.read("i18n/es-419.json")), source);
  assert.match(f.read("state/current.lock"), /source: \.\.\/i18n\/de\.json/);
  assert.equal(f.run([...args, "--locales=de", "--dry-run"]).status, 1);
});

test("imports only the selected Languine catalog and recognizes escaped dotted keys", (t) => {
  const f = fixture(t, { key: "Hello", "home.welcome title": "Welcome" }, { es: { key: "Hola", "home.welcome title": "Bienvenida" } });
  f.write("languine.lock", [
    "version: 1",
    "files:",
    "  messages/en.json:",
    `    key: ${hash("Hello")}`,
    `    home\\.welcome title: ${hash("Welcome")}`,
    "  other/en.json:",
    `    key: ${hash("Unrelated")}`,
    ""
  ].join("\n"));
  passed(f.run(["--import-languine"]));
  assert.deepEqual(f.lock().hashes, { key: hash("Hello"), "home.welcome title": hash("Welcome") });
  passed(f.run(["--check"]));
  const before = f.read("translate.lock");
  const mismatched = f.run(["--import-languine", "--source=another/en.json"]);
  assert.equal(mismatched.status, 1);
  assert.match(mismatched.stderr, /No entry.*matches/);
  assert.equal(f.read("translate.lock"), before);
});

test("imports Languine keys that YAML quotes so they are not translated again", (t) => {
  const source = { "404": "Not found", "true": "Yes", "a: b": "Colon", "@scope": "At", " lead": "Space", 'say "hi"': "Plain quotes", '"dq': "Single-quoted", "'sq": "Double-quoted", "tab\there": "Tab", "dotted.key": "Dot", nested: { "404": "Deep" } };
  const f = fixture(t, source, { es: source });
  // Key lines exactly as yaml@2 stringifies them for Languine.
  f.write("languine.lock", [
    "version: 1",
    "files:",
    "  messages/en.json:",
    `    "404": ${hash("Not found")}`,
    `    "true": ${hash("Yes")}`,
    `    "a: b": ${hash("Colon")}`,
    `    "@scope": ${hash("At")}`,
    `    " lead": ${hash("Space")}`,
    `    say "hi": ${hash("Plain quotes")}`,
    `    '"dq': ${hash("Single-quoted")}`,
    `    "'sq": ${hash("Double-quoted")}`,
    `    tab\there: ${hash("Tab")}`,
    `    dotted\\.key: ${hash("Dot")}`,
    `    nested.404: ${hash("Deep")}`,
    ""
  ].join("\n"));
  const imported = f.run(["--import-languine"]);
  passed(imported);
  assert.match(imported.stdout, /Imported 11 hashes from /);
  assert.doesNotMatch(imported.stdout, /Not imported|Ignored/);
  assert.deepEqual(f.lock().hashes, Object.fromEntries(Object.entries(flatten(source)).map(([key, value]) => [key, hash(value)])));
  const preview = f.run(["--dry-run"]);
  passed(preview);
  assert.match(preview.stdout, /source: 0 new keys, 0 modified/);
  assert.match(preview.stdout, /1 skipped/);
  passed(f.run(["--check"]));
});

test("imports the minimal quoted-key Languine lock with nothing left to translate", (t) => {
  const f = fixture(t, { "404": "Not found" }, { es: { "404": "No encontrado" } });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    "404": ${hash("Not found")}`, ""].join("\n"));
  passed(f.run(["--import-languine"]));
  assert.match(f.run(["--dry-run"]).stdout, /source: 0 new keys, 0 modified/);
});

test("reports Languine entries it cannot import and leaves them pending", (t) => {
  const source = { title: "Hello", items: ["One", "Two"], steps: [{ label: "Go" }] };
  const f = fixture(t, source, { es: source });
  f.write("languine.lock", [
    "version: 1",
    "files:",
    '  "messages/en.json":',
    `    title: ${hash("Hello")}`,
    `    items[0]: ${hash("One")}`,
    `    items[1]: ${hash("Two")}`,
    `    steps[0].label: ${hash("Go")}`,
    `    removed: ${hash("Gone")}`,
    `    "unterminated: ${hash("Broken")}`,
    ""
  ].join("\n"));
  const imported = f.run(["--import-languine"]);
  passed(imported);
  assert.match(imported.stdout, /Imported 1 hashes from /);
  assert.match(imported.stdout, /Not imported: 3 array entries .*translated again.*: "items\[0\]", "items\[1\]", "steps\[0\]\.label"\n/);
  assert.match(imported.stdout, /Not imported: 1 lines in .* could not be read/);
  assert.match(imported.stdout, /Ignored: 1 entries that match no key in .*: "removed"\n/);
  assert.deepEqual(f.lock().hashes, { title: hash("Hello") });
  const preview = f.run(["--dry-run"]);
  passed(preview);
  assert.match(preview.stdout, /source: 2 new keys, 0 modified/);
  assert.match(preview.stdout, /es\s+→ 2 keys \(dry-run\)/);
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Delta keys: items, steps\n/);
  assert.doesNotMatch(check.stdout, /Removed source keys/);
});

test("matches Languine paths against the lock's directory before the working directory", (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Viejo" } });
  const entry = (path, value) => [`  ${path}:`, `    a: ${hash(value)}`];
  // The second path means sub/messages/en.json, a different catalog.
  f.write("sub/languine.lock", ["version: 1", "files:", ...entry("../messages/en.json", "Old"), ...entry("messages/en.json", "Hello"), ""].join("\n"));
  passed(f.run(["--import-languine=sub/languine.lock"]));
  assert.deepEqual(f.lock().hashes, { a: hash("Old") });
  assert.match(f.run(["--dry-run"]).stdout, /source: 0 new keys, 1 modified/);

  // With no match beside the lock, a path relative to the working directory still works.
  // The import never replaces a lock, so the first import's lock is removed first.
  f.write("sub/languine.lock", ["version: 1", "files:", ...entry("messages/en.json", "Hello"), ""].join("\n"));
  f.remove("translate.lock");
  passed(f.run(["--import-languine=sub/languine.lock"]));
  assert.deepEqual(f.lock().hashes, { a: hash("Hello") });

  const before = f.read("translate.lock");
  f.write("languine.lock", ["version: 1", "files:", ...entry("messages/en.json", "Old"), ...entry("./messages/en.json", "Hello"), ""].join("\n"));
  const ambiguous = f.run(["--import-languine"]);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /\[translate\] 2 entries in .*languine\.lock match .*en\.json: "messages\/en\.json", "\.\/messages\/en\.json"\. Keep one and run the import again\.\n$/);
  assert.equal(f.read("translate.lock"), before);
});

test("rejects a Languine import when the source catalog is not a JSON object", (t) => {
  const f = fixture(t, { a: "Hello" });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  for (const [content, error] of [
    ["{ not json", /^\[translate\] Could not read .*en\.json as JSON: .+\n$/],
    ['["Hello"]', /^\[translate\] .*en\.json must contain a JSON object at its root\.\n$/],
    ["null", /^\[translate\] .*en\.json must contain a JSON object at its root\.\n$/],
  ]) {
    f.write("messages/en.json", content);
    const result = f.run(["--import-languine"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.equal(f.exists("translate.lock"), false);
  }
});

const REFUSED_LOCK = /^\[translate\] .*translate\.lock already exists and the import would replace the translation history it records\. Move or delete it, then run the import again\.\n$/;

test("previews a Languine import with --dry-run and leaves an existing lock untouched", (t) => {
  const f = fixture(t, { a: "Hello", b: "World" }, { de: { a: "Hallo", b: "Welt" }, es: { a: "Hola", b: "Mundo" } });
  f.write("translate.lock", dumpLockYaml({
    version: 1, source: "messages/en.json", hashes: { a: hash("Hello"), b: hash("World") }, localeHashes: { de: { b: hash("Earth") } }
  }));
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  const before = f.read("translate.lock");
  assert.match(before, /\n  b: [0-9a-f]{32}\nlocaleHashes:\n  de:\n    b: [0-9a-f]{32}\n$/);
  const preview = f.run(["--import-languine", "--dry-run"]);
  // The preview is printed, then the import's own refusal.
  assert.equal(preview.status, 1);
  assert.match(preview.stdout, /^\[translate\] Dry run, nothing written: would import 1 hashes from .*languine\.lock → .*translate\.lock\n$/);
  assert.match(preview.stderr, REFUSED_LOCK);
  assert.equal(f.read("translate.lock"), before);
});

test("a Languine import dry run writes nothing and reports what the import would leave out", (t) => {
  const source = { title: "Hello", items: ["One"] };
  const f = fixture(t, source, { es: source });
  f.write("languine.lock", [
    "version: 1",
    "files:",
    "  messages/en.json:",
    `    title: ${hash("Hello")}`,
    `    items[0]: ${hash("One")}`,
    `    removed: ${hash("Gone")}`,
    `    "unterminated: ${hash("Broken")}`,
    ""
  ].join("\n"));
  const previews = [];
  for (const args of [["--dry-run"], ["--dry-run", "--lock-file=state/current.lock"]]) {
    const preview = f.run(["--import-languine", ...args]);
    passed(preview);
    assert.equal(preview.stderr, "");
    assert.doesNotMatch(preview.stdout, /Imported|will be translated/);
    previews.push(preview.stdout);
  }
  assert.match(previews[1], /→ .*current\.lock\n/);
  assert.equal(f.exists("translate.lock"), false);
  assert.equal(f.exists("state"), false);

  // The import prints and writes exactly what it did before dry runs existed.
  const imported = f.run(["--import-languine"]);
  passed(imported);
  assert.match(imported.stdout, new RegExp("^" + [
    String.raw`\[translate\] Imported 1 hashes from .*languine\.lock → .*translate\.lock`,
    String.raw`\[translate\] Not imported: 1 array entries \(autoglot hashes a whole array as one value; those arrays will be translated again on the next run\): "items\[0\]"`,
    String.raw`\[translate\] Not imported: 1 lines in .*languine\.lock that could not be read \(their keys will be translated again on the next run\)\.`,
    String.raw`\[translate\] Ignored: 1 entries that match no key in .*en\.json: "removed"`,
  ].join("\n") + "\n$"));
  assert.equal(f.read("translate.lock"), `version: 1\nsource: messages/en.json\nhashes:\n  title: ${hash("Hello")}\n`);
  // The preview is the same report, worded as a dry run.
  assert.equal(previews[0], imported.stdout
    .replace("Imported", "Dry run, nothing written: would import")
    .replaceAll("will be translated again on the next run", "would be translated again on the first run after the import"));
});

test("a Languine import refuses to replace a lock that records anything", (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Hola" } });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  const existing = [
    dumpLockYaml({ version: 1, source: "messages/en.json", hashes: { a: hash("Old") }, localeHashes: { es: { a: hash("Hello") } } }),
    "version: 1\n",
  ];
  for (const content of existing) {
    f.write("translate.lock", content);
    for (const args of [[], ["--dry-run"]]) {
      const result = f.run(["--import-languine", ...args]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, REFUSED_LOCK);
      assert.equal(result.stdout === "", !args.length);
      assert.equal(f.read("translate.lock"), content);
    }
  }
  // The message names the lock that would be replaced.
  f.write("state/current.lock", "version: 1\n");
  const custom = f.run(["--import-languine", "--lock-file=state/current.lock"]);
  assert.equal(custom.status, 1);
  assert.match(custom.stderr, /^\[translate\] .*current\.lock already exists and the import would replace/);
  assert.equal(f.read("state/current.lock"), "version: 1\n");
  // Moving the lock aside, as the message says, lets the import run.
  f.rename("translate.lock", "translate.lock.bak");
  passed(f.run(["--import-languine"]));
  assert.deepEqual(f.lock().hashes, { a: hash("Hello") });
});

test("a Languine import treats an empty lock file as missing", (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Hola" } });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  passed(f.run(["--import-languine"]));
  const fresh = f.read("translate.lock");
  for (const empty of ["", " \n\t\n"]) {
    f.write("translate.lock", empty);
    const preview = f.run(["--import-languine", "--dry-run"]);
    passed(preview);
    assert.equal(preview.stderr, "");
    assert.match(preview.stdout, /^\[translate\] Dry run, nothing written: would import 1 hashes/);
    assert.equal(f.read("translate.lock"), empty);
    passed(f.run(["--import-languine"]));
    assert.equal(f.read("translate.lock"), fresh);
  }
});

test("--import-languine refuses --check and --locales and writes nothing", (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Hola" } });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  const check = /^\[translate\] --import-languine cannot be combined with --check\. Preview the import with --import-languine --dry-run, or run --check on its own\.\n$/;
  const locales = /^\[translate\] --import-languine cannot be combined with --locales: the imported hashes apply to every locale\. Run the import without --locales\.\n$/;
  for (const [args, error] of [
    [["--check"], check],
    [["--check", "--dry-run"], check],
    [["--locales=es"], locales],
    [["--locales=es", "--dry-run"], locales],
  ]) {
    const result = f.run(["--import-languine", ...args]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, error);
    assert.equal(f.exists("translate.lock"), false);
  }
});

test("a Languine import that cannot write its lock file stops with one line, and its dry run stops the same way", (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Hola" } });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  f.write("f.txt", "x\n");
  f.write("dir.lock/keep", "");
  const cases = [
    ["f.txt/translate.lock", /^\[translate\] .*f\.txt.translate\.lock cannot be created: .*f\.txt is a file, not a directory\. Pass --lock-file=<path> in a directory, then run the import again\.\n$/],
    ["f.txt/deeper/translate.lock", /^\[translate\] .*deeper.translate\.lock cannot be created: .*f\.txt is a file, not a directory\./],
    ["dir.lock", /^\[translate\] .*dir\.lock is a directory, not a lock file\. Move it, or pass --lock-file=<path to a file>, then run the import again\.\n$/],
  ];
  try {
    f.symlink("missing/x.lock", "dangling.lock");
    f.symlink("x.lock", "near.lock");
    cases.push(
      ["dangling.lock", /^\[translate\] .*dangling\.lock is a symbolic link to missing.x\.lock, which does not exist\. Remove the link or create the file it points to, then run the import again\.\n$/],
      ["near.lock", /^\[translate\] .*near\.lock is a symbolic link to x\.lock, which does not exist\./],
    );
  } catch (error) {
    if (!["EACCES", "ENOSYS", "EPERM"].includes(error.code)) throw error;
  }
  for (const [lockFile, error] of cases) {
    for (const args of [[], ["--dry-run"]]) {
      const result = f.run(["--import-languine", `--lock-file=${lockFile}`, ...args]);
      assert.equal(result.status, 1, lockFile);
      assert.match(result.stderr, error, lockFile);
      // The dry run prints its preview first, as for a lock it would not replace.
      assert.equal(result.stdout === "", !args.length, lockFile);
    }
  }
  assert.equal(f.read("f.txt"), "x\n");
  assert.equal(f.exists("missing"), false);
  assert.equal(f.exists("x.lock"), false);
  assert.equal(f.exists("translate.lock"), false);
});

test("a Languine import names a lock file it cannot read or a directory it cannot write, and its dry run does too", { skip: process.platform === "win32" || process.getuid?.() === 0 }, (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Hola" } });
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  f.write("translate.lock", "version: 1\n");
  f.write("empty.lock", "");
  mkdirSync(join(f.cwd, "state"));
  const path = (name) => join(f.cwd, name);
  chmodSync(path("translate.lock"), 0o000);
  chmodSync(path("empty.lock"), 0o444);
  chmodSync(path("state"), 0o555);
  try {
    for (const [lockFile, error] of [
      ["translate.lock", /^\[translate\] .*translate\.lock exists but could not be read \(EACCES\), so the import cannot tell whether it records translation history\. Fix its permissions or move it, then run the import again\.\n$/],
      ["empty.lock", /^\[translate\] .*empty\.lock is not writable\. Fix its permissions or move it, then run the import again\.\n$/],
      ["state/sub/current.lock", /^\[translate\] .*current\.lock cannot be created: .*state is not writable\. Fix its permissions or pass another --lock-file, then run the import again\.\n$/],
    ]) {
      for (const args of [[], ["--dry-run"]]) {
        const result = f.run(["--import-languine", `--lock-file=${lockFile}`, ...args]);
        assert.equal(result.status, 1, lockFile);
        assert.match(result.stderr, error, lockFile);
      }
    }
  } finally {
    // The fixture's clean-up removes the directory and needs these back.
    chmodSync(path("translate.lock"), 0o644);
    chmodSync(path("state"), 0o755);
  }
  assert.equal(f.exists("state/sub"), false);
  assert.equal(f.read("empty.lock"), "");
});

test("--import-languine= with no path, or with a directory, is a one-line error", (t) => {
  const f = fixture(t, { a: "Hello" }, { es: { a: "Hola" } });
  // A languine.lock that the default would read is not read in its place.
  f.write("languine.lock", ["version: 1", "files:", "  messages/en.json:", `    a: ${hash("Hello")}`, ""].join("\n"));
  for (const [arg, error] of [
    ["--import-languine=", /^\[translate\] --import-languine= has no path\. Pass --import-languine=<path to languine\.lock>, or --import-languine alone to read \.\/languine\.lock\.\n$/],
    ["--import-languine=messages", /^\[translate\] .*messages is a directory, not a languine\.lock file\.\n$/],
  ]) {
    for (const args of [[], ["--dry-run"]]) {
      const result = f.run([arg, ...args]);
      assert.equal(result.status, 1, arg);
      assert.equal(result.stdout, "", arg);
      assert.match(result.stderr, error, arg);
    }
  }
  assert.equal(f.exists("translate.lock"), false);
});
