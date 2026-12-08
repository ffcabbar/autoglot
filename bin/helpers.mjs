// Pure helpers extracted from translate.mjs so they can be unit-tested.
// No side effects, no I/O, no process.exit. Anything that touches fs,
// network, or process.* belongs in translate.mjs.

import { createHash } from "node:crypto";

export function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq === -1) out[a.slice(2)] = true;
    else out[a.slice(2, eq)] = a.slice(eq + 1);
  }
  return out;
}

// Catalog keys are data. A key named `constructor`, `toString` or `__proto__`
// must behave like any other key, so lookups only see own properties and
// `__proto__` is stored as an own property instead of changing a prototype.
export function hasOwnKey(obj, key) {
  return obj !== null && typeof obj === "object" && Object.hasOwn(obj, key);
}

export function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else setOwn(out, key, v);
  }
  return out;
}

export function mergeOrdered(source, existing, translations) {
  const out = {};
  for (const k of Object.keys(source)) {
    if (source[k] && typeof source[k] === "object" && !Array.isArray(source[k])) {
      setOwn(out, k, mergeOrdered(source[k], (hasOwnKey(existing, k) && existing[k]) || {}, translationsPrefix(translations, k)));
    } else {
      setOwn(out, k, pickTranslation(translations, existing, k));
    }
  }
  return out;
}

function translationsPrefix(translations, prefix) {
  const out = {};
  const p = `${prefix}.`;
  for (const k of Object.keys(translations)) {
    if (k === prefix) out[""] = translations[k];
    else if (k.startsWith(p)) setOwn(out, k.slice(p.length), translations[k]);
  }
  return out;
}

function pickTranslation(translations, existing, key) {
  if (hasOwnKey(translations, key)) return translations[key];
  if (hasOwnKey(existing, key)) return existing[key];
  return "";
}

export function extractPlaceholders(s) {
  // Only validates plain {name} placeholders. ICU plural/select syntax is
  // preserved by the LLM per the system prompt; validating nested ICU
  // structure with a regex is unreliable (matches differ across languages).
  const set = new Set();
  const re = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
  let m;
  while ((m = re.exec(s)) !== null) set.add(m[1]);
  return set;
}

export function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export function hash(s) {
  return createHash("md5").update(String(s)).digest("hex");
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Chunks whose items weigh at most `size` together, in order: an item that
// would take a chunk over the size starts the next one, and one heavier than
// the size has a chunk of its own. With every weight 1 this is chunk().
export function chunkByWeight(arr, size, weight) {
  const out = [];
  let current = [];
  let total = 0;
  for (const item of arr) {
    const w = weight(item);
    if (current.length && total + w > size) {
      out.push(current);
      current = [];
      total = 0;
    }
    current.push(item);
    total += w;
  }
  if (current.length) out.push(current);
  return out;
}

// --- translate.lock ---------------------------------------------------------
// The lock is a small YAML subset. Since 0.1 an entry is a plain
// "  <key>: <md5>" line, which cannot hold every key: an empty key, a key that
// starts with "#" (read back as a comment), one with a line break, "__proto__"
// and one with an unpaired surrogate (changed by the UTF-8 round trip) were
// lost on the next read and translated again on every run. Those keys, and
// only those, are written as JSON strings in sections of their own
// (quotedHashes, quotedLocaleHashes). Every key the plain line already stored
// keeps its plain line and the plain sections are read by the same rules, so
// existing lock files read and write byte for byte as before, and a release
// that predates the quoted sections skips them as unknown sections instead of
// misreading their lines.

const LINE_BREAK = /[\n\r\u2028\u2029]/;
const PLAIN_LOCALE = /^[a-z0-9-]+$/i;
const QUOTED_HEADER = /^ {2}(".*"):[ \t]*$/;
const QUOTED_ENTRY = /^(".*"):[ \t]+(\S+)[ \t]*$/;

function isPlainLockKey(key) {
  return key !== "" && key !== "__proto__" && !LINE_BREAK.test(key) && !/^\s*#/.test(key) && key.isWellFormed();
}

// JSON string, plus escapes for the characters editors and Git tooling may
// treat as line breaks or strip. Also a valid YAML double-quoted scalar.
function quoteLockString(s) {
  return JSON.stringify(s).replace(/[\u007f-\u009f\u2028\u2029\ufeff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

// Reads back only what quoteLockString writes; anything else is dropped so a
// hash is never attached to a key it was not written for.
function unquoteLockString(text) {
  try {
    const s = JSON.parse(text);
    return typeof s === "string" && quoteLockString(s) === text ? s : undefined;
  } catch {
    return undefined;
  }
}

// Plain assignment would drop "__proto__" or replace the prototype.
export function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
  return value;
}

export function parseLockYaml(raw, defaultSource = "") {
  const lock = { version: 1, source: defaultSource, hashes: {} };
  let section;
  let locale;
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line || /^\s*#/.test(line)) continue;
    if (/^\S/.test(line)) {
      section = undefined;
      locale = undefined;
      let m = line.match(/^version:\s*(\d+)\s*$/);
      if (m) { lock.version = Number(m[1]); continue; }
      m = line.match(/^source:\s*(.+?)\s*$/);
      if (m) { lock.source = m[1]; continue; }
      section = line.match(/^(hashes|localeHashes|quotedHashes|quotedLocaleHashes):\s*$/)?.[1];
    } else if (section === "hashes") {
      const m = line.match(/^\s{2}(.+):\s*(\S+)\s*$/);
      if (m) lock.hashes[m[1]] = m[2];
    } else if (section === "localeHashes") {
      const header = line.match(/^ {2}([a-z0-9-]+):\s*$/i);
      if (header) {
        lock.localeHashes ??= {};
        locale = lock.localeHashes[header[1]] = {};
        continue;
      }
      const entry = line.match(/^ {4}(.+):\s*(\S+)\s*$/);
      if (locale && entry) locale[entry[1]] = entry[2] === "null" ? null : entry[2];
    } else if (section === "quotedHashes") {
      const m = line.startsWith('  "') && line.slice(2).match(QUOTED_ENTRY);
      const key = m ? unquoteLockString(m[1]) : undefined;
      if (key !== undefined) setOwn(lock.hashes, key, m[2]);
    } else if (section === "quotedLocaleHashes") {
      if (/^ {2}\S/.test(line)) {
        const name = unquoteLockString(line.match(QUOTED_HEADER)?.[1] ?? "");
        locale = undefined;
        if (name === undefined) continue;
        lock.localeHashes ??= {};
        locale = Object.hasOwn(lock.localeHashes, name) ? lock.localeHashes[name] : setOwn(lock.localeHashes, name, {});
        continue;
      }
      const m = line.startsWith('    "') && line.slice(4).match(QUOTED_ENTRY);
      const key = m ? unquoteLockString(m[1]) : undefined;
      if (locale && key !== undefined) setOwn(locale, key, m[2] === "null" ? null : m[2]);
    }
  }
  return lock;
}

export function dumpLockYaml(lock) {
  const source = String(lock.source);
  let out = "version: " + lock.version + "\n";
  // The reader falls back to the configured path when the line is absent; a
  // path with a line break would otherwise add lines of its own to the file.
  if (!source.includes("\n")) out += "source: " + source + "\n";
  out += "hashes:\n";
  let quoted = "";
  for (const key of Object.keys(lock.hashes)) {
    if (isPlainLockKey(key)) out += "  " + key + ": " + lock.hashes[key] + "\n";
    else quoted += "  " + quoteLockString(key) + ": " + lock.hashes[key] + "\n";
  }
  if (quoted) out += "quotedHashes:\n" + quoted;
  // A locale the plain header can name always keeps that header, so earlier
  // releases still see the locale. Its quoted entries come before the locales
  // that are quoted whole, the order they are read back in, so writing a lock
  // that was just read changes nothing.
  let plainLocales = "";
  let quotedLocales = "";
  let quotedOnlyLocales = "";
  for (const [locale, hashes] of Object.entries(lock.localeHashes ?? {})) {
    // A locale name the plain header cannot hold moves with all its entries.
    const plainName = PLAIN_LOCALE.test(locale);
    const entries = Object.entries(hashes);
    let plain = "";
    quoted = "";
    for (const [key, value] of entries) {
      if (plainName && isPlainLockKey(key)) plain += "    " + key + ": " + value + "\n";
      else quoted += "    " + quoteLockString(key) + ": " + value + "\n";
    }
    if (plainName) plainLocales += "  " + locale + ":\n" + plain;
    if (plainName && !quoted) continue;
    quoted = "  " + quoteLockString(locale) + ":\n" + quoted;
    if (plainName) quotedLocales += quoted;
    else quotedOnlyLocales += quoted;
  }
  quotedLocales += quotedOnlyLocales;
  if (plainLocales) out += "localeHashes:\n" + plainLocales;
  if (quotedLocales) out += "quotedLocaleHashes:\n" + quotedLocales;
  return out;
}

// --- Languine lock import ---------------------------------------------------
// Languine writes languine.lock with the `yaml` package's stringify(). These
// helpers read exactly the block-mapping subset it emits, so the importer
// needs no YAML dependency. Anything outside that subset is reported as
// unreadable instead of being guessed at.

const YAML_ESCAPES = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r",
  e: "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: " ", P: " ",
};
const YAML_HEX_ESCAPES = { x: 2, u: 4, U: 8 };
const YAML_VALUE = /^[ \t]*:(?:[ \t]+(\S+))?[ \t]*$/;

// Parses one `key: value` line (indentation already removed) whose key is a
// plain, double-quoted or single-quoted YAML scalar. Returns { key, value }
// with value undefined for a bare `key:`, or null when the line is not one.
export function parseYamlEntry(text) {
  let key = "";
  let rest;
  if (text[0] === '"') {
    for (let i = 1; rest === undefined; i++) {
      const c = text[i];
      if (c === undefined) return null;
      if (c === '"') rest = text.slice(i + 1);
      else if (c !== "\\") key += c;
      else {
        const e = text[++i] ?? "";
        const width = Object.hasOwn(YAML_HEX_ESCAPES, e) ? YAML_HEX_ESCAPES[e] : 0;
        const hex = text.slice(i + 1, i + 1 + width);
        if (Object.hasOwn(YAML_ESCAPES, e)) key += YAML_ESCAPES[e];
        else if (width && hex.length === width && /^[0-9a-f]+$/i.test(hex) && parseInt(hex, 16) <= 0x10ffff) {
          key += String.fromCodePoint(parseInt(hex, 16));
          i += width;
        } else return null;
      }
    }
  } else if (text[0] === "'") {
    for (let i = 1; rest === undefined; i++) {
      const c = text[i];
      if (c === undefined) return null;
      if (c !== "'") key += c;
      else if (text[i + 1] === "'") { key += "'"; i++; }
      else rest = text.slice(i + 1);
    }
  } else {
    // Plain keys may contain quotes, backslashes and colons literally; yaml
    // quotes any key containing ": " or " #", so the last colon separates.
    const m = text.match(/^([^ \t]|[^ \t][^]*[^ \t])(:(?:[ \t]+\S+)?[ \t]*)$/);
    if (!m || /^(?:[?-] |#)/.test(text)) return null;
    key = m[1];
    rest = m[2];
  }
  const value = rest.match(YAML_VALUE);
  if (!value) return null;
  return { key, value: value[1]?.replace(/^(["'])(.*)\1$/, "$2") };
}

// Returns [{ path, entries: Map<languineKey, md5>, unreadable }] for every
// file listed under `files:`. `unreadable` counts lines under that file that
// could not be read as `key: <md5>`.
export function parseLanguineLock(raw) {
  const files = [];
  let inFiles = false;
  let file;
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (/^[ \t]*(?:#|$)/.test(line)) continue;
    const indent = line.match(/^ */)[0].length;
    if (indent === 0) {
      inFiles = /^files:\s*$/.test(line);
      file = undefined;
      continue;
    }
    if (!inFiles) continue;
    const entry = parseYamlEntry(line.slice(indent));
    if (indent === 2) {
      file = entry && (entry.value === undefined || entry.value === "{}")
        ? { path: entry.key, entries: new Map(), unreadable: 0 }
        : undefined;
      if (file) files.push(file);
    } else if (file) {
      if (indent === 4 && entry && /^[0-9a-f]{32}$/i.test(entry.value ?? "")) {
        file.entries.set(entry.key, entry.value.toLowerCase());
      } else if (!/^ {4}:[ \t]/.test(line)) {
        // `? long key` + `: value` pairs (keys over 1024 chars) count once.
        file.unreadable++;
      }
    }
  }
  return files;
}

// Maps Languine's flattened keys onto autoglot's by walking the current
// source catalog the way each tool flattens it. Languine escapes dots inside
// a key segment and flattens arrays to `key[0]`, `key[1].title`, …; autoglot
// hashes a whole array as one value, so array entries cannot be carried over.
// Only keys present in the source are returned, so nothing stale reaches the
// lock file. Returns { hashes, arrays, stale } where `arrays` and `stale` list
// the Languine keys that were left out.
export function mapLanguineHashes(source, entries) {
  const flat = flatten(source);
  const hashes = {};
  const used = new Set();
  const arrayPrefixes = [];
  (function walk(obj, languinePrefix, prefix) {
    for (const [k, v] of Object.entries(obj)) {
      const escaped = k.replaceAll(".", "\\.");
      const languineKey = languinePrefix ? `${languinePrefix}.${escaped}` : escaped;
      const key = prefix ? `${prefix}.${k}` : k;
      if (Array.isArray(v)) arrayPrefixes.push(`${languineKey}[`);
      else if (v && typeof v === "object") walk(v, languineKey, key);
      else if (typeof v === "string" && entries.has(languineKey) && !used.has(languineKey) && flat[key] === v) {
        used.add(languineKey);
        hashes[key] = entries.get(languineKey);
      }
    }
  })(source, "", "");
  const arrays = [];
  const stale = [];
  for (const languineKey of entries.keys()) {
    if (used.has(languineKey)) continue;
    if (arrayPrefixes.some((p) => languineKey.startsWith(p))) arrays.push(languineKey);
    else stale.push(languineKey);
  }
  return { hashes, arrays, stale };
}

export function allowedTopLevelNamespaces(source, locale, cfg) {
  const out = new Set();
  for (const ns of Object.keys(source)) {
    const own = (name) => (hasOwnKey(cfg.namespaces, name) ? cfg.namespaces[name] : undefined);
    const restriction = own(ns) ?? own(ns.split(".")[0]);
    if (!restriction || restriction.includes(locale)) out.add(ns);
  }
  return out;
}

export function pickAllowedSource(source, allowedNs) {
  const out = {};
  for (const k of Object.keys(source)) if (allowedNs.has(k)) setOwn(out, k, source[k]);
  return out;
}

// --- Adopting existing translations (--adopt) -------------------------------
// Sorts the keys one locale may hold into what --adopt does with each of
// them. Nothing here reads a file or the lock: the caller passes the flat
// source and target catalogs, the source hashes and `recorded(key)`, the hash
// the lock holds for this locale (null when it holds none).
//
//   current  the lock already records the current source text: left alone.
//   adopt    present in the target with a usable value and not current: the
//            translation is accepted as a translation of the current source.
//   changed  present and usable, but the lock records an older source text,
//            so the translation may be stale. Skipped unless includeChanged.
//   empty    present, but not a usable translation: an empty string for real
//            source text (unless allowEmpty), or a value that is not text.
//   missing  not in the target.
//
// `held` lists the keys whose recorded hash must stay as it is, so that the
// next run still sends them: every `changed` and `empty` key, and a missing
// key with an older recorded hash. `free` lists the missing keys that have
// no history; --adopt keeps them unrecorded too. `staleAdopted` counts adopted
// keys that had an older recorded hash, `identical` the adopted values equal
// to the source text.
export function classifyAdoption({ keys, source, target, sourceHashes, recorded, includeChanged = false, allowEmpty = false }) {
  const out = { current: [], adopt: [], changed: [], empty: [], missing: [], held: [], free: [], staleAdopted: 0, identical: 0 };
  for (const key of keys) {
    const h = sourceHashes.get(key);
    const was = recorded(key);
    if (!Object.hasOwn(target, key)) {
      out.missing.push(key);
      if (was === null) out.free.push(key);
      else if (was !== h) out.held.push(key);
    } else if (was === h) {
      out.current.push(key);
    } else if (!isUsableTranslation(source[key], target[key], allowEmpty)) {
      out.empty.push(key);
      out.held.push(key);
    } else if (was !== null && !includeChanged) {
      out.changed.push(key);
      out.held.push(key);
    } else {
      out.adopt.push(key);
      if (was !== null) out.staleAdopted++;
      if (typeof source[key] === "string" && source[key].trim() !== "" && target[key] === source[key]) out.identical++;
    }
  }
  return out;
}

// The same rule the run applies to a model's reply: text is translated by
// text, and real text is never translated by an empty string. A source value
// that is not text (a number or a list in a JSON catalog) is matched by any
// value except null.
function isUsableTranslation(sourceValue, targetValue, allowEmpty) {
  if (typeof sourceValue !== "string") return targetValue !== null && targetValue !== undefined;
  if (typeof targetValue !== "string") return false;
  return allowEmpty || sourceValue.trim() === "" || targetValue.trim() !== "";
}

// pLimit — minimal zero-dep concurrency limiter.
// Returns a function that, when invoked with a thunk `() => Promise<T>`,
// queues it and resolves with the eventual value. At most `n` thunks
// run concurrently. Used in translate.mjs to parallelize the locale loop.
export function pLimit(n) {
  if (!Number.isFinite(n) || n < 1) throw new Error(`pLimit: invalid concurrency ${n}`);
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || queue.length === 0) return;
    active++;
    const { thunk, resolve, reject } = queue.shift();
    Promise.resolve().then(thunk).then(
      (v) => { active--; resolve(v); next(); },
      (e) => { active--; reject(e); next(); },
    );
  };
  return (thunk) => new Promise((resolve, reject) => {
    queue.push({ thunk, resolve, reject });
    next();
  });
}
