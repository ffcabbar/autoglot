// Plural groups: the plural forms of one message (Android <plurals>; later
// gettext msgid_plural and .xcstrings plural variations), translated as one
// message. A format says which of its keys are groups (pluralKeys in
// ./formats/index.mjs); nothing here looks at a key or guesses from a value,
// so an ICU plural inside a JSON, ARB or YAML value is never one.
//
// The message
//   A group is sent to the model as an ICU plural message with one argument,
//   always named count, and one branch per form the file has, in the order
//   of CATEGORIES:
//     {count, plural, one {%d item} other {%d items}}
//   The branch text is the format's text as the model sees it (unescaped,
//   markup as written), written as it is: autoglot never applies ICU quoting,
//   so an apostrophe is an apostrophe and # is text, never the number. Its
//   braces must pair up ({name} is fine); a form whose braces do not cannot
//   be written as a branch, and the format does not make its group a message.
//   This text is what the lock file's md5 is taken of, so it never changes:
//   joinPlural() is frozen.
//
// The reply
//   Must be a plural message of the same shape with exactly the categories
//   the target language uses (pluralCategories), each branch checked on its
//   own against the source (checkPluralReply). It is written back in
//   joinPlural()'s form. readPlural() reads that shape and nothing else:
//   white space between the parts as ICU allows it, one argument named count,
//   the six category keywords. Explicit =N cases, offset:, select, other
//   argument names and text around the message are refused.
//
// The categories
//   come from the CLDR plural rules of the Node.js that runs autoglot
//   (Intl.PluralRules, process.versions.cldr), the rules Android itself
//   applies through ICU. A language they have no rules for gets other alone,
//   as ICU's root rules give it on Android. They only ever decide what a new
//   translation must hold and what a note reports: never the lock, a hash, or
//   whether a key is sent. So a machine whose Node has other rules plans the
//   same run and never rewrites a group it does not translate.

export const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];

const order = (category) => CATEGORIES.indexOf(category);
const WHITE = /[ \t\n\r]/;

// Whether every brace of a text pairs up, in order.
export function balanced(text) {
  let depth = 0;
  for (const c of String(text)) {
    if (c === "{") depth++;
    else if (c === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

// The message of a group: [[category, text], ...] in any order, each
// category once, each text with braces that pair up. Frozen (see above).
export function joinPlural(branches) {
  const sorted = [...branches].sort(([a], [b]) => order(a) - order(b));
  sorted.forEach(([category, text], i) => {
    if (order(category) === -1) throw new Error(`unknown plural category ${JSON.stringify(category)}`);
    if (i && sorted[i - 1][0] === category) throw new Error(`plural category ${category} twice`);
    if (!balanced(text)) throw new Error(`the ${category} form has { or } that do not pair up`);
  });
  return `{count, plural, ${sorted.map(([category, text]) => `${category} {${text}}`).join(" ")}}`;
}

// Reads a plural message as joinPlural() writes it, with any white space ICU
// allows between its parts. Returns { branches: [[category, text], ...] } in
// the order of CATEGORIES, or { error } with one line saying why not.
export function readPlural(value) {
  const text = String(value);
  let i = 0;
  const space = () => {
    while (i < text.length && WHITE.test(text[i])) i++;
  };
  const word = () => {
    const match = /^[^\s{},]+/.exec(text.slice(i));
    if (!match) return "";
    i += match[0].length;
    return match[0];
  };
  space();
  if (text[i] !== "{") return { error: "it is not a plural message {count, plural, …}" };
  i++;
  space();
  const argument = word();
  space();
  if (text[i] !== ",") return { error: argument ? `it is not a plural message {count, plural, …}` : "it is not a plural message {count, plural, …}" };
  i++;
  space();
  const type = word();
  space();
  if (type !== "plural" || text[i] !== ",") return { error: type && type !== "plural" ? `it is a ${type} message, not {count, plural, …}` : "it is not a plural message {count, plural, …}" };
  if (argument !== "count") return { error: `its argument is ${JSON.stringify(argument)}, not count` };
  i++;
  const branches = [];
  for (;;) {
    space();
    if (text[i] === "}") break;
    if (i >= text.length) return { error: "it ends before its last }" };
    const selector = word();
    if (!selector) return { error: `it has ${JSON.stringify(text[i])} where a plural category belongs` };
    if (selector.startsWith("offset:")) return { error: "it has an offset:, which these messages do not use" };
    if (/^=/.test(selector)) return { error: `it has an explicit ${selector} case: write one branch per category (${CATEGORIES.join(", ")}) and nothing else` };
    if (order(selector) === -1) return { error: `it has ${JSON.stringify(selector)}, which is not a plural category (${CATEGORIES.join(", ")})` };
    if (branches.some(([category]) => category === selector)) return { error: `it has the ${selector} branch twice` };
    space();
    if (text[i] !== "{") return { error: `its ${selector} branch has no {…}` };
    const start = ++i;
    let depth = 1;
    for (; i < text.length && depth; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
    if (depth) return { error: `the { or } in its ${selector} branch do not pair up` };
    branches.push([selector, text.slice(start, i - 1)]);
  }
  i++;
  space();
  if (i < text.length) return { error: "it has text after the plural message" };
  if (!branches.length) return { error: "it has no branches" };
  return { branches: branches.sort(([a], [b]) => order(a) - order(b)) };
}

// --- the categories of a language --------------------------------------------
const known = new Map();
function rulesOf(locale) {
  const tag = String(locale).replaceAll("_", "-");
  if (!known.has(tag)) {
    let rules = null;
    try {
      // An unsupported language would fall back to the machine's own locale
      // (en-US): never let that choose the categories.
      if (Intl.PluralRules.supportedLocalesOf([tag]).length) rules = new Intl.PluralRules(tag);
    } catch {
      rules = null;
    }
    known.set(tag, rules);
  }
  return known.get(tag);
}

// Whether this Node.js has plural rules at all. A Node.js built with
// small-icu (or without Intl) knows English alone, so every other language
// would get other alone: a run that sends plural groups stops instead (see
// the run), while one language this Node.js does not know still gets other.
// Polish must be known and have few.
let complete;
export function pluralRulesComplete() {
  if (complete === undefined) {
    try {
      complete = typeof Intl === "object" && typeof Intl.PluralRules === "function" &&
        Intl.PluralRules.supportedLocalesOf(["de", "fr", "pl"]).length === 3 &&
        new Intl.PluralRules("pl").resolvedOptions().pluralCategories.includes("few");
    } catch {
      complete = false;
    }
  }
  return complete;
}

// The line a run stops with when pluralRulesComplete() is false.
export function noPluralRulesMessage() {
  return `This Node.js has no plural rules (built with small-icu or without Intl: Intl.PluralRules does not know German, French and Polish), so plural groups cannot be given the forms each language needs. Nothing was sent or written. Use an official Node.js build, which has full ICU (${cldrVersion()}).`;
}

// Whether this Node has plural rules for the language of `locale`.
export function hasPluralRules(locale) {
  return rulesOf(locale) !== null;
}

// The categories a translation into `locale` must have, in the order of
// CATEGORIES. A language this Node has no rules for gets other alone: CLDR's
// root rules, which Android's ICU applies to a language it does not know.
export function pluralCategories(locale) {
  const rules = rulesOf(locale);
  if (!rules) return ["other"];
  // Node 20 and 22 list them in another order than Node 24.
  const used = new Set(rules.resolvedOptions().pluralCategories);
  return CATEGORIES.filter((category) => used.has(category));
}

// The categories that stand for exactly one whole number in `locale`
// (Polish one: 1; Arabic zero: 0, two: 2), whose branch may write that number
// as a word instead of the placeholder. Russian one (1, 21, 31, …), French
// one (0, 1) and Slovenian one (1, 101, …) stand for several and must keep it.
const singles = new Map();
const SAMPLES = [...Array.from({ length: 10001 }, (_, n) => n), 1e5, 1e6, 2e6, 1e7, 1e9];
export function singleNumberCategories(locale) {
  const rules = rulesOf(locale);
  if (!rules) return new Set();
  const tag = rules.resolvedOptions().locale;
  if (!singles.has(tag)) {
    const counts = new Map();
    for (const n of SAMPLES) {
      const category = rules.select(n);
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    singles.set(tag, new Set([...counts].filter(([category, count]) => count === 1 && category !== "other").map(([category]) => category)));
  }
  return singles.get(tag);
}

// Where the categories come from, for notes: "Node 24.11.0, CLDR 48.0".
export function cldrVersion() {
  return `Node ${process.versions.node}, CLDR ${process.versions.cldr ?? "unknown"}`;
}

// The sentences added to the system prompt of a request that holds plural
// groups. They override the base prompt's "preserve ICU plural syntax
// verbatim" for these messages (a translation needs the target's categories),
// and state the rule checkPluralReply() applies to the number in each branch:
// only a category that stands for one number may write it as a word.
export function pluralHint(language, categories, single = new Set()) {
  const words = categories.filter((category) => single.has(category));
  const listed = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0];
  const all = "every placeholder and all the markup of the source's other branch, even where the source's own form of that category writes the number as a word or a digit, or leaves it out";
  const number = !words.length
    ? ` In ${language} no branch stands for a single number: every branch keeps ${all}.`
    : ` In ${language} only ${listed} ${words.length === 1 ? "stands for a single number: that branch" : "each stand for a single number: those branches"} may write the number as a word instead of its placeholder (the count's placeholder, or the source's only placeholder), but ${words.length === 1 ? "keeps" : "keep"} the markup and every other placeholder of the source's other branch. Every other branch keeps ${all}.`;
  return ` Some values are plural messages, {count, plural, …} with one branch per plural category: translate each one into a plural message for ${language} with exactly one branch for each of these categories, in this order: ${categories.join(", ")}. This replaces the source's categories: add the ones it lacks and leave out any other, never an explicit =0 or =1. Keep "{count, plural," and the category names as they are.${number} Inside a branch, # and apostrophes are plain text: write the number with the source's placeholder, never as # or {count}, and never double an apostrophe.`;
}

// Checks a reply for a plural group against its source message. `check(src,
// out, extra)` compares the placeholders of two texts as the format does
// (null when they match, else the details); `categories` are the target's,
// `single` its categories that stand for one number. Returns { value }, the
// reply in joinPlural()'s form, or { problem: { kind, category, detail } }
// with kind "unreadable", "categories", "placeholder", "empty" or "newline".
export function checkPluralReply(sourceValue, replyValue, { categories, single, check, allowEmpty = false }) {
  const source = readPlural(sourceValue);
  if (source.error) throw new Error(`the source of a plural group is not a plural message: ${source.error}`);
  const reply = readPlural(replyValue);
  if (reply.error) return { problem: { kind: "unreadable", detail: reply.error } };
  const got = reply.branches.map(([category]) => category);
  if (got.join() !== categories.join()) {
    return { problem: { kind: "categories", detail: `expected ${categories.join(", ")}, got ${got.join(", ")}` } };
  }
  const from = new Map(source.branches);
  // The source's most general form: other, which every language has. A
  // source in a language whose whole numbers need no other (Polish one, few,
  // many) is compared by its last form.
  const reference = from.get("other") ?? source.branches[source.branches.length - 1][1];
  const sourceText = source.branches.map(([, text]) => text).join("");
  const loose = (text) => text.replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, "");
  for (const [category, text] of reply.branches) {
    const fail = (kind, detail) => ({ problem: { kind, category, detail } });
    // ICU habits the writer would keep as text: # for the number, doubled
    // apostrophes for quoting, and syntax inside a branch.
    if (text.includes("#") && !sourceText.includes("#")) return fail("unreadable", `its ${category} branch holds #, which is plain text in these messages: write the number as the source does`);
    if (text.includes("''") && !sourceText.includes("''")) return fail("unreadable", `its ${category} branch doubles an apostrophe, which is plain text in these messages`);
    if (/[{}]/.test(loose(text)) && !/[{}]/.test(loose(sourceText))) return fail("unreadable", `its ${category} branch holds { or } that are not a {name} placeholder of the source`);
    let mismatch = check(reference, text, { category });
    // A form that stands for one number may write it as a word ("jeden
    // element"), or follow the source's own form of that kind.
    if (mismatch !== null && single.has(category)) {
      if (check(reference, text, { category, mayOmit: true }) === null || source.branches.some(([own, ownText]) => ownText !== reference && own !== "other" && check(ownText, text, { category }) === null)) mismatch = null;
    }
    if (mismatch !== null) return fail("placeholder", mismatch);
    if (!allowEmpty && reference.trim() !== "" && text.trim() === "") return fail("empty", "");
    const breaks = (value) => value.match(/\n/g)?.length ?? 0;
    const like = from.get(category) ?? reference;
    if (breaks(like) > 0 && breaks(like) !== breaks(text)) return fail("newline", "");
  }
  return { value: joinPlural(reply.branches) };
}

// The categories `locale` uses that a group's message lacks, in order; []
// when it has them all or the message cannot be read.
export function missingCategories(value, categories) {
  const read = readPlural(value);
  if (read.error) return [];
  const has = new Set(read.branches.map(([category]) => category));
  return categories.filter((category) => !has.has(category));
}

// One line about target groups that lack categories their language uses
// (a hand-written Polish group with one and other, no few or many), for the
// run, --check, --adopt and doctor; "" for none. `found` lists
// { label, key, missing } ("pl", "plurals/items", ["few", "many"]). Such a
// group is current by its hash: a run keeps it as written and translates it
// again only when its source text changes, never because of the categories
// this Node.js knows. The line stays short however many there are (it goes
// into the summary, which the Action posts as a comment): per locale a
// count and the first names, for the first locales.
const LACKING_LOCALES = 5;
const LACKING_NAMES = 2;
export function lackingNote(found) {
  if (!found.length) return "";
  const byLocale = new Map();
  for (const item of found) {
    if (!byLocale.has(item.label)) byLocale.set(item.label, []);
    byLocale.get(item.label).push(item);
  }
  const and = (items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0]);
  const locales = [...byLocale].slice(0, LACKING_LOCALES).map(([label, items]) => {
    const names = items.slice(0, LACKING_NAMES).map(({ key, missing }) => `${key} (${missing.join(", ")})`);
    if (items.length > LACKING_NAMES) names.push(`${items.length - LACKING_NAMES} more`);
    return `${label} ${and(names)}`;
  });
  const rest = [...byLocale].slice(LACKING_LOCALES);
  if (rest.length) locales.push(`${rest.reduce((sum, [, items]) => sum + items.length, 0)} more in ${rest.length} more ${rest.length === 1 ? "locale" : "locales"}`);
  const total = found.length === 1 ? "1 plural group" : `${found.length} plural groups`;
  return `${total} without every category ${found.length === 1 ? "its" : "their"} language uses, kept as written: ${locales.join("; ")}. A group is translated again only when its source text changes; to have one translated now, delete it from its file. Categories from ${cldrVersion()}.`;
}
