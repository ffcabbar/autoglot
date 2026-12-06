// Deterministic inputs for the format round-trip tests: a seeded generator
// and the strings a model could return that are most likely to break a file
// format. No dependencies, no randomness from the clock.

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}

const C = String.fromCharCode;

export const ADVERSARIAL = [
  "", " ", "  leading spaces", "trailing spaces  ", "a: b", "a :b", "key: value # not a comment", "#hash", "a #b", "- item", "? q", "[x]", "{y}",
  "yes", "No", "on", "OFF", "y", "N", "true", "False", "null", "~", "NULL", "123", "1.5", "-7", "+3", "0x1F", "017", "1_000", "1,000", "1:30", "2024-01-02", ".inf", ".NaN", "1e3", "e5",
  ":symbol", "@at", "`tick", "%percent", "!bang", "&anchor", "*alias", "|pipe", ">gt", "<<", "=", "---", "...", "'single'", '"double"', "it's", 'say "hi"',
  "back\\slash", "\\n is not a line break", "\\u0041 is not A", "ends with a backslash\\", "\\",
  "line1\nline2", "trailing line break\n", "\nleading line break", "a\n\nb", "tab\there", "\tleading tab", "cr\rhere", "crlf\r\nhere",
  `nul${C(0)}x`, `bell${C(7)}x`, `esc${C(27)}x`, `del${C(127)}x`, `nel${C(0x85)}x`, `nbsp${C(0xa0)}x`, `${C(0xa0)}leading nbsp`,
  `ls${C(0x2028)}x`, `ps${C(0x2029)}x`, `bom${C(0xfeff)}x`, `zwsp${C(0x200b)}x`, `emoji ${String.fromCodePoint(0x1f600)} ok`,
  `Gr${C(0xfc)}${C(0xdf)}e`, `${C(0x65e5)}${C(0x672c)}${C(0x8a9e)}`, `${C(0xe9)}t${C(0xe9)}`, `${C(0xdc)}nicode first letter`,
  `Total${C(0xa0)}`, `Prix${C(0xa0)}:${C(0xa0)}`, `${C(0x3000)}wide${C(0x3000)}`, `a${C(0x202f)}!`, `thin${C(0x2009)}: x`, `word${C(0xa0)}#${C(0xa0)}tag`,
  "L'{item} de l'{owner}", "%{name} and %<count>d", "{0} of {1,number}", "it''s {0}",
  "key=value", "a=b:c", "!", "# ", "= leading equals", ": leading colon", "{name} and {count, plural, one{# item} other{# items}}",
  "x".repeat(300), "ends with colon:", "colon:inside", "comma, separated", "a  b", "word #", "100%", "50 items", "3D", "Inf", "NaN",
];

// Message keys that are legal in every format's lock file line.
export const KEYS = ["title", "body", "cta", "checkout.total", "a.b.c", "404", "7", "Zed", "x-y", "under_score", "CamelCase", `${C(0xfc)}ber`, "with space", "constructor", "toString", "valueOf", "true", "no", "null", "key:colon", "key=equals", "it's", "q?", "100%"];
