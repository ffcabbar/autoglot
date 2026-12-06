import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedTopLevelNamespaces, flatten, mergeOrdered, pickAllowedSource } from "../bin/helpers.mjs";
import { project } from "./fixtures/cli-fixture.mjs";

const NAMES = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"];

test("keys named like Object.prototype members are ordinary keys in the helpers", () => {
  const source = JSON.parse(`{${NAMES.map((name) => `${JSON.stringify(name)}: "v"`).join(",")}, "ns": {"__proto__": "v", "constructor": "v"}}`);
  const flat = flatten(source);
  assert.deepEqual(Object.keys(flat), [...NAMES, "ns.__proto__", "ns.constructor"]);
  const existing = JSON.parse('{"constructor": "kept", "__proto__": "kept too", "ns": {"__proto__": "nested"}}');
  const merged = mergeOrdered(source, existing, { toString: "translated", "ns.constructor": "deep" });
  assert.equal(
    JSON.stringify(merged),
    '{"constructor":"kept","toString":"translated","valueOf":"","hasOwnProperty":"","__proto__":"kept too","ns":{"__proto__":"nested","constructor":"deep"}}',
  );
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  assert.equal(Object.getPrototypeOf(merged.ns), Object.prototype);
  assert.equal({}.v, undefined);
  const allowed = allowedTopLevelNamespaces(source, "de", { namespaces: {} });
  assert.deepEqual([...allowed], [...NAMES, "ns"]);
  assert.deepEqual(Object.keys(pickAllowedSource(source, allowed)), [...NAMES, "ns"]);
});

test("a target value of another type than the source does not stop the merge", () => {
  assert.deepEqual(mergeOrdered({ a: { b: "x" } }, { a: "was text" }, { "a.b": "y" }), { a: { b: "y" } });
});

test("a JSON catalog keeps a key named constructor when another key changes", (t) => {
  const p = project(t, {
    "messages/en.json": { constructor: "Builder", title: "Hello" },
    "messages/de.json": {},
  });
  let result = p.run([], { replies: [{ tag: "de" }] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(p.read("messages/de.json"), '{\n  "constructor": "[de] Builder",\n  "title": "[de] Hello"\n}\n');
  p.write("messages/en.json", JSON.stringify({ constructor: "Builder", title: "Hello again" }));
  result = p.run([], { replies: [{ tag: "de" }] });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(p.requests().map(({ payload }) => payload), [{ title: "Hello again" }]);
  assert.equal(p.read("messages/de.json"), '{\n  "constructor": "[de] Builder",\n  "title": "[de] Hello again"\n}\n');
  assert.equal(p.run(["--check"]).status, 0);
});
