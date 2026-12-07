// The Action's commit step also runs after a failed translation run, so the
// translations completed before the failure are committed with the lock
// entries that record them. These tests cover what that step relies on in
// .github/scripts/action-cli.mjs: the run leaves no summary of an earlier run
// behind, and staging copes with a run that wrote nothing, not even the lock.
// The composite steps themselves are tested in .github/workflows/ci.yml.
// Nothing here reaches a network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { ACTION_CLI, project } from "./fixtures/cli-fixture.mjs";

// es is translated; fr fails with an HTTP 400 after es has answered.
const PARTIAL_PROVIDER = `
globalThis.fetch = async (url, { body }) => {
  const request = JSON.parse(body);
  const locale = /\\(([^)]+)\\)\\.\\n/.exec(request.messages[0].content)[1];
  if (locale === "fr") {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return Response.json({ type: "error", error: { type: "invalid_request_error", message: "simulated failure" } }, { status: 400 });
  }
  return Response.json({
    content: [{ type: "tool_use", name: "emit_translations", input: { hello: "Hola, {name}!" } }],
    usage: { input_tokens: 80, output_tokens: 20 },
  });
};
`;

function fixture(t) {
  const p = project(t, {
    "messages/en.json": { hello: "Hello, {name}!" },
    "messages/es.json": {},
    "messages/fr.json": {},
  });
  p.write("provider.mjs", PARTIAL_PROVIDER);
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: p.cwd, encoding: "utf8", timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "add", "--", "messages");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "fixture");
  const summary = join(p.cwd, "summary.md");
  const action = (args, extra = {}) => {
    const env = p.env({ SUMMARY_PATH: summary, ...extra });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(join(p.cwd, "provider.mjs")).href}`;
    return spawnSync(process.execPath, [ACTION_CLI, ...args], { cwd: p.cwd, env, encoding: "utf8", timeout: 15000 });
  };
  return { p, git, summary, action };
}

test("a run that fails after one locale was translated leaves that locale and its lock entries to commit, and no summary of an earlier run", (t) => {
  const { p, git, action } = fixture(t);
  // What an earlier run in the same job leaves in the runner's temp directory.
  p.write("summary.md", "## Translation run summary\n\nan earlier run\n");
  const run = action([], { AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated" });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /Anthropic API 400/);
  assert.equal(p.exists("summary.md"), false);
  assert.deepEqual(JSON.parse(p.read("messages/es.json")), { hello: "Hola, {name}!" });
  assert.equal(p.read("messages/fr.json"), "{}");
  const lock = p.lock();
  assert.deepEqual(Object.keys(lock.localeHashes), ["es"]);
  const stage = action(["stage"]);
  assert.equal(stage.status, 0, stage.stdout + stage.stderr);
  assert.equal(git("diff", "--cached", "--name-only"), "messages/es.json\ntranslate.lock");
});

test("staging after a run that wrote nothing, not even the lock file, stages nothing and succeeds", (t) => {
  const { p, git, action } = fixture(t);
  // No API key: the run stops before its first request.
  const run = action([]);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /ANTHROPIC_API_KEY is not set/);
  assert.equal(p.exists("translate.lock"), false);
  const stage = action(["stage"]);
  assert.equal(stage.status, 0, stage.stdout + stage.stderr);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  // With no catalog either: nothing is handed to git at all.
  const q = project(t, { "messages/en.json": { hello: "Hello" } });
  const env = q.env({ SUMMARY_PATH: join(q.cwd, "summary.md") });
  const empty = spawnSync(process.execPath, [ACTION_CLI, "stage"], { cwd: q.cwd, env, encoding: "utf8", timeout: 15000 });
  assert.equal(empty.status, 0, empty.stdout + empty.stderr);
  assert.equal(empty.stderr, "");
});

test("staging after a run that stopped on its path settings stages nothing and does not repeat the error", (t) => {
  const { p, git, action } = fixture(t);
  const inputs = { AUTOGLOT_FILES: "messages/*.json", AUTOGLOT_INPUT_ANTHROPIC_API_KEY: "simulated" };
  const run = action([], inputs);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /^\[translate\] "files" \(messages\/\*\.json\) contains a wildcard/m);
  // On its own, as before, the staging step reports the setting and fails.
  const alone = action(["stage"], inputs);
  assert.equal(alone.status, 1);
  assert.match(alone.stderr, /^\[translate\] "files" \(messages\/\*\.json\) contains a wildcard/m);
  // In the commit step after that run, it has nothing to add.
  const after = action(["stage"], { ...inputs, TRANSLATE_OUTCOME: "failure" });
  assert.deepEqual([after.status, after.stdout, after.stderr], [0, "", ""]);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  assert.equal(p.exists("translate.lock"), false);
});
