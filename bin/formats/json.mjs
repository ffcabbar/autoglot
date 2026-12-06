// JSON catalogs: nested objects of strings. Read with JSON.parse and written
// with two-space indentation and a final newline, exactly as autoglot always
// has. A file that is not valid JSON throws the engine's own SyntaxError.

export const json = {
  name: "json",
  label: "JSON",
  extensions: [".json"],
  parse(text) {
    return { messages: JSON.parse(text), meta: null };
  },
  serialize(messages) {
    return JSON.stringify(messages, null, 2) + "\n";
  },
};
