// A throwaway project directory plus a simulated Anthropic endpoint, for
// end-to-end CLI tests. No request ever leaves the machine: no-network.mjs
// removes the real fetch and provider.mjs installs the fake below.
//
// Each reply answers one request, in order:
//   { input: {...} }   the translations to return
//   { tag: "de" }      every value translated as "[de] <source value>", and
//                      in a request with plural groups each group as a plural
//                      message with the categories the request asks for,
//                      "[de] <the source's form of that category, or other>"
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLockYaml } from "../../bin/helpers.mjs";

export const CLI = fileURLToPath(new URL("../../bin/cli.mjs", import.meta.url));
export const ACTION_CLI = fileURLToPath(new URL("../../.github/scripts/action-cli.mjs", import.meta.url));
const NO_NETWORK = `--import=${new URL("./no-network.mjs", import.meta.url).href}`;

const PLURALS = new URL("../../bin/plurals.mjs", import.meta.url).href;
const preload = `
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { joinPlural, readPlural } from ${JSON.stringify(PLURALS)};

const replies = JSON.parse(readFileSync("replies.json", "utf8"));
let cursor = 0;
globalThis.fetch = async (url, { body }) => {
  const request = JSON.parse(body);
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  const payload = JSON.parse(request.messages[0].content.split("\\n\\nTranslate:\\n")[1]);
  appendFileSync("requests.jsonl", JSON.stringify({ system: request.system, user: request.messages[0].content, payload }) + "\\n");
  const reply = replies[cursor++];
  assert.ok(reply, "unexpected provider call");
  // The categories a request with plural groups asks for.
  const categories = /exactly one branch for each of these categories, in this order: ([a-z, ]+)\\./.exec(request.system)?.[1].split(", ");
  const tagged = (value) => {
    const group = categories && readPlural(value);
    if (!group || group.error) return "[" + reply.tag + "] " + value;
    const forms = new Map(group.branches);
    return joinPlural(categories.map((category) => [category, "[" + reply.tag + "] " + (forms.get(category) ?? forms.get("other"))]));
  };
  const input = reply.tag
    ? Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, tagged(value)]))
    : reply.input;
  return Response.json({
    content: [{ type: "tool_use", name: "emit_translations", input }],
    usage: { input_tokens: 80, output_tokens: 20 }
  });
};
`;

export function project(t, files = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "autoglot-formats-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const exists = (path) => existsSync(join(cwd, path));
  const read = (path) => readFileSync(join(cwd, path), "utf8");
  function write(path, content) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  for (const [path, content] of Object.entries(files)) write(path, typeof content === "string" ? content : JSON.stringify(content));
  write("provider.mjs", preload);
  const env = (extra = {}) => ({
    ...process.env,
    ...Object.fromEntries([
      "AUTOGLOT_PROVIDER", "AUTOGLOT_MODEL", "AUTOGLOT_BASE_URL", "AUTOGLOT_API_KEY", "AUTOGLOT_SOURCE",
      "AUTOGLOT_MESSAGES_DIR", "AUTOGLOT_LOCK_FILE", "AUTOGLOT_CONFIG", "AUTOGLOT_FILES", "CI", "GITHUB_STEP_SUMMARY",
    ].map((name) => [name, ""])),
    NODE_OPTIONS: NO_NETWORK,
    TMPDIR: cwd,
    TEMP: cwd,
    ANTHROPIC_API_KEY: "",
    ...extra,
  });
  // Runs the CLI. Passing `replies` also provides the simulated API key.
  function run(args = [], { replies } = {}) {
    write("replies.json", JSON.stringify(replies ?? []));
    rmSync(join(cwd, "requests.jsonl"), { force: true });
    return spawnSync(process.execPath, ["--import", "./provider.mjs", CLI, ...args], {
      cwd, env: env({ ANTHROPIC_API_KEY: replies ? "simulated" : "" }), encoding: "utf8", timeout: 15000,
    });
  }
  const requests = () => exists("requests.jsonl") ? read("requests.jsonl").trim().split("\n").map(JSON.parse) : [];
  const lock = () => parseLockYaml(read("translate.lock"));
  return { cwd, env, run, write, read, exists, requests, lock };
}
